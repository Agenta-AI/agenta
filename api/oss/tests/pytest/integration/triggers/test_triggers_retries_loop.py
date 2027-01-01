"""A failed automation run is tried again, on a real queue and real delivery rows.

The production worker loop runs with Redis and Postgres; only the start of the agent is
scripted. `unit/triggers/test_triggers_retries.py` covers each kind of failure.
"""

import asyncio
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from redis.asyncio import Redis
from sqlalchemy import text
from taskiq.receiver import Receiver

import oss.src.tasks.taskiq.triggers.worker as worker_module
from oss.src.core.shared.dtos import Reference
from oss.src.core.triggers.dtos import (
    TriggerDeliveryQuery,
    TriggerScheduleCreate,
    TriggerScheduleData,
)
from oss.src.core.workflows.dtos import ResolvedTarget
from oss.src.core.workflows.types import (
    WorkflowDetachedStartFailed,
    WorkflowDetachedStartNeverSent,
)
from oss.src.dbs.postgres.sessions.streams.dao import SessionStreamsDAO
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.src.dbs.postgres.triggers.dao import TriggersDAO
from oss.src.tasks.asyncio.triggers.dispatcher import TriggersDispatcher
from oss.src.tasks.taskiq.shared import retries
from oss.src.tasks.taskiq.shared.broker import TrimOnAckRedisStreamBroker
from oss.src.utils.env import env
from oss.tests.pytest.utils.principals import (
    any_principal,
    register_allowing_access_service,
)
from oss.tests.pytest.utils.sharing import (
    NoopRunAdmission,
    register_sharing_service_for_tests,
)

from .test_triggers_refuse_postgres import scope  # noqa: F401


pytestmark = pytest.mark.integration

NOT_SENT = WorkflowDetachedStartNeverSent("connection refused")


class _Automation:
    def __init__(self, *, scope, schedule, queue_name):  # noqa: F811
        self.project_id = scope["project"]
        self.schedule = schedule
        self.event_id = f"{schedule.id}:tick"
        self.dao = TriggersDAO(engine=get_transactions_engine())
        self.start = AsyncMock()
        self.broker = TrimOnAckRedisStreamBroker(
            url=env.redis.uri_durable,
            queue_name=queue_name,
            consumer_group_name="test",
            maxlen=1000,
        )
        workflows = MagicMock()
        workflows.resolve_request_target = AsyncMock(
            return_value=ResolvedTarget(
                artifact_id=uuid4(), revision_id=uuid4(), is_static=True
            )
        )
        self.worker = worker_module.TriggersWorker(
            broker=self.broker,
            triggers_dao=self.dao,
            dispatcher=TriggersDispatcher(
                run_admission=NoopRunAdmission(),
                triggers_dao=self.dao,
                session_claims_dao=SessionStreamsDAO(engine=get_transactions_engine()),
                workflows_service=workflows,
                dispatch_fn=self.start,
            ),
        )

    async def fire(self):
        """Queue the event and work until nothing is queued and nothing waits."""
        self.broker.is_worker_process = True
        await self.broker.startup()
        await self.worker.dispatch_schedule.kiq(
            project_id=str(self.project_id),
            schedule_id=str(self.schedule.id),
            event_id=self.event_id,
            event={},
        )
        await self.drain()

    async def drain(self):
        stop = asyncio.Event()
        loop = asyncio.create_task(
            Receiver(self.broker, run_startup=False).listen(stop)
        )
        try:
            async with asyncio.timeout(15):
                while await self.unfinished():
                    await asyncio.sleep(0.02)
        finally:
            stop.set()
            loop.cancel()
            await asyncio.gather(loop, return_exceptions=True)
            await self.broker.shutdown()

    async def unfinished(self):
        async with Redis.from_url(env.redis.uri_durable) as redis:
            async with redis.pipeline(transaction=True) as transaction:
                transaction.xlen(self.broker.queue_name)
                transaction.zcard(self.worker.retries.key)
                return sum(await transaction.execute())

    async def delivery(self):
        [row] = await self.dao.query_deliveries(
            project_id=self.project_id,
            delivery=TriggerDeliveryQuery(schedule_id=self.schedule.id),
        )
        return row


@pytest.fixture
async def automation(scope, monkeypatch):  # noqa: F811
    register_allowing_access_service(monkeypatch)
    register_sharing_service_for_tests(monkeypatch)
    monkeypatch.setattr(worker_module, "TRIGGER_RETRY_DELAYS", (0.05, 0.05, 0.05))
    monkeypatch.setattr(retries, "POLL_INTERVAL", 0.01)
    queue_name = f"test:triggers:{uuid4().hex}"
    async with Redis.from_url(env.redis.uri_durable) as redis:
        await redis.xgroup_create(queue_name, "test", id="$", mkstream=True)
        schedule = await TriggersDAO(engine=get_transactions_engine()).create_schedule(
            project_id=scope["project"],
            principal=any_principal(),
            artifact_id=None,
            user_id=scope["user"],
            schedule=TriggerScheduleCreate(
                name="retries",
                data=TriggerScheduleData(
                    event_key="cron.tick",
                    schedule="* * * * *",
                    references={"workflow": Reference(slug="wf-1")},
                ),
            ),
        )
        result = _Automation(scope=scope, schedule=schedule, queue_name=queue_name)
        yield result
        await redis.delete(queue_name, result.worker.retries.key)


async def test_a_run_that_did_not_start_is_tried_again_on_its_own_row(automation):
    automation.start.side_effect = [NOT_SENT, NOT_SENT, "run-1"]

    await automation.fire()

    assert automation.start.await_count == 3
    assert (await automation.delivery()).status.message == "dispatched"


async def test_a_lost_answer_never_starts_the_agent_again(automation):
    automation.start.side_effect = [WorkflowDetachedStartFailed("lost"), "run-2"]

    await automation.fire()
    await automation.fire()

    assert automation.start.await_count == 1
    delivery = await automation.delivery()
    assert (delivery.status.code, delivery.status.message) == ("504", "failed")


async def test_a_pause_during_the_wait_ends_the_tries(automation):
    async def pause_and_fail(**_kwargs):
        async with get_transactions_engine().session() as session:
            await session.execute(
                text(
                    "UPDATE trigger_schedules "
                    "SET flags = flags || '{\"is_active\": false}' WHERE id = :id"
                ),
                {"id": automation.schedule.id},
            )
            await session.commit()
        raise NOT_SENT

    automation.start.side_effect = pause_and_fail

    await automation.fire()

    assert automation.start.await_count == 1
    delivery = await automation.delivery()
    assert (delivery.status.code, delivery.status.message) == ("500", "failed")
    assert delivery.data.error == worker_module._NOT_TRIED_AGAIN


async def test_the_labels_of_a_try_reach_the_queue(automation):
    next_try = automation.worker.retries.next_try(
        task_id="task",
        task_name="triggers.dispatch",
        kwargs={},
        retry_count=0,
        delays=(0,),
    )
    next_try.labels["project_id"] = str(automation.project_id)

    await next_try()

    async with Redis.from_url(env.redis.uri_durable) as redis:
        [stored] = await redis.zrange(automation.worker.retries.key, 0, -1)
    message = automation.broker.formatter.loads(stored)
    assert message.labels["project_id"] == str(automation.project_id)
    assert int(message.labels[retries.RETRY_COUNT_LABEL]) == 1
