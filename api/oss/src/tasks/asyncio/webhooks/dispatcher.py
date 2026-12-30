"""Webhook dispatcher — asyncio side of the delivery pipeline.

Reads grouped EventMessages (already parsed by the events worker), finds
matching active subscriptions for each project (from cache or Postgres),
and enqueues one TaskIQ delivery task per (event, subscription) pair. The task names the
subscription. The worker reads the address, the headers and the secret when it sends, so
neither the cache nor the queue holds them.

The dispatcher is intentionally self-contained so it can be extracted into
its own consumer process later without changing its internal logic.
"""

import asyncio
from typing import Any, Dict, List
from uuid import UUID

from oss.src.core.events.types import EventType
from oss.src.core.webhooks.types import (
    SUBSCRIPTIONS_WITHOUT_SECRETS_CACHE_KEY,
    WebhookEventType,
    WebhookSubscription,
    WebhookSubscriptionQuery,
)
from oss.src.core.webhooks.interfaces import WebhooksDAOInterface
from oss.src.utils.caching import get_cache, set_cache, AGENTA_CACHE_TTL
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)


class WebhookDispatchError(Exception):
    """Raised when one or more deliveries in a batch failed to enqueue, so the events worker
    skips ACK/DEL and the whole batch is retried. Redelivery is deduped by the deterministic
    delivery_id, so already-enqueued deliveries are not sent twice."""


_ENQUEUE_TIMEOUT_SECONDS = 5.0


class WebhooksDispatcher:
    """Dispatches webhook delivery tasks for a batch of ingested events.

    Constructed once at worker startup and injected into EventsWorker.
    The deliver_task parameter is the registered TaskIQ task callable
    (supports .kiq() for async enqueuing).
    """

    def __init__(
        self,
        *,
        subscriptions_dao: WebhooksDAOInterface,
        deliver_task: Any,
    ):
        self.subscriptions_dao = subscriptions_dao
        self.deliver_task = deliver_task

    # --- internal helpers ---------------------------------------------------- #

    async def _get_subscriptions(
        self,
        *,
        project_id: UUID,
    ) -> List[WebhookSubscription]:
        """The project's subscriptions, without secrets and header values.

        Hits the cache on warm paths; falls back to Postgres on miss.
        """
        cached = await get_cache(
            namespace="webhooks",
            project_id=str(project_id),
            key=SUBSCRIPTIONS_WITHOUT_SECRETS_CACHE_KEY,
            model=WebhookSubscription,
            is_list=True,
        )

        if cached is not None:
            return cached

        listed = await self.subscriptions_dao.query_subscriptions(
            project_id=project_id,
            #
            subscription=WebhookSubscriptionQuery(),
        )

        result = [
            sub.model_copy(
                update={
                    "secret": None,
                    "data": sub.data.model_copy(update={"headers": None}),
                }
            )
            for sub in listed
        ]

        await set_cache(
            namespace="webhooks",
            project_id=str(project_id),
            key=SUBSCRIPTIONS_WITHOUT_SECRETS_CACHE_KEY,
            value=result,
            ttl=AGENTA_CACHE_TTL,
        )

        return result

    # --- public API ---------------------------------------------------------- #

    async def dispatch(
        self,
        *,
        batches: List[Dict[str, Any]],
    ) -> None:
        """Fan out TaskIQ delivery tasks for all (event, subscription) matches."""
        enqueue_failures = 0

        for project_batch in batches:
            project_id = project_batch["project_id"]
            events_count = len(project_batch["events"])

            log.info(
                "[WEBHOOKS DISPATCHER] Processing batch",
                project_id=str(project_id),
                events=events_count,
            )

            try:
                subscriptions = await self._get_subscriptions(
                    project_id=project_id,
                )

            except Exception as e:
                log.error(
                    f"[WEBHOOKS DISPATCHER] Failed to load subscriptions "
                    f"for project {project_id}: {e}"
                )

                enqueue_failures += len(project_batch["events"])

                continue

            if not subscriptions:
                continue

            for msg in project_batch["events"]:
                event = msg.event
                event_type = event.event_type.value

                try:
                    WebhookEventType(event_type)
                except ValueError:
                    log.debug(
                        "[WEBHOOKS DISPATCHER] Skipping non-subscribable event_type %r",
                        event_type,
                    )
                    continue

                target_subscription_id = None

                if event.event_type == EventType.WEBHOOKS_SUBSCRIPTIONS_TESTED:
                    target_subscription_id = (
                        (event.attributes or {}).get("subscription_id")
                        if event.attributes
                        else None
                    )

                if target_subscription_id is not None:
                    matching = [
                        sub
                        for sub in subscriptions
                        if str(sub.id) == target_subscription_id
                    ]

                else:
                    matching = [
                        sub
                        for sub in subscriptions
                        if (
                            sub.data.event_types is None
                            or event_type in sub.data.event_types
                        )
                    ]

                log.info(
                    "[WEBHOOKS DISPATCHER] Event matched",
                    event_type=event_type,
                    event_id=str(event.event_id),
                    subscriptions=len(subscriptions),
                    matching=len(matching),
                )

                for sub in matching:
                    flags = getattr(sub, "flags", None)
                    if flags is not None and not getattr(flags, "is_active", True):
                        log.info(
                            f"[WEBHOOKS DISPATCHER] Skipping subscription {sub.id} "
                            f"— inactive"
                        )
                        continue

                    try:
                        await asyncio.wait_for(
                            self.deliver_task.kiq(
                                project_id=str(project_id),
                                subscription_id=str(sub.id),
                                event=event.model_dump(
                                    mode="json",
                                    exclude_none=True,
                                ),
                            ),
                            timeout=_ENQUEUE_TIMEOUT_SECONDS,
                        )
                        log.info(
                            f"[WEBHOOKS DISPATCHER] Enqueued delivery "
                            f"event={event.event_id} subscription={sub.id}"
                        )
                    except Exception as e:
                        log.error(
                            f"[WEBHOOKS DISPATCHER] Failed to enqueue delivery "
                            f"for subscription {sub.id}: {e}"
                        )
                        enqueue_failures += 1

        if enqueue_failures > 0:
            # Raise so the events worker skips ACK/DEL and retries the whole batch. Without this
            # the batch is acked and the failed deliveries are dropped for good. Redelivery is
            # safe: the deterministic delivery_id dedups already-enqueued deliveries.
            raise WebhookDispatchError(
                f"{enqueue_failures} deliveries failed to enqueue"
            )
