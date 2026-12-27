from typing import Any, Dict, Optional
from uuid import UUID

from taskiq import AsyncBroker, Context, TaskiqDepends

from oss.src.dbs.postgres.webhooks.dao import WebhooksDAO
from oss.src.tasks.taskiq.webhooks.tasks import deliver_event as deliver_event_impl
from oss.src.tasks.taskiq.webhooks.tasks import deliver_webhook as deliver_webhook_impl
from oss.src.core.webhooks.types import WEBHOOK_MAX_RETRIES
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)


def _retry_count(context: Context) -> int:
    try:
        return int(context.message.labels.get("_taskiq_retry_count", 0) or 0)
    except (TypeError, ValueError):
        return 0


class WebhooksWorker:
    """Registers and owns the TaskIQ webhook delivery tasks.

    deliver_webhook receives all delivery data inline (no DB reads). deliver_event receives
    the subscription id and the event, and reads the rest when it sends. No dispatcher sends
    deliver_event yet: every worker must know it first, because workers of two releases
    share the queue.

    Both write a single delivery record only on final success or failure.
    Retry count is read from TaskIQ's internal _taskiq_retry_count label.
    """

    def __init__(
        self,
        *,
        broker: AsyncBroker,
        webhooks_dao: WebhooksDAO,
    ):
        self.broker = broker
        self.webhooks_dao = webhooks_dao

        self._register_tasks()

    def _register_tasks(self):
        @self.broker.task(
            task_name="webhooks.deliver",
            retry_on_error=True,
            max_retries=WEBHOOK_MAX_RETRIES,
        )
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
                f"attempt={retry_count}/{WEBHOOK_MAX_RETRIES}"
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
                retry_count=retry_count,
                #
                dao=self.webhooks_dao,
            )

        self.deliver_webhook = deliver_webhook

        @self.broker.task(
            task_name="webhooks.deliver_event",
            retry_on_error=True,
            max_retries=WEBHOOK_MAX_RETRIES,
        )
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
                f"attempt={retry_count}/{WEBHOOK_MAX_RETRIES}"
            )

            await deliver_event_impl(
                project_id=UUID(project_id),
                subscription_id=UUID(subscription_id),
                event=event,
                #
                retry_count=retry_count,
                #
                dao=self.webhooks_dao,
            )

        self.deliver_event = deliver_event
