"""The Stripe webhook trusts only signed events.

With Stripe off, the route acknowledges and does nothing. With Stripe on, an event
needs a valid signature, and a missing webhook secret refuses every event (503). The
signatures here are made and checked by the real Stripe library.
"""

import hashlib
import hmac
import time
from json import dumps, loads
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
import stripe as stripe_library

from ee.src.apis.fastapi.billing import router as billing_router_module
from ee.src.apis.fastapi.billing.router import BillingRouter
from ee.src.core.access.entitlements.types import DefaultPlan
from ee.src.core.subscriptions.types import Event

SECRET = "whsec_test_signature"


def _payload() -> bytes:
    return dumps(
        {
            "id": "evt_123",
            "object": "event",
            "type": "customer.subscription.created",
            "data": {
                "object": {
                    "id": "sub_123",
                    "object": "subscription",
                    "billing_cycle_anchor": 1710000000,
                    "metadata": {
                        "target": billing_router_module.env.stripe.webhook_target,
                        "organization_id": "org_123",
                        "plan": DefaultPlan.CLOUD_V0_PRO.value,
                    },
                }
            },
        }
    ).encode()


def _signature(payload: bytes, secret: str, *, age_seconds: int = 0) -> str:
    timestamp = int(time.time()) - age_seconds
    signed = f"{timestamp}.{payload.decode()}".encode()
    digest = hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    return f"t={timestamp},v1={digest}"


class _Request:
    def __init__(self, payload: bytes, signature: str | None):
        self._payload = payload
        self.headers = {} if signature is None else {"stripe-signature": signature}

    async def body(self):
        return self._payload


@pytest.fixture
def router(monkeypatch):
    monkeypatch.setattr(billing_router_module.env.stripe, "api_key", "sk_test_123")
    monkeypatch.setattr(billing_router_module.env.stripe, "webhook_secret", SECRET)
    monkeypatch.setattr(billing_router_module.env.wallets, "enabled", False)
    monkeypatch.setattr(billing_router_module, "_load_stripe", lambda: stripe_library)
    return BillingRouter(
        subscription_service=SimpleNamespace(
            process_event=AsyncMock(return_value=object()),
        ),
        meters_service=SimpleNamespace(),
    )


@pytest.mark.asyncio
async def test_a_signed_event_is_processed(router):
    payload = _payload()

    response = await router.handle_events(
        _Request(payload, _signature(payload, SECRET))
    )

    assert response.status_code == 200
    router.subscription_service.process_event.assert_awaited_once_with(
        organization_id="org_123",
        event=Event.SUBSCRIPTION_CREATED,
        subscription_id="sub_123",
        plan=DefaultPlan.CLOUD_V0_PRO.value,
        anchor=9,
    )


@pytest.mark.asyncio
async def test_an_event_without_a_signature_is_refused(router):
    response = await router.handle_events(_Request(_payload(), None))

    assert response.status_code == 401
    router.subscription_service.process_event.assert_not_awaited()


@pytest.mark.asyncio
async def test_an_event_signed_with_another_secret_is_refused(router):
    payload = _payload()

    response = await router.handle_events(
        _Request(payload, _signature(payload, "whsec_other"))
    )

    assert response.status_code == 401
    router.subscription_service.process_event.assert_not_awaited()


@pytest.mark.asyncio
async def test_an_old_signed_event_is_refused(router):
    # Stripe's default tolerance is 300 seconds; a signature from an hour ago is stale.
    payload = _payload()

    response = await router.handle_events(
        _Request(payload, _signature(payload, SECRET, age_seconds=3600))
    )

    assert response.status_code == 401
    router.subscription_service.process_event.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("secret", [None, "", "   "])
async def test_without_a_webhook_secret_every_event_is_refused(
    router, monkeypatch, secret
):
    monkeypatch.setattr(billing_router_module.env.stripe, "webhook_secret", secret)
    payload = _payload()

    # Neither an unsigned event nor one that carries some signature gets through.
    for signature in (None, _signature(payload, "whsec_any")):
        response = await router.handle_events(_Request(payload, signature))

        assert response.status_code == 503
        assert loads(response.body)["message"] == "Webhook not configured"

    router.subscription_service.process_event.assert_not_awaited()


@pytest.mark.asyncio
async def test_with_stripe_off_the_route_acknowledges_and_does_nothing(
    router, monkeypatch
):
    monkeypatch.setattr(billing_router_module.env.stripe, "api_key", None)
    monkeypatch.setattr(billing_router_module.env.stripe, "webhook_secret", None)

    response = await router.handle_events(_Request(_payload(), None))

    assert response.status_code == 200
    assert loads(response.body)["message"] == "Stripe not configured"
    router.subscription_service.process_event.assert_not_awaited()


@pytest.mark.asyncio
async def test_with_stripe_configured_but_not_loaded_every_event_is_refused(
    router, monkeypatch
):
    monkeypatch.setattr(billing_router_module, "_load_stripe", lambda: None)
    payload = _payload()

    response = await router.handle_events(
        _Request(payload, _signature(payload, SECRET))
    )

    assert response.status_code == 503
    router.subscription_service.process_event.assert_not_awaited()
