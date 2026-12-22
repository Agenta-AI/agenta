"""`PrincipalsDAO` against Postgres: one statement per kind, active and inactive rules.

The cache is faked empty (a `FakeCache` that is never warm between the two halves of a
test), so every call reads Postgres.
"""

from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest

import oss.src.dbs.postgres.access.dao as dao_module
from oss.src.core.access.dtos import PrincipalKind, PrincipalRef
from oss.src.dbs.postgres.access.dao import PrincipalsDAO
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.tests.pytest.utils.cache import FakeCache
from oss.tests.pytest.utils.membership_seed import (
    delete_seeded_organization,
    execute,
    seed_organization,
)
from oss.tests.pytest.utils.principals import seed_api_key_with_missing_creator
from oss.tests.pytest.utils.statements import count_statements


pytestmark = pytest.mark.integration


@pytest.fixture
def fake_cache(monkeypatch):
    return FakeCache().install(monkeypatch, dao_module)


@pytest.fixture
async def seeded():
    organization = await seed_organization(members={"editor": "editor"})
    yield organization
    project_ids = organization.project_ids
    await execute(
        "DELETE FROM channel_agents WHERE project_id = ANY(CAST(:p AS uuid[]))",
        {"p": project_ids},
    )
    await execute(
        "DELETE FROM channel_connections WHERE project_id = ANY(CAST(:p AS uuid[]))",
        {"p": project_ids},
    )
    await execute(
        "DELETE FROM api_keys WHERE project_id = ANY(CAST(:p AS uuid[]))",
        {"p": project_ids},
    )
    await delete_seeded_organization(organization)


async def _api_key(
    *,
    project_id: UUID,
    created_by_id,
    expiration_date=None,
) -> UUID:
    key_id = uuid4()
    await execute(
        "INSERT INTO api_keys (id, prefix, hashed_key, project_id, created_by_id, "
        "rate_limit, hidden, expiration_date, created_at, updated_at) "
        "VALUES (:id, :prefix, 'x', :p, :u, 0, false, :exp, now(), now())",
        {
            "id": key_id,
            "prefix": f"m2dao{key_id.hex[:6]}",
            "p": project_id,
            "u": created_by_id,
            "exp": expiration_date,
        },
    )
    return key_id


async def _connection(*, project_id: UUID, flags=None, deleted: bool = False) -> UUID:
    connection_id = uuid4()
    await execute(
        "INSERT INTO channel_connections (id, project_id, channel, external_key, slug, "
        "flags, deleted_at) VALUES (:id, :p, 'slack', :ek, :slug, "
        "CAST(:flags AS jsonb), :deleted)",
        {
            "id": connection_id,
            "p": project_id,
            "ek": uuid4(),
            "slug": f"c-{connection_id.hex[:8]}",
            "flags": flags,
            "deleted": datetime.now(timezone.utc) if deleted else None,
        },
    )
    return connection_id


async def _binding(
    *,
    project_id: UUID,
    connection_id: UUID,
    created_by_id,
    flags=None,
    deleted: bool = False,
) -> UUID:
    agent_id = uuid4()
    await execute(
        "INSERT INTO channel_agents (id, project_id, connection_id, slug, flags, "
        "created_by_id, deleted_at) VALUES (:id, :p, :c, :slug, CAST(:flags AS jsonb), "
        ":u, :deleted)",
        {
            "id": agent_id,
            "p": project_id,
            "c": connection_id,
            "slug": f"a-{agent_id.hex[:8]}",
            "flags": flags,
            "u": created_by_id,
            "deleted": datetime.now(timezone.utc) if deleted else None,
        },
    )
    return agent_id


def _ref(kind: PrincipalKind, id_: UUID) -> PrincipalRef:
    return PrincipalRef(kind=kind, id=id_)


async def test_fetch_each_kind_active_and_inactive(seeded, fake_cache):
    dao = PrincipalsDAO(engine=get_transactions_engine())
    project_id = seeded.project_ids[0]
    editor = seeded.user_ids["editor"]

    human = await dao.fetch_principal(principal=_ref(PrincipalKind.HUMAN, editor))
    assert human.is_active and human.acting_user_id == editor
    assert human.project_id is None

    key = await _api_key(project_id=project_id, created_by_id=editor)
    record = await dao.fetch_principal(principal=_ref(PrincipalKind.API_KEY, key))
    assert record.is_active and record.project_id == project_id
    assert record.acting_user_id == editor and record.expires_at is None

    past = datetime.now(timezone.utc) - timedelta(days=1)
    expired = await _api_key(
        project_id=project_id, created_by_id=editor, expiration_date=past
    )
    record = await dao.fetch_principal(principal=_ref(PrincipalKind.API_KEY, expired))
    # Active: `decide` compares `expires_at` with the clock on every call.
    assert record.is_active and record.expires_at is not None

    null_creator = await _api_key(project_id=project_id, created_by_id=None)
    record = await dao.fetch_principal(
        principal=_ref(PrincipalKind.API_KEY, null_creator)
    )
    assert record.is_active is False

    connection = await _connection(project_id=project_id)
    binding = await _binding(
        project_id=project_id, connection_id=connection, created_by_id=editor
    )
    record = await dao.fetch_principal(
        principal=_ref(PrincipalKind.INSTALLATION, binding)
    )
    assert record.is_active and record.acting_user_id == editor
    assert record.project_id == project_id

    archived = await _binding(
        project_id=project_id,
        connection_id=connection,
        created_by_id=editor,
        deleted=True,
    )
    record = await dao.fetch_principal(
        principal=_ref(PrincipalKind.INSTALLATION, archived)
    )
    assert record.is_active is False

    inactive_binding = await _binding(
        project_id=project_id,
        connection_id=connection,
        created_by_id=editor,
        flags='{"is_active": false}',
    )
    record = await dao.fetch_principal(
        principal=_ref(PrincipalKind.INSTALLATION, inactive_binding)
    )
    assert record.is_active is False

    inactive_connection = await _connection(
        project_id=project_id, flags='{"is_active": false}'
    )
    on_inactive = await _binding(
        project_id=project_id,
        connection_id=inactive_connection,
        created_by_id=editor,
    )
    record = await dao.fetch_principal(
        principal=_ref(PrincipalKind.INSTALLATION, on_inactive)
    )
    assert record.is_active is False

    archived_connection = await _connection(project_id=project_id, deleted=True)
    on_archived = await _binding(
        project_id=project_id,
        connection_id=archived_connection,
        created_by_id=editor,
    )
    record = await dao.fetch_principal(
        principal=_ref(PrincipalKind.INSTALLATION, on_archived)
    )
    assert record.is_active is False

    for kind in PrincipalKind:
        assert await dao.fetch_principal(principal=_ref(kind, uuid4())) is None


async def test_api_key_with_missing_creator_user_is_inactive(seeded, fake_cache):
    dao = PrincipalsDAO(engine=get_transactions_engine())
    key = await seed_api_key_with_missing_creator(project_id=seeded.project_ids[0])
    record = await dao.fetch_principal(principal=_ref(PrincipalKind.API_KEY, key))
    assert record is not None
    assert record.is_active is False
    assert record.acting_user_id is not None  # the dangling creator id, kept as is


async def test_api_key_marked_deleted_is_inactive(seeded, fake_cache):
    dao = PrincipalsDAO(engine=get_transactions_engine())
    project_id = seeded.project_ids[0]
    editor = seeded.user_ids["editor"]
    account = await _service_account(project_id=project_id, role="viewer")
    legacy_key = await _api_key(project_id=project_id, created_by_id=editor)
    service_key = await _api_key(project_id=project_id, created_by_id=editor)
    await execute(
        "UPDATE api_keys SET service_account_id = :s WHERE id = :k",
        {"s": account, "k": service_key},
    )

    for key in (legacy_key, service_key):
        record = await dao.fetch_principal(principal=_ref(PrincipalKind.API_KEY, key))
        assert record.is_active is True

    await execute(
        "UPDATE api_keys SET deleted_at = now() WHERE id = ANY(CAST(:k AS uuid[]))",
        {"k": [legacy_key, service_key]},
    )
    fake_cache.store.clear()

    for key in (legacy_key, service_key):
        record = await dao.fetch_principal(principal=_ref(PrincipalKind.API_KEY, key))
        assert record.is_active is False


async def test_installation_without_creator_is_inactive(seeded, fake_cache):
    dao = PrincipalsDAO(engine=get_transactions_engine())
    project_id = seeded.project_ids[0]
    connection = await _connection(project_id=project_id)
    binding = await _binding(
        project_id=project_id, connection_id=connection, created_by_id=None
    )
    record = await dao.fetch_principal(
        principal=_ref(PrincipalKind.INSTALLATION, binding)
    )
    assert record is not None and record.is_active is False


async def test_fetch_principal_is_one_statement_per_kind(seeded, fake_cache):
    dao = PrincipalsDAO(engine=get_transactions_engine())
    project_id = seeded.project_ids[0]
    editor = seeded.user_ids["editor"]
    key = await _api_key(project_id=project_id, created_by_id=editor)
    connection = await _connection(project_id=project_id)
    binding = await _binding(
        project_id=project_id, connection_id=connection, created_by_id=editor
    )

    for ref in (
        _ref(PrincipalKind.HUMAN, editor),
        _ref(PrincipalKind.API_KEY, key),
        _ref(PrincipalKind.INSTALLATION, binding),
    ):
        with count_statements(get_transactions_engine()) as statements:
            await dao.fetch_principal(principal=ref)
        assert len(statements) == 1, (ref.kind, statements)

        # Warm: the second read is a cache hit and sends nothing.
        with count_statements(get_transactions_engine()) as statements:
            await dao.fetch_principal(principal=ref)
        assert statements == []


async def test_list_user_principals_reads_keys_bindings_and_projects(
    seeded, fake_cache
):
    dao = PrincipalsDAO(engine=get_transactions_engine())
    project_id = seeded.project_ids[0]
    editor = seeded.user_ids["editor"]
    key = await _api_key(project_id=project_id, created_by_id=editor)
    connection = await _connection(project_id=project_id)
    binding = await _binding(
        project_id=project_id, connection_id=connection, created_by_id=editor
    )

    with count_statements(get_transactions_engine()) as statements:
        snapshot = await dao.list_user_principals(user_id=editor)
    assert len(statements) == 1
    assert snapshot.api_key_ids == [key]
    assert snapshot.binding_ids == [binding]
    assert set(snapshot.project_ids) == set(seeded.project_ids)

    empty = await dao.list_user_principals(user_id=uuid4())
    assert (empty.api_key_ids, empty.binding_ids, empty.project_ids) == ([], [], [])


async def test_list_scope_principals_reads_projects_keys_and_bindings(
    seeded, fake_cache
):
    dao = PrincipalsDAO(engine=get_transactions_engine())
    project_id = seeded.project_ids[0]
    editor = seeded.user_ids["editor"]
    key = await _api_key(project_id=project_id, created_by_id=editor)
    connection = await _connection(project_id=project_id)
    binding = await _binding(
        project_id=project_id, connection_id=connection, created_by_id=editor
    )

    for kwargs in (
        {"organization_ids": [seeded.organization_id]},
        {"project_ids": [project_id]},
    ):
        with count_statements(get_transactions_engine()) as statements:
            snapshot = await dao.list_scope_principals(**kwargs)
        assert len(statements) == 1
        assert project_id in snapshot.project_ids
        assert snapshot.api_key_ids == [key]
        assert snapshot.binding_ids == [binding]

    empty = await dao.list_scope_principals(project_ids=[uuid4()])
    assert (empty.project_ids, empty.api_key_ids, empty.binding_ids) == ([], [], [])


async def _service_account(*, project_id: UUID, role: str, deleted=False) -> UUID:
    account_id = uuid4()
    await execute(
        "INSERT INTO service_accounts (project_id, id, name, role, deleted_at) "
        "VALUES (:p, :id, 'ci', :role, :deleted)",
        {
            "p": project_id,
            "id": account_id,
            "role": role,
            "deleted": datetime.now(timezone.utc) if deleted else None,
        },
    )
    return account_id


async def test_service_account_and_its_key_references(seeded, fake_cache):
    dao = PrincipalsDAO(engine=get_transactions_engine())
    project_id = seeded.project_ids[0]
    creator = seeded.user_ids["editor"]
    live = await _service_account(project_id=project_id, role="viewer")
    gone = await _service_account(project_id=project_id, role="viewer", deleted=True)
    key = await _api_key(project_id=project_id, created_by_id=creator)
    await execute(
        "UPDATE api_keys SET service_account_id = :s WHERE id = :k",
        {"s": live, "k": key},
    )

    account = await dao.fetch_principal(
        principal=_ref(PrincipalKind.SERVICE_ACCOUNT, live)
    )
    assert (
        account.is_active,
        account.role,
        account.project_id,
        account.acting_user_id,
        account.organization_id,
    ) == (True, "viewer", project_id, live, seeded.organization_id)

    deleted = await dao.fetch_principal(
        principal=_ref(PrincipalKind.SERVICE_ACCOUNT, gone)
    )
    assert deleted.is_active is False

    # A stored `(api_key, K)` reference to a service key acts as its account.
    reference = await dao.fetch_principal(principal=_ref(PrincipalKind.API_KEY, key))
    assert (reference.is_active, reference.role, reference.acting_user_id) == (
        True,
        "viewer",
        live,
    )

    scope = await dao.list_scope_principals(project_ids=[project_id])
    assert {live, gone} <= set(scope.service_account_ids)


async def test_binding_created_by_a_service_account_carries_its_role(
    seeded, fake_cache
):
    dao = PrincipalsDAO(engine=get_transactions_engine())
    project_id = seeded.project_ids[0]
    account = await _service_account(project_id=project_id, role="editor")
    connection = await _connection(project_id=project_id)
    binding = await _binding(
        project_id=project_id, connection_id=connection, created_by_id=account
    )

    record = await dao.fetch_principal(
        principal=_ref(PrincipalKind.INSTALLATION, binding)
    )
    assert (record.role, record.organization_id, record.acting_user_id) == (
        "editor",
        seeded.organization_id,
        account,
    )

    # A deleted account gives the binding no role.
    await execute(
        "UPDATE service_accounts SET deleted_at = now() WHERE id = :id", {"id": account}
    )
    await dao.invalidate_principal(principal=_ref(PrincipalKind.INSTALLATION, binding))
    record = await dao.fetch_principal(
        principal=_ref(PrincipalKind.INSTALLATION, binding)
    )
    assert record.role is None
