"""Webhook deliveries that wait for their next try.

They wait in a Redis sorted set, scored by the time they are due, so that a waiting
delivery holds no worker slot and survives a restart. Every webhook worker moves the due
ones to the queue.
"""

import asyncio
import time
from contextlib import suppress
from typing import Any, Dict, Optional

from redis.asyncio import Redis
from redis.exceptions import RedisError
from taskiq import TaskiqEvents, TaskiqMessage
from taskiq_redis import RedisStreamBroker

from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

RETRY_COUNT_LABEL = "_taskiq_retry_count"

POLL_INTERVAL = 1.0  # seconds

# One script, so that no crash loses or repeats a delivery and no two workers move the
# same one. The batch is bounded because a script blocks Redis.
_MOVE_DUE = """
local due = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 100)
for _, message in ipairs(due) do
    redis.call('XADD', KEYS[2], 'MAXLEN', '~', ARGV[2], '*', 'data', message)
    redis.call('ZREM', KEYS[1], message)
end
return #due
"""


class WebhookRetries:
    def __init__(self, *, broker: RedisStreamBroker):
        self.broker = broker
        self._loop: Optional[asyncio.Task] = None

        # Only a broker that consumes the queue fires these two events.
        broker.add_event_handler(TaskiqEvents.WORKER_STARTUP, self._start)
        broker.add_event_handler(TaskiqEvents.WORKER_SHUTDOWN, self._stop)

    @property
    def key(self) -> str:
        return f"{self.broker.queue_name}:retries"

    async def add(
        self,
        *,
        task_id: str,
        task_name: str,
        kwargs: Dict[str, Any],
        retry_count: int,
        delay: float,
    ) -> None:
        """Returns when the try is stored. The queue drops a message when its task ends,
        with an error too, so an error here would lose the delivery.

        The same `task_id` and `kwargs` give the same entry while it waits."""
        message = self.broker.formatter.dumps(
            TaskiqMessage(
                task_id=task_id,
                task_name=task_name,
                labels={RETRY_COUNT_LABEL: retry_count},
                args=[],
                kwargs=kwargs,
            )
        )
        due = time.time() + delay
        while True:
            try:
                async with Redis(connection_pool=self.broker.connection_pool) as redis:
                    await redis.zadd(self.key, {message.message: due})
                return
            except RedisError:
                log.error("[WEBHOOKS RETRIES] Cannot store a retry", exc_info=True)
            await asyncio.sleep(POLL_INTERVAL)

    async def move_due(self) -> int:
        async with Redis(connection_pool=self.broker.connection_pool) as redis:
            return await redis.eval(
                _MOVE_DUE,
                2,
                self.key,
                self.broker.queue_name,
                time.time(),
                self.broker.maxlen,
            )

    async def _run(self) -> None:
        while True:
            try:
                await self.move_due()
            except Exception:  # pylint: disable=broad-exception-caught
                log.error("[WEBHOOKS RETRIES] Cannot queue due retries", exc_info=True)
            await asyncio.sleep(POLL_INTERVAL)

    async def _start(self, _state: Any) -> None:
        self._loop = asyncio.create_task(self._run())

    async def _stop(self, _state: Any) -> None:
        if self._loop is not None:
            self._loop.cancel()
            with suppress(asyncio.CancelledError):
                await self._loop
