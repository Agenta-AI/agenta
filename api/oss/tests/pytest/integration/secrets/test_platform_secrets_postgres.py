"""Platform secrets in `SecretsDAO`, against Postgres."""

import asyncio
import traceback
from contextlib import asynccontextmanager
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from oss.src.core.gateways.policy.types import SecretInvalidError
from oss.src.core.secrets.context import set_crypt_key
from oss.src.core.secrets.dtos import SecretOwner, UpdateSecretDTO
from oss.src.core.secrets.enums import (
    SecretAvailability,
    SecretKind,
    SecretOwnerKind,
)
from oss.src.core.secrets.types import SecretDoesNotOpen, SecretStorageError
from oss.src.dbs.postgres.account_choices.dao import AccountChoicesDAO
from oss.src.dbs.postgres.gateways.tenancy import check_secret_is_owned_by_project
from oss.src.dbs.postgres.secrets import dao as dao_module
from oss.src.dbs.postgres.secrets.dao import SecretsDAO
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.src.dbs.postgres.webhooks.dao import WebhooksDAO
from oss.src.utils.env import env
from oss.tests.pytest.utils.membership_seed import (
    delete_seeded_organization,
    seed_organization,
)
from oss.tests.pytest.utils.organization_secrets import SENTINEL_KEY


pytestmark = pytest.mark.integration


def _project(project_id):
    return SecretOwner(kind=SecretOwnerKind.PROJECT, id=project_id)


def _organization(organization_id):
    return SecretOwner(kind=SecretOwnerKind.ORGANIZATION, id=organization_id)


def _user(organization_id, user_id):
    return SecretOwner.for_user(organization_id=organization_id, user_id=user_id)


@pytest.fixture(autouse=True)
def _key():
    with set_crypt_key(crypt_key=env.agenta.crypt_key):
        yield


@pytest.fixture
async def org():
    seeded = await seed_organization(
        members={"owner": "owner"}, projects_per_workspace=2
    )
    other = await seed_organization(members={"owner": "owner"})
    yield seeded, other
    await delete_seeded_organization(seeded)
    await delete_seeded_organization(other)


async def _rows(sql, params):
    async with get_transactions_engine().session() as session:
        return (await session.execute(text(sql), params)).all()


async def _seed_platform_secret(dao: SecretsDAO, organization_id):
    payload = {"project_id": "prj_org_1", "api_key": SENTINEL_KEY}

    async def _create():
        return payload

    stored = await dao.create_platform_secret_once(
        organization_id=organization_id,
        kind=SecretKind.COMPOSIO_PROJECT,
        create=_create,
    )
    assert stored == payload
    rows = await _rows(
        "SELECT id, data, name, availability FROM secrets "
        "WHERE organization_id = :o AND kind = 'COMPOSIO_PROJECT'",
        {"o": organization_id},
    )
    assert len(rows) == 1
    return rows[0][0], rows, payload


async def _op_get_by_id(dao, org_id, project_id, user_id, secret_id, *, shareable):
    for owner in (
        (_organization(org_id),)
        if shareable
        else (_organization(org_id), _project(project_id), _user(org_id, user_id))
    ):
        assert (
            await dao.get_by_id(owner=owner, secret_id=secret_id, shareable=shareable)
            is None
        )


async def _op_get_by_slug(dao, org_id, project_id, user_id, secret_id):
    for owner in (
        _organization(org_id),
        _project(project_id),
        _user(org_id, user_id),
    ):
        assert await dao.get_by_slug(owner=owner, secret_slug="") is None


async def _op_list(dao, org_id, project_id, user_id, secret_id, *, shareable):
    for owner in (
        (_organization(org_id),)
        if shareable
        else (_organization(org_id), _project(project_id), _user(org_id, user_id))
    ):
        assert secret_id not in {
            s.id for s in await dao.list(owner=owner, shareable=shareable)
        }


async def _op_list_by_ids(dao, org_id, project_id, user_id, secret_id):
    for owner in (
        _organization(org_id),
        _project(project_id),
        _user(org_id, user_id),
    ):
        assert await dao.list_by_ids(owner=owner, secret_ids=[secret_id]) == []


async def _op_list_sign_ins(dao, org_id, project_id, user_id, secret_id):
    for owner in (
        _organization(org_id),
        _project(project_id),
        _user(org_id, user_id),
    ):
        assert await dao.list_sign_ins(owner=owner, slugs=[""]) == []


async def _op_delete_sign_ins(dao, org_id, project_id, user_id, secret_id):
    assert (
        await dao.delete_sign_ins(
            organization_id=org_id, project_id=project_id, slugs=[""]
        )
        == 0
    )


async def _op_has_personal_sign_ins(dao, org_id, project_id, user_id, secret_id):
    assert await dao.has_personal_sign_ins(organization_id=org_id, slugs=[""]) is False


async def _op_delete_by_owner(dao, org_id, project_id, user_id, secret_id):
    assert await dao.delete_by_owner(owner=_user(org_id, user_id)) == 0


async def _op_load_effective(dao, org_id, project_id, user_id, secret_id):
    entry = await dao.load_effective(project_id=project_id)
    assert secret_id not in {s.id for s in entry.secrets}
    assert secret_id not in {s.id for s in entry.organization}


async def _op_update(dao, org_id, project_id, user_id, secret_id, *, shareable):
    update_dto = UpdateSecretDTO.model_validate({"header": {"name": "changed"}})
    for owner in (
        (_organization(org_id),)
        if shareable
        else (_organization(org_id), _project(project_id), _user(org_id, user_id))
    ):
        assert (
            await dao.update(
                owner=owner,
                secret_id=secret_id,
                update_secret_dto=update_dto,
                user_id=user_id,
                resolve_update=lambda stored, update: update,
                shareable=shareable,
            )
            is None
        )


async def _op_delete(dao, org_id, project_id, user_id, secret_id, *, shareable):
    for owner in (
        (_organization(org_id),)
        if shareable
        else (_organization(org_id), _project(project_id), _user(org_id, user_id))
    ):
        assert (
            await dao.delete(owner=owner, secret_id=secret_id, shareable=shareable)
            is None
        )


async def _op_set_availability(dao, org_id, project_id, user_id, secret_id):
    assert (
        await dao.set_availability(
            owner=_organization(org_id),
            secret_id=secret_id,
            availability=SecretAvailability.SELECTED_PROJECTS,
            project_ids=[project_id],
            user_id=user_id,
        )
        is None
    )


async def _op_tenancy_check(dao, org_id, project_id, user_id, secret_id):
    async with get_transactions_engine().session() as session:
        with pytest.raises(SecretInvalidError):
            await check_secret_is_owned_by_project(
                session,
                project_id=project_id,
                bound_secret=secret_id,
                target="endpoint",
            )


async def _op_webhook_secret(dao, org_id, project_id, user_id, secret_id):
    """A webhook subscription that names the row of the platform."""
    subscription_id = uuid4()
    async with get_transactions_engine().session() as session:
        await session.execute(
            text(
                "INSERT INTO webhook_subscriptions (id, project_id, secret_id, data) "
                "VALUES (:id, :p, :s, CAST(:d AS jsonb))"
            ),
            {
                "id": subscription_id,
                "p": project_id,
                "s": secret_id,
                "d": '{"url": "https://example.com/", "event_types": []}',
            },
        )
        await session.commit()
    found = await WebhooksDAO().fetch_subscription_with_secret(
        project_id=project_id, subscription_id=subscription_id
    )
    assert found is not None and found.secret is None


_DAO_READER_CASES = [
    pytest.param(
        lambda dao, o, p, u, sid: _op_get_by_id(dao, o, p, u, sid, shareable=False),
        id="get_by_id",
    ),
    pytest.param(
        lambda dao, o, p, u, sid: _op_get_by_id(dao, o, p, u, sid, shareable=True),
        id="get_by_id_shareable",
    ),
    pytest.param(_op_get_by_slug, id="get_by_slug"),
    pytest.param(
        lambda dao, o, p, u, sid: _op_list(dao, o, p, u, sid, shareable=False),
        id="list",
    ),
    pytest.param(
        lambda dao, o, p, u, sid: _op_list(dao, o, p, u, sid, shareable=True),
        id="list_shareable",
    ),
    pytest.param(_op_list_by_ids, id="list_by_ids"),
    pytest.param(_op_list_sign_ins, id="list_sign_ins"),
    pytest.param(_op_delete_sign_ins, id="delete_sign_ins"),
    pytest.param(_op_has_personal_sign_ins, id="has_personal_sign_ins"),
    pytest.param(_op_delete_by_owner, id="delete_by_owner"),
    pytest.param(_op_load_effective, id="load_effective"),
    pytest.param(
        lambda dao, o, p, u, sid: _op_update(dao, o, p, u, sid, shareable=False),
        id="update",
    ),
    pytest.param(
        lambda dao, o, p, u, sid: _op_update(dao, o, p, u, sid, shareable=True),
        id="update_shareable",
    ),
    pytest.param(
        lambda dao, o, p, u, sid: _op_delete(dao, o, p, u, sid, shareable=False),
        id="delete",
    ),
    pytest.param(
        lambda dao, o, p, u, sid: _op_delete(dao, o, p, u, sid, shareable=True),
        id="delete_shareable",
    ),
    pytest.param(_op_set_availability, id="set_availability"),
    pytest.param(_op_tenancy_check, id="tenancy_check"),
    pytest.param(_op_webhook_secret, id="webhook_secret"),
]


@pytest.mark.parametrize("operation", _DAO_READER_CASES)
async def test_no_vault_operation_reads_changes_or_deletes_platform_secret(
    org, operation
):
    seeded, _ = org
    dao = SecretsDAO()
    secret_id, before, payload = await _seed_platform_secret(
        dao, seeded.organization_id
    )

    await operation(
        dao,
        seeded.organization_id,
        seeded.project_ids[0],
        seeded.owner_id,
        secret_id,
    )

    after = await _rows(
        "SELECT id, data, name, availability FROM secrets WHERE id = :id",
        {"id": secret_id},
    )
    assert after == before
    assert (
        await dao.get_platform_secret(
            organization_id=seeded.organization_id,
            kind=SecretKind.COMPOSIO_PROJECT,
        )
        == payload
    )


async def test_tenancy_check_refuses_project_owned_platform_kind_row(org):
    seeded, _ = org
    project_id = seeded.project_ids[0]
    row_id = uuid4()
    async with get_transactions_engine().session() as session:
        await session.execute(
            text(
                "INSERT INTO secrets (id, project_id, kind, data) VALUES "
                "(:id, :p, 'COMPOSIO_PROJECT', pgp_sym_encrypt(:data, :key))"
            ),
            {
                "id": row_id,
                "p": project_id,
                "data": '{"project_id":"p","api_key":"k"}',
                "key": env.agenta.crypt_key,
            },
        )
        with pytest.raises(SecretInvalidError):
            await check_secret_is_owned_by_project(
                session,
                project_id=project_id,
                bound_secret=row_id,
                target="endpoint",
            )


class _OneConnection:
    """An engine whose sessions and transactions are savepoints on one connection."""

    def __init__(self, connection):
        self._connection = connection

    @asynccontextmanager
    async def transaction(self):
        async with self._connection.begin_nested():
            yield self._connection

    @asynccontextmanager
    async def session(self):
        async with AsyncSession(
            bind=self._connection, join_transaction_mode="create_savepoint"
        ) as session:
            yield session


@asynccontextmanager
async def _before_the_migration():
    """The database without the newest kind, for one connection: the label has another name
    in a transaction that is rolled back, so parallel tests keep it."""
    async with get_transactions_engine().transaction() as connection:
        await connection.execute(
            text(
                "ALTER TYPE secretkind_enum "
                "RENAME VALUE 'COMPOSIO_PROJECT' TO 'NOT_MIGRATED_YET'"
            )
        )
        yield _OneConnection(connection)
        await connection.rollback()


async def test_owner_reads_work_before_the_migration_of_a_platform_kind(org):
    """The Helm chart starts the new pods before it runs the migrations."""
    seeded, _ = org
    org_id, project_id = seeded.organization_id, seeded.project_ids[0]
    async with _before_the_migration() as engine:
        dao = SecretsDAO(engine=engine)
        for owner in (
            _organization(org_id),
            _project(project_id),
            _user(org_id, seeded.user_ids["owner"]),
        ):
            assert await dao.list(owner=owner) == []
        effective = await dao.load_effective(project_id=project_id)
        assert (effective.secrets, effective.organization) == ([], [])
        async with engine.session() as session:
            with pytest.raises(SecretInvalidError):
                await check_secret_is_owned_by_project(
                    session,
                    project_id=project_id,
                    bound_secret=uuid4(),
                    target="endpoint",
                )
        assert (
            await dao.get_platform_secret(
                organization_id=org_id, kind=SecretKind.COMPOSIO_PROJECT
            )
            is None
        )


async def test_nothing_is_created_before_the_migration_of_a_platform_kind(org):
    """What `create` makes at the provider could not be stored, and its key would be lost."""
    seeded, _ = org

    async def _create():
        raise AssertionError("create must not run")

    async with _before_the_migration() as engine:
        with pytest.raises(SecretStorageError):
            await SecretsDAO(engine=engine).create_platform_secret_once(
                organization_id=seeded.organization_id,
                kind=SecretKind.COMPOSIO_PROJECT,
                create=_create,
            )


async def test_concurrent_create_platform_secret_once_creates_one_row(org, monkeypatch):
    seeded, _ = org
    dao = SecretsDAO()
    calls = 0
    find_data_key = dao._data_keys.of_owner

    async def _slow_of_owner(*args, **kwargs):
        found = await find_data_key(*args, **kwargs)
        # Long enough for another caller to take the lock, if the lookup gave it back.
        await asyncio.sleep(0.2)
        return found

    monkeypatch.setattr(dao._data_keys, "of_owner", _slow_of_owner)

    async def _create():
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.05)
        return {"project_id": f"prj_{calls}", "api_key": SENTINEL_KEY}

    results = await asyncio.gather(
        *[
            dao.create_platform_secret_once(
                organization_id=seeded.organization_id,
                kind=SecretKind.COMPOSIO_PROJECT,
                create=_create,
            )
            for _ in range(4)
        ]
    )

    assert calls == 1
    assert all(result == results[0] for result in results)
    rows = await _rows(
        "SELECT id FROM secrets WHERE organization_id = :o AND kind = 'COMPOSIO_PROJECT'",
        {"o": seeded.organization_id},
    )
    assert len(rows) == 1
    assert (
        await dao.get_platform_secret(
            organization_id=seeded.organization_id,
            kind=SecretKind.COMPOSIO_PROJECT,
        )
        == results[0]
    )


async def test_storing_a_created_secret_needs_no_second_connection(org, monkeypatch):
    seeded, _ = org
    dao = SecretsDAO()
    usual_session = dao.engine.session

    async def _create():
        def _full_pool():
            raise AssertionError("a second connection after the secret was made")

        monkeypatch.setattr(dao.engine, "session", _full_pool)
        return {"project_id": "prj_1", "api_key": SENTINEL_KEY}

    created = await dao.create_platform_secret_once(
        organization_id=seeded.organization_id,
        kind=SecretKind.COMPOSIO_PROJECT,
        create=_create,
    )
    monkeypatch.setattr(dao.engine, "session", usual_session)

    assert created == await dao.get_platform_secret(
        organization_id=seeded.organization_id, kind=SecretKind.COMPOSIO_PROJECT
    )


async def test_platform_secret_is_encrypted_at_rest(org):
    seeded, _ = org
    dao = SecretsDAO()
    await _seed_platform_secret(dao, seeded.organization_id)

    rows = await _rows(
        "SELECT data FROM secrets WHERE organization_id = :o AND kind = 'COMPOSIO_PROJECT'",
        {"o": seeded.organization_id},
    )
    assert len(rows) == 1
    raw = bytes(rows[0][0])
    assert SENTINEL_KEY.encode("utf-8") not in raw


async def test_other_organization_reads_none(org):
    seeded, other = org
    dao = SecretsDAO()
    await _seed_platform_secret(dao, seeded.organization_id)

    assert (
        await dao.get_platform_secret(
            organization_id=other.organization_id,
            kind=SecretKind.COMPOSIO_PROJECT,
        )
        is None
    )


async def test_bounded_lock_wait_raises_storage_error_and_leaves_no_row(
    org, monkeypatch
):
    seeded, _ = org
    dao = SecretsDAO()
    monkeypatch.setattr(dao_module, "PLATFORM_LOCK_TIMEOUT", "100ms")
    lock_key = (
        f"platform_secret:{SecretKind.COMPOSIO_PROJECT.value}:{seeded.organization_id}"
    )
    called = False

    async def _create():
        nonlocal called
        called = True
        return {"project_id": "prj_never", "api_key": SENTINEL_KEY}

    async with get_transactions_engine().transaction() as conn:
        await conn.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
            {"key": lock_key},
        )
        with pytest.raises(SecretStorageError) as excinfo:
            await dao.create_platform_secret_once(
                organization_id=seeded.organization_id,
                kind=SecretKind.COMPOSIO_PROJECT,
                create=_create,
            )

    error = excinfo.value
    assert error.__cause__ is None and error.__suppress_context__ is True
    assert called is False
    rows = await _rows(
        "SELECT 1 FROM secrets WHERE organization_id = :o AND kind = 'COMPOSIO_PROJECT'",
        {"o": seeded.organization_id},
    )
    assert rows == []


async def test_create_failure_passes_through_and_leaves_no_row(org):
    seeded, _ = org
    dao = SecretsDAO()

    async def _boom():
        raise RuntimeError("upstream create failed")

    with pytest.raises(RuntimeError, match="upstream create failed"):
        await dao.create_platform_secret_once(
            organization_id=seeded.organization_id,
            kind=SecretKind.COMPOSIO_PROJECT,
            create=_boom,
        )

    rows = await _rows(
        "SELECT 1 FROM secrets WHERE organization_id = :o AND kind = 'COMPOSIO_PROJECT'",
        {"o": seeded.organization_id},
    )
    assert rows == []


async def test_platform_secret_db_error_does_not_carry_key_text(org):
    seeded, _ = org
    dao = SecretsDAO()

    async def _create():
        return {"project_id": "prj_bad_org", "api_key": SENTINEL_KEY}

    # An unknown organization has no data key, so the insert binds the plaintext key as a
    # parameter of pgp_sym_encrypt, and the foreign key refuses the row.
    with pytest.raises(SecretStorageError) as excinfo:
        await dao.create_platform_secret_once(
            organization_id=uuid4(),
            kind=SecretKind.COMPOSIO_PROJECT,
            create=_create,
        )
    error = excinfo.value
    assert error.__cause__ is None and error.__suppress_context__ is True
    rendered = "".join(
        traceback.format_exception(type(error), error, error.__traceback__)
    )
    for text_ in (str(error), repr(error), rendered):
        assert SENTINEL_KEY not in text_

    # A stored value that cannot be decrypted fails the read the same way.
    await _seed_platform_secret(dao, seeded.organization_id)
    async with get_transactions_engine().session() as session:
        await session.execute(
            text("UPDATE secrets SET data = '\\x00' WHERE organization_id = :id"),
            {"id": seeded.organization_id},
        )
        await session.commit()
    with pytest.raises(SecretDoesNotOpen) as read_excinfo:
        await dao.get_platform_secret(
            organization_id=seeded.organization_id,
            kind=SecretKind.COMPOSIO_PROJECT,
        )
    read_error = read_excinfo.value
    assert read_error.__cause__ is None
    rendered = "".join(traceback.format_exception(read_error))
    assert SENTINEL_KEY not in rendered
    assert SENTINEL_KEY not in repr(read_error.__context__)


async def test_an_account_choice_never_names_a_platform_secret(org):
    seeded, _ = org
    await _seed_platform_secret(SecretsDAO(), seeded.organization_id)
    ((secret_id, user_id),) = await _rows(
        "SELECT s.id, o.owner_id FROM secrets s "
        "JOIN organizations o ON o.id = s.organization_id "
        "WHERE s.organization_id = :id",
        {"id": seeded.organization_id},
    )

    chosen = await AccountChoicesDAO().fetch_chosen_account(
        organization_id=seeded.organization_id,
        user_id=user_id,
        secret_id=secret_id,
        gateway_connection_id=None,
    )

    assert chosen is None
