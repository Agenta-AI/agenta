"""The server's answer at the approval gate (design D12, D32, D34).

The runner asks `tools.agenta.resolve_gate` when its own configuration says `ask` for
`start_session`, `send_session_message`, `cancel_session`, `create_agent` or
`edit_agent_config`. The runner sends what it knows: the call, its execution, and the
tool spec's `configured_permission` and `target_permissions`. The server adds what only
it knows: whether that execution is the one that runs in the calling session now,
whether a person sent the turn, which agent a named child session runs, the session's
sharing and the person's approval choices. The answer is advice to the runner that
asked. Every fault answers `ask`, so the card shows as it does without this op.
"""

import json
from typing import Any, Dict, List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from agenta.sdk.agents.tools.models import (
    CANCEL_SESSION_CALL_REF,
    SEND_SESSION_MESSAGE_CALL_REF,
    SESSION_WRITE_CALL_REFS,
    START_SESSION_CALL_REF,
    Permission,
    target_permission,
)

from oss.src.core.access.dtos import (
    PrincipalKind,
    ResourceKind,
    ResourceRef,
    RunEnvelope,
)
from oss.src.core.access.permissions.types import Permission as AccessPermission
from oss.src.core.approval_choices.dtos import APPROVAL_CHOICE_CALL_REFS
from oss.src.core.approval_choices.interfaces import ApprovalChoicesDAOInterface
from oss.src.core.sessions.executions.interfaces import SessionExecutionsDAOInterface
from oss.src.core.sessions.executions.senders import is_sent_by_person
from oss.src.core.sessions.inputs.interfaces import SessionInputsDAOInterface
from oss.src.core.sessions.streams.dtos import SessionStream
from oss.src.core.sessions.streams.interfaces import SessionStreamsDAOInterface
from oss.src.core.sessions.turns.interfaces import SessionTurnsDAOInterface
from oss.src.core.sessions.types import ReferenceKey, SessionReference
from oss.src.core.shared.dtos import Reference
from oss.src.core.sharing.dtos import SessionRole, Visibility
from oss.src.core.sharing.interfaces import SharingDAOInterface
from oss.src.core.tools.platform_handlers import SessionCaller, caller_may
from oss.src.core.workflows.service import WorkflowsService
from oss.src.core.workflows.static_catalog import BUILDER_AGENT_ID, is_builder_agent
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

# Why the server answered `allow` or `deny`: the configured permission for this call,
# the Subagent entry's included; or the person's approval choice (design D32).
CONFIGURED_PERMISSION_BASIS = "configured_permission"
APPROVAL_CHOICE_BASIS = "approval_choice"


class GateRequest(BaseModel):
    """What the runner sends. Any other shape is a fault and answers `ask`."""

    model_config = ConfigDict(extra="forbid")

    call_ref: str
    # The call's arguments, with the runner's context bindings applied.
    arguments: Dict[str, Any]
    # The runner's own execution.
    execution_id: str = Field(min_length=1)
    # None when the spec carries none: the runner sends `null`, and the answer is `ask`.
    configured_permission: Optional[Permission] = None
    # The Subagent entry permissions, by the entry's slug.
    target_permissions: Dict[str, Permission] = Field(default_factory=dict)


class GateAnswer(BaseModel):
    permission: Permission
    # None on `ask`.
    basis: Optional[Literal["configured_permission", "approval_choice"]] = None


ASK = GateAnswer(permission="ask")


class GateReader:
    """The facts at the gate that only the server knows, read from the session tables
    and the workflows."""

    def __init__(
        self,
        *,
        streams_dao: SessionStreamsDAOInterface,
        executions_dao: SessionExecutionsDAOInterface,
        inputs_dao: SessionInputsDAOInterface,
        turns_dao: SessionTurnsDAOInterface,
        workflows_service: WorkflowsService,
        sharing_dao: SharingDAOInterface,
        approval_choices_dao: ApprovalChoicesDAOInterface,
    ) -> None:
        self._streams = streams_dao
        self._executions = executions_dao
        self._inputs = inputs_dao
        self._turns = turns_dao
        self._workflows = workflows_service
        self._sharing = sharing_dao
        self._approval_choices = approval_choices_dao

    async def session(
        self, *, project_id: UUID, session_id: str
    ) -> Optional[SessionStream]:
        return await self._streams.get_by_session_id(
            project_id=project_id, session_id=session_id
        )

    async def is_sent_by_person(
        self, *, project_id: UUID, session_id: str, execution_id: str
    ) -> bool:
        return await is_sent_by_person(
            executions_dao=self._executions,
            inputs_dao=self._inputs,
            turns_dao=self._turns,
            project_id=project_id,
            session_id=session_id,
            execution_id=execution_id,
        )

    async def has_other_participant(
        self, *, project_id: UUID, stream_id: UUID, user_id: UUID
    ) -> bool:
        """Whether another person holds a `participant` grant on the session."""
        grants = await self._sharing.list_session_grants(
            project_id=project_id, stream_id=stream_id
        )
        return any(
            grant.role == SessionRole.PARTICIPANT and grant.user_id != user_id
            for grant in grants
        )

    async def has_approval_choice(
        self, *, project_id: UUID, user_id: UUID, call_ref: str
    ) -> bool:
        """Whether the person chose "always approve" for this builder tool."""
        choice = await self._approval_choices.fetch_by_tool(
            project_id=project_id,
            user_id=user_id,
            artifact_id=BUILDER_AGENT_ID,
            call_ref=call_ref,
        )
        return choice is not None

    async def agent_slug(
        self, *, project_id: UUID, reference: Reference, envelope: RunEnvelope
    ) -> Optional[str]:
        """The stored slug of the agent that `reference` names in the project, when the
        run authority may run it. A hidden agent reads as an unknown one, so the answer
        does not tell that it exists."""
        workflow = await self._workflows.fetch_workflow(
            project_id=project_id, workflow_ref=reference, include_archived=True
        )
        if workflow is None:
            return None
        if not await may_run_agent(envelope=envelope, agent_id=workflow.id):
            return None
        return workflow.slug


async def may_run_agent(*, envelope: RunEnvelope, agent_id: UUID) -> bool:
    """Whether the run authority has `RUN_WORKFLOWS` on the agent, decided now: the
    check `RunAdmission` makes before a run of that agent."""
    from oss.src.core.access.service import get_access_service  # noqa: PLC0415

    decision = await get_access_service().decide(
        authority=envelope.authority,
        principal=envelope.authority.principal,
        action=AccessPermission.RUN_WORKFLOWS,
        resource=ResourceRef(kind=ResourceKind.AGENT, id=str(agent_id)),
        context=envelope.context,
    )
    return decision.allowed


def _agent_reference(raw: Any) -> Optional[Reference]:
    """The `agent` argument, a slug or an id, as a workflow reference."""
    if not isinstance(raw, str) or not raw.strip():
        return None
    raw = raw.strip()
    try:
        return Reference(id=UUID(raw))
    except ValueError:
        pass
    try:
        return Reference(slug=raw)
    except ValidationError:
        return None


def _workflow_reference(
    references: Optional[List[SessionReference]],
) -> Optional[Reference]:
    for reference in references or []:
        if reference.key != ReferenceKey.workflow.value:
            continue
        if reference.id is not None:
            return Reference(id=reference.id)
        if reference.slug:
            return Reference(slug=reference.slug)
    return None


async def target_slug(
    *,
    call_ref: str,
    arguments: Dict[str, Any],
    caller: SessionCaller,
    project_id: UUID,
    reader: GateReader,
) -> Optional[str]:
    """The slug of the agent that a session write targets, the key of
    `target_permissions`. The one place that maps a call's target to a slug (design D12).

    `start_session`: the agent that the `agent` argument (a slug or an id) names.
    `send_session_message`: the agent of the session that the `session_id` argument
    names, a child of the calling session or any other session of the project (the
    send handler checks the run authority's right and the agent rule). The stored slug
    is returned, so a different spelling of the argument cannot miss an entry. None when
    the target is not found; the caller then answers `ask`."""

    if call_ref == START_SESSION_CALL_REF:
        reference = _agent_reference(arguments.get("agent"))
        if reference is None:
            return None
        return await reader.agent_slug(
            project_id=project_id, reference=reference, envelope=caller.envelope
        )

    if call_ref == SEND_SESSION_MESSAGE_CALL_REF:
        session_id = arguments.get("session_id")
        if not isinstance(session_id, str) or not session_id:
            return None
        target = await reader.session(project_id=project_id, session_id=session_id)
        if target is None or session_id == caller.run_session_id:
            return None
        reference = _workflow_reference(target.references)
        if reference is None:
            return None
        return await reader.agent_slug(
            project_id=project_id, reference=reference, envelope=caller.envelope
        )

    return None


def _parse(arguments: Any) -> Optional[GateRequest]:
    if isinstance(arguments, str):
        try:
            arguments = json.loads(arguments)
        except json.JSONDecodeError:
            return None
    try:
        return GateRequest.model_validate(arguments)
    except ValidationError:
        return None


async def resolve_gate(
    *,
    caller: SessionCaller,
    project_id: UUID,
    arguments: Any,
    reader: GateReader,
) -> GateAnswer:
    """`allow` for a session write whose configured permission for this call is
    `allow`, or for a builder tool the sender chose to always approve (D32), in the
    execution that runs in the calling session now, in a turn that a person sent.
    `deny` when the configured permission is `deny`. `ask` in every other case, any
    fault included."""
    try:
        return await _resolve(
            caller=caller, project_id=project_id, arguments=arguments, reader=reader
        )
    except Exception as error:  # noqa: BLE001 - every fault answers `ask`
        log.warning("resolve_gate answered ask after a fault: %s", type(error).__name__)
        return ASK


async def _resolve(
    *,
    caller: SessionCaller,
    project_id: UUID,
    arguments: Any,
    reader: GateReader,
) -> GateAnswer:
    request = _parse(arguments)
    if request is None or (
        request.call_ref not in SESSION_WRITE_CALL_REFS
        and request.call_ref not in APPROVAL_CHOICE_CALL_REFS
    ):
        return ASK

    # The execution comes from the runner; the server checks that it runs in the
    # calling session (the claim) now, so an older execution gets `ask`.
    calling = await reader.session(
        project_id=project_id, session_id=caller.run_session_id
    )
    if calling is None or calling.turn_id != request.execution_id:
        return ASK

    answer = ASK
    if request.call_ref in SESSION_WRITE_CALL_REFS:
        answer = await _configured_answer(
            caller=caller, project_id=project_id, request=request, reader=reader
        )
    if answer.permission == "ask" and await _approval_choice_applies(
        caller=caller,
        project_id=project_id,
        request=request,
        calling=calling,
        reader=reader,
    ):
        return GateAnswer(permission="allow", basis=APPROVAL_CHOICE_BASIS)
    return answer


async def _configured_answer(
    *,
    caller: SessionCaller,
    project_id: UUID,
    request: GateRequest,
    reader: GateReader,
) -> GateAnswer:
    if request.configured_permission is None:
        return ASK

    if request.call_ref == CANCEL_SESSION_CALL_REF:
        permission = request.configured_permission
    else:
        slug = await target_slug(
            call_ref=request.call_ref,
            arguments=request.arguments,
            caller=caller,
            project_id=project_id,
            reader=reader,
        )
        if slug is None:
            return ASK
        # A send needs the run authority's own right on the target session, now.
        if request.call_ref == SEND_SESSION_MESSAGE_CALL_REF and not await caller_may(
            caller,
            session_id=request.arguments["session_id"],
            action=AccessPermission.RUN_SESSIONS,
        ):
            return ASK
        permission = target_permission(
            request.configured_permission, request.target_permissions.get(slug)
        )

    if permission == "deny":
        return GateAnswer(permission="deny", basis=CONFIGURED_PERMISSION_BASIS)
    if permission == "allow" and await reader.is_sent_by_person(
        project_id=project_id,
        session_id=caller.run_session_id,
        execution_id=request.execution_id,
    ):
        return GateAnswer(permission="allow", basis=CONFIGURED_PERMISSION_BASIS)
    return ASK


async def _approval_choice_applies(
    *,
    caller: SessionCaller,
    project_id: UUID,
    request: GateRequest,
    calling: SessionStream,
    reader: GateReader,
) -> bool:
    """The rules of design D32: a builder tool, the sender's own choice, the sender's
    own turn, in a session private to the sender that is not a child session."""
    if request.call_ref not in APPROVAL_CHOICE_CALL_REFS:
        return False
    if not is_builder_agent(caller.run_agent_id):
        return False
    sender = caller.envelope.sender
    principal = caller.envelope.authority.principal
    if (
        sender is None
        or sender.user_id is None
        or principal.kind != PrincipalKind.HUMAN
        or principal.id != sender.user_id
    ):
        return False
    person = sender.user_id
    if (
        calling.calling_session is not None
        or calling.visibility != Visibility.PRIVATE
        or calling.owner_user_id != person
    ):
        return False
    if await reader.has_other_participant(
        project_id=project_id, stream_id=calling.id, user_id=person
    ):
        return False
    if not await reader.is_sent_by_person(
        project_id=project_id,
        session_id=caller.run_session_id,
        execution_id=request.execution_id,
    ):
        return False
    return await reader.has_approval_choice(
        project_id=project_id, user_id=person, call_ref=request.call_ref
    )
