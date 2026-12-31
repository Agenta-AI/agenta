"""When a chat message is tried again, and when it is not.

The real worker, dispatcher and service run each try. The queue is a list and the inbox is
`InMemoryChannels`; `integration/channels/test_channels_dao_triggers.py` pins its claim
rules against Postgres.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from sqlalchemy.exc import OperationalError

from oss.src.core.channels.dtos import (
    CHANNEL_TRIGGER_NEVER_SENT,
    ChannelTriggerState,
)
from oss.src.core.channels.types import ChannelConnectionNotFound
from oss.src.core.workflows.types import (
    WorkflowDetachedStartFailed,
    WorkflowDetachedStartNeverSent,
    WorkflowDetachedStartRejected,
)
from oss.src.tasks.asyncio.channels.inbox import InboxDispatcher
from oss.src.tasks.taskiq.channels.inbox_worker import ChannelsInboxWorker
from oss.src.tasks.taskiq.shared.retries import RETRY_COUNT_LABEL, TaskRetries
from oss.tests.pytest.utils.sharing import NoopRunAdmission

from .turn_harness import LOCATOR, InMemoryChannels, texts, waits_for_next_try


NOT_SENT = WorkflowDetachedStartNeverSent("connection refused")
DATABASE_DOWN = OperationalError("SELECT 1", {}, OSError("connection refused"))


class _Broker:
    def task(self, **_kwargs):
        return lambda function: function

    def add_event_handler(self, *_args):
        pass


class _Chat:
    def __init__(self, monkeypatch, *, start):
        self.channels = InMemoryChannels()
        self.dao = self.channels.dao
        self.queue = []
        self.notices = []
        self.start = AsyncMock(side_effect=start)
        self.dispatcher = InboxDispatcher(
            run_admission=NoopRunAdmission(),
            channels_service=self.channels.service,
            invoke_fn=self.start,
        )
        self.dispatcher._invoking_identity = AsyncMock(return_value=(None, "U1"))

        async def notify(**kwargs):
            self.notices.append(kwargs["render"])

        async def add(_retries, **entry):
            self.queue.append(entry)

        self.dispatcher._notify_not_started = notify
        monkeypatch.setattr(TaskRetries, "add", add)
        self.worker = ChannelsInboxWorker(broker=_Broker(), dispatcher=self.dispatcher)

    async def send(self, text):
        """A message arrives and its first try runs."""
        event = self.channels.store(text, addressed=True)
        await self.deliver(event.external_id)
        return event

    async def deliver(self, external_id, retry_count=0, labels=None):
        await self.worker.dispatch_inbox_event(
            project_id=str(self.channels.project_id),
            connection_id=str(self.channels.connection.id),
            channel="agenta",
            external_id=external_id,
            context=SimpleNamespace(
                message=SimpleNamespace(
                    labels={**(labels or {}), RETRY_COUNT_LABEL: retry_count}
                )
            ),
        )

    async def next_try(self):
        entry = self.queue.pop(0)
        await self.deliver(
            entry["kwargs"]["external_id"], entry["retry_count"], entry["labels"]
        )

    async def finish(self):
        while self.queue:
            await self.next_try()

    @property
    def received(self):
        """What each start gave to the agent."""
        return [
            texts(call.kwargs["turn_input"].content)
            for call in self.start.await_args_list
        ]


async def test_a_start_that_never_left_is_tried_again(monkeypatch):
    chat = _Chat(monkeypatch, start=[NOT_SENT, "turn"])

    await chat.send("hello")
    assert waits_for_next_try(chat.channels.triggers[0])
    assert chat.notices == []
    [entry] = chat.queue
    assert entry["delay"] == 5

    await chat.next_try()

    assert chat.received == [["hello"], ["hello"]]
    [trigger] = chat.channels.triggers
    assert trigger.state is ChannelTriggerState.SETTLED
    assert chat.notices == []


async def test_the_message_that_it_arrived_is_posted_once(monkeypatch):
    chat = _Chat(monkeypatch, start=[NOT_SENT, NOT_SENT, "turn"])
    chat.dispatcher._post_received = AsyncMock()

    await chat.send("hello")
    await chat.finish()

    assert chat.start.await_count == 3
    chat.dispatcher._post_received.assert_awaited_once()


async def test_that_it_arrived_is_posted_by_the_first_try_that_gets_there(monkeypatch):
    chat = _Chat(monkeypatch, start=["turn"])
    chat.dispatcher._post_received = AsyncMock()
    record = chat.dao.record_inbox_trigger
    chat.dao.record_inbox_trigger = AsyncMock(side_effect=DATABASE_DOWN)

    await chat.send("hello")
    chat.dispatcher._post_received.assert_not_awaited()
    chat.dao.record_inbox_trigger = record
    await chat.finish()

    chat.start.assert_awaited_once()
    chat.dispatcher._post_received.assert_awaited_once()


async def test_the_person_hears_once_after_the_last_try(monkeypatch):
    chat = _Chat(monkeypatch, start=[NOT_SENT] * 10)
    waits = []

    await chat.send("hello")
    while chat.queue:
        waits.append(chat.queue[0]["delay"])
        assert chat.notices == []
        await chat.next_try()

    assert waits == [5, 15, 40]
    assert chat.start.await_count == 4
    assert len(chat.notices) == 1
    [trigger] = chat.channels.triggers
    assert trigger.state is ChannelTriggerState.FAILED
    assert trigger.status.code == CHANNEL_TRIGGER_NEVER_SENT


@pytest.mark.parametrize(
    "failure",
    [
        WorkflowDetachedStartFailed("the answer was lost"),
        httpx.ReadTimeout("timed out"),
        WorkflowDetachedStartRejected("HTTP 422"),
    ],
)
async def test_a_start_that_may_have_left_is_not_tried_again(monkeypatch, failure):
    chat = _Chat(monkeypatch, start=[failure, "turn"])

    event = await chat.send("hello")
    await chat.finish()
    await chat.deliver(event.external_id)

    assert chat.start.await_count == 1
    assert len(chat.notices) == 1


@pytest.mark.parametrize(
    "step", ["query_inbox_events", "fetch_connection", "record_inbox_trigger"]
)
async def test_a_database_failure_before_the_claim_is_tried_again(monkeypatch, step):
    chat = _Chat(monkeypatch, start=["turn"])
    broken = getattr(chat.dao, step)
    works, broken.side_effect = broken.side_effect, DATABASE_DOWN

    await chat.send("hello")
    assert chat.channels.triggers == []
    broken.side_effect = works
    await chat.next_try()

    assert chat.received == [["hello"]]
    assert chat.channels.triggers[0].state is ChannelTriggerState.SETTLED


async def test_a_database_failure_after_the_start_never_starts_the_agent_again(
    monkeypatch,
):
    chat = _Chat(monkeypatch, start=["turn", "turn"])
    chat.dao.transition_inbox_trigger.side_effect = DATABASE_DOWN

    await chat.send("hello")
    await chat.finish()

    assert chat.start.await_count == 1


async def test_a_newer_message_does_not_carry_the_one_that_waits(monkeypatch):
    chat = _Chat(monkeypatch, start=[NOT_SENT, "turn", "turn"])

    await chat.send("first")
    await chat.send("second")
    await chat.finish()

    assert chat.received == [["first"], ["second"], ["first"]]


async def test_a_message_that_a_newer_one_carried_is_not_sent_again(monkeypatch):
    chat = _Chat(monkeypatch, start=["turn", "turn"])
    claim = chat.dao.record_inbox_trigger
    works, claim.side_effect = claim.side_effect, DATABASE_DOWN

    # It joined the chat, but its own turn was never recorded.
    await chat.send("first")
    claim.side_effect = works
    await chat.send("second")
    await chat.finish()

    assert chat.received == [["first", "second"]]


async def test_a_deleted_connection_stops_the_tries(monkeypatch):
    chat = _Chat(monkeypatch, start=[NOT_SENT, "turn"])

    await chat.send("hello")
    chat.channels.service.fetch_connection = AsyncMock(return_value=None)
    with pytest.raises(ChannelConnectionNotFound):
        await chat.next_try()

    assert chat.queue == []
    assert chat.start.await_count == 1
    [trigger] = chat.channels.triggers
    assert trigger.state is ChannelTriggerState.FAILED
    assert trigger.status.code == CHANNEL_TRIGGER_NEVER_SENT


async def test_a_started_message_does_not_follow_into_a_new_conversation(monkeypatch):
    chat = _Chat(monkeypatch, start=["turn", "turn"])
    settle = chat.dao.transition_inbox_trigger
    works, settle.side_effect = settle.side_effect, DATABASE_DOWN

    await chat.send("hello")
    settle.side_effect = works
    chat.channels.restart()
    await chat.finish()

    assert chat.start.await_count == 1


async def test_a_waiting_message_does_not_follow_into_a_new_conversation(monkeypatch):
    chat = _Chat(monkeypatch, start=[NOT_SENT, "turn"])

    await chat.send("hello")
    chat.channels.restart()
    await chat.finish()

    assert chat.start.await_count == 1
    assert chat.channels.triggers[0].state is ChannelTriggerState.FAILED


async def test_a_carried_message_does_not_follow_into_a_new_conversation(monkeypatch):
    chat = _Chat(monkeypatch, start=["turn", "turn"])
    claim = chat.dao.record_inbox_trigger
    works, claim.side_effect = claim.side_effect, DATABASE_DOWN

    await chat.send("first")
    claim.side_effect = works
    await chat.send("second")
    chat.channels.restart()
    await chat.finish()

    assert chat.received == [["first", "second"]]


@pytest.mark.parametrize(
    "thread, starts", [(LOCATOR, 1), ({**LOCATOR, "thread_ts": "2000.2"}, 2)]
)
async def test_a_stop_ends_only_the_tries_of_its_own_thread(
    monkeypatch, thread, starts
):
    chat = _Chat(monkeypatch, start=[NOT_SENT, "turn"])
    chat.channels.adapter._capabilities["commands"].append("stop")

    await chat.send("hello")
    # The same channel. The stop was carried out.
    stop = chat.channels.store("!stop")
    stop.data.external_locator = thread
    stop.space_id = chat.channels.space.id
    stop.flags.is_consumed = True
    await chat.finish()

    assert chat.start.await_count == starts


@pytest.mark.parametrize("fails_in", ["before", "inside"])
async def test_a_command_is_never_repeated(monkeypatch, fails_in):
    chat = _Chat(monkeypatch, start=[])
    run = AsyncMock(side_effect=DATABASE_DOWN)
    chat.dispatcher._dispatch_command = run
    monkeypatch.setattr(
        "oss.src.tasks.asyncio.channels.inbox.parse_command",
        lambda **_kwargs: SimpleNamespace(command="stop", args=None),
    )
    connection = chat.dao.fetch_connection
    works = connection.side_effect
    if fails_in == "before":
        connection.side_effect = DATABASE_DOWN

    await chat.send("!stop")
    connection.side_effect = works
    await chat.finish()

    assert run.await_count == (0 if fails_in == "before" else 1)
    assert chat.start.await_count == 0


async def test_a_late_answer_does_not_reach_a_newer_card(monkeypatch):
    chat = _Chat(monkeypatch, start=["turn"])
    answer = AsyncMock()
    chat.dispatcher._answer_interaction = answer
    resolve = chat.channels.service.resolve_or_refuse
    chat.channels.service.resolve_or_refuse = AsyncMock(side_effect=DATABASE_DOWN)

    await chat.send("approve")

    async def answers_a_card(**kwargs):
        routing = await resolve(**kwargs)
        routing.resolution.answered_interaction_id = str(uuid4())
        return routing

    chat.channels.service.resolve_or_refuse = answers_a_card
    await chat.finish()

    answer.assert_not_awaited()
    assert chat.start.await_count == 0
