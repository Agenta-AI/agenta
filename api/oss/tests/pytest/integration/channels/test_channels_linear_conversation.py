"""One Linear agent session, from Linear's events to the activities it gets: the
real adapter, dispatcher, service, DAO on Postgres and outbox. Only Linear, the
run and the session services are fakes."""

import json
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import update

from oss.src.core.channels.adapters.registry import ChannelAdapterRegistry
from oss.src.core.channels.dtos import (
    ChannelAgentCreate,
    ChannelAgentData,
    ChannelAgentFlags,
)
from oss.src.core.channels.queue import ChannelQueueDecision
from oss.src.core.channels.service import ChannelsService
from oss.src.core.sessions.commands.service import CancelAdmission
from oss.src.core.sessions.records.service import RecordsService
from oss.src.core.sessions.turns.service import SessionTurnsService
from oss.src.core.workflows.types import WorkflowDetachedStartNeverSent
from oss.src.dbs.postgres.channels.dao import ChannelsDAO
from oss.src.dbs.postgres.channels.dbes import ChannelConnectionDBE
from oss.src.tasks.asyncio.channels.inbox import RECEIVED_LABEL, InboxDispatcher
from oss.src.tasks.asyncio.channels.outbox import ChannelsOutboxWorker
from oss.src.tasks.taskiq.shared.retries import NextTry
from oss.tests.pytest.unit.channels.discord.socket_fakes import FakeLocks
from oss.tests.pytest.unit.channels.linear import fake_linear as f
from oss.tests.pytest.unit.channels.test_channels_outbox_worker import (
    FakeRecordsDAO,
    FakeTurnsDAO,
)
from oss.tests.pytest.utils.sharing import NoopRunAdmission

pytestmark = pytest.mark.integration

THINKING = ("thought", "Thinking…")


class _Session:
    """The Linear agent session, and the Agenta side that runs for it."""

    def __init__(self, scope):
        self.linear = f.FakeLinear()
        self.adapter = f.adapter_for(self.linear)
        self.scope = scope
        self.project = {"project_id": scope["project_id"]}
        self.dao = ChannelsDAO(engine=scope["engine"])
        self.service = ChannelsService(
            channels_dao=self.dao,
            adapter_registry=ChannelAdapterRegistry(adapters={"linear": self.adapter}),
        )
        self.records = FakeRecordsDAO()
        self.waiting = []
        self.runs = []
        self.answers = []
        self.queue = SimpleNamespace(
            admit=AsyncMock(return_value=ChannelQueueDecision.RUN_NOW)
        )
        self.commands = SimpleNamespace(cancel_current_turn=AsyncMock())
        self.dispatcher = InboxDispatcher(
            channels_service=self.service,
            run_admission=NoopRunAdmission(),
            invoke_fn=self._run,
            respond_interaction_fn=self._respond,
            commands_service=self.commands,
            session_queue=self.queue,
        )
        self.outbox = ChannelsOutboxWorker(
            channels_service=self.service,
            turns_service=SessionTurnsService(turns_dao=FakeTurnsDAO()),
            records_service=RecordsService(self.records),
            interactions_service=SimpleNamespace(
                fetch_turn_interactions=AsyncMock(side_effect=self._waiting)
            ),
        )

    async def _run(self, *, turn_id, turn_input, **_):
        self.turn_input = turn_input
        self.runs.append((turn_id, json.dumps(turn_input, default=str)))

    async def _respond(self, *, interaction_id, answer, **_):
        self.answers.append((str(interaction_id), answer["approved"]))
        return True

    async def _waiting(self, **_):
        return self.waiting

    async def connect(self, references=None):
        connection_id = self.scope["connection_id"]
        async with self.dao.engine.session() as session:
            await session.execute(
                update(ChannelConnectionDBE)
                .where(ChannelConnectionDBE.id == connection_id)
                .values(channel="linear", data=f.connection().data)
            )
            await session.commit()
        await self.dao.create_agent(
            **self.project,
            user_id=self.scope["user_id"],
            agent=ChannelAgentCreate(
                connection_id=connection_id,
                slug="triage",
                data=ChannelAgentData(
                    references=references
                    or {"workflow_revision": {"id": str(uuid.uuid4())}}
                ),
                flags=ChannelAgentFlags(is_default=True),
            ),
        )
        return self

    async def receive(self, body, **attempt):
        """What the ingress does with a signed event. `attempt`: the arguments of the
        queue's task for one try."""
        event = await self.adapter.parse_event(body=json.dumps(body).encode())
        await self.service.record_and_enqueue_inbox_event(
            **self.project,
            connection_id=self.scope["connection_id"],
            channel="linear",
            inbound=event,
        )
        await self.dispatcher.dispatch(
            **self.project,
            connection_id=self.scope["connection_id"],
            channel="linear",
            external_id=event.external_id,
            **attempt,
        )

    async def mention(self, **attempt):
        await self.receive(f.payload("mention"), **attempt)
        [self.thread] = await self.dao.query_threads(**self.project)

    async def prompt(
        self, text, *, signal=None, written_at=None, session_id=None, **attempt
    ):
        body = f.payload("follow_up")
        body["agentSession"]["id"] = (
            session_id or f.payload("mention")["agentSession"]["id"]
        )
        body["agentActivity"] |= {
            "id": str(uuid.uuid4()),
            "createdAt": (written_at or datetime.now(timezone.utc)).isoformat(),
            "signal": signal,
            "content": {"type": "prompt", "body": text},
        }
        await self.receive(body, **attempt)
        return body

    async def _turn_event(self, kind, turn_id):
        await self.outbox.handle_turn_event(
            **self.project,
            session_id=self.thread.session_id,
            turn_id=turn_id,
            kind=kind,
        )

    async def start(self, turn_id):
        await self._turn_event("turn_started", turn_id)
        await self.outbox.stop_progress(turn_id)

    async def end(self, turn_id, *records):
        for record_type, attributes in records:
            self.records.seed(
                session_id=self.thread.session_id,
                turn_id=turn_id,
                record_type=record_type,
                attributes=attributes,
            )
        await self._turn_event("turn_ended", turn_id)

    async def ask(self, turn_id, interaction_id=None):
        interaction_id = interaction_id or str(uuid.uuid4())
        self.waiting = [
            SimpleNamespace(
                id=interaction_id,
                token=turn_id,
                status="pending",
                kind="user_approval",
            )
        ]
        await self.end(
            turn_id,
            (
                "interaction_request",
                {"id": turn_id, "payload": {"toolCall": {"name": "create_issue"}}},
            ),
            ("done", {"stopReason": "paused"}),
        )
        return interaction_id

    def shown(self):
        """The activities since the last call, as (type, text)."""
        activities, self.linear.activities = self.linear.activities, []
        return [
            (a["content"]["type"], a["content"]["body"].split("\n")[0])
            for a in activities
        ]


@pytest.fixture
async def session(channels_scope, monkeypatch):
    FakeLocks().install(monkeypatch)
    session = await _Session(channels_scope).connect()
    session.service.inbox_dispatch_task = SimpleNamespace(kiq=AsyncMock())
    return session


async def test_a_mention_shows_thinking_then_the_answer(session):
    await session.mention()

    [(turn_id, turn_input)] = session.runs
    assert "why does this fail?" in turn_input
    assert "From Sam Example (Linear id " in turn_input
    assert session.turn_input.display_content == (
        "ENG-12 Fix the login error\n@triagehelper why does this fail?"
    )
    # Before any event of the run, so a slow start is never silent.
    assert session.shown() == [THINKING]

    await session.start(turn_id)
    await session.end(
        turn_id, ("message", {"text": "Fixed."}), ("done", {"stopReason": "end_turn"})
    )
    assert session.shown() == [THINKING, ("response", "Fixed.")]


async def test_a_repeated_event_runs_once(session):
    await session.mention()
    await session.receive(f.payload("mention"))

    assert len(session.runs) == 1


async def test_a_start_that_is_tried_again_shows_thinking_once(session):
    session.dispatcher._invoke_fn = AsyncMock(
        side_effect=[WorkflowDetachedStartNeverSent(), None]
    )
    retries = SimpleNamespace(add=AsyncMock())
    next_try = NextTry(retries=retries)

    await session.mention(next_try=next_try)
    retries.add.assert_awaited_once_with(labels={RECEIVED_LABEL: "true"})
    assert session.shown() == [THINKING]

    await session.mention(is_retry=True, is_received=True)
    assert session.dispatcher._invoke_fn.await_count == 2
    assert session.shown() == []


@pytest.mark.parametrize("stopped", ["between two tries", "during a try"])
async def test_a_stop_ends_the_tries_of_an_earlier_message(session, stopped):
    async def start(**_):
        if stopped == "during a try":
            await session.prompt("stop", signal="stop")
        raise WorkflowDetachedStartNeverSent()

    session.dispatcher._invoke_fn = AsyncMock(side_effect=start)
    session.commands.cancel_current_turn.return_value = None
    next_try = NextTry(retries=SimpleNamespace(add=AsyncMock()))
    await session.mention(next_try=next_try)
    assert next_try.is_stored
    if stopped == "between two tries":
        await session.prompt("stop", signal="stop")
    assert session.shown() == [THINKING, ("response", "Stopped.")]

    await session.mention(is_retry=True, is_received=True)
    assert session.dispatcher._invoke_fn.await_count == 1
    assert session.shown() == []


@pytest.mark.parametrize("stop", ["earlier", "failed", "in another conversation"])
async def test_any_other_stop_leaves_the_next_try(session, stop):
    session.commands.cancel_current_turn.return_value = None
    if stop == "earlier":
        await session.mention()
        await session.prompt("stop", signal="stop")
    session.dispatcher._invoke_fn = AsyncMock(
        side_effect=[WorkflowDetachedStartNeverSent(), None]
    )
    message = await session.prompt(
        "and now?", next_try=NextTry(retries=SimpleNamespace(add=AsyncMock()))
    )
    if stop == "failed":
        session.commands.cancel_current_turn.side_effect = RuntimeError("no database")
        with pytest.raises(RuntimeError):
            await session.prompt("stop", signal="stop")
    if stop == "in another conversation":
        await session.prompt("stop", signal="stop", session_id=str(uuid.uuid4()))

    await session.receive(message, is_retry=True, is_received=True)
    assert session.dispatcher._invoke_fn.await_count == 2


async def test_a_follow_up_continues_the_same_conversation(session):
    await session.mention()
    await session.prompt("and now?")

    assert len(session.runs) == 2
    assert len(await session.dao.query_threads(**session.project)) == 1


async def test_a_message_that_waits_in_the_queue_shows_nothing(session):
    await session.mention()
    session.shown()
    session.queue.admit.return_value = ChannelQueueDecision.QUEUED

    await session.prompt("one more thing")

    assert session.shown() == []


async def test_the_chosen_word_answers_the_open_request_once(session):
    await session.mention()
    [(turn_id, _)] = session.runs
    await session.start(turn_id)
    interaction_id = await session.ask(turn_id)
    assert session.shown() == [
        THINKING,
        THINKING,
        ("elicitation", "**Approval needed: Create issue**"),
    ]

    await session.prompt("Approve")

    assert session.answers == [(interaction_id, True)]
    assert session.shown() == [THINKING]
    assert len(session.runs) == 1

    await session.end(
        "continued",
        ("message", {"text": "Created."}),
        ("done", {"stopReason": "end_turn"}),
    )
    assert session.shown() == [("response", "Created.")]


async def test_an_old_answer_does_not_approve_the_next_request(session):
    await session.mention()
    [(turn_id, _)] = session.runs
    first = await session.ask(turn_id)
    written_at = datetime.now(timezone.utc)
    await session.prompt("Approve")
    second = await session.ask("continued")
    session.shown()

    await session.prompt("Approve", written_at=written_at)
    assert session.answers == [(first, True)]
    assert session.shown() == []

    await session.prompt("Deny")
    assert session.answers == [(first, True), (second, False)]


async def test_free_text_leaves_the_request_open(session):
    await session.mention()
    [(turn_id, _)] = session.runs
    interaction_id = await session.ask(turn_id)
    session.shown()
    session.queue.admit.return_value = ChannelQueueDecision.QUEUED

    await session.prompt("why do you need this?")
    assert (session.answers, session.shown()) == ([], [])

    await session.prompt("Approve")
    assert session.answers == [(interaction_id, True)]


async def test_a_stop_during_a_request_ends_the_session_and_closes_it(session):
    await session.mention()
    [(turn_id, _)] = session.runs
    await session.ask(turn_id)
    session.shown()
    session.commands.cancel_current_turn.return_value = CancelAdmission(
        command=None, execution_id=turn_id, accepted=True, was_parked=True
    )

    await session.prompt("stop", signal="stop")
    assert session.shown() == [("response", "Stopped.")]

    # The run's own end event finds the question closed, and posts nothing more.
    session.waiting = []
    await session.end(turn_id)
    assert session.shown() == []
    session.queue.admit.return_value = ChannelQueueDecision.RUN_NOW
    await session.prompt("Approve")
    assert session.answers == []


async def test_a_stop_during_a_run_gets_one_last_message_from_the_run(session):
    await session.mention()
    [(turn_id, _)] = session.runs
    await session.start(turn_id)
    session.shown()
    session.commands.cancel_current_turn.return_value = CancelAdmission(
        command=None, execution_id=turn_id, accepted=True
    )

    await session.prompt("stop", signal="stop")
    assert session.shown() == []

    await session.end(turn_id, ("done", {"stopReason": "cancelled"}))
    assert session.shown() == [("response", "Stopped.")]


async def test_a_failed_run_is_an_error(session):
    await session.mention()
    [(turn_id, _)] = session.runs
    session.shown()

    await session.end(turn_id, ("message", {"text": "Let me check."}), ("error", {}))

    assert session.shown() == [("error", "Let me check.")]


async def test_a_deleted_app_turns_the_connection_off(session):
    await session.mention()
    [(turn_id, _)] = session.runs
    session.linear.valid = set()
    session.linear.token_error = {"error": "invalid_client"}

    await session.end(turn_id, ("message", {"text": "Fixed."}), ("done", {}))

    connection = await session.dao.fetch_connection(
        **session.project, connection_id=session.scope["connection_id"]
    )
    assert connection.flags.is_active is False


async def test_a_lost_answer_never_reaches_a_request_that_came_later(session):
    """Linear can deliver again after a minute, an hour or six hours."""
    await session.mention()
    [(turn_id, _)] = session.runs
    await session.ask(turn_id)

    await session.prompt(
        "Approve", written_at=datetime.now(timezone.utc) - timedelta(hours=6)
    )

    assert session.answers == []
