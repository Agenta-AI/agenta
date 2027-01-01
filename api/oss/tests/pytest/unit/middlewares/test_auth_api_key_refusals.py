"""The limit on refused API keys.

A refused key counts in three Redis counters (all refusals, its key prefix, its
project). Above a limit the refusal is a 429 with `Retry-After`; a valid key is never
counted. The log line names the key by a keyed hash of its prefix only. A key delete
replaces the cached key state with a refusal, so the key fails on the next request.

The counter script runs on a real Redis in
`integration/auth/test_api_key_refusals_redis.py`.
"""

from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from oss.src.core.access.dtos import RefusalReason
from oss.src.core.auth import api_key_refusals
from oss.src.core.auth.helper import api_key_prefix_log_ref
from oss.src.middlewares import auth
from oss.src.utils.env import env

PREFIX = "AbCd1234"
SECRET = "f" * 64
TOKEN = f"{PREFIX}.{SECRET}"


class _Redis:
    """The counter script over a dict: INCR the total, and the other keys only while the
    total is not above its limit, as the Lua script does."""

    def __init__(self, *, fail=False):
        self.counts = {}
        self.ttls = {}
        self.calls = 0
        self.fail = fail

    async def eval(self, script, numkeys, *args):
        self.calls += 1
        if self.fail:
            raise ConnectionError("redis down")
        keys, (window, total) = list(args[:numkeys]), args[numkeys:]
        out = []
        for index, key in enumerate(keys):
            if index and out[0] > total:
                break
            self.counts[key] = self.counts.get(key, 0) + 1
            if self.counts[key] == 1:
                self.ttls[key] = window
            out.append(self.counts[key])
        return out


class _Log:
    def __init__(self):
        self.lines = []

    def _record(self, level):
        def write(message, *args, **fields):
            self.lines.append((level, message, fields))

        return write

    def __getattr__(self, level):
        return self._record(level)


@pytest.fixture
def redis(monkeypatch):
    fake = _Redis()
    monkeypatch.setattr(api_key_refusals, "get_cache_engine", lambda: fake)
    monkeypatch.setattr(api_key_refusals, "_redis_failing", False)
    return fake


@pytest.fixture
def log(monkeypatch):
    recorder = _Log()
    monkeypatch.setattr(api_key_refusals, "log", recorder)
    return recorder


@pytest.fixture
def limits(monkeypatch):
    config = env.agenta.api_key_refusal_limit
    monkeypatch.setattr(config, "enabled", True)
    monkeypatch.setattr(config, "window_seconds", 600)
    monkeypatch.setattr(config, "per_prefix", 3)
    monkeypatch.setattr(config, "per_project", 5)
    monkeypatch.setattr(config, "total", 8)
    return config


@pytest.fixture
def unknown_keys(monkeypatch):
    """Every key misses the cache and the database."""

    async def _get(**kwargs):
        return None

    async def _set(**kwargs):
        return None

    async def _use_api_key(*, key):
        return False

    monkeypatch.setattr(auth, "get_cache", _get)
    monkeypatch.setattr(auth, "set_cache", _set)
    monkeypatch.setattr(auth.api_key_service, "use_api_key", _use_api_key)


def _request(*, query=b"", authorization=None, client=("192.0.2.9", 5555)):
    headers = []
    if authorization is not None:
        headers.append((b"authorization", authorization.encode()))
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/projects/",
            "headers": headers,
            "query_string": query,
            "scheme": "http",
            "server": ("testserver", 80),
            "root_path": "",
            "client": client,
        }
    )


async def _verify(token=TOKEN, **request_kwargs):
    request = _request(**request_kwargs)
    with pytest.raises(HTTPException) as caught:
        await auth.verify_apikey_token(request=request, apikey_token=token)
    return caught.value


def _refusals(log):
    return [f for _, m, f in log.lines if m == "[auth] api key refused"]


async def test_unknown_key_is_refused_and_counted(redis, log, limits, unknown_keys):
    project_id = str(uuid4())
    exc = await _verify(query=f"project_id={project_id}".encode())

    assert exc.status_code == 401
    prefix_ref = api_key_prefix_log_ref(PREFIX)
    assert sorted(redis.counts) == sorted(
        [
            "{auth:api_key:refusals}:total",
            "{auth:api_key:refusals}:prefix:" + prefix_ref,
            "{auth:api_key:refusals}:project:" + project_id,
        ]
    )
    assert set(redis.ttls.values()) == {600}

    (line,) = _refusals(log)
    assert line["api_key_refusal"] == "invalid"
    assert line["status"] == 401
    assert line["api_key_prefix_ref"] == prefix_ref
    assert line["target_project_id"] == project_id
    assert line["credential_kind"] == "api_key"
    assert line["peer_ip"] == "192.0.2.9"
    # Neither the key, nor its secret, nor its prefix is written.
    written = repr(log.lines)
    assert SECRET not in written and PREFIX not in written


async def test_prefix_above_its_limit_gets_429(redis, log, limits, unknown_keys):
    statuses = [(await _verify()).status_code for _ in range(5)]

    assert statuses == [401, 401, 401, 429, 429]
    last = await _verify()
    assert last.headers == {"Retry-After": "600"}
    reached = [
        f for lvl, m, f in log.lines if m == "[auth] api key refusal limit reached"
    ]
    # One warning, when the counter goes above the limit.
    assert len(reached) == 1 and reached[0]["limit_name"] == "prefix"
    assert _refusals(log)[-1]["limit_name"] == "prefix"


async def test_project_limit_counts_across_prefixes(redis, log, limits, unknown_keys):
    project_id = str(uuid4())
    query = f"project_id={project_id}".encode()
    statuses = [
        (await _verify(token=f"p{i:07d}.{SECRET}", query=query)).status_code
        for i in range(7)
    ]

    assert statuses == [401] * 5 + [429] * 2
    assert _refusals(log)[-1]["limit_name"] == "project"


async def test_total_limit_counts_every_refusal(redis, log, limits, unknown_keys):
    statuses = [
        (await _verify(token=f"t{i:07d}.{SECRET}")).status_code for i in range(10)
    ]

    assert statuses == [401] * 8 + [429] * 2
    assert _refusals(log)[-1]["limit_name"] == "total"


async def test_a_valid_key_is_not_counted_or_limited(redis, log, limits, monkeypatch):
    # Every counter is far above its limit.
    for key in ("total", "prefix:" + api_key_prefix_log_ref(PREFIX)):
        redis.counts["{auth:api_key:refusals}:" + key] = 10_000

    project_id = uuid4()

    async def _get(**kwargs):
        return None

    async def _set(**kwargs):
        return None

    async def _use_api_key(*, key):
        return SimpleNamespace(
            id=uuid4(),
            project_id=project_id,
            created_by_id=uuid4(),
            service_account_id=None,
            is_personal=True,
            expiration_date=None,
            user=SimpleNamespace(email="member@test.agenta.ai"),
        )

    async def _get_project_by_id(project_id):
        return SimpleNamespace(
            id=project_id,
            organization_id=uuid4(),
            organization=SimpleNamespace(name="Organization"),
        )

    monkeypatch.setattr(auth, "get_cache", _get)
    monkeypatch.setattr(auth, "set_cache", _set)
    monkeypatch.setattr(auth.api_key_service, "use_api_key", _use_api_key)
    monkeypatch.setattr(auth.db_manager, "get_project_by_id", _get_project_by_id)

    request = _request()
    await auth.verify_apikey_token(request=request, apikey_token=TOKEN)

    assert request.state.project_id == str(project_id)
    assert redis.calls == 0
    assert _refusals(log) == []


async def test_cached_refusals_count_without_a_database_read(
    redis, log, limits, monkeypatch
):
    key_project = str(uuid4())
    states = iter(
        [
            {"deny": True},
            {
                "principal_ref": {"kind": "human", "id": str(uuid4())},
                "project_id": key_project,
                "expires_at": "2000-01-01T00:00:00+00:00",
            },
        ]
    )

    async def _get(**kwargs):
        return next(states)

    async def _use_api_key(*, key):
        raise AssertionError("a cached refusal does not read the database")

    monkeypatch.setattr(auth, "get_cache", _get)
    monkeypatch.setattr(auth.api_key_service, "use_api_key", _use_api_key)

    assert (await _verify()).status_code == 401
    assert (await _verify()).status_code == 401
    assert [line["api_key_refusal"] for line in _refusals(log)] == ["invalid"] * 2
    assert redis.counts["{auth:api_key:refusals}:total"] == 2
    # The expired key's own project counts, whatever the request names.
    assert redis.counts["{auth:api_key:refusals}:project:" + key_project] == 1


async def test_malformed_key_counts_without_a_prefix(redis, log, limits, unknown_keys):
    exc = await _verify(token="no-dot-in-this-key")

    assert exc.status_code == 401
    assert list(redis.counts) == ["{auth:api_key:refusals}:total"]
    (line,) = _refusals(log)
    assert line["api_key_refusal"] == "malformed" and line["api_key_prefix_ref"] is None


async def test_project_text_that_is_not_an_id_is_not_counted(
    redis, log, limits, unknown_keys
):
    await _verify(query=b"project_id=anything-the-client-likes")

    assert not any(":project:" in key for key in redis.counts)


async def test_redis_outage_keeps_401_and_warns_once(
    log, limits, unknown_keys, monkeypatch
):
    fake = _Redis(fail=True)
    monkeypatch.setattr(api_key_refusals, "get_cache_engine", lambda: fake)
    monkeypatch.setattr(api_key_refusals, "_redis_failing", False)

    statuses = [(await _verify()).status_code for _ in range(3)]

    assert statuses == [401, 401, 401]
    warnings = [m for lvl, m, _ in log.lines if lvl == "warning"]
    assert warnings == [
        "[auth] api key refusal limit skipped until Redis answers again"
    ]


async def test_disabled_limit_counts_nothing(
    redis, log, limits, unknown_keys, monkeypatch
):
    monkeypatch.setattr(limits, "enabled", False)

    statuses = [(await _verify()).status_code for _ in range(5)]

    assert statuses == [401] * 5
    assert redis.calls == 0
    assert len(_refusals(log)) == 5


async def test_middleware_answers_429_with_retry_after(
    redis, log, limits, unknown_keys
):
    for _ in range(3):
        await _verify()

    async def _call_next(request):
        raise AssertionError("a refused key does not reach the route")

    request = _request(authorization=f"ApiKey {TOKEN}")
    response = await auth.auth_middleware(request, _call_next)

    assert response.status_code == 429
    assert response.headers["retry-after"] == "600"
    # The access line names the refused key; its status shows the limit.
    assert request.state.refusal_reason is RefusalReason.INVALID_CREDENTIAL


async def test_above_the_total_no_new_counter_is_made(redis, log, limits, unknown_keys):
    for i in range(limits.total):
        await _verify(token=f"t{i:07d}.{SECRET}")
    made = set(redis.counts)

    for i in range(5):
        exc = await _verify(
            token=f"n{i:07d}.{SECRET}", query=f"project_id={uuid4()}".encode()
        )
        assert exc.status_code == 429

    assert set(redis.counts) == made


async def test_the_channel_route_counts_refused_keys(monkeypatch):
    from entrypoints import channel_adapters

    counted = []

    async def _use_api_key(*, key):
        return False

    async def _count(**kwargs):
        counted.append(kwargs)
        return None

    monkeypatch.setattr(channel_adapters, "use_api_key", _use_api_key)
    monkeypatch.setattr(channel_adapters, "count_api_key_refusal", _count)

    assert await channel_adapters._resolve_agenta_api_key_project(TOKEN) is None
    assert await channel_adapters._resolve_agenta_api_key_project("nodot") is None
    assert [(c["token"], c["source"]) for c in counted] == [
        (TOKEN, "channel_agenta"),
        ("nodot", "channel_agenta"),
    ]
    # The channel route answers 401 above a limit too; its log line says so.
    assert {c["status_when_limited"] for c in counted} == {401}


# --- a deleted key fails on the next request ----------------------------------- #


@pytest.fixture
def key_world(monkeypatch, redis, log, limits):
    """A valid key with a cache over a dict, the key row removed by `delete()`."""

    from oss.src.core.access import api_keys as api_keys_module
    from oss.tests.pytest.utils.cache import FakeCache

    cache = FakeCache().install(monkeypatch, auth, api_keys_module)
    project_id = uuid4()
    world = SimpleNamespace(cache=cache, reads=0, deleted=False)

    async def _use_api_key(*, key):
        world.reads += 1
        if world.deleted:
            return False
        return SimpleNamespace(
            id=uuid4(),
            project_id=project_id,
            created_by_id=uuid4(),
            service_account_id=None,
            is_personal=True,
            expiration_date=None,
            user=SimpleNamespace(email="member@test.agenta.ai"),
        )

    async def _get_project_by_id(project_id):
        return SimpleNamespace(
            id=project_id,
            organization_id=uuid4(),
            organization=SimpleNamespace(name="Organization"),
        )

    monkeypatch.setattr(auth.api_key_service, "use_api_key", _use_api_key)
    monkeypatch.setattr(auth.db_manager, "get_project_by_id", _get_project_by_id)
    return world


async def _accepted(token=TOKEN):
    request = _request()
    await auth.verify_apikey_token(request=request, apikey_token=token)
    return request.state


async def test_a_deleted_key_fails_on_the_next_request(key_world):
    from oss.src.core.access.api_keys import deny_api_key_states, hashed_key_of_token

    await _accepted()
    await _accepted()
    assert key_world.reads == 1  # the second request used the cached state

    key_world.deleted = True
    assert await deny_api_key_states(hashed_keys=[hashed_key_of_token(TOKEN)])

    assert (await _verify()).status_code == 401
    assert key_world.reads == 1  # refused from the cache, at once


async def test_a_read_before_the_delete_cannot_restore_the_key(key_world, monkeypatch):
    """A request reads the key, the delete commits and writes the refusal, then the
    request writes its state: the refusal stays."""

    from oss.src.core.access.api_keys import deny_api_key_states, hashed_key_of_token

    real_use = auth.api_key_service.use_api_key

    async def _read_then_delete(*, key):
        row = await real_use(key=key)
        key_world.deleted = True
        await deny_api_key_states(hashed_keys=[hashed_key_of_token(TOKEN)])
        return row

    monkeypatch.setattr(auth.api_key_service, "use_api_key", _read_then_delete)
    await _accepted()  # the request that started before the delete

    monkeypatch.setattr(auth.api_key_service, "use_api_key", real_use)
    assert (await _verify()).status_code == 401


async def test_a_failed_refusal_write_is_reported(key_world, monkeypatch):
    from oss.src.core.access.api_keys import deny_api_key_states, hashed_key_of_token

    monkeypatch.setattr(env.agenta.api.caching, "enabled", True)
    key_world.cache.fail = True

    assert not await deny_api_key_states(hashed_keys=[hashed_key_of_token(TOKEN)])


async def test_a_redis_that_does_not_answer_adds_at_most_the_timeout(
    log, limits, unknown_keys, monkeypatch
):
    import asyncio
    import time

    class _Stalled:
        async def eval(self, *args):
            await asyncio.sleep(30)

    monkeypatch.setattr(api_key_refusals, "get_cache_engine", lambda: _Stalled())
    monkeypatch.setattr(api_key_refusals, "_redis_failing", False)
    monkeypatch.setattr(api_key_refusals, "_REDIS_TIMEOUT_SECONDS", 0.2)

    started = time.monotonic()
    exc = await asyncio.wait_for(_verify(), timeout=5)

    assert exc.status_code == 401
    assert time.monotonic() - started < 2


def test_the_prefix_reference_is_keyed_and_has_its_own_purpose(monkeypatch):
    import hashlib
    import hmac

    from oss.src.core.auth.helper import email_log_ref, keyed_log_ref

    monkeypatch.setattr(env.agenta, "crypt_key", "test-key-one")
    sub_key = hmac.new(
        b"test-key-one", b"auth-log-api-key-prefix-ref", hashlib.sha256
    ).digest()
    expected = hmac.new(sub_key, PREFIX.encode(), hashlib.sha256).hexdigest()[:16]

    first = api_key_prefix_log_ref(PREFIX)
    assert first == expected
    # Another purpose, or another key, gives another reference.
    assert keyed_log_ref(PREFIX, purpose=b"auth-log-email-ref") != first
    assert email_log_ref(PREFIX + "@example.test") != first
    monkeypatch.setattr(env.agenta, "crypt_key", "test-key-two")
    assert api_key_prefix_log_ref(PREFIX) != first


def test_the_limit_is_on_by_default_with_the_proposed_values():
    import os

    from oss.src.utils.env import ApiKeyRefusalLimitConfig

    if any(name.startswith("AGENTA_API_KEY_REFUSAL_LIMIT_") for name in os.environ):
        pytest.skip("a refusal limit setting is set in this environment")
    defaults = ApiKeyRefusalLimitConfig()

    assert (
        defaults.enabled,
        defaults.window_seconds,
        defaults.per_prefix,
        defaults.per_project,
        defaults.total,
    ) == (True, 600, 20, 200, 2000)
