"""Queued work runs under its stored envelope and is rechecked at delivery (F5)."""

from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

import oss.src.core.access.service as access_module
from oss.src.dbs.redis.sessions.coordination import RedisSessionCoordination
from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.types import AccessDenied, MissingEnvelope
from oss.src.core.sessions.commands.delivery import deliver_continue_input
from oss.src.core.sessions.commands.service import SessionCommandsService
from oss.src.core.workflows.types import ParentRunExpired
from oss.src.dbs.http.sessions.control_delivery_direct import DirectControlDelivery
from oss.src.core.sessions.commands.dtos import (
    SessionCommand,
    SessionCommandKind,
    SessionCommandState,
)
from oss.tests.pytest.utils.principals import DenyingAccessService, make_envelope
from oss.src.core.access.dtos import Decision, DecisionReason
from oss.src.core.sharing.types import AdmissionDenied
from oss.tests.pytest.utils.sharing import NoopRunAdmission, RecordingRunAdmission


def _command(envelope):
    return SessionCommand(
        id=uuid4(),
        project_id=uuid4(),
        session_id="s1",
        kind=SessionCommandKind.continue_input,
        target_turn_id="exec-1",
        state=SessionCommandState.pending,
        created_by_id=uuid4(),
        data={"request": {"data": {"inputs": {}}}},
        run_envelope=envelope,
    )


async def test_queued_api_send_keeps_api_key(_allowing_access_service):
    envelope = make_envelope(kind="api_key", origin="api", origin_id="k", sender=None)
    workflows = AsyncMock()
    await deliver_continue_input(
        run_admission=NoopRunAdmission(),
        command=_command(envelope),
        workflows_service=workflows,
    )

    required = _allowing_access_service.required[0]
    assert required["envelope"] == envelope
    assert required["action"] == Permission.RUN_SESSIONS
    kwargs = workflows.invoke_workflow_detached.await_args.kwargs
    assert kwargs["envelope"] == envelope and kwargs["run_id"] == "exec-1"


async def test_a_queued_message_from_a_calling_session_keeps_the_sandbox_warm(
    _allowing_access_service,
):
    """A child's queued message keeps its sandbox warm, as the same message
    dispatched at once does; any other queued input keeps the default."""
    relayed = make_envelope(origin="calling_session", origin_id="calling")
    workflows = AsyncMock()
    await deliver_continue_input(
        run_admission=NoopRunAdmission(),
        command=_command(relayed),
        workflows_service=workflows,
    )
    assert workflows.invoke_workflow_detached.await_args.kwargs["keep_session_warm"]

    other = AsyncMock()
    await deliver_continue_input(
        run_admission=NoopRunAdmission(),
        command=_command(make_envelope()),
        workflows_service=other,
    )
    assert not other.invoke_workflow_detached.await_args.kwargs["keep_session_warm"]


async def test_command_without_envelope_raises_missing_envelope():
    workflows = AsyncMock()
    with pytest.raises(MissingEnvelope):
        await deliver_continue_input(
            run_admission=NoopRunAdmission(),
            command=_command(None),
            workflows_service=workflows,
        )
    workflows.invoke_workflow_detached.assert_not_awaited()


async def test_principal_lost_access_raises_access_denied(monkeypatch):
    monkeypatch.setattr(access_module, "_access_service", DenyingAccessService())
    workflows = AsyncMock()
    with pytest.raises(AccessDenied):
        await deliver_continue_input(
            run_admission=NoopRunAdmission(),
            command=_command(make_envelope()),
            workflows_service=workflows,
        )
    workflows.invoke_workflow_detached.assert_not_awaited()


async def test_queued_input_is_admitted_on_its_session_and_the_admitted_request_runs(
    _allowing_access_service,
):
    """The queued dispatch admits the command's session and the turn's target
    (`admit_request`) right before the invoke, and invokes the same request object
    (the target it resolved stays on it)."""

    envelope = make_envelope()
    admission = RecordingRunAdmission()
    workflows = AsyncMock()
    command = _command(envelope)
    await deliver_continue_input(
        command=command, workflows_service=workflows, run_admission=admission
    )

    assert admission.methods() == ["admit_request"]
    admitted = admission.calls[0][1]
    assert admitted["boundary"] == "queued_dispatch"
    assert admitted["session_id"] == "s1"
    assert admitted["project_id"] == command.project_id
    assert admitted["envelope"] == envelope
    invoked = workflows.invoke_workflow_detached.await_args.kwargs["request"]
    assert invoked is admitted["request"]


async def test_refused_queued_input_raises_admission_denied_and_runs_nothing(
    _allowing_access_service,
):
    """`AdmissionDenied` is an `AccessDenied`: the transport passes it up and
    `_deliver` settles the command (persisted in
    integration/sharing/test_admission_settlement.py)."""

    admission = RecordingRunAdmission(
        refuse=lambda method, kwargs: AdmissionDenied(
            decision=Decision(allowed=False, reason=DecisionReason.RESOURCE_DENIED),
            readable=True,
            boundary=kwargs["boundary"],
        )
    )
    workflows = AsyncMock()
    with pytest.raises(AccessDenied):
        await deliver_continue_input(
            command=_command(make_envelope()),
            workflows_service=workflows,
            run_admission=admission,
        )
    workflows.invoke_workflow_detached.assert_not_awaited()


async def test_expired_parent_settles_queued_child_on_first_delivery():
    command = _command(make_envelope(origin="calling_session", origin_id="parent"))
    commands = AsyncMock()
    commands.record_delivery_attempt.return_value = command
    commands.transaction = MagicMock()
    executions = AsyncMock()
    executions.settle.return_value.won = True
    invoke = AsyncMock(side_effect=ParentRunExpired())
    service = SessionCommandsService(
        commands_dao=commands,
        executions_dao=executions,
        streams_service=None,
        interactions_service=AsyncMock(),
        coordination=RedisSessionCoordination(AsyncMock()),
        delivery=DirectControlDelivery(continue_input=invoke),
    )

    receipt = await service._deliver(command)

    assert receipt.status == "refused"
    invoke.assert_awaited_once_with(command)
    assert commands.settle_command.await_args.kwargs["settle"].outcome == "failed"
    error = executions.set_state.await_args.kwargs["error"]
    assert error["retryable"] is False
    assert error["details"]["reason"] == "parent_run_expired"
    assert executions.settle.await_args.kwargs["terminal_outcome"] == "failed"
