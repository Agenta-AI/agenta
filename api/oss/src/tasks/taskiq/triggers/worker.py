from typing import Any, Awaitable, Callable, Dict, Optional
from uuid import UUID

from taskiq import Context, TaskiqDepends
from taskiq_redis import RedisStreamBroker

from oss.src.core.gateway.scope import PROVIDER_PROJECT_ID_KEY
from oss.src.core.triggers.dtos import TRIGGER_RETRY_DELAYS, TriggerScheduleSubmission
from oss.src.core.triggers.interfaces import TriggersDAOInterface
from oss.src.tasks.asyncio.triggers.dispatcher import TriggersDispatcher
from oss.src.tasks.taskiq.shared.retries import NextTry, TaskRetries, retry_count_of
from oss.src.utils.env import env
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

_NOT_TRIED_AGAIN = "The run did not start, and it was not tried again."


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

    Each try reads the schedule or the subscription again, so it follows a pause, an edit
    or a delete made during the wait.
    """

    def __init__(
        self,
        *,
        broker: RedisStreamBroker,
        dispatcher: TriggersDispatcher,
        triggers_dao: TriggersDAOInterface,
    ):
        self.broker = broker
        self.dispatcher = dispatcher
        self.triggers_dao = triggers_dao
        self.retries = TaskRetries(broker=broker)

        self._register_tasks()

    async def enqueue(self, *, submission: TriggerScheduleSubmission) -> None:
        await self.dispatch_schedule.kiq(**submission.model_dump(mode="json"))

    async def _try(
        self,
        *,
        fire: Callable[[], Awaitable[None]],
        next_try: Optional[NextTry],
        owner: Dict[str, UUID],
        event_id: str,
        retry_count: int,
    ) -> None:
        """Run one try, and store the next one when this one could not record an outcome.

        `owner` names the project and the schedule or subscription of the event's delivery.
        It is empty while they are unknown."""
        try:
            await fire()
        except Exception:
            if next_try is None or next_try.is_cancelled:
                raise
            log.error(
                "[TASK] trigger dispatch failed", event_id=event_id, exc_info=True
            )
            await next_try()
        finally:
            # No try follows, so a delivery that still waits for one ends here.
            if retry_count and owner and not (next_try and next_try.is_stored):
                try:
                    await self.triggers_dao.close_waiting_delivery(
                        **owner, event_id=event_id, error=_NOT_TRIED_AGAIN
                    )
                except Exception:  # pylint: disable=broad-exception-caught
                    log.error(
                        "[TASK] waiting trigger delivery not closed",
                        event_id=event_id,
                        exc_info=True,
                    )

    def _register_tasks(self):
        @self.broker.task(task_name="triggers.dispatch")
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
            retry_count = retry_count_of(context)

            log.info(
                f"[TASK] triggers.dispatch "
                f"trigger={trigger_id} event={event_id} "
                f"attempt={retry_count}/{len(TRIGGER_RETRY_DELAYS)}"
            )

            next_try = self.retries.next_try(
                task_id=f"{trigger_id}:{event_id}",
                task_name="triggers.dispatch",
                kwargs={
                    "trigger_id": trigger_id,
                    "event_id": event_id,
                    "event": event,
                    # As the first message has it, so the next try passes the same check.
                    **({"organization_id": organization_id} if organization_id else {}),
                },
                retry_count=retry_count,
                delays=TRIGGER_RETRY_DELAYS,
            )

            # The lookup below finds nothing once the subscription is deleted or has a new
            # provider trigger, and the row of the earlier try still has to end.
            owner: Dict[str, UUID] = {
                name: UUID(context.message.labels[name])
                for name in ("project_id", "subscription_id")
                if name in context.message.labels
            }
            if next_try is not None:
                next_try.labels.update({name: str(id) for name, id in owner.items()})

            async def fire() -> None:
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

                # Only after the check: a refused event must not end the delivery of
                # another one.
                owner.update(project_id=project_id, subscription_id=subscription.id)
                if next_try is not None:
                    next_try.labels.update(
                        project_id=str(project_id), subscription_id=str(subscription.id)
                    )

                await self.dispatcher.dispatch_subscription(
                    project_id=project_id,
                    subscription=subscription,
                    event_id=event_id,
                    event=event,
                    next_try=next_try,
                )

            await self._try(
                fire=fire,
                next_try=next_try,
                owner=owner,
                event_id=event_id,
                retry_count=retry_count,
            )

        self.dispatch_trigger = dispatch_trigger

        @self.broker.task(task_name="triggers.dispatch_schedule")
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

            retry_count = retry_count_of(context)
            next_try = self.retries.next_try(
                task_id=event_id,
                task_name="triggers.dispatch_schedule",
                kwargs={
                    "project_id": project_id,
                    "schedule_id": str(resolved_schedule_id),
                    "event_id": event_id,
                    "event": event,
                },
                retry_count=retry_count,
                delays=TRIGGER_RETRY_DELAYS,
            )
            owner = {
                "project_id": resolved_project_id,
                "schedule_id": resolved_schedule_id,
            }

            async def fire() -> None:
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

                # The schedule tick itself fires a one-time schedule again.
                if entity.data.run_at is not None and next_try is not None:
                    next_try.cancel()

                log.info(
                    f"[TASK] triggers.dispatch_schedule "
                    f"schedule={entity.id} event={event_id} "
                    f"attempt={retry_count}/{len(TRIGGER_RETRY_DELAYS)}"
                )

                await self.dispatcher.dispatch_schedule(
                    project_id=resolved_project_id,
                    schedule=entity,
                    event_id=event_id,
                    event=event,
                    next_try=None if entity.data.run_at else next_try,
                )

            await self._try(
                fire=fire,
                next_try=next_try,
                owner=owner,
                event_id=event_id,
                retry_count=retry_count,
            )

        self.dispatch_schedule = dispatch_schedule
