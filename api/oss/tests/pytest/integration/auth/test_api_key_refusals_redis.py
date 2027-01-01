"""API key controls on a real Redis.

- The refused-key counter script: counts add up, each counter expires with the window
  and starts again after it, and above the total no new counter is made.
- The cached key state through the production cache helpers: after a key delete wrote
  its refusal, a state read before the delete cannot replace it (`nx`).

Needs a reachable Redis at `REDIS_URI_VOLATILE` (or `REDIS_URI`); skipped without one.
Each test writes under its own keys and deletes them.
"""

import asyncio
from uuid import uuid4

import pytest
from redis.asyncio import Redis

from oss.src.core.auth import api_key_refusals
from oss.src.utils.env import env


@pytest.fixture
async def redis(monkeypatch):
    uri = env.redis.uri_volatile
    if not uri:
        pytest.skip("no Redis configured")
    client = Redis.from_url(uri, socket_timeout=0.5, socket_connect_timeout=0.5)
    try:
        await client.ping()
    except Exception:  # pylint: disable=broad-exception-caught
        await client.aclose()
        pytest.skip("Redis is not reachable")

    root = "{test:api_key:refusals:" + uuid4().hex + "}:"
    monkeypatch.setattr(api_key_refusals, "_KEY_ROOT", root)
    monkeypatch.setattr(api_key_refusals, "get_cache_engine", lambda: client)
    monkeypatch.setattr(api_key_refusals, "_redis_failing", False)
    yield client, root
    async for name in client.scan_iter(match=f"*{root[1:-2]}*"):
        await client.delete(name)
    await client.aclose()


@pytest.fixture
def limits(monkeypatch):
    config = env.agenta.api_key_refusal_limit
    monkeypatch.setattr(config, "enabled", True)
    monkeypatch.setattr(config, "window_seconds", 2)
    monkeypatch.setattr(config, "per_prefix", 2)
    monkeypatch.setattr(config, "per_project", 100)
    monkeypatch.setattr(config, "total", 4)
    return config


async def test_counters_add_up_expire_and_start_again(redis, limits):
    client, root = redis

    results = [
        await api_key_refusals._limited_by(prefix_ref="p1", project_id=None)
        for _ in range(3)
    ]

    assert results == [None, None, "prefix"]
    assert int(await client.get(root + "prefix:p1")) == 3
    assert int(await client.get(root + "total")) == 3
    ttl = await client.ttl(root + "prefix:p1")
    assert 0 < ttl <= limits.window_seconds

    await asyncio.sleep(limits.window_seconds + 0.5)

    assert await client.get(root + "prefix:p1") is None
    assert await api_key_refusals._limited_by(prefix_ref="p1", project_id=None) is None


async def test_above_the_total_no_new_counter_is_made(redis, limits):
    client, root = redis

    for i in range(limits.total):
        await api_key_refusals._limited_by(prefix_ref=f"p{i}", project_id=None)
    before = {name async for name in client.scan_iter(match=f"*{root[1:-2]}*")}

    result = await api_key_refusals._limited_by(prefix_ref="new", project_id="proj")

    assert result == "total"
    after = {name async for name in client.scan_iter(match=f"*{root[1:-2]}*")}
    assert after == before
    assert int(await client.get(root + "total")) == limits.total + 1


@pytest.fixture
async def cache_client():
    """The production cache client is made on first use and belongs to the event loop
    of that test. Drop a client that an earlier test left behind, whose loop is closed.
    Close this test's client after it, so the next test makes its own."""

    from oss.src.dbs.redis.shared.engine import get_cache_engine

    get_cache_engine()._r = None
    yield
    await get_cache_engine().close()


@pytest.mark.parametrize("old_field", ["principal", "principal_ref"])
async def test_a_state_read_before_a_delete_cannot_replace_the_refusal(
    redis, cache_client, monkeypatch, old_field
):
    from oss.src.core.access.api_keys import (
        API_KEY_STATE_NAMESPACE,
        api_key_state_cache_key,
        deny_api_key_states,
    )
    from oss.src.utils import caching

    monkeypatch.setattr(env.agenta.api.caching, "enabled", True)
    hashed_key = "test" + uuid4().hex + ".hash"
    key = api_key_state_cache_key(hashed_key)
    valid = {old_field: {"kind": "human", "id": str(uuid4())}}
    try:
        assert await caching.set_cache(
            namespace=API_KEY_STATE_NAMESPACE, key=key, value=valid
        )
        stale = await caching.get_cache(namespace=API_KEY_STATE_NAMESPACE, key=key)
        assert stale == valid
        assert await deny_api_key_states(hashed_keys=[hashed_key])
        # A concurrent reader discards an incompatible entry after revocation.
        await caching.delete_cache_many_if_equal(
            namespace=API_KEY_STATE_NAMESPACE, keys=[key], value=stale
        )
        written = await caching.set_cache(
            namespace=API_KEY_STATE_NAMESPACE, key=key, value=valid, nx=True
        )

        assert written is False
        assert await caching.get_cache(namespace=API_KEY_STATE_NAMESPACE, key=key) == {
            "deny": True
        }
    finally:
        await caching.invalidate_cache(namespace=API_KEY_STATE_NAMESPACE, key=key)


async def test_the_rewrite_after_the_commit_renews_an_aged_refusal(
    redis, cache_client, monkeypatch
):
    """`commit_key_delete` writes the refusals again after its commit: an aged refusal
    gets its full lifetime back and still refuses a stale state."""

    from oss.src.core.access.api_keys import (
        API_KEY_STATE_NAMESPACE,
        api_key_state_cache_key,
        commit_key_delete,
    )
    from oss.src.utils import caching

    class _Session:
        async def flush(self):
            pass

        async def commit(self):
            # The refusal written before the commit has aged to 1 second.
            await client.pexpire(name, 1000)

        async def rollback(self):
            pass

    client, _ = redis
    monkeypatch.setattr(env.agenta.api.caching, "enabled", True)
    hashed_key = "test" + uuid4().hex + ".hash"
    key = api_key_state_cache_key(hashed_key)
    name = caching._pack(namespace=API_KEY_STATE_NAMESPACE, key=key)
    try:
        await commit_key_delete(_Session(), hashed_keys=[hashed_key])

        assert await client.pttl(name) > (caching.AGENTA_CACHE_TTL - 5) * 1000
        written = await caching.set_cache(
            namespace=API_KEY_STATE_NAMESPACE,
            key=key,
            value={"principal_ref": {"kind": "human", "id": str(uuid4())}},
            nx=True,
        )
        assert written is False
    finally:
        await caching.invalidate_cache(namespace=API_KEY_STATE_NAMESPACE, key=key)
