import asyncio
from typing import Awaitable, Callable

from oss.src.tasks.taskiq.shared.broker import TrimOnAckRedisStreamBroker


class WebhooksRedisStreamBroker(TrimOnAckRedisStreamBroker):
    """Leaves the message of a cancelled delivery in the queue.

    When the worker process ends after an error, asyncio cancels the running deliveries,
    and TaskIQ then acknowledges their messages. Without the acknowledgement another
    worker claims the message and sends the delivery, as after a crash.
    """

    def _ack_generator(self, id: str, queue_name: str) -> Callable[[], Awaitable[None]]:
        ack = super()._ack_generator(id=id, queue_name=queue_name)

        async def _ack() -> None:
            task = asyncio.current_task()
            if task is None or not task.cancelling():
                await ack()

        return _ack
