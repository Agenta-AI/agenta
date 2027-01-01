"""`RunAdmission`: the check of a run at every point where it starts or resumes.

A run is admitted when its principal may run the session (rule S2, `RUN_SESSIONS`) and
the agent of the current turn (rules A1, A2, `RUN_WORKFLOWS`). The agent is the target
of this turn, from the beat's or the request's references, never the session's stored
`references` (they are filled once and can name an older target).

A refusal raises `AdmissionDenied`. Its `readable` says whether the caller may still
read the session, so a route answers 403 (`access_denied`) or the hiding 404 without a
second check.
"""

from typing import TYPE_CHECKING, List, Optional
from uuid import UUID

from oss.src.core.access.prefetch import register as prefetch_register
from oss.src.core.access.prefetch import request_memo_scope
from oss.src.core.access.dtos import (
    Action,
    Decision,
    DecisionReason,
    PrincipalKind,
    ResourceKind,
    ResourceRef,
    RunContext,
    RunEnvelope,
    RunOrigin,
)
from oss.src.core.access.permissions.types import Permission
from oss.src.core.sessions.types import SessionReference
from oss.src.core.sharing.types import AdmissionDenied
from oss.src.core.workflows.dtos import AGENT_REFERENCE_KEYS
from oss.src.core.workflows.types import AgentReferenceUnresolved
from oss.src.core.sessions.coordination.types import validate_session_id
from oss.src.utils.logging import get_module_logger

if TYPE_CHECKING:  # pragma: no cover - types only, no import cycle at runtime
    from oss.src.core.access.service import AccessService
    from oss.src.core.workflows.service import WorkflowsService
    from agenta.sdk.decorators.running import WorkflowServiceRequest


log = get_module_logger(__name__)

# The `boundary` of each admission point, logged with a refusal.
HEARTBEAT_BOUNDARY = "heartbeat"
QUEUED_DISPATCH_BOUNDARY = "queued_dispatch"
APPROVAL_RESUME_BOUNDARY = "approval_resume"
CHANNEL_TURN_BOUNDARY = "channel_turn"
TRIGGER_DISPATCH_BOUNDARY = "trigger_dispatch"
CHILD_RUN_BOUNDARY = "child_run"
TEMPLATE_START_BOUNDARY = "template_start"

# A request flag that server code sets on an input it checked against one revision
# (a trigger's owner check): the run is refused unless the request's references
# resolve to that revision when it is admitted, also when a queued input is delivered.
EXPECTED_REVISION_FLAG = "expected_revision_id"


_TRIGGER_ORIGINS = frozenset({RunOrigin.SCHEDULE, RunOrigin.SUBSCRIPTION})
_REVISION_REFERENCE_KEYS = (
    "workflow_revision",
    "application_revision",
    "evaluator_revision",
)


def _referenced_revision_id(references: object) -> Optional[str]:
    if not isinstance(references, dict):
        return None
    for key in _REVISION_REFERENCE_KEYS:
        reference = references.get(key)
        value = (
            reference.get("id")
            if isinstance(reference, dict)
            else getattr(reference, "id", None)
        )
        if value is not None:
            return str(value)
    return None


def expected_revision_id(request: object, envelope: RunEnvelope) -> Optional[str]:
    """The revision `request` must resolve to: the one its `EXPECTED_REVISION_FLAG`
    names, else, for a turn that runs with a trigger's authority (a child update or
    an approval resume of a trigger's turn), the revision its references name, which
    is the revision that turn ran."""

    flags = getattr(request, "flags", None)
    value = flags.get(EXPECTED_REVISION_FLAG) if isinstance(flags, dict) else None
    if value is not None:
        return str(value)
    if envelope.context.origin in _TRIGGER_ORIGINS:
        return _referenced_revision_id(getattr(request, "references", None))
    return None


async def session_allowed(
    *,
    envelope: RunEnvelope,
    session_id: str,
    action: Permission,
) -> bool:
    """Whether the envelope's run authority may do `action` (`VIEW_SESSIONS` or
    `RUN_SESSIONS`) on the session, decided now. An id with no session row in the
    authority's project is decided by the project role alone (the resource rules answer
    only for an existing row), and a deleted private session is refused."""

    from oss.src.core.access.service import get_access_service  # noqa: PLC0415

    authority = envelope.authority
    decision = await get_access_service().decide(
        authority=authority,
        principal=authority.principal,
        action=action,
        resource=ResourceRef(kind=ResourceKind.SESSION, id=str(session_id)),
        context=envelope.context,
    )
    return decision.allowed


async def bind_run_session(
    *,
    envelope: RunEnvelope,
    session_id: Optional[str],
) -> Optional[str]:
    """The `run_session_id` claim a mint of a run credential for this envelope may
    write, or None. The one decision for every mint (design D31).

    The claim names the session when the run authority has `RUN_SESSIONS` on it, or
    when no session row with that id exists yet in the envelope's project: a first
    message creates its session after the credential is minted. Otherwise, and for an
    id the session store would refuse, the credential names no session and every
    session op refuses it. A renewal does not call this: it copies the claim."""

    if not session_id or not validate_session_id(session_id):
        return None
    allowed = await session_allowed(
        envelope=envelope,
        session_id=session_id,
        action=Permission.RUN_SESSIONS,
    )
    return session_id if allowed else None


async def agent_check_context(
    *, envelope: RunEnvelope, session_id: Optional[str]
) -> RunContext:
    """The run context that the agent check (rule A2, `RUN_WORKFLOWS` on the agent)
    reads, at the admission and at the run credential's `run_agent_id` claim. A
    `schedule` run of a channel binding in that binding's own session (a wake-up, or a
    "still running" schedule, set from that channel, or a session that the binding's own
    schedule started) is checked as the binding's own channel turn. Every other run, and
    every session check, keep the run's own context."""

    context = envelope.context
    if not session_id or context.origin != RunOrigin.SCHEDULE:
        return context
    from oss.src.core.sharing.service import get_sharing_service  # noqa: PLC0415

    if not await get_sharing_service().is_own_channel_schedule_run(
        principal=envelope.authority.principal,
        context=context,
        project_id=envelope.authority.project_id,
        session_id=session_id,
    ):
        return context
    return _channel_turn_context(envelope)


def _channel_turn_context(envelope: RunEnvelope) -> RunContext:
    """The run context of a channel turn of the envelope's binding."""

    return envelope.context.model_copy(
        update={
            "origin": RunOrigin.INSTALLATION,
            "origin_id": str(envelope.authority.principal.id),
        }
    )


class RunAdmission:
    def __init__(
        self,
        *,
        access_service: "AccessService",
        workflows_service: "WorkflowsService",
    ):
        self._access_service = access_service
        self._workflows_service = workflows_service

    async def admit(
        self,
        *,
        envelope: RunEnvelope,
        session_id: Optional[str],
        agent_artifact_id: Optional[UUID],
        boundary: str,
        starts_own_schedule: bool = False,
    ) -> None:
        """Raise `AdmissionDenied` unless the envelope's principal may run the session
        (when given) and the agent (when given). Reads no session row itself: the
        decisions read the cached policies. Both resources' entries ride in the first
        decision's one cache read; outside a request the admission has its own memo.

        `starts_own_schedule`: the trigger dispatcher checked that this run is a stored
        schedule of a channel binding, for the agent that the binding serves. The run has
        no session yet, so `agent_check_context` cannot know it. The agent is then
        checked as in the binding's own channel turn."""

        with request_memo_scope():
            await self._admit(
                envelope=envelope,
                session_id=session_id,
                agent_artifact_id=agent_artifact_id,
                boundary=boundary,
                starts_own_schedule=starts_own_schedule,
            )

    async def _admit(
        self,
        *,
        envelope: RunEnvelope,
        session_id: Optional[str],
        agent_artifact_id: Optional[UUID],
        boundary: str,
        starts_own_schedule: bool,
    ) -> None:
        from oss.src.core.sharing.service import (  # noqa: PLC0415
            agent_access_entry,
            session_access_entry,
        )

        authority = envelope.authority
        principal = authority.principal
        project_id = authority.project_id
        if session_id is not None:
            prefetch_register(session_access_entry(project_id, str(session_id)))
        if agent_artifact_id is not None:
            prefetch_register(agent_access_entry(project_id, agent_artifact_id))

        if session_id is not None:
            session = ResourceRef(kind=ResourceKind.SESSION, id=str(session_id))
            decision = await self._access_service.decide(
                authority=authority,
                principal=principal,
                action=Permission.RUN_SESSIONS,
                resource=session,
                context=envelope.context,
            )
            if not decision.allowed:
                view = await self._access_service.decide(
                    authority=authority,
                    principal=principal,
                    action=Permission.VIEW_SESSIONS,
                    resource=session,
                    context=envelope.context,
                )
                self._refuse(
                    envelope=envelope,
                    decision=decision,
                    action=Permission.RUN_SESSIONS,
                    resource=session,
                    readable=view.allowed,
                    boundary=boundary,
                )

        if agent_artifact_id is not None:
            agent = ResourceRef(kind=ResourceKind.AGENT, id=str(agent_artifact_id))
            decision = await self._access_service.decide(
                authority=authority,
                principal=principal,
                action=Permission.RUN_WORKFLOWS,
                resource=agent,
                context=(
                    _channel_turn_context(envelope)
                    if starts_own_schedule
                    else await agent_check_context(
                        envelope=envelope, session_id=session_id
                    )
                ),
            )
            if not decision.allowed:
                # A private agent is hidden from everyone but its owner.
                self._refuse(
                    envelope=envelope,
                    decision=decision,
                    action=Permission.RUN_WORKFLOWS,
                    resource=agent,
                    readable=False,
                    boundary=boundary,
                )

    async def session_readable(
        self,
        *,
        envelope: RunEnvelope,
        session_id: str,
    ) -> bool:
        """Whether the envelope's principal may read the session (rule S1). A refusal
        path uses it to answer a hidden session exactly like an unknown one."""

        authority = envelope.authority
        decision = await self._access_service.decide(
            authority=authority,
            principal=authority.principal,
            action=Permission.VIEW_SESSIONS,
            resource=ResourceRef(kind=ResourceKind.SESSION, id=str(session_id)),
            context=envelope.context,
        )
        return decision.allowed

    async def admit_turn(
        self,
        *,
        envelope: RunEnvelope,
        session_id: Optional[str],
        project_id: UUID,
        references: Optional[List[SessionReference]],
    ) -> Optional[UUID]:
        """The heartbeat's check: the agent the beat's `references` name (one indexed
        read when they name one; `AgentReferenceUnresolved` propagates), then `admit`.
        Returns that agent's artifact id (None when the beat names none)."""

        agent_artifact_id = await self._workflows_service.resolve_agent_artifact_id(
            project_id=project_id,
            references=references,
        )
        await self.admit(
            envelope=envelope,
            session_id=session_id,
            agent_artifact_id=agent_artifact_id,
            boundary=HEARTBEAT_BOUNDARY,
        )
        return agent_artifact_id

    async def admit_request(
        self,
        *,
        envelope: RunEnvelope,
        session_id: Optional[str],
        project_id: UUID,
        request: "WorkflowServiceRequest",
        boundary: str,
    ) -> Optional[UUID]:
        """The server paths' check: resolve the request's target once (it stays on the
        request, so the invoke runs what was checked), then `admit`. A request without
        references is a draft run: only the session is checked. Returns the agent's
        artifact id that was checked (None when none was).

        When no target resolves (the request carries an inline `data.revision`, or its
        references resolve to nothing) but the references name an agent, that agent is
        resolved on its own (one indexed read) and checked. An agent reference that
        resolves to nothing is refused like a hidden agent.

        A request with an expected revision (`expected_revision_id`) is refused unless
        its references resolve to that revision now."""

        agent_artifact_id: Optional[UUID] = None
        expected = expected_revision_id(request, envelope)
        references = getattr(request, "references", None)
        target = None
        if references:
            target = await self._workflows_service.resolve_request_target(
                project_id=project_id,
                request=request,
            )
        # A continuation with a trigger's authority is checked against the revision its
        # turn ran; one that names no revision is refused.
        unchecked_continuation = (
            expected is None
            and envelope.context.origin in _TRIGGER_ORIGINS
            and boundary in (QUEUED_DISPATCH_BOUNDARY, APPROVAL_RESUME_BOUNDARY)
        )
        if unchecked_continuation or (
            expected is not None
            and (target is None or str(target.revision_id) != expected)
        ):
            self._refuse(
                envelope=envelope,
                decision=Decision(allowed=False, reason=DecisionReason.RESOURCE_DENIED),
                action=Permission.RUN_WORKFLOWS,
                resource=ResourceRef(
                    kind=ResourceKind.AGENT,
                    id=str(target.artifact_id) if target is not None else "unresolved",
                ),
                readable=target is not None,
                boundary=boundary,
            )
        if target is not None:
            agent_artifact_id = target.artifact_id
        elif references and AGENT_REFERENCE_KEYS.intersection(references):
            agent_artifact_id = await self._referenced_agent(
                envelope=envelope,
                project_id=project_id,
                references=references,
                boundary=boundary,
            )
        await self.admit(
            envelope=envelope,
            session_id=session_id,
            agent_artifact_id=agent_artifact_id,
            boundary=boundary,
        )
        return agent_artifact_id

    async def _referenced_agent(
        self,
        *,
        envelope: RunEnvelope,
        project_id: UUID,
        references: dict,
        boundary: str,
    ) -> Optional[UUID]:
        """The artifact id of the agent a request's `references` map names. Raises
        `AdmissionDenied` (not readable) when it resolves to nothing."""

        elements = [
            SessionReference.model_validate(
                {
                    **(
                        value.model_dump()
                        if hasattr(value, "model_dump")
                        else dict(value or {})
                    ),
                    "key": key,
                }
            )
            for key, value in references.items()
            if key in AGENT_REFERENCE_KEYS
        ]
        try:
            return await self._workflows_service.resolve_agent_artifact_id(
                project_id=project_id,
                references=elements,
            )
        except AgentReferenceUnresolved:
            self._refuse(
                envelope=envelope,
                decision=Decision(allowed=False, reason=DecisionReason.RESOURCE_DENIED),
                action=Permission.RUN_WORKFLOWS,
                resource=ResourceRef(kind=ResourceKind.AGENT, id="unresolved"),
                readable=False,
                boundary=boundary,
            )

    @staticmethod
    def _refuse(
        *,
        envelope: RunEnvelope,
        decision: Decision,
        action: Action,
        resource: ResourceRef,
        readable: bool,
        boundary: str,
    ) -> None:
        authority = envelope.authority
        principal = authority.principal
        acting_user_id = authority.linked_user_id or (
            principal.id if principal.kind == PrincipalKind.HUMAN else None
        )
        log.info(
            "[sharing] admission refused",
            principal_kind=principal.kind.value,
            principal_id=str(principal.id),
            acting_user_id=str(acting_user_id) if acting_user_id else None,
            project_id=str(authority.project_id),
            action=getattr(action, "value", str(action)),
            resource_kind=resource.kind.value,
            resource_id=resource.id,
            reason=decision.reason.value,
            run_id=envelope.context.run_id,
            boundary=boundary,
            origin=envelope.context.origin.value,
        )
        raise AdmissionDenied(decision=decision, readable=readable, boundary=boundary)
