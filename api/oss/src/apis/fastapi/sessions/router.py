"""Unified sessions API router.

Composes the sub-domain routers:
  - SessionStreamsRouter  — /sessions/streams/*
  - RecordsRouter        — /sessions/records/*
  - InteractionsRouter   — /sessions/interactions/*
  - SessionTurnsRouter    — /sessions/turns/*
  - SessionsRootRouter    — /sessions/query, /sessions/ (DELETE),
                            /sessions/archive, /sessions/unarchive

peek (S12/E1) is NOT a verb and NOT a server-side aggregate. It is the front-end
composing the individual reads already exposed here:
  1. `POST /sessions/query` (this router)  -> a list of session_ids.
  2. Per session_id: `GET /sessions/streams/?session_id=` (fetch the stream),
     `POST /sessions/turns/query` (turns), `POST /sessions/records/query`
     (records). No overlay/aggregate endpoint exists or is planned.
"""

import re
import time
from functools import wraps
from uuid import UUID, uuid4

from uuid_utils.compat import uuid7

from fastapi import (
    APIRouter,
    HTTPException,
    Query,
    Request,
    Response,
    status,
)
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import ValidationError

# FastAPI route params need fastapi.UploadFile; request.form() yields starlette's base class.
from fastapi import UploadFile as FastAPIUploadFile
from starlette.datastructures import UploadFile
from typing import Any, Awaitable, Callable, Dict, Optional, Tuple, Union

from agenta.sdk.agents.utils.effective_config import stamp_effective_parameters

from oss.src.core.access.context import fresh_request_memo, get_request_access
from oss.src.core.sessions.streams.types import (
    SessionCreationRequiresCallingSessionRecord,
    SessionCreationRequiresRunCredential,
)
from oss.src.core.tools.dtos import AgentError
from oss.src.core.access.principals import (
    access_denied_error,
    approval_from_request,
    missing_envelope_error,
)
from oss.src.core.access.types import MissingEnvelope
from oss.src.middlewares.auth import request_run_envelope
from oss.src.apis.fastapi.sharing.utils import (
    ResourceCheck,
    agent_resource,
    allow_mount,
    allow_resource,
    allow_session_delete,
    allow_session_write,
    check_resource_for,
    not_found_exception,
    policy_for_request,
    prefetch_beat,
    prefetch_session,
    prefetch_session_list,
    prefetch_session_write,
    session_read_scope_for_request,
    stream_sharing_for_request,
    session_recheck,
    session_resource,
)
from oss.src.core.sharing.admission import RunAdmission
from oss.src.core.sharing.service import session_was_missing
from oss.src.core.sharing.dtos import SharedItemKind, Visibility
from oss.src.core.sharing.types import AdmissionDenied
from oss.src.core.workflows.types import AgentReferenceUnresolved
from oss.src.utils.env import env
from oss.src.utils.exceptions import intercept_exceptions
from oss.src.utils.logging import get_module_logger

from oss.src.dbs.redis.sessions.contract import (
    live_events_channel,
    project_watch_channel,
    validate_session_id,
    watch_channel,
)
from oss.src.dbs.redis.shared.engine import get_lock_engine, get_streams_engine
from oss.src.dbs.redis.sessions.locks import get_alive_owner, get_running_owner
from oss.src.apis.fastapi.sessions.watch import watch_event_stream
from oss.src.apis.fastapi.sessions.live_events import live_event_stream

from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.permissions.service import check_action_access
from oss.src.apis.fastapi.shared.exceptions import FORBIDDEN_EXCEPTION
from oss.src.apis.fastapi.shared.runner_auth import (
    assert_runner_token,
    has_valid_runner_token,
)

# Core domain imports — new paths
from oss.src.core.sessions.streams.dtos import (
    CommandMode,
    SessionNameSource,
    SessionHeartbeatRequest,
    SessionHeartbeatResult,
    SessionStreamCommandRequest,
    SessionStreamCommandResponse,
    SessionStreamHeaderEdit,
    SessionStreamQuery,
    SessionStreamQueryFlags,
)
from oss.src.core.sessions.streams.types import (
    ConcurrencyLimitExceeded,
    SessionIdInvalid,
    SessionIdTombstoned,
    SessionNameProtected,
    SessionTurnInUse,
    SessionTurnMismatch,
    SessionStreamAlreadyExists,
    SessionStreamNotFound,
)
from oss.src.core.sessions.streams.service import (
    SessionStreamsService,
    derive_command_mode,
)
from oss.src.core.sessions.commands.service import (
    SessionCommandsService,
    steer_cancel_key,
)
from oss.src.core.sessions.commands.types import (
    ExecutionExpectationFailed,
    SessionCommandIdempotencyConflict,
    InteractionResponseConflict,
    SessionCommandNotClaimable,
    SessionCommandNotFound,
)
from oss.src.core.sessions.records.service import RecordsService
from oss.src.core.sessions.records.dtos import (
    MAX_LIVE_FRAME_BYTES,
    SessionLiveFrame,
    SessionRecordEvent,
    TERMINAL_RECORD_TYPE,
    runner_ending,
)
from oss.src.core.sessions.records.streaming import publish_live_frame, publish_record
from oss.src.core.sessions.interactions.dtos import (
    SessionInteractionCreate,
    SessionInteractionKind,
    SessionInteractionQuery,
    SessionInteractionStatus,
    SessionInteractionTransition,
)
from oss.src.core.sessions.interactions.service import SessionInteractionsService
from oss.src.core.sessions.interactions.types import InteractionNotFound
from oss.src.core.sessions.inputs.service import SessionInputsService
from oss.src.core.sessions.inputs.types import (
    SessionInputBusy,
    SessionInputEditRefused,
    SessionInputIdempotencyConflict,
    SessionInputKeyReserved,
    SessionInputNotFound,
    SessionInputNotRemovable,
    SessionInputNotEditable,
    SessionInputContentInvalid,
    SessionInputRemoved,
    is_reserved_input_key,
)
from oss.src.core.sessions.inputs.dtos import PendingInputState
from oss.src.core.sessions.attachments.dtos import Attachment
from oss.src.core.sessions.attachments.service import SessionAttachmentsService
from oss.src.core.sessions.attachments.types import (
    AttachmentConflict,
    AttachmentInvalid,
    AttachmentLengthRequired,
    AttachmentNotFound,
    AttachmentQuotaExceeded,
    AttachmentRequestInvalid,
    AttachmentStateConflict,
    AttachmentTooLarge,
    AttachmentUploadInFlight,
)
from oss.src.core.sessions.mounts.service import SessionMountsService
from oss.src.core.sessions.mounts.dtos import SessionMountQuery
from oss.src.core.sessions.turns.dtos import SessionTurnComplete, SessionTurnCreate
from oss.src.core.sessions.turns.service import SessionTurnsService
from oss.src.core.sessions.turns.types import (
    SessionTurnCursorInvalid,
    SessionTurnNotFound,
    SessionTurnStreamMismatch,
)
from oss.src.core.sessions.dtos import SessionExpansion
from oss.src.core.sessions.service import SessionsService
from oss.src.core.tracing.service import SimpleTracesService
from oss.src.core.mounts.dtos import MountScope
from oss.src.core.mounts.types import MountNotFound
from oss.src.core.mounts.service import MountsService
from oss.src.apis.fastapi.mounts.router import handle_mount_exceptions
from oss.src.apis.fastapi.mounts.utils import (
    BINARY_RESPONSE,
    SizeCappedUploadRoute,
    _content_disposition_attachment,
    download_mount_file,
    sign_mount_credentials,
    upload_mount_file,
)
from oss.src.apis.fastapi.mounts.models import (
    MountCredentialsResponse,
    MountFileWrittenResponse,
)

from oss.src.apis.fastapi.sessions.models import (
    CurrentSessionRequest,
    CurrentSessionResponse,
    SessionCancelRequest,
    SessionCancelResponse,
    SessionCommandRef,
    SessionCommandSettlement,
    SessionControlOutcomeRequest,
    SessionControlOutcomeResponse,
    SessionContinuationResumeResponse,
    SessionExecutionRef,
    # streams
    SessionDetachRequest,
    SessionStreamQueryRequest,
    SessionStreamResponse,
    SessionStreamsResponse,
    # records
    SessionRecordIngestBody,
    SessionRecordQueryRequest,
    SessionRecordResponse,
    SessionRecordsIncompleteRequest,
    SessionRecordsQueryResponse,
    SessionSnapshotPending,
    SessionSnapshotResponse,
    SessionTranscriptWindowing,
    # interactions
    SessionInteractionCancelStaleRequest,
    SessionInteractionCreateRequest,
    SessionInteractionQueryRequest,
    SessionInteractionRespondRequest,
    SessionInteractionContinuationExecution,
    SessionInteractionContinuationResponse,
    SessionInteractionResolution,
    SessionInteractionResponse,
    SessionInteractionsResponse,
    SessionInteractionTransitionRequest,
    SessionAttachment,
    SessionAttachmentReferenceRequest,
    SessionAttachmentResponse,
    SessionAttachmentsResponse,
    # mounts
    SessionMountQueryRequest,
    SessionMountResponse,  # noqa: F401  (exported for OpenAPI/single-mount future use)
    SessionMountsResponse,
    # turns
    SessionTurnAppendRequest,
    SessionTurnCompleteRequest,
    SessionTurnQueryRequest,
    SessionTurnResponse,
    SessionTurnsResponse,
    # feedback
    SessionFeedbackQueryRequest,
    SessionFeedbackResponse,
    # root session-level ops
    SessionQueryRequest,
    SessionResponse,
    SessionsResponse,
    PendingInputResponse,
    PendingInputUpdateRequest,
    PendingInputAdmissionRequest,
    PendingInputAdmissionResponse,
    SessionCapabilities,
    SessionExecutionSnapshot,
)
from oss.src.apis.fastapi.sessions.utils import (
    current_session_response,
    compute_session_response_windowing,
    normalize_session_query_request,
    sanitize_session_stream,
)

log = get_module_logger(__name__)
_ATTACHMENT_MULTIPART_OVERHEAD_BYTES = 64 * 1024
_MAX_IDEMPOTENCY_KEY_CHARACTERS = 255

# matches the streams contract allowlist (dbs/redis/sessions/contract.py)
_SESSION_ID_RE = re.compile(r"^[a-zA-Z0-9_\-]{1,128}$")


def _session_capabilities() -> SessionCapabilities:
    return SessionCapabilities(
        durable_approvals=True,
        queue=True,
        steer=True,
    )


def _idempotency_key_too_long_response() -> JSONResponse:
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={
            "code": "validation_error",
            "message": "Idempotency-Key is too long.",
            "retryable": False,
            "details": {"field": "Idempotency-Key", "reason": "too_long"},
            "next_step": "Use an Idempotency-Key of at most 255 characters.",
        },
    )


def _validate_session_id_http(session_id: str) -> None:
    if not _SESSION_ID_RE.match(session_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="session_id contains invalid characters or is empty.",
        )


def _invalid_cursor() -> HTTPException:
    """`windowing.next` that is not a turn of the queried session: one answer for an
    unknown id and for a turn of another session, readable or hidden."""
    return HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="The cursor is not a turn of this session.",
    )


def _unknown_session_id() -> str:
    """A session id that names no session. A read route that may not show a session
    reads this id instead, so it answers exactly what it answers for an unknown id
    (same body, same work). Only for reads whose answer does not repeat the id."""

    return f"hidden-{uuid4().hex}"


# The project stream remembers a decision for at most this long (and never longer
# than the live stream recheck), so a sharing change reaches an open stream as fast
# as it reaches a live stream.
_PROJECT_EVENT_MEMO_SECONDS = 60
_PROJECT_EVENT_MEMO_LIMIT = 4096


def _project_event_target(payload: dict) -> Optional[Tuple[Permission, Any]]:
    """The item a project event names, with the view action it needs; `None` for an
    event that names no session or agent. A malformed id raises ValueError, so the
    filter drops the event."""

    entity = payload.get("entity")
    item_id = payload.get("id")
    if entity in ("session", "workflow"):
        if not isinstance(item_id, str) or not item_id:
            raise ValueError("project event without an id")
        if entity == "session":
            return Permission.VIEW_SESSIONS, session_resource(item_id)
        return Permission.VIEW_WORKFLOWS, agent_resource(item_id)
    session_id = payload.get("session_id")
    if session_id is not None:
        if not isinstance(session_id, str) or not session_id:
            raise ValueError("project event with a malformed session id")
        return Permission.VIEW_SESSIONS, session_resource(session_id)
    return None


def project_event_filter(
    *,
    access,
    project_id: UUID,
    clock: Callable[[], float] = time.monotonic,
) -> Callable[[dict], Awaitable[bool]]:
    """The filter of one `/sessions/watch` connection: an event that names a session
    or an agent passes only when the watcher may view it (the cached sharing decision,
    no Postgres when warm). Each decision is remembered inside this connection for at
    most `_PROJECT_EVENT_MEMO_SECONDS`; nothing is shared between connections."""

    ttl = min(env.sessions.live_auth_recheck_seconds, _PROJECT_EVENT_MEMO_SECONDS)
    memo: Dict[Tuple[str, str], Tuple[bool, float]] = {}

    async def allow(payload: dict) -> bool:
        target = _project_event_target(payload)
        if target is None:
            return True
        action, resource = target
        key = (resource.kind.value, resource.id)
        now = clock()
        remembered = memo.get(key)
        if remembered is not None and remembered[1] > now:
            return remembered[0]
        allowed = (
            await check_resource_for(
                access=access,
                action=action,
                project_id=project_id,
                resource=resource,
            )
            == ResourceCheck.ALLOWED
        )
        if len(memo) >= _PROJECT_EVENT_MEMO_LIMIT:
            for stale in [k for k, (_, until) in memo.items() if until <= now]:
                del memo[stale]
            if len(memo) >= _PROJECT_EVENT_MEMO_LIMIT:
                memo.clear()
        memo[key] = (allowed, now + ttl)
        return allowed

    return allow


async def _visible_items(request: Request, items: list, *, session_id_of) -> list:
    """The items of a list that spans sessions, without those of a session the caller
    may not read (one cached check per distinct session)."""

    visible: dict = {}
    kept = []
    for item in items:
        session_id = session_id_of(item)
        if session_id not in visible:
            visible[session_id] = await allow_resource(
                request,
                action=Permission.VIEW_SESSIONS,
                resource=session_resource(session_id),
            )
        if visible[session_id]:
            kept.append(item)
    return kept


def _session_not_available() -> HTTPException:
    # `POST /sessions/tools/current` for a session that does not exist or is hidden.
    return HTTPException(
        status_code=404,
        detail={
            "code": "session_not_found",
            "message": "This session is not available in the current project.",
            "retryable": False,
            "next_step": "Do not invent a session link; report that it is unavailable.",
        },
    )


#: The transitional spelling of `name_source`, before the parameter was named for what it
#: records rather than for who called. It never shipped in a release, but a warm agent
#: session can still hold a tool descriptor that carries it.
_LEGACY_AUTHOR_VALUES = {
    "auto": SessionNameSource.automatic,
    "user": SessionNameSource.manual,
}


def _resolve_name_source(
    *,
    name_source: Optional[SessionNameSource],
    author: Optional[str],
) -> SessionNameSource:
    """The effective name source: the current parameter, then the old one, then `manual`.

    An explicit `name_source` always wins, so the alias can never override a caller that
    speaks the current spelling. An unrecognized `author` falls through to the default
    rather than erroring: it is a value nothing we ship produces, and refusing the whole
    rename over it would be worse than the protection the default gives.
    """
    if name_source is not None:
        return name_source
    if author is not None:
        return _LEGACY_AUTHOR_VALUES.get(author, SessionNameSource.manual)
    return SessionNameSource.manual


def _handle_session_exceptions():
    def decorator(func):
        @wraps(func)
        async def wrapper(*args, **kwargs):
            try:
                return await func(*args, **kwargs)
            except SessionIdInvalid as e:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=e.message,
                ) from e
            except SessionIdTombstoned as e:
                # A deleted private session's id: answered as a hidden session.
                raise not_found_exception() from e
            except SessionCreationRequiresRunCredential as e:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=AgentError(
                        code="session_requires_run_credential",
                        message=e.message,
                        retryable=False,
                    ).model_dump(exclude_none=True),
                ) from e
            except SessionCreationRequiresCallingSessionRecord as e:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=AgentError(
                        code="session_requires_calling_session_record",
                        message=e.message,
                        retryable=False,
                    ).model_dump(exclude_none=True),
                ) from e
            except SessionTurnInUse as e:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "message": e.message,
                        "liveness": e.liveness,
                    },
                ) from e
            except SessionTurnMismatch as e:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "message": e.message,
                        "expected_execution_id": e.expected_turn_id,
                        "actual_execution_id": e.actual_turn_id,
                    },
                ) from e
            except ConcurrencyLimitExceeded as e:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail=e.message,
                ) from e
            except SessionStreamNotFound as e:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=e.message,
                ) from e
            except SessionStreamAlreadyExists as e:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=e.message,
                ) from e
            except SessionNameProtected as e:
                # The agent-actionable envelope (`api/AGENTS.md`): the caller is usually the
                # agent's `rename_session`, and the runner passes an object `detail` through
                # to the model. It carries the current name so the agent adopts it, and one
                # imperative next step so it knows whether a retry can ever work.
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=e.envelope(),
                ) from e

        return wrapper

    return decorator


def _handle_attachment_exceptions():
    def decorator(func):
        @wraps(func)
        async def wrapper(*args, **kwargs):
            try:
                return await func(*args, **kwargs)
            except (AttachmentInvalid, AttachmentRequestInvalid) as e:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=e.message,
                ) from e
            except AttachmentLengthRequired as e:
                raise HTTPException(
                    status_code=status.HTTP_411_LENGTH_REQUIRED,
                    detail=e.message,
                ) from e
            except AttachmentTooLarge as e:
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail=e.message,
                ) from e
            except AttachmentQuotaExceeded as e:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail=e.message,
                ) from e
            except AttachmentNotFound as e:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=e.message,
                ) from e
            except AttachmentUploadInFlight as e:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=e.message,
                    headers={"Retry-After": str(e.retry_after_seconds)},
                ) from e
            except (AttachmentConflict, AttachmentStateConflict) as e:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=e.message,
                ) from e

        return wrapper

    return decorator


def _to_session_attachment(attachment: Attachment) -> SessionAttachment:
    return SessionAttachment(
        attachment_id=attachment.id,
        filename=attachment.filename,
        media_type=attachment.media_type,
        size=attachment.size,
        created_at=attachment.created_at,
    )


# ---------------------------------------------------------------------------
# Sub-routers
# ---------------------------------------------------------------------------


class SessionStreamsRouter:
    """Streams sub-router — /sessions/streams/*"""

    def __init__(
        self,
        *,
        service: SessionStreamsService,
        interactions_service: SessionInteractionsService,
        run_admission: RunAdmission,
        records_service: Optional[RecordsService] = None,
        commands_service: Optional[SessionCommandsService] = None,
    ) -> None:
        self._service = service
        self._interactions_service = interactions_service
        self._run_admission = run_admission
        self._records_service = records_service
        self._commands_service = commands_service
        self.router = APIRouter()

        self.router.add_api_route(
            "/sessions/tools/current",
            self.get_current_session,
            methods=["POST"],
            operation_id="get_current_session",
            response_model=CurrentSessionResponse,
            tags=["Sessions"],
        )

        # Unified collection surface on /sessions/streams/, keyed by ?session_id=.
        self.router.add_api_route(
            "/sessions/streams/",
            self.fetch_session_stream,
            methods=["GET"],
            operation_id="fetch_session_stream",
            tags=["Sessions"],
        )
        self.router.add_api_route(
            "/sessions/streams/",
            self.set_session_stream,
            methods=["POST"],
            operation_id="set_session_stream",
            tags=["Sessions"],
            description=(
                "Send a turn to a session, steer the running turn, or attach to it.\n\n"
                "**Deprecated:** a call with no non-empty `data.inputs` and with `force` "
                "false or omitted stops the running turn. This stop mode is deprecated "
                "and will be removed in a later release. To stop a turn, call "
                "`POST /sessions/{session_id}/cancel`."
            ),
        )
        self.router.add_api_route(
            "/sessions/streams/",
            self.delete_session_stream,
            methods=["DELETE"],
            operation_id="delete_session_stream",
            tags=["Sessions"],
        )
        self.router.add_api_route(
            "/sessions/streams/query",
            self.query_session_streams,
            methods=["POST"],
            operation_id="query_session_streams",
            tags=["Sessions"],
        )
        self.router.add_api_route(
            "/sessions/streams/detach",
            self.detach_session_stream,
            methods=["POST"],
            operation_id="detach_session_stream",
            tags=["Sessions"],
        )

        self.router.add_api_route(
            "/sessions/streams/heartbeat",
            self.heartbeat_session_stream,
            methods=["POST"],
            operation_id="heartbeat_session_stream",
            tags=["Sessions"],
        )

        self.router.add_api_route(
            "/sessions/streams/header",
            self.set_session_stream_header,
            methods=["PUT", "POST"],
            operation_id="set_session_stream_header",
            tags=["Sessions"],
        )

        self.router.add_api_route(
            "/sessions/streams/watch",
            self.watch_session_stream,
            methods=["GET"],
            operation_id="watch_session_stream",
            tags=["Sessions"],
            response_model=None,
        )
        self.router.add_api_route(
            "/sessions/{session_id}/events",
            self.session_events,
            methods=["GET"],
            operation_id="watch_session_events",
            tags=["Sessions"],
            response_model=None,
        )
        self.router.add_api_route(
            "/sessions/watch",
            self.watch_project,
            methods=["GET"],
            operation_id="watch_project",
            tags=["Sessions"],
            response_model=None,
        )

    @intercept_exceptions()
    @_handle_session_exceptions()
    async def set_session_stream(
        self,
        request: Request,
        payload: SessionStreamCommandRequest,
    ) -> SessionStreamCommandResponse:
        # Use Redis time before database waits can reorder cancellation against a new turn.
        arrived_at_ms = await self._service.clock_ms()

        project_id = request.state.project_id
        user_id = request.state.user_id

        # A send to an unknown id creates the session, so a hidden one answers the one
        # canonical not-found body.
        if not await allow_resource(
            request,
            action=Permission.RUN_SESSIONS,
            resource=session_resource(payload.session_id),
        ):
            raise not_found_exception()

        mode = derive_command_mode(payload)
        if mode == CommandMode.cancel:
            # Counts the callers left before the deprecated stop mode is removed.
            log.info(
                "[SESSIONS] deprecated stop through POST /sessions/streams/ "
                "project_id=%s session_id=%s",
                project_id,
                payload.session_id,
            )

        # A cancel starts nothing, so the per-project concurrency limit must not gate it. Before
        # this, a project at its limit could not stop the very runs that held the limit — the one
        # request that frees capacity was the one refused with 429.
        if mode != CommandMode.cancel:
            await self._service.check_runner_concurrency_limit(project_id=project_id)

        recheck = session_recheck(
            request,
            action=Permission.RUN_SESSIONS,
            session_id=payload.session_id,
        )
        if mode == CommandMode.cancel:
            await self._record_running_turn_stop(
                project_id=UUID(str(project_id)),
                user_id=UUID(str(user_id)) if user_id else None,
                session_id=payload.session_id,
                expected_execution_id=payload.expected_execution_id,
                arrived_at_ms=arrived_at_ms,
            )
        try:
            response = await self._service.command(
                arrived_at_ms=arrived_at_ms,
                project_id=project_id,
                user_id=user_id,
                request=payload,
                access=policy_for_request(request, kind=SharedItemKind.SESSION),
                envelope=request_run_envelope(request),
                recheck=recheck,
            )
        except SessionStreamNotFound as error:
            # An attach to an unknown session: the canonical not-found body, as for a
            # hidden one.
            raise not_found_exception() from error

        # A cancel whose route check found no row, and whose service read found none
        # either, cancelled nothing: a session created since is someone else's, and its
        # pending interactions are not this request's to close.
        unchecked_noop = (
            session_was_missing(
                project_id=UUID(str(project_id)), session_id=payload.session_id
            )
            and not recheck.checked
        )
        if mode == CommandMode.cancel and not unchecked_noop:
            # Close only the displaced turns' gates; the service publishes their watch events.
            try:
                for turn_id in response.cancelled_turn_ids:
                    await self._interactions_service.cancel_session_pending(
                        project_id=UUID(str(project_id)),
                        session_id=response.session_id,
                        only_turn_id=turn_id,
                    )
                if not response.cancelled_turn_ids:
                    await self._interactions_service.cancel_session_pending(
                        project_id=UUID(str(project_id)),
                        session_id=response.session_id,
                    )
            except Exception:
                log.error(
                    "[SESSIONS] accepted Stop interaction cleanup failed",
                    exc_info=True,
                    project_id=str(project_id),
                    session_id=response.session_id,
                )

        return response

    async def _record_running_turn_stop(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        session_id: str,
        expected_execution_id: Optional[str],
        arrived_at_ms: int,
    ) -> None:
        """Record this Stop as the durable cancel command of `POST
        /sessions/{session_id}/cancel`, for the turn that runs now.

        The stop below clears the live flags in the database, so the orphan sweep no
        longer sees the turn, and nothing wrote an ending when the runner was gone. With
        the command, a runner that is alive settles the turn as it does for the cancel
        route, and when no runner answers, the abandoned-command sweep settles it and the
        sweep writes the missing `done`. Only a running turn: this stop never ends a
        paused one unless the caller names it. Before the stop, so a failed write leaves
        the turn running for a retry."""
        if self._commands_service is None:
            return
        # The route check found no row: a turn running now is in a session created since,
        # which this request has no right to stop.
        if session_was_missing(project_id=project_id, session_id=session_id):
            return
        # Read from Redis, as the stop below does: the row's turn and start time are
        # written later and by another clock, so a check against them can refuse a turn
        # that the stop below then stops, and that turn gets no ending.
        turn_id, started_at_ms = await self._service.running_turn_start(
            project_id=project_id, session_id=session_id
        )
        if turn_id is None:
            return
        # The same two guards as the stop below, which cannot undo this command: a Stop
        # that names a turn stops only that turn, and an unnamed Stop never stops a turn
        # that started after it arrived. An unknown start does not refuse, as below.
        if expected_execution_id is not None:
            if expected_execution_id != turn_id:
                return
        elif started_at_ms is not None and started_at_ms > arrived_at_ms:
            return
        try:
            await self._commands_service.request_cancel(
                project_id=project_id,
                user_id=user_id,
                session_id=session_id,
                expected_execution_id=turn_id,
            )
        except ExecutionExpectationFailed:
            # The turn ended or another one runs now; the stop below gives the answer.
            pass

    @intercept_exceptions()
    @_handle_session_exceptions()
    async def get_current_session(
        self, request: Request, *, body: CurrentSessionRequest
    ) -> CurrentSessionResponse:
        project_id = UUID(str(request.state.project_id))
        if not await allow_resource(
            request,
            action=Permission.VIEW_SESSIONS,
            resource=session_resource(body.session_id),
        ):
            raise _session_not_available()

        stream = await self._service.fetch(
            project_id=project_id, session_id=body.session_id
        )
        if stream is None:
            raise _session_not_available()
        workspace_id = getattr(request.state, "workspace_id", None)
        return current_session_response(
            stream=stream,
            workspace_id=UUID(str(workspace_id)) if workspace_id else None,
            web_url=env.agenta.web_url,
        )

    @intercept_exceptions()
    @_handle_session_exceptions()
    async def fetch_session_stream(
        self,
        request: Request,
        session_id: str = Query(...),
    ) -> SessionStreamResponse:
        project_id = request.state.project_id
        user_id = request.state.user_id

        prefetch_session(request, session_id)
        has_permission = await check_action_access(
            user_uid=str(user_id),
            project_id=str(project_id),
            permission=Permission.VIEW_SESSIONS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION
        if not await allow_resource(
            request,
            action=Permission.VIEW_SESSIONS,
            resource=session_resource(session_id),
        ):
            session_id = _unknown_session_id()

        # The policy read of the check found no row for this session (it reads every
        # row, archived or deleted too): there is no stream to read. A valid id answers
        # from that one read; an invalid one still reaches the service's own refusal.
        if validate_session_id(session_id) and session_was_missing(
            project_id=UUID(str(project_id)), session_id=session_id
        ):
            stream = None
        else:
            stream = await self._service.fetch(
                project_id=UUID(str(project_id)),
                session_id=session_id,
            )
        # Browsers read this route too; a pod address is cluster-internal, so only the
        # services layer, which proves itself with the runner token, gets it.
        binding = None
        if stream is not None and stream.turn_id and has_valid_runner_token(request):
            binding = await self._service.runner_binding(
                project_id=UUID(str(project_id)),
                session_id=session_id,
                turn_id=stream.turn_id,
            )
        return SessionStreamResponse(
            stream=sanitize_session_stream(stream),
            capabilities=_session_capabilities(),
            runner_address=binding.replica_address if binding else "",
            runner_replica_id=binding.replica_id if binding else "",
        )

    @intercept_exceptions()
    @_handle_session_exceptions()
    async def delete_session_stream(
        self,
        request: Request,
        session_id: str = Query(...),
    ) -> dict:
        project_id = request.state.project_id
        user_id = request.state.user_id

        prefetch_session(request, session_id)
        has_permission = await check_action_access(
            user_uid=str(user_id),
            project_id=str(project_id),
            permission=Permission.RUN_SESSIONS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION
        # Ending a session is an edit of it (rule S4): only its owner, or anyone for an
        # ownerless one. A kill of an unknown id is a no-op success.
        if not await allow_resource(
            request,
            action=Permission.EDIT_SESSIONS,
            resource=session_resource(session_id),
        ):
            return {"ok": True}

        # The kill writes no ending for the execution that runs now, so it is settled
        # `stopped` by the watchdog, and the orphan sweep writes the missing `done` when
        # the runner writes none. It is settled before the kill: the kill clears the
        # flags and soft-deletes the row, so a retry after a failed settle could not
        # find the execution again. Only the live flag decides: neither the execution
        # row nor the stored records can prove a turn runs (a paused execution has no
        # outcome, and its paused `done` can still be on its way to the database).
        stream = await self._service.fetch(
            project_id=UUID(str(project_id)),
            session_id=session_id,
        )
        if (
            stream is not None
            and stream.flags.is_running
            and stream.turn_id
            and self._commands_service is not None
        ):
            await self._commands_service.settle_execution_killed(
                project_id=UUID(str(project_id)),
                session_id=session_id,
                execution_id=stream.turn_id,
            )
        await self._service.kill(
            project_id=UUID(str(project_id)),
            user_id=UUID(str(user_id)),
            session_id=session_id,
        )
        # kill orphans every pending gate — no one will answer them.
        await self._interactions_service.cancel_session_pending(
            project_id=UUID(str(project_id)),
            session_id=session_id,
        )
        return {"ok": True}

    @intercept_exceptions()
    @_handle_session_exceptions()
    async def detach_session_stream(
        self,
        request: Request,
        payload: SessionDetachRequest,
    ) -> dict:
        project_id = request.state.project_id
        user_id = request.state.user_id

        prefetch_session(request, payload.session_id)
        has_permission = await check_action_access(
            user_uid=str(user_id),
            project_id=str(project_id),
            permission=Permission.RUN_SESSIONS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION
        # A detach of an unknown id is a no-op success.
        if not await allow_resource(
            request,
            action=Permission.RUN_SESSIONS,
            resource=session_resource(payload.session_id),
        ):
            return {"ok": True}

        await self._service.detach(
            project_id=UUID(str(project_id)),
            user_id=UUID(str(user_id)),
            session_id=payload.session_id,
            watcher_id=payload.watcher_id,
        )
        return {"ok": True}

    @intercept_exceptions()
    @_handle_session_exceptions()
    async def heartbeat_session_stream(
        self,
        request: Request,
        payload: SessionHeartbeatRequest,
    ) -> SessionHeartbeatResult:
        project_id = request.state.project_id
        user_id = request.state.user_id

        prefetch_beat(
            request, session_id=payload.session_id, references=payload.references
        )
        has_permission = await check_action_access(
            user_uid=str(user_id),
            project_id=str(project_id),
            permission=Permission.RUN_SESSIONS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION

        # The envelope of the caller's credential, whatever its kind. Without one the
        # beat cannot be authorized: it answers like an unknown session.
        admission_envelope = request_run_envelope(request)
        if admission_envelope is None:
            raise not_found_exception()

        try:
            heartbeat = await self._service.heartbeat(
                project_id=project_id,
                request=payload,
                runner_verified=has_valid_runner_token(request),
                envelope=getattr(request.state, "run_envelope", None),
                access=policy_for_request(request, kind=SharedItemKind.SESSION),
                run_admission=self._run_admission,
                admission_envelope=admission_envelope,
            )
        except AdmissionDenied as error:
            if not error.readable:
                raise not_found_exception() from error
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=access_denied_error(
                    decision=error.decision,
                    principal_kind=admission_envelope.authority.principal.kind,
                    project_id=UUID(str(project_id)),
                ).model_dump(exclude_none=True),
            ) from error
        except AgentReferenceUnresolved as error:
            raise not_found_exception() from error
        return heartbeat.model_copy(
            update={"stream": sanitize_session_stream(heartbeat.stream)}
        )

    @intercept_exceptions()
    @_handle_session_exceptions()
    async def query_session_streams(
        self,
        request: Request,
        payload: SessionStreamQueryRequest,
    ) -> SessionStreamsResponse:
        project_id = request.state.project_id
        user_id = request.state.user_id

        prefetch_session_list(request)
        prefetch_session(request, payload.session_id)
        has_permission = await check_action_access(
            user_uid=str(user_id),
            project_id=str(project_id),
            permission=Permission.VIEW_SESSIONS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION

        streams = await self._service.query_streams(
            project_id=project_id,
            read_scope=await session_read_scope_for_request(request),
            filter=SessionStreamQuery(
                session_id=payload.session_id,
                flags=SessionStreamQueryFlags(
                    is_alive=payload.is_alive,
                    is_running=payload.is_running,
                ),
            ),
        )
        if payload.session_id and len(streams) == 1:
            # The chat screen's one-session read carries the caller's sharing state, so
            # opening a chat needs no `GET /sessions/{id}/sharing` (no round trip: the
            # policy and grants are the entries this request's decision read).
            streams = [
                streams[0].model_copy(
                    update={
                        "sharing": await stream_sharing_for_request(
                            request, stream=streams[0]
                        )
                    }
                )
            ]
        return SessionStreamsResponse(
            count=len(streams),
            streams=[sanitize_session_stream(stream) for stream in streams],
        )

    @intercept_exceptions()
    @_handle_session_exceptions()
    async def set_session_stream_header(
        self,
        request: Request,
        *,
        header: SessionStreamHeaderEdit,
        session_id: str = Query(...),
        name_source: Optional[SessionNameSource] = Query(None),
        author: Optional[str] = Query(None, include_in_schema=False, deprecated=True),
        visibility: Optional[Visibility] = Query(None),
    ) -> SessionStreamResponse:
        """Rename a session.

        `name_source` says where the name came from: `manual` (the default) is a person
        typing one, and `automatic` is a program proposing one — the agent's
        `rename_session`, or the browser's auto-title. An `automatic` edit is refused with
        409 when it would change a name a person controls, unless the body names the exact
        name and revision it replaces.

        It is a query parameter rather than a body field on purpose. The `rename_session`
        catalog entry fixes `name_source=automatic` inside its path and the model fills only
        the body, so an agent cannot claim a person chose its name.

        `author` is the transitional spelling, hidden from the schema. A warm agent session
        holds the tool descriptors it opened with, so a sandbox that started under an
        earlier build of this change can still execute `?author=auto` after the service has
        moved on. Reading it costs one branch and keeps that call on the guarded path; the
        alternative is a rename that silently claims a person made it. Delete this parameter
        once no such session can still be alive.

        `visibility` is the visibility a header call that creates the session asks for. It
        is ignored on an existing session, and a `private` without an owner is dropped.
        A call with a `visibility` may carry no header field: it only creates the session
        (the /w pre-create of a new chat) and changes nothing on an existing one. Without
        a `visibility`, a body with no header field (an empty or wrapped body) is refused.
        """
        if not header.has_header_field and visibility is None:
            # The body validation error FastAPI answered before this rule moved here.
            raise HTTPException(
                status_code=422,
                detail=[
                    {
                        "type": "value_error",
                        "loc": ["body"],
                        "msg": "Value error, no header field to update; send name or "
                        "description at the top level",
                        "input": {},
                    }
                ],
            )
        _validate_session_id_http(session_id)
        resolved_source = _resolve_name_source(name_source=name_source, author=author)

        # A header call on an unknown id creates the session, so a hidden one answers
        # the one canonical not-found body. A call with no header field changes nothing
        # on an existing session: it is part of sending a new chat's first message, so it
        # needs what a send needs (a member may send into a colleague's project chat).
        action = (
            Permission.EDIT_SESSIONS
            if header.has_header_field
            else Permission.RUN_SESSIONS
        )
        if not await allow_resource(
            request,
            action=action,
            resource=session_resource(session_id),
        ):
            raise not_found_exception()

        stream = await self._service.set_header(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            session_id=session_id,
            header=header,
            name_source=resolved_source,
            access=policy_for_request(
                request, kind=SharedItemKind.SESSION, requested=visibility
            ),
            envelope=request_run_envelope(request),
            recheck=session_recheck(request, action=action, session_id=session_id),
        )
        return SessionStreamResponse(stream=sanitize_session_stream(stream))

    @intercept_exceptions()
    @_handle_session_exceptions()
    async def watch_session_stream(
        self,
        request: Request,
        session_id: str = Query(...),
    ) -> StreamingResponse:
        """Server-sent events relay for one session (M3 live relay).

        Emits change notifications only — never record payloads; clients
        revalidate through the regular query endpoints on each event:

        - ``event: records-changed`` — ``{"session_id"}``; new/updated rows
          landed in the record log (published post-DB-commit).
        - ``event: lifecycle`` — ``{"session_id", "state": "running"|"ended"}``.
        - ``event: interaction`` — ``{"session_id", "status": "pending"|"resolved"}``.
        - ``: heartbeat`` comment frames while idle (keep-alive).

        Auth is the standard middleware (cookie ``sAccessToken``, ApiKey, or
        Bearer) evaluated once at connect; scope is the credential's project.
        Browsers authenticate by cookie — ``EventSource`` cannot set headers —
        so a connect landing on an expired access token 401s like any other
        request. There is no interceptor to refresh-and-retry a stream, so the
        client must refresh the session itself and reopen (see the web hooks).

        The stream has no replay/cursor semantics — ``EventSource`` reconnects
        and clients revalidate once on every ``open``, which covers any missed
        notifications.

        NOTE (spec surface): this route appears in OpenAPI for documentation,
        but Fern does not model SSE — consume it with a native ``EventSource``
        (same-origin ``/api`` + cookie auth needs no custom headers), not the
        generated client.
        """
        _validate_session_id_http(session_id)
        project_id = request.state.project_id

        if not await allow_resource(
            request,
            action=Permission.VIEW_SESSIONS,
            resource=session_resource(session_id),
        ):
            # The stream of an unknown id: open, and nothing is published on it.
            session_id = _unknown_session_id()

        stream = watch_event_stream(
            channel=watch_channel(str(project_id), session_id),
            # One pubsub connection per SSE connection, from the subscriber pool
            # (capped per process, apart from the pool that span ingest uses).
            pubsub_factory=lambda: get_streams_engine().get_subscriber_redis().pubsub(),
            heartbeat_seconds=env.sessions.watch_heartbeat_seconds,
            retry_milliseconds=env.sessions.watch_retry_milliseconds,
        )
        return StreamingResponse(
            stream,
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                # Disable proxy buffering so frames flush immediately.
                "X-Accel-Buffering": "no",
            },
        )

    @intercept_exceptions()
    async def session_events(
        self,
        request: Request,
        session_id: str,
        after: int = Query(default=0, ge=0),
    ) -> StreamingResponse:
        if not env.sessions.shared_reader:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)

        _validate_session_id_http(session_id)
        project_id = str(request.state.project_id)
        # Captured at entry: the rechecks run while the stream is open, after the
        # request's handler has returned.
        access = get_request_access()
        if access is None:
            raise FORBIDDEN_EXCEPTION

        async def check() -> ResourceCheck:
            # The streaming generator shares the request's access memo. A fresh memo
            # per check makes each recheck read the current principal, membership and
            # session policy, so a removed member, a lost role, a deleted key or a
            # revoked grant is refused.
            with fresh_request_memo():
                return await check_resource_for(
                    access=access,
                    action=Permission.VIEW_SESSIONS,
                    project_id=UUID(project_id),
                    resource=session_resource(session_id),
                )

        first = await check()
        if first == ResourceCheck.NO_CAPABILITY:
            raise FORBIDDEN_EXCEPTION
        if first == ResourceCheck.HIDDEN:
            # The stream of an unknown id: no frame is published on it and its replay
            # is empty. `check` reads `session_id` when it runs, so the rechecks check
            # that unknown id too.
            session_id = _unknown_session_id()

        async def authorized() -> bool:
            # The live recheck is the same resource check: a revoked grant or a removed
            # owner closes the stream at the next recheck.
            return await check() == ResourceCheck.ALLOWED

        if self._records_service is None:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE)

        async def replay(cursor: int):
            return await self._records_service.get_events_after(
                project_id=UUID(project_id),
                session_id=session_id,
                after=cursor,
            )

        stream = live_event_stream(
            channel=live_events_channel(project_id, session_id),
            pubsub_factory=lambda: get_streams_engine().get_subscriber_redis().pubsub(),
            authorization_check=authorized,
            authorization_recheck_seconds=env.sessions.live_auth_recheck_seconds,
            heartbeat_seconds=env.sessions.watch_heartbeat_seconds,
            retry_milliseconds=env.sessions.watch_retry_milliseconds,
            buffer_limit=env.sessions.live_reader_buffer_limit,
            after=after,
            replay_query=replay,
        )
        return StreamingResponse(
            stream,
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-store",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @intercept_exceptions()
    async def watch_project(
        self,
        request: Request,
        project_id: UUID = Query(...),
    ) -> StreamingResponse:
        """Relay low-frequency entity changes for the authorized project.

        An event that names a session or an agent reaches only a watcher who may view
        it, so a private item's id never reaches another member.

        A caller with only one required view permission cannot open this stream and falls back to
        the lists' polling behavior.
        """
        user_id = request.state.user_id
        authorized_project_id = request.state.project_id

        can_view_sessions = await check_action_access(
            user_uid=str(user_id),
            project_id=str(authorized_project_id),
            permission=Permission.VIEW_SESSIONS,
        )
        can_view_workflows = await check_action_access(
            user_uid=str(user_id),
            project_id=str(authorized_project_id),
            permission=Permission.VIEW_WORKFLOWS,
        )
        if not (can_view_sessions and can_view_workflows):
            raise FORBIDDEN_EXCEPTION
        # Captured at entry: the filter runs while the stream is open, outside the
        # request's ContextVar scope.
        access = get_request_access()
        if access is None:
            raise FORBIDDEN_EXCEPTION

        stream = watch_event_stream(
            channel=project_watch_channel(str(authorized_project_id)),
            pubsub_factory=lambda: get_streams_engine().get_subscriber_redis().pubsub(),
            heartbeat_seconds=env.sessions.watch_heartbeat_seconds,
            retry_milliseconds=env.sessions.watch_retry_milliseconds,
            event_filter=project_event_filter(
                access=access,
                project_id=UUID(str(authorized_project_id)),
            ),
        )
        return StreamingResponse(
            stream,
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )


class RecordsRouter:
    """Records sub-router — /sessions/records/*"""

    def __init__(
        self,
        records_service: RecordsService,
        commands_service: Optional[SessionCommandsService] = None,
    ):
        self.records_service = records_service
        self.commands_service = commands_service
        self.router = APIRouter()

        self.router.add_api_route(
            "/query",
            self.query_records,
            methods=["POST"],
            operation_id="query_records",
            status_code=status.HTTP_200_OK,
            response_model=SessionRecordsQueryResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/{record_id}",
            self.get_record_event,
            methods=["GET"],
            operation_id="get_record_event",
            status_code=status.HTTP_200_OK,
            response_model=SessionRecordResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/ingest",
            self.ingest_record_event,
            methods=["POST"],
            operation_id="ingest_record",
            tags=["Sessions"],
        )

        self.router.add_api_route(
            "/incomplete",
            self.mark_records_incomplete,
            methods=["POST"],
            operation_id="mark_records_incomplete",
            status_code=status.HTTP_200_OK,
            tags=["Sessions"],
        )

    @intercept_exceptions()
    async def query_records(
        self,
        request: Request,
        *,
        query_request: SessionRecordQueryRequest,
    ) -> Union[SessionRecordsQueryResponse, JSONResponse]:
        if not await allow_resource(
            request,
            action=Permission.VIEW_SESSIONS,
            resource=session_resource(query_request.session_id),
        ):
            query_request = query_request.model_copy(
                update={"session_id": _unknown_session_id()}
            )

        records = (
            await self.records_service.get_records(
                project_id=UUID(request.state.project_id),
                session_id=query_request.session_id,
            )
            if query_request.windowing is None
            else None
        )
        records_incomplete = await self.records_service.get_records_incomplete(
            project_id=UUID(request.state.project_id),
            session_id=query_request.session_id,
        )
        if query_request.windowing is not None:
            page = await self.records_service.get_records_page(
                project_id=UUID(request.state.project_id),
                session_id=query_request.session_id,
                offset=query_request.windowing.offset,
                limit=query_request.windowing.limit,
                through_sequence=query_request.windowing.through_sequence,
            )
            return SessionRecordsQueryResponse(
                count=len(page.records),
                records=page.records,
                windowing=SessionTranscriptWindowing(
                    offset=page.next_offset
                    if page.next_offset is not None
                    else page.offset,
                    limit=page.limit,
                    through_sequence=page.through_sequence,
                )
                if page.next_offset is not None
                else None,
                records_incomplete=records_incomplete,
            )
        return SessionRecordsQueryResponse(
            count=len(records),
            records=records,
            records_incomplete=records_incomplete,
        )

    @intercept_exceptions()
    async def mark_records_incomplete(
        self,
        request: Request,
        body: SessionRecordsIncompleteRequest,
    ) -> dict:
        # Same permission as record ingest: the runner reports on the log it writes.
        prefetch_session_write(
            request, session_id=body.session_id, turn_id=body.turn_id
        )
        if not await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.RUN_SESSIONS,
        ):
            raise FORBIDDEN_EXCEPTION

        _validate_session_id_http(body.session_id)
        # An unknown id writes a cursor row, so a hidden session answers the canonical
        # not-found body.
        if not await allow_session_write(
            request, session_id=body.session_id, turn_id=body.turn_id
        ):
            raise not_found_exception()
        await self.records_service.mark_records_incomplete(
            project_id=UUID(request.state.project_id),
            session_id=body.session_id,
            turn_id=body.turn_id,
        )
        return {"ok": True}

    @intercept_exceptions()
    async def get_record_event(
        self,
        request: Request,
        record_id: UUID,
    ) -> Union[SessionRecordResponse, JSONResponse]:
        if not await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_SESSIONS,
        ):
            raise FORBIDDEN_EXCEPTION

        record = await self.records_service.get_event(
            project_id=UUID(request.state.project_id),
            record_id=record_id,
        )
        if record is not None and not await allow_resource(
            request,
            action=Permission.VIEW_SESSIONS,
            resource=session_resource(record.session_id),
        ):
            record = None
        return SessionRecordResponse(record=record)

    @intercept_exceptions()
    async def ingest_record_event(
        self,
        request: Request,
        body: SessionRecordIngestBody,
    ) -> dict:
        project_id = request.state.project_id
        # The write's admission keys and session entry ride in this check's one cache
        # read. A frame batch is checked on its first frame's session and execution.
        head = (body[0] if body else None) if isinstance(body, list) else body
        if head is not None:
            prefetch_session_write(
                request,
                session_id=head.session_id,
                turn_id=head.execution_id if head.kind == "frame" else head.turn_id,
            )
        if not await check_action_access(
            user_uid=request.state.user_id,
            project_id=project_id,
            permission=Permission.RUN_SESSIONS,
        ):
            raise FORBIDDEN_EXCEPTION

        if isinstance(body, list):
            if not body or any(item.kind != "frame" for item in body):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Batched record ingest accepts live frames only.",
                )
            frames = body
        else:
            frames = [body] if body.kind == "frame" else []

        if frames:
            first = frames[0]
            _validate_session_id_http(first.session_id)
            if any(
                frame.session_id != first.session_id
                or frame.execution_id != first.execution_id
                for frame in frames[1:]
            ):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="A live frame batch must share one session and execution.",
                )
            content_length = request.headers.get("content-length")
            if content_length is not None:
                try:
                    request_size = int(content_length)
                except ValueError as error:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Content-Length must be an integer.",
                    ) from error
                if request_size < 0:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Content-Length cannot be negative.",
                    )
                if request_size > MAX_LIVE_FRAME_BYTES:
                    raise HTTPException(
                        status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                        detail=(
                            f"Live frame request exceeds {MAX_LIVE_FRAME_BYTES} bytes."
                        ),
                    )
            current_execution_id = await get_running_owner(
                get_lock_engine(),
                project_id=str(project_id),
                session_id=first.session_id,
            )
            if current_execution_id != first.execution_id:
                # Not the session's running turn (a Stop, a takeover or a newer turn
                # moved it). To a caller who may run the session: 409, never 403. A
                # runner reads 403 as lost access and ends the turn with access_denied,
                # which drops the stopped turn's own records. A hidden or unknown session
                # keeps the one 403 it answered before. Always the full check, never the
                # turn's admission: this request's cache read may predate the Stop.
                if await allow_resource(
                    request,
                    action=Permission.RUN_SESSIONS,
                    resource=session_resource(first.session_id),
                ) and not session_was_missing(
                    project_id=UUID(str(project_id)), session_id=first.session_id
                ):
                    raise _not_running_turn_exception()
                raise FORBIDDEN_EXCEPTION
            # A hidden session answers what a session with no running turn answers.
            if not await allow_session_write(
                request, session_id=first.session_id, turn_id=first.execution_id
            ):
                raise FORBIDDEN_EXCEPTION
            for frame in frames:
                await publish_live_frame(
                    organization_id=UUID(request.state.organization_id),
                    project_id=UUID(project_id),
                    frame=SessionLiveFrame(
                        version=frame.version,
                        kind="frame",
                        session_id=frame.session_id,
                        execution_id=frame.execution_id,
                        frame_or_event_id=frame.frame_or_event_id,
                        frame_index=frame.frame_index,
                        entity_id=frame.entity_id,
                        type=frame.type,
                        payload=frame.payload,
                        created_at=frame.created_at,
                    ),
                )
            return {"ok": True}

        assert not isinstance(body, list)
        # An unknown id stores the record, so a hidden session answers the canonical
        # not-found body.
        if not await allow_session_write(
            request, session_id=body.session_id, turn_id=body.turn_id
        ):
            raise not_found_exception()
        # For a finished continuation, commit the core execution outcome before accepting its
        # terminal record into the asynchronous tracing stream. This closes the cross-database
        # window where the watchdog could see no `done`, expose recovery, and replay work that
        # had already finished while the records worker was still settling core state.
        ending = runner_ending((body.attributes or {}).get("stopReason"))
        if (
            self.commands_service is not None
            and body.record_type == TERMINAL_RECORD_TYPE
            and body.turn_id
            and ending is not None
        ):
            await self.commands_service.settle_execution_ended(
                project_id=UUID(project_id),
                session_id=body.session_id,
                execution_id=body.turn_id,
                terminal_outcome=ending,
            )

        attributes = body.attributes
        if (
            self.commands_service is not None
            and body.record_type == TERMINAL_RECORD_TYPE
            and body.turn_id
            and (attributes or {}).get("stopReason") == "cancelled"
        ):
            # The runner cannot tell a Steer from a Stop: both abort the turn the same way. The
            # cancel command can, so name the cause on the record and the transcript does not
            # call a turn the user's own reply replaced "Stopped".
            # `cancel_session` marks its cancel command the same way.
            try:
                cancelled_by = await self.commands_service.cancel_cause(
                    project_id=UUID(project_id),
                    session_id=body.session_id,
                    execution_id=body.turn_id,
                )
                if cancelled_by is not None:
                    attributes = {**(attributes or {}), "cancelledBy": cancelled_by}
            except Exception:  # noqa: BLE001 - the cause is a label; the record must land
                log.warning(
                    "cancel cause lookup failed session=%s turn=%s",
                    body.session_id,
                    body.turn_id,
                    exc_info=True,
                )

        published = await publish_record(
            organization_id=UUID(request.state.organization_id),
            project_id=UUID(project_id),
            record_event=SessionRecordEvent(
                project_id=UUID(project_id),
                session_id=body.session_id,
                record_id=body.record_id,
                record_index=body.record_index,
                timestamp=body.timestamp,
                record_type=body.record_type,
                record_source=body.record_source,
                attributes=attributes,
                turn_id=body.turn_id,
                span_id=body.span_id,
            ),
        )
        if not published:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Record ingestion is temporarily unavailable.",
            )
        return {"ok": True}


def _not_running_turn_exception() -> HTTPException:
    """A live frame of a turn that is not the session's running turn. 409, not 403:
    the runner keeps 403 for lost access."""
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail="This turn is no longer the session's running turn.",
    )


class InteractionsRouter:
    """Interactions sub-router — /sessions/interactions/*"""

    def __init__(
        self,
        *,
        interactions_service: SessionInteractionsService,
        commands_service: SessionCommandsService,
    ) -> None:
        self.interactions_service = interactions_service
        self.commands_service = commands_service

        self.router = APIRouter()

        self.router.add_api_route(
            "/",
            self.create_interaction,
            methods=["POST"],
            operation_id="create_interaction",
        )
        self.router.add_api_route(
            "/query",
            self.query_interactions,
            methods=["POST"],
            operation_id="query_interactions",
        )
        self.router.add_api_route(
            "/transition",
            self.transition_interaction,
            methods=["POST"],
            operation_id="transition_interaction",
        )
        self.router.add_api_route(
            "/cancel-stale",
            self.cancel_stale_interactions,
            methods=["POST"],
            operation_id="cancel_stale_interactions",
        )
        self.router.add_api_route(
            "/{interaction_id}",
            self.fetch_interaction,
            methods=["GET"],
            operation_id="fetch_interaction",
        )
        self.router.add_api_route(
            "/{interaction_id}/respond",
            self.respond_interaction,
            methods=["POST"],
            operation_id="respond_interaction",
        )

    @intercept_exceptions()
    async def create_interaction(
        self,
        request: Request,
        body: SessionInteractionCreateRequest,
    ) -> SessionInteractionResponse:
        project_id: UUID = request.state.project_id
        user_id: UUID = request.state.user_id

        # The capability check stays ahead of the continuity shortcut of
        # `allow_session_write`: a role that lost RUN_SESSIONS is refused with 403 even
        # when its turn's admission record would let the write through. The session entry
        # rides in this check's one cache read.
        prefetch_session_write(
            request, session_id=body.session_id, turn_id=body.turn_id
        )
        if not await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(request.state.project_id),
            permission=Permission.RUN_SESSIONS,
        ):
            raise FORBIDDEN_EXCEPTION
        # An unknown id creates the interaction, so a hidden session answers the
        # canonical not-found body.
        if not await allow_session_write(
            request, session_id=body.session_id, turn_id=body.turn_id
        ):
            raise not_found_exception()

        interaction = await self.interactions_service.create_interaction(
            project_id=project_id,
            user_id=user_id,
            interaction=SessionInteractionCreate(
                project_id=project_id,
                session_id=body.session_id,
                turn_id=body.turn_id,
                token=body.token,
                kind=body.kind,
                data=body.data,
                flags=body.flags,
                tags=body.tags,
                meta=body.meta,
            ),
            envelope=request_run_envelope(request),
            supersede_older_turns=(
                body.kind == SessionInteractionKind.user_approval
                and await self._is_session_current_turn(
                    project_id=project_id,
                    session_id=body.session_id,
                    turn_id=body.turn_id,
                )
            ),
        )
        return SessionInteractionResponse(count=1, interaction=interaction)

    async def _is_session_current_turn(
        self,
        *,
        project_id: UUID,
        session_id: str,
        turn_id: Optional[str],
    ) -> bool:
        # A retried create from a turn a newer one replaced must not cancel the newer turn's
        # gates: only the `alive` owner (or no owner) counts as current. A Redis error is "no".
        if not turn_id:
            return False
        try:
            owner = await get_alive_owner(
                get_lock_engine(),
                project_id=str(project_id),
                session_id=session_id,
            )
        except Exception:
            log.warning(
                "Alive owner read failed for session=%s", session_id, exc_info=True
            )
            return False
        return owner is None or owner == turn_id

    @intercept_exceptions()
    async def transition_interaction(
        self,
        request: Request,
        body: SessionInteractionTransitionRequest,
    ) -> SessionInteractionResponse:
        project_id: UUID = request.state.project_id

        # The capability check stays ahead of the continuity shortcut of
        # `allow_session_write`: a role that lost RUN_SESSIONS is refused with 403 even
        # when its turn's admission record would let the write through. The session entry
        # rides in this check's one cache read.
        prefetch_session(request, body.session_id)
        if not await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(request.state.project_id),
            permission=Permission.RUN_SESSIONS,
        ):
            raise FORBIDDEN_EXCEPTION
        # The body names no turn: always the full check. Hidden answers like an unknown
        # interaction.
        if not await allow_session_write(
            request, session_id=body.session_id, turn_id=None
        ):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Interaction not found or already terminal",
            )

        resolution = body.resolution
        # `resolved` is approval-only whether or not an answer rides along, so the row lookup
        # runs for a bare `resolved` transition too. A bare `responded` needs the row to
        # refuse it on an approval.
        if resolution is not None or body.status in (
            SessionInteractionStatus.resolved,
            SessionInteractionStatus.responded,
        ):
            interactions = await self.interactions_service.query_interactions(
                project_id=project_id,
                query=SessionInteractionQuery(session_id=body.session_id),
            )
            source = next(
                (
                    interaction
                    for interaction in interactions
                    if interaction.token == body.token
                ),
                None,
            )
            if source is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Interaction not found or already terminal",
                )
            if (
                body.status == SessionInteractionStatus.resolved
                and source.kind != SessionInteractionKind.user_approval
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Resolved status is not valid for {source.kind.value} interactions",
                )
            if (
                resolution is not None
                and source.kind == SessionInteractionKind.user_approval
            ):
                try:
                    SessionInteractionResolution.model_validate(resolution)
                except ValidationError as e:
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                        detail=e.errors(include_context=False),
                    ) from e
            # Only a person or a channel answers an approval. An agent run settles an
            # answer that it consumed (`resolved`), but it may not record one
            # (`responded`, with or without a resolution), and it may not replace the
            # answer a row already holds.
            if (
                source.kind == SessionInteractionKind.user_approval
                and approval_from_request(
                    principal=request.state.principal,
                    credential_kind=getattr(request.state, "credential_kind", None),
                    user_id=UUID(str(request.state.user_id)),
                ).is_run_credential
            ):
                if body.status == SessionInteractionStatus.responded:
                    raise FORBIDDEN_EXCEPTION
                if source.status == SessionInteractionStatus.responded:
                    resolution = None

        try:
            interaction = await self.interactions_service.transition_interaction(
                transition=SessionInteractionTransition(
                    project_id=project_id,
                    session_id=body.session_id,
                    token=body.token,
                    status=body.status,
                    resolution=resolution,
                ),
            )
        except InteractionNotFound:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Interaction not found or already terminal",
            )
        return SessionInteractionResponse(count=1, interaction=interaction)

    @intercept_exceptions()
    async def cancel_stale_interactions(
        self,
        request: Request,
        body: SessionInteractionCancelStaleRequest,
    ) -> dict:
        project_id: UUID = request.state.project_id

        # The capability check stays ahead of the continuity shortcut of
        # `allow_session_write`: a role that lost RUN_SESSIONS is refused with 403 even
        # when its turn's admission record would let the write through. The session entry
        # rides in this check's one cache read.
        prefetch_session_write(
            request, session_id=body.session_id, turn_id=body.turn_id
        )
        if not await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(request.state.project_id),
            permission=Permission.RUN_SESSIONS,
        ):
            raise FORBIDDEN_EXCEPTION
        # Hidden answers like a session with no pending interaction.
        if not await allow_session_write(
            request, session_id=body.session_id, turn_id=body.turn_id
        ):
            return {"cancelled": 0}

        cancelled = await self.interactions_service.cancel_session_pending(
            project_id=project_id,
            session_id=body.session_id,
            except_turn_id=body.turn_id,
            except_tokens=body.tokens,
        )
        return {"cancelled": cancelled}

    @intercept_exceptions()
    async def query_interactions(
        self,
        request: Request,
        body: SessionInteractionQueryRequest,
    ) -> SessionInteractionsResponse:
        project_id: UUID = request.state.project_id

        # The session entry rides in this check's one cache read.
        prefetch_session(request, body.query.session_id if body.query else None)
        authorized = await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(project_id),
            permission=Permission.VIEW_SESSIONS,
        )
        if not authorized:
            raise FORBIDDEN_EXCEPTION

        query = body.query
        session_id = query.session_id if query else None
        if session_id and not await allow_resource(
            request,
            action=Permission.VIEW_SESSIONS,
            resource=session_resource(session_id),
        ):
            query = query.model_copy(update={"session_id": _unknown_session_id()})

        interactions = await self.interactions_service.query_interactions(
            project_id=project_id,
            query=query,
            windowing=body.windowing,
        )
        if not session_id:
            # A query across sessions: drop the interactions of hidden sessions.
            interactions = await _visible_items(
                request, interactions, session_id_of=lambda item: item.session_id
            )
        return SessionInteractionsResponse(
            count=len(interactions), interactions=interactions
        )

    @intercept_exceptions()
    async def fetch_interaction(
        self,
        request: Request,
        interaction_id: UUID,
    ) -> SessionInteractionResponse:
        project_id: UUID = request.state.project_id

        authorized = await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(project_id),
            permission=Permission.VIEW_SESSIONS,
        )
        if not authorized:
            raise FORBIDDEN_EXCEPTION

        try:
            interaction = await self.interactions_service.fetch_interaction(
                project_id=project_id,
                interaction_id=interaction_id,
            )
        except InteractionNotFound:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Interaction not found",
            )
        if not await allow_resource(
            request,
            action=Permission.VIEW_SESSIONS,
            resource=session_resource(interaction.session_id),
        ):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Interaction not found",
            )
        return SessionInteractionResponse(count=1, interaction=interaction)

    @intercept_exceptions()
    async def respond_interaction(
        self,
        request: Request,
        interaction_id: UUID,
        body: SessionInteractionRespondRequest,
    ) -> Any:
        project_id: UUID = request.state.project_id
        user_id: UUID = request.state.user_id

        authorized = await check_action_access(
            user_uid=str(user_id),
            project_id=str(project_id),
            permission=Permission.RUN_SESSIONS,
        )
        if not authorized:
            raise FORBIDDEN_EXCEPTION
        # The approver is the answering request's principal and acting user. An agent
        # run may not answer an interaction: refuse its credential before anything is
        # stored, so no stored command carries `is_run_credential`.
        approved_by = approval_from_request(
            principal=request.state.principal,
            credential_kind=getattr(request.state, "credential_kind", None),
            user_id=UUID(str(user_id)),
        )
        if approved_by.is_run_credential:
            raise FORBIDDEN_EXCEPTION

        if body.answers is not None and interaction_id not in {
            item.interaction_id for item in body.answers
        }:
            return JSONResponse(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                content={
                    "code": "validation_error",
                    "message": "The path interaction must be included in answers.",
                    "retryable": False,
                    "details": {"field": "answers", "reason": "anchor_missing"},
                },
            )

        idempotency_key = (request.headers.get("Idempotency-Key") or "").strip()
        if not idempotency_key:
            return JSONResponse(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                content={
                    "code": "validation_error",
                    "message": "Idempotency-Key is required for a durable response.",
                    "retryable": False,
                    "details": {"field": "Idempotency-Key", "reason": "required"},
                    "next_step": "Retry with a stable Idempotency-Key header.",
                },
            )
        if len(idempotency_key) > _MAX_IDEMPOTENCY_KEY_CHARACTERS:
            return _idempotency_key_too_long_response()
        if body.answer is None and body.answers is None:
            return JSONResponse(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                content={
                    "code": "validation_error",
                    "message": "answer is required for a durable response.",
                    "retryable": False,
                    "details": {"field": "answer", "reason": "required"},
                },
            )
        interaction_answers = (
            [(item.interaction_id, item.answer) for item in body.answers]
            if body.answers is not None
            else [(interaction_id, body.answer)]
        )
        # Answering continues the session's run: rule S2 on the anchor's session. An
        # unknown anchor and a hidden one answer the same 404 as the interaction read.
        anchor_id = interaction_answers[0][0]
        try:
            anchor = await self.interactions_service.fetch_interaction(
                project_id=UUID(str(project_id)),
                interaction_id=anchor_id,
            )
        except InteractionNotFound:
            anchor = None
        if anchor is None or not await allow_resource(
            request,
            action=Permission.RUN_SESSIONS,
            resource=session_resource(anchor.session_id),
        ):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Interaction not found",
            )
        try:
            if body.answers is not None:
                admission = await self.commands_service.respond_interactions(
                    project_id=UUID(str(project_id)),
                    user_id=UUID(str(user_id)),
                    interaction_answers=interaction_answers,
                    expected_execution_id=body.expected_execution_id,
                    idempotency_key=idempotency_key,
                    approved_by=approved_by,
                    deliver=body.delivery == "server",
                )
            else:
                admission = await self.commands_service.respond_interaction(
                    project_id=UUID(str(project_id)),
                    user_id=UUID(str(user_id)),
                    interaction_id=interaction_id,
                    answer=body.answer,
                    expected_execution_id=body.expected_execution_id,
                    idempotency_key=idempotency_key,
                    approved_by=approved_by,
                    deliver=body.delivery == "server",
                )
        except MissingEnvelope:
            # Parked before this release: the interaction was cancelled (committed).
            return JSONResponse(
                status_code=status.HTTP_409_CONFLICT,
                content={
                    "detail": missing_envelope_error(
                        next_step="Ask for the approval again."
                    ).model_dump(exclude_none=True)
                },
            )
        except InteractionResponseConflict as error:
            return JSONResponse(
                status_code=(
                    status.HTTP_422_UNPROCESSABLE_ENTITY
                    if error.code == "validation_error"
                    else status.HTTP_409_CONFLICT
                ),
                content={
                    "code": error.code,
                    "message": error.message,
                    "retryable": False,
                    **({"details": error.details} if error.details else {}),
                },
            )

        response = SessionInteractionContinuationResponse(
            interaction=admission.interaction,
            command=(
                SessionCommandRef(
                    id=admission.command.id,
                    state=admission.command.state.value,
                )
                if admission.command is not None
                else None
            ),
            execution=SessionInteractionContinuationExecution(
                id=admission.execution_id,
                state=(
                    "awaiting_interactions"
                    if getattr(admission, "waiting_for_interactions", False)
                    else admission.execution_state.value
                ),
                session_turn_id=(getattr(admission.command, "data", None) or {}).get(
                    "session_turn_id"
                ),
            ),
        )
        return JSONResponse(
            status_code=status.HTTP_202_ACCEPTED,
            content=response.model_dump(mode="json"),
        )


class SessionAttachmentsRouter:
    def __init__(
        self,
        *,
        attachments_service: SessionAttachmentsService,
    ) -> None:
        self.attachments_service = attachments_service
        self.router = APIRouter()

        self.router.add_api_route(
            "/attachments",
            self.create_session_attachment,
            methods=["POST"],
            operation_id="create_session_attachment",
            response_model=SessionAttachmentResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )
        self.router.add_api_route(
            "/attachments/{attachment_id}/content",
            self.download_session_attachment_content,
            methods=["GET"],
            operation_id="download_session_attachment_content",
            response_model=None,
            response_class=Response,
            responses=BINARY_RESPONSE,
            status_code=status.HTTP_200_OK,
        )
        self.router.add_api_route(
            "/attachments/reference",
            self.reference_session_attachments,
            methods=["POST"],
            operation_id="reference_session_attachments",
            response_model=SessionAttachmentsResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )

    async def _check(
        self,
        request: Request,
        permission: Permission,
        *,
        session_id: str,
        session_action: Permission,
    ) -> bool:
        """The capability, then the session's policy for `session_action`. False when the
        session is hidden from the caller."""
        # Session-only permissions keep the protected mount out of the authorization model.
        if not await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=permission,
        ):
            raise FORBIDDEN_EXCEPTION
        return await allow_resource(
            request,
            action=session_action,
            resource=session_resource(session_id),
        )

    async def _read_bounded(self, *, file: UploadFile) -> bytes:
        max_raw_bytes = self.attachments_service.limits.max_raw_bytes
        data = bytearray()
        while len(data) <= max_raw_bytes:
            remaining = max_raw_bytes + 1 - len(data)
            chunk = await file.read(min(64 * 1024, remaining))
            if not chunk:
                return bytes(data)
            data.extend(chunk)
        raise AttachmentTooLarge(size=len(data), limit=max_raw_bytes)

    @intercept_exceptions()
    @_handle_attachment_exceptions()
    @handle_mount_exceptions()
    async def create_session_attachment(
        self,
        request: Request,
        *,
        session_id: str = Query(...),
    ) -> SessionAttachmentResponse:
        # Authorize first: the size limits below must not be probeable by an unauthorized caller.
        _validate_session_id_http(session_id)
        # A composer upload is part of sending (rule S2). An upload to an unknown id
        # stores the file, so a hidden one answers the one canonical not-found body.
        if not await self._check(
            request,
            Permission.EDIT_SESSIONS,
            session_id=session_id,
            session_action=Permission.RUN_SESSIONS,
        ):
            raise not_found_exception()

        # The Content-Length check must stay above `request.form()`: touching form data (or
        # declaring the file as a File(...) route param) spools the whole body to disk first.
        content_length = request.headers.get("content-length")
        if content_length is None:
            raise AttachmentLengthRequired()
        try:
            request_size = int(content_length)
        except ValueError as error:
            raise AttachmentRequestInvalid(
                "Content-Length must be an integer."
            ) from error

        max_request_bytes = (
            self.attachments_service.limits.max_raw_bytes
            + _ATTACHMENT_MULTIPART_OVERHEAD_BYTES
        )
        if request_size < 0:
            raise AttachmentRequestInvalid("Content-Length cannot be negative.")
        if request_size > max_request_bytes:
            raise AttachmentTooLarge(size=request_size, limit=max_request_bytes)

        form = await request.form()
        file = form.get("file")
        idempotency_key = form.get("idempotency_key")
        if not isinstance(file, UploadFile):
            raise AttachmentRequestInvalid("A file upload is required.")
        if not isinstance(idempotency_key, str):
            raise AttachmentRequestInvalid("An idempotency_key form field is required.")
        # The key is part of a composite btree index, which rejects oversized values at the DAO.
        if len(idempotency_key) > _MAX_IDEMPOTENCY_KEY_CHARACTERS:
            raise AttachmentRequestInvalid(
                f"idempotency_key must be at most {_MAX_IDEMPOTENCY_KEY_CHARACTERS} characters."
            )

        data = await self._read_bounded(file=file)
        attachment = await self.attachments_service.create_attachment(
            project_id=UUID(str(request.state.project_id)),
            user_id=UUID(str(request.state.user_id)),
            session_id=session_id,
            idempotency_key=idempotency_key,
            filename=file.filename,
            declared_media_type=file.content_type,
            data=data,
        )
        return SessionAttachmentResponse(
            count=1,
            attachment=_to_session_attachment(attachment),
        )

    @intercept_exceptions()
    @_handle_attachment_exceptions()
    @handle_mount_exceptions()
    async def download_session_attachment_content(
        self,
        request: Request,
        attachment_id: UUID,
        *,
        session_id: str = Query(...),
    ) -> Response:
        _validate_session_id_http(session_id)
        if not await self._check(
            request,
            Permission.VIEW_SESSIONS,
            session_id=session_id,
            session_action=Permission.VIEW_SESSIONS,
        ):
            raise AttachmentNotFound(attachment_id=attachment_id)

        content = await self.attachments_service.fetch_attachment_content(
            project_id=UUID(str(request.state.project_id)),
            session_id=session_id,
            attachment_id=attachment_id,
        )
        return Response(
            content=content.data,
            media_type=content.attachment.media_type,
            headers={
                "Content-Disposition": _content_disposition_attachment(
                    content.attachment.filename
                ),
                "X-Content-Type-Options": "nosniff",
            },
        )

    @intercept_exceptions()
    @_handle_attachment_exceptions()
    async def reference_session_attachments(
        self,
        request: Request,
        *,
        body: SessionAttachmentReferenceRequest,
    ) -> SessionAttachmentsResponse:
        _validate_session_id_http(body.session_id)
        if not await self._check(
            request,
            Permission.RUN_SESSIONS,
            session_id=body.session_id,
            session_action=Permission.RUN_SESSIONS,
        ):
            # What an unknown session answers: no attachment of it is ready.
            if body.attachment_ids:
                raise AttachmentNotFound(attachment_id=body.attachment_ids[0])
            return SessionAttachmentsResponse(count=0, attachments=[])

        attachments = await self.attachments_service.reference_attachments(
            project_id=UUID(str(request.state.project_id)),
            session_id=body.session_id,
            attachment_ids=body.attachment_ids,
        )
        return SessionAttachmentsResponse(
            count=len(attachments),
            attachments=[
                _to_session_attachment(attachment) for attachment in attachments
            ],
        )


class SessionMountsRouter:
    """Session-scoped view over mounts — /sessions/mounts/*.

    Thin: delegates to ``SessionMountsService`` (itself a wrapper over the
    full mounts domain). No mounts logic or storage lives here.
    """

    def __init__(
        self,
        *,
        session_mounts_service: SessionMountsService,
        mounts_service: MountsService,
    ) -> None:
        self.session_mounts_service = session_mounts_service
        self.mounts_service = mounts_service
        self.router = APIRouter()

        self.router.add_api_route(
            "/mounts/",
            self.fetch_session_mounts,
            methods=["GET"],
            operation_id="fetch_session_mounts",
            response_model=SessionMountsResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )
        self.router.add_api_route(
            "/mounts/query",
            self.query_session_mounts,
            methods=["POST"],
            operation_id="query_session_mounts",
            response_model=SessionMountsResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )
        self.router.add_api_route(
            "/mounts/sign",
            self.sign_session_mount_credentials,
            methods=["POST"],
            operation_id="sign_session_mount_credentials",
            response_model=MountCredentialsResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )
        self.router.add_api_route(
            "/mounts/files/upload",
            self.upload_session_cwd_file,
            route_class_override=SizeCappedUploadRoute,
            methods=["POST"],
            operation_id="upload_session_cwd_file",
            response_model=MountFileWrittenResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
            responses={
                status.HTTP_400_BAD_REQUEST: {
                    "description": "`session_id` is not a valid session id."
                }
            },
        )
        self.router.add_api_route(
            "/mounts/{mount_id}/files/upload",
            self.upload_session_mount_file,
            route_class_override=SizeCappedUploadRoute,
            methods=["POST"],
            operation_id="upload_session_mount_file",
            response_model=MountFileWrittenResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )
        self.router.add_api_route(
            "/mounts/{mount_id}/files/download",
            self.download_session_mount_file,
            methods=["GET"],
            operation_id="download_session_mount_file",
            response_model=None,
            response_class=Response,
            responses=BINARY_RESPONSE,
            status_code=status.HTTP_200_OK,
        )

    async def _check(self, request: Request, *permissions: Permission) -> None:
        # Session mounts sit in both domains: the caller needs the session AND mounts permission.
        for permission in permissions:
            if not await check_action_access(
                user_uid=request.state.user_id,
                project_id=request.state.project_id,
                permission=permission,
            ):
                raise FORBIDDEN_EXCEPTION

    async def _require_mount(
        self, request: Request, *, mount_id: UUID, permission: Permission
    ) -> None:
        """A drive the caller may not open answers as an unknown mount."""
        if not await allow_mount(
            request, scope=MountScope(id=mount_id), permission=permission
        ):
            raise MountNotFound()

    async def _allow_session(
        self, request: Request, *, session_id: str, actions: tuple
    ) -> bool:
        """The session's policy for each action. False when it is hidden."""
        for action in actions:
            if not await allow_resource(
                request, action=action, resource=session_resource(session_id)
            ):
                return False
        return True

    @intercept_exceptions()
    async def fetch_session_mounts(
        self,
        request: Request,
        *,
        session_id: str = Query(...),
        include_archived: bool = Query(default=False),
    ) -> SessionMountsResponse:
        prefetch_session(request, session_id)
        await self._check(request, Permission.VIEW_SESSIONS, Permission.VIEW_MOUNTS)
        if not await self._allow_session(
            request, session_id=session_id, actions=(Permission.VIEW_MOUNTS,)
        ):
            session_id = _unknown_session_id()

        mounts = await self.session_mounts_service.query_mounts(
            project_id=UUID(request.state.project_id),
            mount_query=SessionMountQuery(
                session_id=session_id,
                include_archived=include_archived,
            ),
            windowing=None,
        )

        return SessionMountsResponse(count=len(mounts), mounts=mounts)

    @intercept_exceptions()
    async def query_session_mounts(
        self,
        request: Request,
        *,
        body: SessionMountQueryRequest,
        session_id: Optional[str] = Query(default=None),
        include_archived: bool = Query(default=False),
    ) -> SessionMountsResponse:
        await self._check(request, Permission.VIEW_SESSIONS, Permission.VIEW_MOUNTS)

        # session_id is required for the session-scoped view; query param wins, then body.
        resolved_session_id = session_id or (
            body.mount.session_id if body.mount else None
        )
        if not resolved_session_id:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="session_id is required for a session-scoped mounts query.",
            )
        if not await self._allow_session(
            request, session_id=resolved_session_id, actions=(Permission.VIEW_MOUNTS,)
        ):
            resolved_session_id = _unknown_session_id()

        mount_query = SessionMountQuery(
            session_id=resolved_session_id,
            include_archived=(
                include_archived
                or (body.mount.include_archived if body.mount else False)
            ),
        )

        mounts = await self.session_mounts_service.query_mounts(
            project_id=UUID(request.state.project_id),
            mount_query=mount_query,
            windowing=body.windowing,
        )

        return SessionMountsResponse(count=len(mounts), mounts=mounts)

    @intercept_exceptions()
    @handle_mount_exceptions()
    async def sign_session_mount_credentials(
        self,
        request: Request,
        *,
        session_id: str = Query(...),
        name: str = Query(
            default="cwd",
            description=(
                "Which session-scoped mount to sign, e.g. 'cwd' (default) or a "
                "per-harness transcript dir mount (e.g. 'claude-projects', "
                "'pi-sessions'). Each name is its own mount row / durable prefix."
            ),
        ),
    ) -> MountCredentialsResponse:
        _validate_session_id_http(session_id)

        # The session entry rides in this check's one cache read.
        prefetch_session(request, session_id)
        await self._check(request, Permission.RUN_SESSIONS, Permission.USE_MOUNTS)
        # Signing an unknown id creates its mount, so a hidden one answers the one
        # canonical not-found body.
        if not await self._allow_session(
            request,
            session_id=session_id,
            actions=(Permission.RUN_SESSIONS, Permission.USE_MOUNTS),
        ):
            raise not_found_exception()

        mount = await self.mounts_service.get_or_create_session_mount(
            project_id=UUID(request.state.project_id),
            user_id=UUID(str(request.state.user_id)),
            session_id=session_id,
            name=name,
        )

        credentials = await sign_mount_credentials(
            mounts_service=self.mounts_service,
            project_id=UUID(request.state.project_id),
            mount_id=mount.id,
        )
        return MountCredentialsResponse(count=1, mount=mount, credentials=credentials)

    @intercept_exceptions()
    @handle_mount_exceptions()
    async def upload_session_cwd_file(
        self,
        request: Request,
        *,
        file: FastAPIUploadFile,
        session_id: str = Query(...),
        path: Optional[str] = Query(default=None),
    ) -> MountFileWrittenResponse:
        """Write a file into the session's working directory, creating that mount if needed.

        The composer uses this for files over the attachment cap. A session that has not run
        yet has no working-directory mount, and the only other route that creates one also
        signs storage credentials, which the browser must never receive.
        """
        _validate_session_id_http(session_id)

        await self._check(request, Permission.EDIT_SESSIONS, Permission.EDIT_MOUNTS)
        # A composer upload is part of sending (rule S2). An upload to an unknown id
        # creates its mount, so a hidden one answers the one canonical not-found body.
        if not await self._allow_session(
            request, session_id=session_id, actions=(Permission.RUN_SESSIONS,)
        ):
            raise not_found_exception()

        mount = await self.mounts_service.get_or_create_session_mount(
            project_id=UUID(request.state.project_id),
            user_id=UUID(str(request.state.user_id)),
            session_id=session_id,
            name="cwd",
        )

        written = await upload_mount_file(
            mounts_service=self.mounts_service,
            project_id=UUID(request.state.project_id),
            mount_id=mount.id,
            file=file,
            path=path,
        )
        return MountFileWrittenResponse(path=written.path, size=written.size)

    @intercept_exceptions()
    @handle_mount_exceptions()
    async def upload_session_mount_file(
        self,
        request: Request,
        mount_id: UUID,
        *,
        file: FastAPIUploadFile,
        path: Optional[str] = Query(default=None),
    ) -> MountFileWrittenResponse:
        await self._check(request, Permission.EDIT_SESSIONS, Permission.EDIT_MOUNTS)
        await self._require_mount(
            request, mount_id=mount_id, permission=Permission.EDIT_MOUNTS
        )

        written = await upload_mount_file(
            mounts_service=self.mounts_service,
            project_id=UUID(request.state.project_id),
            mount_id=mount_id,
            file=file,
            path=path,
        )
        return MountFileWrittenResponse(path=written.path, size=written.size)

    @intercept_exceptions()
    @handle_mount_exceptions()
    async def download_session_mount_file(
        self,
        request: Request,
        mount_id: UUID,
        *,
        path: str = Query(...),
    ):
        await self._check(request, Permission.VIEW_SESSIONS, Permission.VIEW_MOUNTS)
        await self._require_mount(
            request, mount_id=mount_id, permission=Permission.VIEW_MOUNTS
        )

        return await download_mount_file(
            mounts_service=self.mounts_service,
            project_id=UUID(request.state.project_id),
            mount_id=mount_id,
            path=path,
        )


class SessionTurnsRouter:
    """Turns sub-router — /sessions/turns/*"""

    def __init__(self, *, turns_service: SessionTurnsService) -> None:
        self.turns_service = turns_service
        self.router = APIRouter()

        self.router.add_api_route(
            "/",
            self.append_turn,
            methods=["POST"],
            operation_id="append_turn",
            status_code=status.HTTP_200_OK,
            response_model=SessionTurnResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/complete",
            self.complete_turn,
            methods=["POST"],
            operation_id="complete_turn",
            status_code=status.HTTP_200_OK,
            response_model=SessionTurnResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/query",
            self.query_turns,
            methods=["POST"],
            operation_id="query_turns",
            status_code=status.HTTP_200_OK,
            response_model=SessionTurnsResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/{turn_id}",
            self.fetch_turn,
            methods=["GET"],
            operation_id="fetch_turn",
            status_code=status.HTTP_200_OK,
            response_model=SessionTurnResponse,
            response_model_exclude_none=True,
        )

    @intercept_exceptions()
    async def append_turn(
        self,
        request: Request,
        body: SessionTurnAppendRequest,
    ) -> SessionTurnResponse:
        project_id: UUID = request.state.project_id
        user_id: UUID = request.state.user_id

        # The capability check stays ahead of the continuity shortcut of
        # `allow_session_write`: a role that lost RUN_SESSIONS is refused with 403 even
        # when its turn's admission record would let the write through. The session entry
        # rides in this check's one cache read.
        prefetch_session_write(
            request,
            session_id=body.session_id,
            turn_id=str(body.turn_id) if body.turn_id else None,
        )
        if not await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(request.state.project_id),
            permission=Permission.RUN_SESSIONS,
        ):
            raise FORBIDDEN_EXCEPTION
        # A hidden session answers the canonical not-found body, as one with no row does.
        if not await allow_session_write(
            request,
            session_id=body.session_id,
            turn_id=str(body.turn_id) if body.turn_id else None,
        ):
            raise not_found_exception()
        # A turn needs its session's row. The check found none: a row created since was
        # never checked, and the runner appends only after its heartbeat created the row.
        if session_was_missing(
            project_id=UUID(str(project_id)), session_id=body.session_id
        ):
            raise not_found_exception()

        # Runtime handles are reused on the next turn, so only the runner may write them.
        runner_verified = has_valid_runner_token(request)

        try:
            turn = await self.turns_service.append_turn(
                project_id=project_id,
                user_id=user_id,
                turn=SessionTurnCreate(
                    session_id=body.session_id,
                    turn_id=body.turn_id,
                    stream_id=body.stream_id,
                    turn_index=body.turn_index,
                    harness_kind=body.harness_kind,
                    agent_session_id=body.agent_session_id if runner_verified else None,
                    sandbox_id=body.sandbox_id if runner_verified else None,
                    references=body.references,
                    parameters=(
                        stamp_effective_parameters(body.parameters)
                        if runner_verified
                        else None
                    ),
                    trace_id=body.trace_id,
                    span_id=body.span_id,
                    start_time=body.start_time,
                    end_time=body.end_time,
                    # Attribution comes from the request's credential, never the body.
                    envelope=request_run_envelope(request),
                ),
            )
        except SessionTurnStreamMismatch as error:
            # The stream is another session's row: answered as a hidden session.
            raise not_found_exception() from error
        return SessionTurnResponse(count=1, turn=turn)

    @intercept_exceptions()
    async def complete_turn(
        self,
        request: Request,
        body: SessionTurnCompleteRequest,
    ) -> SessionTurnResponse:
        project_id: UUID = request.state.project_id
        user_id: UUID = request.state.user_id

        prefetch_session(request, body.session_id)
        if not await check_action_access(
            user_uid=str(user_id),
            project_id=str(project_id),
            permission=Permission.RUN_SESSIONS,
        ):
            raise FORBIDDEN_EXCEPTION

        try:
            # The body names no turn: always the full check. Hidden answers like a
            # session without that turn.
            if not await allow_session_write(
                request, session_id=body.session_id, turn_id=None
            ):
                raise SessionTurnNotFound(body.session_id, body.turn_index)
            # Runtime handles and usage are kept only from the runner.
            runner_verified = has_valid_runner_token(request)
            turn = await self.turns_service.complete_turn(
                project_id=project_id,
                turn=SessionTurnComplete(
                    session_id=body.session_id,
                    turn_index=body.turn_index,
                    agent_session_id=(
                        body.agent_session_id if runner_verified else None
                    ),
                    end_time=body.end_time,
                    usage=body.usage if runner_verified else None,
                    envelope=request_run_envelope(request),
                ),
            )
        except SessionTurnNotFound as e:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=e.message,
            ) from e
        return SessionTurnResponse(count=1, turn=turn)

    @intercept_exceptions()
    async def query_turns(
        self,
        request: Request,
        body: SessionTurnQueryRequest,
    ) -> SessionTurnsResponse:
        project_id: UUID = request.state.project_id
        user_id: UUID = request.state.user_id

        prefetch_session(request, body.query.session_id if body.query else None)
        if not await check_action_access(
            user_uid=str(user_id),
            project_id=str(project_id),
            permission=Permission.VIEW_SESSIONS,
        ):
            raise FORBIDDEN_EXCEPTION

        query = body.query
        session_id = query.session_id if query else None
        if session_id and not await allow_resource(
            request,
            action=Permission.VIEW_SESSIONS,
            resource=session_resource(session_id),
        ):
            query = query.model_copy(update={"session_id": _unknown_session_id()})
        elif session_id and session_was_missing(
            project_id=UUID(str(project_id)), session_id=session_id
        ):
            # The check's policy read found no row for this session. A turn references a
            # session row (a NOT NULL foreign key), and its insert refuses a stream that
            # is not its own session's row, so no turn belongs here. A turn an
            # earlier build wrote with another session's stream stays unread: it is
            # that session's data, shown as a session with no row shows nothing.
            if body.windowing is not None and body.windowing.next is not None:
                # No turn of this session can be the cursor: as for a hidden session.
                raise _invalid_cursor()
            return SessionTurnsResponse(count=0, turns=[])
        elif not session_id and body.windowing is not None and body.windowing.next:
            # A query across sessions: the cursor must be a turn of a session the
            # caller may read, else it answers as an unknown id.
            cursor = await self.turns_service.fetch_turn(
                project_id=project_id, turn_id=body.windowing.next
            )
            if cursor is None or not await allow_resource(
                request,
                action=Permission.VIEW_SESSIONS,
                resource=session_resource(cursor.session_id),
            ):
                raise _invalid_cursor()

        try:
            turns = await self.turns_service.query_turns(
                project_id=project_id,
                query=query,
                windowing=body.windowing,
            )
        except SessionTurnCursorInvalid as error:
            raise _invalid_cursor() from error
        if not session_id:
            # A query across sessions: drop the turns of hidden sessions.
            turns = await _visible_items(
                request, turns, session_id_of=lambda item: item.session_id
            )
        return SessionTurnsResponse(count=len(turns), turns=turns)

    @intercept_exceptions()
    async def fetch_turn(
        self,
        request: Request,
        turn_id: UUID,
    ) -> SessionTurnResponse:
        project_id: UUID = request.state.project_id
        user_id: UUID = request.state.user_id

        if not await check_action_access(
            user_uid=str(user_id),
            project_id=str(project_id),
            permission=Permission.VIEW_SESSIONS,
        ):
            raise FORBIDDEN_EXCEPTION

        turn = await self.turns_service.fetch_turn(
            project_id=project_id,
            turn_id=turn_id,
        )
        if turn is not None and not await allow_resource(
            request,
            action=Permission.VIEW_SESSIONS,
            resource=session_resource(turn.session_id),
        ):
            turn = None
        return SessionTurnResponse(count=1 if turn else 0, turn=turn)


class SessionFeedbackRouter:
    """Feedback sub-router — /sessions/feedback/*

    The caller's own chat feedback on a session, read with the session's view check,
    so a role without `VIEW_SPANS` reads it too.
    """

    def __init__(self, *, simple_traces_service: SimpleTracesService) -> None:
        self.simple_traces_service = simple_traces_service
        self.router = APIRouter()

        self.router.add_api_route(
            "/feedback/query",
            self.query_session_feedback,
            methods=["POST"],
            operation_id="query_session_feedback",
            status_code=status.HTTP_200_OK,
            response_model=SessionFeedbackResponse,
            response_model_exclude_none=True,
        )

    @intercept_exceptions()
    async def query_session_feedback(
        self,
        request: Request,
        body: SessionFeedbackQueryRequest,
    ) -> SessionFeedbackResponse:
        project_id: UUID = request.state.project_id
        user_id: UUID = request.state.user_id

        prefetch_session(request, body.session_id)
        if not await check_action_access(
            user_uid=str(user_id),
            project_id=str(project_id),
            permission=Permission.VIEW_SESSIONS,
        ):
            raise FORBIDDEN_EXCEPTION

        session_id = body.session_id
        if not await allow_resource(
            request,
            action=Permission.VIEW_SESSIONS,
            resource=session_resource(session_id),
        ):
            session_id = _unknown_session_id()

        annotations = await self.simple_traces_service.query_session_feedback(
            project_id=UUID(str(project_id)),
            user_id=UUID(str(user_id)),
            session_id=session_id,
        )
        return SessionFeedbackResponse(count=len(annotations), annotations=annotations)


class SessionsRootRouter:
    """Root session-level operations — /sessions/query, /sessions/ (DELETE),
    /sessions/archive, /sessions/unarchive.

    Orchestrates across facets via `SessionsService`, anchored on `session_id`
    (never `stream_id`). RBAC: VIEW_SESSIONS for query, EDIT_SESSIONS for the
    three mutations.
    """

    def __init__(
        self,
        *,
        sessions_service: SessionsService,
        streams_service: Optional[SessionStreamsService] = None,
        records_service: Optional[RecordsService] = None,
        interactions_service: Optional[SessionInteractionsService] = None,
        turns_service: Optional[SessionTurnsService] = None,
        inputs_service: Optional[SessionInputsService] = None,
    ) -> None:
        self.sessions_service = sessions_service
        self.streams_service = streams_service
        self.records_service = records_service
        self.interactions_service = interactions_service
        self.turns_service = turns_service
        self.inputs_service = inputs_service
        self.router = APIRouter()

        self.router.add_api_route(
            "/sessions/query",
            self.query_sessions,
            methods=["POST"],
            operation_id="query_sessions",
            status_code=status.HTTP_200_OK,
            response_model=SessionsResponse,
            response_model_exclude_none=True,
            tags=["Sessions"],
        )
        self.router.add_api_route(
            "/sessions/",
            self.delete_session,
            methods=["DELETE"],
            operation_id="delete_session",
            status_code=status.HTTP_200_OK,
            tags=["Sessions"],
        )
        if inputs_service is not None:
            # The snapshot itself is `get_session_snapshot`, registered below: one route serves
            # both the reconnect watermark and the durable queue.
            self.router.add_api_route(
                "/sessions/{session_id}/inputs/{input_id}",
                self.update_pending_input,
                methods=["PATCH"],
                operation_id="update_pending_session_input",
                response_model=PendingInputResponse,
                tags=["Sessions"],
            )
            self.router.add_api_route(
                "/sessions/{session_id}/inputs/{input_id}",
                self.remove_pending_input,
                methods=["DELETE"],
                operation_id="remove_pending_session_input",
                response_model=PendingInputResponse,
                tags=["Sessions"],
            )
        self.router.add_api_route(
            "/sessions/archive",
            self.archive_session,
            methods=["POST"],
            operation_id="archive_session",
            status_code=status.HTTP_200_OK,
            response_model=SessionResponse,
            response_model_exclude_none=True,
            tags=["Sessions"],
        )
        self.router.add_api_route(
            "/sessions/unarchive",
            self.unarchive_session,
            methods=["POST"],
            operation_id="unarchive_session",
            status_code=status.HTTP_200_OK,
            response_model=SessionResponse,
            response_model_exclude_none=True,
            tags=["Sessions"],
        )
        self.router.add_api_route(
            "/sessions/{session_id}",
            self.get_session_snapshot,
            methods=["GET"],
            operation_id="get_session_snapshot",
            status_code=status.HTTP_200_OK,
            response_model=SessionSnapshotResponse,
            response_model_exclude_none=True,
            tags=["Sessions"],
        )

    @intercept_exceptions()
    @_handle_session_exceptions()
    async def get_session_snapshot(
        self,
        request: Request,
        session_id: str,
    ) -> SessionSnapshotResponse:
        _validate_session_id_http(session_id)
        if not await allow_resource(
            request,
            action=Permission.VIEW_SESSIONS,
            resource=session_resource(session_id),
        ):
            # The snapshot of an unknown id.
            session_id = _unknown_session_id()
        if self.streams_service is None or self.interactions_service is None:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE)
        if env.sessions.shared_reader and (
            self.records_service is None or self.turns_service is None
        ):
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE)

        project_id = UUID(str(request.state.project_id))
        stream = await self.streams_service.fetch(
            project_id=project_id,
            session_id=session_id,
        )
        session = None
        execution = None
        read = None
        if env.sessions.shared_reader and stream is not None:
            session = sanitize_session_stream(stream)
            read = await self.records_service.get_read_state(
                project_id=project_id,
                session_id=session_id,
            )
            if getattr(stream, "history_incomplete", False):
                read = read.model_copy(update={"history_complete": False})
            execution = await self.turns_service.latest_turn(
                project_id=project_id,
                session_id=session_id,
            )
        interactions = await self.interactions_service.query_interactions(
            project_id=project_id,
            query=SessionInteractionQuery(
                session_id=session_id,
                status=SessionInteractionStatus.pending,
            ),
        )
        # The durable queue half. It is optional: a deployment without the inputs service still
        # gets the reconnect half, and reports an empty queue rather than failing the snapshot.
        inputs = (
            await self.inputs_service.list_pending(
                project_id=project_id,
                session_id=session_id,
            )
            if self.inputs_service is not None
            else []
        )
        # The stream remains the lifecycle source even when its reconnect representation is hidden.
        execution_state = SessionExecutionSnapshot(
            id=(stream.stopping_turn_id or stream.turn_id) if stream else None,
            state=(
                "stopping"
                if stream and stream.stopping_turn_id
                else "running"
                if stream and stream.flags.is_running
                else "idle"
            ),
        )
        return SessionSnapshotResponse(
            session=session,
            execution=execution,
            execution_state=execution_state,
            pending=SessionSnapshotPending(inputs=inputs, interactions=interactions),
            read=read,
            capabilities=_session_capabilities(),
        )

    @intercept_exceptions()
    async def query_sessions(
        self,
        request: Request,
        body: SessionQueryRequest,
    ) -> SessionsResponse:
        project_id = request.state.project_id
        user_id = request.state.user_id

        prefetch_session_list(request)
        if not await check_action_access(
            user_uid=str(user_id),
            project_id=str(project_id),
            permission=Permission.VIEW_SESSIONS,
        ):
            raise FORBIDDEN_EXCEPTION

        if SessionExpansion.trigger in body.expand and not await check_action_access(
            user_uid=str(user_id),
            project_id=str(project_id),
            permission=Permission.VIEW_TRIGGERS,
        ):
            # Every other trigger read gates on VIEW_TRIGGERS; this one only checked
            # VIEW_SESSIONS, so a custom role with the former but not the latter could
            # read trigger names through the expansion (P2-3). Degrade rather than 403 —
            # drop the expansion so `trigger.name` comes back None like an unrequested
            # expansion, and the rest of the row still renders.
            body = body.model_copy(
                update={
                    "expand": [
                        expansion
                        for expansion in body.expand
                        if expansion != SessionExpansion.trigger
                    ]
                }
            )

        normalized = normalize_session_query_request(body)
        page = await self.sessions_service.query_sessions_page(
            project_id=UUID(str(project_id)),
            read_scope=await session_read_scope_for_request(request),
            query=normalized.predicates,
            lifecycle=normalized.lifecycle,
            options=normalized.options,
            windowing=normalized.windowing,
        )
        response_windowing = compute_session_response_windowing(
            sessions=page.sessions,
            requested=normalized.windowing,
        )
        sessions = [sanitize_session_stream(session) for session in page.sessions]
        return SessionsResponse(
            count=len(page.sessions),
            total=page.total,
            sessions=sessions,
            windowing=response_windowing,
        )

    @intercept_exceptions()
    async def update_pending_input(
        self,
        request: Request,
        session_id: str,
        input_id: UUID,
        payload: PendingInputUpdateRequest,
    ) -> PendingInputResponse:
        _validate_session_id_http(session_id)
        project_id = UUID(str(request.state.project_id))
        user_id = request.state.user_id
        if not await allow_resource(
            request,
            action=Permission.RUN_SESSIONS,
            resource=session_resource(session_id),
        ):
            raise _pending_input_not_found(input_id=str(input_id))
        # The editor is the sender of this request's own envelope, not the user behind
        # its credential: an API key carries no sender.
        envelope = request_run_envelope(request)
        try:
            item = await self.inputs_service.update(
                project_id=project_id,
                user_id=UUID(str(user_id)) if user_id else None,
                session_id=session_id,
                input_id=input_id,
                update=payload,
                sender=envelope.sender if envelope is not None else None,
            )
        except SessionInputNotFound as error:
            raise HTTPException(
                status_code=404,
                detail={
                    "code": "pending_input_not_found",
                    "message": str(error),
                    "retryable": False,
                    "details": {"input_id": str(input_id)},
                },
            ) from error
        except SessionInputEditRefused as error:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail={
                    "code": "pending_input_edit_refused",
                    "message": str(error),
                    "retryable": False,
                    "details": {"input_id": error.input_id, "reason": error.reason},
                },
            ) from error
        except SessionInputNotEditable as error:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "pending_input_not_editable",
                    "message": str(error),
                    "retryable": False,
                    "details": {"input_id": str(input_id)},
                },
            ) from error
        except SessionInputContentInvalid as error:
            raise HTTPException(
                status_code=422,
                detail={
                    "code": "pending_input_content_invalid",
                    "message": str(error),
                    "retryable": False,
                    "details": {"input_id": str(input_id)},
                },
            ) from error
        return PendingInputResponse(input=item)

    @intercept_exceptions()
    async def remove_pending_input(
        self, request: Request, session_id: str, input_id: UUID
    ) -> PendingInputResponse:
        _validate_session_id_http(session_id)
        project_id = UUID(str(request.state.project_id))
        user_id = request.state.user_id
        if not await allow_resource(
            request,
            action=Permission.RUN_SESSIONS,
            resource=session_resource(session_id),
        ):
            raise _pending_input_not_found(input_id=str(input_id))
        try:
            item = await self.inputs_service.remove(
                project_id=project_id,
                user_id=UUID(str(user_id)) if user_id else None,
                session_id=session_id,
                input_id=input_id,
            )
        except SessionInputNotFound as error:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={
                    "code": "pending_input_not_found",
                    "message": str(error),
                    "retryable": False,
                    "details": {"input_id": error.input_id},
                },
            ) from error
        except SessionInputNotRemovable as error:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "pending_input_promoted",
                    "message": str(error),
                    "retryable": False,
                    "details": {"input_id": error.input_id},
                },
            ) from error
        return PendingInputResponse(input=item)

    @intercept_exceptions()
    async def delete_session(
        self,
        request: Request,
        session_id: str = Query(...),
    ) -> dict:
        _validate_session_id_http(session_id)
        project_id = request.state.project_id
        user_id = request.state.user_id

        # A delete of an unknown id deletes nothing and succeeds.
        if not await allow_session_delete(request, session_id=session_id):
            return {"ok": True}

        await self.sessions_service.delete_session(
            project_id=UUID(str(project_id)),
            user_id=UUID(str(user_id)),
            session_id=session_id,
        )
        return {"ok": True}

    @intercept_exceptions()
    async def archive_session(
        self,
        request: Request,
        session_id: str = Query(...),
    ) -> SessionResponse:
        _validate_session_id_http(session_id)
        project_id = request.state.project_id
        user_id = request.state.user_id

        if not await allow_resource(
            request,
            action=Permission.EDIT_SESSIONS,
            resource=session_resource(session_id),
        ):
            return SessionResponse(count=0, session=None)

        session = await self.sessions_service.archive_session(
            project_id=UUID(str(project_id)),
            user_id=UUID(str(user_id)),
            session_id=session_id,
        )
        return SessionResponse(
            count=1 if session else 0,
            session=sanitize_session_stream(session),
        )

    @intercept_exceptions()
    async def unarchive_session(
        self,
        request: Request,
        session_id: str = Query(...),
    ) -> SessionResponse:
        _validate_session_id_http(session_id)
        project_id = request.state.project_id
        user_id = request.state.user_id

        if not await allow_resource(
            request,
            action=Permission.EDIT_SESSIONS,
            resource=session_resource(session_id),
        ):
            return SessionResponse(count=0, session=None)

        session = await self.sessions_service.unarchive_session(
            project_id=UUID(str(project_id)),
            user_id=UUID(str(user_id)),
            session_id=session_id,
        )
        return SessionResponse(
            count=1 if session else 0,
            session=sanitize_session_stream(session),
        )


# ---------------------------------------------------------------------------
# Session control — durable commands (Stop)
# ---------------------------------------------------------------------------


def _handle_command_exceptions():
    """Map the commands plane's domain errors onto status codes.

    A separate decorator from `_handle_session_exceptions` so the two planes' error vocabularies
    stay apart: a conflict here means "the execution you named is not the one running", which is
    a different thing from the streams plane's "this session is already busy".
    """

    def decorator(func):
        @wraps(func)
        async def wrapper(*args, **kwargs):
            try:
                return await func(*args, **kwargs)
            except SessionIdInvalid as e:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=e.message,
                ) from e
            except SessionIdTombstoned as e:
                # A deleted private session's id: answered as a hidden session.
                raise not_found_exception() from e
            except ExecutionExpectationFailed as e:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "message": e.message,
                        "current_execution_id": e.current,
                    },
                ) from e
            except SessionCommandIdempotencyConflict as e:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=e.message,
                ) from e
            except SessionCommandNotFound as e:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=e.message,
                ) from e
            except SessionCommandNotClaimable as e:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={"message": e.message, "state": e.state},
                ) from e
            except InteractionResponseConflict as e:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "code": e.code,
                        "message": e.message,
                        "retryable": False,
                        **({"details": e.details} if e.details else {}),
                    },
                ) from e

        return wrapper

    return decorator


def _handle_input_exceptions():
    def decorator(func):
        @wraps(func)
        async def wrapper(*args, **kwargs):
            try:
                return await func(*args, **kwargs)
            except SessionInputBusy as error:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "code": "session_busy",
                        "message": str(error),
                        "retryable": True,
                        "next_step": "Retry after the current execution settles.",
                        "details": {"current_execution_id": error.current_execution_id},
                    },
                ) from error
            except SessionInputKeyReserved as error:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail={
                        "code": "idempotency_key_reserved",
                        "message": str(error),
                        "retryable": False,
                        "next_step": "Send a key that does not start with 'ag:'.",
                        "details": {"field": "Idempotency-Key"},
                    },
                ) from error
            except SessionInputIdempotencyConflict as error:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "code": "idempotency_key_reused",
                        "message": str(error),
                        "retryable": False,
                        "next_step": "Reuse the original body or send a new key.",
                    },
                ) from error
            except ValueError as error:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail={
                        "code": "validation_error",
                        "message": str(error),
                        "retryable": False,
                    },
                ) from error

        return wrapper

    return decorator


def _pending_input_not_found(*, input_id: str) -> HTTPException:
    error = SessionInputNotFound(input_id)
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail={
            "code": "pending_input_not_found",
            "message": str(error),
            "retryable": False,
            "details": {"input_id": input_id},
        },
    )


def _unknown_session_cancel_response(
    *, expected_execution_id: Optional[str]
) -> JSONResponse:
    """What a Stop on an unknown session answers, without its write: nothing runs, so
    a named execution fails the expectation and an unnamed Stop is a settled no-op."""

    if expected_execution_id is not None:
        raise ExecutionExpectationFailed(expected=expected_execution_id, current=None)
    body = SessionCancelResponse(
        command=SessionCommandRef(id=UUID(str(uuid7())), state="obsolete"),
        execution=SessionExecutionRef(id=None, state="idle"),
    )
    return JSONResponse(
        status_code=status.HTTP_200_OK, content=body.model_dump(mode="json")
    )


class SessionControlRouter:
    """The Stop plane: one public route and one internal one.

    `POST /sessions/{session_id}/cancel` is the product's Stop. It is deliberately NOT behind
    the runner concurrency limit: refusing to STOP work because a project is at its run limit
    would be the exact wrong answer to a busy project.

    `POST /sessions/control/commands/{command_id}/outcome` is how the runner reports what
    happened. It authenticates with the shared runner token rather than a project credential,
    because the runner holds no project credential of its own for a command it was handed. The
    command id resolves the project, so a caller still cannot reach across tenants: it can only
    settle a command whose id it already knows and that it currently holds the claim on.
    """

    def __init__(
        self,
        *,
        commands_service: SessionCommandsService,
        inputs_service: Optional[SessionInputsService] = None,
    ) -> None:
        self._service = commands_service
        self._inputs_service = inputs_service
        self.router = APIRouter()

        self.router.add_api_route(
            "/sessions/{session_id}/cancel",
            self.cancel_session_execution,
            methods=["POST"],
            operation_id="cancel_session_execution",
            tags=["Sessions"],
        )
        self.router.add_api_route(
            "/sessions/{session_id}/continuations/resume",
            self.resume_session_continuation,
            methods=["POST"],
            operation_id="resume_session_continuation",
            tags=["Sessions"],
        )
        self.router.add_api_route(
            "/sessions/control/commands/{command_id}/outcome",
            self.report_command_outcome,
            methods=["POST"],
            operation_id="report_session_command_outcome",
            tags=["Sessions"],
            include_in_schema=False,
        )
        if inputs_service is not None:
            self.router.add_api_route(
                "/sessions/{session_id}/inputs/{input_id}/send-now",
                self.send_pending_input_now,
                methods=["POST"],
                operation_id="send_pending_session_input_now",
                response_model=PendingInputAdmissionResponse,
                tags=["Sessions"],
            )
            self.router.add_api_route(
                "/sessions/control/inputs/admit",
                self.admit_session_input,
                methods=["POST"],
                operation_id="admit_session_input",
                include_in_schema=False,
                tags=["Sessions"],
            )

    @intercept_exceptions()
    @_handle_input_exceptions()
    @_handle_command_exceptions()
    async def send_pending_input_now(
        self, request: Request, session_id: str, input_id: UUID
    ) -> JSONResponse:
        _validate_session_id_http(session_id)
        project_id = UUID(str(request.state.project_id))
        user_id = request.state.user_id
        if not await allow_resource(
            request,
            action=Permission.RUN_SESSIONS,
            resource=session_resource(session_id),
        ):
            # An unknown session has no execution to send into.
            raise SessionInputBusy()
        try:
            admission = await self._service.send_pending_input_now(
                project_id=project_id,
                user_id=UUID(str(user_id)) if user_id else None,
                session_id=session_id,
                input_id=input_id,
            )
        except (SessionInputNotFound, SessionInputRemoved) as error:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND
                if isinstance(error, SessionInputNotFound)
                else status.HTTP_409_CONFLICT,
                detail={
                    "code": "pending_input_not_found"
                    if isinstance(error, SessionInputNotFound)
                    else "pending_input_removed",
                    "message": str(error),
                    "retryable": False,
                    "details": {"input_id": error.input_id},
                },
            ) from error
        return JSONResponse(
            status_code=status.HTTP_202_ACCEPTED,
            content=PendingInputAdmissionResponse(**admission.model_dump()).model_dump(
                mode="json", exclude_none=True
            ),
        )

    @intercept_exceptions()
    @_handle_input_exceptions()
    async def admit_session_input(
        self, request: Request, payload: PendingInputAdmissionRequest
    ) -> JSONResponse:
        project_id = UUID(str(request.state.project_id))
        user_id = request.state.user_id
        # An input to an unknown id starts the session, so a hidden one answers the one
        # canonical not-found body.
        if not await allow_resource(
            request,
            action=Permission.RUN_SESSIONS,
            resource=session_resource(payload.session_id),
        ):
            raise not_found_exception()
        idempotency_key = request.headers.get("Idempotency-Key")
        if idempotency_key is not None:
            idempotency_key = (
                idempotency_key.strip()[:_MAX_IDEMPOTENCY_KEY_CHARACTERS] or None
            )
        # `ag:` keys are server keys; a client may not take one first.
        if is_reserved_input_key(idempotency_key):
            raise SessionInputKeyReserved()
        admission = await self._inputs_service.admit(
            project_id=project_id,
            user_id=UUID(str(user_id)) if user_id else None,
            session_id=payload.session_id,
            content=payload.content,
            policy=payload.on_busy,
            idempotency_key=idempotency_key,
            envelope=request_run_envelope(request),
        )
        if (
            payload.on_busy == "steer"
            and admission.action == "pending"
            and admission.input is not None
            and admission.input.state == PendingInputState.pending
        ):
            # The input is durable before Stop is requested. A refused or unreachable Stop
            # therefore never loses the user's message; it stays visible and removable.
            try:
                await self._service.request_cancel(
                    project_id=project_id,
                    user_id=UUID(str(user_id)) if user_id else None,
                    session_id=payload.session_id,
                    expected_execution_id=admission.execution_id,
                    idempotency_key=steer_cancel_key(admission.input.id),
                    steer_input_id=admission.input.id,
                )
            except Exception as error:  # noqa: BLE001 - the input is already durable
                log.warning(
                    "steer stop request failed input=%s session=%s: %s",
                    admission.input.id,
                    payload.session_id,
                    error,
                )
        response = PendingInputAdmissionResponse(**admission.model_dump())
        return JSONResponse(
            status_code=(
                status.HTTP_202_ACCEPTED
                if admission.action == "pending"
                else status.HTTP_200_OK
            ),
            content=response.model_dump(mode="json", exclude_none=True),
        )

    @intercept_exceptions()
    @_handle_command_exceptions()
    async def cancel_session_execution(
        self,
        request: Request,
        session_id: str,
        payload: Optional[SessionCancelRequest] = None,
    ) -> JSONResponse:
        project_id = request.state.project_id
        user_id = request.state.user_id

        prefetch_session(request, session_id)
        has_permission = await check_action_access(
            user_uid=str(user_id),
            project_id=str(project_id),
            permission=Permission.RUN_SESSIONS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION

        idempotency_key = request.headers.get("Idempotency-Key")
        if idempotency_key is not None:
            idempotency_key = idempotency_key.strip()
            if len(idempotency_key) > _MAX_IDEMPOTENCY_KEY_CHARACTERS:
                return _idempotency_key_too_long_response()
            idempotency_key = idempotency_key or None

        if not await allow_resource(
            request,
            action=Permission.RUN_SESSIONS,
            resource=session_resource(session_id),
        ):
            return _unknown_session_cancel_response(
                expected_execution_id=(
                    payload.expected_execution_id if payload else None
                )
            )

        admission = await self._service.request_cancel(
            project_id=UUID(str(project_id)),
            user_id=UUID(str(user_id)) if user_id else None,
            session_id=session_id,
            expected_execution_id=payload.expected_execution_id if payload else None,
            idempotency_key=idempotency_key,
        )

        body = SessionCancelResponse(
            command=SessionCommandRef(
                id=admission.command.id,
                state=admission.command.state.value,
            ),
            execution=SessionExecutionRef(
                id=admission.execution_id,
                state="stopping" if admission.accepted else "idle",
            ),
        )
        # 202 and not 200 for the accepted case: the work is not done when the response
        # returns. The caller learns the outcome from the session's own state.
        return JSONResponse(
            status_code=(
                status.HTTP_202_ACCEPTED if admission.accepted else status.HTTP_200_OK
            ),
            content=body.model_dump(mode="json"),
        )

    @intercept_exceptions()
    @_handle_command_exceptions()
    async def resume_session_continuation(
        self,
        request: Request,
        session_id: str,
    ) -> SessionContinuationResumeResponse:
        project_id = request.state.project_id

        if not await allow_resource(
            request,
            action=Permission.RUN_SESSIONS,
            resource=session_resource(session_id),
        ):
            return SessionContinuationResumeResponse(resumed=False)

        resumed = bool(
            await self._service.resume_recoverable_continuation(
                project_id=UUID(str(project_id)),
                session_id=session_id,
            )
        )
        return SessionContinuationResumeResponse(resumed=resumed)

    @intercept_exceptions()
    @_handle_command_exceptions()
    async def report_command_outcome(
        self,
        request: Request,
        command_id: UUID,
        payload: SessionControlOutcomeRequest,
    ) -> SessionControlOutcomeResponse:
        assert_runner_token(request)

        report = await self._service.report_outcome(
            command_id=command_id,
            replica_id=payload.replica_id,
            result=payload.result,
            execution_id=payload.execution.id,
            execution_state=payload.execution.state,
            error=payload.execution.error,
        )
        return SessionControlOutcomeResponse(
            command=SessionCommandSettlement(
                id=report.command.id,
                state=report.command.state.value,
                outcome=(
                    report.command.outcome.value if report.command.outcome else "failed"
                ),
                settled_at=report.command.settled_at,
            ),
            admitted=report.admitted,
        )


# ---------------------------------------------------------------------------
# Top-level composer
# ---------------------------------------------------------------------------


class SessionsRouter:
    """Composes all session sub-domain routers into one object.

    The entrypoint mounts:
      sessions_router.streams.router               → no prefix (paths include /sessions/streams/…)
      sessions_router.records.router               → prefix /sessions/records
      sessions_router.interactions.router          → prefix /sessions/interactions
      sessions_router.attachments.router           → prefix /sessions
      sessions_router.mounts.router                → prefix /sessions
      sessions_router.turns.router                 → prefix /sessions/turns
      sessions_router.feedback.router              → prefix /sessions
      sessions_router.root.router                  → no prefix (paths include /sessions/query, /sessions/, /sessions/archive, /sessions/unarchive)
      sessions_router.control.router               → no prefix (paths include /sessions/{session_id}/cancel and /sessions/control/…)

    `control` MUST be mounted AFTER `root`. `/sessions/{session_id}/cancel` is a two-segment
    path and `/sessions/query` is one, so they cannot actually collide — but mounting the
    literal routes first keeps that true for any two-segment literal added later.
    """

    def __init__(
        self,
        *,
        streams_service: SessionStreamsService,
        records_service: RecordsService,
        interactions_service: SessionInteractionsService,
        attachments_service: SessionAttachmentsService,
        session_mounts_service: SessionMountsService,
        mounts_service: MountsService,
        turns_service: SessionTurnsService,
        sessions_service: SessionsService,
        commands_service: SessionCommandsService,
        run_admission: RunAdmission,
        simple_traces_service: SimpleTracesService,
        inputs_service: Optional[SessionInputsService] = None,
    ) -> None:
        self.streams = SessionStreamsRouter(
            service=streams_service,
            interactions_service=interactions_service,
            run_admission=run_admission,
            records_service=records_service,
            commands_service=commands_service,
        )
        self.records = RecordsRouter(
            records_service=records_service,
            commands_service=commands_service,
        )
        self.interactions = InteractionsRouter(
            interactions_service=interactions_service,
            commands_service=commands_service,
        )
        self.attachments = SessionAttachmentsRouter(
            attachments_service=attachments_service,
        )
        self.mounts = SessionMountsRouter(
            session_mounts_service=session_mounts_service,
            mounts_service=mounts_service,
        )
        self.turns = SessionTurnsRouter(turns_service=turns_service)
        self.feedback = SessionFeedbackRouter(
            simple_traces_service=simple_traces_service
        )
        self.root = SessionsRootRouter(
            sessions_service=sessions_service,
            streams_service=streams_service,
            records_service=records_service,
            interactions_service=interactions_service,
            turns_service=turns_service,
            inputs_service=inputs_service,
        )
        self.control = SessionControlRouter(
            commands_service=commands_service, inputs_service=inputs_service
        )
