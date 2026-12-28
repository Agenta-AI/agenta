from typing import Any, Dict, Optional
from uuid import UUID

from taskiq import Context, TaskiqDepends
from taskiq_redis import RedisStreamBroker

from oss.src.dbs.postgres.webhooks.dao import WebhooksDAO
from oss.src.tasks.taskiq.webhooks.tasks import deliver_event as deliver_event_impl
from oss.src.tasks.taskiq.webhooks.tasks import deliver_webhook as deliver_webhook_impl
from oss.src.tasks.taskiq.webhooks.tasks import ScheduleRetry
from oss.src.tasks.taskiq.webhooks.retries import RETRY_COUNT_LABEL, WebhookRetries
from oss.src.core.webhooks.delivery import make_delivery_id
from oss.src.core.webhooks.types import WEBHOOK_RETRY_DELAYS
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)


def _retry_count(context: Context) -> int:
    try:
        return int(context.message.labels.get(RETRY_COUNT_LABEL, 0) or 0)
    except (TypeError, ValueError):
        return 0


class WebhooksWorker:
    """Registers and owns the TaskIQ webhook delivery tasks.

    deliver_webhook receives all delivery data inline (no DB reads). deliver_event receives
    the subscription id and the event, and reads the rest when it sends. No dispatcher sends
    deliver_event yet: every worker must know it first, because workers of two releases
    share the queue.

    A delivery that fails is tried again by a deliver_event message, whichever message
    came first, so that a new try follows the subscription as it is then.
    """

    def __init__(
        self,
        *,
        broker: RedisStreamBroker,
        webhooks_dao: WebhooksDAO,
    ):
        self.broker = broker
        self.webhooks_dao = webhooks_dao
        self.retries = WebhookRetries(broker=broker)

        self._register_tasks()

    def _schedule_retry(
        self,
        *,
        project_id: str,
        subscription_id: str,
        event: Dict[str, Any],
        retry_count: int,
    ) -> Optional[ScheduleRetry]:
        """None on the last try."""
        if retry_count >= len(WEBHOOK_RETRY_DELAYS):
            return None

        async def schedule() -> None:
            delivery_id = make_delivery_id(
                event_id=UUID(event["event_id"]),
                subscription_id=UUID(subscription_id),
            )
            await self.retries.add(
                task_id=f"{delivery_id}:{retry_count + 1}",
                task_name=self.deliver_event.task_name,
                kwargs={
                    "project_id": project_id,
                    "subscription_id": subscription_id,
                    "event": event,
                },
                retry_count=retry_count + 1,
                delay=WEBHOOK_RETRY_DELAYS[retry_count],
            )

        return schedule

    def _register_tasks(self):
        @self.broker.task(task_name="webhooks.deliver")
        async def deliver_webhook(
            *,
            project_id: str,
            #
            delivery_id: str,
            #
            subscription_id: str,
            event_id: str,
            #
            url: str,
            headers: Dict[str, str],
            payload_fields: Optional[Dict[str, Any]] = None,
            auth_mode: Optional[str] = None,
            #
            event_type: str,
            #
            subscription: Dict[str, Any],
            event: Dict[str, Any],
            #
            encrypted_secret: str,
            #
            context: Context = TaskiqDepends(),
        ) -> None:
            retry_count = _retry_count(context)

            log.info(
                f"[TASK] webhooks.deliver "
                f"delivery={delivery_id} subscription={subscription_id} event={event_id} "
                f"attempt={retry_count}/{len(WEBHOOK_RETRY_DELAYS)}"
            )

            await deliver_webhook_impl(
                project_id=UUID(project_id),
                #
                delivery_id=UUID(delivery_id),
                subscription_id=UUID(subscription_id),
                event_id=UUID(event_id),
                #
                url=url,
                headers=headers,
                payload_fields=payload_fields,
                auth_mode=auth_mode,
                #
                event_type=event_type,
                #
                subscription=subscription,
                event=event,
                #
                encrypted_secret=encrypted_secret,
                #
                schedule_retry=self._schedule_retry(
                    project_id=project_id,
                    subscription_id=subscription_id,
                    event=event,
                    retry_count=retry_count,
                ),
                #
                dao=self.webhooks_dao,
            )

        self.deliver_webhook = deliver_webhook

        @self.broker.task(task_name="webhooks.deliver_event")
        async def deliver_event(
            *,
            project_id: str,
            subscription_id: str,
            event: Dict[str, Any],
            #
            context: Context = TaskiqDepends(),
        ) -> None:
            retry_count = _retry_count(context)

            log.info(
                f"[TASK] webhooks.deliver_event "
                f"subscription={subscription_id} event={event.get('event_id')} "
                f"attempt={retry_count}/{len(WEBHOOK_RETRY_DELAYS)}"
            )

            await deliver_event_impl(
                project_id=UUID(project_id),
                subscription_id=UUID(subscription_id),
                event=event,
                #
                schedule_retry=self._schedule_retry(
                    project_id=project_id,
                    subscription_id=subscription_id,
                    event=event,
                    retry_count=retry_count,
                ),
                #
                dao=self.webhooks_dao,
            )

        self.deliver_event = deliver_event
