from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from oss.src.core.triggers.dtos import TriggerScheduleSubmission
from oss.src.dbs.postgres.triggers.dao import TriggersDAO

from .test_triggers_refuse_postgres import _schedule, scope  # noqa: F401


@pytest.mark.integration
async def test_submission_cannot_cross_projects(scope):  # noqa: F811
    dao = TriggersDAO()
    schedule = await _schedule(dao, scope)
    other = uuid4()
    async with dao.engine.session() as session:
        await session.execute(
            text(
                "INSERT INTO projects (id, project_name, workspace_id, organization_id) "
                "VALUES (:id, 'other', :ws, :org)"
            ),
            {"id": other, "ws": scope["ws"], "org": scope["org"]},
        )
        await session.commit()
    try:
        item = TriggerScheduleSubmission(
            project_id=scope["project"],
            schedule_id=schedule.id,
            event_id="event",
            event={},
        )
        wrong_project = item.model_copy(update={"project_id": other})
        with pytest.raises(IntegrityError):
            await dao.store_schedule_submission(submission=wrong_project)
        assert await dao.store_schedule_submission(submission=item)
        assert not await dao.store_schedule_submission(submission=item)

        async def queued_at():
            async with dao.engine.session() as session:
                return (
                    await session.execute(
                        text(
                            "SELECT queued_at FROM trigger_schedule_submissions "
                            "WHERE project_id = :project_id AND schedule_id = :schedule_id AND event_id = :event_id"
                        ),
                        item.model_dump(exclude={"event"}),
                    )
                ).scalar_one()

        original = await queued_at()
        await dao.defer_schedule_submission(submission=wrong_project)
        assert await queued_at() == original
        await dao.delete_schedule_submission(
            project_id=other, schedule_id=item.schedule_id, event_id=item.event_id
        )
        assert await dao.fetch_schedule_submissions(project_id=other, limit=1) == []
        assert await dao.fetch_schedule_submissions(
            project_id=item.project_id, limit=1
        ) == [item]
    finally:
        async with dao.engine.session() as session:
            await session.execute(
                text("DELETE FROM projects WHERE id = :id"), {"id": other}
            )
            await session.commit()


@pytest.mark.integration
async def test_failed_attempt_moves_behind_older_submissions(scope):  # noqa: F811
    dao = TriggersDAO()
    schedule = await _schedule(dao, scope)
    items = [
        TriggerScheduleSubmission(
            project_id=scope["project"],
            schedule_id=schedule.id,
            event_id=event_id,
            event={},
        )
        for event_id in ("first", "second")
    ]
    for item in items:
        assert await dao.store_schedule_submission(submission=item)

    assert (
        await dao.fetch_schedule_submissions(project_id=scope["project"], limit=2)
        == items
    )
    await dao.defer_schedule_submission(submission=items[0])
    assert (
        await dao.fetch_schedule_submissions(project_id=scope["project"], limit=2)
        == items[::-1]
    )
