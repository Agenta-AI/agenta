"""Wake-up schedules (`set_wakeup`): the `set_by` rule, the prefix line, the fire into
the target session (gone target, references from the target row, the stored request
on a retry), the delete or pause after the fire in one DAO write, the one-time
refusal of a resume, the stale pass, and the recurring-only public list. Stubs the
DAOs and the session queue; no DB."""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from oss.tests.pytest.utils.principals import any_principal
from oss.tests.pytest.utils.sharing import NoopRunAdmission

from oss.src.core.access.dtos import (
    Decision,
    DecisionReason,
    RunAuthority,
    RunContext,
    RunEnvelope,
    RunOrigin,
)
from oss.src.core.sessions.inputs.dtos import PendingInputKind, PendingInputState
from oss.src.core.sessions.starts.dtos import SessionInputEnqueueResult
from oss.src.core.sessions.starts.types import SessionStartNotDurable
from oss.src.core.sessions.types import SessionReference
from oss.src.core.sharing.admission import TRIGGER_DISPATCH_BOUNDARY
from oss.src.core.sharing.types import AdmissionDenied
from oss.src.core.triggers.dtos import (
    TriggerSchedule,
    TriggerScheduleData,
    TriggerScheduleFlags,
    TriggerScheduleSessionInput,
    TriggerScheduleSetBy,
)
from oss.src.core.triggers.exceptions import TriggerScheduleInvalid
from oss.src.core.triggers.service import TriggersService
from oss.src.core.triggers.utils import (
    schedule_is_wakeup,
    wakeup_content,
    wakeup_prefix,
)
from oss.src.dbs.postgres.triggers.dao import TriggersDAO
from oss.src.tasks.asyncio.triggers.dispatcher import TriggersDispatcher

from oss.tests.pytest.unit.triggers.test_triggers_session_schedules import (
    _Capture,
    _engine,
    _session_schedule,
    _sql,
)


_SESSION_ID = "c0ffee00c0ffee00c0ffee00c0ffee00"
_SET_AT = datetime(2026, 12, 5, 14, 12, tzinfo=timezone.utc)
_RUN_AT = datetime(2026, 12, 5, 16, 12, tzinfo=timezone.utc)
_EVENT_ID = "W:2026-12-05T16:12:00+00:00"


def _wakeup_input(message="Check if PR 8901 merged."):
    return TriggerScheduleSessionInput(
        kind=PendingInputKind.wakeup,
        content={
            "session_id": _SESSION_ID,
            "data": {"inputs": {"messages": [{"role": "user", "content": message}]}},
        },
        set_by=TriggerScheduleSetBy(agent_id=uuid4(), agent_name="Release helper"),
    )


def _wakeup(project_id):
    principal = any_principal()
    schedule_id = uuid4()
    return TriggerSchedule(
        id=schedule_id,
        created_at=_SET_AT,
        created_by_id=uuid4(),
        principal=principal,
        flags=TriggerScheduleFlags(is_active=True, is_hidden=False),
        data=TriggerScheduleData(
            event_key="wakeup",
            run_at=_RUN_AT,
            session_id=_SESSION_ID,
            session_input=_wakeup_input(),
        ),
        run_envelope=RunEnvelope(
            authority=RunAuthority(
                principal=principal, organization_id=uuid4(), project_id=project_id
            ),
            context=RunContext(origin=RunOrigin.SCHEDULE, origin_id=str(schedule_id)),
        ),
    )


# -- the shape ------------------------------------------------------------------------


class TestSetBy:
    def test_a_wakeup_needs_set_by(self):
        with pytest.raises(ValidationError):
            TriggerScheduleSessionInput(kind=PendingInputKind.wakeup, content={})

    def test_only_a_wakeup_has_set_by(self):
        with pytest.raises(ValidationError):
            TriggerScheduleSessionInput(
                kind=PendingInputKind.child_update,
                content={},
                set_by=TriggerScheduleSetBy(agent_name="X"),
            )

    def test_is_wakeup_reads_the_input_kind(self):
        project_id = uuid4()
        assert schedule_is_wakeup(_wakeup(project_id))
        assert not schedule_is_wakeup(_session_schedule(project_id=project_id))
        assert not schedule_is_wakeup(
            TriggerSchedule(
                id=uuid4(),
                data=TriggerScheduleData(event_key="cron.tick", schedule="0 9 * * *"),
            )
        )


class TestPrefix:
    def test_the_prefix_line(self):
        assert wakeup_prefix(
            agent_name="Release helper", set_at=_SET_AT, sent_at=_RUN_AT
        ) == (
            '[Scheduled wake-up from agent "Release helper", set at 2026-12-05 14:12 '
            "UTC, sent at 2026-12-05 16:12 UTC]"
        )

    @pytest.mark.parametrize("agent_name", [None, ""])
    def test_the_prefix_line_names_no_agent_without_a_stored_name(self, agent_name):
        assert wakeup_prefix(
            agent_name=agent_name, set_at=_SET_AT, sent_at=_RUN_AT
        ) == (
            "[Scheduled wake-up, set at 2026-12-05 14:12 UTC, sent at 2026-12-05 "
            "16:12 UTC]"
        )

    def test_the_content_of_a_wakeup_without_an_agent_name_shows_no_id(self):
        agent_id = uuid4()
        session_input = _wakeup_input().model_copy(
            update={"set_by": TriggerScheduleSetBy(agent_id=agent_id)}
        )

        content = wakeup_content(
            session_input=session_input,
            references=None,
            set_at=_SET_AT,
            sent_at=_RUN_AT,
        )

        [message] = content["data"]["inputs"]["messages"]
        assert message["content"] == (
            "[Scheduled wake-up, set at 2026-12-05 14:12 UTC, sent at 2026-12-05 "
            "16:12 UTC]\nCheck if PR 8901 merged."
        )
        assert str(agent_id) not in message["content"]

    def test_the_content_keeps_the_message_and_adds_the_references(self):
        session_input = _wakeup_input()
        references = {"workflow": {"id": str(uuid4())}}

        content = wakeup_content(
            session_input=session_input,
            references=references,
            set_at=_SET_AT,
            sent_at=_RUN_AT,
        )

        assert content["references"] == references
        [message] = content["data"]["inputs"]["messages"]
        assert message["content"] == (
            '[Scheduled wake-up from agent "Release helper", set at 2026-12-05 14:12 '
            "UTC, sent at 2026-12-05 16:12 UTC]\nCheck if PR 8901 merged."
        )
        # The stored input is not changed.
        assert "references" not in session_input.content


# -- the fire -------------------------------------------------------------------------


def _target(*, agent_id=None, deleted=False, archived=False):
    return SimpleNamespace(
        session_id=_SESSION_ID,
        references=[SessionReference(key="workflow", id=agent_id or uuid4())],
        deleted_at=_SET_AT if deleted else None,
        archived_at=_SET_AT if archived else None,
    )


def _dispatcher(*, target="default", stored=None, enqueue=None, claimed=True):
    dao = MagicMock()
    dao.dedup_seen_schedule = AsyncMock(return_value=False)
    dao.claim_schedule_delivery = AsyncMock(return_value=claimed)
    dao.update_delivery = AsyncMock()
    dao.complete_wakeup_fire = AsyncMock()
    dao.purge_hidden_schedule = AsyncMock(return_value=None)
    streams = MagicMock()
    streams.get_by_session_id_including_archived = AsyncMock(
        return_value=_target() if target == "default" else target
    )
    inputs = MagicMock()
    inputs.fetch_by_idempotency_key = AsyncMock(return_value=stored)
    starts = MagicMock()
    starts.enqueue_session_input = enqueue or AsyncMock(
        return_value=SessionInputEnqueueResult(
            input_id=uuid4(),
            state=PendingInputState.promoted,
            execution_id="execution-1",
        )
    )
    dispatcher = TriggersDispatcher(
        run_admission=NoopRunAdmission(),
        triggers_dao=dao,
        session_claims_dao=dao,
        workflows_service=MagicMock(),
        session_starts_service=starts,
        session_streams_dao=streams,
        session_inputs_dao=inputs,
    )
    return SimpleNamespace(
        dispatcher=dispatcher, dao=dao, streams=streams, inputs=inputs, starts=starts
    )


async def _fire(world, schedule, project_id):
    await world.dispatcher.dispatch_schedule(
        project_id=project_id, schedule=schedule, event_id=_EVENT_ID, event={}
    )


def _completed(world):
    return world.dao.complete_wakeup_fire.await_args.kwargs


class TestFire:
    async def test_an_idle_fire_is_dispatched_and_deletes_the_schedule(self):
        project_id = uuid4()
        schedule = _wakeup(project_id)
        world = _dispatcher()

        await _fire(world, schedule, project_id)

        kwargs = world.starts.enqueue_session_input.await_args.kwargs
        assert kwargs["kind"] == PendingInputKind.wakeup
        assert kwargs["idempotency_key"] == f"ag:schedule:{_EVENT_ID}"
        assert kwargs["run_envelope"] is schedule.run_envelope
        assert kwargs["dispatch_boundary"] == TRIGGER_DISPATCH_BOUNDARY
        world.inputs.fetch_by_idempotency_key.assert_awaited_once_with(
            project_id=project_id,
            session_id=_SESSION_ID,
            idempotency_key=f"ag:schedule:{_EVENT_ID}",
        )
        completed = _completed(world)
        assert completed["status"].code == "202"
        assert completed["is_admitted"] is True
        assert completed["schedule_id"] == schedule.id
        assert completed["user_id"] == schedule.created_by_id
        # One write for the delivery and the schedule; no separate delivery update.
        world.dao.update_delivery.assert_not_awaited()
        world.dao.purge_hidden_schedule.assert_not_awaited()

    async def test_a_busy_fire_queues_and_still_deletes_the_schedule(self):
        project_id = uuid4()
        world = _dispatcher(
            enqueue=AsyncMock(
                return_value=SessionInputEnqueueResult(
                    input_id=uuid4(), state=PendingInputState.pending
                )
            )
        )

        await _fire(world, _wakeup(project_id), project_id)

        completed = _completed(world)
        assert completed["status"].code == "202"
        assert completed["data"].result["state"] == "pending"
        assert completed["is_admitted"] is True

    async def test_the_message_has_the_prefix_and_the_target_rows_references(self):
        project_id = uuid4()
        other_agent = uuid4()  # the target runs another agent than the one that set it
        world = _dispatcher(target=_target(agent_id=other_agent))
        before = datetime.now(timezone.utc).replace(second=0, microsecond=0)

        await _fire(world, _wakeup(project_id), project_id)

        content = world.starts.enqueue_session_input.await_args.kwargs["content"]
        assert content["references"] == {"workflow": {"id": str(other_agent)}}
        [message] = content["data"]["inputs"]["messages"]
        prefix, text = message["content"].split("\n", 1)
        assert prefix.startswith(
            '[Scheduled wake-up from agent "Release helper", set at 2026-12-05 14:12 '
            "UTC, sent at "
        )
        sent_at = datetime.strptime(
            prefix.split("sent at ")[1], "%Y-%m-%d %H:%M UTC]"
        ).replace(tzinfo=timezone.utc)
        assert before <= sent_at <= datetime.now(timezone.utc)
        assert text == "Check if PR 8901 merged."

    async def test_a_stored_input_is_sent_again_unchanged(self):
        project_id = uuid4()
        stored_content = {
            "session_id": _SESSION_ID,
            "references": {"workflow": {"id": str(uuid4())}},
            "stored": True,
        }
        world = _dispatcher(stored=SimpleNamespace(content=stored_content))

        await _fire(world, _wakeup(project_id), project_id)

        kwargs = world.starts.enqueue_session_input.await_args.kwargs
        # The same input, with the revision the owner check passed named in its flags.
        sent = dict(kwargs["content"])
        assert set(sent.pop("flags")) == {"expected_revision_id"}
        assert sent == stored_content
        assert _completed(world)["status"].code == "202"

    @pytest.mark.parametrize(
        "target",
        [None, _target(deleted=True), _target(archived=True)],
        ids=["missing", "ended", "archived"],
    )
    async def test_a_gone_target_fails_and_pauses_the_schedule(self, target):
        project_id = uuid4()
        world = _dispatcher(target=target)

        await _fire(world, _wakeup(project_id), project_id)

        world.starts.enqueue_session_input.assert_not_awaited()
        completed = _completed(world)
        assert completed["status"].code == "404"
        assert completed["data"].error == "The target session is gone."
        assert completed["is_admitted"] is False

    async def test_a_target_with_no_agent_fails_and_pauses_the_schedule(self):
        project_id = uuid4()
        target = _target()
        target.references = []
        world = _dispatcher(target=target)

        await _fire(world, _wakeup(project_id), project_id)

        world.starts.enqueue_session_input.assert_not_awaited()
        completed = _completed(world)
        assert completed["status"].code == "400"
        assert completed["data"].error == "The target session has no agent to run."
        assert completed["is_admitted"] is False

    async def test_lost_access_fails_and_pauses_the_schedule(self):
        project_id = uuid4()
        denied = AdmissionDenied(
            decision=Decision(allowed=False, reason=DecisionReason.RESOURCE_DENIED),
            readable=False,
            boundary=TRIGGER_DISPATCH_BOUNDARY,
        )
        world = _dispatcher(enqueue=AsyncMock(side_effect=denied))

        await _fire(world, _wakeup(project_id), project_id)

        completed = _completed(world)
        assert completed["status"].code == "403"
        assert completed["data"].error_details.code == "access_denied"
        assert completed["is_admitted"] is False

    async def test_a_retryable_failure_writes_only_the_delivery(self):
        project_id = uuid4()
        world = _dispatcher(enqueue=AsyncMock(side_effect=SessionStartNotDurable()))

        with pytest.raises(SessionStartNotDurable):
            await _fire(world, _wakeup(project_id), project_id)

        assert world.dao.update_delivery.await_args.kwargs["status"].code == "500"
        world.dao.complete_wakeup_fire.assert_not_awaited()

    async def test_a_lost_claim_queues_nothing(self):
        project_id = uuid4()
        world = _dispatcher(claimed=False)

        await _fire(world, _wakeup(project_id), project_id)

        world.starts.enqueue_session_input.assert_not_awaited()
        world.dao.complete_wakeup_fire.assert_not_awaited()

    async def test_two_dispatches_of_one_event_queue_one_input(self):
        project_id = uuid4()
        schedule = _wakeup(project_id)
        world = _dispatcher()
        world.dao.claim_schedule_delivery = AsyncMock(side_effect=[True, False])

        await _fire(world, schedule, project_id)
        await _fire(world, schedule, project_id)

        assert world.starts.enqueue_session_input.await_count == 1
        assert world.dao.complete_wakeup_fire.await_count == 1

    async def test_a_hidden_session_schedule_is_still_purged(self):
        project_id = uuid4()
        world = _dispatcher()

        await _fire(world, _session_schedule(project_id=project_id), project_id)

        world.streams.get_by_session_id_including_archived.assert_not_awaited()
        world.dao.complete_wakeup_fire.assert_not_awaited()
        world.dao.purge_hidden_schedule.assert_awaited_once()


# -- the service ------------------------------------------------------------------------


def _service(dao):
    return TriggersService(
        adapter_registry=MagicMock(),
        catalog_service=MagicMock(),
        triggers_dao=dao,
        connections_service=MagicMock(),
        workflows_service=MagicMock(),
    )


class TestResume:
    async def test_a_paused_wakeup_cannot_be_resumed(self):
        project_id = uuid4()
        schedule = _wakeup(project_id).model_copy(
            update={"flags": TriggerScheduleFlags(is_active=False)}
        )
        dao = MagicMock(
            fetch_schedule=AsyncMock(return_value=schedule), edit_schedule=AsyncMock()
        )

        with pytest.raises(TriggerScheduleInvalid) as refusal:
            await _service(dao).set_schedule_active(
                project_id=project_id,
                user_id=uuid4(),
                schedule_id=schedule.id,
                is_active=True,
            )

        assert refusal.value.message == (
            "A one-time schedule cannot be resumed. Set a new one."
        )
        dao.edit_schedule.assert_not_awaited()

    async def test_a_wakeup_can_be_paused(self):
        project_id = uuid4()
        schedule = _wakeup(project_id)
        dao = MagicMock(
            fetch_schedule=AsyncMock(return_value=schedule),
            edit_schedule=AsyncMock(return_value=schedule),
        )

        await _service(dao).set_schedule_active(
            project_id=project_id,
            user_id=uuid4(),
            schedule_id=schedule.id,
            is_active=False,
        )

        edit = dao.edit_schedule.await_args.kwargs["schedule"]
        assert edit.flags.is_active is False


def _router_for(schedule, monkeypatch, *, may_view):
    from oss.src.apis.fastapi.sharing.utils import ResourceCheck
    from oss.src.apis.fastapi.triggers.router import TriggersRouter

    monkeypatch.setattr(
        "oss.src.apis.fastapi.triggers.router.check_action_access",
        AsyncMock(return_value=True),
    )
    monkeypatch.setattr(
        "oss.src.apis.fastapi.sharing.utils.check_resource",
        AsyncMock(
            return_value=ResourceCheck.ALLOWED if may_view else ResourceCheck.HIDDEN
        ),
    )
    service = MagicMock()
    service.fetch_schedule_including_deleted = AsyncMock(return_value=schedule)
    service.delete_schedule = AsyncMock(return_value=True)
    service.set_schedule_active = AsyncMock(return_value=schedule)
    request = SimpleNamespace(
        state=SimpleNamespace(project_id=str(uuid4()), user_id=str(uuid4()))
    )
    return TriggersRouter(triggers_service=service), service, request


class TestRoutesHideWakeupsOfUnreadableSessions:
    async def test_a_reader_of_the_session_fetches_the_wakeup(self, monkeypatch):
        schedule = _wakeup(uuid4())
        router, _, request = _router_for(schedule, monkeypatch, may_view=True)

        response = await router.fetch_schedule(request, schedule_id=schedule.id)

        assert response.schedule is schedule

    @pytest.mark.parametrize("route", ["fetch_schedule", "delete_schedule"])
    async def test_a_caller_who_may_not_read_the_session_gets_404(
        self, monkeypatch, route
    ):
        from fastapi import HTTPException

        schedule = _wakeup(uuid4())
        router, service, request = _router_for(schedule, monkeypatch, may_view=False)

        with pytest.raises(HTTPException) as e:
            await getattr(router, route)(request, schedule_id=schedule.id)

        assert e.value.status_code == 404
        service.delete_schedule.assert_not_awaited()

    @pytest.mark.parametrize("route", ["stop_schedule", "start_schedule"])
    async def test_a_caller_who_may_not_read_the_session_cannot_pause_or_resume_it(
        self, monkeypatch, route
    ):
        from fastapi import HTTPException

        schedule = _wakeup(uuid4())
        router, service, request = _router_for(schedule, monkeypatch, may_view=False)

        with pytest.raises(HTTPException) as e:
            await getattr(router, route)(request, schedule_id=schedule.id)

        assert e.value.status_code == 404
        service.set_schedule_active.assert_not_awaited()


class TestStalePass:
    def _dao(self):
        dao = MagicMock()
        dao.purge_stale_hidden_schedules = AsyncMock(return_value=[])
        dao.complete_delivered_stale_wakeups = AsyncMock(return_value=[])
        dao.pause_stale_wakeup_schedules = AsyncMock(return_value=[])
        dao.fetch_due_one_time_schedules = AsyncMock(return_value=[])
        return dao

    async def test_wakeups_whose_first_attempt_is_an_hour_old_are_paused(self):
        dao = self._dao()
        service = _service(dao)
        before = datetime.now(timezone.utc) - timedelta(hours=1)

        assert await service._refresh_one_time_schedules(timestamp=_RUN_AT)

        after = datetime.now(timezone.utc) - timedelta(hours=1)
        kwargs = dao.pause_stale_wakeup_schedules.await_args.kwargs
        assert before <= kwargs["first_fired_before"] <= after
        assert kwargs["error"] == "The wake-up failed for one hour and was paused."
        dao.purge_stale_hidden_schedules.assert_awaited_once()

    async def test_wakeups_whose_input_is_stored_are_completed_before_the_pause(
        self,
    ):
        dao = self._dao()
        order = []
        dao.complete_delivered_stale_wakeups = AsyncMock(
            side_effect=lambda **_: order.append("complete") or []
        )
        dao.pause_stale_wakeup_schedules = AsyncMock(
            side_effect=lambda **_: order.append("pause") or []
        )
        service = _service(dao)
        before = datetime.now(timezone.utc) - timedelta(hours=1)

        assert await service._refresh_one_time_schedules(timestamp=_RUN_AT)

        after = datetime.now(timezone.utc) - timedelta(hours=1)
        assert order == ["complete", "pause"]
        kwargs = dao.complete_delivered_stale_wakeups.await_args.kwargs
        assert before <= kwargs["first_fired_before"] <= after

    async def test_a_completion_failure_reports_failure_and_runs_the_pause(self):
        # The pause leaves out the wake-ups whose input is stored, so they stay
        # active and claimed, and a later tick completes them.
        dao = self._dao()
        dao.complete_delivered_stale_wakeups = AsyncMock(side_effect=RuntimeError("db"))
        service = _service(dao)

        assert not await service._refresh_one_time_schedules(timestamp=_RUN_AT)
        dao.pause_stale_wakeup_schedules.assert_awaited_once()

    async def test_a_pause_failure_reports_failure_and_still_fires(self):
        dao = self._dao()
        dao.pause_stale_wakeup_schedules = AsyncMock(side_effect=RuntimeError("db"))
        due = _wakeup(uuid4())
        dao.fetch_due_one_time_schedules = AsyncMock(return_value=[(uuid4(), due)])
        service = _service(dao)
        service.schedule_dispatch_task = MagicMock(kiq=AsyncMock())

        assert not await service._refresh_one_time_schedules(timestamp=_RUN_AT)
        service.schedule_dispatch_task.kiq.assert_awaited_once()


# -- the DAO statements ---------------------------------------------------------------


class _Rows(_Capture):
    def __init__(self, *, count=0):
        super().__init__()
        self.count = count

    async def execute(self, statement):
        self.statements.append(statement)
        return SimpleNamespace(
            scalars=lambda: SimpleNamespace(all=lambda: []),
            scalar_one_or_none=lambda: None,
            scalar_one=lambda: self.count,
        )


def _params(statement):
    from sqlalchemy.dialects import postgresql  # noqa: PLC0415

    return list(statement.compile(dialect=postgresql.dialect()).params.values())


def _is_wakeup(statement):
    """The statement filters on `data.session_input.kind = 'wakeup'`."""
    params = _params(statement)
    return (
        "trigger_schedules.data -> " in _sql(statement)
        and "session_input" in params
        and "kind" in params
        and "wakeup" in params
    )


class TestDao:
    async def test_the_public_list_returns_only_recurring_schedules(self):
        capture = _Capture()
        await TriggersDAO(engine=_engine(capture)).query_schedules(project_id=uuid4())
        assert "trigger_schedules.run_at IS NULL" in _sql(capture.statements[0])

    @pytest.mark.parametrize("session_id", [None, _SESSION_ID])
    async def test_the_count_reads_active_wakeups_that_are_not_deleted(
        self, session_id
    ):
        capture = _Rows(count=3)
        count = await TriggersDAO(engine=_engine(capture)).count_scheduled_wakeups(
            project_id=uuid4(), session_id=session_id
        )
        assert count == 3
        sql = _sql(capture.statements[0])
        assert "trigger_schedules.deleted_at IS NULL" in sql
        assert "trigger_schedules.flags @> %(flags_1)s" in sql
        assert _is_wakeup(capture.statements[0])
        assert (_SESSION_ID in _params(capture.statements[0])) == (
            session_id is not None
        )

    @pytest.mark.parametrize("is_admitted", [True, False])
    async def test_the_fire_outcome_and_the_schedule_change_are_one_transaction(
        self, is_admitted
    ):
        capture = _Rows()
        commits = []

        async def commit():
            commits.append(len(capture.statements))

        capture.commit = commit
        await TriggersDAO(engine=_engine(capture)).complete_wakeup_fire(
            project_id=uuid4(),
            user_id=uuid4(),
            delivery_id=uuid4(),
            status=SimpleNamespace(
                model_dump=lambda **_: {"code": "202", "message": "dispatched"}
            ),
            data=SimpleNamespace(model_dump=lambda **_: {"session_id": _SESSION_ID}),
            schedule_id=uuid4(),
            is_admitted=is_admitted,
        )

        # The schedule row first, the lock order of the stale pass.
        schedule, delivery = (_sql(s) for s in capture.statements)
        assert commits == [2]
        assert schedule.startswith("UPDATE trigger_schedules")
        assert delivery.startswith("UPDATE trigger_deliveries")
        assert _is_wakeup(capture.statements[0])
        assert "trigger_schedules.deleted_at IS NULL" in schedule
        assert ("deleted_at=%(deleted_at)s" in schedule) == is_admitted
        assert ("wakeup_failed" in str(_params(capture.statements[0]))) != is_admitted

    async def test_the_stale_pass_pauses_active_wakeups_with_an_old_delivery(self):
        capture = _Rows()
        await TriggersDAO(engine=_engine(capture)).pause_stale_wakeup_schedules(
            first_fired_before=_RUN_AT, limit=10, error="failed"
        )
        sql = _sql(capture.statements[0])
        assert sql.startswith("UPDATE trigger_schedules")
        assert _is_wakeup(capture.statements[0])
        assert "trigger_deliveries.created_at < %(created_at_1)s" in sql
        # In the stale select and again on the updated row, so a fire that completed
        # while the sweep waited keeps its delivery outcome.
        assert sql.count("trigger_schedules.deleted_at IS NULL") == 2

    async def test_the_stale_pass_completes_a_claimed_wakeup_whose_input_is_stored(
        self,
    ):
        project_id, schedule_id, delivery_id = uuid4(), uuid4(), uuid4()

        class _Delivered(_Capture):
            async def execute(self, statement):
                self.statements.append(statement)
                return SimpleNamespace(
                    all=lambda: [(project_id, schedule_id, delivery_id)],
                    scalar_one_or_none=lambda: None,
                )

        capture = _Delivered()
        completed = await TriggersDAO(
            engine=_engine(capture)
        ).complete_delivered_stale_wakeups(first_fired_before=_RUN_AT, limit=10)

        select_sql = _sql(capture.statements[0])
        assert select_sql.startswith("SELECT")
        assert _is_wakeup(capture.statements[0])
        # The last claim is old, not only the first attempt: a live retry re-claims
        # the row and sets `updated_at`, so it is never completed under it.
        assert (
            "coalesce(trigger_deliveries.updated_at, trigger_deliveries.created_at) "
            "< %(coalesce_1)s" in select_sql
        )
        assert "102" in _params(capture.statements[0])
        assert "FROM session_inputs" in select_sql
        assert (
            "session_inputs.idempotency_key = concat(%(concat_1)s, "
            "trigger_deliveries.event_id)" in select_sql
        )
        assert "ag:schedule:" in _params(capture.statements[0])
        # The schedule row is locked first, while it is not deleted; the row was
        # gone here, so its delivery is left as it is.
        lock_sql = _sql(capture.statements[1])
        assert lock_sql.startswith("SELECT trigger_schedules.id")
        assert "trigger_schedules.deleted_at IS NULL" in lock_sql
        assert lock_sql.endswith("FOR UPDATE")
        assert len(capture.statements) == 2
        assert completed == []

    async def test_the_stale_completion_leaves_a_delivery_that_is_no_longer_claimed(
        self,
    ):
        project_id, schedule_id, delivery_id = uuid4(), uuid4(), uuid4()

        class _FireCompleted(_Capture):
            async def execute(self, statement):
                self.statements.append(statement)
                # The schedule is live; the delivery is no longer claimed.
                return SimpleNamespace(
                    all=lambda: [(project_id, schedule_id, delivery_id)],
                    scalar_one_or_none=lambda: (
                        schedule_id if len(self.statements) == 2 else None
                    ),
                )

        capture = _FireCompleted()
        completed = await TriggersDAO(
            engine=_engine(capture)
        ).complete_delivered_stale_wakeups(first_fired_before=_RUN_AT, limit=10)

        delivery_sql = _sql(capture.statements[2])
        assert delivery_sql.startswith("UPDATE trigger_deliveries")
        assert "102" in _params(capture.statements[2])
        # Only the same old claim: a retry that re-claimed the row meanwhile has a
        # fresh `updated_at` and keeps it.
        assert (
            "coalesce(trigger_deliveries.updated_at, trigger_deliveries.created_at) "
            "< %(coalesce_1)s" in delivery_sql
        )
        # No schedule delete follows: the fire's own outcome stays.
        assert len(capture.statements) == 3
        assert completed == []

    async def test_the_stale_pause_skips_a_wakeup_whose_input_is_stored(self):
        capture = _Rows()
        await TriggersDAO(engine=_engine(capture)).pause_stale_wakeup_schedules(
            first_fired_before=_RUN_AT, limit=10, error="failed"
        )
        sql = _sql(capture.statements[0])
        assert "NOT ((trigger_deliveries.status ->> %(status_1)s) = " in sql
        # Correlated to the schedule of the sweep, not a second scan of it.
        assert "FROM session_inputs \nWHERE" in sql
