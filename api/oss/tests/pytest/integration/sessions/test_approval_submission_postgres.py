"""An accepted approval is one durable submission, whatever happens to its delivery."""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from oss.src.core.access.dtos import PrincipalKind, PrincipalRef, RunApproval
from oss.src.core.memberships.service import get_memberships_service
from oss.src.core.sessions.commands.delivery import deliver_continue_interaction
from oss.src.core.sessions.commands.dtos import (
    SessionCommandOutcome,
    SessionCommandState,
)
from oss.src.core.sessions.executions.dtos import SessionExecutionState
from oss.src.dbs.postgres.sessions.commands.dao import SessionCommandsDAO
from oss.src.dbs.postgres.sessions.executions.dao import SessionExecutionsDAO
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.tests.pytest.integration.sessions.test_refused_continuations_postgres import (  # noqa: F401
    _fresh_engine_per_test,
    _interaction,
    _service_with,
)
from oss.tests.pytest.integration.sharing.test_sharing_query_counts_postgres import (  # noqa: F401
    redis_commands,
    world,
)
from oss.tests.pytest.utils.membership_seed import execute, user_email
from oss.tests.pytest.utils.principals import make_envelope
from sqlalchemy import text

pytestmark = pytest.mark.integration


async def test_approval_keeps_one_submission_until_its_authority_is_revoked(
    world,  # noqa: F811
):
    """Alice's run asks and Bob approves, under the production access service."""
    project_id = world.project_id
    session_id = f"approval-{uuid4().hex[:12]}"
    engine = get_transactions_engine()
    rows = {
        "engine": engine,
        "project_id": project_id,
        "session_id": session_id,
        "user_id": world.bob,
    }
    await execute(
        "INSERT INTO session_streams (id, project_id, session_id, turn_id) "
        "VALUES (:id, :p, :s, 'turn-A')",
        {"id": uuid4(), "p": project_id, "s": session_id},
    )
    commands = SessionCommandsDAO(engine=engine)
    dispatcher = AsyncMock()
    dispatcher.respond_many.side_effect = TimeoutError("acknowledgment lost")
    service = _service_with(
        rows,
        continue_input=None,
        continue_interaction=lambda command: deliver_continue_interaction(
            command=command, interactions_dispatcher=dispatcher
        ),
    )
    asked = make_envelope(
        principal_id=world.alice,
        run_id="turn-A",
        project_id=project_id,
        organization_id=world.organization_id,
    )
    approval = RunApproval(
        principal=PrincipalRef(kind=PrincipalKind.HUMAN, id=world.bob),
        user_id=world.bob,
    )
    interaction_id = await _interaction(rows, envelope=asked, token="submit")

    async def answer():
        return await service.respond_interaction(
            project_id=project_id,
            user_id=world.bob,
            interaction_id=interaction_id,
            answer={"approved": True},
            expected_execution_id="turn-A",
            idempotency_key="answer-submit",
            approved_by=approval,
        )

    async def stored_command():
        return await commands.fetch_command(
            project_id=project_id, command_id=first.command.id
        )

    first = await answer()
    assert first.replayed is False
    assert first.execution_state == SessionExecutionState.recoverable
    assert (await stored_command()).state == SessionCommandState.pending

    duplicate = await answer()
    assert duplicate.replayed is True
    assert duplicate.command.id == first.command.id
    assert duplicate.execution_id == first.execution_id
    # The redelivery repeats the same ids, so the receiver can recognise the same run.
    assert dispatcher.respond_many.await_count == 2
    original, repeated = dispatcher.respond_many.await_args_list
    assert original == repeated
    assert original.kwargs["control_command_id"] == first.command.id
    assert original.kwargs["continuation_execution_id"] == first.execution_id

    # The check is on the run that asked: Bob, who approved it, stays a member.
    removed = await get_memberships_service().remove_member(
        organization_id=world.organization_id, email=await user_email(world.alice)
    )
    assert removed == world.alice
    pending = await stored_command()
    assert pending.run_envelope.authority == asked.authority
    assert pending.run_envelope.approved_by == approval
    receipt = await service._deliver(pending)

    assert receipt.status == "refused"

    replay = await answer()
    assert replay.replayed is True
    assert replay.command.id == first.command.id
    assert dispatcher.respond_many.await_count == 2
    settled = await stored_command()
    assert settled.state == SessionCommandState.obsolete
    assert settled.outcome == SessionCommandOutcome.failed
    execution = await SessionExecutionsDAO(engine=engine).fetch_execution(
        project_id=project_id,
        session_id=session_id,
        execution_id=first.execution_id,
    )
    assert execution.state == SessionExecutionState.terminal
    assert execution.error["code"] == "access_denied"
    assert execution.error["details"]["reason"] == "not_member"

    async with engine.session() as session:
        for table, extra in (
            ("session_commands", ""),
            ("session_executions", " AND parent_execution_id = 'turn-A'"),
        ):
            count = await session.scalar(
                text(
                    f"SELECT count(*) FROM {table} "
                    f"WHERE project_id = :p AND session_id = :s{extra}"
                ),
                {"p": project_id, "s": session_id},
            )
            assert count == 1
