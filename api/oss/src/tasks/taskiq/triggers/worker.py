from typing import Any, Dict, Optional
from uuid import UUID

from taskiq import AsyncBroker, Context, TaskiqDepends

from oss.src.core.gateway.scope import PROVIDER_PROJECT_ID_KEY
from oss.src.core.triggers.dtos import TRIGGER_MAX_RETRIES
from oss.src.core.triggers.interfaces import TriggersDAOInterface
from oss.src.tasks.asyncio.triggers.dispatcher import TriggersDispatcher
from oss.src.utils.env import env
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)


async def event_source_matches(
    *,
    organization_id: Optional[str],
    project_id: UUID,
    connection_data: Optional[Dict[str, Any]],
    trigger_account_id: Optional[str] = None,
) -> bool:
    """Whether the address an event came to is the one its trigger's account sends to.

    An account in an organization's own Composio project sends to that organization's
    address only; an account in the shared project sends to the shared address only. A
    verified signature proves which address it was. A trigger whose connection is gone
    has no account to send for.

    All accounts of an organization share its address, so there the trigger must also be
    on the account the connection has now (`trigger_account_id`, the one it was made on).
    """
    if connection_data is None:
        return False
    provider_project_id = connection_data.get(PROVIDER_PROJECT_ID_KEY)
    if organization_id is None:
        return provider_project_id is None
    if provider_project_id is None:
        return False
    if trigger_account_id != connection_data.get("connected_account_id"):
        return False
    # Imported here: the access service pulls in most of the core at import time.
    from oss.src.core.access.service import get_access_service

    owner = await get_access_service().project_organization_id(project_id=project_id)
    return owner is not None and str(owner) == organization_id


class TriggersWorker:
    """Registers and owns the TaskIQ trigger dispatch tasks.

    Schedules and Composio subscriptions use separate tasks because their entry
    differs (DB lookup vs inline row); both converge on ``dispatcher.dispatch``.
    """

    def __init__(
        self,
        *,
        broker: AsyncBroker,
        dispatcher: TriggersDispatcher,
        triggers_dao: TriggersDAOInterface,
    ):
        self.broker = broker
        self.dispatcher = dispatcher
        self.triggers_dao = triggers_dao

        self._register_tasks()

    def _register_tasks(self):
        @self.broker.task(
            task_name="triggers.dispatch",
            retry_on_error=True,
            max_retries=TRIGGER_MAX_RETRIES,
        )
        async def dispatch_trigger(
            *,
            trigger_id: str,
            event_id: str,
            event: Dict[str, Any],
            # Set for an event that came to an organization's own address.
            organization_id: Optional[str] = None,
            #
            context: Context = TaskiqDepends(),
        ) -> None:
            retry_count_raw = context.message.labels.get("_taskiq_retry_count", 0) or 0
            try:
                retry_count = int(retry_count_raw)
            except (TypeError, ValueError):
                retry_count = 0

            log.info(
                f"[TASK] triggers.dispatch "
                f"trigger={trigger_id} event={event_id} "
                f"attempt={retry_count}/{TRIGGER_MAX_RETRIES}"
            )

            resolved = (
                await self.triggers_dao.get_project_and_subscription_by_trigger_id(
                    trigger_id=trigger_id,
                )
            )

            if resolved is None:
                level = log.warning if env.composio.webhook_target else log.info
                level(
                    "[TASK] triggers.dispatch Unknown trigger_id %s — skipping",
                    trigger_id,
                )
                return

            project_id, subscription = resolved

            connection_data = await self.triggers_dao.fetch_connection_data(
                project_id=project_id, connection_id=subscription.connection_id
            )
            if not await event_source_matches(
                organization_id=organization_id,
                project_id=project_id,
                connection_data=connection_data,
                trigger_account_id=subscription.provider_account_id,
            ):
                log.warning(
                    "[TASK] triggers.dispatch refused: the event is not from the "
                    "address or account of its trigger's connection",
                    trigger_id=trigger_id,
                    organization_id=organization_id,
                    project_id=str(project_id),
                )
                return

            await self.dispatcher.dispatch_subscription(
                project_id=project_id,
                subscription=subscription,
                event_id=event_id,
                event=event,
            )

        self.dispatch_trigger = dispatch_trigger

        @self.broker.task(
            task_name="triggers.dispatch_schedule",
            retry_on_error=True,
            max_retries=TRIGGER_MAX_RETRIES,
        )
        async def dispatch_schedule(
            *,
            project_id: str,
            event_id: str,
            event: Dict[str, Any],
            schedule_id: Optional[str] = None,
            schedule: Optional[Dict[str, Any]] = None,
            #
            context: Context = TaskiqDepends(),
        ) -> None:
            queued_schedule_id = schedule_id or (schedule or {}).get("id")
            if queued_schedule_id is None:
                log.warning(
                    "[TASK] triggers.dispatch_schedule Missing schedule id — skipping"
                )
                return

            try:
                resolved_project_id = UUID(project_id)
                resolved_schedule_id = UUID(str(queued_schedule_id))
            except ValueError:
                log.warning(
                    "[TASK] triggers.dispatch_schedule Malformed UUID "
                    "project_id=%s schedule_id=%s — skipping",
                    project_id,
                    queued_schedule_id,
                )
                return

            # The fire path's own read: it also finds a hidden schedule.
            entity = await self.triggers_dao.fetch_schedule_to_fire(
                project_id=resolved_project_id,
                schedule_id=resolved_schedule_id,
            )
            if entity is None or not entity.flags.is_active:
                log.info(
                    "[TASK] triggers.dispatch_schedule Schedule %s is deleted or inactive — skipping",
                    queued_schedule_id,
                )
                return

            log.info(
                f"[TASK] triggers.dispatch_schedule "
                f"schedule={entity.id} event={event_id}"
            )

            await self.dispatcher.dispatch_schedule(
                project_id=resolved_project_id,
                schedule=entity,
                event_id=event_id,
                event=event,
            )

        self.dispatch_schedule = dispatch_schedule
