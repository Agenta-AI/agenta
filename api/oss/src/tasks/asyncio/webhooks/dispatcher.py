"""Webhook dispatcher — asyncio side of the delivery pipeline.

Reads grouped EventMessages (already parsed by the events worker), finds
matching active subscriptions for each project (from cache or Postgres),
and enqueues one TaskIQ delivery task per (event, subscription) pair.

The dispatcher is intentionally self-contained so it can be extracted into
its own consumer process later without changing its internal logic.
"""

import asyncio
from typing import Any, Dict, List, Set, Tuple
from uuid import UUID

from oss.src.core.events.types import EventType
from oss.src.core.webhooks.delivery import (
    SECRET_NOT_READABLE_ERROR,
    make_delivery_id,
    subscription_context,
    unsent_delivery,
)
from oss.src.core.webhooks.exceptions import WebhookSecretNotReadableError
from oss.src.core.webhooks.types import (
    SUBSCRIPTIONS_CACHE_KEY,
    WebhookEventType,
    WebhookSubscription,
    WebhookSubscriptionQuery,
)
from oss.src.core.webhooks.interfaces import WebhooksDAOInterface
from oss.src.utils.caching import get_cache, set_cache, AGENTA_CACHE_TTL
from oss.src.utils.crypting import decrypt, encrypt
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
    ) -> Tuple[List[WebhookSubscription], Set[UUID]]:
        """The project's subscriptions with their secrets, and the ids of those whose
        stored secret does not open.

        Hits the cache on warm paths; falls back to Postgres on miss. A list with a secret
        that does not open is not cached.
        """
        cached = await get_cache(
            namespace="webhooks",
            project_id=str(project_id),
            key=SUBSCRIPTIONS_CACHE_KEY,
            model=WebhookSubscription,
            is_list=True,
        )

        if cached is not None:
            try:
                return [
                    sub.model_copy(update={"secret": decrypt(sub.secret)})
                    if sub.secret
                    else sub
                    for sub in cached
                ], set()
            except ValueError:
                log.warning(
                    f"[WEBHOOKS DISPATCHER] Cached secrets of project {project_id} "
                    f"do not open, reading the database"
                )

        listed = await self.subscriptions_dao.query_subscriptions(
            project_id=project_id,
            #
            subscription=WebhookSubscriptionQuery(),
        )

        result: List[WebhookSubscription] = []
        unreadable: Set[UUID] = set()

        for sub in listed:
            try:
                # Read again with its secret, in one statement, so that an edit in between
                # cannot pair the former address with the new secret.
                current = await self.subscriptions_dao.fetch_subscription_with_secret(
                    project_id=project_id,
                    subscription_id=sub.id,
                )
            except WebhookSecretNotReadableError as error:
                current = error.subscription
                unreadable.add(sub.id)

            if current is not None:
                result.append(current)

        if not unreadable:
            await set_cache(
                namespace="webhooks",
                project_id=str(project_id),
                key=SUBSCRIPTIONS_CACHE_KEY,
                value=[
                    sub.model_copy(update={"secret": encrypt(sub.secret)})
                    if sub.secret
                    else sub
                    for sub in result
                ],
                ttl=AGENTA_CACHE_TTL,
            )

        return result, unreadable

    async def _exists(self, *, project_id: UUID, subscription_id: UUID) -> bool:
        """False only when the subscription is deleted, because then its delivery records
        are deleted too, and a record that was not written is no failure."""
        try:
            return (
                await self.subscriptions_dao.fetch_subscription(
                    project_id=project_id, subscription_id=subscription_id
                )
                is not None
            )
        except Exception:
            return True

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
                subscriptions, unreadable = await self._get_subscriptions(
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

                    if sub.id in unreadable:
                        log.error(
                            f"[WEBHOOKS DISPATCHER] Secret of subscription {sub.id} "
                            f"in project {project_id} does not open, recording a "
                            f"failed delivery of event {event.event_id}"
                        )
                        try:
                            await self.subscriptions_dao.create_delivery(
                                project_id=project_id,
                                user_id=None,
                                delivery=unsent_delivery(
                                    subscription_id=sub.id,
                                    event_id=event.event_id,
                                    event_type=event_type,
                                    url=str(sub.data.url),
                                    error=SECRET_NOT_READABLE_ERROR,
                                ),
                            )
                        except Exception as e:
                            log.error(
                                f"[WEBHOOKS DISPATCHER] Failed to record a delivery "
                                f"for subscription {sub.id} in project {project_id}: "
                                f"{type(e).__name__}"
                            )
                            if await self._exists(
                                project_id=project_id, subscription_id=sub.id
                            ):
                                enqueue_failures += 1
                        continue

                    if not sub.secret:
                        log.warning(
                            f"[WEBHOOKS DISPATCHER] Skipping subscription {sub.id} "
                            f"in project {project_id} — no secret resolved for event "
                            f"{event.event_id}"
                        )
                        continue

                    try:
                        delivery_id = make_delivery_id(
                            event_id=event.event_id,
                            subscription_id=sub.id,
                        )

                        await asyncio.wait_for(
                            self.deliver_task.kiq(
                                project_id=str(project_id),
                                #
                                delivery_id=str(delivery_id),
                                #
                                subscription_id=str(sub.id),
                                event_id=str(event.event_id),
                                #
                                url=str(sub.data.url),
                                headers=sub.data.headers or {},
                                payload_fields=sub.data.payload_fields,
                                auth_mode=sub.data.auth_mode,
                                #
                                event_type=event_type,
                                #
                                subscription=subscription_context(sub),
                                event=event.model_dump(
                                    mode="json",
                                    exclude_none=True,
                                ),
                                #
                                encrypted_secret=encrypt(sub.secret),
                            ),
                            timeout=_ENQUEUE_TIMEOUT_SECONDS,
                        )
                        log.info(
                            f"[WEBHOOKS DISPATCHER] Enqueued delivery "
                            f"delivery={delivery_id} event={event.event_id} "
                            f"subscription={sub.id}"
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
