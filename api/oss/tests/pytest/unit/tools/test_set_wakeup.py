"""`set_wakeup`: the time arguments, the target check (the `send_session_message`
check with the calling session allowed), the limits, one schedule per tool call, and
what the handler stores."""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest

from oss.src.core.access.dtos import RunContext, RunOrigin
from oss.src.core.access.permissions.types import Permission
from oss.src.core.sessions.inputs.dtos import PendingInputKind
from oss.src.core.sharing.dtos import AccessPolicy, SessionRole, Visibility
from oss.src.core.tools import session_writes as writes
from oss.src.core.tools.platform_handlers import (
    PLATFORM_TOOL_HANDLERS,
    SET_WAKEUP_CALL_REF,
)
from oss.src.core.triggers.dtos import TriggerScheduleFlags
from oss.src.core.triggers.service import TriggersService
from oss.src.core.workflows.static_catalog import (
    BUILDER_AGENT_ID,
    StaticWorkflowCatalog,
)
from oss.src.utils.env import env

from oss.tests.pytest.unit.tools.test_session_write_handlers import (  # noqa: F401
    _call,
    _error,
    _started_by_another_session,
    world,
)


_NOW = datetime(2026, 12, 5, 14, 12, 30, tzinfo=timezone.utc)


class _Triggers:
    """The wake-up reads and writes of the triggers service, over one dict of rows. The
    create goes through the real `create_wakeup`, so the stored row is the one the
    service builds."""

    def __init__(self) -> None:
        self.rows = {}
        self.creates = []
        dao = SimpleNamespace(create_schedule_if_absent=self._insert)
        self.service = TriggersService(
            adapter_registry=None,
            catalog_service=None,
            triggers_dao=dao,
            connections_service=None,
            workflows_service=None,
        )

    async def _insert(self, *, project_id, user_id, schedule_id, schedule, **kwargs):
        from oss.src.core.triggers.dtos import TriggerSchedule  # noqa: PLC0415

        self.creates.append({"schedule": schedule, **kwargs})
        return self.rows.setdefault(
            schedule_id,
            TriggerSchedule(
                id=schedule_id,
                created_by_id=user_id,
                data=schedule.data,
                flags=schedule.flags,
                run_envelope=kwargs["run_envelope"],
            ),
        )

    async def fetch_schedule_including_deleted(self, *, project_id, schedule_id):
        return self.rows.get(schedule_id)

    async def count_scheduled_wakeups(self, *, project_id, session_id=None):
        return sum(
            1
            for row in self.rows.values()
            if row.flags.is_active
            and (session_id is None or row.data.session_id == session_id)
        )

    async def create_wakeup(self, **kwargs):
        return await self.service.create_wakeup(**kwargs)


@pytest.fixture
def wake(world, monkeypatch):  # noqa: F811
    monkeypatch.setattr(env.triggers, "wakeups_max_per_session", 20)
    monkeypatch.setattr(env.triggers, "wakeups_max_per_project", 500)
    triggers = _Triggers()
    world.services.triggers_service = triggers
    world.wakeups = triggers
    return world


async def _set(world, caller, **arguments):  # noqa: F811
    for stream in world.store.streams.values():
        if not hasattr(stream, "archived_at"):
            stream.archived_at = None
    arguments.setdefault("text", "Check if PR 8901 merged.")
    arguments.setdefault("tool_call_id", "call-1")
    return await _call(world, "set_wakeup", caller, **arguments)


def _fill(world, count, *, session_id="s-calling", is_active=True):  # noqa: F811
    for _ in range(count):
        schedule_id = uuid4()
        world.wakeups.rows[schedule_id] = SimpleNamespace(
            data=SimpleNamespace(session_id=session_id),
            flags=TriggerScheduleFlags(is_active=is_active),
        )


def test_the_handler_is_a_session_write_that_needs_run_sessions():
    registration = PLATFORM_TOOL_HANDLERS[SET_WAKEUP_CALL_REF]
    assert registration.needs_session_caller and registration.needs_session_writes
    assert registration.elevated_permission == Permission.RUN_SESSIONS


# -- time arguments -----------------------------------------------------------------------


@pytest.mark.parametrize(
    "run_in,delay",
    [
        ("1m", timedelta(minutes=1)),
        ("90m", timedelta(minutes=90)),
        ("2h", timedelta(hours=2)),
        ("30d", timedelta(days=30)),
    ],
)
def test_run_in_is_accepted(run_in, delay):
    assert writes.wakeup_run_at({"run_in": run_in}, now=_NOW) == _NOW + delay


@pytest.mark.parametrize(
    "arguments",
    [
        {"run_in": "0m"},
        {"run_in": "30s"},
        {"run_in": "31d"},
        {"run_in": "1h30m"},
        {"run_in": "2 h"},
        {"run_in": 30},
        {"run_in": "1h", "run_at": "2026-12-06T09:00:00Z"},
        {},
        {"run_at": "2026-12-05T14:00:00Z"},
        {"run_at": "2026-12-06T09:00:00"},
        {"run_at": "tomorrow"},
        {"run_at": "2027-02-01T09:00:00Z"},
    ],
    ids=[
        "zero",
        "seconds",
        "over_30_days",
        "two_units",
        "space",
        "number",
        "both",
        "neither",
        "past",
        "no_offset",
        "not_a_time",
        "over_30_days_ahead",
    ],
)
def test_a_bad_time_answers_wakeup_time_invalid(arguments):
    with pytest.raises(writes._Refusal) as refusal:
        writes.wakeup_run_at(arguments, now=_NOW)
    error = refusal.value.error
    assert error.code == "wakeup_time_invalid"
    assert error.retryable is False
    assert '"30m"' in error.next_step


def test_run_at_with_an_offset_is_accepted():
    when = writes.wakeup_run_at({"run_at": "2026-12-06T09:00:00+02:00"}, now=_NOW)
    assert when == datetime(2026, 12, 6, 7, 0, tzinfo=timezone.utc)


@pytest.mark.asyncio
async def test_a_bad_time_stores_nothing(wake):
    caller, _ = wake.calling(agent=None)
    result = await _set(wake, caller, run_in="1h", run_at="2026-12-06T09:00:00Z")
    assert _error(result)["code"] == "wakeup_time_invalid"
    assert wake.wakeups.rows == {}


# -- what is stored -----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_wakeup_in_the_calling_session_is_stored_visible_with_kind_wakeup(wake):
    research = wake.workflows.add("market-research")
    caller, _ = wake.calling(agent=research)
    before = datetime.now(timezone.utc)

    result = await _set(wake, caller, run_in="2h")

    assert result.ok, result.content
    [schedule] = wake.wakeups.rows.values()
    assert result.content == {
        "schedule_id": str(schedule.id),
        "session_id": "s-calling",
        "run_at": schedule.data.run_at.isoformat(),
        "note": "Cancel it with `remove_schedule` and this `schedule_id`.",
    }
    data = schedule.data
    assert data.event_key == "wakeup"
    assert data.session_id == "s-calling"
    assert data.session_input.kind == PendingInputKind.wakeup
    assert data.session_input.set_by.agent_id == research.id
    assert data.session_input.set_by.agent_name == "Market Research"
    # No references: the fire takes them from the target session.
    assert data.session_input.content == {
        "session_id": "s-calling",
        "data": {
            "inputs": {
                "messages": [{"role": "user", "content": "Check if PR 8901 merged."}]
            }
        },
    }
    assert schedule.flags == TriggerScheduleFlags(is_active=True, is_hidden=False)
    # Two hours from now, rounded up to the minute.
    assert data.run_at.second == 0 and data.run_at.microsecond == 0
    assert before + timedelta(hours=2) <= data.run_at
    assert data.run_at <= datetime.now(timezone.utc) + timedelta(hours=2, minutes=1)
    envelope = schedule.run_envelope
    assert envelope.authority == caller.envelope.authority
    assert envelope.sender == caller.envelope.sender
    assert envelope.context == RunContext(
        origin=RunOrigin.SCHEDULE, origin_id=str(schedule.id)
    )


@pytest.mark.asyncio
async def test_a_static_catalog_agent_stores_its_catalog_name(wake):
    # The Builder has no workflow row; its name comes from the static catalog.
    wake.workflows.static_catalog = StaticWorkflowCatalog()
    caller, _ = wake.calling(agent=None)

    result = await _set(wake, caller, run_in="2h")

    assert result.ok, result.content
    [schedule] = wake.wakeups.rows.values()
    set_by = schedule.data.session_input.set_by
    assert set_by.agent_id == BUILDER_AGENT_ID
    assert set_by.agent_name == "Builder"


@pytest.mark.asyncio
async def test_an_agent_without_a_workflow_row_stores_no_name(wake):
    # The calling agent's id has no workflow row in the project, and it is not in
    # the static catalog.
    wake.workflows.static_catalog = StaticWorkflowCatalog()
    research = wake.workflows.add("market-research")
    caller, _ = wake.calling(agent=research)
    wake.workflows.agents.clear()

    result = await _set(wake, caller, run_in="2h")

    assert result.ok, result.content
    [schedule] = wake.wakeups.rows.values()
    set_by = schedule.data.session_input.set_by
    assert set_by.agent_id == caller.run_agent_id
    # The prefix line then names no agent; it never shows the id.
    assert set_by.agent_name is None


@pytest.mark.asyncio
async def test_a_retried_call_answers_the_first_schedule(wake):
    caller, _ = wake.calling(agent=None)

    first = await _set(wake, caller, run_in="2h")
    retry = await _set(wake, caller, run_in="3h")

    assert first.ok and retry.ok
    assert retry.content == first.content
    assert len(wake.wakeups.rows) == 1
    assert len(wake.wakeups.creates) == 1


@pytest.mark.asyncio
async def test_a_retry_after_run_at_passed_answers_the_first_schedule(wake):
    caller, _ = wake.calling(agent=None)
    run_at = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
    first = await _set(wake, caller, run_at=run_at)
    past = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()

    retry = await _set(wake, caller, run_at=past)

    assert first.ok and retry.ok
    assert retry.content == first.content
    assert len(wake.wakeups.creates) == 1


@pytest.mark.asyncio
async def test_another_tool_call_sets_another_wakeup(wake):
    caller, _ = wake.calling(agent=None)
    await _set(wake, caller, run_in="2h", tool_call_id="a")
    await _set(wake, caller, run_in="2h", tool_call_id="b")
    assert len(wake.wakeups.rows) == 2


@pytest.mark.asyncio
async def test_an_empty_text_is_refused(wake):
    caller, _ = wake.calling(agent=None)
    result = await _set(wake, caller, run_in="1h", text=" ")
    assert _error(result)["code"] == "invalid_arguments"
    assert wake.wakeups.rows == {}


# -- the target -----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_another_session_the_person_may_run_is_accepted(wake):
    email = wake.workflows.add("email-writer")
    caller, _ = wake.calling(agent=None)
    _started_by_another_session(wake, agent_id=email.id)

    result = await _set(wake, caller, run_in="1h", session_id="s-earlier")

    assert result.ok, result.content
    assert result.content["session_id"] == "s-earlier"


@pytest.mark.asyncio
async def test_a_session_of_the_agents_own_agent_is_accepted(wake):
    research = wake.workflows.add("market-research")
    caller, _ = wake.calling(agent=research)
    _started_by_another_session(wake, agent_id=research.id)

    result = await _set(wake, caller, run_in="1h", session_id="s-earlier")

    assert result.ok, result.content


@pytest.mark.asyncio
async def test_a_configured_agent_may_not_target_a_session_outside_its_agent_rule(wake):
    research = wake.workflows.add("market-research")
    email = wake.workflows.add("email-writer")
    caller, _ = wake.calling(agent=research)
    _started_by_another_session(wake, agent_id=email.id)

    result = await _set(wake, caller, run_in="1h", session_id="s-earlier")

    assert _error(result)["code"] == "agent_not_allowed"
    assert wake.wakeups.rows == {}


@pytest.mark.asyncio
async def test_a_session_the_person_may_only_read_is_refused(wake):
    caller, _ = wake.calling(agent=None)
    state = wake.sharing.add_session(
        policy=AccessPolicy(visibility=Visibility.PRIVATE, owner_user_id=wake.ben),
        session_id="s-ben-shared",
    )
    wake.sharing.add_grant(state=state, user_id=wake.ana, role=SessionRole.VIEWER)
    wake.store.streams["s-ben-shared"] = SimpleNamespace(
        session_id="s-ben-shared",
        calling_session=None,
        flags=SimpleNamespace(is_running=False),
        turn_id=None,
        references=[],
    )

    result = await _set(wake, caller, run_in="1h", session_id="s-ben-shared")

    assert _error(result)["code"] == "session_not_writable"
    assert wake.wakeups.rows == {}


@pytest.mark.asyncio
@pytest.mark.parametrize("target", ["s-earlier", "s-calling"])
async def test_an_archived_target_reads_as_unknown(wake, target):
    caller, _ = wake.calling(agent=None)
    _started_by_another_session(wake)
    wake.store.streams[target].archived_at = _NOW

    result = await _set(wake, caller, run_in="1h", session_id=target)

    assert _error(result)["code"] == "session_not_found"
    assert wake.wakeups.rows == {}


@pytest.mark.asyncio
async def test_a_missing_target_reads_as_unknown(wake):
    caller, _ = wake.calling(agent=None)
    result = await _set(
        wake, caller, run_in="1h", session_id="0123456789abcdef0123456789abcdef"
    )
    assert _error(result)["code"] == "session_not_found"


@pytest.mark.asyncio
async def test_the_session_whose_message_this_turn_answers_is_accepted(wake):
    caller, _ = wake.calling(agent=None)
    _started_by_another_session(wake)
    caller = caller.__class__(
        envelope=caller.envelope.model_copy(
            update={
                "context": RunContext(
                    origin=RunOrigin.CALLING_SESSION, origin_id="s-earlier"
                )
            }
        ),
        run_session_id=caller.run_session_id,
        run_agent_id=caller.run_agent_id,
        run_deadline=caller.run_deadline,
    )

    result = await _set(wake, caller, run_in="1h", session_id="s-earlier")

    assert result.ok, result.content


# -- the limits -----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_21st_wakeup_for_one_session_is_refused(wake):
    caller, _ = wake.calling(agent=None)
    _fill(wake, 20)

    result = await _set(wake, caller, run_in="1h")

    error = _error(result)
    assert error["code"] == "session_wakeup_limit_reached"
    assert error["details"] == {"limit": 20}
    assert error["retryable"] is False


@pytest.mark.asyncio
async def test_the_501st_wakeup_for_one_project_is_refused(wake):
    caller, _ = wake.calling(agent=None)
    _fill(wake, 500, session_id="s-other")

    result = await _set(wake, caller, run_in="1h")

    error = _error(result)
    assert error["code"] == "project_wakeup_limit_reached"
    assert error["details"] == {"limit": 500}


@pytest.mark.asyncio
async def test_paused_wakeups_do_not_count(wake):
    caller, _ = wake.calling(agent=None)
    _fill(wake, 20, is_active=False)

    result = await _set(wake, caller, run_in="1h")

    assert result.ok, result.content


@pytest.mark.asyncio
async def test_the_limit_comes_from_the_environment(wake, monkeypatch):
    monkeypatch.setattr(env.triggers, "wakeups_max_per_session", 2)
    caller, _ = wake.calling(agent=None)
    _fill(wake, 2)

    result = await _set(wake, caller, run_in="1h")

    error = _error(result)
    assert error["code"] == "session_wakeup_limit_reached"
    assert error["details"] == {"limit": 2}


@pytest.mark.asyncio
async def test_a_retry_at_the_limit_still_answers_the_first_schedule(wake, monkeypatch):
    caller, _ = wake.calling(agent=None)
    first = await _set(wake, caller, run_in="1h")
    monkeypatch.setattr(env.triggers, "wakeups_max_per_session", 1)

    retry = await _set(wake, caller, run_in="1h")

    assert retry.ok and retry.content == first.content


# -- the revision the wake-up may run ------------------------------------------------------


@pytest.mark.asyncio
async def test_a_wakeup_confirms_the_revision_of_the_turn_that_sets_it(wake):
    """The owner's turn runs R1 and a member committed R2 since: the wake-up confirms
    R1, the revision the calling turn names, never what resolves as latest."""
    research = wake.workflows.add("market-research")
    r1 = uuid4()
    caller, _ = wake.calling(agent=research, revision_id=r1)
    seen = {}

    async def _create_wakeup(**kwargs):
        seen.update(kwargs)
        return await wake.wakeups.service.create_wakeup(**kwargs)

    wake.wakeups.create_wakeup = _create_wakeup
    result = await _set(wake, caller, run_in="1h")

    assert result.ok, result.content
    assert seen["references"]["workflow_revision"] == {"id": str(r1)}


@pytest.mark.asyncio
async def test_a_wakeup_into_another_session_confirms_no_revision(wake):
    email = wake.workflows.add("email-writer")
    caller, _ = wake.calling(agent=None)
    _started_by_another_session(wake, agent_id=email.id)
    seen = {}

    async def _create_wakeup(**kwargs):
        seen.update(kwargs)
        return await wake.wakeups.service.create_wakeup(**kwargs)

    wake.wakeups.create_wakeup = _create_wakeup
    result = await _set(wake, caller, run_in="1h", session_id="s-earlier")

    assert result.ok, result.content
    assert seen["references"] is None
