"""Drive the maintenance route and core matcher together across clock changes."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from oss.src.apis.fastapi.triggers.router import TriggersRouter
from oss.src.core.triggers import service
from oss.src.core.triggers.dtos import (
    TriggerSchedule,
    TriggerScheduleData,
    TriggerScheduleFlags,
)
from oss.src.utils import refresh_window
from oss.tests.pytest.utils.principals import any_principal


def schedule(**timing):
    return TriggerSchedule(
        id=uuid4(),
        created_by_id=uuid4(),
        principal=any_principal(),
        flags=TriggerScheduleFlags(is_active=True),
        data=TriggerScheduleData(event_key="report", **timing),
    )


@pytest.fixture
def clock(monkeypatch):
    claims = set()
    project = uuid4()
    dao = AsyncMock()
    dao.dedup_seen_schedule.return_value = False
    dao.fetch_schedule_submissions.return_value = []
    dao.store_schedule_submission.return_value = True
    dao.fetch_due_one_time_schedules.return_value = []
    dao.purge_stale_hidden_schedules.return_value = []
    dao.complete_delivered_stale_wakeups.return_value = []
    dao.pause_stale_wakeup_schedules.return_value = []
    submit = AsyncMock()

    async def claim(*, namespace, key, ttl, strict):
        minute = key["minute"]
        if minute in claims:
            return False
        claims.add(minute)
        return True

    class Clock(datetime):
        @classmethod
        def now(cls, tz):
            return cls.instant.astimezone(tz)

        @classmethod
        def restart(cls, recurring):
            dao.fetch_active_recurring_schedules_with_project.return_value = [
                (project, recurring)
            ]
            triggers = service.TriggersService(
                adapter_registry=MagicMock(),
                catalog_service=MagicMock(),
                triggers_dao=dao,
                connections_service=MagicMock(),
                workflows_service=MagicMock(),
            )
            triggers.schedule_enqueuer = MagicMock(enqueue=submit)
            app = FastAPI()
            app.include_router(
                TriggersRouter(triggers_service=triggers).maintenance_router
            )
            cls.client = TestClient(app)

        @classmethod
        def tick(cls, instant, status="success"):
            cls.instant = instant
            response = cls.client.post("/schedules/refresh")
            assert response.status_code == 200
            assert response.json() == {"status": status}

        @staticmethod
        def events():
            return [
                call.kwargs["submission"].event_id for call in submit.await_args_list
            ]

    monkeypatch.setattr(refresh_window, "acquire_lock", claim)
    monkeypatch.setattr(refresh_window, "_now", lambda: Clock.now(UTC))
    monkeypatch.setattr(service, "datetime", Clock)
    Clock.dao = dao
    Clock.expire_claims = claims.clear
    Clock.project = project
    return Clock


@pytest.mark.parametrize("restart", [False, True], ids=["sleep", "restart"])
def test_wake_skips_missed_hours_and_reuses_overdue_event_id(clock, restart):
    hourly = schedule(schedule="0 * * * *")
    due = datetime(2026, 6, 22, 10, 30, tzinfo=UTC)
    timer = schedule(run_at=due)
    clock.restart(hourly)
    clock.tick(due.replace(hour=9, minute=59))
    assert clock.events() == []
    if restart:
        clock.restart(hourly)

    clock.dao.fetch_due_one_time_schedules.return_value = [(clock.project, timer)]
    wake = due.replace(hour=12, minute=0)
    clock.tick(wake)
    assert clock.dao.fetch_due_one_time_schedules.await_args.kwargs["due_by"] == wake
    late = f"{timer.id}:{due.isoformat()}"
    assert clock.events() == [late]
    clock.restart(hourly)
    clock.tick(wake.replace(second=49), "skipped")
    assert clock.events() == [late]

    # No delivery recorded yet. A second submission retains the original identity.
    clock.tick(wake.replace(minute=1))
    assert clock.events() == [late, f"{hourly.id}:{wake.isoformat()}", late]


@pytest.mark.parametrize(
    "month,day,start,hours", [(3, 8, 6, (1, 3)), (11, 1, 5, (1, 1))]
)
def test_hourly_matches_utc_across_daylight_saving(clock, month, day, start, hours):
    hourly = schedule(schedule="0 * * * *")
    clock.restart(hourly)
    zone = ZoneInfo("America/New_York")
    slots = [datetime(2026, month, day, h, tzinfo=UTC) for h in (start, start + 1)]
    assert tuple(slot.astimezone(zone).hour for slot in slots) == hours
    for slot in slots:
        clock.tick(slot.astimezone(zone).replace(minute=1))
    assert clock.events() == [f"{hourly.id}:{slot.isoformat()}" for slot in slots]


def test_clock_moves_back_to_a_delivered_minute(clock):
    hourly = schedule(schedule="0 * * * *")
    clock.restart(hourly)
    slot = datetime(2026, 6, 22, 10, tzinfo=UTC)
    clock.tick(slot.replace(minute=1))
    clock.tick(slot.replace(minute=15))
    clock.dao.dedup_seen_schedule.return_value = True
    clock.expire_claims()
    clock.dao.dedup_seen_schedule.reset_mock()
    clock.tick(slot.replace(minute=1))
    clock.dao.dedup_seen_schedule.assert_awaited_once_with(
        project_id=clock.project,
        schedule_id=hourly.id,
        event_id=f"{hourly.id}:{slot.isoformat()}",
    )
    assert clock.events() == [f"{hourly.id}:{slot.isoformat()}"]
