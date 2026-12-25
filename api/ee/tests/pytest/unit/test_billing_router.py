from json import loads
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from ee.src.apis.fastapi.billing import router as billing_router_module
from ee.src.apis.fastapi.billing.router import BillingRouter
from ee.src.core.access.entitlements.types import DefaultPlan, Gauge
from ee.src.core.subscriptions.types import Event


@pytest.mark.asyncio
async def test_fetch_subscription_reads_periods_from_stripe_objects(monkeypatch):
    subscription_service = SimpleNamespace(
        read=AsyncMock(
            return_value=SimpleNamespace(
                plan=DefaultPlan.CLOUD_V0_PRO.value,
                anchor=12,
                subscription_id="sub_123",
            )
        )
    )
    router = BillingRouter(
        subscription_service=subscription_service,
        meters_service=SimpleNamespace(),
    )

    monkeypatch.setattr(billing_router_module.env.stripe, "api_key", "sk_test_123")
    monkeypatch.setattr(
        billing_router_module,
        "_load_stripe",
        lambda: SimpleNamespace(
            Subscription=SimpleNamespace(
                retrieve=lambda id: SimpleNamespace(
                    items=SimpleNamespace(
                        data=[
                            SimpleNamespace(
                                current_period_start=1710000000,
                                current_period_end=1712592000,
                            )
                        ]
                    ),
                    status="trialing",
                ),
            ),
        ),
    )

    result = await router.fetch_subscription(
        organization_id="org_123",
    )

    assert result == {
        "plan": DefaultPlan.CLOUD_V0_PRO.value,
        "type": "standard",
        "period_start": 1710000000,
        "period_end": 1712592000,
        "free_trial": True,
        "monthly_credits_musd": 29_000_000,
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "plan,monthly_credits_musd",
    [
        # A free plan has none, also while an old paid grant still runs in the wallet.
        (DefaultPlan.CLOUD_V0_HOBBY.value, 0),
        (DefaultPlan.CLOUD_V0_PRO.value, 29_000_000),
        (DefaultPlan.CLOUD_V0_BUSINESS.value, 320_000_000),
    ],
)
async def test_fetch_subscription_states_the_monthly_credits_of_the_current_plan(
    monkeypatch, plan, monthly_credits_musd
):
    router = BillingRouter(
        subscription_service=SimpleNamespace(
            read=AsyncMock(
                return_value=SimpleNamespace(
                    plan=plan, anchor=12, subscription_id="sub_123"
                )
            )
        ),
        meters_service=SimpleNamespace(),
    )
    monkeypatch.setattr(billing_router_module, "_load_stripe", lambda: None)
    monkeypatch.setattr(
        billing_router_module,
        "get_free_plan",
        lambda: DefaultPlan.CLOUD_V0_HOBBY.value,
    )

    result = await router.fetch_subscription(organization_id="org_123")

    assert result["plan"] == plan
    assert result["monthly_credits_musd"] == monthly_credits_musd


class DummyRequest:
    def __init__(self, payload: bytes = b"{}"):
        self._payload = payload
        self.headers = {}

    async def body(self):
        return self._payload


@pytest.mark.asyncio
async def test_handle_events_reads_subscription_created_metadata_from_stripe_objects(
    monkeypatch,
):
    subscription_service = SimpleNamespace(
        process_event=AsyncMock(return_value=object()),
    )
    router = BillingRouter(
        subscription_service=subscription_service,
        meters_service=SimpleNamespace(),
    )
    request = DummyRequest()

    monkeypatch.setattr(billing_router_module.env.stripe, "api_key", "sk_test_123")
    monkeypatch.setattr(
        billing_router_module.env.stripe, "webhook_secret", "whsec_test"
    )
    monkeypatch.setattr(
        billing_router_module,
        "_load_stripe",
        lambda: SimpleNamespace(
            api_key="sk_test_123",
            Webhook=SimpleNamespace(
                construct_event=lambda payload, sig, secret: SimpleNamespace(
                    type="customer.subscription.created",
                    data=SimpleNamespace(
                        object=SimpleNamespace(
                            id="sub_123",
                            billing_cycle_anchor=1710000000,
                            metadata=SimpleNamespace(
                                target=billing_router_module.env.stripe.webhook_target,
                                organization_id="org_123",
                                plan=DefaultPlan.CLOUD_V0_PRO.value,
                            ),
                        )
                    ),
                ),
            ),
        ),
    )

    response = await router.handle_events(request)

    assert response.status_code == 200
    assert loads(response.body) == {"status": "success"}
    subscription_service.process_event.assert_awaited_once_with(
        organization_id="org_123",
        event=Event.SUBSCRIPTION_CREATED,
        subscription_id="sub_123",
        plan=DefaultPlan.CLOUD_V0_PRO.value,
        anchor=9,
    )


@pytest.mark.asyncio
async def test_handle_events_reads_invoice_metadata_from_stripe_objects(monkeypatch):
    subscription_service = SimpleNamespace(
        process_event=AsyncMock(return_value=object()),
    )
    router = BillingRouter(
        subscription_service=subscription_service,
        meters_service=SimpleNamespace(),
    )
    request = DummyRequest()

    monkeypatch.setattr(billing_router_module.env.stripe, "api_key", "sk_test_123")
    monkeypatch.setattr(
        billing_router_module.env.stripe, "webhook_secret", "whsec_test"
    )
    monkeypatch.setattr(
        billing_router_module,
        "_load_stripe",
        lambda: SimpleNamespace(
            api_key="sk_test_123",
            Webhook=SimpleNamespace(
                construct_event=lambda payload, sig, secret: SimpleNamespace(
                    type="invoice.payment_succeeded",
                    data=SimpleNamespace(
                        object=SimpleNamespace(
                            subscription="sub_123",
                            subscription_details=SimpleNamespace(
                                metadata=SimpleNamespace(
                                    target=billing_router_module.env.stripe.webhook_target,
                                    organization_id="org_456",
                                )
                            ),
                        )
                    ),
                ),
            ),
        ),
    )

    response = await router.handle_events(request)

    assert response.status_code == 200
    assert loads(response.body) == {"status": "success"}
    subscription_service.process_event.assert_awaited_once_with(
        organization_id="org_456",
        event=Event.SUBSCRIPTION_RESUMED,
        subscription_id="sub_123",
        plan=None,
        anchor=None,
    )


@pytest.mark.asyncio
async def test_cancel_subscription_updates_local_state_after_stripe_cancel(monkeypatch):
    subscription_service = SimpleNamespace(
        read=AsyncMock(
            return_value=SimpleNamespace(
                plan=DefaultPlan.CLOUD_V0_BUSINESS.value,
                subscription_id="sub_123",
            )
        ),
        process_event=AsyncMock(return_value=object()),
    )
    router = BillingRouter(
        subscription_service=subscription_service,
        meters_service=SimpleNamespace(),
    )
    router._reset_organization_flags = AsyncMock()

    retrieve = Mock(return_value=SimpleNamespace(status="active"))
    cancel = Mock()
    monkeypatch.setattr(
        billing_router_module,
        "_load_stripe",
        lambda: SimpleNamespace(
            Subscription=SimpleNamespace(retrieve=retrieve, cancel=cancel),
        ),
    )

    response = await router.cancel_subscription(organization_id="org_123")

    assert response.status_code == 200
    retrieve.assert_called_once_with("sub_123")
    cancel.assert_called_once_with("sub_123")
    subscription_service.process_event.assert_awaited_once_with(
        organization_id="org_123",
        event=Event.SUBSCRIPTION_CANCELLED,
    )
    router._reset_organization_flags.assert_awaited_once_with("org_123")


@pytest.mark.asyncio
async def test_cancel_subscription_is_idempotent_for_free_plan_without_stripe_subscription():
    subscription_service = SimpleNamespace(
        read=AsyncMock(
            return_value=SimpleNamespace(
                plan=DefaultPlan.CLOUD_V0_HOBBY.value,
                subscription_id=None,
            )
        ),
        process_event=AsyncMock(),
    )
    router = BillingRouter(
        subscription_service=subscription_service,
        meters_service=SimpleNamespace(),
    )

    response = await router.cancel_subscription(organization_id="org_123")

    assert response.status_code == 200
    subscription_service.process_event.assert_not_awaited()


@pytest.mark.asyncio
async def test_cancel_subscription_reconciles_when_stripe_is_already_canceled(
    monkeypatch,
):
    subscription_service = SimpleNamespace(
        read=AsyncMock(
            return_value=SimpleNamespace(
                plan=DefaultPlan.CLOUD_V0_BUSINESS.value,
                subscription_id="sub_123",
            )
        ),
        process_event=AsyncMock(return_value=object()),
    )
    router = BillingRouter(
        subscription_service=subscription_service,
        meters_service=SimpleNamespace(),
    )
    router._reset_organization_flags = AsyncMock()

    retrieve = Mock(return_value=SimpleNamespace(status="canceled"))
    cancel = Mock()
    monkeypatch.setattr(
        billing_router_module,
        "_load_stripe",
        lambda: SimpleNamespace(
            Subscription=SimpleNamespace(retrieve=retrieve, cancel=cancel),
        ),
    )

    response = await router.cancel_subscription(organization_id="org_123")

    assert response.status_code == 200
    retrieve.assert_called_once_with("sub_123")
    cancel.assert_not_called()
    subscription_service.process_event.assert_awaited_once_with(
        organization_id="org_123",
        event=Event.SUBSCRIPTION_CANCELLED,
    )
    router._reset_organization_flags.assert_awaited_once_with("org_123")


def _payment_failed_event(organization_id: str = "org_456", shape: str = "2023-10-16"):
    """An invoice.payment_failed delivery, in one of two Stripe API shapes.

    "2023-10-16" is the shape production receives. The invoice carries the
    subscription id and `subscription_details` at the top level, and Stripe also
    adds `parent`.
    "2025-03-31" is the newer shape, where only `parent` holds them.
    """

    metadata = SimpleNamespace(
        organization_id=organization_id,
        plan=DefaultPlan.CLOUD_V0_PRO.value,
        target=billing_router_module.env.stripe.webhook_target,
    )
    parent = SimpleNamespace(
        type="subscription_details",
        subscription_details=SimpleNamespace(
            subscription="sub_123",
            metadata=metadata,
        ),
    )

    if shape == "2023-10-16":
        invoice = SimpleNamespace(
            id="in_123",
            billing_reason="subscription_cycle",
            status="open",
            attempt_count=4,
            next_payment_attempt=None,
            subscription="sub_123",
            subscription_details=SimpleNamespace(metadata=metadata),
            parent=parent,
        )
    else:
        invoice = SimpleNamespace(
            id="in_123",
            billing_reason="subscription_cycle",
            status="open",
            parent=parent,
        )

    return SimpleNamespace(
        id="evt_payment_failed",
        type="invoice.payment_failed",
        data=SimpleNamespace(object=invoice),
    )


def _install_stripe(monkeypatch, event):
    monkeypatch.setattr(billing_router_module.env.stripe, "api_key", "sk_test_123")
    monkeypatch.setattr(
        billing_router_module.env.stripe, "webhook_secret", "whsec_test"
    )
    monkeypatch.setattr(
        billing_router_module,
        "_load_stripe",
        lambda: SimpleNamespace(
            api_key="sk_test_123",
            Webhook=SimpleNamespace(construct_event=lambda payload, sig, secret: event),
        ),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("shape", ["2023-10-16", "2025-03-31"])
async def test_payment_failed_pauses_a_paid_subscription(monkeypatch, shape):
    subscription_service = SimpleNamespace(
        process_event=AsyncMock(return_value=object()),
    )
    router = BillingRouter(
        subscription_service=subscription_service,
        meters_service=SimpleNamespace(),
    )
    _install_stripe(monkeypatch, _payment_failed_event(shape=shape))

    response = await router.handle_events(DummyRequest())

    assert response.status_code == 200
    assert loads(response.body) == {"status": "success"}
    subscription_service.process_event.assert_awaited_once_with(
        organization_id="org_456",
        event=Event.SUBSCRIPTION_PAUSED,
        subscription_id="sub_123",
        plan=None,
        anchor=None,
    )


@pytest.mark.asyncio
async def test_a_refused_payment_failed_event_answers_4xx_not_500(monkeypatch):
    subscription_service = SimpleNamespace(
        process_event=AsyncMock(
            side_effect=billing_router_module.EventException(
                "Event subscription_paused does not apply to organization ID "
                "org_456, whose recorded plan is cloud_v0_hobby"
            )
        ),
    )
    router = BillingRouter(
        subscription_service=subscription_service,
        meters_service=SimpleNamespace(),
    )
    _install_stripe(monkeypatch, _payment_failed_event())

    response = await router.handle_events(DummyRequest())

    assert response.status_code == 400
    body = loads(response.body)
    assert body["status"] == "error"
    assert "invoice.payment_failed" in body["message"]
    # The recorded plan belongs in the log, not in a body this endpoint returns
    # to an unauthenticated caller when no webhook secret is set.
    assert "cloud_v0_hobby" not in body["message"]


@pytest.mark.asyncio
async def test_a_refused_event_logs_the_event_id_the_organization_and_the_reason(
    monkeypatch,
):
    warnings = []
    monkeypatch.setattr(
        billing_router_module.log,
        "warn",
        lambda message, *args, **kwargs: warnings.append(message % args),
    )

    subscription_service = SimpleNamespace(
        process_event=AsyncMock(
            side_effect=billing_router_module.EventException("no subscription row")
        ),
    )
    router = BillingRouter(
        subscription_service=subscription_service,
        meters_service=SimpleNamespace(),
    )
    _install_stripe(monkeypatch, _payment_failed_event())

    await router.handle_events(DummyRequest())

    rejection = [line for line in warnings if "Rejecting stripe event" in line]
    assert len(rejection) == 1
    assert "invoice.payment_failed" in rejection[0]
    assert "evt_payment_failed" in rejection[0]
    assert "org_456" in rejection[0]
    assert "no subscription row" in rejection[0]


@pytest.mark.asyncio
async def test_an_unexpected_failure_still_answers_500_with_a_log(monkeypatch):
    errors = []
    monkeypatch.setattr(
        billing_router_module.log,
        "error",
        lambda message, *args, **kwargs: errors.append(message % args),
    )

    subscription_service = SimpleNamespace(
        process_event=AsyncMock(side_effect=RuntimeError("database is down")),
    )
    router = BillingRouter(
        subscription_service=subscription_service,
        meters_service=SimpleNamespace(),
    )
    _install_stripe(monkeypatch, _payment_failed_event())

    with pytest.raises(billing_router_module.HTTPException) as caught:
        await router.handle_events(DummyRequest())

    assert caught.value.status_code == 500
    assert any("evt_payment_failed" in line and "org_456" in line for line in errors)


@pytest.mark.asyncio
async def test_a_payment_failure_after_the_cancellation_is_acknowledged(monkeypatch):
    # Stripe cancels a subscription when its last payment retry fails, and sends
    # invoice.payment_failed and customer.subscription.deleted in the same second.
    # When the cancellation lands first, the row already records the free plan
    # and no subscription id. The failure that follows has nothing to pause.
    from ee.src.core.subscriptions import service as subscriptions_service_module
    from ee.src.core.subscriptions.service import SubscriptionsService
    from ee.src.core.subscriptions.types import SubscriptionDTO

    hobby = DefaultPlan.CLOUD_V0_HOBBY.value
    organization_id = "00000000-0000-7000-8000-000000000001"

    class _DAO:
        async def read(self, *, organization_id):
            return SubscriptionDTO(
                organization_id=organization_id,
                customer_id="cus_123",
                subscription_id=None,
                plan=hobby,
                active=True,
                anchor=1,
            )

        async def update(self, *, subscription):
            raise AssertionError("a stale event must not write the row")

    infos = []
    monkeypatch.setattr(subscriptions_service_module, "get_free_plan", lambda: hobby)
    monkeypatch.setattr(
        subscriptions_service_module,
        "_load_stripe",
        lambda: SimpleNamespace(
            Subscription=SimpleNamespace(
                retrieve=lambda subscription_id: SimpleNamespace(status="canceled")
            )
        ),
    )
    monkeypatch.setattr(
        subscriptions_service_module.log,
        "info",
        lambda message, *args, **kwargs: infos.append(message % args),
    )

    router = BillingRouter(
        subscription_service=SubscriptionsService(subscriptions_dao=_DAO()),
        meters_service=SimpleNamespace(),
    )
    _install_stripe(monkeypatch, _payment_failed_event(organization_id))

    response = await router.handle_events(DummyRequest())

    assert response.status_code == 200
    assert any(
        "stale subscription event" in line
        and organization_id in line
        and "sub_123" in line
        for line in infos
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "cloud, plan, members",
    [
        # Self-hosted counts the organization's members, owner included.
        (False, DefaultPlan.SELF_HOSTED_COMMUNITY.value, 3),
        # Cloud bills per seat from the gauge, so it keeps reading the gauge.
        (True, DefaultPlan.CLOUD_V0_PRO.value, 7),
    ],
)
async def test_usage_members_count(monkeypatch, cloud, plan, members):
    organization_id = "00000000-0000-0000-0000-000000000001"
    gauge = SimpleNamespace(value=7)
    router = BillingRouter(
        subscription_service=SimpleNamespace(
            read=AsyncMock(return_value=SimpleNamespace(plan=plan, anchor=1))
        ),
        meters_service=SimpleNamespace(
            fetch=AsyncMock(
                side_effect=lambda *, scope, key, period: (
                    [gauge] if key.name == "USERS" else []
                )
            )
        ),
    )
    count = AsyncMock(return_value=3)
    monkeypatch.setattr(billing_router_module, "is_cloud", lambda: cloud)
    monkeypatch.setattr(
        billing_router_module,
        "get_auth_scope",
        lambda: SimpleNamespace(organization_id=organization_id),
    )
    monkeypatch.setattr(billing_router_module, "scope_from", lambda scope: None)
    monkeypatch.setattr(
        billing_router_module.db_manager, "count_organization_members", count
    )

    usage = await router.fetch_usage()

    assert usage[Gauge.USERS]["value"] == members
    if cloud:
        count.assert_not_awaited()
    else:
        count.assert_awaited_once_with(organization_id)
