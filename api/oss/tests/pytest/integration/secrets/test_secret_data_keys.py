"""Data keys on a real Postgres and a real Redis: both stored formats through every read
and write, the races, the cache, and the start check.

A KMS-wrapped data key changes what every write of the install does. So these tests use a
database of their own, with the tables of the models. Google Cloud KMS is a stand-in."""

import asyncio
import json
import traceback
from types import SimpleNamespace
from uuid import uuid4

import asyncpg
import pytest
import redis.asyncio as aioredis
from fastapi import HTTPException
from sqlalchemy import event, text
from sqlalchemy.engine import make_url

import oss.src.core.secrets.security_log as security_log
import oss.src.dbs.postgres.secrets.dao as secrets_dao_module
import oss.src.core.secrets.services as services_module
import oss.src.utils.caching as caching
from agenta.sdk.agents.accounts import UserItem
from oss.src.core.access.context import clear_request_memo
from oss.src.core.account_choices.exceptions import (
    AccountDataUnreadable,
    AccountStorageError,
)
from oss.src.core.account_choices.service import AccountChoicesService
from oss.src.core.gateways.mcps.oauth.storage import grant_slug
from oss.src.core.secrets.context import set_crypt_key
from oss.src.core.secrets.data_keys import DataKeyRing
from oss.src.core.secrets.dtos import (
    CreateSecretDTO,
    SecretOwner,
    UpdateSecretDTO,
    WrappedDataKey,
)
from oss.src.core.secrets.enums import SecretAvailability, SecretKind, SecretOwnerKind
from oss.src.core.secrets.managed import ManagedSecretReadOnlyError, SecretManagementDTO
from oss.src.core.secrets.sealing import DataKey, close_value, open_value
from oss.src.core.secrets.services import VaultService
from oss.src.core.secrets.types import (
    DataKeyDoesNotOpen,
    SecretStorageError,
    MasterKeyNotAccepted,
    MasterKeyRefused,
    SecretDoesNotOpen,
    MasterKeyMisconfigured,
    MasterKeyUnavailable,
)
from oss.src.core.webhooks.exceptions import WebhookSecretNotReadableError
from oss.src.dbs.postgres.account_choices.dao import AccountChoicesDAO
from oss.src.dbs.postgres.account_choices.dbes import AccountChoiceDBE
from oss.src.dbs.postgres.folders.dbes import FolderDBE
from oss.src.dbs.postgres.gateway.connections.dbes import ConnectionDBE
from oss.src.dbs.postgres.gateways.mcps.dbes import MCPEndpointDBE
from oss.src.dbs.postgres.secrets.dao import SecretsDAO
from oss.src.dbs.postgres.secrets.data_keys import check_data_keys
from oss.src.dbs.postgres.secrets.dbes import (
    SecretDataKeyDBE,
    SecretProjectDBE,
    SecretsDBE,
)
from oss.src.dbs.postgres.shared.base import Base
from oss.src.dbs.postgres.shared.engine import TransactionsEngine
from oss.src.dbs.redis.shared.engine import get_cache_engine
from oss.src.dbs.postgres.webhooks.dao import WebhooksDAO
from oss.src.dbs.postgres.webhooks.dbes import WebhookSubscriptionDBE
from oss.src.dbs.postgres.workflows.dbes import WorkflowArtifactDBE
from oss.src.models.db_models import OrganizationDB, ProjectDB, UserDB
from oss.src.utils.env import env
from oss.src.utils.exceptions import intercept_exceptions
from oss.tests.pytest.utils.data_keys import (
    add_local_data_key,
    as_former_release,
    insert_data_key,
)
from oss.tests.pytest.utils.fake_kms import KMS_NAME, FakeKms, kms_error
from oss.tests.pytest.utils.organization_secrets import org_secret_payload
from oss.tests.pytest.utils.postgres import require_core_uri

pytestmark = pytest.mark.integration

CRYPT_KEY = "the crypt key of the data key tests, long enough"
VALUE = "sk-plain-value-of-the-data-key-tests"
NEW_VALUE = "sk-second-value-of-the-data-key-tests"

_TABLES = [
    model.__table__
    for model in (
        UserDB,
        OrganizationDB,
        ProjectDB,
        SecretDataKeyDBE,
        SecretsDBE,
        SecretProjectDBE,
        FolderDBE,
        WorkflowArtifactDBE,
        ConnectionDBE,
        AccountChoiceDBE,
        MCPEndpointDBE,
        WebhookSubscriptionDBE,
    )
]


async def _admin(core_uri: str, sql: str) -> None:
    uri = make_url(core_uri).set(drivername="postgresql")
    connection = await asyncpg.connect(uri.render_as_string(hide_password=False))
    try:
        await connection.execute(sql)
    finally:
        await connection.close()


@pytest.fixture(scope="module")
def database():
    # A module fixture runs before the layer's own guard, so it asks for the address itself.
    core_uri = require_core_uri()
    name = f"secret_data_keys_{uuid4().hex[:12]}"
    asyncio.run(_admin(core_uri, f'CREATE DATABASE "{name}"'))
    yield make_url(core_uri).set(database=name).render_as_string(False)
    asyncio.run(_admin(core_uri, f'DROP DATABASE "{name}" WITH (FORCE)'))


@pytest.fixture
async def engine(database, monkeypatch):
    monkeypatch.setattr(env.postgres, "uri_core", database)
    engine = TransactionsEngine()
    async with engine.transaction() as connection:
        for extension in ("pgcrypto", "ltree"):
            await connection.execute(
                text(f"CREATE EXTENSION IF NOT EXISTS {extension}")
            )
        await connection.run_sync(Base.metadata.create_all, tables=_TABLES)
    yield engine
    async with engine.transaction() as connection:
        await connection.execute(text("TRUNCATE users, organizations CASCADE"))
    await engine.close()


@pytest.fixture(autouse=True)
def _crypt_key():
    with set_crypt_key(crypt_key=CRYPT_KEY):
        yield


@pytest.fixture(autouse=True)
def _no_events(monkeypatch):
    async def no_publish(**_):
        return None

    monkeypatch.setattr(services_module, "_safe_publish", no_publish)


@pytest.fixture
def refusals(monkeypatch):
    """The fields of the log lines of refused values, for a request of one person."""
    lines = []
    access = SimpleNamespace(principal=SimpleNamespace(id="the caller"))
    monkeypatch.setattr(security_log, "get_request_access", lambda: access)
    log = SimpleNamespace(
        warning=lambda message, **fields: lines.append({"message": message, **fields})
    )
    monkeypatch.setattr(security_log, "log", log)
    yield lines
    assert all(line["principal_id"] == "the caller" for line in lines)


@pytest.fixture
async def redis():
    get_cache_engine()._r = None
    client = aioredis.from_url(env.redis.uri_volatile)
    yield client
    await client.aclose()
    if get_cache_engine()._r is not None:
        await get_cache_engine()._r.aclose()
    get_cache_engine()._r = None


class World:
    def __init__(self, engine):
        self.engine = engine
        self.kms = FakeKms()
        self.user = uuid4()

    async def run(self, sql, **params):
        async with self.engine.transaction() as connection:
            result = await connection.execute(text(sql), params)
            return result.all() if result.returns_rows else None

    async def seed(self):
        await self.run(
            "INSERT INTO users (id, uid, username, email) VALUES (:id, :uid, 'u', :uid)",
            id=self.user,
            uid=str(self.user),
        )
        self.organization, self.project = await self.new_organization()

    async def new_organization(self):
        organization, project = uuid4(), uuid4()
        await self.run(
            "INSERT INTO organizations (id, name, owner_id) VALUES (:id, 'o', :user)",
            id=organization,
            user=self.user,
        )
        await self.run(
            "INSERT INTO projects (id, project_name, organization_id) "
            "VALUES (:id, 'p', :o)",
            id=project,
            o=organization,
        )
        return organization, project

    def dao(self, kms=True, local_key_allowed=False, crypt_key=CRYPT_KEY) -> SecretsDAO:
        """A process of its own, with no key in memory."""
        return SecretsDAO(
            engine=self.engine,
            data_key_ring=DataKeyRing(
                crypt_key=crypt_key,
                kms=self.kms.master_key() if kms else None,
                local_key_allowed=local_key_allowed,
            ),
        )

    def former_dao(self, **settings) -> SecretsDAO:
        """A process of the former release, which stores the old format."""
        return as_former_release(self.dao(**{"kms": False, **settings}))

    async def add_local_data_key(self) -> DataKey:
        """A data key under the local master key, for an install without KMS."""
        return await add_local_data_key(
            self.engine, organization_id=self.organization, crypt_key=CRYPT_KEY
        )

    async def insert_data_key(self, data_key, wrapped_key, master_key_name):
        await insert_data_key(
            self.engine,
            data_key,
            wrapped_key=wrapped_key,
            master_key_name=master_key_name,
        )

    async def new_kms_data_key(self):
        ring = DataKeyRing(crypt_key=CRYPT_KEY, kms=self.kms.master_key())
        return await ring.new_data_key(
            organization_id=self.organization, master_key_names=[KMS_NAME]
        )

    def owner(self, kind) -> SecretOwner:
        if kind == "project":
            return SecretOwner(kind=SecretOwnerKind.PROJECT, id=self.project)
        if kind == "organization":
            return SecretOwner(kind=SecretOwnerKind.ORGANIZATION, id=self.organization)
        return SecretOwner.for_user(
            organization_id=self.organization, user_id=self.user
        )

    async def rows(self):
        return await self.run("SELECT id, data, data_key_id FROM secrets ORDER BY id")


@pytest.fixture
async def world(engine):
    world = World(engine)
    await world.seed()
    return world


def _provider_key(value=VALUE, slug=None) -> CreateSecretDTO:
    return CreateSecretDTO.model_validate(
        org_secret_payload(key=value, slug=slug or f"s-{uuid4().hex[:8]}")
    )


def _custom_secret(value=VALUE) -> CreateSecretDTO:
    return CreateSecretDTO.model_validate(
        {
            "slug": f"s-{uuid4().hex[:8]}",
            "header": {"name": "a secret"},
            "secret": {
                "kind": "custom_secret",
                "data": {"secret": {"format": "text", "content": value}},
            },
        }
    )


def _payload(owner_kind, value=VALUE):
    return _custom_secret(value) if owner_kind == "user" else _provider_key(value)


def _update(owner_kind, value):
    return UpdateSecretDTO(secret=_payload(owner_kind, value).secret.model_dump())


def _value(dto) -> str:
    data = dto.data
    return data.provider.key if hasattr(data, "provider") else data.secret.content


HEADER_UPDATE = UpdateSecretDTO.model_validate({"header": {"name": "renamed"}})


# -- each read path against each write path --------------------------------------------

STATES = ["old", "old next to KMS", "local", "local next to KMS", "kms"]


def _process(world, state):
    """How a process of an install in this state is set up."""
    dao = world.former_dao if state.startswith("old") else world.dao
    return lambda: dao(
        kms=state.endswith("KMS") or state == "kms",
        local_key_allowed=state.endswith("next to KMS"),
    )


async def _read_everywhere(dao, world, owner_kind, created) -> list:
    owner = world.owner(owner_kind)
    found = [
        await dao.get_by_id(owner=owner, secret_id=created.id),
        await dao.get_by_slug(owner=owner, secret_slug=created.slug),
        *await dao.list(owner=owner),
        *await dao.list_by_ids(owner=owner, secret_ids=[created.id]),
    ]
    if owner_kind == "organization":
        found += await dao.list(owner=owner, shareable=True)
        found.append(
            await dao.get_by_id(owner=owner, secret_id=created.id, shareable=True)
        )
    if owner_kind != "user":
        entry = await dao.load_effective(project_id=world.project)
        effective = await dao.open_effective(project_id=world.project, entry=entry)
        found += effective.secrets + effective.organization
    return found


@pytest.mark.parametrize("owner_kind", ["project", "organization", "user"])
@pytest.mark.parametrize("state", STATES)
async def test_every_read_opens_what_every_write_stored(world, state, owner_kind):
    process = _process(world, state)
    owner = world.owner(owner_kind)
    reads = {"project": 5, "organization": 7, "user": 4}[owner_kind]

    async def check(created, value, name=None):
        found = await _read_everywhere(process(), world, owner_kind, created)
        assert len(found) == reads
        for dto in found:
            assert (dto.id, _value(dto), dto.owner) == (created.id, value, owner)
            assert name is None or dto.header.name == name
        [(_, stored, data_key_id)] = await world.rows()
        assert value.encode() not in stored
        assert (data_key_id is None) == state.startswith("old")

    created = await process().create(
        owner=owner, create_secret_dto=_payload(owner_kind)
    )
    assert _value(created) == VALUE
    await check(created, VALUE)

    updated = await process().update(
        owner=owner,
        secret_id=created.id,
        update_secret_dto=_update(owner_kind, NEW_VALUE),
    )
    assert _value(updated) == NEW_VALUE
    await check(created, NEW_VALUE)
    await process().update(
        owner=owner, secret_id=created.id, update_secret_dto=HEADER_UPDATE
    )
    await check(created, NEW_VALUE, name="renamed")

    if owner_kind == "organization":
        limited = await process().set_availability(
            owner=owner,
            secret_id=created.id,
            availability=SecretAvailability.SELECTED_PROJECTS,
            project_ids=[world.project],
            user_id=world.user,
        )
        assert _value(limited) == NEW_VALUE
        await check(created, NEW_VALUE)

    deleted = await process().delete(owner=owner, secret_id=created.id)
    assert _value(deleted) == NEW_VALUE
    assert await world.rows() == []


async def test_sign_ins_open_in_both_formats(world):
    old, new = world.former_dao(), world.dao(local_key_allowed=True)
    owner = world.owner("project")
    slugs = []
    for dao in (old, new):
        created = await dao.create(
            owner=owner,
            create_secret_dto=CreateSecretDTO.model_validate(
                {
                    "slug": f"t-{uuid4().hex[:8]}",
                    "header": {"name": "a sign-in"},
                    "secret": {
                        "kind": "mcp_token",
                        "data": {"secret": {"format": "text", "content": VALUE}},
                    },
                }
            ),
        )
        slugs.append(created.slug)
        if dao is old:
            wrapped, data_key = await world.new_kms_data_key()
            await world.insert_data_key(data_key, wrapped.wrapped_key, KMS_NAME)
    assert [row[2] is None for row in await world.rows()] == [True, False]
    found = await new.list_sign_ins(owner=owner, slugs=slugs)
    assert len(found) == 2
    assert all(VALUE in secret.data.model_dump_json() for secret in found)


async def test_the_first_write_creates_the_data_key_of_the_organization(world):
    dao = world.dao(kms=False)
    owner = world.owner("project")
    old = await world.former_dao().create(
        owner=owner, create_secret_dto=_provider_key()
    )
    await dao.update(owner=owner, secret_id=old.id, update_secret_dto=HEADER_UPDATE)
    new = await dao.create(owner=owner, create_secret_dto=_provider_key(NEW_VALUE))
    [(data_key_id, name)] = await world.run(
        "SELECT id, master_key_name FROM secret_data_keys"
    )
    assert name.startswith("local:")
    assert {row.data_key_id for row in await world.rows()} == {data_key_id}
    # The former release reads the new format.
    found = {s.id: _value(s) for s in await world.former_dao().list(owner=owner)}
    assert found == {old.id: VALUE, new.id: NEW_VALUE}


async def test_with_kms_only_no_write_uses_the_old_format(world):
    """An owner that does not exist has no data key."""
    from oss.tests.pytest.utils.statements import count_statements

    nobody = SecretOwner(kind=SecretOwnerKind.PROJECT, id=uuid4())
    with count_statements(world.engine) as statements:
        with pytest.raises(SecretStorageError):
            await world.dao().create(owner=nobody, create_secret_dto=_provider_key())
    assert statements and not any("pgp_sym_encrypt" in str(s) for s in statements)


async def test_an_update_moves_an_old_row_when_the_organization_has_a_data_key(world):
    dao = world.dao(kms=False)
    owner = world.owner("project")
    created = await world.former_dao().create(
        owner=owner, create_secret_dto=_provider_key()
    )
    data_key = await world.add_local_data_key()

    assert _value(await dao.get_by_id(owner=owner, secret_id=created.id)) == VALUE
    await dao.update(owner=owner, secret_id=created.id, update_secret_dto=HEADER_UPDATE)
    [(_, _, data_key_id)] = await world.rows()
    assert data_key_id == data_key.id
    assert _value(await dao.get_by_id(owner=owner, secret_id=created.id)) == VALUE


async def test_an_update_of_the_kind_seals_for_the_new_kind(world):
    dao = world.dao()
    owner = world.owner("project")
    created = await dao.create(owner=owner, create_secret_dto=_provider_key())
    await dao.update(
        owner=owner,
        secret_id=created.id,
        update_secret_dto=UpdateSecretDTO(
            secret=_custom_secret(NEW_VALUE).secret.model_dump()
        ),
    )
    found = await dao.get_by_id(owner=owner, secret_id=created.id)
    assert (found.kind, _value(found)) == (SecretKind.CUSTOM_SECRET, NEW_VALUE)


# -- what Postgres sees ----------------------------------------------------------------


async def test_no_key_and_no_value_in_the_parameters_of_the_new_format(world):
    seen = []

    def record(_c, _cursor, statement, parameters, *_):
        seen.append(f"{statement} {parameters!r}")

    keys = []
    remember = DataKeyRing.remember

    dao = world.dao()
    dao._ring.remember = lambda wrapped, key: (
        keys.append(key.key),
        remember(dao._ring, wrapped, key),
    )
    sync_engine = world.engine._engine.sync_engine
    event.listen(sync_engine, "before_cursor_execute", record)
    try:
        created = await dao.create(
            owner=world.owner("project"), create_secret_dto=_provider_key()
        )
        await _read_everywhere(dao, world, "project", created)
        await dao.update(
            owner=world.owner("project"),
            secret_id=created.id,
            update_secret_dto=_update("project", NEW_VALUE),
        )
        await dao.delete(owner=world.owner("project"), secret_id=created.id)
    finally:
        event.remove(sync_engine, "before_cursor_execute", record)

    [key] = keys
    everything = "\n".join(seen)
    assert len(seen) > 8
    for secret in (CRYPT_KEY, VALUE, NEW_VALUE, repr(key)[2:-1], key.hex()):
        assert secret not in everything
    assert "pgp_sym" not in everything


async def test_a_warm_process_reads_the_new_format_with_one_statement(world):
    dao = world.dao()
    owner = world.owner("project")
    created = await dao.create(owner=owner, create_secret_dto=_provider_key())
    from oss.tests.pytest.utils.statements import count_statements

    world.kms.calls.clear()
    with count_statements(world.engine) as statements:
        await dao.get_by_id(owner=owner, secret_id=created.id)
        await dao.load_effective(project_id=world.project)
    assert len(statements) == 2
    assert world.kms.calls == []


# -- a value opens only in its own row -------------------------------------------------


async def test_a_value_copied_to_another_row_does_not_open(world, refusals):
    dao = world.dao()
    owner = world.owner("project")
    first = await dao.create(owner=owner, create_secret_dto=_provider_key())
    second = await dao.create(owner=owner, create_secret_dto=_provider_key(NEW_VALUE))
    await world.run(
        "UPDATE secrets SET data = (SELECT data FROM secrets WHERE id = :a) WHERE id = :b",
        a=first.id,
        b=second.id,
    )
    assert _value(await dao.get_by_id(owner=owner, secret_id=first.id)) == VALUE
    with pytest.raises(SecretDoesNotOpen):
        await dao.get_by_id(owner=owner, secret_id=second.id)
    [line] = refusals
    assert line["secret_id"] == str(second.id)
    assert line["organization_id"] == str(world.organization)
    entry = await dao.load_effective(project_id=world.project)
    with pytest.raises(SecretDoesNotOpen):
        await dao.open_effective(project_id=world.project, entry=entry)


async def test_a_row_moved_to_another_owner_does_not_open(world, refusals):
    dao = world.dao()
    created = await dao.create(
        owner=world.owner("project"), create_secret_dto=_provider_key()
    )
    organization, project = await world.new_organization()

    await world.run("UPDATE secrets SET project_id = :p", p=project)
    other = SecretOwner(kind=SecretOwnerKind.PROJECT, id=project)
    # The row names the data key of its former organization.
    with pytest.raises(SecretDoesNotOpen):
        await dao.get_by_id(owner=other, secret_id=created.id)
    with pytest.raises(SecretDoesNotOpen):
        await dao.load_effective(project_id=project)
    with pytest.raises(SecretStorageError):
        await dao.update(
            owner=other, secret_id=created.id, update_secret_dto=HEADER_UPDATE
        )
    get, effective, update = refusals
    assert get["organization_id"] == effective["organization_id"] == str(organization)
    assert get["secret_id"] == effective["secret_id"] == str(created.id)
    assert update["owner_id"] == str(project)
    assert update["secret_id"] == str(created.id)

    await world.run(
        "UPDATE secrets SET project_id = NULL, organization_id = :o",
        o=world.organization,
    )
    with pytest.raises(SecretDoesNotOpen):
        await dao.get_by_id(owner=world.owner("organization"), secret_id=created.id)


async def test_a_data_key_moved_to_another_organization_does_not_open(world):
    dao = world.dao()
    created = await dao.create(
        owner=world.owner("project"), create_secret_dto=_provider_key()
    )
    organization, project = await world.new_organization()
    await world.run("UPDATE secret_data_keys SET organization_id = :o", o=organization)
    await world.run("UPDATE secrets SET project_id = :p", p=project)
    with pytest.raises(SecretDoesNotOpen):
        await dao.get_by_id(
            owner=SecretOwner(kind=SecretOwnerKind.PROJECT, id=project),
            secret_id=created.id,
        )


# -- KMS strict ------------------------------------------------------------------------


async def test_with_kms_an_old_value_and_a_local_data_key_are_refused(world):
    owner = world.owner("project")
    old = await world.former_dao().create(
        owner=owner, create_secret_dto=_provider_key()
    )
    seen = []
    record = lambda _c, _cu, statement, parameters, *_: seen.append(repr(parameters))  # noqa: E731
    event.listen(world.engine._engine.sync_engine, "before_cursor_execute", record)
    with pytest.raises(SecretDoesNotOpen):
        await world.dao().get_by_id(owner=owner, secret_id=old.id)
    with pytest.raises(SecretDoesNotOpen):
        await world.dao().load_effective(project_id=world.project)
    event.remove(world.engine._engine.sync_engine, "before_cursor_execute", record)
    assert seen and CRYPT_KEY not in "".join(seen), "the key never left the process"
    moving = world.dao(local_key_allowed=True)
    assert _value(await moving.get_by_id(owner=owner, secret_id=old.id)) == VALUE

    await world.add_local_data_key()
    await world.dao(kms=False).update(
        owner=owner, secret_id=old.id, update_secret_dto=HEADER_UPDATE
    )
    with pytest.raises(SecretDoesNotOpen):
        await world.dao().get_by_id(owner=owner, secret_id=old.id)
    with pytest.raises(SecretDoesNotOpen):
        await world.dao().create(owner=owner, create_secret_dto=_provider_key())
    assert _value(await moving.get_by_id(owner=owner, secret_id=old.id)) == VALUE


async def test_a_process_without_the_kms_name_writes_nothing_when_kms_is_in_use(world):
    await world.dao().create(
        owner=world.owner("project"), create_secret_dto=_provider_key()
    )
    organization, project = await world.new_organization()
    with pytest.raises(MasterKeyMisconfigured, match="AGENTA_SECRETS_KMS_KEY_NAME"):
        await world.dao(kms=False).create(
            owner=SecretOwner(kind=SecretOwnerKind.PROJECT, id=project),
            create_secret_dto=_provider_key(),
        )
    assert len(await world.rows()) == 1


async def test_a_crypt_key_that_changed_is_an_error_and_not_an_empty_vault(world):
    owner = world.owner("project")
    created = await world.former_dao().create(
        owner=owner, create_secret_dto=_provider_key()
    )
    with set_crypt_key(crypt_key="another crypt key"):
        with pytest.raises(SecretDoesNotOpen) as caught:
            await world.dao(kms=False).get_by_id(owner=owner, secret_id=created.id)
    # The driver error holds the key.
    assert caught.value.__context__ is None


# -- races -------------------------------------------------------------------------------


async def test_processes_that_create_the_data_key_at_once_agree_on_one(world):
    owner = world.owner("project")
    created = await asyncio.gather(
        *(
            world.dao().create(owner=owner, create_secret_dto=_provider_key())
            for _ in range(5)
        )
    )
    [(count,)] = await world.run("SELECT count(*) FROM secret_data_keys")
    assert count == 1
    found = await world.dao().list(owner=owner)
    assert {s.id for s in found} == {s.id for s in created}
    assert {_value(s) for s in found} == {VALUE}


async def test_a_data_key_that_was_not_stored_is_not_in_memory(world, monkeypatch):
    dao = world.dao()

    async def fails(_wrapped):
        raise RuntimeError("the transaction rolled back")

    monkeypatch.setattr(dao._data_keys, "_insert", fails)
    with pytest.raises(RuntimeError):
        await dao.create(
            owner=world.owner("project"), create_secret_dto=_provider_key()
        )
    assert dao._ring._entries == {}
    assert await world.rows() == []


async def _replace_data_key(world, *, owner, started=None, go_on=None):
    """One transaction that replaces the data key: lock it, then the secrets, encrypt every
    value again, and delete the old data key."""
    wrapped, new = await world.new_kms_data_key()
    ring = DataKeyRing(crypt_key=CRYPT_KEY, kms=world.kms.master_key())
    async with world.engine.transaction() as connection:
        [old] = (
            await connection.execute(
                text("SELECT * FROM secret_data_keys FOR UPDATE"),
            )
        ).mappings()
        old_key = await ring.unwrap(WrappedDataKey.model_validate({**old}))
        if started is not None:
            started.set()
            await go_on()
        rows = (
            await connection.execute(
                text("SELECT id, kind, data FROM secrets FOR UPDATE")
            )
        ).all()
        await connection.execute(
            text("DELETE FROM secret_data_keys WHERE id = :id"), {"id": old["id"]}
        )
        await connection.execute(
            text(
                "INSERT INTO secret_data_keys "
                "(id, organization_id, wrapped_key, master_key_name) "
                "VALUES (:id, :organization_id, :wrapped_key, :master_key_name)"
            ),
            wrapped.model_dump(),
        )
        for secret_id, kind, sealed in rows:
            place = dict(
                secret_id=secret_id,
                owner=owner,
                kind=SecretKind[kind],
            )
            value = open_value(data_key=old_key, sealed=sealed, **place)
            await connection.execute(
                text("UPDATE secrets SET data = :d, data_key_id = :k WHERE id = :id"),
                {
                    "d": close_value(data_key=new, value=value, **place),
                    "k": new.id,
                    "id": secret_id,
                },
            )
    return new


@pytest.mark.parametrize("operation", ["create", "update", "delete"])
async def test_a_write_during_a_replacement_uses_the_new_data_key(world, operation):
    owner = world.owner("project")
    dao = world.dao()
    stored = await dao.create(owner=owner, create_secret_dto=_provider_key())
    started, waiting = asyncio.Event(), asyncio.Event()

    async def until_the_write_waits():
        await asyncio.wait_for(waiting.wait(), 5)
        await asyncio.sleep(0.3)

    replacement = asyncio.ensure_future(
        _replace_data_key(
            world, owner=owner, started=started, go_on=until_the_write_waits
        )
    )
    await started.wait()
    if operation == "create":
        write = dao.create(owner=owner, create_secret_dto=_provider_key(NEW_VALUE))
    elif operation == "update":
        write = dao.update(
            owner=owner,
            secret_id=stored.id,
            update_secret_dto=_update("project", NEW_VALUE),
        )
    else:
        write = dao.delete(owner=owner, secret_id=stored.id)
    write = asyncio.ensure_future(write)
    waiting.set()
    new = await replacement
    await write

    rows = await world.rows()
    assert {data_key_id for _, _, data_key_id in rows} <= {new.id}
    values = sorted(_value(s) for s in await world.dao().list(owner=owner))
    assert (
        values
        == {
            "create": sorted([VALUE, NEW_VALUE]),
            "update": [NEW_VALUE],
            "delete": [],
        }[operation]
    )


async def test_a_new_availability_uses_the_new_data_key(world):
    owner = world.owner("organization")
    dao = world.dao()
    stored = await dao.create(
        owner=owner,
        create_secret_dto=_provider_key(),
        availability=SecretAvailability.ALL_PROJECTS,
    )
    of_owner = dao._data_keys.of_owner
    loaded = []

    async def replaced_after_the_first_load(owner, *, create):
        loaded.append(await of_owner(owner, create=create))
        if len(loaded) == 1:
            await _replace_data_key(world, owner=owner)
        return loaded[-1]

    dao._data_keys.of_owner = replaced_after_the_first_load
    changed = await dao.set_availability(
        owner=owner,
        secret_id=stored.id,
        availability=SecretAvailability.SELECTED_PROJECTS,
        project_ids=[world.project],
        user_id=None,
    )
    assert _value(changed) == VALUE and len(loaded) == 2


async def test_a_replacement_waits_for_a_write_that_holds_the_data_key(world):
    """The other order: the write is inside its transaction when the replacement starts."""
    dao = world.dao()
    owner = world.owner("project")
    stored = await dao.create(owner=owner, create_secret_dto=_provider_key())
    loop = asyncio.get_running_loop()
    replacement = []

    def resolve(_stored, update):
        # Called under the row lock.
        replacement.append(loop.create_task(_replace_data_key(world, owner=owner)))
        return update

    locked = dao._locked

    async def slow_locked(session, **kwargs):
        found = await locked(session, **kwargs)
        await asyncio.sleep(0.2)
        return found

    dao._locked = slow_locked
    await dao.update(
        owner=owner,
        secret_id=stored.id,
        update_secret_dto=_update("project", NEW_VALUE),
        resolve_update=resolve,
    )
    new = await replacement[0]
    assert [row[2] for row in await world.rows()] == [new.id]
    assert [_value(s) for s in await world.dao().list(owner=owner)] == [NEW_VALUE]


async def test_the_database_refuses_a_row_with_a_data_key_that_is_gone(world):
    dao = world.dao()
    await dao.create(owner=world.owner("project"), create_secret_dto=_provider_key())
    with pytest.raises(Exception, match="fk_secrets_data_key_id"):
        await world.run("DELETE FROM secret_data_keys")


@pytest.mark.parametrize("change", ["moves", "is edited"])
@pytest.mark.parametrize("read", ["get", "effective"])
async def test_an_old_row_that_changes_between_the_two_queries(world, change, read):
    dao = world.dao(kms=False)
    owner = world.owner("project")
    created = await world.former_dao().create(
        owner=owner, create_secret_dto=_provider_key()
    )
    decrypt = dao._decrypt_old_format

    async def after_the_change(session, rows, **kwargs):
        if change == "moves":
            await world.add_local_data_key()
        await world.former_dao().update(
            owner=owner,
            secret_id=created.id,
            update_secret_dto=HEADER_UPDATE
            if change == "moves"
            else _update("project", NEW_VALUE),
        )
        return await decrypt(session, rows, **kwargs)

    dao._decrypt_old_format = after_the_change
    if read == "get":
        found = await dao.get_by_id(owner=owner, secret_id=created.id)
    else:
        entry = await dao.load_effective(project_id=world.project)
        [found] = entry.secrets
    # The value as it was when the first query ran.
    assert _value(found) == VALUE
    [(_, _, data_key_id)] = await world.rows()
    assert (data_key_id is not None) == (change == "moves")


async def test_the_delete_of_an_organization_takes_its_data_key(world):
    dao = world.dao()
    for kind in ("project", "organization", "user"):
        await dao.create(owner=world.owner(kind), create_secret_dto=_payload(kind))
    await world.run("DELETE FROM organizations WHERE id = :id", id=world.organization)
    assert await world.rows() == []
    assert await world.run("SELECT 1 FROM secret_data_keys") == []


# -- delete of a secret that does not open ---------------------------------------------


_MANAGEMENT = SecretManagementDTO(manager="starter-credits-bridge")


def _refuse_managed(stored):
    if stored.management is not None:
        raise ManagedSecretReadOnlyError()


@pytest.mark.parametrize("kind", ["project", "organization", "user"])
@pytest.mark.parametrize("broken", ["value", "data key"])
async def test_a_secret_that_does_not_open_can_be_deleted(
    world, refusals, broken, kind
):
    owner = world.owner(kind)
    dao = world.dao()
    created = await dao.create(owner=owner, create_secret_dto=_custom_secret())
    if broken == "data key":
        await world.run("UPDATE secret_data_keys SET wrapped_key = 'broken'")
        dao = world.dao()
    else:
        await world.run("UPDATE secrets SET data = 'broken'")
    with pytest.raises(SecretDoesNotOpen):
        await dao.get_by_id(owner=owner, secret_id=created.id)
    assert refusals[-1]["organization_id"] == str(world.organization)
    if broken == "value":
        assert refusals[-1]["owner_id"] == str(owner.id)

    deleted = await dao.delete(
        owner=owner, secret_id=created.id, authorize_delete=_refuse_managed
    )
    assert (deleted.id, deleted.slug, deleted.kind, deleted.data) == (
        created.id,
        created.slug,
        created.kind,
        {},
    )
    assert await world.rows() == []
    assert "without the check of a managed secret" in refusals[-1]["message"]
    assert refusals[-1]["secret_id"] == str(created.id)


@pytest.mark.parametrize(
    "stored, settings",
    [
        ("old", {"kms": True}),
        ("local", {"kms": True}),
        ("local", {"kms": False, "crypt_key": "another crypt key"}),
        ("old", {"kms": False, "crypt_key": "another crypt key"}),
        ("kms", {"kms": False}),
    ],
)
async def test_a_secret_that_only_the_settings_refuse_is_not_deleted(
    world, stored, settings
):
    """Its value is intact, so the check of a managed secret still counts. Another value
    that the settings of today open changes nothing."""
    owner = world.owner("project")
    stores = world.former_dao if stored == "old" else world.dao
    created = await stores(kms=stored == "kms").create(
        owner=owner, create_secret_dto=_provider_key(), management=_MANAGEMENT
    )
    with set_crypt_key(crypt_key=settings.get("crypt_key", CRYPT_KEY)):
        dao = world.dao(**settings)
        if stored == "old" and "crypt_key" in settings:
            await world.former_dao(**settings).create(
                owner=world.owner("user"), create_secret_dto=_custom_secret()
            )
        before = await world.rows()
        with pytest.raises(SecretDoesNotOpen):
            await dao.delete(
                owner=owner, secret_id=created.id, authorize_delete=_refuse_managed
            )
    assert await world.rows() == before


async def test_a_delete_checks_a_secret_that_opens_with_the_new_data_key(world):
    """The data key does not open, and another process replaces it before the row lock."""
    owner = world.owner("project")
    created = await world.dao().create(
        owner=owner, create_secret_dto=_provider_key(), management=_MANAGEMENT
    )
    dao = world.dao()
    of_owner = dao._data_keys.of_owner

    async def replaced_after_the_failure(owner, *, create):
        found = await of_owner(owner, create=create)
        await _replace_data_key(world, owner=owner)
        raise DataKeyDoesNotOpen(data_key_id=found.id)

    dao._data_keys.of_owner = replaced_after_the_failure
    with pytest.raises(SecretStorageError):
        await dao.delete(
            owner=owner, secret_id=created.id, authorize_delete=_refuse_managed
        )
    assert len(await world.rows()) == 1


@pytest.mark.parametrize("state", STATES)
async def test_a_managed_secret_that_opens_is_still_not_deleted(world, state):
    dao = _process(world, state)()
    owner = world.owner("project")
    created = await dao.create(
        owner=owner,
        create_secret_dto=_provider_key(),
        management=_MANAGEMENT,
    )
    with pytest.raises(ManagedSecretReadOnlyError):
        await dao.delete(
            owner=owner, secret_id=created.id, authorize_delete=_refuse_managed
        )
    assert len(await world.rows()) == 1


@pytest.mark.parametrize(
    "failure, expected",
    [
        (kms_error(503, "UNAVAILABLE"), MasterKeyUnavailable),
        (kms_error(403, "PERMISSION_DENIED"), MasterKeyRefused),
        # A disabled key version.
        (kms_error(400, "FAILED_PRECONDITION"), MasterKeyRefused),
    ],
)
async def test_a_failure_of_kms_deletes_nothing(world, failure, expected):
    owner = world.owner("project")
    created = await world.dao().create(owner=owner, create_secret_dto=_provider_key())
    world.kms.failure = failure
    with pytest.raises(expected):
        await world.dao().delete(
            owner=owner, secret_id=created.id, authorize_delete=_refuse_managed
        )
    assert len(await world.rows()) == 1


# -- the readers outside of the vault ------------------------------------------------------


class WebhookReader:
    """The webhook worker, which reads a subscription and its secret in one statement."""

    owner_kind = "project"
    kind = SecretKind.WEBHOOK_PROVIDER

    def __init__(self, world):
        self.world = world

    async def store(self, dao):
        created = await dao.create(
            owner=self.world.owner("project"),
            create_secret_dto=CreateSecretDTO.model_validate(
                {
                    "header": {"name": "webhook"},
                    "secret": {
                        "kind": "webhook_provider",
                        "data": {"provider": {"key": VALUE}},
                    },
                }
            ),
        )
        self.subscription = uuid4()
        await self.world.run(
            "INSERT INTO webhook_subscriptions (id, project_id, secret_id, data, flags) "
            "VALUES (:id, :p, :s, CAST(:data AS json), '{}')",
            id=self.subscription,
            p=self.world.project,
            s=created.id,
            data='{"url": "https://example.com/hook"}',
        )
        return created

    async def read(self, dao):
        webhooks = WebhooksDAO(engine=self.world.engine)
        webhooks._secrets_dao = dao
        found = await webhooks.fetch_subscription_with_secret(
            project_id=self.world.project, subscription_id=self.subscription
        )
        return found.secret

    @staticmethod
    def check_refusal(error, *, temporary):
        assert isinstance(error, WebhookSecretNotReadableError)
        assert error.temporary is temporary


class SignInReader:
    """The check whether a person's sign-in to an MCP server is ready."""

    owner_kind = "user"
    kind = SecretKind.OAUTH_GRANT

    def __init__(self, world):
        self.world = world

    async def store(self, dao):
        endpoint = uuid4()
        await self.world.run(
            "INSERT INTO mcps_endpoints (id, project_id, slug, auth_mode) "
            "VALUES (:id, :p, 'linear', 'OAUTH')",
            id=endpoint,
            p=self.world.project,
        )
        return await dao.create(
            owner=self.world.owner("user"),
            create_secret_dto=CreateSecretDTO.model_validate(
                {
                    "slug": grant_slug(endpoint),
                    "header": {"name": "linear"},
                    "secret": {
                        "kind": "oauth_grant",
                        "data": {
                            "grant": {
                                "server": "https://mcp.example.com",
                                "scopes": [],
                                "access_token": "a",
                                "account_name": VALUE,
                            }
                        },
                    },
                }
            ),
        )

    async def read(self, dao):
        choices = AccountChoicesDAO(engine=self.world.engine)
        choices._secrets_dao = dao
        [account] = await AccountChoicesService(account_choices_dao=choices).resolve(
            organization_id=self.world.organization,
            project_id=self.world.project,
            artifact_id=None,
            user_id=self.world.user,
            items=[
                UserItem(
                    item_key="mcp_server:user/linear",
                    kind="mcp_server",
                    match_text="linear",
                    paths=[],
                )
            ],
        )
        assert account.is_ready
        return account.name

    @staticmethod
    def check_refusal(error, *, temporary):
        # Only a sign-in that is lost may ask the person to sign in again.
        expected = (
            (MasterKeyUnavailable, MasterKeyRefused, AccountStorageError)
            if temporary
            else AccountDataUnreadable
        )
        assert isinstance(error, expected)


@pytest.fixture(params=[WebhookReader, SignInReader])
def reader(request, world, monkeypatch):
    monkeypatch.setattr(env.agenta, "crypt_key", CRYPT_KEY)
    return request.param(world)


@pytest.mark.parametrize("state", STATES)
async def test_a_reader_outside_of_the_vault_opens_every_format(world, reader, state):
    process = _process(world, state)
    await reader.store(process())
    [[_, _, data_key_id]] = await world.rows()
    assert (data_key_id is None) == state.startswith("old")
    assert await reader.read(process()) == VALUE


async def test_a_reader_outside_of_the_vault_refuses_what_the_vault_refuses(
    world, reader, refusals
):
    # An old value, when only KMS counts.
    created = await reader.store(world.former_dao())
    with pytest.raises(Exception) as caught:
        await reader.read(world.dao())
    # The person's sign-in is not lost: other settings open it.
    if isinstance(reader, SignInReader):
        assert isinstance(caught.value, MasterKeyNotAccepted)
    else:
        reader.check_refusal(caught.value, temporary=False)
    assert refusals[-1]["secret_ids"] == [str(created.id)]

    # The value of another row, under the right data key.
    wrapped, data_key = await world.new_kms_data_key()
    await world.insert_data_key(data_key, wrapped.wrapped_key, KMS_NAME)
    await world.run(
        "UPDATE secrets SET data = :value, data_key_id = :key",
        value=close_value(
            data_key=data_key,
            secret_id=uuid4(),
            owner=world.owner(reader.owner_kind),
            kind=reader.kind,
            value="{}",
        ),
        key=data_key.id,
    )
    with pytest.raises(Exception) as caught:
        await reader.read(world.dao())
    reader.check_refusal(caught.value, temporary=False)
    assert refusals[-1]["secret_id"] == str(created.id)

    # The data key of another organization.
    other, _ = await world.new_organization()
    await world.run("UPDATE secret_data_keys SET organization_id = :o", o=other)
    with pytest.raises(Exception) as caught:
        await reader.read(world.dao())
    reader.check_refusal(caught.value, temporary=False)
    assert "another organization" in refusals[-1]["reason"]


async def test_a_webhook_secret_opens_only_for_the_project_of_the_caller(
    world, monkeypatch
):
    monkeypatch.setattr(env.agenta, "crypt_key", CRYPT_KEY)
    reader = WebhookReader(world)
    created = await reader.store(world.dao())
    async with world.engine.session() as session:
        row = await session.get(SecretsDBE, created.id)
        key = await session.get(SecretDataKeyDBE, row.data_key_id)
    webhooks = WebhooksDAO(engine=world.engine)
    webhooks._secrets_dao = world.dao()

    # The query finds only secrets of the project. The value must refuse without it too.
    with pytest.raises(SecretDoesNotOpen):
        await webhooks._open_secret(row, key, world.organization, project_id=uuid4())
    opened = await webhooks._open_secret(
        row, key, world.organization, project_id=world.project
    )
    assert opened == VALUE


async def test_a_reader_outside_of_the_vault_during_a_failure_of_kms(world, reader):
    await reader.store(world.dao())
    world.kms.failure = kms_error(503, "UNAVAILABLE")
    with pytest.raises(Exception) as caught:
        await reader.read(world.dao())
    reader.check_refusal(caught.value, temporary=True)

    world.kms.failure = kms_error(403, "PERMISSION_DENIED")
    with pytest.raises(Exception) as caught:
        await reader.read(world.dao())
    # A later delivery does not help a webhook, and the person's sign-in is not lost.
    reader.check_refusal(caught.value, temporary=isinstance(reader, SignInReader))


async def test_a_reader_outside_of_the_vault_hides_the_key_of_a_failed_statement(
    world, reader, monkeypatch
):
    await reader.store(world.former_dao())
    monkeypatch.setattr(
        secrets_dao_module,
        "DECRYPT_OLD_FORMAT_SQL",
        "SELECT CAST(:key AS text), CAST(:values AS bytea[]) FROM no_such_table",
    )
    with pytest.raises(Exception) as caught:
        await reader.read(world.dao(kms=False))
    reader.check_refusal(caught.value, temporary=True)
    assert CRYPT_KEY not in "".join(traceback.format_exception(caught.value))


# -- the cache -------------------------------------------------------------------------


class Vault:
    """The vault service of one process, on the real cache."""

    def __init__(self, world, monkeypatch, **settings):
        monkeypatch.setattr(env.agenta.api.caching, "enabled", True)
        monkeypatch.setattr(caching, "random", lambda: 0.99)  # no early leak
        monkeypatch.setattr(env.agenta, "crypt_key", CRYPT_KEY)
        self.dao = world.dao(**settings)
        self.service = VaultService(self.dao)
        self.world = world
        self.loads = 0
        load = self.dao.load_effective

        async def counted(**kwargs):
            self.loads += 1
            return await load(**kwargs)

        self.dao.load_effective = counted

    async def values(self):
        clear_request_memo()
        found = await self.service.list_secrets(project_id=self.world.project)
        return [_value(secret) for secret in found]


async def _entry_name(redis, project):
    pattern = caching._pack(
        namespace="effective_secrets", project_id=str(project), pattern=True
    )
    names = [name async for name in redis.scan_iter(match=pattern)]
    assert len(names) == 1
    return names[0]


async def test_redis_holds_no_plain_value_and_no_data_key(world, redis, monkeypatch):
    vault = Vault(world, monkeypatch)
    for kind in ("project", "organization"):
        await vault.dao.create(
            owner=world.owner(kind), create_secret_dto=_provider_key()
        )
    assert await vault.values() == [VALUE]
    raw = await redis.get(await _entry_name(redis, world.project))
    assert VALUE.encode() not in raw and b"provider_key" in raw
    [entry] = vault.dao._ring._entries.values()
    from base64 import b64encode

    assert b64encode(entry.data_key.key) not in raw
    assert entry.data_key.key.hex().encode() not in raw

    # Another process opens the entry without a statement.
    other = Vault(world, monkeypatch)
    assert await other.values() == [VALUE] and other.loads == 0
    _, organization = await other.service.list_project_and_organization_secrets(
        organization_id=world.organization, project_id=world.project
    )
    assert [_value(secret) for secret in organization] == [VALUE]
    assert other.loads == 0


async def test_an_old_row_keeps_the_cache_entry_of_today(world, redis, monkeypatch):
    vault = Vault(world, monkeypatch, kms=False)
    await world.former_dao().create(
        owner=world.owner("project"), create_secret_dto=_provider_key()
    )
    await vault.values()
    raw = json.loads(await redis.get(await _entry_name(redis, world.project)))
    # The fields of the former release, so its pods read the entry.
    assert set(raw) == {"project_id", "organization_id", "secrets", "organization"}
    assert raw["secrets"][0]["data"]["provider"]["key"] == VALUE
    again = Vault(world, monkeypatch, kms=False)
    assert await again.values() == [VALUE] and again.loads == 0


async def test_with_kms_a_plain_cache_entry_is_refused_and_deleted(
    world, redis, monkeypatch
):
    old = Vault(world, monkeypatch, kms=False)
    await old.dao.create(
        owner=world.owner("project"), create_secret_dto=_provider_key()
    )
    await old.values()
    name = await _entry_name(redis, world.project)
    await world.run("DELETE FROM secrets")

    moving = Vault(world, monkeypatch, local_key_allowed=True)
    assert await moving.values() == [VALUE] and moving.loads == 0
    strict = Vault(world, monkeypatch)
    assert await strict.values() == [] and strict.loads == 1
    assert VALUE.encode() not in await redis.get(name)


@pytest.mark.parametrize("move", ["value", "entry", "organization", "broken"])
async def test_a_moved_cache_entry_does_not_open(
    world, redis, monkeypatch, refusals, move
):
    vault = Vault(world, monkeypatch)
    await vault.dao.create(
        owner=world.owner("project"), create_secret_dto=_provider_key()
    )
    await vault.dao.create(
        owner=world.owner("project"), create_secret_dto=_provider_key(NEW_VALUE)
    )
    assert sorted(await vault.values()) == sorted([VALUE, NEW_VALUE])
    name = await _entry_name(redis, world.project)
    raw = json.loads(await redis.get(name))
    other_organization, other_project = await world.new_organization()

    reader = Vault(world, monkeypatch)
    expected = sorted([VALUE, NEW_VALUE])
    if move == "value":
        first, second = raw["secrets"]
        first["sealed"], second["sealed"] = second["sealed"], first["sealed"]
    elif move == "entry":
        # The secrets of one project, offered as those of another one.
        raw["project_id"] = str(other_project)
        name = caching._pack(
            namespace="effective_secrets",
            project_id=str(other_project),
            key={"p": str(other_project)},
        )
        world.project = other_project
        expected = []
    elif move == "organization":
        raw["organization_id"] = str(other_organization)
    else:
        raw["data_key"]["wrapped_key"] = "YnJva2Vu"
    await redis.set(name, json.dumps(raw), px=60000)

    assert sorted(await reader.values()) == expected
    assert reader.loads == 1
    assert json.loads(await redis.get(name)) != raw
    assert refusals and all(line["message"] == "[secrets] refused" for line in refusals)


async def test_unavailable_kms_is_a_503_and_is_not_cached(world, redis, monkeypatch):
    import httpx

    writer = Vault(world, monkeypatch)
    await writer.dao.create(
        owner=world.owner("project"), create_secret_dto=_provider_key()
    )
    world.kms.failure = lambda _: httpx.Response(503)
    reader = Vault(world, monkeypatch)

    @intercept_exceptions()
    async def route():
        return await reader.values()

    for _ in range(2):
        with pytest.raises(HTTPException) as caught:
            await route()
        assert caught.value.status_code == 503
        assert "Try again in a few minutes" in caught.value.detail
    world.kms.failure = None
    assert await reader.values() == [VALUE]
    assert reader.loads == 3


# -- the start check on the database ---------------------------------------------------


async def _check(world, **settings):
    await check_data_keys(
        workload="test", ring=world.dao(**settings)._ring, engine=world.engine
    )


async def test_the_start_check_reads_the_database(world, monkeypatch):
    monkeypatch.setattr(security_log, "_workload", "unknown")
    # A new install starts with every setting.
    await _check(world, kms=False)
    assert security_log.get_workload() == "test"
    await _check(world)

    owner = world.owner("project")
    await world.former_dao().create(owner=owner, create_secret_dto=_provider_key())
    await _check(world, kms=False)
    await _check(world, local_key_allowed=True)
    with pytest.raises(MasterKeyMisconfigured, match="LOCAL_KEY_ALLOWED=true"):
        await _check(world)

    wrapped, data_key = await world.new_kms_data_key()
    await world.insert_data_key(data_key, wrapped.wrapped_key, KMS_NAME)
    await _check(world)
    with pytest.raises(MasterKeyMisconfigured, match="is not set"):
        await _check(world, kms=False)
    await world.run("UPDATE secret_data_keys SET master_key_name = 'projects/other'")
    with pytest.raises(MasterKeyMisconfigured, match="wrapped none"):
        await _check(world)


async def test_the_start_check_before_the_migration_job(world):
    owner = world.owner("project")
    try:
        # A new install: no table at all.
        await world.run("ALTER TABLE secret_data_keys RENAME TO away_keys")
        await world.run("ALTER TABLE secrets RENAME TO away_secrets")
        await _check(world, kms=False)
        await _check(world)
        # An upgrade: secrets, but no table for data keys yet.
        await world.run("ALTER TABLE away_secrets RENAME TO secrets")
        await world.run(
            "INSERT INTO secrets (id, kind, project_id, data) "
            "VALUES (:id, 'PROVIDER_KEY', :p, 'x')",
            id=uuid4(),
            p=owner.id,
        )
        await _check(world, kms=False)
        await _check(world, local_key_allowed=True)
        with pytest.raises(MasterKeyMisconfigured):
            await _check(world)
    finally:
        await world.run("ALTER TABLE IF EXISTS away_secrets RENAME TO secrets")
        await world.run("ALTER TABLE IF EXISTS away_keys RENAME TO secret_data_keys")


async def test_a_database_error_stops_the_start():
    class Down:
        def transaction(self):
            raise ConnectionError("the database is down")

    with pytest.raises(ConnectionError):
        await check_data_keys(
            workload="test", ring=DataKeyRing(crypt_key=CRYPT_KEY), engine=Down()
        )
