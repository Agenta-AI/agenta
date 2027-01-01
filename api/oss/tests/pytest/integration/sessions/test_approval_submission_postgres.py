"""An accepted approval is one durable submission, whatever happens to its delivery."""

from unittest.mock import AsyncMock

import pytest
from sqlalchemy import text

import oss.src.core.access.service as access_module
from oss.src.core.sessions.commands.delivery import deliver_continue_interaction
from oss.src.core.sessions.commands.dtos import (
    SessionCommandOutcome,
    SessionCommandState,
)
from oss.src.core.sessions.executions.dtos import SessionExecutionState
from oss.src.dbs.postgres.sessions.commands.dao import SessionCommandsDAO
from oss.src.dbs.postgres.sessions.executions.dao import SessionExecutionsDAO
from oss.tests.pytest.integration.sessions.test_refused_continuations_postgres import (  # noqa: F401
    _fresh_engine_per_test,
    _interaction,
    _service_with,
)
from oss.tests.pytest.utils.principals import (
    DenyingAccessService,
    any_approval,
    make_envelope,
    register_allowing_access_service,
)
from unit.sessions.test_session_commands_dao import command_scope  # noqa: F401

pytestmark = pytest.mark.integration


async def test_approval_keeps_one_submission_until_its_authority_is_revoked(
    command_scope,  # noqa: F811
    monkeypatch,
):
    project_id = command_scope["project_id"]
    session_id = command_scope["session_id"]
    engine = command_scope["engine"]
    commands = SessionCommandsDAO(engine=engine)
    register_allowing_access_service(monkeypatch)
    dispatcher = AsyncMock()
    dispatcher.respond_many.side_effect = TimeoutError("acknowledgment lost")
    service = _service_with(
        command_scope,
        continue_input=None,
        continue_interaction=lambda command: deliver_continue_interaction(
            command=command, interactions_dispatcher=dispatcher
        ),
    )
    asked = make_envelope(run_id="turn-A", project_id=project_id)
    approval = any_approval()
    interaction_id = await _interaction(command_scope, envelope=asked, token="submit")

    async def answer():
        return await service.respond_interaction(
            project_id=project_id,
            user_id=command_scope["user_id"],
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

    denying = DenyingAccessService()
    monkeypatch.setattr(access_module, "_access_service", denying)
    receipt = await service._deliver(await stored_command())

    assert receipt.status == "refused"
    # The check is on the run that asked, not on the person who approved it.
    checked = denying.required[0]["envelope"]
    assert checked.authority == asked.authority
    assert checked.approved_by == approval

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
