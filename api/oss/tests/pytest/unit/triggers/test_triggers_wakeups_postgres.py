"""Wake-up schedules against Postgres.

Pins the count of scheduled wake-ups (a paused or deleted one does not count), the
create that returns a visible schedule and writes nothing on a repeat, the delivery
outcome with the delete or pause of the schedule in one write, the stale pass that
completes a wake-up whose input the session queue holds and pauses any other wake-up
whose first attempt is old, and the public list that leaves out one-time schedules
while the read by id still finds them.
"""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from sqlalchemy import update

from oss.tests.pytest.utils.principals import any_principal

import oss.src.models.db_models  # noqa: F401
from oss.src.core.access.dtos import RunAuthority, RunContext, RunEnvelope, RunOrigin
from oss.src.core.sessions.inputs.dtos import PendingInputKind
from oss.src.core.shared.dtos import Status
from oss.src.core.triggers.dtos import (
    TriggerDeliveryData,
    TriggerDeliveryQuery,
    TriggerScheduleCreate,
    TriggerScheduleData,
    TriggerScheduleFlags,
    TriggerScheduleSessionInput,
    TriggerScheduleSetBy,
)
from oss.src.dbs.postgres.gateway.connections.dbes import ConnectionDBE  # noqa: F401
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.src.dbs.postgres.triggers.dao import TriggersDAO
from oss.src.dbs.postgres.sessions.inputs.dbes import SessionInputDBE
from oss.src.dbs.postgres.triggers.dbes import TriggerDeliveryDBE


pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.integration,
    # The stale-pass tests sweep every project: one worker runs them in turn.
    pytest.mark.xdist_group("triggers_wakeups_postgres"),
]

_RUN_AT = datetime(2001, 1, 1, 10, 30, tzinfo=timezone.utc)
_FIRST_ATTEMPT = datetime(2001, 1, 1, 10, 31, tzinfo=timezone.utc)


async def _wakeup(dao, *, project_id, user_id, session_id="target-session"):
    schedule_id = uuid4()
    principal = any_principal()
    return await dao.create_schedule_if_absent(
        project_id=project_id,
        user_id=user_id,
        schedule_id=schedule_id,
        schedule=TriggerScheduleCreate(
            data=TriggerScheduleData(
                event_key="wakeup",
                run_at=_RUN_AT,
                session_id=session_id,
                session_input=TriggerScheduleSessionInput(
                    kind=PendingInputKind.wakeup,
                    content={"session_id": session_id},
                    set_by=TriggerScheduleSetBy(agent_name="Release helper"),
                ),
            ),
            flags=TriggerScheduleFlags(is_active=True, is_hidden=False),
        ),
        principal=principal,
        run_envelope=RunEnvelope(
            authority=RunAuthority(
                principal=principal, organization_id=uuid4(), project_id=project_id
            ),
            context=RunContext(origin=RunOrigin.SCHEDULE, origin_id=str(schedule_id)),
        ),
    )


async def _claim(dao, *, project_id, user_id, schedule):
    delivery_id = uuid4()
    assert await dao.claim_schedule_delivery(
        project_id=project_id,
        user_id=user_id,
        delivery_id=delivery_id,
        schedule_id=schedule.id,
        event_id=f"{schedule.id}:2001-01-01T10:30:00+00:00",
        data=TriggerDeliveryData(session_id=schedule.data.session_id),
    )
    return delivery_id


async def _backdate(delivery_id, *, created_at):
    async with get_transactions_engine().session() as session:
        await session.execute(
            update(TriggerDeliveryDBE)
            .where(TriggerDeliveryDBE.id == delivery_id)
            .values(created_at=created_at)
        )
        await session.commit()


async def _delivery(dao, *, project_id, schedule_id):
    [delivery] = await dao.query_deliveries(
        project_id=project_id, delivery=TriggerDeliveryQuery(schedule_id=schedule_id)
    )
    return delivery


async def test_a_wakeup_is_visible_by_id_and_out_of_the_list(trigger_scope):
    dao = TriggersDAO(engine=get_transactions_engine())
    project_id = trigger_scope["project_id"]
    user_id = trigger_scope["user_id"]

    wakeup = await _wakeup(dao, project_id=project_id, user_id=user_id)
    repeat = await dao.create_schedule_if_absent(
        project_id=project_id,
        user_id=user_id,
        schedule_id=wakeup.id,
        schedule=TriggerScheduleCreate(data=wakeup.data, flags=wakeup.flags),
        principal=wakeup.principal,
        run_envelope=wakeup.run_envelope,
    )
    recurring = await dao.create_schedule(
        project_id=project_id,
        user_id=user_id,
        principal=any_principal(),
        artifact_id=None,
        schedule=TriggerScheduleCreate(
            data=TriggerScheduleData(event_key="cron.tick", schedule="0 9 * * *")
        ),
    )

    assert wakeup.flags.is_hidden is False
    assert repeat.id == wakeup.id
    assert {s.id for s in await dao.query_schedules(project_id=project_id)} == {
        recurring.id
    }
    assert (
        await dao.fetch_schedule(project_id=project_id, schedule_id=wakeup.id)
    ).data.session_input.set_by.agent_name == "Release helper"
    assert await dao.delete_schedule(
        project_id=project_id, user_id=user_id, schedule_id=wakeup.id
    )


async def test_the_count_leaves_out_paused_and_deleted_wakeups(trigger_scope):
    dao = TriggersDAO(engine=get_transactions_engine())
    project_id = trigger_scope["project_id"]
    user_id = trigger_scope["user_id"]
    active = await _wakeup(dao, project_id=project_id, user_id=user_id)
    await _wakeup(dao, project_id=project_id, user_id=user_id, session_id="other")
    paused = await _wakeup(dao, project_id=project_id, user_id=user_id)
    await dao.pause_trigger(
        project_id=project_id, schedule_id=paused.id, reason="wakeup_failed"
    )
    deleted = await _wakeup(dao, project_id=project_id, user_id=user_id)
    await dao.delete_schedule(
        project_id=project_id, user_id=user_id, schedule_id=deleted.id
    )

    assert (
        await dao.count_scheduled_wakeups(
            project_id=project_id, session_id=active.data.session_id
        )
        == 1
    )
    assert await dao.count_scheduled_wakeups(project_id=project_id) == 2


@pytest.mark.parametrize("is_admitted", [True, False])
async def test_the_fire_outcome_deletes_or_pauses_the_wakeup(
    trigger_scope, is_admitted
):
    dao = TriggersDAO(engine=get_transactions_engine())
    project_id = trigger_scope["project_id"]
    user_id = trigger_scope["user_id"]
    wakeup = await _wakeup(dao, project_id=project_id, user_id=user_id)
    delivery_id = await _claim(
        dao, project_id=project_id, user_id=user_id, schedule=wakeup
    )

    await dao.complete_wakeup_fire(
        project_id=project_id,
        user_id=user_id,
        delivery_id=delivery_id,
        status=Status(code="202", message="dispatched")
        if is_admitted
        else Status(code="404", message="failed"),
        data=TriggerDeliveryData(
            session_id=wakeup.data.session_id,
            error=None if is_admitted else "The target session is gone.",
        ),
        schedule_id=wakeup.id,
        is_admitted=is_admitted,
    )

    stored = await dao.fetch_schedule_including_deleted(
        project_id=project_id, schedule_id=wakeup.id
    )
    delivery = await _delivery(dao, project_id=project_id, schedule_id=wakeup.id)
    if is_admitted:
        assert stored.deleted_at is not None
        assert stored.deleted_by_id == user_id
        assert delivery.status.code == "202"
    else:
        assert stored.deleted_at is None
        assert stored.flags.is_active is False
        assert delivery.status.code == "404"
        assert delivery.data.error == "The target session is gone."
    assert await dao.count_scheduled_wakeups(project_id=project_id) == 0


async def test_the_stale_pass_pauses_a_wakeup_whose_first_attempt_is_old(
    trigger_scope,
):
    dao = TriggersDAO(engine=get_transactions_engine())
    project_id = trigger_scope["project_id"]
    user_id = trigger_scope["user_id"]
    fired = await _wakeup(dao, project_id=project_id, user_id=user_id)
    delivery_id = await _claim(
        dao, project_id=project_id, user_id=user_id, schedule=fired
    )
    never_fired = await _wakeup(dao, project_id=project_id, user_id=user_id)
    # The sweep reads every project, so this test's delivery is backdated and the
    # cutoffs stay in the past: other projects' recent wake-ups are never touched.
    await _backdate(delivery_id, created_at=_FIRST_ATTEMPT)

    assert (
        await dao.pause_stale_wakeup_schedules(
            first_fired_before=_FIRST_ATTEMPT,
            limit=100,
            error="x",
        )
        == []
    )

    paused = await dao.pause_stale_wakeup_schedules(
        first_fired_before=_FIRST_ATTEMPT + timedelta(minutes=1),
        limit=100000,
        error="The wake-up failed for one hour and was paused.",
    )

    assert fired.id in {schedule.id for _, schedule in paused}
    assert never_fired.id not in {schedule.id for _, schedule in paused}
    stored = await dao.fetch_schedule(project_id=project_id, schedule_id=fired.id)
    assert stored.flags.is_active is False
    delivery = await _delivery(dao, project_id=project_id, schedule_id=fired.id)
    assert delivery.status.code == "500"
    assert delivery.data.error == "The wake-up failed for one hour and was paused."
    # Paused, so no second pass picks it again.
    again = await dao.pause_stale_wakeup_schedules(
        first_fired_before=_FIRST_ATTEMPT + timedelta(minutes=1),
        limit=100000,
        error="x",
    )
    assert fired.id not in {schedule.id for _, schedule in again}


async def _store_input(*, project_id, session_id, event_id):
    """The input row a fire stores in the session queue before it completes."""
    async with get_transactions_engine().session() as session:
        session.add(
            SessionInputDBE(
                project_id=project_id,
                session_id=session_id,
                content={"session_id": session_id},
                position=1,
                state="promoted",
                policy="queue",
                kind=PendingInputKind.wakeup.value,
                idempotency_key=f"ag:schedule:{event_id}",
                request_fingerprint="0" * 64,
            )
        )
        await session.commit()


async def test_the_stale_pass_completes_a_wakeup_whose_input_is_stored(
    trigger_scope,
):
    dao = TriggersDAO(engine=get_transactions_engine())
    project_id = trigger_scope["project_id"]
    user_id = trigger_scope["user_id"]
    # The fire stored the input, then the worker stopped before the outcome.
    delivered = await _wakeup(dao, project_id=project_id, user_id=user_id)
    delivered_id = await _claim(
        dao, project_id=project_id, user_id=user_id, schedule=delivered
    )
    await _store_input(
        project_id=project_id,
        session_id=delivered.data.session_id,
        event_id=f"{delivered.id}:2001-01-01T10:30:00+00:00",
    )
    # The fire stopped before it stored the input.
    lost = await _wakeup(dao, project_id=project_id, user_id=user_id)
    lost_id = await _claim(dao, project_id=project_id, user_id=user_id, schedule=lost)
    await _backdate(delivered_id, created_at=_FIRST_ATTEMPT)
    await _backdate(lost_id, created_at=_FIRST_ATTEMPT)

    paused = await dao.pause_stale_wakeup_schedules(
        first_fired_before=_FIRST_ATTEMPT + timedelta(minutes=1),
        limit=100000,
        error="The wake-up failed for one hour and was paused.",
    )
    completed = await dao.complete_delivered_stale_wakeups(
        first_fired_before=_FIRST_ATTEMPT + timedelta(minutes=1),
        limit=100000,
    )

    # The pause leaves the delivered wake-up for the completion.
    assert delivered.id not in {schedule.id for _, schedule in paused}
    assert lost.id in {schedule.id for _, schedule in paused}
    assert delivered.id in {schedule.id for _, schedule in completed}
    stored = await dao.fetch_schedule_including_deleted(
        project_id=project_id, schedule_id=delivered.id
    )
    assert stored.deleted_at is not None
    assert stored.deleted_by_id == user_id
    delivery = await _delivery(dao, project_id=project_id, schedule_id=delivered.id)
    assert delivery.status.code == "202"
    assert delivery.status.message == "dispatched"
    assert (
        await dao.count_scheduled_wakeups(
            project_id=project_id, session_id=delivered.data.session_id
        )
        == 0
    )
    # Without a stored input, the wake-up is paused, not completed.
    assert lost.id not in {schedule.id for _, schedule in completed}
    delivery = await _delivery(dao, project_id=project_id, schedule_id=lost.id)
    assert delivery.status.code == "500"


async def test_the_stale_pass_leaves_a_wakeup_whose_retry_is_running(trigger_scope):
    dao = TriggersDAO(engine=get_transactions_engine())
    project_id = trigger_scope["project_id"]
    user_id = trigger_scope["user_id"]
    retrying = await _wakeup(dao, project_id=project_id, user_id=user_id)
    delivery_id = await _claim(
        dao, project_id=project_id, user_id=user_id, schedule=retrying
    )
    await _store_input(
        project_id=project_id,
        session_id=retrying.data.session_id,
        event_id=f"{retrying.id}:2001-01-01T10:30:00+00:00",
    )
    # The first attempt is old, but a retry re-claimed the row just now and still
    # runs: its own outcome must not be overwritten.
    async with get_transactions_engine().session() as session:
        await session.execute(
            update(TriggerDeliveryDBE)
            .where(TriggerDeliveryDBE.id == delivery_id)
            .values(created_at=_FIRST_ATTEMPT, updated_at=datetime.now(timezone.utc))
        )
        await session.commit()

    completed = await dao.complete_delivered_stale_wakeups(
        first_fired_before=_FIRST_ATTEMPT + timedelta(minutes=1), limit=100000
    )

    assert retrying.id not in {schedule.id for _, schedule in completed}
    delivery = await _delivery(dao, project_id=project_id, schedule_id=retrying.id)
    assert delivery.status.code == "102"
    assert (
        await dao.fetch_schedule(project_id=project_id, schedule_id=retrying.id)
    ).flags.is_active
