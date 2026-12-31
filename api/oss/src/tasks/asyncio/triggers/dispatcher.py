"""Trigger dispatcher — asyncio side of the inbound pipeline.

Entity-agnostic: ``dispatch`` runs one already-resolved entity (a
``TriggerSubscription`` from the Composio path, or a ``TriggerSchedule`` from the
cron path) against its bound workflow, dedups on ``event_id``, maps
``inputs_fields`` into the workflow inputs, and records one delivery row. The
``ti_*`` → subscription lookup lives in the worker, not here.

Self-contained so it can run inside its own TaskIQ worker process.
"""

from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any, Callable, Dict, Optional, Union
from uuid import UUID, uuid4

import uuid_utils.compat as uuid_compat

from oss.src.core.access.dtos import PrincipalKind, RunOrigin
from oss.src.core.access.principals import (
    access_denied_error,
    missing_principal_error,
    stored_work_envelope,
)
from oss.src.core.access.service import AccessService, get_access_service
from oss.src.core.channels.dtos import channel_agent_references
from oss.src.core.channels.interfaces import ChannelsDAOInterface
from oss.src.core.tools.dtos import AgentError
from oss.src.core.shared.dtos import Status
from oss.src.core.triggers.dtos import (
    SCHEDULE_INPUT_KEY_PREFIX,
    TRIGGER_CONTEXT_FIELDS,
    TRIGGER_DELIVERY_RETRYABLE_STATUS_CODE,
    TRIGGER_DELIVERY_RETRYING_MESSAGE,
    TRIGGER_DELIVERY_UNCONFIRMED_STATUS_CODE,
    SUBSCRIPTION_CONTEXT_FIELDS,
    TriggerDeliveryCreate,
    TriggerDeliveryData,
    TriggerSchedule,
    TriggerSubscription,
)
from oss.src.core.triggers.interfaces import TriggersDAOInterface
from oss.src.core.triggers.utils import (
    UNCONFIRMED_CHANGE_REASON,
    compose_event_inputs,
    expect_revision,
    needs_owner_confirmation,
    purge_hidden_schedule,
    resolve_trigger_target,
    schedule_is_wakeup,
    wakeup_content,
)
from oss.src.core.sessions.inputs.interfaces import SessionInputsDAOInterface
from oss.src.core.sessions.interactions.references import keyed_references
from oss.src.core.sessions.inputs.types import SessionInputError
from oss.src.core.sessions.streams.types import SessionStreamNotFound
from oss.src.core.sessions.dtos import (
    SessionTriggerAttribution,
    SessionTriggerKind,
)
from oss.src.core.sessions.streams.interfaces import (
    SessionStreamsDAOInterface,
    TriggerSessionClaimsDAOInterface,
)
from oss.src.core.sharing.admission import TRIGGER_DISPATCH_BOUNDARY, RunAdmission
from oss.src.core.sharing.dtos import AccessPolicy, SharedItemKind, Visibility
from oss.src.core.sharing.service import (
    SharingService,
    channel_session_policy,
    get_sharing_service,
)
from oss.src.core.sharing.types import AdmissionDenied, SharedItemNotFound
from oss.src.core.workflows.service import WorkflowsService
from oss.src.core.workflows.types import (
    AgentReferenceUnresolved,
    WorkflowDetachedStartRejected,
    start_can_be_retried,
    start_may_have_run,
)
from oss.src.tasks.taskiq.shared.retries import NextTry
from oss.src.utils.database_errors import is_transient_database_error
from oss.src.utils.logging import get_module_logger

from agenta.sdk.agents.requirements import (
    AGENT_NEEDS_SETUP,
    AGENT_NEEDS_SETUP_MESSAGE,
)
from agenta.sdk.decorators.running import WorkflowServiceRequest
from agenta.sdk.models.workflows import WorkflowRequestData
from agenta.sdk.utils.resolvers import resolve_target_fields

if TYPE_CHECKING:  # pragma: no cover - types only
    from oss.src.core.sessions.starts.service import SessionStartsService

log = get_module_logger(__name__)


# A fire skipped because the agent's model needs setup: recorded once, never retried, and
# the trigger stays on. Not the retryable "500", so the claim and the dedup treat it as seen.
SKIPPED_STATUS_CODE = "422"
SKIPPED_STATUS_MESSAGE = "skipped"


def _failed_start_status(error: Exception, *, is_retried: bool) -> Status:
    if is_retried:
        return Status(
            code=TRIGGER_DELIVERY_RETRYABLE_STATUS_CODE,
            message=TRIGGER_DELIVERY_RETRYING_MESSAGE,
        )
    if start_may_have_run(error):
        return Status(code=TRIGGER_DELIVERY_UNCONFIRMED_STATUS_CODE, message="failed")
    return Status(code=TRIGGER_DELIVERY_RETRYABLE_STATUS_CODE, message="failed")


def _needs_setup_details(failure_code: Any, details: Any) -> Optional[AgentError]:
    """The delivery's error envelope when the run start says the model needs setup."""
    if failure_code != AGENT_NEEDS_SETUP:
        return None
    return AgentError(
        code=AGENT_NEEDS_SETUP,
        message=AGENT_NEEDS_SETUP_MESSAGE,
        retryable=False,
        next_step="Set up the agent's model. The next run starts as usual.",
        details=details if isinstance(details, dict) else None,
    )


def _agent_deleted_error() -> AgentError:
    return AgentError(
        code="agent_deleted",
        message="The trigger's agent was deleted, so the trigger is paused.",
        retryable=False,
        next_step="Point the trigger at another agent, then turn it on again.",
    )


def _unconfirmed_change_error() -> AgentError:
    return AgentError(
        code=UNCONFIRMED_CHANGE_REASON,
        message=(
            "Someone other than the trigger's owner changed the workflow it runs, "
            "so the trigger is paused."
        ),
        retryable=False,
        next_step="The trigger's owner checks the change, then turns the trigger on again.",
    )


class TriggersDispatcher:
    """Resolves and runs one inbound provider event against its bound workflow.

    `next_try` stores the next try of the fire, and is None when there is none. The
    dispatcher awaits it only when the agent provably did not start. The caller may also
    try again after an exception that leaves a dispatch, because the delivery claim lets
    no fire that may have started an agent run twice. A fire into an existing session has
    no `next_try`: its schedule is one-time, and the minute tick fires it again."""

    def __init__(
        self,
        *,
        triggers_dao: TriggersDAOInterface,
        session_claims_dao: TriggerSessionClaimsDAOInterface,
        workflows_service: WorkflowsService,
        run_admission: RunAdmission,
        dispatch_fn: Optional[Callable] = None,
        access_service: Optional[AccessService] = None,
        sharing_service: Optional[SharingService] = None,
        session_starts_service: Optional["SessionStartsService"] = None,
        session_streams_dao: Optional[SessionStreamsDAOInterface] = None,
        session_inputs_dao: Optional[SessionInputsDAOInterface] = None,
        channels_dao: Optional[ChannelsDAOInterface] = None,
    ):
        self.triggers_dao = triggers_dao
        # A schedule with `data.session_id` sends its input into that existing session
        # through `enqueue_session_input`, which refuses a session that does not exist.
        self.session_starts_service = session_starts_service
        # A wake-up reads its target session row and its stored input at fire time.
        self.session_streams_dao = session_streams_dao
        self.session_inputs_dao = session_inputs_dao
        # Reads which agent a channel binding serves. None: a channel binding's schedule
        # of a private agent is refused.
        self.channels_dao = channels_dao
        # Admits every fire (the principal and the resolved agent) before the claim.
        self.run_admission = run_admission
        self.session_claims_dao = session_claims_dao
        self.workflows_service = workflows_service
        self._dispatch_fn = dispatch_fn
        # None: the process's registered service (bootstrap_access).
        self._access_service = access_service
        # Every root builds the dispatcher after bootstrap_access().
        self.sharing_service = sharing_service or get_sharing_service()

    @property
    def access_service(self) -> AccessService:
        return self._access_service or get_access_service()

    def _build_context(
        self,
        *,
        event: Dict[str, Any],
        entity: Union[TriggerSubscription, TriggerSchedule],
        project_id: UUID,
    ) -> Dict[str, Any]:
        sub_dump = entity.model_dump(mode="json", exclude_none=True)
        metadata = event.get("metadata") or {}
        now = datetime.now(timezone.utc).isoformat()
        normalized = {
            "event_id": metadata.get("id"),
            "event_type": metadata.get("trigger_slug"),
            "timestamp": now,
            "created_at": now,
            "attributes": event.get("payload"),
        }
        return {
            "event": {
                k: v for k, v in normalized.items() if k in TRIGGER_CONTEXT_FIELDS
            },
            "subscription": {
                k: v for k, v in sub_dump.items() if k in SUBSCRIPTION_CONTEXT_FIELDS
            },
            "scope": {"project_id": str(project_id)},
        }

    async def dispatch_subscription(
        self,
        *,
        project_id: UUID,
        subscription: TriggerSubscription,
        event_id: str,
        event: Dict[str, Any],
        next_try: Optional[NextTry] = None,
    ) -> None:
        """Dispatch an inbound provider event for one subscription.

        Subscription-only gates (dedup on the provider event_id, is_valid →
        failed delivery) run here, then the path converges on ``_run``.
        """
        if not subscription.flags.is_active:
            log.info(
                "[TRIGGERS DISPATCHER] Subscription %s inactive — skipping",
                subscription.id,
            )
            return

        already_seen = await self.triggers_dao.dedup_seen(
            project_id=project_id,
            subscription_id=subscription.id,
            event_id=event_id,
        )
        if already_seen:
            log.info(
                "[TRIGGERS DISPATCHER] Duplicate event %s for subscription %s — skipping",
                event_id,
                subscription.id,
            )
            return

        # Test mode: capture the resolved event as a test delivery and skip the
        # workflow entirely (no binding required). Runs after dedup, before the
        # is_valid gate — a test sub is typically unbound/invalid by design.
        if subscription.flags.is_test:
            log.info(
                "[TRIGGERS DISPATCHER] Subscription %s is test — capturing event %s",
                subscription.id,
                event_id,
            )
            context = self._build_context(
                event=event,
                entity=subscription,
                project_id=project_id,
            )
            template = subscription.data.inputs_fields
            inputs = resolve_target_fields(
                template if template is not None else "$", context
            )
            inputs = compose_event_inputs(
                inputs if isinstance(inputs, dict) else {"value": inputs},
                context=context,
                include_event=subscription.data.include_event,
            )
            await self._write_subscription_delivery_if_live(
                project_id=project_id,
                user_id=subscription.created_by_id,
                delivery_id=uuid_compat.uuid7(),
                subscription_id=subscription.id,
                schedule_id=None,
                event_id=event_id,
                status=Status(code="200", message="success"),
                data=TriggerDeliveryData(
                    event_key=subscription.data.event_key,
                    inputs=inputs,
                    event=context["event"],
                    is_test=True,
                ),
            )
            return

        # is_valid is NOT a silent skip: write a failed delivery so the user sees
        # why nothing ran, and never invoke the workflow.
        if not subscription.flags.is_valid:
            log.info(
                "[TRIGGERS DISPATCHER] Subscription %s is invalid — failed delivery",
                subscription.id,
            )
            await self._write_subscription_delivery_if_live(
                project_id=project_id,
                user_id=subscription.created_by_id,
                delivery_id=uuid_compat.uuid7(),
                subscription_id=subscription.id,
                schedule_id=None,
                event_id=event_id,
                status=Status(code="409", message="failed"),
                data=TriggerDeliveryData(
                    event_key=subscription.data.event_key,
                    references=subscription.data.references,
                    error="Subscription is invalid (provider connection revoked or unsynced)",
                ),
            )
            return

        await self._run(
            project_id=project_id,
            entity=subscription,
            event_id=event_id,
            event=event,
            next_try=next_try,
        )

    async def dispatch_schedule(
        self,
        *,
        project_id: UUID,
        schedule: TriggerSchedule,
        event_id: str,
        event: Dict[str, Any],
        next_try: Optional[NextTry] = None,
    ) -> None:
        """Dispatch a cron tick for one schedule (no provider/validity gates).

        Dedups on the (schedule, tick) event_id like ``dispatch_subscription``: a fire can
        be tried again, so without this a failure after the workflow's side effects landed
        would re-invoke it.
        """
        if not schedule.flags.is_active:
            log.info(
                "[TRIGGERS DISPATCHER] Schedule %s inactive — skipping",
                schedule.id,
            )
            return

        already_seen = await self.triggers_dao.dedup_seen_schedule(
            project_id=project_id,
            schedule_id=schedule.id,
            event_id=event_id,
        )
        if already_seen:
            log.info(
                "[TRIGGERS DISPATCHER] Duplicate event %s for schedule %s — skipping",
                event_id,
                schedule.id,
            )
            return

        if schedule.data.session_id is not None:
            await self._fire_into_session(
                project_id=project_id,
                schedule=schedule,
                event_id=event_id,
            )
            return

        await self._run(
            project_id=project_id,
            entity=schedule,
            event_id=event_id,
            event=event,
            next_try=next_try,
        )

    async def _fire_into_session(
        self,
        *,
        project_id: UUID,
        schedule: TriggerSchedule,
        event_id: str,
    ) -> None:
        """Send a schedule's `session_input` into its existing session.

        Mints no session id. Claims the delivery, then calls `enqueue_session_input`
        with the input's kind and content, the key `ag:schedule:<event id>` and
        `TRIGGER_DISPATCH_BOUNDARY`, which checks `RUN_SESSIONS` on the session and
        `RUN_WORKFLOWS` on the agent that the input's request names when it starts the
        turn at once. It runs with the stored run envelope, or one built from the
        stored principal as for any schedule. A hidden schedule is then removed with
        its delivery, after every outcome except a retryable failure, which the next
        tick fires again.

        A wake-up fails when its target session is gone (missing, ended or archived).
        Otherwise its request is built once, when its input is first stored: the
        target's references and the prefix line. A retry sends the stored request, so
        the queue key sees the same content. Its delivery outcome and the schedule's
        delete (admitted) or pause (refused) are written in one transaction."""
        session_id = schedule.data.session_id
        session_input = schedule.data.session_input
        is_wakeup = schedule_is_wakeup(schedule)
        idempotency_key = f"{SCHEDULE_INPUT_KEY_PREFIX}{event_id}"
        user_id = schedule.created_by_id
        delivery_id = uuid_compat.uuid7()
        delivery_data = TriggerDeliveryData(
            event_key=schedule.data.event_key, session_id=session_id
        )

        claimed = await self.triggers_dao.claim_schedule_delivery(
            project_id=project_id,
            user_id=user_id,
            delivery_id=delivery_id,
            schedule_id=schedule.id,
            event_id=event_id,
            data=delivery_data,
        )
        if not claimed:
            log.info(
                "[TRIGGERS DISPATCHER] claim lost for schedule=%s event=%s — already "
                "claimed/delivered, skipping",
                schedule.id,
                event_id,
            )
            return

        status: Status
        update: Dict[str, Any]
        envelope = schedule.run_envelope
        try:
            # A hidden schedule always stores its envelope: a missing one is an
            # unreadable column, refused rather than rebuilt with less restriction.
            if (
                envelope is None
                and schedule.principal is not None
                and not schedule.flags.is_hidden
            ):
                envelope = stored_work_envelope(
                    principal=schedule.principal,
                    organization_id=await self._organization_id(project_id=project_id),
                    project_id=project_id,
                    origin=RunOrigin.SCHEDULE,
                    origin_id=str(schedule.id),
                    created_by_id=schedule.created_by_id,
                )
            content = (
                await self._wakeup_content(
                    project_id=project_id,
                    schedule=schedule,
                    idempotency_key=idempotency_key,
                )
                if is_wakeup
                else session_input.content
            )
            target = (
                await resolve_trigger_target(
                    self.workflows_service,
                    project_id=project_id,
                    references=content.get("references"),
                    selector=content.get("selector"),
                )
                if envelope is not None and content is not None
                else None
            )
            if envelope is None:
                error = missing_principal_error(next_step="Create the schedule again.")
                status = Status(code="409", message="failed")
                update = {"error": error.message, "error_details": error}
            elif content is None:
                status = Status(code="404", message="failed")
                update = {"error": "The target session is gone."}
            elif target is None:
                status = Status(code="400", message="failed")
                update = {"error": "The target session has no agent to run."}
            elif await self._waits_for_owner(
                project_id=project_id,
                entity=schedule,
                envelope=envelope,
                target=target,
            ):
                error = _unconfirmed_change_error()
                status = Status(code="403", message="failed")
                update = {"error": error.message, "error_details": error}
            else:
                content = expect_revision(content, target)
                result = await self.session_starts_service.enqueue_session_input(
                    project_id=project_id,
                    user_id=user_id,
                    session_id=session_id,
                    kind=session_input.kind,
                    content=content,
                    idempotency_key=idempotency_key,
                    run_envelope=envelope,
                    dispatch_boundary=TRIGGER_DISPATCH_BOUNDARY,
                )
                status = Status(code="202", message="dispatched")
                update = {"result": result.model_dump(mode="json", exclude_none=True)}
        except SessionStreamNotFound:
            status = Status(code="404", message="failed")
            update = {"error": "The target session does not exist."}
        except AdmissionDenied as denied:
            error = access_denied_error(
                decision=denied.decision,
                principal_kind=envelope.authority.principal.kind,
                project_id=project_id,
            )
            status = Status(code="403", message="failed")
            update = {"error": error.message, "error_details": error}
        except (SessionInputError, ValueError) as e:
            status = Status(code="400", message="failed")
            update = {"error": str(e)}
        except Exception as e:
            skipped = (
                _needs_setup_details(
                    e.__cause__.failure_code, e.__cause__.failure_details
                )
                if isinstance(e.__cause__, WorkflowDetachedStartRejected)
                else None
            )
            if skipped is None:
                # Retryable: the schedule stays, and the next tick fires it again.
                log.error("[TRIGGERS DISPATCHER] fire into session failed: %s", e)
                await self._complete_delivery(
                    project_id=project_id,
                    delivery_id=delivery_id,
                    status=Status(
                        code=TRIGGER_DELIVERY_RETRYABLE_STATUS_CODE, message="failed"
                    ),
                    data=delivery_data.model_copy(update={"error": str(e)}),
                )
                raise
            status = Status(code=SKIPPED_STATUS_CODE, message=SKIPPED_STATUS_MESSAGE)
            update = {"error": skipped.message, "error_details": skipped}

        if is_wakeup:
            await self.triggers_dao.complete_wakeup_fire(
                project_id=project_id,
                user_id=user_id,
                delivery_id=delivery_id,
                status=status,
                data=delivery_data.model_copy(update=update),
                schedule_id=schedule.id,
                is_admitted=status.code == "202",
            )
        else:
            await self._complete_delivery(
                project_id=project_id,
                delivery_id=delivery_id,
                status=status,
                data=delivery_data.model_copy(update=update),
            )
        # A hidden schedule's delivery goes with the schedule, so this line is the
        # only lasting record of the outcome.
        log.info(
            "[TRIGGERS DISPATCHER] fire into session schedule=%s event=%s status=%s "
            "error=%s",
            schedule.id,
            event_id,
            status.code,
            update.get("error"),
        )
        if schedule.flags.is_hidden:
            await purge_hidden_schedule(
                dao=self.triggers_dao,
                project_id=project_id,
                schedule_id=schedule.id,
            )

    async def _wakeup_content(
        self,
        *,
        project_id: UUID,
        schedule: TriggerSchedule,
        idempotency_key: str,
    ) -> Optional[Dict[str, Any]]:
        """The request of a wake-up fire, or None when its target session is gone.
        A target with no agent references raises `ValueError`: no retry can run it."""
        session_id = schedule.data.session_id
        target = await self.session_streams_dao.get_by_session_id_including_archived(
            project_id=project_id, session_id=session_id
        )
        if (
            target is None
            or target.deleted_at is not None
            or target.archived_at is not None
        ):
            return None
        stored = await self.session_inputs_dao.fetch_by_idempotency_key(
            project_id=project_id,
            session_id=session_id,
            idempotency_key=idempotency_key,
        )
        if stored is not None:
            return stored.content
        references = keyed_references(target.references)
        if not references:
            raise ValueError("The target session has no agent to run.")
        return wakeup_content(
            session_input=schedule.data.session_input,
            references=references,
            set_at=schedule.created_at,
            sent_at=datetime.now(timezone.utc),
        )

    async def _run(
        self,
        *,
        project_id: UUID,
        entity: Union[TriggerSubscription, TriggerSchedule],
        event_id: str,
        event: Dict[str, Any],
        next_try: Optional[NextTry] = None,
    ) -> None:
        """Shared path once a subscription/schedule is cleared to fire: claim the
        delivery row, resolve inputs + references, invoke the bound workflow, and
        complete the delivery.

        The claim is the ONLY thing that authorizes an invoke: it is an atomic
        ``INSERT ... ON CONFLICT DO NOTHING ... RETURNING`` on the same unique key
        (project_id, subscription_id|schedule_id, event_id) the caller's earlier
        dedup pre-check reads. Two concurrent ticks/deliveries for the same event
        both reach `_run`, but only the one whose INSERT lands may invoke — the
        other's claim returns false and it returns immediately. Every subsequent
        write in this method UPDATEs that same claimed row by id (never inserts),
        so a delivery-write failure after a successful invoke cannot look like "no
        row exists" to a retry and cause a re-invoke.
        """
        is_subscription = isinstance(entity, TriggerSubscription)

        # No principal (created by a pod before M2, or a creatorless row the backfill
        # paused): refuse and pause. The principal is never rebuilt from created_by_id.
        if entity.principal is None:
            await self._refuse(
                project_id=project_id,
                entity=entity,
                event_id=event_id,
                reason="missing_principal",
                error=missing_principal_error(
                    next_step="Save the trigger again, then start it."
                ),
            )
            return

        delivery_id = uuid_compat.uuid7()
        session_id = uuid4().hex
        user_id = entity.created_by_id
        kind = (
            SessionTriggerKind.subscription
            if is_subscription
            else SessionTriggerKind.schedule
        )

        # Build the request and resolve its target BEFORE the claim, so the principal
        # is checked against the revision that will run. A build or resolution failure
        # is still recorded on a claimed delivery (400), as before.
        delivery_data = TriggerDeliveryData(session_id=session_id)
        request: Optional[WorkflowServiceRequest] = None
        failure: Optional[str] = None
        target = None
        try:
            context = self._build_context(
                event=event,
                entity=entity,
                project_id=project_id,
            )
            # Schedules have a synthetic event; only subscriptions record it.
            recorded_event = context["event"] if is_subscription else None
            delivery_data = TriggerDeliveryData(
                session_id=session_id, event=recorded_event
            )
            template = entity.data.inputs_fields
            inputs = resolve_target_fields(
                template if template is not None else "$", context
            )
            inputs = inputs if isinstance(inputs, dict) else {"value": inputs}
            if is_subscription:
                inputs = compose_event_inputs(
                    inputs,
                    context=context,
                    include_event=entity.data.include_event,
                )
            references = (
                {
                    k: ref.model_dump(mode="json", exclude_none=True)
                    for k, ref in entity.data.references.items()
                }
                if entity.data.references
                else None
            )
            if not references:
                raise ValueError("Entity has no bound workflow reference")
            selector = (
                entity.data.selector.model_dump(mode="json", exclude_none=True)
                if entity.data.selector
                else None
            )
            delivery_data = TriggerDeliveryData(
                session_id=session_id,
                event_key=entity.data.event_key,
                references=entity.data.references,
                inputs=inputs,
                event=recorded_event,
            )
            request = WorkflowServiceRequest(
                references=references,
                selector=selector,
                session_id=session_id,
                data=WorkflowRequestData(inputs=inputs),
            )
            target = await self.workflows_service.resolve_request_target(
                project_id=project_id,
                request=request,
            )
            if target is None:
                raise ValueError("The bound workflow reference resolves to no revision")
        except Exception as e:
            if is_transient_database_error(e):
                raise
            failure = str(e)

        if failure is None and target is not None and target.archived:
            await self._refuse(
                project_id=project_id,
                entity=entity,
                event_id=event_id,
                reason="agent_deleted",
                error=_agent_deleted_error(),
                recorded_event=delivery_data.event,
            )
            return

        envelope = None
        own_schedule_policy: Optional[AccessPolicy] = None
        if failure is None:
            envelope = stored_work_envelope(
                principal=entity.principal,
                organization_id=await self._organization_id(project_id=project_id),
                project_id=project_id,
                origin=(
                    RunOrigin.SUBSCRIPTION if is_subscription else RunOrigin.SCHEDULE
                ),
                origin_id=str(entity.id),
                created_by_id=entity.created_by_id,
            )
            # The target resolved above is the one checked and the one that runs
            # (the stored `artifact_id` is a pause index, never read here). The
            # admission logs a refusal with the run context (origin, trigger id).
            own_schedule_policy = await self._own_schedule_policy(
                project_id=project_id, entity=entity, artifact_id=target.artifact_id
            )
            try:
                await self.run_admission.admit(
                    envelope=envelope,
                    session_id=None,
                    agent_artifact_id=target.artifact_id,
                    boundary=TRIGGER_DISPATCH_BOUNDARY,
                    starts_own_schedule=own_schedule_policy is not None,
                )
            except AdmissionDenied as denied:
                decision = denied.decision
                await self._refuse(
                    project_id=project_id,
                    entity=entity,
                    event_id=event_id,
                    reason="access_denied",
                    error=access_denied_error(
                        decision=decision,
                        principal_kind=entity.principal.kind,
                        project_id=project_id,
                    ),
                    recorded_event=delivery_data.event,
                )
                return

            if await self._waits_for_owner(
                project_id=project_id, entity=entity, envelope=envelope, target=target
            ):
                await self._refuse(
                    project_id=project_id,
                    entity=entity,
                    event_id=event_id,
                    reason=UNCONFIRMED_CHANGE_REASON,
                    error=_unconfirmed_change_error(),
                    recorded_event=delivery_data.event,
                )
                return

        claimed = await self.session_claims_dao.claim_trigger_delivery(
            project_id=project_id,
            user_id=user_id,
            event_id=event_id,
            session_id=session_id,
            attribution=SessionTriggerAttribution(
                configuration_id=entity.id,
                kind=kind,
                delivery_id=delivery_id,
                channel_binding_id=(
                    entity.principal.id if own_schedule_policy is not None else None
                ),
            ),
            envelope=envelope,
            access=own_schedule_policy
            or self.sharing_service.initial_policy(
                principal=entity.principal,
                origin=(
                    RunOrigin.SUBSCRIPTION if is_subscription else RunOrigin.SCHEDULE
                ),
                sender_user_id=None,
                kind=SharedItemKind.SESSION,
            ),
        )
        if not claimed:
            log.info(
                "[TRIGGERS DISPATCHER] claim lost for entity=%s event=%s — already "
                "claimed/delivered, skipping invoke",
                entity.id,
                event_id,
            )
            return

        if failure is not None:
            await self._complete_delivery(
                project_id=project_id,
                delivery_id=delivery_id,
                status=Status(code="400", message="failed"),
                data=delivery_data.model_copy(update={"error": failure}),
            )
            await self._abandon_claimed_session(
                project_id=project_id, session_id=session_id
            )
            return

        if self._dispatch_fn is not None:
            # Detached completion means the runner accepted ownership. The API has no durable
            # callback for the run's later terminal outcome, so this delivery remains 202.
            try:
                run_id = await self._dispatch_fn(
                    project_id=project_id,
                    user_id=user_id,
                    request=request,
                    envelope=envelope,
                )
            except Exception as e:
                skipped = (
                    _needs_setup_details(e.failure_code, e.failure_details)
                    if isinstance(e, WorkflowDetachedStartRejected)
                    else None
                )
                if skipped is not None:
                    await self._skip_delivery(
                        project_id=project_id,
                        delivery_id=delivery_id,
                        session_id=session_id,
                        delivery_data=delivery_data,
                        error=skipped,
                    )
                    log.info(
                        "[TRIGGERS DISPATCHER] skipped entity=%s event=%s: agent needs setup",
                        entity.id,
                        event_id,
                    )
                    return
                is_retried = next_try is not None and start_can_be_retried(e)
                log.error(
                    "[TRIGGERS DISPATCHER] detached invoke failed: %s",
                    e,
                    is_retried=is_retried,
                    exc_info=True,
                )
                await self._complete_delivery(
                    project_id=project_id,
                    delivery_id=delivery_id,
                    status=_failed_start_status(e, is_retried=is_retried),
                    data=delivery_data.model_copy(update={"error": str(e)}),
                )
                # An agent that may be at work keeps its session, so its work shows.
                if not start_may_have_run(e):
                    await self._abandon_claimed_session(
                        project_id=project_id, session_id=session_id
                    )
                if is_retried:
                    await next_try()
                return
            await self._complete_delivery(
                project_id=project_id,
                delivery_id=delivery_id,
                status=Status(code="202", message="dispatched"),
                data=delivery_data.model_copy(update={"result": {"run_id": run_id}}),
            )
            log.info(
                "[TRIGGERS DISPATCHER] detached dispatch entity=%s event=%s run_id=%s",
                entity.id,
                event_id,
                run_id,
            )
            return

        try:
            response = await self.workflows_service.invoke_workflow(
                project_id=project_id,
                user_id=user_id,
                request=request,
                envelope=envelope,
                run_deadline=None,
            )
        except Exception as e:
            log.error("[TRIGGERS DISPATCHER] invoke failed: %s", e, exc_info=True)
            await self._complete_delivery(
                project_id=project_id,
                delivery_id=delivery_id,
                status=_failed_start_status(e, is_retried=False),
                data=delivery_data.model_copy(update={"error": str(e)}),
            )
            return

        status_obj = getattr(response, "status", None)
        status_code = getattr(status_obj, "code", None)
        outputs = getattr(response, "outputs", None) or getattr(
            getattr(response, "data", None), "outputs", None
        )

        skipped = _needs_setup_details(
            getattr(status_obj, "failure_code", None),
            getattr(status_obj, "details", None),
        )
        if skipped is not None:
            await self._skip_delivery(
                project_id=project_id,
                delivery_id=delivery_id,
                session_id=session_id,
                delivery_data=delivery_data,
                error=skipped,
            )
            return

        if status_code not in (None, 200):
            await self._complete_delivery(
                project_id=project_id,
                delivery_id=delivery_id,
                status=Status(code=str(status_code), message="failed"),
                data=delivery_data.model_copy(
                    update={
                        "error": getattr(status_obj, "message", None)
                        or "Workflow failed",
                        "result": {
                            "trace_id": getattr(response, "trace_id", None),
                            "span_id": getattr(response, "span_id", None),
                        },
                    }
                ),
            )
            return

        await self._complete_delivery(
            project_id=project_id,
            delivery_id=delivery_id,
            status=Status(code="200", message="success"),
            data=delivery_data.model_copy(
                update={
                    "result": {
                        "trace_id": getattr(response, "trace_id", None),
                        "span_id": getattr(response, "span_id", None),
                        "outputs": outputs,
                    }
                }
            ),
        )
        log.info(
            "[TRIGGERS DISPATCHER] dispatch complete entity=%s event=%s status=200",
            entity.id,
            event_id,
        )

    async def _own_schedule_policy(
        self,
        *,
        project_id: UUID,
        entity: Union[TriggerSubscription, TriggerSchedule],
        artifact_id: UUID,
    ) -> Optional[AccessPolicy]:
        """The policy of the session that a channel binding's own schedule of a private
        agent starts: private to the agent's owner. None for every other trigger, and
        when the schedule runs another agent than the one the binding serves. The
        admission still checks that the agent's owner created the binding and is an
        active member."""
        if (
            not isinstance(entity, TriggerSchedule)
            or entity.principal.kind != PrincipalKind.INSTALLATION
            or self.channels_dao is None
        ):
            return None
        policy = await channel_session_policy(
            project_id=project_id, agent_artifact_id=artifact_id
        )
        if policy.visibility != Visibility.PRIVATE:
            return None
        binding = await self.channels_dao.fetch_agent(
            project_id=project_id, agent_id=entity.principal.id
        )
        if binding is None:
            return None
        try:
            served_artifact_id = await self.workflows_service.resolve_agent_artifact_id(
                project_id=project_id,
                references=channel_agent_references(binding.data.references),
            )
        except (AgentReferenceUnresolved, SharedItemNotFound):
            return None
        return policy if served_artifact_id == artifact_id else None

    async def _waits_for_owner(
        self,
        *,
        project_id: UUID,
        entity: Union[TriggerSubscription, TriggerSchedule],
        envelope: Any,
        target: Any,
    ) -> bool:
        """True when `target` was committed by someone other than the user the
        trigger's owner acts as, and the owner has not confirmed it."""
        owner_id = await self.access_service.acting_user_id(
            authority=envelope.authority
        )
        if not needs_owner_confirmation(
            owner_id=owner_id, meta=entity.meta, target=target
        ):
            return False
        log.info(
            "[triggers] revision waits for the owner",
            trigger_id=str(entity.id),
            project_id=str(project_id),
            revision_id=str(target.revision_id),
            author_id=str(target.author) if target.author else None,
        )
        return True

    async def _skip_delivery(
        self,
        *,
        project_id: UUID,
        delivery_id: Any,
        session_id: Any,
        delivery_data: Any,
        error: AgentError,
    ) -> None:
        """Record a fire the agent could not run (needs setup) and keep the trigger on."""
        await self._complete_delivery(
            project_id=project_id,
            delivery_id=delivery_id,
            status=Status(code=SKIPPED_STATUS_CODE, message=SKIPPED_STATUS_MESSAGE),
            data=delivery_data.model_copy(
                update={"error": error.message, "error_details": error}
            ),
        )
        await self._abandon_claimed_session(
            project_id=project_id, session_id=session_id
        )

    async def _organization_id(self, *, project_id: UUID) -> UUID:
        organization_id = await self.access_service.project_organization_id(
            project_id=project_id
        )
        if organization_id is None:
            raise ValueError(f"project {project_id} has no organization")
        return organization_id

    async def _refuse(
        self,
        *,
        project_id: UUID,
        entity: Union[TriggerSubscription, TriggerSchedule],
        event_id: str,
        reason: str,
        error: AgentError,
        recorded_event: Optional[Dict[str, Any]] = None,
    ) -> None:
        """A refused delivery (status failed, `error` the message, `error_details` the
        envelope) and the trigger paused, in one DAO transaction. A repeated event
        writes nothing."""

        is_subscription = isinstance(entity, TriggerSubscription)
        await self.triggers_dao.refuse_delivery(
            project_id=project_id,
            user_id=entity.created_by_id,
            delivery=TriggerDeliveryCreate(
                id=uuid_compat.uuid7(),
                subscription_id=entity.id if is_subscription else None,
                schedule_id=None if is_subscription else entity.id,
                event_id=event_id,
                status=Status(code="403", message="failed"),
                data=TriggerDeliveryData(
                    event_key=entity.data.event_key,
                    references=entity.data.references,
                    error=error.message,
                    error_details=error,
                    event=recorded_event,
                ),
            ),
            reason=reason,
        )
        log.info(
            "[triggers] paused",
            trigger_kind="subscription" if is_subscription else "schedule",
            trigger_id=str(entity.id),
            project_id=str(project_id),
            principal_kind=entity.principal.kind.value if entity.principal else None,
            principal_id=str(entity.principal.id) if entity.principal else None,
            reason=reason,
        )

    async def _write_subscription_delivery_if_live(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        delivery_id: UUID,
        subscription_id: Optional[UUID],
        schedule_id: Optional[UUID],
        event_id: str,
        status: Status,
        data: TriggerDeliveryData,
    ) -> None:
        written = await self.triggers_dao.write_subscription_delivery_if_live(
            project_id=project_id,
            user_id=user_id,
            delivery=TriggerDeliveryCreate(
                id=delivery_id,
                subscription_id=subscription_id,
                schedule_id=schedule_id,
                event_id=event_id,
                status=status,
                data=data,
            ),
        )
        if written is None:
            # The subscription went inactive/was deleted between the dispatcher's
            # gate check and this write — not an error, but a silent no-op here
            # otherwise looks identical to a normal write from the logs alone.
            log.info(
                "[TRIGGERS DISPATCHER] delivery write skipped — subscription %s "
                "is no longer live/active (event=%s)",
                subscription_id,
                event_id,
            )

    async def _abandon_claimed_session(
        self,
        *,
        project_id: UUID,
        session_id: str,
    ) -> None:
        """Soft-delete the session_streams row `_run`'s claim inserted, when dispatch
        fails before a turn ever starts. Its `flags` are NULL at claim time — the
        orphan sweep only matches `is_alive: true` — so left alone it becomes a
        permanent, un-sweepable phantom session (P0-3)."""
        try:
            await self.session_claims_dao.abandon_claimed_session(
                project_id=project_id, session_id=session_id
            )
        except Exception:
            log.error(
                "[TRIGGERS DISPATCHER] failed to abandon claimed session=%s",
                session_id,
                exc_info=True,
            )

    async def _complete_delivery(
        self,
        *,
        project_id: UUID,
        delivery_id: UUID,
        status: Status,
        data: TriggerDeliveryData,
    ) -> None:
        """Complete a row `_run` already claimed — an UPDATE by id, never a fresh
        INSERT, so a write failure here cannot look like "no delivery yet" to a
        retry (see `_run`'s claim-then-update contract)."""
        await self.triggers_dao.update_delivery(
            project_id=project_id,
            delivery_id=delivery_id,
            status=status,
            data=data,
        )
