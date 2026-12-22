"""Limits per user and per organization on actions that make the platform pay a vendor."""

import asyncio
import json
import logging
from uuid import uuid4

import pytest
from fakeredis import FakeServer
from fakeredis.aioredis import FakeRedis
from pydantic import ValidationError
from redis.exceptions import ConnectionError as RedisConnectionError

from oss.src.core.cost_limits import service
from oss.src.core.cost_limits.service import cost_limits_enabled, enforce_cost_limit
from oss.src.core.cost_limits.types import (
    CostLimitExceeded,
    CostLimitGroup,
    CostLimitScope,
    CostLimitUnavailable,
    cost_limit_group_for,
)
from oss.src.utils import env as env_module
from oss.src.utils.env import CostLimitConfig, env


@pytest.fixture
def redis(monkeypatch):
    client = FakeRedis(server=FakeServer(), decode_responses=False)
    monkeypatch.setattr(service, "_counter_store", lambda: client)
    return client


@pytest.fixture
def limits(monkeypatch):
    """Turn the limits on with small values: 3 per user, 5 per organization."""
    monkeypatch.setattr(env.agenta.api.cost_limits, "enabled", True)

    def set_limit(group: CostLimitGroup, *, user=3, organization=5, window=3600):
        monkeypatch.setitem(
            env.agenta.api.cost_limits.limits,
            group.value,
            CostLimitConfig(
                user=user, organization=organization, window_seconds=window
            ),
        )

    for group in CostLimitGroup:
        set_limit(group)
    return set_limit


async def _spend(group, organization_id, user_id, times):
    for _ in range(times):
        await enforce_cost_limit(
            group=group, organization_id=organization_id, user_id=user_id
        )


# --------------------------------------------------------------------------- counting


@pytest.mark.parametrize("group", list(CostLimitGroup))
async def test_a_user_above_the_user_limit_is_refused(redis, limits, group):
    organization_id, user_id = uuid4(), uuid4()
    await _spend(group, organization_id, user_id, 3)

    with pytest.raises(CostLimitExceeded) as refused:
        await _spend(group, organization_id, user_id, 1)

    assert refused.value.scope == CostLimitScope.USER
    assert refused.value.group == group
    assert 0 < refused.value.retry_after_seconds <= 3600


@pytest.mark.parametrize("group", list(CostLimitGroup))
async def test_several_users_of_one_organization_together_above_its_limit_are_refused(
    redis, limits, group
):
    organization_id = uuid4()
    first, second, third = uuid4(), uuid4(), uuid4()
    await _spend(group, organization_id, first, 3)
    await _spend(group, organization_id, second, 2)

    # The third user is under the user limit, but the organization is at 5.
    with pytest.raises(CostLimitExceeded) as refused:
        await _spend(group, organization_id, third, 1)

    assert refused.value.scope == CostLimitScope.ORGANIZATION


async def test_a_request_refused_for_its_user_does_not_spend_the_organization(
    redis, limits
):
    organization_id, heavy, other = uuid4(), uuid4(), uuid4()
    await _spend(CostLimitGroup.TOOLS, organization_id, heavy, 3)
    for _ in range(10):
        with pytest.raises(CostLimitExceeded):
            await _spend(CostLimitGroup.TOOLS, organization_id, heavy, 1)

    # The organization has spent 3 of 5, so another user still gets 2.
    await _spend(CostLimitGroup.TOOLS, organization_id, other, 2)


async def test_groups_users_and_organizations_count_apart(redis, limits):
    organization_id, user_id = uuid4(), uuid4()
    await _spend(CostLimitGroup.MODEL_CALLS, organization_id, user_id, 3)

    await _spend(CostLimitGroup.EMAILS, organization_id, user_id, 3)
    await _spend(CostLimitGroup.MODEL_CALLS, uuid4(), uuid4(), 3)


async def test_an_action_counted_only_by_organization_still_has_its_limit(
    redis, limits
):
    organization_id = uuid4()
    await _spend(CostLimitGroup.SANDBOX_TURNS, organization_id, None, 5)

    with pytest.raises(CostLimitExceeded) as refused:
        await _spend(CostLimitGroup.SANDBOX_TURNS, organization_id, None, 1)
    assert refused.value.scope == CostLimitScope.ORGANIZATION


async def test_a_new_window_counts_from_zero(redis, limits, monkeypatch):
    limits(CostLimitGroup.UPLOADS, user=1, organization=10, window=60)
    organization_id, user_id = uuid4(), uuid4()
    now = [1_000_040.0]
    monkeypatch.setattr(service.time, "time", lambda: now[0])

    await _spend(CostLimitGroup.UPLOADS, organization_id, user_id, 1)
    with pytest.raises(CostLimitExceeded) as refused:
        await _spend(CostLimitGroup.UPLOADS, organization_id, user_id, 1)
    # 1_000_040 is 20 seconds into its 60-second window.
    assert refused.value.retry_after_seconds == 40

    now[0] += 40
    await _spend(CostLimitGroup.UPLOADS, organization_id, user_id, 1)


async def test_every_counter_expires_with_its_window(redis, limits):
    limits(CostLimitGroup.EMAILS, window=86400)
    await _spend(CostLimitGroup.EMAILS, uuid4(), uuid4(), 1)

    keys = await redis.keys("cost_limit:emails:*")
    assert len(keys) == 2
    for key in keys:
        assert 0 < await redis.ttl(key) <= 86400


async def test_a_limit_of_zero_refuses_every_action(redis, limits):
    limits(CostLimitGroup.AI_SERVICES, user=0)

    with pytest.raises(CostLimitExceeded):
        await _spend(CostLimitGroup.AI_SERVICES, uuid4(), uuid4(), 1)


# --------------------------------------------------------------------------- failing closed


async def test_a_store_that_does_not_answer_refuses(limits, monkeypatch):
    class _Down:
        def pipeline(self, transaction=True):
            raise RedisConnectionError("down")

    monkeypatch.setattr(service, "_counter_store", lambda: _Down())

    with pytest.raises(CostLimitUnavailable):
        await _spend(CostLimitGroup.MODEL_CALLS, uuid4(), uuid4(), 1)


async def test_a_slow_store_refuses(limits, monkeypatch):
    class _SlowPipeline:
        def incr(self, key):
            pass

        def expire(self, key, seconds):
            pass

        async def execute(self):
            await asyncio.sleep(5)

    class _Slow:
        def pipeline(self, transaction=True):
            return _SlowPipeline()

    monkeypatch.setattr(service, "_counter_store", lambda: _Slow())
    monkeypatch.setattr(service, "_REDIS_TIMEOUT_SECONDS", 0.01)

    with pytest.raises(CostLimitUnavailable):
        await _spend(CostLimitGroup.TOOLS, uuid4(), uuid4(), 1)


async def test_the_two_counters_share_one_time_limit(limits, monkeypatch):
    executed = []

    class _Pipeline:
        def incr(self, key):
            pass

        def expire(self, key, seconds):
            pass

        async def execute(self):
            await asyncio.sleep(0.3)
            executed.append(1)
            return 1, True

    class _Store:
        def pipeline(self, transaction=True):
            return _Pipeline()

    monkeypatch.setattr(service, "_counter_store", lambda: _Store())
    monkeypatch.setattr(service, "_REDIS_TIMEOUT_SECONDS", 0.5)

    with pytest.raises(CostLimitUnavailable):
        await _spend(CostLimitGroup.TOOLS, uuid4(), uuid4(), 1)
    # The user's counter answered in time; the organization's did not.
    assert executed == [1]


async def test_a_full_store_refuses(limits, monkeypatch):
    from redis.exceptions import ResponseError

    class _FullPipeline:
        def incr(self, key):
            pass

        def expire(self, key, seconds):
            pass

        async def execute(self):
            raise ResponseError(
                "OOM command not allowed when used memory > 'maxmemory'."
            )

    class _Full:
        def pipeline(self, transaction=True):
            return _FullPipeline()

    monkeypatch.setattr(service, "_counter_store", lambda: _Full())

    with pytest.raises(CostLimitUnavailable):
        await _spend(CostLimitGroup.UPLOADS, uuid4(), uuid4(), 1)


async def test_the_counters_live_in_the_durable_store(limits, monkeypatch):
    durable = FakeRedis(server=FakeServer(), decode_responses=False)

    class _Streams:
        def get_redis(self):
            return durable

    def _no_volatile():
        raise AssertionError("the counters must not use the volatile cache")

    monkeypatch.setattr(service, "get_streams_engine", lambda: _Streams())
    monkeypatch.setattr(
        "oss.src.dbs.redis.shared.engine.get_cache_engine", _no_volatile
    )

    await _spend(CostLimitGroup.MODEL_CALLS, uuid4(), uuid4(), 1)

    assert len(await durable.keys("cost_limit:model_calls:*")) == 2


async def test_every_refusal_writes_one_line_with_its_owners_and_reason(
    redis, limits, monkeypatch, caplog, request
):
    # Through the real logger and its processors, so a traceback or an error message would
    # show in the text. The console logger does not propagate in production; the capture
    # handler is attached to it directly, and once.
    console = logging.getLogger("agenta_console")
    monkeypatch.setattr(console, "propagate", False)
    console.addHandler(caplog.handler)
    request.addfinalizer(lambda: console.removeHandler(caplog.handler))
    organization_id, user_id = uuid4(), uuid4()

    await _spend(CostLimitGroup.AI_SERVICES, organization_id, user_id, 3)
    with pytest.raises(CostLimitExceeded):
        await _spend(CostLimitGroup.AI_SERVICES, organization_id, user_id, 1)
    with pytest.raises(CostLimitUnavailable):
        await _spend(CostLimitGroup.AI_SERVICES, None, None, 1)

    class _Down:
        def pipeline(self, transaction=True):
            raise RedisConnectionError("redis://user:hunter2@store down")

    monkeypatch.setattr(service, "_counter_store", lambda: _Down())
    with pytest.raises(CostLimitUnavailable):
        await _spend(CostLimitGroup.AI_SERVICES, organization_id, user_id, 1)

    lines = [
        r.getMessage() for r in caplog.records if "[cost-limits]" in r.getMessage()
    ]
    [over, no_owner, down] = lines
    assert "group=ai_services reason=over_limit scope=user" in over
    assert f"organization_id={organization_id} user_id={user_id}" in over
    assert "count=4 max=3" in over
    assert "group=ai_services reason=no_owner" in no_owner
    assert "reason=store_unavailable error=ConnectionError" in down
    assert str(user_id) in down
    assert "hunter2" not in caplog.text
    assert "Traceback" not in caplog.text


async def test_an_action_with_no_owner_is_refused(redis, limits):
    with pytest.raises(CostLimitUnavailable):
        await _spend(CostLimitGroup.EVALUATIONS, None, None, 1)


# --------------------------------------------------------------------------- switch


async def test_off_counts_nothing(redis, limits, monkeypatch):
    monkeypatch.setattr(env.agenta.api.cost_limits, "enabled", False)
    limits(CostLimitGroup.MODEL_CALLS, user=0, organization=0)

    await _spend(CostLimitGroup.MODEL_CALLS, uuid4(), uuid4(), 3)
    assert await redis.keys("*") == []


@pytest.mark.parametrize("stripe", [True, False])
def test_unset_follows_stripe_billing(monkeypatch, stripe):
    monkeypatch.setattr(env.agenta.api.cost_limits, "enabled", None)
    monkeypatch.setattr(type(env.stripe), "enabled", property(lambda self: stripe))

    assert cost_limits_enabled() is stripe


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("", None),
        ("true", True),
        ("on", True),
        ("ture", True),
        ("false", False),
        ("off", False),
        ("0", False),
        ("no", False),
        ("n", False),
        ("f", False),
        ("disable", False),
        ("disabled", False),
    ],
)
def test_the_switch_is_off_only_for_a_clear_off_value(monkeypatch, raw, expected):
    monkeypatch.setenv("AGENTA_API_COST_LIMITS_ENABLED", raw)
    assert env_module._parse_cost_limits_enabled() is expected


# --------------------------------------------------------------------------- settings


def test_the_setting_replaces_only_the_fields_it_names(monkeypatch):
    monkeypatch.setenv(
        "AGENTA_API_COST_LIMITS",
        json.dumps({"model_calls": {"user": 7}, "emails": {"window_seconds": 60}}),
    )
    limits = env_module._parse_cost_limits()

    default_model_calls = env_module._COST_LIMIT_DEFAULTS["model_calls"]
    assert limits["model_calls"].user == 7
    assert limits["model_calls"].organization == default_model_calls.organization
    assert limits["emails"].window_seconds == 60
    assert limits["tools"] == env_module._COST_LIMIT_DEFAULTS["tools"]


@pytest.mark.parametrize(
    "raw",
    [
        '{"model_call": {"user": 7}}',
        '{"model_calls": 7}',
        '{"model_calls": {"user": -1}}',
        '{"model_calls": {"window_seconds": 0}}',
        '{"model_calls": {"users": 7}}',
        '{"model_calls": {"user": true}}',
        '{"emails": {"organization": false}}',
        '{"uploads": {"window_seconds": true}}',
        "not json",
    ],
)
def test_a_bad_setting_stops_the_start(monkeypatch, raw):
    monkeypatch.setenv("AGENTA_API_COST_LIMITS", raw)
    with pytest.raises((ValueError, ValidationError)):
        env_module._parse_cost_limits()


def test_every_group_has_a_default():
    defaults = env_module._COST_LIMIT_DEFAULTS
    assert set(defaults) == {g.value for g in CostLimitGroup}
    assert {
        group: (limit.user, limit.organization, limit.window_seconds)
        for group, limit in defaults.items()
    } == {
        "model_calls": (1500, 6000, 3600),
        "sandbox_turns": (120, 600, 3600),
        "ai_services": (60, 300, 3600),
        "evaluations": (60, 300, 3600),
        "emails": (50, 200, 86400),
        "uploads": (1000, 5000, 3600),
        "tools": (3000, 15000, 3600),
    }


# --------------------------------------------------------------------------- routes


@pytest.mark.parametrize(
    "method, path, group",
    [
        ("POST", "/gateways/llms/builtin/agenta/v1/chat/completions", "model_calls"),
        ("POST", "/gateways/llms/builtin/agenta/v1/messages", "model_calls"),
        (
            "POST",
            "/gateways/llms/builtin/agenta/v1beta/models/gemini-2.5:streamGenerateContent",
            "model_calls",
        ),
        ("POST", "/ai/services/tools/call", "ai_services"),
        ("POST", "/preview/evaluations/runs/", "evaluations"),
        ("POST", "/simple/evaluations/", "evaluations"),
        ("POST", "/simple/evaluations/abc/start", "evaluations"),
        ("POST", "/simple/evaluations/abc/process", "evaluations"),
        ("POST", "/preview/simple/evaluations/abc/open", "evaluations"),
        ("POST", "/simple/queues/", "evaluations"),
        ("POST", "/simple/queues/q/traces/", "evaluations"),
        ("POST", "/simple/queues/q/testcases/", "evaluations"),
        ("POST", "/evaluations/runs/open", "evaluations"),
        ("POST", "/preview/evaluations/runs/r/open", "evaluations"),
        ("POST", "/profile/reset-password", "emails"),
        ("POST", "/mounts/m/files/upload", "uploads"),
        ("PUT", "/mounts/m/files", "uploads"),
        ("POST", "/sessions/attachments", "uploads"),
        ("POST", "/sessions/mounts/files/upload", "uploads"),
        ("POST", "/sessions/mounts/m/files/upload", "uploads"),
        ("POST", "/tools/call", "tools"),
        ("POST", "/tools/discover", "tools"),
        ("POST", "/mounts/m/files/folder", "uploads"),
        ("POST", "/preview/tools/connections/", "tools"),
        ("POST", "/tools/connections/c/refresh", "tools"),
        ("POST", "/triggers/connections/", "tools"),
        ("POST", "/triggers/subscriptions/", "tools"),
        ("POST", "/triggers/subscriptions/test", "tools"),
        ("POST", "/triggers/subscriptions/s/start", "tools"),
        ("PUT", "/triggers/subscriptions/s", "tools"),
        ("PUT", "/preview/triggers/subscriptions/s", "tools"),
        ("POST", "/gateways/mcps/builtin/composio/mcp", "tools"),
    ],
)
def test_routes_that_cost_money_have_a_group(method, path, group):
    assert cost_limit_group_for(method, path) == CostLimitGroup(group)


@pytest.mark.parametrize(
    "method, path",
    [
        ("GET", "/gateways/llms/builtin/agenta/v1/models"),
        ("POST", "/gateways/llms/builtin"),
        ("POST", "/gateways/llms/standard/openai/v1/chat/completions"),
        ("GET", "/mounts/m/files"),
        ("DELETE", "/mounts/m/files"),
        ("PATCH", "/evaluations/runs/"),
        ("POST", "/evaluations/runs/query"),
        ("POST", "/simple/evaluations/abc/stop"),
        ("POST", "/organizations/o/workspaces/w/invite/accept"),
        # Counted in their handlers, against the organization they invite to.
        ("POST", "/organizations/o/workspaces/w/invite"),
        ("POST", "/organizations/o/workspaces/w/invite/resend"),
        ("POST", "/tools/connections/query"),
        ("POST", "/sessions/attachments/reference"),
        ("POST", "/mounts/m/files/upload/extra"),
        ("POST", "/workflows/query"),
    ],
)
def test_routes_that_cost_nothing_have_no_group(method, path):
    assert cost_limit_group_for(method, path) is None
