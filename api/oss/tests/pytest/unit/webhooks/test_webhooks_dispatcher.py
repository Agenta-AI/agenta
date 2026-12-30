from types import SimpleNamespace
from uuid import uuid4

import pytest
from unittest.mock import AsyncMock, MagicMock

from oss.src.core.events.types import EventType
from oss.src.core.webhooks.types import WebhookEventType
from oss.src.tasks.asyncio.webhooks.dispatcher import (
    WebhooksDispatcher,
    WebhookDispatchError,
)


class FakeEvent:
    def __init__(self, *, event_type: EventType):
        self.event_type = event_type
        self.event_id = uuid4()
        self.attributes = None

    def model_dump(self, **_kwargs):
        return {
            "event_id": str(self.event_id),
            "event_type": self.event_type.value,
        }


class FakeSubscription:
    def __init__(
        self,
        *,
        subscription_id: str,
        event_types: list[WebhookEventType] | None,
    ):
        self.id = subscription_id
        self.name = f"sub-{subscription_id}"
        self.data = SimpleNamespace(
            event_types=event_types,
            url="https://example.com/webhook",
            headers=None,
            payload_fields=None,
            auth_mode=None,
        )

    def model_dump(self, **_kwargs):
        return {
            "id": self.id,
            "name": self.name,
            "data": {
                "url": self.data.url,
                "event_types": [
                    event_type.value for event_type in self.data.event_types
                ]
                if self.data.event_types is not None
                else None,
            },
        }


@pytest.mark.anyio
async def test_dispatch_real_event_without_flags_still_enqueues_matching_subscription(
    anyio_backend,
):
    assert anyio_backend == "asyncio"
    matching = FakeSubscription(
        subscription_id=str(uuid4()),
        event_types=[WebhookEventType.ENVIRONMENTS_REVISIONS_COMMITTED],
    )
    non_matching = FakeSubscription(
        subscription_id=str(uuid4()),
        event_types=[WebhookEventType.WEBHOOKS_SUBSCRIPTIONS_TESTED],
    )

    deliver_task = MagicMock()
    deliver_task.kiq = AsyncMock()

    dispatcher = WebhooksDispatcher(
        subscriptions_dao=MagicMock(),
        deliver_task=deliver_task,
    )
    dispatcher._get_subscriptions = AsyncMock(return_value=[matching, non_matching])

    project_id = uuid4()
    event = FakeEvent(event_type=EventType.ENVIRONMENTS_REVISIONS_COMMITTED)
    message = SimpleNamespace(event=event)

    await dispatcher.dispatch(batches=[{"project_id": project_id, "events": [message]}])

    deliver_task.kiq.assert_awaited_once()
    # Nothing else: the worker reads the address, the headers and the secret.
    assert deliver_task.kiq.await_args.kwargs == {
        "project_id": str(project_id),
        "subscription_id": matching.id,
        "event": event.model_dump(),
    }


@pytest.mark.anyio
async def test_dispatch_one_failing_delivery_raises_after_others_enqueue(
    anyio_backend,
):
    assert anyio_backend == "asyncio"
    failing = FakeSubscription(
        subscription_id=str(uuid4()),
        event_types=None,
    )
    succeeding = FakeSubscription(
        subscription_id=str(uuid4()),
        event_types=None,
    )

    deliver_task = MagicMock()

    async def kiq(**kwargs):
        if kwargs["subscription_id"] == failing.id:
            raise RuntimeError("enqueue boom")
        return None

    deliver_task.kiq = AsyncMock(side_effect=kiq)

    dispatcher = WebhooksDispatcher(
        subscriptions_dao=MagicMock(),
        deliver_task=deliver_task,
    )
    dispatcher._get_subscriptions = AsyncMock(return_value=[failing, succeeding])

    project_id = uuid4()
    event = FakeEvent(event_type=EventType.ENVIRONMENTS_REVISIONS_COMMITTED)
    message = SimpleNamespace(event=event)

    # A failed enqueue must raise so the worker skips ACK/DEL and retries the whole batch
    # (redelivery is deduped by the deterministic delivery_id). The good deliveries are
    # still attempted before the batch-level raise.
    with pytest.raises(WebhookDispatchError):
        await dispatcher.dispatch(
            batches=[{"project_id": project_id, "events": [message]}]
        )

    enqueued_subscription_ids = {
        call.kwargs["subscription_id"] for call in deliver_task.kiq.await_args_list
    }
    assert succeeding.id in enqueued_subscription_ids
    assert failing.id in enqueued_subscription_ids  # attempted, but its enqueue failed


@pytest.fixture
def anyio_backend():
    return "asyncio"
