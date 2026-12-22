"""A wake-up input (`kind: wakeup`) is a server input: it queues behind a running turn,
it waits for a person after a run of turns that no person sent, it is never read as
sent by a person, and a retry with the stored content finds its first row."""

from datetime import datetime, timezone

import pytest

from oss.src.core.access.dtos import RunOrigin
from oss.src.core.sessions.inputs.dtos import PendingInputKind, PendingInputState
from oss.src.core.sessions.inputs.service import edit_refusal
from oss.src.core.triggers.dtos import TriggerScheduleSessionInput, TriggerScheduleSetBy
from oss.src.core.triggers.utils import wakeup_content
from oss.src.dbs.postgres.sessions.inputs.mappings import to_pending_input

from oss.tests.pytest.unit.sessions.test_session_input_enqueue import (
    SESSION_ID,
    WORKFLOW_ID,
    _commands_service,
    _ContinuationExecutions,
    _Harness,
    _ids,
    _queue,
    _row,
    _sent_by_person,
    _turn_end,
)


_KEY = "ag:schedule:wakeup-1:2026-12-05T16:12:00+00:00"


@pytest.fixture(autouse=True)
def _turn_limit_of_twenty(monkeypatch):
    """The hold tests count to the default, whatever the environment sets."""
    from oss.src.utils.env import env

    monkeypatch.setattr(env.agenta.sessions, "turns_without_person_limit", 20)


def _wakeup_content():
    return wakeup_content(
        session_input=TriggerScheduleSessionInput(
            kind=PendingInputKind.wakeup,
            content={
                "session_id": SESSION_ID,
                "data": {"inputs": {"messages": [{"role": "user", "content": "Go"}]}},
            },
            set_by=TriggerScheduleSetBy(agent_name="Release helper"),
        ),
        references={"workflow": {"id": WORKFLOW_ID}},
        set_at=datetime(2026, 12, 5, 14, 12, tzinfo=timezone.utc),
        sent_at=datetime(2026, 12, 5, 16, 12, tzinfo=timezone.utc),
    )


async def _enqueue(harness, content=None):
    return await harness.enqueue(
        key=_KEY, kind=PendingInputKind.wakeup, content=content or _wakeup_content()
    )


@pytest.mark.asyncio
async def test_a_busy_session_queues_the_wakeup():
    harness = _Harness(running=True)

    result = await _enqueue(harness)

    assert result.state == PendingInputState.pending
    [row] = harness.inputs_dao.items
    assert row.kind == PendingInputKind.wakeup
    harness.workflows.invoke_workflow_detached.assert_not_awaited()


@pytest.mark.asyncio
async def test_an_idle_session_runs_the_wakeup():
    harness = _Harness()

    result = await _enqueue(harness)

    assert result.state == PendingInputState.promoted
    harness.workflows.invoke_workflow_detached.assert_awaited_once()


@pytest.mark.asyncio
async def test_twenty_turns_with_no_person_hold_the_wakeup():
    harness = _Harness()
    for execution_id in _ids(20):
        harness.turns.add(execution_id, RunOrigin.WEB)
        harness.inputs_dao.items.append(
            to_pending_input(
                _row(kind=PendingInputKind.wakeup, promoted_execution_id=execution_id)
            )
        )

    result = await _enqueue(harness)

    assert result.state == PendingInputState.pending
    harness.workflows.invoke_workflow_detached.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_turn_that_a_wakeup_started_is_not_sent_by_a_person():
    harness = _Harness()
    [execution_id] = _ids(1)
    harness.turns.add(execution_id, RunOrigin.WEB)
    harness.inputs_dao.items.append(
        to_pending_input(
            _row(kind=PendingInputKind.wakeup, promoted_execution_id=execution_id)
        )
    )

    assert await _sent_by_person(harness, execution_id) is False


def test_a_queued_wakeup_cannot_be_edited():
    row = to_pending_input(_row(kind=PendingInputKind.wakeup))
    assert edit_refusal(row, editor_user_id=None) == "server_input"


@pytest.mark.asyncio
async def test_a_retry_with_the_stored_content_finds_the_first_row():
    """The dispatcher sends a stored wake-up input's content unchanged on a retry. The
    stored content is the canonical form of the first request, so the fingerprint
    matches and the retry answers the first row, not a key conflict."""
    harness = _Harness(running=True)
    first = await _enqueue(harness)
    [stored] = harness.inputs_dao.items

    retry = await _enqueue(harness, content=stored.content)

    assert retry.input_id == first.input_id
    assert len(harness.inputs_dao.items) == 1


@pytest.mark.asyncio
async def test_a_queued_wakeup_runs_when_the_turn_ends():
    harness = _Harness()
    harness.executions = _ContinuationExecutions()
    service = _commands_service(harness)
    [person] = _ids(1)
    harness.turns.add(person, RunOrigin.WEB)
    harness.streams_dao.turn_id = person
    wakeup = await _queue(harness, PendingInputKind.wakeup, _KEY)

    admission = await _turn_end(service, person)

    assert admission is not None
    assert wakeup.state == PendingInputState.promoted


@pytest.mark.asyncio
async def test_after_twenty_agent_turns_a_wakeup_waits_and_a_persons_message_runs():
    harness = _Harness()
    harness.executions = _ContinuationExecutions()
    service = _commands_service(harness)
    previous = None
    for execution_id in _ids(20):
        harness.turns.add(execution_id, RunOrigin.SCHEDULE)
        previous = execution_id
    wakeup = await _queue(harness, PendingInputKind.wakeup, _KEY)
    message = await _queue(harness, PendingInputKind.message, "client-key-1")

    admission = await _turn_end(service, previous)

    assert admission is not None
    assert message.state == PendingInputState.promoted
    assert wakeup.state == PendingInputState.pending
