"""Drive recurring refresh through PostgreSQL, the TaskIQ queue and the delivery claim."""

from datetime import datetime, timedelta, timezone
from functools import partial
from unittest.mock import AsyncMock, MagicMock

import pytest

from oss.src.core.access.dtos import Decision, DecisionReason
from oss.src.core.sharing.admission import TRIGGER_DISPATCH_BOUNDARY
from oss.src.core.sharing.types import AdmissionDenied
from oss.src.core.triggers.service import TriggersService
from oss.src.core.workflows.types import WorkflowDetachedStartFailed
from oss.src.dbs.postgres.triggers.dao import TriggersDAO
from oss.tests.pytest.utils.sharing import RecordingRunAdmission

from .test_triggers_refuse_postgres import scope  # noqa: F401
from .test_triggers_retries_loop import automation  # noqa: F401

pytestmark = pytest.mark.integration
TICK = datetime(2026, 6, 22, 10, tzinfo=timezone.utc)


def _service(job, enqueuer, *, matching):
    dao = TriggersDAO(engine=job.dao.engine)
    # Keep global refresh queries inside this test's project.
    dao.fetch_active_recurring_schedules_with_project = AsyncMock(
        return_value=[(job.project_id, job.schedule)] if matching else []
    )
    dao.take_schedule_submissions = partial(
        dao.take_schedule_submissions, project_id=job.project_id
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


@pytest.mark.parametrize("failure", ["outage", "crash", "revoked"])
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

    if failure == "revoked":
        job.worker.dispatcher.run_admission = RecordingRunAdmission(
            refuse=lambda *_: AdmissionDenied(
                decision=Decision(allowed=False, reason=DecisionReason.RESOURCE_DENIED),
                readable=False,
                boundary=TRIGGER_DISPATCH_BOUNDARY,
            )
        )
    restarted = _service(job, job.worker, matching=False)
    assert await restarted.refresh_schedules(
        timestamp=TICK + timedelta(minutes=1), interval=1
    )
    assert not await restarted.dao.take_schedule_submissions(limit=1)
    assert await job.unfinished() == (2 if failure == "crash" else 1)
    await job.drain()

    delivery = await job.delivery()
    assert delivery.event_id == f"{job.schedule.id}:{TICK.isoformat()}"
    assert (
        delivery.status.code
        == {"outage": "202", "crash": "504", "revoked": "403"}[failure]
    )
    assert job.start.await_count == int(failure != "revoked")
