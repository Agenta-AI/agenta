"""The dispatcher's side of a stop, of an answer to a closed approval, and of
the message posted before a run starts."""

from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

import oss.src.tasks.asyncio.channels.inbox as inbox_module
from oss.src.core.channels.dtos import (
    ChannelCapabilities,
    ChannelPendingChoice,
    ChannelThreadData,
)
from oss.src.core.channels.queue import ChannelQueueDecision
from oss.src.core.sessions.commands.service import CancelAdmission
from oss.src.core.sessions.commands.types import (
    IdempotencyKeyReused,
    InteractionResponseConflict,
)
from oss.src.tasks.asyncio.channels.inbox import InboxDispatcher, TurnRefused

from oss.tests.pytest.unit.channels.discord.socket_fakes import FakeLocks
from oss.tests.pytest.unit.channels.test_channels_inbox_dispatcher import (
    _make_channels_service,
    _make_event,
    _make_outbox_event,
    _make_resolution,
    _make_trigger,
)
from oss.tests.pytest.utils.sharing import NoopRunAdmission

INTERACTION = "11111111-1111-4111-8111-111111111111"
LOCATOR = {"team": "T1", "channel": "C1", "thread_ts": "1.0"}


class _Dispatch:
    """One event through the dispatcher. `log` holds what the platform, the
    run and the session saw, in order."""

    def __init__(self, *, text="hello", answered=False, capabilities=None):
        self.log = []
        self.event = _make_event()
        self.event.data.processed.content = [{"type": "text", "text": text}]
        self.event.created_at = datetime.now(timezone.utc)
        self.resolution = _make_resolution()
        self.resolution.thread.data = ChannelThreadData(
            external_locator=LOCATOR,
            pending_choice=ChannelPendingChoice(
                choices=[],
                posted_at=self.event.created_at - timedelta(minutes=1),
                interaction_id=INTERACTION,
            ),
        )
        if answered:
            self.resolution = self.resolution.model_copy(
                update={
                    "answered_interaction_id": INTERACTION,
                    "resolved_token": f"{INTERACTION}:approve",
                }
            )
        self.service = _make_channels_service(
            resolution=self.resolution,
            trigger=_make_trigger(),
            capabilities=capabilities,
        )
        self.service.set_pending_choice = AsyncMock(side_effect=self._note("forget"))
        self.service.mark_event_consumed = AsyncMock(side_effect=self._note("consume"))
        self.service.close_waiting_turns = AsyncMock(side_effect=self._note("close"))
        self.service.dismiss_approval_choices = AsyncMock()
        dao = self.service.channels_dao
        dao.fetch_outbox_event_by_key = AsyncMock(return_value=None)
        dao.record_outbox_event = AsyncMock(
            return_value=_make_outbox_event(
                thread_id=self.resolution.thread.id, connection_id=uuid4()
            )
        )
        dao.transition_outbox_event = AsyncMock()
        self.adapter = self.service.adapter_registry.get.return_value
        self.adapter.post_received = AsyncMock(side_effect=self._note("received"))
        self.adapter.post_message = AsyncMock(side_effect=self._note("message"))
        self.invoke = AsyncMock(side_effect=self._note("run"))
        self.commands = MagicMock()
        self.commands.cancel_current_turn = AsyncMock(side_effect=self._note("cancel"))

    def _note(self, name):
        async def note(**_):
            self.log.append(name)

        return note

    async def run(self, *, queue=None, respond=None):
        await InboxDispatcher(
            run_admission=NoopRunAdmission(),
            channels_service=self.service,
            commands_service=self.commands,
            invoke_fn=self.invoke,
            session_queue=queue,
            respond_interaction_fn=respond,
        ).dispatch_event(
            project_id=uuid4(),
            connection_id=self.event.connection_id,
            event=self.event,
        )
        return self.log


def _queue(*decisions):
    return MagicMock(admit=AsyncMock(side_effect=decisions))


def _controls(**controls):
    return ChannelCapabilities.model_validate(
        {"channel": "mock", "rendering": {"controls": controls}}
    )


def _stops(**controls):
    return ChannelCapabilities.model_validate(
        {
            "channel": "mock",
            "rendering": {"controls": controls},
            "addressing": {"sigils": {"command": "!"}},
            "commands": ["stop"],
        }
    )


# --- the message before the run -----------------------------------------------


async def test_the_first_message_is_posted_before_the_run_starts():
    dispatch = _Dispatch()

    log = await dispatch.run(queue=_queue(ChannelQueueDecision.RUN_NOW))

    assert log == ["received", "run"]
    assert dispatch.adapter.post_received.await_args.kwargs["locator"] == LOCATOR


async def test_a_message_that_waits_in_the_queue_gets_none():
    log = await _Dispatch().run(queue=_queue(ChannelQueueDecision.QUEUED))

    assert log == []


async def test_a_start_that_is_tried_again_posts_it_once(monkeypatch):
    monkeypatch.setattr(inbox_module, "_RETRY_BACKOFF_SECONDS", 0)
    dispatch = _Dispatch()
    dispatch.invoke.side_effect = [TurnRefused(), "run-1"]

    log = await dispatch.run()

    assert dispatch.invoke.await_count == 2
    assert log == ["received"]


async def test_a_platform_error_does_not_stop_the_run():
    dispatch = _Dispatch()
    dispatch.adapter.post_received.side_effect = RuntimeError("platform is down")

    assert await dispatch.run() == ["run"]


@pytest.mark.parametrize("continues", [True, False])
async def test_an_approval_answer_posts_it_only_when_the_run_continues(continues):
    log = await _Dispatch(answered=True).run(respond=AsyncMock(return_value=continues))

    assert log == ["consume", "forget"] + (["received"] if continues else [])


async def test_the_continued_run_cannot_post_before_the_first_message(monkeypatch):
    locks = FakeLocks().install(monkeypatch)
    dispatch = _Dispatch(answered=True, capabilities=_controls(progress_reopens=True))
    held = []

    async def continues(**_):
        held.append(len(locks.owners))
        return True

    async def received(**_):
        held.append(len(locks.owners))

    dispatch.adapter.post_received.side_effect = received
    await dispatch.run(respond=continues)

    assert held == [1, 1]
    assert locks.owners == {}


async def test_an_answer_counts_when_another_post_holds_the_conversation(monkeypatch):
    locks = FakeLocks().install(monkeypatch)
    dispatch = _Dispatch(answered=True, capabilities=_controls(progress_reopens=True))
    locks.owners[f"channels:conversation:{dispatch.resolution.thread.id}"] = "other"
    respond = AsyncMock(return_value=True)

    log = await dispatch.run(respond=respond)

    respond.assert_awaited_once()
    assert log == ["consume", "forget"]


# --- an answer to a closed approval --------------------------------------------


@pytest.mark.parametrize(
    "conflict",
    [
        InteractionResponseConflict(code="execution_terminal", message="closed"),
        IdempotencyKeyReused(),
    ],
)
async def test_an_answer_to_a_closed_approval_is_dropped_and_forgotten(conflict):
    dispatch = _Dispatch(answered=True)

    log = await dispatch.run(respond=AsyncMock(side_effect=conflict))

    assert log == ["consume", "forget"]
    forgotten = dispatch.service.set_pending_choice.await_args.kwargs
    assert forgotten["pending_choice"] is None
    assert forgotten["expected_interaction_id"] == INTERACTION
    dispatch.service.dismiss_approval_choices.assert_not_awaited()


async def test_an_answer_that_could_not_be_stored_is_still_retried():
    dispatch = _Dispatch(answered=True)

    with pytest.raises(RuntimeError):
        await dispatch.run(respond=AsyncMock(side_effect=RuntimeError("database")))

    assert "forget" not in dispatch.log


# --- stop ----------------------------------------------------------------------


async def test_a_stop_forgets_the_approval_and_is_never_read_by_the_agent():
    dispatch = _Dispatch(text="!stop", capabilities=_stops())

    assert await dispatch.run() == ["cancel", "close", "forget", "consume", "message"]
    posted = dispatch.adapter.post_message.await_args.kwargs["content"]
    assert [part["text"] for part in posted] == ["Stopping the current run."]


async def test_a_retried_stop_leaves_the_approval_of_a_newer_run_alone():
    dispatch = _Dispatch(text="!stop", capabilities=_stops())
    pending = dispatch.resolution.thread.data.pending_choice
    pending.posted_at = dispatch.event.created_at + timedelta(seconds=1)

    assert await dispatch.run() == ["cancel", "close", "consume", "message"]


async def test_a_retried_stop_arrived_when_the_first_one_did():
    """The cancel and its bookkeeping are separate writes. When the second one
    fails, the arrival time keeps the retry away from the run that came after."""
    dispatch = _Dispatch(text="!stop", capabilities=_stops())
    dispatch.service.mark_event_consumed.side_effect = RuntimeError("database")

    for _ in range(2):
        with pytest.raises(RuntimeError):
            await dispatch.run()

    arrived = [
        call.kwargs["received_at"]
        for call in dispatch.commands.cancel_current_turn.await_args_list
    ]
    assert arrived == [dispatch.event.created_at] * 2


async def test_a_stop_that_failed_is_retried():
    dispatch = _Dispatch(text="!stop", capabilities=_stops())
    dispatch.commands.cancel_current_turn.side_effect = RuntimeError("database")

    with pytest.raises(RuntimeError):
        await dispatch.run()

    assert dispatch.log == []


def _admission(*, accepted=True, was_parked=None):
    return CancelAdmission(
        command=MagicMock(),
        execution_id="run",
        accepted=accepted,
        was_parked=was_parked,
    )


@pytest.mark.parametrize(
    "result, texts",
    [
        # The end of the stopped run posts its text, or "Stopped."
        (_admission(), []),
        (_admission(was_parked=True), ["Stopped."]),
        (_admission(accepted=False), ["Stopped."]),
        (None, ["Stopped."]),
    ],
)
async def test_a_platform_that_shows_the_stop_gets_exactly_one_last_message(
    result, texts
):
    dispatch = _Dispatch(text="!stop", capabilities=_stops(stop_shown=True))
    dispatch.commands.cancel_current_turn = AsyncMock(return_value=result)

    await dispatch.run()

    assert [
        part["text"]
        for call in dispatch.adapter.post_message.await_args_list
        for part in call.kwargs["content"]
    ] == texts
    dispatch.service.mark_event_consumed.assert_awaited_once()
