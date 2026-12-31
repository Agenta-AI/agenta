"""Data keys in process memory: the answer table, the time limits, which master key counts,
and the start check."""

import asyncio
from contextvars import ContextVar
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest

import oss.src.core.secrets.data_keys as data_keys
import oss.src.core.secrets.security_log as security_log
from oss.src.core.secrets.data_keys import DataKeyRing
from oss.src.core.secrets.dtos import WrappedDataKey
from oss.src.core.secrets.types import (
    DataKeyDoesNotOpen,
    MasterKeyNotAccepted,
    MasterKeyRefused,
    MasterKeyMisconfigured,
    MasterKeyUnavailable,
)
from oss.tests.pytest.utils.fake_kms import KMS_NAME, FakeKms, kms_error

pytestmark = pytest.mark.anyio

CRYPT_KEY = "a crypt key that is long enough for a test"
OTHER_KMS_NAME = KMS_NAME + "-other"


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
def warnings(monkeypatch):
    lines = []

    class Log:
        def warning(self, message, **_):
            lines.append(message)

    monkeypatch.setattr(data_keys, "log", Log())
    return lines


@pytest.fixture
def refusals(monkeypatch):
    lines = []

    class Log:
        def warning(self, _message, **fields):
            lines.append(fields)

    monkeypatch.setattr(security_log, "log", Log())
    return lines


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class World:
    """A ring on a stand-in KMS, with one data key that nobody has unwrapped yet."""

    def __init__(self, **settings):
        self.kms = FakeKms()
        self.clock = Clock()
        self.settings = settings
        self.ring = self.new_ring()

    def new_ring(self):
        return DataKeyRing(
            crypt_key=CRYPT_KEY,
            kms=self.kms.master_key(),
            clock=self.clock,
            **self.settings,
        )

    async def wrapped(self):
        wrapped, self.data_key = await self.new_ring().new_data_key(
            organization_id=uuid4(), master_key_names=[KMS_NAME]
        )
        self.kms.calls.clear()
        return wrapped


def _down(_request):
    return httpx.Response(503)


async def test_a_data_key_is_used_for_five_minutes():
    world = World()
    wrapped = await world.wrapped()
    assert await world.ring.unwrap(wrapped) == world.data_key
    world.clock.now += 299
    await world.ring.unwrap(wrapped)
    assert len(world.kms.calls) == 1
    world.clock.now += 1
    await world.ring.unwrap(wrapped)
    assert len(world.kms.calls) == 2


async def test_unavailable_keeps_a_known_key_for_sixty_minutes(warnings):
    world = World()
    wrapped = await world.wrapped()
    await world.ring.unwrap(wrapped)
    world.kms.failure = _down
    world.kms.calls.clear()

    world.clock.now += 300
    assert await world.ring.unwrap(wrapped) == world.data_key
    assert len(world.kms.calls) == 2 and len(warnings) == 1
    world.clock.now += 9
    await world.ring.unwrap(wrapped)
    assert len(world.kms.calls) == 2, "the next try waits ten seconds"
    world.clock.now += 1
    await world.ring.unwrap(wrapped)
    assert len(world.kms.calls) == 4

    world.clock.now = 1000 + 3599
    assert await world.ring.unwrap(wrapped) == world.data_key
    world.clock.now = 1000 + 3600
    with pytest.raises(MasterKeyUnavailable):
        await world.ring.unwrap(wrapped)
    assert world.ring._entries == {}


async def test_the_longer_use_ends_when_kms_answers_again(warnings):
    world = World()
    wrapped = await world.wrapped()
    await world.ring.unwrap(wrapped)
    world.clock.now += 300
    world.kms.failure = _down
    await world.ring.unwrap(wrapped)
    world.clock.now += 10
    world.kms.failure = lambda _: httpx.Response(403)
    with pytest.raises(MasterKeyRefused):
        await world.ring.unwrap(wrapped)


async def test_unavailable_with_no_known_key_fails():
    world = World()
    wrapped = await world.wrapped()
    world.kms.failure = _down
    with pytest.raises(MasterKeyUnavailable):
        await world.ring.unwrap(wrapped)


@pytest.mark.parametrize(
    "failure, change, expected",
    [
        (lambda _: httpx.Response(403), {}, MasterKeyRefused),
        (kms_error(400, "INVALID_ARGUMENT"), {}, DataKeyDoesNotOpen),
        # A disabled key version. It can be enabled again.
        (kms_error(400, "FAILED_PRECONDITION"), {}, MasterKeyRefused),
        (None, {"plaintextCrc32c": "1"}, MasterKeyRefused),
        (None, {"plaintext": "AAAA", "plaintextCrc32c": "@SHORT@"}, MasterKeyRefused),
    ],
)
async def test_every_other_answer_drops_the_key(failure, change, expected):
    from oss.src.core.secrets.master_keys import _crc32c

    if change.get("plaintextCrc32c") == "@SHORT@":
        change = {**change, "plaintextCrc32c": _crc32c(bytes(3))}
    world = World()
    wrapped = await world.wrapped()
    await world.ring.unwrap(wrapped)
    world.clock.now += 300
    world.kms.failure, world.kms.change_answer = failure, change
    with pytest.raises(expected):
        await world.ring.unwrap(wrapped)
    # An outage right after does not bring the dropped key back.
    world.kms.failure, world.kms.change_answer = _down, {}
    with pytest.raises(MasterKeyUnavailable):
        await world.ring.unwrap(wrapped)


async def test_a_key_that_nobody_asks_for_leaves_the_memory(monkeypatch):
    monkeypatch.setattr(data_keys, "MAX_SECONDS", 0.02)
    world = World()
    await world.ring.unwrap(await world.wrapped())
    assert len(world.ring._entries) == 1
    await asyncio.sleep(0.1)
    assert world.ring._entries == {}


async def test_callers_at_once_share_one_request():
    world = World()
    wrapped = await world.wrapped()
    first = asyncio.ensure_future(world.ring.unwrap(wrapped))
    others = [asyncio.ensure_future(world.ring.unwrap(wrapped)) for _ in range(4)]
    await asyncio.sleep(0)
    first.cancel()
    assert await asyncio.gather(*others) == [world.data_key] * 4
    assert len(world.kms.calls) == 1


async def test_a_refused_data_key_names_each_caller(refusals, monkeypatch):
    world = World()
    wrapped = await world.wrapped()
    world.kms.failure = kms_error(403, "PERMISSION_DENIED")
    caller = ContextVar("caller")
    monkeypatch.setattr(security_log, "get_request_access", caller.get)
    monkeypatch.setattr(security_log, "_workload", "api")

    async def read(user):
        caller.set(SimpleNamespace(principal=SimpleNamespace(id=user)))
        with pytest.raises(MasterKeyRefused):
            await world.ring.unwrap(wrapped)

    await asyncio.gather(read("first"), read("second"))
    assert len(world.kms.calls) == 1
    assert sorted(line["principal_id"] for line in refusals) == ["first", "second"]
    for line in refusals:
        assert line["organization_id"] == str(wrapped.organization_id)
        assert line["data_key_id"] == str(wrapped.id)
        assert line["workload"] == "api"
        assert line["reason"] == "the master key refused the data key"


async def test_changed_wrapped_bytes_or_another_place_never_use_the_memory(refusals):
    world = World()
    wrapped = await world.wrapped()
    await world.ring.unwrap(wrapped)
    last = wrapped.wrapped_key[-1]
    other_bytes = wrapped.wrapped_key[:-1] + bytes([last ^ 1])
    for change in (
        {"wrapped_key": other_bytes},
        {"organization_id": uuid4()},
        {"id": uuid4()},
    ):
        with pytest.raises(DataKeyDoesNotOpen) as caught:
            await world.ring.unwrap(wrapped.model_copy(update=change))
        assert refusals[-1]["data_key_id"] == str(caught.value.data_key_id)


# -- which master key counts ----------------------------------------------------------


async def _locally_wrapped(crypt_key=CRYPT_KEY) -> WrappedDataKey:
    ring = DataKeyRing(crypt_key=crypt_key)
    local = await ring._local_master_key()
    organization_id, data_key_id = uuid4(), uuid4()
    return WrappedDataKey(
        id=data_key_id,
        organization_id=organization_id,
        wrapped_key=await local.wrap(
            key=bytes(32), organization_id=organization_id, data_key_id=data_key_id
        ),
        master_key_name=local.name,
    )


async def test_with_kms_a_local_data_key_and_the_old_format_are_refused(refusals):
    world = World()
    wrapped = await _locally_wrapped()
    with pytest.raises(MasterKeyNotAccepted):
        await world.ring.unwrap(wrapped)
    secret_id = uuid4()
    with pytest.raises(MasterKeyNotAccepted):
        world.ring.check_old_format_allowed(secret_ids=[secret_id])
    assert not world.ring.accepts_old_format

    data_key, old_value = refusals
    assert data_key["data_key_id"] == str(wrapped.id)
    assert data_key["organization_id"] == str(wrapped.organization_id)
    assert old_value["secret_ids"] == [str(secret_id)]
    assert (
        "only KMS counts" in data_key["reason"] and "old format" in old_value["reason"]
    )


async def test_each_read_next_to_kms_warns_while_the_move_is_on(warnings):
    world = World(local_key_allowed=True)
    wrapped = await _locally_wrapped()
    await world.ring.unwrap(wrapped)
    await world.ring.unwrap(wrapped)
    world.ring.check_old_format_allowed(secret_ids=[uuid4()])
    assert len(warnings) == 3
    assert world.kms.calls == []


async def test_the_local_master_key_needs_no_warning_without_kms(warnings):
    ring = DataKeyRing(crypt_key=CRYPT_KEY)
    assert (await ring.unwrap(await _locally_wrapped())).key == bytes(32)
    ring.check_old_format_allowed(secret_ids=[uuid4()])
    assert warnings == []


async def test_a_master_key_that_the_settings_do_not_name_is_never_called(
    refusals, warnings
):
    world = World(local_key_allowed=True)
    wrapped = await world.wrapped()
    for name in (OTHER_KMS_NAME, "", "local:0000000000000000"):
        with pytest.raises(MasterKeyNotAccepted):
            await world.ring.unwrap(
                wrapped.model_copy(update={"master_key_name": name})
            )
    # The settings are named, so the operator knows what to change.
    assert "AGENTA_SECRETS_KMS_KEY_NAME" in refusals[0]["reason"]
    assert "AGENTA_CRYPT_KEY differs" in refusals[2]["reason"]
    assert {line["data_key_id"] for line in refusals} == {str(wrapped.id)}
    with pytest.raises(MasterKeyNotAccepted):
        await DataKeyRing(crypt_key=CRYPT_KEY).unwrap(wrapped)
    assert world.kms.calls == []


LOCAL, KMS, REFUSED = "local", "kms", "refused"


@pytest.mark.parametrize(
    "with_kms, local_key_allowed, master_key_names, expected",
    [
        (False, False, [], LOCAL),
        (False, False, ["local:00"], LOCAL),
        (False, False, [KMS_NAME], REFUSED),
        (True, True, [], LOCAL),
        (True, True, [OTHER_KMS_NAME], REFUSED),
        (True, False, [OTHER_KMS_NAME], REFUSED),
        (True, True, [KMS_NAME, OTHER_KMS_NAME], KMS),
        (True, False, [], KMS),
        (True, False, [KMS_NAME], KMS),
    ],
)
async def test_which_master_key_wraps_a_new_data_key(
    with_kms, local_key_allowed, master_key_names, expected
):
    kms = FakeKms()
    ring = DataKeyRing(
        crypt_key=CRYPT_KEY,
        kms=kms.master_key() if with_kms else None,
        local_key_allowed=local_key_allowed,
    )
    new = ring.new_data_key(organization_id=uuid4(), master_key_names=master_key_names)
    if expected == REFUSED:
        with pytest.raises(MasterKeyMisconfigured, match="AGENTA_SECRETS_KMS_KEY_NAME"):
            await new
    elif expected == LOCAL:
        wrapped, data_key = await new
        assert [wrapped.master_key_name] == await ring.local_master_key_names()
        assert (await ring.unwrap(wrapped)).key == data_key.key
        assert kms.calls == []
    else:
        wrapped, data_key = await new
        assert wrapped.master_key_name == KMS_NAME
        # The check after the wrap.
        assert [call.operation for call in kms.calls] == ["encrypt", "decrypt"]
        # The caller has not stored it yet.
        assert ring._entries == {}
        assert await ring.unwrap(wrapped) == data_key


async def test_a_new_data_key_that_does_not_come_back_the_same_is_refused():
    from base64 import b64encode

    from oss.src.core.secrets.master_keys import _crc32c

    world = World()
    other = bytes(32)
    world.kms.change_answer = {
        "plaintext": b64encode(other).decode(),
        "plaintextCrc32c": _crc32c(other),
    }
    with pytest.raises(MasterKeyRefused):
        await world.ring.new_data_key(organization_id=uuid4(), master_key_names=[])


# -- the start check ------------------------------------------------------------------


@pytest.mark.parametrize(
    "with_kms, local_key_allowed, counts, has_secrets, refusal",
    [
        (False, False, {}, True, None),
        (False, False, {KMS_NAME: 1}, True, "is not set"),
        (True, False, {}, False, None),
        (True, False, {}, True, "AGENTA_SECRETS_LOCAL_KEY_ALLOWED=true"),
        (True, False, {"local:00": 1}, True, "AGENTA_SECRETS_LOCAL_KEY_ALLOWED=true"),
        (True, True, {}, True, None),
        (True, False, {OTHER_KMS_NAME: 1}, True, "wrapped none"),
        (True, True, {OTHER_KMS_NAME: 1}, True, "wrapped none"),
        (True, False, {KMS_NAME: 1}, True, None),
    ],
)
async def test_the_settings_that_do_not_fit_the_database_stop_the_start(
    with_kms, local_key_allowed, counts, has_secrets, refusal, warnings, refusals
):
    ring = DataKeyRing(
        crypt_key=CRYPT_KEY,
        kms=FakeKms().master_key() if with_kms else None,
        local_key_allowed=local_key_allowed,
    )
    check = ring.check_start(counts=counts, has_secrets=has_secrets)
    if refusal is None:
        await check
        assert warnings == refusals == []
    else:
        with pytest.raises(MasterKeyMisconfigured, match=refusal) as raised:
            await check
        assert [line["reason"] for line in refusals] == [str(raised.value)]


async def test_one_unusable_data_key_warns_and_does_not_stop_the_start(warnings):
    ring = DataKeyRing(crypt_key=CRYPT_KEY, kms=FakeKms().master_key())
    await ring.check_start(
        counts={KMS_NAME: 5, OTHER_KMS_NAME: 1, "local:00": 1}, has_secrets=True
    )
    assert len(warnings) == 1


async def test_a_short_crypt_key_warns_and_an_empty_one_stops_the_start(
    warnings, refusals
):
    await DataKeyRing(crypt_key="short").check_start(counts={}, has_secrets=False)
    assert "32 characters" in warnings[0]
    with pytest.raises(MasterKeyMisconfigured, match="AGENTA_CRYPT_KEY"):
        await DataKeyRing(crypt_key="replace-me").check_start(
            counts={}, has_secrets=False
        )
    [refusal] = refusals
    assert "AGENTA_CRYPT_KEY is required" in refusal["reason"]


async def test_every_process_that_uses_data_keys_runs_the_start_check(monkeypatch):
    import entrypoints.routers as routers
    import entrypoints.worker_queues as worker_queues
    import entrypoints.worker_streams as worker_streams

    checked = []

    async def refuse(*, workload):
        checked.append(workload)
        raise MasterKeyMisconfigured(f"stop {workload}")

    async def nothing(*_, **__):
        return None

    for module in (routers, worker_queues, worker_streams):
        monkeypatch.setattr(module, "check_data_keys", refuse)
        for name in (
            "validate_required_env_vars",
            "validate_platform_runtime_key",
            "validate_private_port_keys",
            "validate_run_credential_deadline",
        ):
            if hasattr(module, name):
                monkeypatch.setattr(module, name, lambda: None)
    monkeypatch.setattr(routers, "check_for_new_core_migrations", nothing)
    monkeypatch.setattr(routers, "check_for_new_tracing_migrations", nothing)

    with pytest.raises(MasterKeyMisconfigured, match="stop api"):
        async with routers.lifespan():
            pass
    # A worker answers a failed start with 1.
    assert await worker_streams.main_async() == 1
    assert await worker_queues.main_async() == 1
    assert checked == ["api", "worker-streams", "worker-queues"]


async def test_the_process_reads_both_settings(monkeypatch):
    settings = data_keys.env.agenta
    monkeypatch.setattr(settings, "crypt_key", CRYPT_KEY)

    def ring(name, allowed):
        monkeypatch.setattr(data_keys, "_ring", None)
        monkeypatch.setattr(settings, "secrets_kms_key_name", name)
        monkeypatch.setattr(settings, "secrets_local_key_allowed", allowed)
        ring = data_keys.get_data_key_ring()
        assert data_keys.get_data_key_ring() is ring
        return ring

    assert ring(None, False).accepts_old_format
    assert ring(KMS_NAME, True).accepts_old_format
    strict = ring(KMS_NAME, False)
    assert not strict.accepts_old_format and strict._kms.name == KMS_NAME
    with pytest.raises(MasterKeyMisconfigured):
        ring("not a key name", False)
