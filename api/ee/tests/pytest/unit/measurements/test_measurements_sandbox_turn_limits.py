"""The limit on sandbox admission requests per user and per organization, at turn admission."""

from uuid import uuid4

import pytest
from fakeredis import FakeServer
from fakeredis.aioredis import FakeRedis
from redis.exceptions import ConnectionError as RedisConnectionError

from oss.src.core.cost_limits import service as cost_limits_service
from oss.src.utils.context import AuthScope
from oss.src.utils.env import CostLimitConfig, env

from ee.src.core.measurements.sandboxes import (
    COST_LIMIT_REFUSED_CODE,
    WALLET_BALANCE_EXHAUSTED_CODE,
    SandboxUsageService,
)
from ee.tests.pytest.utils.wallets.switch import set_wallets_enabled
from ee.tests.pytest.utils.measurements.fakes import (
    InMemoryMeasurementPublisher,
    InMemorySessionTurnHolds,
    InMemoryTurnSlots,
    no_plan,
)


class _Wallet:
    async def check(self, *, organization_id):
        return True


def _service(holds=None) -> SandboxUsageService:
    return SandboxUsageService(
        wallet=_Wallet(),
        publisher=InMemoryMeasurementPublisher(),
        turn_slots=InMemoryTurnSlots(),
        session_holds=holds or InMemorySessionTurnHolds(),
        plan_for=no_plan,
    )


def _scope(organization_id, user_id=None) -> AuthScope:
    return AuthScope(
        organization_id=organization_id,
        workspace_id=organization_id,
        project_id=uuid4(),
        user_id=user_id or uuid4(),
    )


@pytest.fixture
def limited(monkeypatch):
    client = FakeRedis(server=FakeServer(), decode_responses=False)
    monkeypatch.setattr(cost_limits_service, "_counter_store", lambda: client)
    monkeypatch.setattr(env.agenta.api.cost_limits, "enabled", True)
    monkeypatch.setitem(
        env.agenta.api.cost_limits.limits,
        "sandbox_turns",
        CostLimitConfig(user=2, organization=3, window_seconds=3600),
    )


@pytest.mark.asyncio
async def test_wallet_refusals_count_as_admission_requests(limited, monkeypatch):
    set_wallets_enabled(monkeypatch, True)
    service = _service()
    scope = _scope(uuid4())

    async def no_balance(*, organization_id):
        return False

    monkeypatch.setattr(service.wallet, "check", no_balance)
    for turn in ("t-1", "t-2"):
        refused = await service.admit(scope=scope, turn_id=turn)
        assert not refused.allowed
        assert refused.code == WALLET_BALANCE_EXHAUSTED_CODE

    refused = await service.admit(scope=scope, turn_id="t-3")
    assert not refused.allowed
    assert refused.code == COST_LIMIT_REFUSED_CODE


@pytest.mark.asyncio
async def test_a_user_above_the_turn_limit_is_refused_and_holds_nothing(limited):
    holds = InMemorySessionTurnHolds()
    service = _service(holds)
    scope = _scope(uuid4())

    for turn in ("t-1", "t-2"):
        assert (await service.admit(scope=scope, turn_id=turn)).allowed
    refused = await service.admit(scope=scope, turn_id="t-3", session_id="s-3")

    assert not refused.allowed
    assert refused.code == COST_LIMIT_REFUSED_CODE == "rate_limited"
    assert "usage limit" in refused.message
    assert (scope.organization_id, "s-3") not in holds.holds


@pytest.mark.asyncio
async def test_several_users_of_one_organization_above_its_turn_limit_are_refused(
    limited,
):
    service = _service()
    organization_id = uuid4()

    for _ in range(3):
        assert (await service.admit(scope=_scope(organization_id))).allowed
    refused = await service.admit(scope=_scope(organization_id))

    assert not refused.allowed
    assert "organization" in refused.message


@pytest.mark.asyncio
async def test_a_limit_store_that_does_not_answer_refuses_the_turn(
    limited, monkeypatch
):
    class _Down:
        def pipeline(self, transaction=True):
            raise RedisConnectionError("down")

    monkeypatch.setattr(cost_limits_service, "_counter_store", lambda: _Down())

    refused = await _service().admit(scope=_scope(uuid4()))

    assert not refused.allowed
    assert refused.code == COST_LIMIT_REFUSED_CODE


@pytest.mark.asyncio
async def test_the_turn_limit_holds_with_the_wallet_off(limited, monkeypatch):
    set_wallets_enabled(monkeypatch, False)
    service = _service()
    scope = _scope(uuid4())

    for _ in range(2):
        assert (await service.admit(scope=scope)).allowed
    refused = await service.admit(scope=scope)

    assert not refused.allowed
    assert refused.code == COST_LIMIT_REFUSED_CODE


def test_the_admission_route_counts_turns_over_http_with_the_wallet_off(
    limited, monkeypatch
):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from oss.src.apis.fastapi.shared import runner_auth
    from oss.src.utils.context import (
        AuthContext,
        SecretCredentials,
        reset_auth_context,
        set_auth_context,
    )

    from ee.src.apis.fastapi.wallets.router import WalletsRouter

    set_wallets_enabled(monkeypatch, False)
    monkeypatch.setattr(runner_auth.env.runner, "token", "runner-secret")
    scope = _scope(uuid4())
    app = FastAPI()

    @app.middleware("http")
    async def _authenticated(request, call_next):
        token = set_auth_context(
            AuthContext(credentials=SecretCredentials(value="run"), scope=scope)
        )
        try:
            return await call_next(request)
        finally:
            reset_auth_context(token)

    # Only the admission router: the wallet's own routes are not mounted with it off.
    router = WalletsRouter(wallet_usage_service=None, sandbox_usage_service=_service())
    app.include_router(router.admission_router, prefix="/wallets")
    client = TestClient(app)
    headers = {
        "Authorization": "Access run-token",
        "X-Agenta-Runner-Token": "runner-secret",
    }

    answers = [
        client.post("/wallets/sandboxes/admit", json={}, headers=headers).json()
        for _ in range(3)
    ]

    assert [a["allowed"] for a in answers] == [True, True, False]
    assert answers[2]["code"] == COST_LIMIT_REFUSED_CODE
