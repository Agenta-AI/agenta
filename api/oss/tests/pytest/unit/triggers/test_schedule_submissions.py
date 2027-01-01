from unittest.mock import AsyncMock

import pytest

from .test_triggers_schedules_refresh import _make_schedule, _service, _TICK


async def test_failed_commit_never_enqueues():
    service, dao = _service(schedules=[_make_schedule()])
    dao.store_schedule_submission.side_effect = ConnectionError()

    assert not await service.refresh_schedules(timestamp=_TICK, interval=1)
    service.schedule_enqueuer.enqueue.assert_not_awaited()
    dao.delete_schedule_submission.assert_not_awaited()


async def test_pending_submission_keeps_original_payload_on_duplicate_tick():
    service, dao = _service(schedules=[_make_schedule()])
    service.schedule_enqueuer.enqueue.side_effect = TimeoutError()
    assert not await service.refresh_schedules(timestamp=_TICK, interval=1)
    dao.delete_schedule_submission.assert_not_awaited()
    original = dao.store_schedule_submission.await_args.kwargs["submission"]

    dao.fetch_schedule_submissions.return_value = [original]
    dao.store_schedule_submission.return_value = False
    service.schedule_enqueuer.enqueue = AsyncMock()
    assert await service.refresh_schedules(timestamp=_TICK, interval=1)
    service.schedule_enqueuer.enqueue.assert_awaited_once_with(submission=original)
    dao.delete_schedule_submission.assert_awaited_once_with(
        project_id=original.project_id,
        schedule_id=original.schedule_id,
        event_id=original.event_id,
    )


async def test_every_match_is_stored_before_the_first_enqueue():
    service, dao = _service(schedules=[_make_schedule(), _make_schedule()])
    stored_counts = []

    async def outage(**kwargs):
        stored_counts.append(dao.store_schedule_submission.await_count)
        raise TimeoutError()

    service.schedule_enqueuer.enqueue.side_effect = outage
    assert not await service.refresh_schedules(timestamp=_TICK, interval=1)
    assert stored_counts == [2, 2]
    dao.delete_schedule_submission.assert_not_awaited()


@pytest.mark.parametrize("all_failed", [True, False])
async def test_recovery_stops_only_after_a_whole_batch_fails(all_failed):
    service, dao = _service()
    dao.fetch_schedule_submissions.return_value = [
        service._schedule_submission(
            project_id=schedule.created_by_id,
            schedule=schedule,
            event_id=str(index),
            timestamp=_TICK.isoformat(),
        )
        for index, schedule in enumerate(_make_schedule() for _ in range(11))
    ]
    service.schedule_enqueuer.enqueue.side_effect = (
        [TimeoutError()] * 10 if all_failed else [TimeoutError()] + [None] * 10
    )
    assert not await service.refresh_schedules(timestamp=_TICK, interval=1)
    assert service.schedule_enqueuer.enqueue.await_count == (10 if all_failed else 11)
    assert dao.delete_schedule_submission.await_count == (0 if all_failed else 10)
    assert dao.defer_schedule_submission.await_count == (10 if all_failed else 1)
