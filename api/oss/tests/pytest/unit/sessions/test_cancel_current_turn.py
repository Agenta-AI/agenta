"""A stop from a chat, which knows no execution id.

The real commands service, over a real Postgres and a fake Redis: which turn the
stop reaches, and what the session accepts after it.
"""

import asyncio
import json
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pytest
from sqlalchemy import text

from oss.src.dbs.redis.sessions.coordination import RedisSessionCoordination
from oss.src.core.access.principals import envelope_to_json
from oss.src.core.sessions.commands import service as commands_service
from oss.src.core.sessions.commands.service import SessionCommandsService
from oss.src.core.sessions.commands.types import InteractionResponseConflict
from oss.src.core.sessions.executions.dtos import SessionExecutionState
from oss.src.core.sessions.inputs.service import SessionInputsService
from oss.src.core.sessions.interactions.dtos import SessionInteractionStatus
from oss.src.core.sessions.interactions.service import SessionInteractionsService
from oss.src.core.sessions.streams.service import SessionStreamsService
from oss.src.dbs.postgres.sessions.commands.dao import SessionCommandsDAO
from oss.src.dbs.postgres.sessions.executions.dao import SessionExecutionsDAO
from oss.src.dbs.postgres.sessions.inputs.dao import SessionInputsDAO
from oss.src.dbs.postgres.sessions.interactions.dao import SessionInteractionsDAO
from oss.src.dbs.postgres.sessions.streams.dao import SessionStreamsDAO
from oss.src.dbs.redis.sessions.locks import acquire_alive, acquire_running
from oss.src.dbs.redis.shared.engine import LockEngine
from oss.tests.pytest.utils.principals import any_approval, make_envelope

from unit.sessions.test_project_scoped_locks import _FakeRedis
from unit.sessions.test_session_commands_dao import (  # noqa: F401
    _fresh_engine_per_test,
    _insert_pending_interaction,
    _UnreachableDelivery,
    command_scope,
)

pytestmark = pytest.mark.integration


def _now():
    return datetime.now(timezone.utc)


class _Session:
    """One session whose last turn is `turn-A`."""

    def __init__(self, scope, lock) -> None:
        engine = scope["engine"]
        self.ids = {
            "project_id": scope["project_id"],
            "session_id": scope["session_id"],
        }
        self.user_id = scope["user_id"]
        self.engine = engine
        self.lock = lock
        self.lock_ids = {**self.ids, "project_id": str(scope["project_id"])}
        self.interactions = SessionInteractionsDAO(engine=engine)
        self.executions = SessionExecutionsDAO(engine=engine)
        streams = SessionStreamsService(
            streams_dao=SessionStreamsDAO(engine=engine),
            coordination=RedisSessionCoordination(lock),
        )
        self.commands = SessionCommandsService(
            commands_dao=SessionCommandsDAO(engine=engine),
            streams_service=streams,
            interactions_service=SessionInteractionsService(
                interactions_dao=self.interactions
            ),
            coordination=RedisSessionCoordination(lock),
            delivery=_UnreachableDelivery(),
            executions_dao=self.executions,
        )
        self.inputs = SessionInputsService(
            inputs_dao=SessionInputsDAO(engine=engine),
            streams_service=streams,
            executions_dao=self.executions,
            interactions_dao=self.interactions,
        )

    async def stop(self, received_at=None):
        return await self.commands.cancel_current_turn(
            user_id=self.user_id, received_at=received_at or _now(), **self.ids
        )

    async def start_turn(self, turn_id):
        """A later turn takes the session."""
        await acquire_alive(self.lock, turn_id=turn_id, **self.lock_ids)
        await acquire_running(self.lock, turn_id=turn_id, **self.lock_ids)
        async with self.engine.session() as db:
            await db.execute(
                text(
                    "UPDATE session_streams SET turn_id = :turn_id, "
                    "turn_started_at = now() WHERE project_id = :project_id "
                    "AND session_id = :session_id"
                ),
                {**self.ids, "turn_id": turn_id},
            )

    async def approve(self, interaction_id):
        return await self.commands.respond_interaction(
            project_id=self.ids["project_id"],
            user_id=self.user_id,
            interaction_id=interaction_id,
            answer={"approved": True},
            expected_execution_id=None,
            idempotency_key=f"channels:{interaction_id}",
            approved_by=any_approval(),
        )

    async def next_message(self) -> str:
        """`execute` starts a turn now; `pending` waits in the queue."""
        admission = await self.inputs.admit(
            user_id=self.user_id,
            content={"inputs": "next"},
            policy="queue",
            idempotency_key=str(uuid.uuid4()),
            envelope=make_envelope(run_id=str(uuid.uuid4())),
            **self.ids,
        )
        return admission.action

    async def status(self, interaction_id):
        row = await self.interactions.fetch_interaction(
            project_id=self.ids["project_id"], interaction_id=interaction_id
        )
        return row.status

    async def outcome(self, execution_id):
        execution = await self.executions.fetch_execution(
            execution_id=execution_id, **self.ids
        )
        return execution.state, execution.terminal_outcome


@pytest.fixture
async def session(command_scope):  # noqa: F811
    lock = LockEngine()
    with patch.object(lock, "_client", return_value=_FakeRedis()):
        yield _Session(command_scope, lock)


async def test_a_stop_cancels_the_turn_that_waits_for_an_approval(
    session,
    command_scope,  # noqa: F811
):
    approval = await _insert_pending_interaction(command_scope, token="gate")
    await acquire_alive(session.lock, turn_id="turn-A", **session.lock_ids)

    admission = await session.stop()

    assert admission.accepted and admission.execution_id == "turn-A"
    assert admission.was_parked
    assert await session.status(approval) == SessionInteractionStatus.cancelled
    with pytest.raises(InteractionResponseConflict):
        await session.approve(approval)


async def test_a_stop_ends_a_wait_whose_lock_the_watchdog_released(
    session,
    command_scope,  # noqa: F811
):
    approval = await _insert_pending_interaction(command_scope, token="old-gate")
    assert await session.next_message() == "pending"  # the open approval owns the queue

    assert await session.stop() is None

    assert await session.status(approval) == SessionInteractionStatus.cancelled
    assert await session.outcome("turn-A") == (
        SessionExecutionState.terminal,
        "stopped",
    )
    # the channel and Agenta both ask this admission before they start a turn
    assert await session.next_message() == "execute"
    with pytest.raises(InteractionResponseConflict):
        await session.approve(approval)


async def test_a_retried_stop_finishes_a_wait_that_was_only_settled(
    session,
    command_scope,  # noqa: F811
):
    approval = await _insert_pending_interaction(command_scope, token="half-gate")
    await session.commands.settle_execution_killed(execution_id="turn-A", **session.ids)

    await session.stop()

    assert await session.status(approval) == SessionInteractionStatus.cancelled


async def test_a_stop_after_the_answer_cancels_the_continued_run(
    session,
    command_scope,  # noqa: F811
):
    approval = await _insert_pending_interaction(command_scope, token="answered")
    continued = await session.approve(approval)
    await session.start_turn(continued.execution_id)

    admission = await session.stop()

    assert admission.accepted and not admission.was_parked
    assert admission.execution_id == continued.execution_id
    assert await session.status(approval) == SessionInteractionStatus.responded


@pytest.mark.parametrize("lock_released", [False, True])
@pytest.mark.parametrize("next_turn_waits", [False, True])
async def test_a_stop_never_reaches_a_turn_that_started_after_it_arrived(
    session,
    command_scope,  # noqa: F811
    lock_released,
    next_turn_waits,
):
    """A retry, or a stop whose reads were slow, meets the next turn."""
    await _insert_pending_interaction(command_scope, token="first")
    if not lock_released:
        await acquire_alive(session.lock, turn_id="turn-A", **session.lock_ids)
    arrived = _now()
    await session.stop(arrived)
    await session.start_turn("turn-B")
    approval = None
    if next_turn_waits:
        approval = await _insert_pending_interaction(command_scope, token="second")
        async with session.engine.session() as db:
            await db.execute(
                text(
                    "UPDATE session_interactions SET turn_id = 'turn-B' WHERE id = :id"
                ),
                {"id": approval},
            )

    retried = await session.stop(arrived)

    assert retried is None or not retried.accepted
    if approval:
        assert await session.status(approval) == SessionInteractionStatus.pending
    assert (await session.stop()).execution_id == "turn-B"


async def test_a_stop_never_marks_a_turn_whose_start_is_not_stored_yet(
    session, monkeypatch
):
    """The turn holds the lock, and its row still names the one before."""
    monkeypatch.setattr(commands_service, "_START_TIME_WAIT_SECONDS", 0)
    arrived = _now()
    await acquire_alive(session.lock, turn_id="turn-B", **session.lock_ids)
    await acquire_running(session.lock, turn_id="turn-B", **session.lock_ids)

    admission = await session.stop(arrived)

    assert not admission.accepted and admission.execution_id is None


async def test_a_stop_waits_for_the_start_time_of_the_turn_it_means(session):
    await acquire_alive(session.lock, turn_id="turn-B", **session.lock_ids)
    await acquire_running(session.lock, turn_id="turn-B", **session.lock_ids)
    started = _now()
    stop = asyncio.create_task(session.stop(started + timedelta(seconds=1)))
    await asyncio.sleep(0.1)
    await session.start_turn("turn-B")

    admission = await stop

    assert admission.accepted and admission.execution_id == "turn-B"


async def test_a_stop_with_nothing_to_stop_is_not_an_error(session):
    admission = await session.stop()

    assert not admission.accepted


async def test_a_stop_ends_a_form_like_an_approval(session, command_scope):  # noqa: F811
    form = uuid.uuid4()
    async with session.engine.session() as db:
        await db.execute(
            text(
                "INSERT INTO session_interactions (project_id, id, session_id, "
                "turn_id, token, kind, status, run_envelope) VALUES (:project_id, "
                ":id, :session_id, 'turn-A', 'form', 'user_input', 'pending', "
                "CAST(:envelope AS jsonb))"
            ),
            {
                **session.ids,
                "id": form,
                "envelope": json.dumps(
                    envelope_to_json(envelope=make_envelope(run_id="turn-A"))
                ),
            },
        )

    await session.stop()

    assert await session.status(form) == SessionInteractionStatus.cancelled


async def test_a_second_answer_continues_nothing(session, command_scope):  # noqa: F811
    """The chat posts its first message only for an answer that continues the run."""
    approval = await _insert_pending_interaction(command_scope, token="twice")

    first = await session.approve(approval)
    same_key = await session.approve(approval)
    in_agenta = await session.commands.respond_interaction(
        project_id=session.ids["project_id"],
        user_id=session.user_id,
        interaction_id=approval,
        answer={"approved": True},
        expected_execution_id=None,
        idempotency_key="another-client",
        approved_by=any_approval(),
    )

    assert first.command is not None and not first.replayed
    assert same_key.replayed
    assert in_agenta.command is None
