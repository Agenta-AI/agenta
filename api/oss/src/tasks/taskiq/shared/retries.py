"""Tasks that wait for their next try.

They wait in a Redis sorted set beside their queue, scored by the time they are due, so
that a waiting task holds no worker slot and survives a restart. Every worker of the queue
moves the due ones to it.
"""

import asyncio
import time
from contextlib import suppress
from typing import Any, Dict, Optional, Sequence

from redis.asyncio import Redis
from redis.exceptions import RedisError
from taskiq import Context, TaskiqEvents, TaskiqMessage
from taskiq_redis import RedisStreamBroker

from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

RETRY_COUNT_LABEL = "_taskiq_retry_count"

POLL_INTERVAL = 1.0  # seconds

# One script, so that no crash loses or repeats a task and no two workers move the
# same one. The batch is bounded because a script blocks Redis.
_MOVE_DUE = """
local due = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 100)
for _, message in ipairs(due) do
    redis.call('XADD', KEYS[2], 'MAXLEN', '~', ARGV[2], '*', 'data', message)
    redis.call('ZREM', KEYS[1], message)
end
return #due
"""


def retry_count_of(context: Context) -> int:
    try:
        return int(context.message.labels.get(RETRY_COUNT_LABEL, 0) or 0)
    except (TypeError, ValueError):
        return 0


class NextTry:
    """The next try of a running task. Await a call to store it. `labels` travel with it;
    a worker of an earlier release ignores them, where a new task argument would fail."""

    def __init__(self, *, retries: "TaskRetries", **entry: Any):
        self._retries = retries
        self._entry = entry
        self.labels: Dict[str, str] = {}
        self.is_stored = False
        self.is_cancelled = False

    def cancel(self) -> None:
        """Something else tries this task again."""
        self.is_cancelled = True

    async def __call__(self) -> None:
        await self._retries.add(**self._entry, labels=self.labels)
        self.is_stored = True


class TaskRetries:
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
        labels: Optional[Dict[str, str]] = None,
    ) -> None:
        """Returns when the try is stored. The queue drops a message when its task ends,
        with an error too, so an error here would lose the try.

        The same `task_id`, `kwargs` and `labels` give the same entry while it waits."""
        message = self.broker.formatter.dumps(
            TaskiqMessage(
                task_id=task_id,
                task_name=task_name,
                labels={**(labels or {}), RETRY_COUNT_LABEL: retry_count},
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
                log.error("[RETRIES] Cannot store a retry", key=self.key, exc_info=True)
            await asyncio.sleep(POLL_INTERVAL)

    def next_try(
        self,
        *,
        task_id: str,
        task_name: str,
        kwargs: Dict[str, Any],
        retry_count: int,
        delays: Sequence[float],
    ) -> Optional[NextTry]:
        """The try after try number `retry_count`, or None after the last one."""
        if retry_count >= len(delays):
            return None
        return NextTry(
            retries=self,
            task_id=f"{task_id}:{retry_count + 1}",
            task_name=task_name,
            kwargs=kwargs,
            retry_count=retry_count + 1,
            delay=delays[retry_count],
        )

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
                log.error(
                    "[RETRIES] Cannot queue due retries", key=self.key, exc_info=True
                )
            await asyncio.sleep(POLL_INTERVAL)

    async def _start(self, _state: Any) -> None:
        self._loop = asyncio.create_task(self._run())

    async def _stop(self, _state: Any) -> None:
        if self._loop is not None:
            self._loop.cancel()
            with suppress(asyncio.CancelledError):
                await self._loop
