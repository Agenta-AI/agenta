"""The Composio project key of an organization in the format with data keys: how it is
stored, how it is read without a project, how the command moves it, and what the cache holds.
On a real Postgres and a real Redis; Google Cloud KMS is a stand-in and every key is made up."""

import json
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import event

from oss.src.core.gateway.providers.composio.projects import (
    ComposioProjects,
    ComposioProjectSetupError,
)
from oss.src.core.secrets.dtos import SecretOwner
from oss.src.core.secrets.enums import SecretKind, SecretOwnerKind
from oss.src.core.secrets.services import VaultService
from oss.src.core.secrets.types import (
    MasterKeyNotAccepted,
    MasterKeyUnavailable,
    SecretDoesNotOpen,
)
from oss.src.core.triggers import utils as trigger_utils
from oss.src.core.triggers.dtos import TriggerWebhookRegistration
from oss.src.utils.env import env
from oss.tests.pytest.integration.secrets.test_secret_data_keys import (
    CRYPT_KEY,
    STATES,
    _crypt_key,  # noqa: F401
    _no_events,  # noqa: F401
    _process,
    _provider_key,
    database,  # noqa: F401
    engine,  # noqa: F401
    redis,  # noqa: F401
    refusals,  # noqa: F401
    world,  # noqa: F401
)
from oss.tests.pytest.integration.secrets.test_secret_data_keys_command import (
    move,  # noqa: F401
    run,  # noqa: F401
)
from oss.tests.pytest.utils.fake_kms import KMS_NAME, kms_error

# The imported fixtures are the parameters of the tests.
# ruff: noqa: F811

pytestmark = pytest.mark.integration

KIND = SecretKind.COMPOSIO_PROJECT
API_KEY = "made-up-composio-project-key"
WEBHOOK_SECRET = "made-up-composio-webhook-secret"
PAYLOAD = {"provider_project_id": "pr_1", "api_key": API_KEY}


async def _create(dao, organization_id, *, during=None):
    calls = []

    async def create():
        calls.append(1)
        if during is not None:
            await during()
        return PAYLOAD

    stored = await dao.create_platform_secret_once(
        organization_id=organization_id, kind=KIND, create=create
    )
    assert stored == PAYLOAD
    return len(calls)


async def _get(dao, organization_id):
    return await dao.get_platform_secret(organization_id=organization_id, kind=KIND)


async def _data_key_ids(world):
    return [row.id for row in await world.run("SELECT id FROM secret_data_keys")]


# -- write and read ----------------------------------------------------------------------


@pytest.mark.parametrize("state", STATES)
async def test_another_process_reads_the_key_in_every_state(world, state):
    process = _process(world, state)

    assert await _create(process(), world.organization) == 1

    # A cold process, with the organization id only: no project and no person.
    assert await _get(process(), world.organization) == PAYLOAD
    assert await _create(process(), world.organization) == 0
    [row] = await world.rows()
    assert API_KEY.encode() not in bytes(row.data)
    assert [row.data_key_id] == (
        [None] if state.startswith("old") else await _data_key_ids(world)
    )
    # The key of one organization does not open or name the one of another.
    other, _ = await world.new_organization()
    assert await _get(process(), other) is None


async def test_the_key_is_in_no_statement_and_no_parameter(world):
    seen = []

    def record(_c, _cursor, statement, parameters, *_):
        seen.append(f"{statement} {parameters!r}")

    sync_engine = world.engine._engine.sync_engine
    event.listen(sync_engine, "before_cursor_execute", record)
    try:
        await _create(world.dao(), world.organization)
        await _get(world.dao(), world.organization)
    finally:
        event.remove(sync_engine, "before_cursor_execute", record)

    everything = "\n".join(seen)
    for secret in (API_KEY, CRYPT_KEY, "pgp_sym"):
        assert secret not in everything


async def test_a_key_copied_to_another_organization_does_not_open(world, refusals):
    await _create(world.dao(), world.organization)
    other, other_project = await world.new_organization()
    await world.dao().create(
        owner=SecretOwner(kind=SecretOwnerKind.PROJECT, id=other_project),
        create_secret_dto=_provider_key(),
    )
    await world.run(
        "INSERT INTO secrets (id, kind, data, data_key_id, organization_id) "
        "SELECT :id, kind, data, data_key_id, :other FROM secrets "
        "WHERE organization_id = :organization",
        id=uuid4(),
        other=other,
        organization=world.organization,
    )

    with pytest.raises(SecretDoesNotOpen):
        await _get(world.dao(), other)
    assert refusals


# -- the master key gives no answer --------------------------------------------------------


async def test_no_project_is_made_when_the_key_could_not_be_stored(world):
    world.kms.failure = kms_error(503, "UNAVAILABLE")
    called = []

    async def create():
        called.append(1)
        return PAYLOAD

    with pytest.raises(MasterKeyUnavailable):
        await world.dao().create_platform_secret_once(
            organization_id=world.organization, kind=KIND, create=create
        )

    assert called == []
    assert await world.rows() == []


@pytest.mark.parametrize("problem", ["KMS is down", "only KMS counts"])
async def test_a_key_that_does_not_open_never_leads_to_the_shared_key(world, problem):
    if problem == "KMS is down":
        await _create(world.dao(), world.organization)
        dao, error = world.dao(), MasterKeyUnavailable
        world.kms.failure = kms_error(503, "UNAVAILABLE")
    else:
        await _create(world.dao(kms=False), world.organization)
        dao, error = world.dao(), MasterKeyNotAccepted

    with pytest.raises(error):
        await _get(dao, world.organization)
    projects = ComposioProjects(
        shared_api_key="shared-key",
        api_url="https://composio.test/api",
        vault=VaultService(secrets_dao=dao),
        project_organization=None,
    )
    with pytest.raises(ComposioProjectSetupError):
        await projects.project(organization_id=world.organization)


# -- the command that moves stored secrets ---------------------------------------------------


async def test_the_command_moves_the_key_and_back(world, run):
    await _create(world.former_dao(), world.organization)
    assert (await world.rows())[0].data_key_id is None

    code, output = await run("replace")
    assert code == 0, output
    assert [row.data_key_id for row in await world.rows()] == await _data_key_ids(world)
    assert await _get(world.dao(kms=False), world.organization) == PAYLOAD

    code, output = await run("replace", kms=True, local_key_allowed=True)
    assert code == 0, output
    [name] = await world.run("SELECT master_key_name FROM secret_data_keys")
    assert name[0] == KMS_NAME
    assert await _get(world.dao(), world.organization) == PAYLOAD

    code, output = await run(
        "replace", "--master-key", "local", kms=True, local_key_allowed=True
    )
    assert code == 0, output
    assert await _get(world.dao(kms=False), world.organization) == PAYLOAD


async def test_the_migration_job_moves_the_key_once(world, move):
    await _create(world.former_dao(), world.organization)

    assert "moved 1 secrets" in await move()
    [row] = await world.rows()
    assert [row.data_key_id] == await _data_key_ids(world)
    assert API_KEY.encode() not in bytes(row.data)
    assert await _get(world.dao(kms=False), world.organization) == PAYLOAD
    assert await _create(world.dao(kms=False), world.organization) == 0

    assert await move() == ""
    assert await world.rows() == [row]


@pytest.mark.parametrize("before", ["no data key", "a data key"])
async def test_a_move_while_composio_makes_the_project(world, run, before):
    """The project is made once, and its key is stored with the data key of after."""
    if before == "a data key":
        await world.add_local_data_key()

    async def move():
        code, output = await run("replace")
        assert code == 0, output

    assert await _create(world.dao(kms=False), world.organization, during=move) == 1

    [row] = await world.rows()
    assert [row.data_key_id] == await _data_key_ids(world)
    assert await _get(world.dao(kms=False), world.organization) == PAYLOAD


# -- the cache -------------------------------------------------------------------------------


async def test_redis_holds_neither_the_project_key_nor_the_webhook_secret(
    world, redis, monkeypatch
):
    monkeypatch.setattr(env.composio, "webhook_url", "https://api.example.org/events/")
    vault = VaultService(secrets_dao=world.dao())
    await _create(world.dao(), world.organization)
    projects = ComposioProjects(
        shared_api_key="shared-key",
        api_url="https://composio.test/api",
        vault=vault,
        project_organization=None,
    )

    class _Adapter:
        async def ensure_webhook_subscription(self, *, webhook_url, scope):
            credentials = await projects.credentials(scope=scope)
            assert credentials.api_key == API_KEY
            return TriggerWebhookRegistration(
                secret=WEBHOOK_SECRET, webhook_url=webhook_url
            )

    resolver = trigger_utils.WebhookSecretResolver(
        adapter_registry=SimpleNamespace(get=lambda _key: _Adapter()),
        projects=projects,
    )
    for _ in range(2):
        secret = await resolver.resolve(organization_id=world.organization)
        assert secret == WEBHOOK_SECRET
    # The one place where the vault caches rows.
    assert await vault.list_secrets(project_id=world.project) == []

    cached = {}
    async for name in redis.scan_iter("*"):
        if await redis.type(name) == b"string":
            cached[name] = await redis.get(name)
    assert [name for name in cached if str(world.organization).encode() in name]
    assert [name for name in cached if str(world.project).encode() in name]
    for name, value in cached.items():
        for secret in (API_KEY, WEBHOOK_SECRET):
            assert secret.encode() not in name + value
            assert json.dumps(secret).encode() not in value
