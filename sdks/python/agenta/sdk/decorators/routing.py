# /agenta/sdk/decorators/routing.py

import warnings
import httpx
from typing import Any, AsyncGenerator, Callable, Dict, List, Optional, Tuple, Union
from hashlib import sha256
from json import dumps
from uuid import UUID
from traceback import format_exception

from fastapi import FastAPI, APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse, Response
from starlette.routing import Mount

from agenta.sdk.utils.exceptions import suppress
from agenta.sdk.utils.logging import get_module_logger
from agenta.sdk.models.workflows import (
    details_of,
    failure_code_of,
    retry_after_of,
    returned_stacktrace,
    WorkflowInvokeRequest,
    WorkflowInspectRequest,
    WorkflowInspectResponse,
    WorkflowServiceStatus,
    WorkflowBatchResponse,
    WorkflowStreamingResponse,
    WorkflowBaseResponse,
    WorkflowServiceResponseData,
)
from agenta.sdk.agents.adapters.vercel.routing import (
    set_vercel_message_protocol_headers,
)
from agenta.sdk.agents.adapters.vercel.messages import (
    vercel_messages_to_agenta_messages,
    agenta_messages_to_vercel_messages,
)
from agenta.sdk.agents.adapters.vercel.stream import (
    agent_stream_to_vercel_stream,
)
from agenta.sdk.middlewares.routing.otel import header_session_id
from agenta.sdk.agents.adapters.vercel.sse import (
    VERCEL_UI_MESSAGE_STREAM_HEADERS as _VERCEL_UI_MESSAGE_STREAM_HEADERS,
    vercel_sse_stream as _vercel_sse_stream,
)
from agenta.sdk.middlewares.routing.cors import CORSMiddleware
from agenta.sdk.middlewares.routing.auth import AuthMiddleware
from agenta.sdk.middlewares.routing.otel import OTelMiddleware
from agenta.sdk.middlewares.running.vault import invalidate_secrets_cache
from agenta.sdk.engines.tracing.server import RouteSpanNameMiddleware
from agenta.sdk.contexts.routing import RoutingContext, routing_context_manager
from agenta.sdk.contexts.tracing import TracingContext, tracing_context_manager
from agenta.sdk.decorators.running import auto_workflow, inspect_workflow, Workflow
from agenta.sdk.engines.running.errors import ErrorStatus
from agenta.sdk.redaction.redactor import strip_echoed_key_fragments
from agenta.sdk.agents.platform.connection import PlatformConnection


log = get_module_logger(__name__)


# ---------------------------------------------------------------------------
# Reserved path segments — may not appear anywhere in a route path.
# These names are used by the per-route namespace triple itself.
# ---------------------------------------------------------------------------

_RESERVED_PATHS = {"invoke", "inspect", "messages"}


def _validate_path(path: str) -> None:
    """Raise ValueError if *path* contains a reserved segment."""
    segments = [s for s in path.strip("/").split("/") if s]
    for segment in segments:
        if segment in _RESERVED_PATHS:
            raise ValueError(
                f"Route path {path!r} contains reserved segment {segment!r}. "
                f"The following path names are reserved and may not be used "
                f"as route paths: {sorted(_RESERVED_PATHS)}"
            )


# ---------------------------------------------------------------------------
# App factory
# ---------------------------------------------------------------------------


def create_app(**kwargs: Any) -> FastAPI:
    kwargs.setdefault("openapi_url", None)
    kwargs.setdefault("docs_url", None)
    kwargs.setdefault("redoc_url", None)

    app = FastAPI(**kwargs)

    app.add_middleware(CORSMiddleware)
    app.add_middleware(AuthMiddleware)
    app.add_middleware(OTelMiddleware)
    app.add_middleware(RouteSpanNameMiddleware)

    @app.get("/health")
    async def health():
        return {"status": "ok"}

    return app


default_app: FastAPI = create_app()


# ---------------------------------------------------------------------------
# Mount-ordering helper
# ---------------------------------------------------------------------------


def _ensure_root_is_last(app: FastAPI) -> None:
    """Re-sort mounted sub-apps so the '/' catch-all is always last.

    Starlette matches routes in order: a Mount("/") will absorb every request
    that reaches it, so it must come after all more-specific mounts.
    """
    routes = app.router.routes
    # Starlette normalises mount("/") to path="" internally; accept both forms.
    root_mounts = [r for r in routes if isinstance(r, Mount) and r.path in ("", "/")]
    others = [r for r in routes if r not in root_mounts]
    app.router.routes[:] = others + root_mounts


# ---------------------------------------------------------------------------
# Content negotiation
# ---------------------------------------------------------------------------

BATCH_MEDIA_TYPES = frozenset({"application/json"})
STREAM_MEDIA_TYPES = frozenset(
    {"text/event-stream", "application/x-ndjson", "application/jsonl"}
)
SUPPORTED_MEDIA_TYPES = BATCH_MEDIA_TYPES | STREAM_MEDIA_TYPES


def _parse_accept(request: Request) -> Optional[str]:
    """Return the first matching supported media type, or None for */* / absent.

    None means the server picks the best format for what the handler returned.
    """
    accept = request.headers.get("accept", "")
    # Sort longest-first so "application/jsonl" is checked before "application/json"
    # (the shorter string is a substring of the longer one).
    for media_type in sorted(SUPPORTED_MEDIA_TYPES, key=len, reverse=True):
        if media_type in accept:
            return media_type
    return None  # */* or absent — server picks


def _wants_vercel_format(request: Request) -> bool:
    """Negotiation 2: the `x-ag-messages-format` header selects the message wire
    representation, separately from `Accept` (a Vercel UI message stream and a
    plain SSE stream share `text/event-stream`). Default/absent/agenta = canonical.
    """
    return request.headers.get("x-ag-messages-format", "").lower() == "vercel"


def _parse_transcript_header(request: Request) -> Optional[bool]:
    """Negotiation 3: the `x-ag-messages-transcript` header is HTTP sugar over the
    canonical `flags.trim` command. ``last`` -> True (trim to the trailing unit),
    ``full`` -> False (full message list). Absent/unrecognized -> None (unset, so
    the body flag or the handler-level default decides). Mirrors `Accept`->`stream`.
    """
    value = request.headers.get("x-ag-messages-transcript", "").strip().lower()
    if value == "last":
        return True
    if value == "full":
        return False
    return None


def _parse_session_control_header(request: Request) -> Optional[bool]:
    """New negotiation: the `x-ag-session-control` header is HTTP sugar over the
    canonical `flags.force` command. ``force`` -> True (take over / attach to an
    existing run). Absent/unrecognized -> None (unset -> False, no take-over).
    """
    value = request.headers.get("x-ag-session-control", "").strip().lower()
    if value == "force":
        return True
    return None


def _parse_workflow_embeds_header(request: Request) -> Optional[bool]:
    """New negotiation: the `x-ag-workflow-embeds` header is HTTP sugar over the
    middleware-owned `flags.resolve` command. ``resolve`` -> True. Absent/
    unrecognized -> None (unset) — the ResolverMiddleware's own default (True)
    decides, NOT this parser; do not default this to False.
    """
    value = request.headers.get("x-ag-workflow-embeds", "").strip().lower()
    if value == "resolve":
        return True
    return None


def _stream_wire_format(media_type: str) -> str:
    """Map a streaming Accept media type to its wire format name."""
    if media_type == "text/event-stream":
        return "sse"
    return "ndjson"  # application/x-ndjson, application/jsonl


def apply_invoke_prelude(req: Request, request: WorkflowInvokeRequest) -> None:
    """Shared endpoint prelude for both invoke surfaces (route mounts + root dispatch):
    header->flag fills (body wins), session_id extraction, vercel input projection.
    Mutates `request` in place.
    """
    _accept = _parse_accept(req)
    _flags = dict(request.flags or {})
    if "stream" not in _flags:
        _flags["stream"] = _accept in STREAM_MEDIA_TYPES
    if "trim" not in _flags:
        _trim = _parse_transcript_header(req)
        if _trim is not None:
            _flags["trim"] = _trim
    if "force" not in _flags:
        _force = _parse_session_control_header(req)
        if _force is not None:
            _flags["force"] = _force
    if "resolve" not in _flags:
        _resolve = _parse_workflow_embeds_header(req)
        if _resolve is not None:
            _flags["resolve"] = _resolve
    request.flags = _flags

    if request.session_id is None:
        request.session_id = header_session_id(req)

    if _wants_vercel_format(req) and request.data and request.data.inputs:
        _msgs = request.data.inputs.get("messages")
        if _msgs:
            _last = _msgs[-1] if isinstance(_msgs, list) else None
            # AI SDK resumes into a clone keyed by the trailing assistant message id.
            if isinstance(_last, dict):
                _last_role = _last.get("role")
                _last_id = _last.get("id")
                if _last_role == "assistant" and isinstance(_last_id, str) and _last_id:
                    req.state.ag_continuation_message_id = _last_id
            request.data.inputs = {
                **request.data.inputs,
                "messages": [
                    m.to_wire() for m in vercel_messages_to_agenta_messages(_msgs)
                ],
            }


#: The most approval answers one request records: the newest ones. A turn that pauses on more
#: gates than this shows the older cards again.
MAX_INBAND_APPROVAL_ANSWERS = 32


def _inband_approval_answers(
    messages: Any,
) -> List[Tuple[str, bool, str]]:
    """The approval answers this turn carries in its messages, as ``(token, approved,
    tool_call_id)``.

    An answer is a ``tool_result`` block with a ``toolCallId`` whose output is
    ``{approved, interactionToken}``: what the Vercel adapter makes of a
    ``tool-approval-response`` part or an answered tool part. Only the current turn counts
    (from the last ``user`` message on, or the whole list when it has no ``user`` message):
    earlier answers are history whose rows are already settled. An answer with no
    ``interactionToken`` names no row.

    The scan reads only the fields it needs, so it accepts any message shape that a
    workflow takes (a chat message with ``content: null``, for example) and never raises.
    """
    if not isinstance(messages, list):
        return []
    turn = [message for message in messages if isinstance(message, dict)]
    start = 0
    for index in range(len(turn) - 1, -1, -1):
        if turn[index].get("role") == "user":
            start = index
            break
    answers: List[Tuple[str, bool, str]] = []
    seen = set()
    for message in turn[start:]:
        content = message.get("content")
        if not isinstance(content, list):
            continue
        for block in content:
            if not isinstance(block, dict) or block.get("type") != "tool_result":
                continue
            output = block.get("output")
            if not isinstance(output, dict):
                continue
            approved = output.get("approved")
            token = output.get("interactionToken")
            tool_call_id = block.get("toolCallId") or block.get("tool_call_id")
            if not isinstance(approved, bool):
                continue
            if not isinstance(token, str) or not token or token in seen:
                continue
            if not isinstance(tool_call_id, str) or not tool_call_id:
                continue
            seen.add(token)
            answers.append((token, approved, tool_call_id))
    # The newest answers come last. A client that resends the turn keeps its settled
    # answers in front, so the newest ones must not fall outside the bound.
    return answers[-MAX_INBAND_APPROVAL_ANSWERS:]


async def record_inband_approval_answers(
    req: Request,
    request: WorkflowInvokeRequest,
) -> bool:
    """Record a person's in-band approval answer on its interaction row before the run,
    and run this request as the continuation of the paused turn.

    The runner takes an approval decision only from a ``responded`` row, never from message
    text. A caller that answers a card inside the messages (the Vercel
    ``tool-approval-response`` input) has no row written for it, so this sends the answers
    to the respond route first, the route that the app uses, with the credential the caller
    presented to this service, not the exchanged one. The API decides whether that
    credential may answer. It stores the answers and a continuation of the paused
    execution, as for an answer in the app, but leaves the continuation to this request
    (``delivery: caller``): the request then runs under the continuation's execution id,
    command id and session turn id, so the resumed run belongs to the turn that paused.

    A refusal leaves the rows as they were, and the run starts anyway as a new turn (the
    card then shows again). Never raises.

    Returns True when the API accepted an answer. The request then answers the paused
    turn and is not new input, so the caller skips input admission (`on_busy`) for it.

    A delivery the API made itself (a continuation or a promoted input) is skipped: the API
    already stored the answer before it dispatched the run.
    """
    if request.session_id is None or request.data is None:
        return False
    meta = request.meta if isinstance(request.meta, dict) else {}
    if meta.get("control_command_id") or meta.get("promoted_input_id"):
        return False
    answers = _inband_approval_answers((request.data.inputs or {}).get("messages"))
    if not answers:
        return False

    headers: Dict[str, str] = {"Content-Type": "application/json"}
    authorization = req.headers.get("authorization")
    if authorization:
        headers["Authorization"] = authorization
    access_token = req.cookies.get("sAccessToken")
    cookies = {"sAccessToken": access_token} if access_token else None
    if not authorization and not cookies:
        return False
    otel = getattr(req.state, "otel", None) or {}
    project_id = (otel.get("baggage") or {}).get("project_id") or req.query_params.get(
        "project_id"
    )
    params = {"project_id": project_id} if project_id else None

    connection = PlatformConnection()
    api_base = connection.base_url()
    if not api_base:
        return False
    accepted = False
    try:
        async with httpx.AsyncClient(
            timeout=connection.timeout, cookies=cookies
        ) as client:
            response = await client.post(
                f"{api_base}/sessions/interactions/query",
                headers=headers,
                params=params,
                json={
                    "query": {
                        "session_id": request.session_id,
                        "kind": "user_approval",
                    }
                },
            )
            if response.status_code >= 400:
                log.info(
                    "[HITL] in-band approval answer not recorded",
                    session_id=request.session_id,
                    status_code=response.status_code,
                )
                return False
            rows = {
                row.get("token"): row
                for row in (response.json().get("interactions") or [])
                if isinstance(row, dict) and row.get("token")
            }
            # One respond call per paused execution: the route continues one execution.
            by_execution: Dict[str, List[Dict[str, Any]]] = {}
            for token, approved, tool_call_id in answers:
                row = rows.get(token)
                if not row or not row.get("id") or not row.get("turn_id"):
                    continue
                by_execution.setdefault(row["turn_id"], []).append(
                    {
                        "interaction_id": row["id"],
                        "answer": {"approved": approved, "tool_call_id": tool_call_id},
                    }
                )
            for execution_id, items in by_execution.items():
                digest = sha256(
                    dumps(items, sort_keys=True, separators=(",", ":")).encode()
                ).hexdigest()
                response = await client.post(
                    f"{api_base}/sessions/interactions/{items[0]['interaction_id']}"
                    "/respond",
                    headers={
                        **headers,
                        "Idempotency-Key": f"inband-approval:{execution_id}:{digest}",
                    },
                    params=params,
                    json={
                        "answers": items,
                        "expected_execution_id": execution_id,
                        "delivery": "caller",
                    },
                )
                if response.status_code >= 400:
                    log.info(
                        "[HITL] in-band approval answer not recorded",
                        session_id=request.session_id,
                        execution_id=execution_id,
                        status_code=response.status_code,
                    )
                    # The API asks this service to slow down: stop, and the remaining
                    # cards show again.
                    if response.status_code == 429:
                        break
                    continue
                accepted = True
                _run_as_continuation(request, response.json())
    except (httpx.HTTPError, ValueError) as error:
        log.warning(
            "[HITL] in-band approval answer not recorded",
            session_id=request.session_id,
            error=type(error).__name__,
        )
    return accepted


def _run_as_continuation(request: WorkflowInvokeRequest, admission: Any) -> None:
    """Make this request the continuation that the respond route stored for its answers.

    A `pending` continuation is this request's to run. A continuation in any other state
    is a replay of answers that already ran (or run now): the request still carries its
    command id, so the runner's exactly-once admission refuses a second run instead of
    starting the same conversation as a new turn. Without a continuation (another gate of
    the turn still waits) the request runs as before."""
    if not isinstance(admission, dict) or (request.meta or {}).get(
        "control_command_id"
    ):
        return
    command = admission.get("command") or {}
    execution = admission.get("execution") or {}
    if not command.get("id"):
        return
    if not execution.get("id"):
        return
    continuation = {
        "run_id": execution["id"],
        "control_command_id": command["id"],
    }
    if execution.get("session_turn_id"):
        continuation["session_turn_id"] = execution["session_turn_id"]
    request.meta = {**(request.meta or {}), **continuation}


async def admit_session_input(
    req: Request,
    request: WorkflowInvokeRequest,
    credentials: Optional[str],
) -> Optional[Response]:
    if request.on_busy is None or request.session_id is None:
        return None
    if isinstance(request.meta, dict) and (
        request.meta.get("promoted_input_id") or request.meta.get("control_command_id")
    ):
        # Already admitted: a promoted input, or the continuation of a paused turn.
        return None

    connection = PlatformConnection(authorization=credentials)
    api_base = connection.base_url()
    if not api_base:
        return JSONResponse(
            status_code=503,
            content={
                "code": "service_unavailable",
                "message": "Session admission is unavailable.",
                "retryable": True,
                "next_step": "Retry with the same idempotency key.",
            },
        )
    headers = connection.headers(authorization=credentials)
    idempotency_key = req.headers.get("Idempotency-Key")
    if idempotency_key:
        headers["Idempotency-Key"] = idempotency_key
    try:
        async with httpx.AsyncClient(timeout=connection.timeout) as client:
            response = await client.post(
                f"{api_base}/sessions/control/inputs/admit",
                headers=headers,
                json={
                    "session_id": request.session_id,
                    "content": request.model_dump(mode="json", exclude_none=True),
                    "on_busy": request.on_busy,
                },
            )
    except httpx.HTTPError:
        return JSONResponse(
            status_code=503,
            content={
                "code": "service_unavailable",
                "message": "Session admission is unavailable.",
                "retryable": True,
                "next_step": "Retry with the same idempotency key.",
            },
        )

    if response.status_code == 200:
        body = response.json()
        execution_id = body.get("execution_id")
        if isinstance(execution_id, str) and execution_id:
            request.meta = {**(request.meta or {}), "run_id": execution_id}
        return None

    try:
        body = response.json()
    except ValueError:
        body = {
            "code": "internal_error",
            "message": "Session admission returned an invalid response.",
            "retryable": True,
            "next_step": "Retry with the same idempotency key.",
        }
    if (
        isinstance(body, dict)
        and set(body) == {"detail"}
        and isinstance(body["detail"], dict)
    ):
        body = body["detail"]
    return JSONResponse(status_code=response.status_code, content=body)


def get_request_tracing_context(req: Request) -> TracingContext:
    context = TracingContext.get().model_copy(deep=True)
    otel = getattr(req.state, "otel", None) or {}

    if otel.get("traceparent") is not None:
        context.traceparent = otel["traceparent"]

    if otel.get("baggage"):
        context.baggage = otel["baggage"]

    return context


# ---------------------------------------------------------------------------
# HTTP response helpers
# ---------------------------------------------------------------------------


def _ndjson_stream(aiter: AsyncGenerator[Any, None]):
    async def gen():
        async for chunk in aiter:
            yield dumps(chunk, ensure_ascii=False) + "\n"

    return gen()


def _sse_stream(aiter: AsyncGenerator[Any, None]):
    async def gen():
        async for chunk in aiter:
            yield "data: " + dumps(chunk, ensure_ascii=False) + "\n\n"

    return gen()


def _set_common_headers(
    res: Response,
    response: WorkflowBaseResponse,
) -> Response:
    res.headers.setdefault("x-ag-version", response.version or "unknown")

    if response.trace_id:
        res.headers.setdefault("x-ag-trace-id", response.trace_id)

    if response.span_id:
        res.headers.setdefault("x-ag-span-id", response.span_id)

    if response.session_id:
        res.headers.setdefault("x-ag-session-id", response.session_id)
        # session_id also rides W3C baggage as `ag.session.id` — mirroring the
        # `session.id` span attribute (namespace `session`), with the `ag.` prefix.
        _existing_bag = res.headers.get("baggage")
        _sid_bag = f"ag.session.id={response.session_id}"
        res.headers["baggage"] = (
            f"{_existing_bag},{_sid_bag}" if _existing_bag else _sid_bag
        )

    if response.trace_id and response.span_id:
        traceparent = f"00-{response.trace_id}-{response.span_id}-01"
        res.headers.setdefault("traceparent", traceparent)

    return res


def _make_json_response(
    response: WorkflowBatchResponse,
) -> JSONResponse:
    res = JSONResponse(
        status_code=((response.status.code or 200) if response.status else 200),
        content=response.model_dump(mode="json", exclude_none=True),
    )

    retry_after = getattr(response.status, "retry_after", None)
    if retry_after is not None:
        res.headers["Retry-After"] = str(retry_after)

    return _set_common_headers(res, response)  # type: ignore


def _make_vercel_json_response(
    response: WorkflowBatchResponse,
    message_id: Optional[str] = None,
) -> JSONResponse:
    """Batch counterpart of the stream vercel projection (negotiation 2, batch direction).

    The handler's agenta batch output is the ``{"messages": [...]}`` envelope. When the caller
    asked for vercel (``x-ag-messages-format: vercel``), project that message list into Vercel
    ``UIMessage`` objects here in routing — the handler never emits vercel. A non-envelope batch
    output (chat/completion/evaluators) is passed through unprojected.
    """
    from agenta.sdk.agents.dtos import Message

    outputs = response.data.outputs if response.data else None
    if isinstance(outputs, dict) and isinstance(outputs.get("messages"), list):
        coerced = [Message.from_raw(m) for m in outputs["messages"]]
        ui_messages = agenta_messages_to_vercel_messages(
            [m for m in coerced if m is not None]
        )
        if message_id:
            for ui_message in reversed(ui_messages):
                if ui_message.get("role") == "assistant":
                    ui_message["id"] = message_id
                    break
        projected = response.model_copy(deep=True)
        projected.data = WorkflowServiceResponseData(
            outputs={**outputs, "messages": ui_messages}
        )
        res = _make_json_response(projected)
    else:
        res = _make_json_response(response)
    return set_vercel_message_protocol_headers(res)  # type: ignore


def _make_stream_response(
    response: WorkflowStreamingResponse,
    wire_format: str,
    message_id: Optional[str] = None,
) -> StreamingResponse:
    aiter = response.iterator()

    if wire_format == "vercel":
        # The Vercel UI Message Stream: SSE framing terminated by `data: [DONE]`, plus the
        # headers the AI SDK client and proxies require. Selected by the
        # `x-ag-messages-format: vercel` header, not derived from Accept — a Vercel UI message
        # stream and a plain SSE stream share the `text/event-stream` media type, so the
        # choice cannot come from the Accept header alone.
        #
        # The handler yields AGENTA events; the agenta->vercel projection happens HERE, in the
        # routing layer (never in the handler). `trace_id` is sourced from the response (there is
        # no run to read it off), so the vercel `finish` frame still carries it.
        parts = agent_stream_to_vercel_stream(
            aiter,
            session_id=response.session_id,
            message_id=message_id,
            trace_id=response.trace_id,
        )
        res = StreamingResponse(
            _vercel_sse_stream(parts), media_type="text/event-stream"
        )
        for key, value in _VERCEL_UI_MESSAGE_STREAM_HEADERS.items():
            res.headers.setdefault(key, value)
    elif wire_format == "sse":
        res = StreamingResponse(_sse_stream(aiter), media_type="text/event-stream")
    elif wire_format == "ndjson":
        res = StreamingResponse(
            _ndjson_stream(aiter), media_type="application/x-ndjson"
        )
    else:
        res = StreamingResponse(
            _ndjson_stream(aiter), media_type="application/x-ndjson"
        )

    return _set_common_headers(res, response)  # type: ignore


def _make_not_acceptable_response(
    requested: str,
    response: WorkflowBaseResponse,
) -> JSONResponse:
    """Return 406 when the handler's output cannot satisfy the requested Accept type."""
    is_batch = isinstance(response, WorkflowBatchResponse)
    supported = sorted(BATCH_MEDIA_TYPES) if is_batch else sorted(STREAM_MEDIA_TYPES)

    body: dict = {
        "detail": (
            f"Runnable produced a {'batch' if is_batch else 'stream'} response "
            f"but Accept requested {requested!r}."
        ),
        "requested": requested,
        "supported": supported,
    }

    if response.trace_id:
        body["trace_id"] = response.trace_id
    if response.span_id:
        body["span_id"] = response.span_id

    return JSONResponse(status_code=406, content=body)


async def handle_invoke_success(
    req: Request,
    response: Any,
) -> Response:
    # Normalise raw values that escaped the middleware chain
    if not isinstance(response, (WorkflowBatchResponse, WorkflowStreamingResponse)):
        response = WorkflowBatchResponse(
            data=WorkflowServiceResponseData(outputs=response)
        )

    is_batch = isinstance(response, WorkflowBatchResponse)
    is_stream = isinstance(response, WorkflowStreamingResponse)

    requested = _parse_accept(req)
    continuation_message_id = getattr(req.state, "ag_continuation_message_id", None)

    # An errored handler always yields a batch error response, even when the caller
    # asked for a stream. Surface it as JSON (the real status) instead of 406ing on
    # the format mismatch — a 406 would mask the actual error from the client.
    if (
        is_batch
        and response.status
        and response.status.code is not None
        and response.status.code >= 400
    ):
        res = _make_json_response(response)
        if requested == "text/event-stream" and _wants_vercel_format(req):
            res = set_vercel_message_protocol_headers(res)
        return res

    # No preference — server picks the natural format for what the handler returned
    if requested is None:
        if is_batch:
            if _wants_vercel_format(req):
                return _make_vercel_json_response(
                    response, message_id=continuation_message_id
                )
            return _make_json_response(response)
        return _make_stream_response(response, "ndjson")

    # Caller wants JSON — only satisfiable by a batch response
    if requested in BATCH_MEDIA_TYPES:
        if is_batch:
            if _wants_vercel_format(req):
                return _make_vercel_json_response(
                    response, message_id=continuation_message_id
                )
            return _make_json_response(response)
        return _make_not_acceptable_response(requested, response)

    # Caller wants a stream format — only satisfiable by a stream response
    if requested in STREAM_MEDIA_TYPES:
        if is_stream:
            # Negotiation 2: `x-ag-messages-format: vercel` selects the Vercel UI
            # message stream projection (SSE-framed), independently of `Accept`.
            if requested == "text/event-stream" and _wants_vercel_format(req):
                res = _make_stream_response(
                    response, "vercel", message_id=continuation_message_id
                )
                return set_vercel_message_protocol_headers(res)
            return _make_stream_response(response, _stream_wire_format(requested))
        return _make_not_acceptable_response(requested, response)

    # Unreachable: _parse_accept only returns types in SUPPORTED_MEDIA_TYPES or None
    return (
        _make_json_response(response)
        if is_batch
        else _make_stream_response(response, "ndjson")
    )


async def handle_invoke_failure(exception: Exception) -> Response:
    status = None

    # A stable slug naming the class of failure, when the exception declares one. It reaches
    # the client as `status.failure_code` so a browser can branch on the failure instead of
    # matching the message text. A resolution failure raised BEFORE the stream opens (a
    # subscription with no usable login, say) can only be reported through an error body, so
    # without this the same failure carries a code on the stream and none on the batch reply.
    failure_code = failure_code_of(exception)

    if isinstance(exception, ErrorStatus):
        raised_stacktrace = exception.stacktrace
        status = WorkflowServiceStatus(
            type=exception.type,
            code=exception.code,
            message=strip_echoed_key_fragments(exception.message),
            stacktrace=returned_stacktrace(exception.stacktrace),
            failure_code=failure_code,
            retry_after=retry_after_of(exception),
            details=details_of(exception),
        )

    else:
        type = "https://agenta.ai/docs/errors#v1:sdk:unknown-workflow-invoke-error"

        code = (
            getattr(exception, "status_code")
            if hasattr(exception, "status_code")
            else 500
        )

        if code in [401, 403, 429]:  # Downstream API errors
            code = 424

        message = strip_echoed_key_fragments(str(exception)) or "Internal Server Error"

        stacktrace = format_exception(
            exception,  # type: ignore
            value=exception,
            tb=exception.__traceback__,
        )
        raised_stacktrace = stacktrace

        status = WorkflowServiceStatus(
            type=type,
            code=code,
            message=message,
            stacktrace=returned_stacktrace(stacktrace),
            failure_code=failure_code,
            retry_after=retry_after_of(exception),
            details=details_of(exception),
        )

    trace_id = None
    span_id = None

    with suppress():
        link = (TracingContext.get().link) or {}

        _trace_id = link.get("trace_id") if link else None  # in int format
        _span_id = link.get("span_id") if link else None  # in int format

        trace_id = UUID(int=_trace_id).hex if _trace_id else None
        span_id = UUID(int=_span_id).hex[16:] if _span_id else None

    error = WorkflowBatchResponse(
        status=status,
        trace_id=trace_id,
        span_id=span_id,
    )

    # The traceback goes here rather than onto the response, which is what makes
    # withholding it from the caller cost an operator nothing: one record carries the
    # failure and the frames that produced it (D68).
    log.warning(
        "Workflow invocation failed",
        status_code=status.code if status else None,
        status_type=status.type if status else None,
        message=status.message if status else None,
        stacktrace=raised_stacktrace,
        trace_id=trace_id,
        span_id=span_id,
    )

    return _make_json_response(error)


def _to_inspect_response(
    request: WorkflowInvokeRequest,
) -> WorkflowInspectResponse:
    """Wrap the internally-built ``WorkflowInvokeRequest`` as the ``/inspect`` response.

    ``workflow.inspect()`` builds its result as a ``WorkflowInvokeRequest`` (the REQUEST model),
    which carries a ``WorkflowRevision`` shape at ``data.revision`` (so schemas live at
    ``data.revision.data.schemas``). The response keeps that revision UNMODIFIED at
    ``response.revision`` (schemas stay at ``revision.data.schemas``) and also exposes the whole
    ready-made request at ``response.request`` — neither is reshaped or derived from the other.
    """
    revision = (request.data.revision or None) if request.data else None
    return WorkflowInspectResponse(
        version=request.version,
        revision=revision,
        request=request.model_dump(mode="json", exclude_none=True),
        meta=request.meta,
    )


async def handle_inspect_success(
    request: Optional[WorkflowInvokeRequest],
):
    if request:
        response = _to_inspect_response(request)
        return JSONResponse(response.model_dump(mode="json", exclude_none=True))

    return JSONResponse({"details": {"message": "Workflow not found"}}, status_code=404)


async def handle_inspect_failure(exception: Exception) -> Response:
    code = (
        getattr(exception, "status_code") if hasattr(exception, "status_code") else 500
    )

    if code in [401, 403, 429]:  # Downstream API errors
        code = 424

    message = strip_echoed_key_fragments(str(exception)) or "Internal Server Error"

    return JSONResponse({"details": message}, status_code=code)


# ---------------------------------------------------------------------------
# route decorator
# ---------------------------------------------------------------------------


class route:
    def __init__(
        self,
        path: str = "/",
        app: Optional[FastAPI] = None,
        router: Optional[APIRouter] = None,
        flags: Optional[dict] = None,
    ):
        path = path.rstrip("/")
        path = path if path else "/"
        path = path if path.startswith("/") else "/" + path
        _validate_path(path)
        self.path = path
        self.mount_root = app or default_app
        # router= is kept for backward compat but does not provide isolation.
        self.router_fallback = router
        self.flags = flags

    def __call__(self, foo: Optional[Union[Callable[..., Any], Workflow]] = None):
        if foo is None:
            return self

        if self.router_fallback is not None:
            warnings.warn(
                "Passing router= to route() is deprecated and will be removed in a "
                "future version. Use app= or omit to use the default app. "
                "The router= parameter does not support per-route namespace isolation "
                "and will not produce isolated per-route invoke/inspect surfaces.",
                DeprecationWarning,
                stacklevel=2,
            )

        wf = auto_workflow(foo, flags=self.flags)

        # ------------------------------------------------------------------
        # Build the two endpoint closures (same logic as before).
        # ------------------------------------------------------------------

        async def invoke_endpoint(req: Request, request: WorkflowInvokeRequest):
            auth_state = getattr(req.state, "auth", None) or {}
            credentials = auth_state.get("credentials")
            checker = auth_state.get("check_permission")

            apply_invoke_prelude(req, request)

            try:
                if not await record_inband_approval_answers(req, request):
                    admission_response = await admit_session_input(
                        req, request, credentials
                    )
                    if admission_response is not None:
                        return admission_response
                routing_ctx = RoutingContext.get()
                if checker is not None and routing_ctx.check_permission is None:
                    routing_ctx = routing_ctx.model_copy(
                        update={"check_permission": checker}
                    )
                with (
                    routing_context_manager(routing_ctx),
                    tracing_context_manager(get_request_tracing_context(req)),
                ):
                    response = await wf.invoke(
                        request=request,
                        secrets=None,
                        credentials=credentials,
                    )

                status = getattr(response, "status", None)
                status_type = getattr(status, "type", None)

                if isinstance(status_type, str) and status_type.endswith(
                    "#v0:schemas:invalid-secrets"
                ):
                    invalidate_secrets_cache(credentials)

                return await handle_invoke_success(req, response)

            except Exception as exception:
                return await handle_invoke_failure(exception)

        async def inspect_endpoint(req: Request, request: WorkflowInspectRequest):
            credentials = req.state.auth.get("credentials")

            try:
                with tracing_context_manager(get_request_tracing_context(req)):
                    if any(
                        (
                            request.revision,
                            request.references,
                            request.selector,
                            request.flags,
                            request.tags,
                            request.meta,
                        )
                    ):
                        result = await inspect_workflow(
                            request=request,
                            credentials=credentials,
                        )
                    else:
                        result = await wf.inspect(
                            credentials=credentials,
                        )

                return await handle_inspect_success(result)

            except Exception as exception:
                return await handle_inspect_failure(exception)

        invoke_responses: dict = {
            200: {
                "description": "Negotiated response — format determined by Accept header",
                "content": {
                    "application/json": {
                        "schema": WorkflowBatchResponse.model_json_schema()
                    },
                    "application/x-ndjson": {
                        "schema": {"type": "string", "description": "NDJSON stream"}
                    },
                    "application/jsonl": {
                        "schema": {"type": "string", "description": "JSONL stream"}
                    },
                    "text/event-stream": {
                        "schema": {"type": "string", "description": "SSE stream"}
                    },
                },
            },
            406: {
                "description": "Accept header requests a format the runnable cannot produce",
                "content": {
                    "application/json": {
                        "schema": {
                            "type": "object",
                            "properties": {
                                "detail": {"type": "string"},
                                "requested": {"type": "string"},
                                "supported": {
                                    "type": "array",
                                    "items": {"type": "string"},
                                },
                            },
                        }
                    }
                },
            },
        }

        # ------------------------------------------------------------------
        # Legacy path: router= was provided.
        # Registers prefixed routes on the APIRouter without isolation.
        # ------------------------------------------------------------------
        if self.router_fallback is not None:
            self.router_fallback.add_api_route(
                self.path + "/invoke",
                invoke_endpoint,
                methods=["POST"],
                responses=invoke_responses,
            )
            self.router_fallback.add_api_route(
                self.path + "/inspect",
                inspect_endpoint,
                methods=["POST"],
                response_model=WorkflowInspectResponse,
            )
            return foo

        # ------------------------------------------------------------------
        # Isolated path: create a sub-app per route and mount it.
        # Each sub-app gets its own middleware stack, /invoke, and /inspect.
        #
        # Special case: when path="/", register routes directly on mount_root
        # instead of a mounted sub-app.
        # ------------------------------------------------------------------
        if self.path == "/":
            self.mount_root.add_api_route(
                "/invoke",
                invoke_endpoint,
                methods=["POST"],
                responses=invoke_responses,
            )
            self.mount_root.add_api_route(
                "/inspect",
                inspect_endpoint,
                methods=["POST"],
                response_model=WorkflowInspectResponse,
            )

            return foo

        sub_app = create_app()

        sub_app.add_api_route(
            "/invoke",
            invoke_endpoint,
            methods=["POST"],
            responses=invoke_responses,
        )
        sub_app.add_api_route(
            "/inspect",
            inspect_endpoint,
            methods=["POST"],
            response_model=WorkflowInspectResponse,
        )

        self.mount_root.mount(self.path, sub_app)

        # Ensure "/" catch-all is always last so it doesn't absorb named routes.
        _ensure_root_is_last(self.mount_root)

        return foo
