from uuid import UUID

from taskiq import Context, TaskiqDepends
from taskiq_redis import RedisStreamBroker

from oss.src.tasks.asyncio.channels.inbox import RECEIVED_LABEL, InboxDispatcher
from oss.src.tasks.taskiq.shared.retries import TaskRetries, retry_count_of
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

# How long a message waits before each new try, in seconds. Short, because a person waits
# for the reply. Distinct from InboxDispatcher's in-process refusal retry.
CHANNEL_INBOX_RETRY_DELAYS = (5, 15, 40)


class ChannelsInboxWorker:
    """Registers and owns the TaskIQ channels-inbox dispatch task.

    Thin by construction, following `triggers`: the ingress route enqueues
    `channels.inbox.dispatch` with the ids it already resolved; this task hands
    off to `InboxDispatcher.dispatch`, which does the routing/resolution/invoke.
    """

    def __init__(
        self,
        *,
        broker: RedisStreamBroker,
        dispatcher: InboxDispatcher,
    ):
        self.broker = broker
        self.dispatcher = dispatcher
        self.retries = TaskRetries(broker=broker)

        self._register_tasks()

    def _register_tasks(self):
        @self.broker.task(task_name="channels.inbox.dispatch")
        async def dispatch_inbox_event(
            *,
            project_id: str,
            connection_id: str,
            channel: str,
            external_id: str,
            #
            context: Context = TaskiqDepends(),
        ) -> None:
            retry_count = retry_count_of(context)

            log.info(
                f"[TASK] channels.inbox.dispatch "
                f"channel={channel} external_id={external_id} "
                f"attempt={retry_count}/{len(CHANNEL_INBOX_RETRY_DELAYS)}"
            )

            next_try = self.retries.next_try(
                task_id=f"{connection_id}:{external_id}",
                task_name="channels.inbox.dispatch",
                kwargs={
                    "project_id": project_id,
                    "connection_id": connection_id,
                    "channel": channel,
                    "external_id": external_id,
                },
                retry_count=retry_count,
                delays=CHANNEL_INBOX_RETRY_DELAYS,
            )
            is_received = RECEIVED_LABEL in context.message.labels
            if next_try is not None and is_received:
                next_try.labels[RECEIVED_LABEL] = "true"

            await self.dispatcher.dispatch(
                project_id=UUID(project_id),
                connection_id=UUID(connection_id),
                channel=channel,
                external_id=external_id,
                next_try=next_try,
                is_retry=retry_count > 0,
                is_received=is_received,
            )

        self.dispatch_inbox_event = dispatch_inbox_event
