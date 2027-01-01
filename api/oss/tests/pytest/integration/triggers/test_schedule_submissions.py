"""Drive recurring refresh through PostgreSQL, the TaskIQ queue and the delivery claim."""

from datetime import datetime, timedelta, timezone
from functools import partial
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from oss.src.core.access.dtos import PrincipalKind, PrincipalRef
from oss.src.core.memberships.service import get_memberships_service
from oss.src.core.sharing.admission import TRIGGER_DISPATCH_BOUNDARY
from oss.src.core.triggers.dtos import TriggerScheduleCreate, TriggerScheduleData
from oss.src.core.triggers.service import TriggersService
from oss.src.core.workflows.types import WorkflowDetachedStartFailed
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.src.dbs.postgres.triggers.dao import TriggersDAO
from oss.src.utils.env import env
from oss.tests.pytest.integration.sharing.test_sharing_query_counts_postgres import (  # noqa: F401
    redis_commands,
    world,
)
from oss.tests.pytest.utils.membership_seed import fetch_all
from redis.asyncio import Redis

from .test_triggers_refuse_postgres import scope  # noqa: F401
from .test_triggers_retries_loop import _Automation, automation  # noqa: F401

pytestmark = pytest.mark.integration
TICK = datetime(2026, 6, 22, 10, tzinfo=timezone.utc)


def _service(job, enqueuer, *, matching):
    dao = TriggersDAO(engine=job.dao.engine)
    # Keep global refresh queries inside this test's project.
    dao.fetch_active_recurring_schedules_with_project = AsyncMock(
        return_value=[(job.project_id, job.schedule)] if matching else []
    )
    dao.fetch_schedule_submissions = partial(
        dao.fetch_schedule_submissions, project_id=job.project_id
    )
    service = TriggersService(
        adapter_registry=MagicMock(),
        catalog_service=MagicMock(),
        triggers_dao=dao,
        connections_service=MagicMock(),
        workflows_service=MagicMock(),
        schedule_enqueuer=enqueuer,
    )
    service._refresh_one_time_schedules = AsyncMock(return_value=True)
    return service


@pytest.mark.parametrize("failure", ["outage", "crash"])
async def test_recover_recurring_submission(automation, failure):  # noqa: F811
    job = automation
    job.broker.is_worker_process = True
    await job.broker.startup()
    first = _service(job, job.worker, matching=True)
    if failure == "crash":
        # The broker has the message. The API dies before removing the submission.
        first.dao.delete_schedule_submission = AsyncMock(side_effect=ConnectionError())
        job.start.side_effect = WorkflowDetachedStartFailed("lost answer")
    else:
        first.schedule_enqueuer = AsyncMock()
        first.schedule_enqueuer.enqueue.side_effect = TimeoutError()
        job.start.return_value = "run-1"

    assert not await first.refresh_schedules(timestamp=TICK, interval=1)
    assert await job.unfinished() == int(failure == "crash")

    restarted = _service(job, job.worker, matching=False)
    assert await restarted.refresh_schedules(
        timestamp=TICK + timedelta(minutes=1), interval=1
    )
    assert not await restarted.dao.fetch_schedule_submissions(limit=1)
    assert await job.unfinished() == (2 if failure == "crash" else 1)
    await job.drain()

    delivery = await job.delivery()
    assert delivery.event_id == f"{job.schedule.id}:{TICK.isoformat()}"
    assert delivery.status.code == {"outage": "202", "crash": "504"}[failure]
    assert job.start.await_count == 1


@pytest.fixture
async def member_automation(world):  # noqa: F811
    """Alice's schedule of her shared agent, admitted by the production access services."""
    schedule = await TriggersDAO(engine=get_transactions_engine()).create_schedule(
        project_id=world.project_id,
        user_id=world.alice,
        principal=PrincipalRef(kind=PrincipalKind.HUMAN, id=world.alice),
        artifact_id=world.shared_agent,
        schedule=TriggerScheduleCreate(
            name="revoked",
            data=TriggerScheduleData(
                event_key="cron.tick",
                schedule="* * * * *",
                references={"workflow": {"id": str(world.shared_agent)}},
            ),
        ),
    )
    queue_name = f"test:triggers:{uuid4().hex}"
    job = _Automation(
        scope={"project": world.project_id}, schedule=schedule, queue_name=queue_name
    )
    job.worker.dispatcher.run_admission = world.admission
    job.worker.dispatcher.workflows_service = world.workflows
    async with Redis.from_url(env.redis.uri_durable) as redis:
        await redis.xgroup_create(queue_name, "test", id="$", mkstream=True)
        yield job
        await redis.delete(queue_name, job.worker.retries.key)


@pytest.mark.parametrize("revoked", [False, True])
async def test_recovered_submission_checks_current_membership(
    revoked,
    world,  # noqa: F811
    member_automation,
):
    job = member_automation
    job.start.return_value = "run-1"
    job.broker.is_worker_process = True
    await job.broker.startup()
    outage = AsyncMock()
    outage.enqueue.side_effect = TimeoutError()
    assert not await _service(job, outage, matching=True).refresh_schedules(
        timestamp=TICK, interval=1
    )
    assert await job.unfinished() == 0

    # Alice may run the agent until the removal. This also fills the access caches.
    await world.admission.admit(
        envelope=world.envelope(world.alice),
        session_id=None,
        agent_artifact_id=world.shared_agent,
        boundary=TRIGGER_DISPATCH_BOUNDARY,
    )
    if revoked:
        [alice] = await fetch_all(
            "SELECT email FROM users WHERE id = :id", {"id": world.alice}
        )
        removed = await get_memberships_service().remove_member(
            organization_id=world.organization_id, email=alice["email"]
        )
        assert removed == world.alice

    restarted = _service(job, job.worker, matching=False)
    assert await restarted.refresh_schedules(
        timestamp=TICK + timedelta(minutes=1), interval=1
    )
    assert not await restarted.dao.fetch_schedule_submissions(limit=1)
    assert await job.unfinished() == 1
    await job.drain()

    delivery = await job.delivery()
    assert delivery.event_id == f"{job.schedule.id}:{TICK.isoformat()}"
    if not revoked:
        assert delivery.status.code == "202"
        job.start.assert_awaited_once()
        return

    assert delivery.status.code == "403"
    assert delivery.data.error_details.code == "access_denied"
    assert delivery.data.error_details.details["reason"] == "not_member"
    job.start.assert_not_awaited()
    paused = await job.dao.fetch_schedule(
        project_id=job.project_id, schedule_id=job.schedule.id
    )
    assert paused.flags.is_active is False
    assert paused.meta["paused_reason"] == "access_denied"
