"""Inbox dispatcher — asyncio side of the channels inbound pipeline.

Entity-agnostic and self-contained: routes one already-recorded
`channel_inbox_events` row through resolution, backlog composition, and a
detached invoke, driven directly by tests without a broker. The taskiq entry
point (`tasks/taskiq/channels/inbox_worker.py`) is the thin wrapper around this.

Calls only the four `ChannelsService` routing methods (`resolve`,
`compose_input`, `open_turn`, `settle_turn`) — routing detail (grants, policy,
thread get-or-create) stays inside the service.
"""

import asyncio
from datetime import datetime, timezone
from functools import partial
import mimetypes
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple
from uuid import UUID, uuid4, uuid5

from oss.src.core.access.dtos import (
    PrincipalKind,
    PrincipalRef,
    RunAuthority,
    RunContext,
    RunEnvelope,
    RunOrigin,
    RunSender,
)
from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.principals import approval_from_request
from oss.src.core.access.service import get_access_service
from oss.src.core.access.types import AccessDenied
from oss.src.core.sharing.admission import CHANNEL_TURN_BOUNDARY, RunAdmission
from oss.src.core.sharing.types import AdmissionDenied
from oss.src.core.channels.commands import (
    COMMAND_NEW,
    COMMAND_SESSIONS,
    COMMAND_STOP,
    COMMAND_USE,
    CommandArgumentInvalid,
    CommandNotOffered,
    dispatch_command,
    parse_command,
)
from oss.src.core.channels.dtos import (
    CHANNEL_TRIGGER_NEVER_SENT,
    CHANNEL_TRIGGER_RETRYING,
    CHANNEL_TRIGGER_START_REJECTED,
    ChannelCapabilities,
    ChannelConnection,
    ChannelDeliveryState,
    ChannelEventKind,
    ChannelInboxEvent,
    ChannelInboxEventQuery,
    ChannelKeyGrain,
    ChannelOutboxEventCreate,
    ChannelOutboxEventData,
    ChannelRefusal,
    ChannelRefusalReason,
    ChannelResolution,
    ChannelSpaceKind,
    ChannelThreadCreate,
    ChannelThreadData,
    ChannelTriggerState,
    ChannelTurnInput,
)
from oss.src.core.channels.queue import ChannelQueueDecision, ChannelSessionQueue
from oss.src.core.channels.render.dtos import RenderItem
from oss.src.core.channels.render.render import (
    OPTED_IN_TEXT,
    OPTED_OUT_TEXT,
    REFUSED_CHANNEL_TEXT,
    REFUSED_DIRECT_MESSAGE_TEXT,
    REFUSED_SENDER_TEXT,
    STOPPED_TEXT,
    UNSUPPORTED_TEXT,
    render_busy,
    render_failed_start,
    render_notice,
)
from oss.src.core.channels.utils import canonical_json, compose_outbox_key
from oss.src.core.workflows.dtos import (
    WorkflowServiceRequest,
    WorkflowServiceRequestData,
)
from oss.src.core.workflows.types import (
    WorkflowDetachedStartFailed,
    WorkflowDetachedStartNeverSent,
    WorkflowDetachedStartRejected,
    before_start_is_sent,
    start_can_be_retried,
)
from oss.src.core.channels.fill import run_backfill
from oss.src.core.channels.service import ChannelsService
from oss.src.core.channels.types import (
    ChannelAnswerRefused,
    ChannelConnectionNotFound,
    ChannelsError,
    ChannelThreadNotFound,
)
from oss.src.core.shared.dtos import Status
from oss.src.core.channels.identity import (
    ChannelIdentityService,
    compose_external_user_key,
)
from oss.src.core.sessions.attachments.media import classify
from oss.src.core.sessions.attachments.service import SessionAttachmentsService
from oss.src.core.sessions.attachments.types import AttachmentTooLarge
from oss.src.core.sessions.commands.service import SessionCommandsService
from oss.src.core.sessions.commands.types import InteractionResponseConflict
from oss.src.core.workflows.service import WorkflowsService
from oss.src.tasks.asyncio.channels.conversation_lock import conversation_lock
from oss.src.tasks.taskiq.shared.retries import NextTry
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

# On the next try of a message: the chat already said that the message arrived.
RECEIVED_LABEL = "received"

# Bounds the retry-on-refusal loop. With the session queue wired, a refusal
# re-admits the message, which queues it behind the turn that won the race;
# without it, the refusal is retried with backoff and then answered once, so
# a worker process never spins forever and the chat never hears silence.
_MAX_INVOKE_ATTEMPTS = 5
_RETRY_BACKOFF_SECONDS = 0.5

InvokeFn = Callable[..., Awaitable[str]]

# the runner's refusal of a second turn on a running session, as the workflow
# service reports it in the first frame of a detached start
_TURN_IN_USE_CODE = "session_turn_in_use"

# the refusal note's outbox key: person, place, reason and day
_REFUSAL_NOTE_NAMESPACE = UUID("6f1d2a7c-3b8e-5c41-9a0d-c2e7b5f48a13")

# answers one parked session interaction: (project_id, user_id, interaction_id, answer).
# True when this answer continues the run; `ChannelAnswerRefused` when it may not.
RespondInteractionFn = Callable[..., Awaitable[bool]]


class TurnRefused(Exception):
    """Raised by an `invoke_fn` when the runner refuses an overlapping turn.

    The real signal is `SessionTurnInUse`, owned by `core/sessions/streams`,
    not a channels type. It reaches the default invoke function
    (`_invoke_via_workflows_service`) either as that exception or, through
    the workflow service, as a detached-start failure carrying its
    `session_turn_in_use` code; both are re-raised as this marker.
    """


class InboxDispatcher:
    """Resolves and runs one already-logged inbound event against its
    addressed agent, if any."""

    def __init__(
        self,
        *,
        channels_service: ChannelsService,
        run_admission: RunAdmission,
        workflows_service: Optional[WorkflowsService] = None,
        identity_service: Optional[ChannelIdentityService] = None,
        commands_service: Optional[SessionCommandsService] = None,
        invoke_fn: Optional[InvokeFn] = None,
        respond_interaction_fn: Optional[RespondInteractionFn] = None,
        session_queue: Optional[ChannelSessionQueue] = None,
        attachments_service: Optional[SessionAttachmentsService] = None,
    ):
        self.channels_service = channels_service
        # Admits each turn (the installation and the bound agent) right before the
        # invoke; a refusal settles the trigger failed with the failed-start reply.
        self.run_admission = run_admission
        self.workflows_service = workflows_service
        # None means the turn runs as the agent's creator, not the sender.
        self.identity_service = identity_service
        # None means `!stop` is not offered; commands.dispatch_command raises
        # CommandNotOffered before ever touching this attribute either way.
        self.commands_service = commands_service
        # `invoke_fn` overrides the default entirely (tests inject a fake
        # here); otherwise the default closes over `workflows_service`.
        self._invoke_fn = invoke_fn or self._invoke_via_workflows_service
        # answers a parked session interaction (an approval card's click or
        # typed reply) through the sessions respond path; None means this
        # deployment has no wiring for it and the click is logged and dropped
        self._respond_interaction_fn = respond_interaction_fn
        # None means a follow-up to a running turn cannot be queued; it is
        # retried, then answered with one "still working" reply.
        self.session_queue = session_queue
        # Stores an inbound image or document as a session attachment for the
        # agent. None means files reach the agent as a short note instead.
        self.attachments_service = attachments_service

    async def dispatch(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
        channel: str,
        external_id: str,
        next_try: Optional[NextTry] = None,
        is_retry: bool = False,
        is_received: bool = False,
    ) -> None:
        """Entry point from the taskiq task: look up the already-recorded row
        by `(connection_id, external_id)`, then run the chain.

        `next_try` stores the next try of this task, None on the last one. It is used
        when the agent provably did not start: a failure before the turn is claimed, or
        a start that never reached the workflow service. The claim stops any other
        event from a second start. `is_received` says that an earlier try already posted
        that the message arrived."""

        event: Optional[ChannelInboxEvent] = None
        try:
            event = await self._fetch_event(
                project_id=project_id,
                connection_id=connection_id,
                external_id=external_id,
            )
            if event is not None:
                await self.dispatch_event(
                    project_id=project_id,
                    connection_id=connection_id,
                    event=event,
                    next_try=next_try,
                    is_retry=is_retry,
                    is_received=is_received,
                )
        except ChannelConnectionNotFound:
            raise
        except Exception:
            if next_try is None:
                raise
            log.error(
                "[INBOX DISPATCHER] dispatch failed; it is tried again",
                external_id=external_id,
                exc_info=True,
            )
            await next_try()
        finally:
            if (
                is_retry
                and event is not None
                and not (next_try is not None and next_try.is_stored)
            ):
                await self._close_waiting_turns(
                    project_id=project_id, event_id=event.id
                )

    @staticmethod
    def _log_not_repeated(event: ChannelInboxEvent) -> None:
        """A late command or answer could hit a newer turn or a newer card, and a message
        that may have reached the agent could reach it twice."""
        log.info("[INBOX DISPATCHER] event=%s is not tried again", event.id)

    async def _close_waiting_turns(self, *, project_id: UUID, event_id: UUID) -> None:
        try:
            await self.channels_service.close_waiting_turns(
                project_id=project_id, event_id=event_id
            )
        except Exception:  # pylint: disable=broad-exception-caught
            log.error(
                "[INBOX DISPATCHER] waiting turns not closed event=%s",
                event_id,
                exc_info=True,
            )

    async def _fetch_event(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
        external_id: str,
    ) -> Optional[ChannelInboxEvent]:
        events = await self.channels_service.query_inbox_events(
            project_id=project_id,
            event=ChannelInboxEventQuery(
                connection_id=connection_id,
                external_id=external_id,
            ),
        )
        if not events:
            log.info(
                "[INBOX DISPATCHER] no logged event for connection=%s external_id=%s",
                connection_id,
                external_id,
            )
            return None
        return events[0]

    async def _answer_interaction(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
        event: ChannelInboxEvent,
        resolution: ChannelResolution,
    ) -> bool:
        """True when this answer continues the run. Raises `ChannelAnswerRefused` when
        the run may not continue."""
        interaction_id = resolution.answered_interaction_id
        assert interaction_id is not None
        if self._respond_interaction_fn is None:
            log.error(
                "[INBOX DISPATCHER] event=%s answered interaction=%s but no "
                "respond path is wired -- the approval stays parked",
                event.id,
                interaction_id,
            )
            return False
        user_id, external_user_key = await self._invoking_identity(
            project_id=project_id,
            connection_id=connection_id,
            event=event,
            resolution=resolution,
        )
        # The installation answered; the approver names the binding, the linked user
        # and the external sender key.
        # A channel answer has no request credential.
        approved_by = approval_from_request(
            principal=PrincipalRef(
                kind=PrincipalKind.INSTALLATION, id=resolution.agent.id
            ),
            credential_kind=None,
            user_id=user_id,
            external_key=external_user_key,
        )
        # The answer belongs to the parked interaction, never to a later turn
        # as conversation. Marked before the response is admitted: a failure
        # after admission could only be logged, and the answer would reach
        # the agent again on the next mention.
        await self.channels_service.mark_event_consumed(
            project_id=project_id, event_id=event.id
        )
        approved = (resolution.resolved_token or "").rsplit(":", 1)[-1] == "approve"
        refused: Optional[ChannelAnswerRefused] = None
        # The decision only. An answer's `message` is replayed to the agent as
        # a user turn after the tool result, and here it could only ever be the
        # button label: the agent read the user saying "Approve" and replied to
        # it ("What would you like me to approve?", live QA 2026-09-23).
        try:
            continues = await self._respond_interaction_fn(
                project_id=project_id,
                user_id=user_id or resolution.agent.created_by_id,
                interaction_id=UUID(interaction_id),
                answer={"approved": approved},
                approved_by=approved_by,
            )
        except ChannelAnswerRefused as error:
            continues, refused = False, error
        except InteractionResponseConflict as conflict:
            # Closed already: answered in Agenta, or its run was stopped. The
            # answer can never apply, so it is dropped, not retried.
            log.info(
                "[INBOX DISPATCHER] event=%s answered a closed interaction=%s: %s",
                event.id,
                interaction_id,
                conflict.code,
            )
            await self.channels_service.set_pending_choice(
                project_id=project_id,
                thread_id=resolution.thread.id,
                pending_choice=None,
                expected_interaction_id=interaction_id,
            )
            return False
        # Clear only the answered card; a continuation may already have parked
        # on a newer interaction while the response admission was returning.
        await self.channels_service.set_pending_choice(
            project_id=project_id,
            thread_id=resolution.thread.id,
            pending_choice=None,
            expected_interaction_id=interaction_id,
        )
        try:
            await self.channels_service.dismiss_approval_choices(
                project_id=project_id,
                connection_id=connection_id,
                thread=resolution.thread,
                interaction_id=interaction_id,
                approved=approved,
                answered_by=event.data.processed.sender,
            )
        except Exception:  # UI cleanup must not replay an admitted decision.
            log.warning(
                "[CHANNELS] could not dismiss resolved approval controls", exc_info=True
            )
        log.info(
            "[INBOX DISPATCHER] event=%s answered interaction=%s approved=%s",
            event.id,
            interaction_id,
            approved,
        )
        if refused is not None:
            raise refused
        return continues

    async def _post_received(
        self, *, connection: ChannelConnection, resolution: ChannelResolution
    ) -> None:
        """Best-effort: a run never waits for, or fails on, this message."""

        try:
            adapter = self.channels_service.adapter_registry.get(connection.channel)
            await adapter.post_received(
                connection=connection,
                locator=resolution.thread.data.external_locator or {},
            )
        except Exception as exc:  # noqa: BLE001
            log.warning(
                "[INBOX DISPATCHER] first message not posted thread=%s: %s",
                resolution.thread.id,
                str(exc)[:200],
            )

    async def _invoking_user_id(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
        event: ChannelInboxEvent,
        resolution,
    ) -> Optional[UUID]:
        """The platform sender's linked account. None means unlinked or
        unconfigured — the caller falls back to the agent's creator, which
        is attribution's stand-in, not its mechanism."""

        user_id, _ = await self._invoking_identity(
            project_id=project_id,
            connection_id=connection_id,
            event=event,
            resolution=resolution,
        )
        return user_id

    async def _invoking_identity(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
        event: ChannelInboxEvent,
        resolution,
    ) -> Tuple[Optional[UUID], Optional[str]]:
        """`(linked user id, external sender key)`. Both None when identity is not
        configured or the event names no sender."""

        if self.identity_service is None:
            return None, None

        platform_user_id = (event.data.processed.sender or {}).get("id")
        if not platform_user_id:
            return None, None

        connection = await self.channels_service.fetch_connection(
            project_id=project_id,
            connection_id=connection_id,
        )
        if connection is None:
            raise ChannelConnectionNotFound(connection_id=connection_id)

        capabilities = await self.channels_service.fetch_capabilities(
            channel=connection.channel,
            connection=connection,
        )

        # scope_id comes from the first `identity.keys[space]` field, which is
        # the one that bounds the scope (Slack: "team"), not from `scope`'s
        # own name ("workspace") — that names the boundary, not a locator key.
        space_keys = capabilities.identity.keys.get(ChannelKeyGrain.SPACE) or []
        locator = event.data.external_locator or {}
        scope_id = locator.get(space_keys[0]) if space_keys else None

        external_user_key = compose_external_user_key(
            capabilities,
            str(platform_user_id),
            scope_id=str(scope_id) if scope_id is not None else None,
        )

        link = await self.identity_service.resolve_link(
            project_id=project_id,
            connection_id=connection_id,
            external_user_key=external_user_key,
        )

        return (link.user_id if link is not None else None), external_user_key

    async def _installation_envelope(
        self,
        *,
        resolution: ChannelResolution,
        organization_id: UUID,
        project_id: UUID,
        linked_user_id: Optional[UUID],
        external_user_key: Optional[str],
        run_id: Optional[str],
    ) -> RunEnvelope:
        """The channel turn runs as the installation (the binding), with the linked
        user's role when the sender is linked, else the binding creator's (today's
        authority). The sender is attribution only."""

        principal = PrincipalRef(
            kind=PrincipalKind.INSTALLATION, id=resolution.agent.id
        )
        sender = (
            RunSender(user_id=linked_user_id, external_key=external_user_key)
            if linked_user_id is not None or external_user_key
            else None
        )
        return RunEnvelope(
            authority=RunAuthority(
                principal=principal,
                organization_id=organization_id,
                project_id=project_id,
                linked_user_id=linked_user_id,
            ),
            context=RunContext(
                run_id=run_id,
                origin=RunOrigin.INSTALLATION,
                origin_id=str(resolution.agent.id),
            ),
            sender=sender,
        )

    async def _organization_id(self, *, project_id: UUID) -> UUID:
        organization_id = await get_access_service().project_organization_id(
            project_id=project_id
        )
        if organization_id is None:
            raise ChannelConnectionNotFound(connection_id=project_id)
        return organization_id

    async def _dispatch_command(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
        event: ChannelInboxEvent,
        resolution: ChannelResolution,
        capabilities,
        parsed,
    ) -> None:
        """Routes an already-parsed command; never opens a turn.

        `user_id` falls back to the agent's creator exactly like the invoke
        path, since a command still needs an actor for audit (`close_thread`)
        and for `SessionCommandsService.cancel_current_turn`.
        """

        user_id = await self._invoking_user_id(
            project_id=project_id,
            connection_id=connection_id,
            event=event,
            resolution=resolution,
        )
        user_id = user_id or resolution.agent.created_by_id

        sigil = capabilities.addressing.sigils.command or ""
        try:
            result = await dispatch_command(
                channels_service=self.channels_service,
                commands_service=self.commands_service,
                project_id=project_id,
                user_id=user_id,
                thread=resolution.thread,
                capabilities=capabilities,
                parsed=parsed,
                # Stored once, so a retry never stops the run that came after.
                received_at=event.created_at,
            )
        except (CommandNotOffered, CommandArgumentInvalid, ChannelThreadNotFound) as e:
            log.info(
                "[INBOX DISPATCHER] command=%s rejected for event=%s: %s",
                parsed.command,
                event.id,
                e,
            )
            if isinstance(e, CommandArgumentInvalid):
                ack = f"That command needs a session id, like {sigil}use:<id>."
            elif isinstance(e, ChannelThreadNotFound):
                ack = "That session is not part of this conversation."
            else:
                ack = "That command is not available here."
        else:
            if parsed.command == COMMAND_STOP:
                await self._forget_stopped(
                    project_id=project_id, event=event, resolution=resolution
                )
            ack = await self._command_ack(
                project_id=project_id,
                user_id=user_id,
                resolution=resolution,
                command=parsed.command,
                result=result,
                capabilities=capabilities,
            )
            if ack is None:
                return

        # A command is not a turn, but it is never answered with silence
        # (QA finding, 2026-09-23: `!new` closed the thread and posted
        # nothing). Keyed on the event, so a redelivered task posts once.
        await self._notify_not_started(
            project_id=project_id,
            resolution=resolution,
            turn_id=str(uuid5(event.id, "command-ack")),
            connection=await self.channels_service.fetch_connection(
                project_id=project_id,
                connection_id=connection_id,
            ),
            capabilities=capabilities,
            render=partial(render_notice, text=ack),
        )

    async def _forget_stopped(
        self,
        *,
        project_id: UUID,
        event: ChannelInboxEvent,
        resolution: ChannelResolution,
    ) -> None:
        """After a stop, the approval that was open when it arrived can no longer
        be answered, a message that waited for its next try does not start the agent,
        and the stop command itself never reaches the agent."""

        await self.channels_service.close_waiting_turns(
            project_id=project_id,
            event_id=event.id,
            thread_id=resolution.thread.id,
        )
        pending = resolution.thread.data.pending_choice
        if pending is not None and pending.posted_at <= event.created_at:
            await self.channels_service.set_pending_choice(
                project_id=project_id,
                thread_id=resolution.thread.id,
                pending_choice=None,
                expected_interaction_id=pending.interaction_id,
            )
        await self.channels_service.mark_event_consumed(
            project_id=project_id, event_id=event.id
        )

    async def _command_ack(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        resolution: ChannelResolution,
        command: str,
        result,
        capabilities: ChannelCapabilities,
    ) -> Optional[str]:
        """What the chat says about the command, or None when the end of the stopped
        run says it."""
        if command == COMMAND_NEW:
            # Open the fresh conversation now rather than on the next
            # addressing: in a channel thread a follow-up without a mention is
            # admitted only by an ACTIVE thread row, so a bare close left the
            # user's next message in that thread unanswered.
            # Best-effort: without it the next addressing still opens one.
            closed = resolution.thread
            try:
                await self.channels_service.channels_dao.create_thread(
                    project_id=project_id,
                    user_id=None,
                    thread=ChannelThreadCreate(
                        space_id=closed.space_id,
                        agent_id=closed.agent_id,
                        external_key=closed.external_key,
                        session_id=str(uuid4()),
                        data=ChannelThreadData(
                            external_locator=closed.data.external_locator,
                        ),
                    ),
                )
            except Exception:
                log.error(
                    "[INBOX DISPATCHER] could not open the new thread after !new "
                    "thread=%s",
                    closed.id,
                    exc_info=True,
                )
            return "Started a new conversation."
        if command == COMMAND_STOP:
            if not capabilities.rendering.controls.stop_shown:
                return "Stopping the current run."
            run_ends = result is not None and result.accepted and not result.was_parked
            return None if run_ends else STOPPED_TEXT
        if command == COMMAND_SESSIONS:
            # `!use` adds a row that reuses a session, so count sessions, not rows.
            count = len({thread.session_id for thread in result or []})
            noun = "session" if count == 1 else "sessions"
            return f"This conversation has {count} {noun}."
        if command == COMMAND_USE:
            # `result` is the validated target row. The newest row is the current
            # thread, so a new row that reuses the target's session switches to it.
            # Closed first: `create_thread` returns the current row while it is active.
            current = resolution.thread
            if result.session_id == current.session_id:
                return "You are already in that conversation."
            try:
                await self.channels_service.close_thread(
                    project_id=project_id,
                    user_id=user_id,
                    thread_id=current.id,
                )
                switched = await self.channels_service.channels_dao.create_thread(
                    project_id=project_id,
                    user_id=None,
                    thread=ChannelThreadCreate(
                        space_id=current.space_id,
                        agent_id=current.agent_id,
                        external_key=current.external_key,
                        session_id=result.session_id,
                        # An open approval travels with the session it parks.
                        data=ChannelThreadData(
                            external_locator=current.data.external_locator,
                            pending_choice=result.data.pending_choice,
                        ),
                    ),
                )
                # A message that opened a row between the close and the create wins.
                if switched.session_id != result.session_id:
                    raise RuntimeError("another conversation opened first")
            except Exception:
                # The next message then opens a fresh conversation, as after !new.
                log.error(
                    "[INBOX DISPATCHER] could not switch thread=%s to session=%s",
                    current.id,
                    result.session_id,
                    exc_info=True,
                )
                return "Could not switch to that conversation. Try again."
            return "Switched to that conversation."
        return "Done."

    async def _run_backfill(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
        resolution: ChannelResolution,
        capabilities,
    ) -> None:
        """Fetches this space's history once, ahead of composing the turn.

        A refusal is logged and never reaches the trigger row — no trigger
        exists yet at this point, and a backfill refusal is a per-space
        capability fact, not this turn's outcome. `is_backfilled` stays
        false, so the next addressing retries. On success this mutates
        `resolution.space.flags.is_backfilled` in place so the same
        `compose_input` call downstream sees it without a re-fetch.

        `run_backfill` returns `None` for "already backfilled", "not
        supported" and "success" alike, so whether to set the local flag is
        decided here from the capability declaration, not from that return
        value alone. `capabilities` is the caller's — same connection,
        already fetched for the command parse — so a not-supported channel
        never even re-fetches the connection.
        """

        space = resolution.space
        if space.flags.is_backfilled:
            return

        if not capabilities.fill.backfill.supported:
            return

        connection = await self.channels_service.fetch_connection(
            project_id=project_id,
            connection_id=connection_id,
        )
        if connection is None:
            return

        adapter = self.channels_service.adapter_registry.get(connection.channel)

        status = await run_backfill(
            project_id=project_id,
            channels_dao=self.channels_service.channels_dao,
            adapter=adapter,
            connection=connection,
            space=space,
            capabilities=capabilities,
        )
        if status is not None:
            log.info(
                "[INBOX DISPATCHER] backfill refused for space=%s: %s",
                space.id,
                status.message,
            )
            return

        space.flags.is_backfilled = True

    async def dispatch_event(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
        event: ChannelInboxEvent,
        next_try: Optional[NextTry] = None,
        is_retry: bool = False,
        is_received: bool = False,
    ) -> None:
        """Resolve, dispatch-or-compose, open, and invoke for one event.
        Takes an already-fetched row so tests can drive it directly, without
        a DB.

        Two parses run in sequence, neither owning the other: the agent sigil
        (inside `resolve()`, deciding which thread exists at all) runs first,
        the command sigil second — a message carrying both is unambiguous
        under that order. A matched command never opens a turn.
        """

        if is_retry and (
            event.kind is ChannelEventKind.ACTION or event.flags.is_consumed
        ):
            self._log_not_repeated(event)
            return

        routing = await self.channels_service.resolve_or_refuse(
            project_id=project_id,
            connection_id=connection_id,
            event=event,
        )
        if routing.refusal is not None:
            await self._send_refusal_note(
                project_id=project_id,
                connection_id=connection_id,
                event=event,
                refusal=routing.refusal,
            )
            return
        resolution = routing.resolution
        if resolution is None:
            # default-deny, no addressed agent, or a silent grant refusal —
            # the logged row is all there is.
            log.info(
                "[INBOX DISPATCHER] no resolution for event=%s — nothing beyond the log",
                event.id,
            )
            return

        connection = await self.channels_service.fetch_connection(
            project_id=project_id,
            connection_id=connection_id,
        )
        if connection is None:
            raise ChannelConnectionNotFound(connection_id=connection_id)

        capabilities = await self.channels_service.fetch_capabilities(
            channel=connection.channel,
            connection=connection,
        )

        if await self._handle_consent(
            project_id=project_id,
            event=event,
            resolution=resolution,
            connection=connection,
            capabilities=capabilities,
        ):
            return

        if resolution.answered_interaction_id is not None:
            if is_retry:
                self._log_not_repeated(event)
                return
            # The message answered a parked approval. The answer belongs to the
            # turn that parked, so it goes to the sessions respond path and no
            # new turn opens; the continuation's own turn events reach the
            # outbox through the thread's session as any turn does.
            # Held from before the run continues, so its answer or its next question
            # waits until this message is posted.
            async with conversation_lock(
                capabilities=capabilities, thread_id=resolution.thread.id
            ) as held:
                try:
                    continues = await self._answer_interaction(
                        project_id=project_id,
                        connection_id=connection_id,
                        event=event,
                        resolution=resolution,
                    )
                except ChannelAnswerRefused:
                    # No run follows, so nothing else tells the chat how this ended.
                    await self._notify_not_started(
                        project_id=project_id,
                        resolution=resolution,
                        turn_id=str(uuid5(event.id, "answer-refused")),
                        connection=connection,
                        capabilities=capabilities,
                        render=render_failed_start,
                    )
                    return
                if continues and held:
                    await self._post_received(
                        connection=connection, resolution=resolution
                    )
            return

        if _only_unsupported(event):
            # A voice note, a video, a sticker: nothing the agent can read.
            # One fixed reply, keyed on the event so a redelivery sends none.
            await self._notify_not_started(
                project_id=project_id,
                resolution=resolution,
                turn_id=str(uuid5(event.id, "unsupported")),
                connection=connection,
                capabilities=capabilities,
                render=partial(render_notice, text=UNSUPPORTED_TEXT),
            )
            return

        parsed = parse_command(
            content=event.data.processed.content,
            capabilities=capabilities,
        )
        if parsed is not None:
            if is_retry:
                self._log_not_repeated(event)
                return
            await self._dispatch_command(
                project_id=project_id,
                connection_id=connection_id,
                event=event,
                resolution=resolution,
                capabilities=capabilities,
                parsed=parsed,
            )
            return

        if is_retry and not await self.channels_service.can_start_again(
            project_id=project_id,
            resolution=resolution,
            event=event,
            capabilities=capabilities,
        ):
            self._log_not_repeated(event)
            return

        await self._run_backfill(
            project_id=project_id,
            connection_id=connection_id,
            resolution=resolution,
            capabilities=capabilities,
        )

        turn_input = await self.channels_service.compose_input(
            project_id=project_id,
            resolution=resolution,
            event_id=event.id,
            capabilities=capabilities,
        )

        # Everything that can still fail runs before the trigger is claimed: a
        # claimed trigger makes the task retry return early, so a failure
        # between the claim and the invoke would drop the mention for good.
        user_id, external_user_key = await self._invoking_identity(
            project_id=project_id,
            connection_id=connection_id,
            event=event,
            resolution=resolution,
        )
        organization_id = await self._organization_id(project_id=project_id)
        turn_input.content, notes = await self._attach_media(
            project_id=project_id,
            connection=connection,
            resolution=resolution,
            sent_at=event.sent_at or event.created_at,
            user_id=user_id or resolution.agent.created_by_id,
            content=turn_input.content,
        )
        if notes and turn_input.display_content is not None:
            # a file that could not be read must stay visible in the chat too
            turn_input.display_content = "\n".join(
                filter(None, [turn_input.display_content, *notes])
            )

        turn_id = str(uuid4())
        envelope = await self._installation_envelope(
            resolution=resolution,
            organization_id=organization_id,
            project_id=project_id,
            linked_user_id=user_id,
            external_user_key=external_user_key,
            run_id=turn_id,
        )

        trigger = await self.channels_service.open_turn(
            project_id=project_id,
            resolution=resolution,
            turn_id=turn_id,
            event_id=event.id,
        )
        if trigger is None:
            # (thread_id, event_id) already claimed by a concurrent worker
            # racing the same addressing — the other one invokes.
            log.info(
                "[INBOX DISPATCHER] trigger claim lost for event=%s thread=%s",
                event.id,
                resolution.thread.id,
            )
            return

        if connection.channel == "slack":
            adapter = self.channels_service.adapter_registry.get(connection.channel)
            await adapter.set_message_status(
                connection=connection,
                locator=event.data.external_locator,
                status="received",
            )
        await self._invoke_with_retry(
            project_id=project_id,
            resolution=resolution,
            turn_input=turn_input,
            turn_id=turn_id,
            trigger_id=trigger.id,
            user_id=user_id,
            connection=connection,
            capabilities=capabilities,
            request_locator=event.data.external_locator,
            envelope=envelope,
            next_try=next_try,
            is_received=is_received,
        )

    async def _send_refusal_note(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
        event: ChannelInboxEvent,
        refusal: ChannelRefusal,
    ) -> None:
        """One short private note to a person the agent refused, at most once a
        day per person, place and reason. The row is claimed before the send
        (the nonce tells this worker's insert apart from a concurrent one), and
        a failed send is logged and dropped: a note is never retried.

        A DM gets a normal reply; a shared place gets a message only that
        person sees, where the platform has one (Slack), else nothing (a
        Telegram group). No turn opens, no session, no credits."""

        try:
            space = refusal.space
            # never write to a person who opted out
            if space.flags.is_opted_out:
                return
            day = datetime.now(timezone.utc).date().isoformat()
            key = uuid5(
                _REFUSAL_NOTE_NAMESPACE,
                f"{connection_id}:{refusal.sender_id}:{space.id}:"
                f"{refusal.reason.value}:{day}",
            )
            dao = self.channels_service.channels_dao
            # today's note already sent (or tried): one read, nothing more
            if await dao.fetch_outbox_event_by_key(project_id=project_id, key=key):
                return
            connection = await self.channels_service.fetch_connection(
                project_id=project_id,
                connection_id=connection_id,
            )
            if connection is None:
                return

            is_dm = space.kind is ChannelSpaceKind.PRIVATE
            if refusal.reason is ChannelRefusalReason.SENDER_NOT_LISTED:
                text = REFUSED_SENDER_TEXT
            elif is_dm:
                text = REFUSED_DIRECT_MESSAGE_TEXT
            else:
                text = REFUSED_CHANNEL_TEXT

            capabilities = await self.channels_service.fetch_capabilities(
                channel=connection.channel,
                connection=connection,
            )
            # an opt-out or opt-in word is consent, not a request (where the
            # platform has consent words: WhatsApp)
            if (
                capabilities.conversation.opt_out
                and _consent_keyword(event) is not None
            ):
                return
            item = render_notice(capabilities=capabilities, text=text)
            content = [part.model_dump(exclude_none=True) for part in item.parts]
            adapter = self.channels_service.adapter_registry.get(connection.channel)
            locator = dict(event.data.external_locator or {})
            if is_dm:
                # top level in a DM, like every reply there
                locator.pop("thread_ts", None)
            elif not capabilities.rendering.controls.ephemeral:
                return  # no private message in a shared place (Telegram)

            nonce = str(uuid4())
            row = await dao.record_outbox_event(
                project_id=project_id,
                event=ChannelOutboxEventCreate(
                    connection_id=connection.id,
                    space_id=space.id,
                    turn_id=f"refusal:{refusal.reason.value}",
                    key=key,
                    data=ChannelOutboxEventData(processed={"attempt": nonce}),
                ),
            )
            if (row.data.processed or {}).get("attempt") != nonce:
                return  # a concurrent worker claimed today's note

            try:
                if is_dm:
                    receipt = await adapter.post_message(
                        connection=connection,
                        locator=locator,
                        content=content,
                        idempotency_key=key,
                    )
                else:
                    if not await adapter.post_ephemeral(
                        connection=connection,
                        locator=locator,
                        recipient_id=refusal.sender_id,
                        content=content,
                    ):
                        raise ChannelsError("no private message in this place")
                    receipt = None
            except Exception as e:  # pylint: disable=broad-exception-caught
                log.warning(
                    "[INBOX DISPATCHER] refusal note not delivered event=%s: %s",
                    event.id,
                    str(e)[:200],
                )
                await dao.transition_outbox_event(
                    project_id=project_id,
                    event_id=row.id,
                    state=ChannelDeliveryState.FAILED,
                    status=Status(code="refusal_note_failed"),
                )
                return
            await dao.transition_outbox_event(
                project_id=project_id,
                event_id=row.id,
                state=ChannelDeliveryState.SENT,
                status=Status(code="sent"),
                data=ChannelOutboxEventData(
                    external_locator=receipt,
                    processed={"content": content},
                ),
            )
        except Exception:  # pylint: disable=broad-exception-caught
            log.error(
                "[INBOX DISPATCHER] refusal note failed event=%s",
                event.id,
                exc_info=True,
            )

    async def _handle_consent(
        self,
        *,
        project_id: UUID,
        event: ChannelInboxEvent,
        resolution: ChannelResolution,
        connection: ChannelConnection,
        capabilities: ChannelCapabilities,
    ) -> bool:
        """STOP and START, on a channel that declares opt-out. True when the
        event is fully handled here: a STOP or START that changed the state
        (confirmed once), or any message from someone who opted out (stored,
        never answered)."""

        if not capabilities.conversation.opt_out:
            return False

        space = resolution.space
        opted_out = space.flags.is_opted_out
        keyword = _consent_keyword(event)
        if keyword == "start" and event.data.processed.sent_at is None:
            # Without the person's own send time, arrival order could put a
            # late START after a later STOP: it clears nothing. Opted in, it
            # is an ordinary message.
            return opted_out
        if keyword is not None:
            opting_out = keyword == "stop"
            # Every STOP and START moves the order fence, even one that
            # changes nothing, so a delayed older one can never win.
            applied = await self.channels_service.channels_dao.set_space_opted_out(
                project_id=project_id,
                space_id=space.id,
                opted_out=opting_out,
                sent_at=event.sent_at or event.created_at,
            )
            if applied is None:
                return True  # sent before the last STOP or START applied
            if opting_out != opted_out:
                await self._notify_not_started(
                    project_id=project_id,
                    resolution=resolution,
                    turn_id=str(uuid5(event.id, "consent")),
                    connection=connection,
                    capabilities=capabilities,
                    render=partial(
                        render_notice,
                        text=OPTED_OUT_TEXT if opting_out else OPTED_IN_TEXT,
                    ),
                )
                return True
            # STOP while opted out: nothing more to say. START while opted
            # in: an ordinary message.
            return opting_out
        if opted_out:
            log.info(
                "[INBOX DISPATCHER] space=%s opted out; event=%s stored, not answered",
                space.id,
                event.id,
            )
            return True
        return False

    async def _attach_media(
        self,
        *,
        project_id: UUID,
        connection: ChannelConnection,
        resolution: ChannelResolution,
        sent_at: Optional[datetime],
        user_id: Optional[UUID],
        content: List[Dict[str, Any]],
    ) -> Tuple[List[Dict[str, Any]], List[str]]:
        """Replace each `media` part (an inbound image or document, named by
        the platform's media id) with a session attachment the agent can
        open. A file that cannot be stored becomes a short note, so the agent
        still knows one was sent. Returns the parts and those notes."""

        if not any(part.get("type") == "media" for part in content):
            return content, []

        adapter = self.channels_service.adapter_registry.get(connection.channel)
        session_id = resolution.thread.session_id
        attached: List[Dict[str, Any]] = []
        notes: List[str] = []

        def note(text: str) -> None:
            notes.append(text)
            attached.append({"type": "text", "text": text})

        for part in content:
            if part.get("type") != "media":
                attached.append(part)
                continue
            label = f"[{part.get('kind') or 'file'}]"
            if self.attachments_service is None or not session_id or user_id is None:
                note(f"{label} (files cannot be read here)")
                continue
            try:
                limits = getattr(self.attachments_service, "limits", None)
                fetched = await adapter.fetch_media(
                    connection=connection,
                    media=part,
                    max_bytes=limits.max_raw_bytes if limits else None,
                )
                if fetched is None:
                    raise AttachmentTooLarge(size=0, limit=0)
                data, media_type = fetched
                attachment = await self.attachments_service.create_attachment(
                    project_id=project_id,
                    user_id=user_id,
                    session_id=session_id,
                    idempotency_key=f"channels:{part.get('media_id')}",
                    filename=part.get("filename")
                    or _fallback_filename(
                        kind=part.get("kind"),
                        data=data,
                        media_type=media_type,
                        sent_at=sent_at,
                    ),
                    declared_media_type=media_type,
                    data=data,
                )
                await self.attachments_service.reference_attachments(
                    project_id=project_id,
                    session_id=session_id,
                    attachment_ids=[attachment.id],
                )
            except AttachmentTooLarge:
                note(f"{label} (too large to read)")
                continue
            except Exception as exc:  # noqa: BLE001 - the text still reaches the agent
                log.warning(
                    "[INBOX DISPATCHER] media %s could not be attached: %s",
                    part.get("media_id"),
                    str(exc)[:200],
                )
                note(f"{label} (could not be read)")
                continue
            attached.append(
                {
                    "type": "attachment",
                    "attachmentId": str(attachment.id),
                    "filename": attachment.filename,
                    "mimeType": attachment.media_type,
                    "size": attachment.size,
                }
            )
        return attached, notes

    async def _queue_behind_running_turn(
        self,
        *,
        project_id: UUID,
        resolution: ChannelResolution,
        turn_input: ChannelTurnInput,
        trigger_id: UUID,
        user_id: Optional[UUID],
        envelope: RunEnvelope,
    ) -> ChannelQueueDecision:
        """Admit the message to the thread session's queue, the way the
        playground admits a message sent while a turn runs. A free session
        answers RUN_NOW and nothing is written. The trigger id keys the
        admission, so a redelivered task never queues the message twice."""

        session_id = resolution.thread.session_id
        if self.session_queue is None or not session_id:
            return ChannelQueueDecision.UNAVAILABLE
        try:
            return await self.session_queue.admit(
                project_id=project_id,
                user_id=user_id or resolution.agent.created_by_id,
                session_id=session_id,
                request=self._build_request(
                    resolution=resolution, turn_input=turn_input
                ).model_dump(mode="json", exclude_none=True),
                idempotency_key=f"channels:{trigger_id}",
                envelope=envelope,
            )
        except Exception:
            # An admission that cannot answer must not lose the message: the
            # invoke below either runs it or is refused into the retry path.
            log.error(
                "[INBOX DISPATCHER] session queue admission failed trigger=%s",
                trigger_id,
                exc_info=True,
            )
            return ChannelQueueDecision.UNAVAILABLE

    async def _invoke_with_retry(
        self,
        *,
        project_id: UUID,
        resolution: ChannelResolution,
        turn_input: ChannelTurnInput,
        turn_id: str,
        trigger_id: UUID,
        user_id: Optional[UUID] = None,
        connection: Optional[ChannelConnection] = None,
        capabilities: Optional[ChannelCapabilities] = None,
        request_locator: Optional[Dict] = None,
        envelope: Optional[RunEnvelope] = None,
        next_try: Optional[NextTry] = None,
        is_received: bool = False,
    ) -> None:
        """Queue behind a running turn, else invoke once, retrying only on a
        refused overlapping turn — never the `force` path, never coalescing.
        A start that provably never reached the workflow service leaves the
        trigger waiting and stores `next_try`; the chat hears nothing yet.
        Any other failure settles the trigger FAILED, tells the chat the run
        never started, and stops."""

        attempt = 0
        # Sent once per message, so the next try has to know.
        received = is_received
        while True:
            attempt += 1
            decision = await self._queue_behind_running_turn(
                project_id=project_id,
                resolution=resolution,
                turn_input=turn_input,
                trigger_id=trigger_id,
                user_id=user_id,
                envelope=envelope,
            )
            if decision is ChannelQueueDecision.QUEUED:
                # The offset stands: the message is the session's next turn,
                # and that turn's events reach the chat through the thread's
                # session like any other.
                log.info(
                    "[INBOX DISPATCHER] turn_id=%s queued behind the running turn",
                    turn_id,
                )
                await self.channels_service.settle_turn(
                    project_id=project_id,
                    trigger_id=trigger_id,
                    state=ChannelTriggerState.SETTLED,
                    status=Status(code="202", message="Queued behind the running turn"),
                )
                return
            try:
                # Inside the try: a transient failure of the recheck (not a denial) is
                # handled below as an invoke failure is, instead of escaping after the
                # trigger was claimed.
                with before_start_is_sent():
                    if envelope is not None and not await self._may_run(
                        project_id=project_id,
                        resolution=resolution,
                        turn_id=turn_id,
                        trigger_id=trigger_id,
                        envelope=envelope,
                        connection=connection,
                        capabilities=capabilities,
                        request_locator=request_locator,
                    ):
                        return
                if connection is not None and not received:
                    received = True
                    if next_try is not None:
                        next_try.labels[RECEIVED_LABEL] = "true"
                    await self._post_received(
                        connection=connection, resolution=resolution
                    )
                # user_id is passed only when identity resolved a linked
                # account; an injected invoke_fn keeps its four-argument shape.
                extra = {"user_id": user_id} if user_id is not None else {}
                await self._invoke_fn(
                    project_id=project_id,
                    resolution=resolution,
                    turn_input=turn_input,
                    turn_id=turn_id,
                    envelope=envelope,
                    **extra,
                )
            except AdmissionDenied as denied:
                # A decision, not a failed start: never retried.
                await self._refuse_turn(
                    project_id=project_id,
                    resolution=resolution,
                    turn_id=turn_id,
                    trigger_id=trigger_id,
                    reason=denied.decision.reason.value,
                    connection=connection,
                    capabilities=capabilities,
                    request_locator=request_locator,
                )
                return
            except TurnRefused:
                if attempt >= _MAX_INVOKE_ATTEMPTS:
                    log.error(
                        "[INBOX DISPATCHER] turn_id=%s refused %d times — giving up",
                        turn_id,
                        attempt,
                    )
                    await self.channels_service.settle_turn(
                        project_id=project_id,
                        trigger_id=trigger_id,
                        state=ChannelTriggerState.REFUSED,
                        status=Status(code="409", message="Turn refused"),
                    )
                    if connection and connection.channel == "slack" and request_locator:
                        adapter = self.channels_service.adapter_registry.get(
                            connection.channel
                        )
                        await adapter.set_message_status(
                            connection=connection,
                            locator=request_locator,
                            status="failed",
                        )
                    await self._notify_not_started(
                        project_id=project_id,
                        resolution=resolution,
                        turn_id=turn_id,
                        connection=connection,
                        capabilities=capabilities,
                        render=render_busy,
                    )
                    return

                log.info(
                    "[INBOX DISPATCHER] turn_id=%s refused (attempt %d) — retrying",
                    turn_id,
                    attempt,
                )
                await asyncio.sleep(_RETRY_BACKOFF_SECONDS * attempt)
                continue
            except Exception as e:
                log.error(
                    "[INBOX DISPATCHER] turn_id=%s invoke failed: %s",
                    turn_id,
                    e,
                    exc_info=True,
                )
                if next_try is not None and start_can_be_retried(e):
                    # Recorded first: the next try claims only a waiting trigger.
                    await self.channels_service.settle_turn(
                        project_id=project_id,
                        trigger_id=trigger_id,
                        state=ChannelTriggerState.STARTED,
                        status=Status(code=CHANNEL_TRIGGER_RETRYING, message=str(e)),
                    )
                    await next_try()
                    return
                # Only a start that provably never reached the workflow
                # service keeps the offset where it was, so the next turn
                # carries this one's messages. Any other failure (a response
                # lost after the POST landed) may have run: replaying its
                # input could repeat what the agent already did.
                never_sent = isinstance(e, WorkflowDetachedStartNeverSent)
                if never_sent:
                    code = CHANNEL_TRIGGER_NEVER_SENT
                elif isinstance(e, WorkflowDetachedStartRejected):
                    code = CHANNEL_TRIGGER_START_REJECTED
                else:
                    code = "500"
                await self.channels_service.settle_turn(
                    project_id=project_id,
                    trigger_id=trigger_id,
                    state=ChannelTriggerState.FAILED,
                    status=Status(code=code, message=str(e)),
                )
                if connection and connection.channel == "slack" and request_locator:
                    adapter = self.channels_service.adapter_registry.get(
                        connection.channel
                    )
                    await adapter.set_message_status(
                        connection=connection, locator=request_locator, status="failed"
                    )
                await self._notify_not_started(
                    project_id=project_id,
                    resolution=resolution,
                    turn_id=turn_id,
                    connection=connection,
                    capabilities=capabilities,
                    render=render_failed_start,
                )
                return
            else:
                await self.channels_service.settle_turn(
                    project_id=project_id,
                    trigger_id=trigger_id,
                    state=ChannelTriggerState.SETTLED,
                )
                return

    async def _may_run(
        self,
        *,
        project_id: UUID,
        resolution: ChannelResolution,
        turn_id: str,
        trigger_id: UUID,
        envelope: RunEnvelope,
        connection: Optional[ChannelConnection],
        capabilities: Optional[ChannelCapabilities],
        request_locator: Optional[Dict],
    ) -> bool:
        """The turn runs as the installation: recheck it before the invoke. A refusal
        (an archived binding is `principal_inactive`, a linked user without the
        capability is `missing_capability`) settles the trigger failed and posts the
        failed-start reply; nothing is invoked."""

        try:
            await get_access_service().require(
                envelope=envelope, action=Permission.RUN_SESSIONS
            )
            return True
        except AccessDenied as denied:
            await self._refuse_turn(
                project_id=project_id,
                resolution=resolution,
                turn_id=turn_id,
                trigger_id=trigger_id,
                reason=denied.decision.reason.value,
                connection=connection,
                capabilities=capabilities,
                request_locator=request_locator,
            )
            return False

    async def _refuse_turn(
        self,
        *,
        project_id: UUID,
        resolution: ChannelResolution,
        turn_id: str,
        trigger_id: UUID,
        reason: str,
        connection: Optional[ChannelConnection],
        capabilities: Optional[ChannelCapabilities],
        request_locator: Optional[Dict],
    ) -> None:
        """A refused turn: the trigger settles failed with `access_denied`, and the chat
        gets the failed-start reply. Nothing is invoked."""

        log.info(
            "[INBOX DISPATCHER] turn refused",
            turn_id=turn_id,
            binding_id=str(resolution.agent.id),
            reason=reason,
        )
        await self.channels_service.settle_turn(
            project_id=project_id,
            trigger_id=trigger_id,
            state=ChannelTriggerState.FAILED,
            status=Status(code="access_denied", message=reason),
        )
        if connection and connection.channel == "slack" and request_locator:
            adapter = self.channels_service.adapter_registry.get(connection.channel)
            await adapter.set_message_status(
                connection=connection, locator=request_locator, status="failed"
            )
        await self._notify_not_started(
            project_id=project_id,
            resolution=resolution,
            turn_id=turn_id,
            connection=connection,
            capabilities=capabilities,
            render=render_failed_start,
        )

    async def _notify_not_started(
        self,
        *,
        project_id: UUID,
        resolution: ChannelResolution,
        turn_id: str,
        connection: Optional[ChannelConnection],
        capabilities: Optional[ChannelCapabilities],
        render: Callable[..., RenderItem],
    ) -> None:
        """Tell the chat the run never started. `render` is the failed-start
        notice, or the busy reply for a refusal that could not be queued.
        (QA finding, 2026-09-22: the dispatcher settled the trigger before any
        turn-start event existed, so the sessions outbox had nothing to render
        from and the user got silence.)

        Same idempotency contract as the sessions outbox: the notice claims
        this turn's item 0 by outbox key, so a task redelivery finds the row
        SENT and posts nothing. A row that already carries a receipt belongs
        to a turn that DID start (the indicator landed before the failure) —
        the sessions outbox owns that row, so it is left alone. Fixed text,
        never the exception: the invoke error is an internal detail.

        Best-effort by design: the trigger is already settled, and a
        notification failure must not turn a handled error into a task retry
        that would re-invoke the turn.
        """

        try:
            if connection is None or capabilities is None:
                return  # injected-invoke test path with no delivery context

            thread = resolution.thread
            key = compose_outbox_key(thread_id=thread.id, turn_id=turn_id, item=0)
            dao = self.channels_service.channels_dao

            event = await dao.fetch_outbox_event_by_key(project_id=project_id, key=key)
            if event is None:
                event = await dao.record_outbox_event(
                    project_id=project_id,
                    event=ChannelOutboxEventCreate(
                        connection_id=connection.id,
                        thread_id=thread.id,
                        turn_id=turn_id,
                        key=key,
                        data=ChannelOutboxEventData(),
                    ),
                )
            elif event.state is ChannelDeliveryState.SENT or (
                event.data and event.data.external_locator
            ):
                return

            item = render(capabilities=capabilities)
            content = [part.model_dump(exclude_none=True) for part in item.parts]

            adapter = self.channels_service.adapter_registry.get(connection.channel)
            receipt = await adapter.post_message(
                connection=connection,
                locator=thread.data.external_locator or {},
                content=content,
                idempotency_key=uuid5(event.key, canonical_json(content)),
            )

            await dao.transition_outbox_event(
                project_id=project_id,
                event_id=event.id,
                state=ChannelDeliveryState.SENT,
                status=Status(code="sent"),
                data=ChannelOutboxEventData(
                    external_locator=receipt,
                    processed={"content": content},
                ),
            )
        except Exception:
            log.error(
                "[INBOX DISPATCHER] failed-start notice not delivered turn_id=%s",
                turn_id,
                exc_info=True,
            )

    async def _invoke_via_workflows_service(
        self,
        *,
        project_id: UUID,
        resolution: ChannelResolution,
        turn_input: ChannelTurnInput,
        turn_id: str,
        envelope: RunEnvelope,
        user_id: Optional[UUID] = None,
    ) -> str:
        """Invoke via `WorkflowsService.invoke_workflow_detached` over the
        agent's bound references, on the thread's session.

        `invoke_workflow_detached` honours no caller-supplied `turnId` — only
        `run_id` and `session_id` reach the wire — so the minted turn id travels
        as `run_id`. If a distinct `turnId` is ever threaded through
        `WorkflowsService`, this is the one call site to update.

        `user_id` is the platform sender's linked account when identity resolved
        one, else the agent's creator.
        """

        if self.workflows_service is None:
            raise RuntimeError(
                "InboxDispatcher has no workflows_service and no invoke_fn override"
            )

        request = self._build_request(resolution=resolution, turn_input=turn_input)

        # Raises `AdmissionDenied` for an agent the installation may not run (the
        # caller settles the turn). Resolves the target once and leaves it on the
        # request, so the invoke runs what was checked.
        with before_start_is_sent():
            agent_artifact_id = await self.run_admission.admit_request(
                envelope=envelope,
                session_id=None,
                project_id=project_id,
                request=request,
                boundary=CHANNEL_TURN_BOUNDARY,
            )

        try:
            response = await self.workflows_service.invoke_workflow_detached(
                project_id=project_id,
                user_id=user_id or resolution.agent.created_by_id,
                request=request,
                envelope=envelope,
                run_id=turn_id,
                # A first frame that reports an error is a failed start, not
                # an accepted run: otherwise the trigger settles and the chat
                # hears nothing, because no turn event ever follows.
                strict_start=True,
                admitted_agent_id=agent_artifact_id,
            )
        except Exception as e:
            if type(e).__name__ == "SessionTurnInUse" or (
                isinstance(e, WorkflowDetachedStartFailed)
                and f"({_TURN_IN_USE_CODE})" in str(e)
            ):
                raise TurnRefused() from e
            raise

        return response.run_id

    @staticmethod
    def _build_request(
        *,
        resolution: ChannelResolution,
        turn_input: ChannelTurnInput,
    ) -> WorkflowServiceRequest:
        """The turn's invoke request over the agent's bound references, on
        the thread's session. A queued follow-up stores exactly this."""

        references = {
            key: ref.model_dump(mode="json", exclude_none=True)
            for key, ref in resolution.agent.data.references.items()
        }

        message = {"role": "user", "content": turn_input.content}
        if turn_input.display_content is not None:
            message["display_content"] = turn_input.display_content

        return WorkflowServiceRequest(
            references=references,
            session_id=resolution.thread.session_id,
            data=WorkflowServiceRequestData(inputs={"messages": [message]}),
        )


_OPT_OUT_WORDS = {"STOP", "UNSUBSCRIBE"}
_OPT_IN_WORDS = {"START"}


# Extensions the agent's tools expect where `mimetypes` picks a rarer one
# (`.oga`) or none at all.
_EXTENSIONS = {"audio/ogg": ".ogg", "audio/webm": ".webm"}


def _fallback_filename(
    *,
    kind: Optional[str],
    data: bytes,
    media_type: Optional[str],
    sent_at: Optional[datetime],
) -> str:
    """A name for a file the platform sent without one (a photo, a voice
    note): the kind, the message's send time, and an extension from the
    content, e.g. `audio-20261001-143005.ogg`. It is built from the message,
    not the clock, so a retried dispatch stores the same name and the
    attachment's idempotency check still matches."""

    try:
        media_type = classify(data=data, declared_media_type=media_type).media_type
    except Exception:  # noqa: BLE001 - the platform's type is a fine fallback
        pass
    extension = ""
    if media_type:
        extension = _EXTENSIONS.get(media_type) or (
            mimetypes.guess_extension(media_type) or ""
        )
    stamp = (sent_at or datetime.now(timezone.utc)).astimezone(timezone.utc)
    return f"{kind or 'file'}-{stamp:%Y%m%d-%H%M%S}{extension}"


def _consent_keyword(event: ChannelInboxEvent) -> Optional[str]:
    """ "stop" or "start" when the whole message is one of those words, else
    None. A sentence that contains "stop" is an ordinary message."""

    if event.kind is not ChannelEventKind.MESSAGE:
        return None
    texts = [
        (part.get("text") or "").strip().upper()
        for part in event.data.processed.content
        if part.get("type") == "text"
    ]
    if len(texts) != 1:
        return None
    if texts[0] in _OPT_OUT_WORDS:
        return "stop"
    if texts[0] in _OPT_IN_WORDS:
        return "start"
    return None


def _only_unsupported(event: ChannelInboxEvent) -> bool:
    content = event.data.processed.content
    return bool(content) and all(part.get("unsupported") for part in content)
