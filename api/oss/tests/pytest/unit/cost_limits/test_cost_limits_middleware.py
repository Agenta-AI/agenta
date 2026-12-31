"""The cost limits on real HTTP requests: refusals, their answers, and what passes."""

from uuid import uuid4

import httpx
import pytest
from fakeredis import FakeServer
from fakeredis.aioredis import FakeRedis
from fastapi import FastAPI, Request
from redis.exceptions import ConnectionError as RedisConnectionError

from oss.src.core.cost_limits import service
from oss.src.middlewares.cost_limits import cost_limits_middleware
from oss.src.utils.env import CostLimitConfig, env


ORGANIZATION_ID = uuid4()


def _app(calls: list[str]) -> FastAPI:
    app = FastAPI(root_path="/api")

    @app.post("/tools/call")
    async def call_tool():
        calls.append("tools")
        return {"ok": True}

    @app.post("/gateways/llms/builtin/{provider}/v1/chat/completions")
    async def model_call(provider: str):
        calls.append("model")
        return {"ok": True}

    @app.post("/workflows/query")
    async def query():
        calls.append("query")
        return {"ok": True}

    app.middleware("http")(cost_limits_middleware)

    # Stands in for `auth_middleware`, which runs before the cost limits.
    @app.middleware("http")
    async def fake_auth(request: Request, call_next):
        request.state.user_id = request.headers.get("x-user")
        request.state.organization_id = request.headers.get("x-organization")
        request.state.admin = request.headers.get("x-admin") == "1"
        return await call_next(request)

    return app


@pytest.fixture
def limited(monkeypatch):
    client = FakeRedis(server=FakeServer(), decode_responses=False)
    monkeypatch.setattr(service, "_counter_store", lambda: client)
    monkeypatch.setattr(env.agenta.api.cost_limits, "enabled", True)
    for group in ("tools", "model_calls"):
        monkeypatch.setitem(
            env.agenta.api.cost_limits.limits,
            group,
            CostLimitConfig(user=2, organization=3, window_seconds=3600),
        )


async def _post(app, path, *, user, organization=ORGANIZATION_ID, admin=False):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, root_path="/api"),
        base_url="http://test",
    ) as client:
        return await client.post(
            path,
            headers={
                "x-user": str(user),
                "x-organization": str(organization),
                "x-admin": "1" if admin else "0",
            },
        )


async def test_a_user_above_the_limit_gets_429_and_the_handler_does_not_run(limited):
    calls: list[str] = []
    app = _app(calls)
    user = uuid4()

    for _ in range(2):
        assert (await _post(app, "/api/tools/call", user=user)).status_code == 200
    refused = await _post(app, "/api/tools/call", user=user)

    assert refused.status_code == 429
    assert int(refused.headers["retry-after"]) > 0
    assert refused.headers["x-should-retry"] == "false"
    assert "usage limit" in refused.json()["detail"]
    assert calls == ["tools", "tools"]


async def test_users_of_one_organization_share_its_limit(limited):
    calls: list[str] = []
    app = _app(calls)

    for _ in range(3):
        response = await _post(
            app, "/api/gateways/llms/builtin/agenta/v1/chat/completions", user=uuid4()
        )
        assert response.status_code == 200
    refused = await _post(
        app, "/api/gateways/llms/builtin/agenta/v1/chat/completions", user=uuid4()
    )

    assert refused.status_code == 429
    assert "organization" in refused.json()["detail"]
    # Another organization is not affected.
    other = await _post(
        app,
        "/api/gateways/llms/builtin/agenta/v1/chat/completions",
        user=uuid4(),
        organization=uuid4(),
    )
    assert other.status_code == 200


async def test_a_route_that_costs_nothing_is_not_counted(limited):
    calls: list[str] = []
    app = _app(calls)
    user = uuid4()

    for _ in range(5):
        assert (await _post(app, "/api/workflows/query", user=user)).status_code == 200


async def test_the_admin_key_is_not_counted(limited):
    calls: list[str] = []
    app = _app(calls)
    user = uuid4()

    for _ in range(5):
        response = await _post(app, "/api/tools/call", user=user, admin=True)
        assert response.status_code == 200


async def test_a_store_that_does_not_answer_gets_503(limited, monkeypatch):
    class _Down:
        def pipeline(self, transaction=True):
            raise RedisConnectionError("down")

    monkeypatch.setattr(service, "_counter_store", lambda: _Down())
    calls: list[str] = []
    app = _app(calls)

    refused = await _post(app, "/api/tools/call", user=uuid4())

    assert refused.status_code == 503
    assert calls == []
    # A route that costs nothing does not need the store.
    assert (await _post(app, "/api/workflows/query", user=uuid4())).status_code == 200
