"""Encode neutral agent run events as Vercel UI Message Stream parts."""

from __future__ import annotations

import json
import re
from typing import Any, AsyncIterator, Dict, Iterator, Optional
from uuid import uuid4

from agenta.sdk.utils.logging import get_module_logger

from ...dtos import AgentResult
from ...errors import AgentRunFailed
from ...streaming import AgentStream
from ...utils.wire import sanitize_runner_error
from .messages import TOOL_APPROVAL_REQUEST

log = get_module_logger(__name__)


# The AI SDK UI message stream (`ai@6`) validates the `finish` frame's
# `finishReason` against this closed set. The runner surfaces the model's raw
# stop reason (e.g. Anthropic `end_turn`, OpenAI `length`), so map it on the way
# out; an unmapped reason falls back to `unknown` rather than failing validation.
_AI_SDK_FINISH_REASONS = frozenset(
    {"stop", "length", "content-filter", "tool-calls", "error", "other", "unknown"}
)

_FINISH_REASON_MAP = {
    "end_turn": "stop",
    "stop_sequence": "stop",
    "max_tokens": "length",
    "tool_use": "tool-calls",
    "tool_calls": "tool-calls",
    "function_call": "tool-calls",
    "refusal": "content-filter",
    "content_filter": "content-filter",
    # A HITL park ends the turn intentionally-but-incomplete (the FE then resumes on the
    # user's decision). It is neither a model completion nor an error, so map it to the AI
    # SDK's `other` rather than letting it fall through to `unknown` (F-040).
    "paused": "other",
    "cancelled": "other",
}


def _map_finish_reason(stop_reason: Optional[str]) -> Optional[str]:
    """Map a raw model stop reason onto the AI SDK ``finishReason`` enum.

    Returns ``None`` when there is no stop reason (the frame then omits it).
    Already-valid values pass through; unknown reasons become ``"unknown"``.
    """
    if stop_reason is None:
        return None
    normalized = stop_reason.strip().lower()
    if normalized in _AI_SDK_FINISH_REASONS:
        return normalized
    return _FINISH_REASON_MAP.get(normalized, "unknown")


# Required-string chunk types per the `ai@6` uiMessageChunkSchema: a missing/None value in
# any of these slots makes the strict client-side schema throw and kill the whole turn.
_REQUIRES_TOOL_CALL_ID = {
    "tool-input-start",
    "tool-input-available",
    "tool-output-available",
    "tool-output-error",
    "tool-output-denied",
    TOOL_APPROVAL_REQUEST,
}
_REQUIRES_TOOL_NAME = {"tool-input-start", "tool-input-available"}


# Envelope keys an MCP-style tool call wraps its real arguments in.
_TOOL_ARGUMENT_ENVELOPE_KEYS = frozenset(
    {"tool", "server", "name", "toolName", "serverName", "tool_name", "server_name"}
)


def _unwrap_tool_arguments(value: Any) -> Any:
    """Unwrap a ``{tool, server, arguments}`` MCP transport envelope to the bare arguments.

    A card body reads its fields at the top level (``input.workflow_revision``), so a call that
    streams as the envelope drops to the raw-JSON fallback the same call renders a card for. Unwrap
    only when every sibling of ``arguments`` is a string-valued envelope key, so a tool whose real
    input carries its own ``arguments`` field passes through untouched. Deliberately the same
    conservative rule as ``unwrapToolArguments`` in the replay builder (transcriptToMessages.ts) —
    live and replay must agree on the shape.
    """
    if not isinstance(value, dict):
        return value
    args = value.get("arguments")
    if not isinstance(args, dict):
        return value
    siblings = [key for key in value if key != "arguments"]
    if not siblings:
        return value
    if all(
        key in _TOOL_ARGUMENT_ENVELOPE_KEYS and isinstance(value[key], str)
        for key in siblings
    ):
        return args
    return value


def _tool_call_input(source: Dict[str, Any]) -> Any:
    """The real args to show for a tool call.

    Prefer ``rawInput`` (the tool's real args, per ACP); the runner leaves the plain ``input`` empty
    on some tool-call paths. ``is not None`` (not truthiness): a legit empty ``{}`` is real args, not
    absent. Then strip the MCP envelope so every path — gated, ungated, and the ungated re-emit that
    lands after a gate — shows the same bare arguments.
    """
    raw = (
        source["rawInput"]
        if source.get("rawInput") is not None
        else source.get("input")
    )
    return _unwrap_tool_arguments(raw)


def _conform(part: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Normalize a part at the yield boundary so it never violates the AI SDK's strict
    ``uiMessageChunkSchema``. Returns ``None`` when the part is unsalvageable and must be
    dropped rather than sent broken.
    """
    if part is None:
        return None
    ptype = part.get("type")
    if ptype in _REQUIRES_TOOL_CALL_ID and part.get("toolCallId") is None:
        return None
    if ptype in _REQUIRES_TOOL_NAME and not part.get("toolName"):
        part["toolName"] = "unknown_tool"
    if ptype == "file" and (not part.get("url") or not part.get("mediaType")):
        return None
    return part


async def agent_run_to_vercel_parts(
    run: AgentStream,
    *,
    session_id: Optional[str] = None,
    message_id: str = "msg-1",
    trace_id: Optional[str] = None,
) -> AsyncIterator[Dict[str, Any]]:
    """Project a live ``AgentStream`` into Vercel UI Message Stream part dictionaries.

    DEVELOPMENT-ONLY. The live path is :func:`agent_stream_to_vercel_stream` in the routing
    layer, which projects the handler's agenta event stream (not an ``AgentStream``). This
    run-based variant pairs with the dev-only one-shot ``AgentStream`` debugging surface and is
    kept for that; it is not on any live request path.
    """
    async for part in _agent_run_to_vercel_parts_impl(
        run,
        session_id=session_id,
        message_id=message_id,
        trace_id=trace_id,
    ):
        conformed = _conform(part)
        if conformed is not None:
            yield conformed


async def _agent_run_to_vercel_parts_impl(
    run: AgentStream,
    *,
    session_id: Optional[str] = None,
    message_id: str = "msg-1",
    trace_id: Optional[str] = None,
) -> AsyncIterator[Dict[str, Any]]:
    start: Dict[str, Any] = {"type": "start", "messageId": message_id}
    if session_id is not None:
        start["messageMetadata"] = {"sessionId": session_id}
    yield start
    yield {"type": "start-step"}

    text_seq = 0
    reasoning_seq = 0
    usage: Optional[Dict[str, Any]] = None
    stop_reason: Optional[str] = None
    content_parts_emitted = 0
    # Whether a real `error` frame already went out this turn (a live-streamed provider/runner
    # error, or one raised out of the run and caught below). The zero-content-parts backstop
    # below must not pile a generic "produced no output" frame on top of a real error the user
    # already saw -- that would bury the actionable message under a useless one (the runner's
    # swallowed-provider-error recovery streams the real error live AND fails the terminal
    # result, so both an `etype == "error"` event and the `except` branch can fire for the SAME
    # underlying failure; either one must suppress the backstop).
    error_emitted = False
    # Tool-call ids already surfaced as a tool part. An approval request attaches
    # to its tool part by id, so we synthesize one only when none preceded it.
    seen_tool_calls: set = set()
    tool_names_by_id: Dict[Any, Any] = {}

    try:
        async for event in run:
            etype = event.type
            data = event.data

            if etype == "message":
                text_seq += 1
                tid = f"text-{text_seq}"
                content_parts_emitted += 1
                yield {"type": "text-start", "id": tid}
                yield {"type": "text-delta", "id": tid, "delta": data.get("text", "")}
                yield {"type": "text-end", "id": tid}
            elif etype == "message_start":
                yield {"type": "text-start", "id": data.get("id")}
            elif etype == "message_delta":
                content_parts_emitted += 1
                yield {
                    "type": "text-delta",
                    "id": data.get("id"),
                    "delta": data.get("delta", ""),
                }
            elif etype == "message_end":
                yield {"type": "text-end", "id": data.get("id")}
            elif etype == "thought":
                reasoning_seq += 1
                rid = f"reasoning-{reasoning_seq}"
                yield {"type": "reasoning-start", "id": rid}
                yield {
                    "type": "reasoning-delta",
                    "id": rid,
                    "delta": data.get("text", ""),
                }
                yield {"type": "reasoning-end", "id": rid}
            elif etype == "thought_start":
                yield {"type": "reasoning-start", "id": data.get("id")}
            elif etype == "thought_delta":
                yield {
                    "type": "reasoning-delta",
                    "id": data.get("id"),
                    "delta": data.get("delta", ""),
                }
            elif etype == "thought_end":
                yield {"type": "reasoning-end", "id": data.get("id")}
            elif etype == "tool_call":
                tool_call_id = data.get("id")
                tool_name = data.get("name")
                # A repeat tool_call for an already-seen id is an input REFRESH: the runner
                # re-emits the call once the real args arrive on a later ACP tool_call_update
                # (Pi announces the call first with absent/`{}` args). Emit `tool-input-start`
                # only the first time — a second start would reset the FE tool part after its
                # approval/output. Mirrors the seen-id refresh in `_interaction_parts`.
                first_seen = tool_call_id not in seen_tool_calls
                seen_tool_calls.add(tool_call_id)
                # Record the name only on first sight. On a repeat (arg-refresh) keep the
                # best-known name: an intervening approval may have upgraded it to the STABLE
                # spec name, and this refresh carries only the drift-prone ACP title — letting it
                # clobber the spec name re-breaks the cross-turn resume key (the HITL loop).
                if first_seen:
                    tool_names_by_id[tool_call_id] = tool_name
                tool_name = tool_names_by_id.get(tool_call_id) or tool_name
                if first_seen:
                    start_part = {
                        "type": "tool-input-start",
                        "toolCallId": tool_call_id,
                        "toolName": tool_name,
                    }
                    if _conform(start_part) is not None:
                        content_parts_emitted += 1
                    yield start_part
                input_part = {
                    "type": "tool-input-available",
                    "toolCallId": tool_call_id,
                    "toolName": tool_name,
                    "input": _tool_call_input(data),
                }
                if _conform(input_part) is not None:
                    content_parts_emitted += 1
                yield input_part
                if data.get("render") is not None:
                    yield _render_part(tool_call_id, data["render"])
            elif etype == "tool_result":
                tool_call_id = data.get("id")
                # A tool part (-error/-available) only ever emits for a tool call this
                # stream actually surfaced; an orphaned one has no tool part to attach to
                # and the client throws. The commit-revision side-channel below is a plain
                # data event, not a tool-result envelope, so it fires regardless.
                has_tool_part = tool_call_id in seen_tool_calls
                if has_tool_part and data.get("denied"):
                    # A user/policy DENIAL of a gated call. The runner stamps `denied` on the
                    # closing result (which still rides `isError`, since the harness closes a
                    # denied call as a failed tool call), so project the AI SDK's dedicated
                    # `tool-output-denied` chunk — a decline the FE renders differently from a
                    # breakage. That chunk is a strict object of ONLY `type` + `toolCallId`
                    # (ai@6 uiMessageChunkSchema), so it carries no errorText/output.
                    denied_part = {
                        "type": "tool-output-denied",
                        "toolCallId": tool_call_id,
                    }
                    if _conform(denied_part) is not None:
                        content_parts_emitted += 1
                    yield denied_part
                elif has_tool_part and data.get("isError"):
                    error_part = {
                        "type": "tool-output-error",
                        "toolCallId": tool_call_id,
                        "errorText": _as_text(data.get("output")),
                    }
                    if _conform(error_part) is not None:
                        content_parts_emitted += 1
                    yield error_part
                elif not data.get("isError"):
                    structured = data.get("data")
                    out = structured if structured is not None else data.get("output")
                    if has_tool_part:
                        output_part = {
                            "type": "tool-output-available",
                            "toolCallId": tool_call_id,
                            "output": out,
                        }
                        if _conform(output_part) is not None:
                            content_parts_emitted += 1
                        yield output_part
                    committed = _committed_revision_data(
                        tool_names_by_id.get(tool_call_id), out
                    )
                    if committed is not None:
                        yield {
                            "type": "data-committed-revision",
                            "data": committed,
                        }
                    if has_tool_part and data.get("render") is not None:
                        yield _render_part(tool_call_id, data["render"])
            elif etype == "interaction_request":
                for part in _interaction_parts(data, seen_tool_calls, tool_names_by_id):
                    if _conform(part) is not None:
                        content_parts_emitted += 1
                    yield part
            elif etype == "data":
                part: Dict[str, Any] = {
                    "type": f"data-{data.get('name', 'data')}",
                    "data": data.get("data"),
                }
                if data.get("transient"):
                    part["transient"] = True
                content_parts_emitted += 1
                yield part
            elif etype == "file":
                file_part = {
                    "type": "file",
                    "url": data.get("url"),
                    "mediaType": data.get("mediaType"),
                }
                if _conform(file_part) is not None:
                    content_parts_emitted += 1
                yield file_part
            elif etype == "attachment_delivery":
                content_parts_emitted += 1
                yield _attachment_delivery_part(data)
            elif etype == "mcp_server_failed":
                content_parts_emitted += 1
                yield _mcp_server_failed_part(data)
            elif etype == "usage":
                usage = _usage_metadata(data)
            elif etype == "error":
                error_emitted = True
                for part in _error_parts(
                    data.get("message", ""),
                    failure_code=_runner_failure_code(data.get("code")),
                    error_detail=data.get("detail"),
                ):
                    yield part
            elif etype == "turn":
                # The runner's admitted execution id, forwarded onto the MESSAGE METADATA so the
                # client reads it as `message.metadata.turnId`, beside the `sessionId` the `start`
                # frame already carries and the `traceId`/`usage` the `finish` frame adds.
                #
                # It cannot ride the `start` frame itself: that frame is emitted before the runner
                # replies at all (see the `start` yield above), so a runner-minted id does not
                # exist yet. A `message-metadata` chunk is the same channel one frame later, and
                # the AI SDK MERGES metadata rather than replacing it (`mergeObjects`), so the id
                # survives the `finish` frame's own metadata to the end of the turn.
                #
                # A client keeps it to name the execution it means to Stop
                # (`expected_execution_id`) instead of cancelling "whatever runs now".
                turn_id = data.get("turnId")
                if isinstance(turn_id, str) and turn_id:
                    yield {
                        "type": "message-metadata",
                        "messageMetadata": {"turnId": turn_id},
                    }
            elif etype == "done":
                # Last non-null stop reason wins; see the routing-layer twin's `done` note.
                reason = data.get("stopReason")
                if reason is not None:
                    stop_reason = reason
    except Exception as exc:
        # Sanitize — an unexpected exception's raw str() can carry a stack/path dump.
        log.error("agent_run_to_vercel_parts: error mid-stream", exc_info=True)
        if not error_emitted:
            # Only surface this as a NEW user-facing frame when no error already went out this
            # turn. A swallowed-provider-error recovery streams the real error live (the
            # `etype == "error"` branch above) and THEN fails the terminal result, so this
            # exception is very often just that same failure resurfacing as a raised
            # `RuntimeError` (`result_from_wire`) -- yielding it too would duplicate the message
            # the user already saw under a second, "Agent run failed: ..."-prefixed frame.
            for part in _error_parts(sanitize_runner_error(exc), error=exc):
                yield part
        error_emitted = True
    finally:
        # Every exit path — including the raw exception above — must still drain to a
        # finish frame, or a consumer waiting on it hangs. Mirrors the routing-layer twin.
        # The terminal AgentResult is authoritative. Its stop_reason wins over the `done`
        # event's, which the live runner leaves empty on a HITL pause (mirrors fold's
        # terminal-wins precedence); usage/trace_id fall back to it only when the stream
        # carried neither.
        result = _safe_result(run)
        if result is not None:
            if result.stop_reason is not None:
                stop_reason = result.stop_reason
            if usage is None:
                usage = _usage_metadata(result.usage or {})
            if trace_id is None:
                trace_id = result.trace_id

        yield {"type": "finish-step"}
        # A Stop is not a failure: a turn the user cancelled before any output ends as
        # stopped, never as "The agent produced no output."
        if (
            content_parts_emitted == 0
            and not error_emitted
            and stop_reason != "cancelled"
        ):
            # An ok:true run with zero content parts would otherwise render as a blank bubble.
            # Skip this when a real error already went out above -- appending a second, useless
            # "no output" frame on top of it would bury the actionable message (the swallowed-
            # provider-error path both streams a live error event AND fails the terminal result,
            # so this backstop must not double up on it).
            for part in _error_parts(
                "The agent produced no output.", failure_code="no_output"
            ):
                yield part
        finish: Dict[str, Any] = {"type": "finish"}
        finish_reason = _map_finish_reason(stop_reason)
        if finish_reason is not None:
            finish["finishReason"] = finish_reason
        metadata: Dict[str, Any] = {}
        if usage:
            metadata["usage"] = usage
        if trace_id is not None:
            metadata["traceId"] = trace_id
        if metadata:
            finish["messageMetadata"] = metadata
        yield finish


async def agent_stream_to_vercel_stream(
    events: AsyncIterator[Dict[str, Any]],
    *,
    session_id: Optional[str] = None,
    message_id: Optional[str] = None,
    trace_id: Optional[str] = None,
) -> AsyncIterator[Dict[str, Any]]:
    """Project a stream of neutral agenta events into Vercel UI Message Stream parts.

    The routing-layer counterpart of :func:`agent_run_to_vercel_parts`. It consumes the agenta
    event stream the handler yields (each event a ``{"type", "data"}`` dict) — NOT an
    ``AgentStream`` — so the projection lives outside the workflow boundary, where format
    negotiation belongs. ``usage`` and ``stop_reason`` are read from the in-stream ``usage`` /
    ``done`` events; ``trace_id`` is passed in by routing (off the response), since there is no
    run to fall back to here.
    """
    async for part in _agent_stream_to_vercel_stream_impl(
        events,
        session_id=session_id,
        message_id=message_id,
        trace_id=trace_id,
    ):
        conformed = _conform(part)
        if conformed is not None:
            yield conformed


async def _agent_stream_to_vercel_stream_impl(
    events: AsyncIterator[Dict[str, Any]],
    *,
    session_id: Optional[str] = None,
    message_id: Optional[str] = None,
    trace_id: Optional[str] = None,
) -> AsyncIterator[Dict[str, Any]]:
    # Every turn needs a UNIQUE messageId — the client keys messages by it, so a shared constant
    # collides across turns (duplicate React keys, dropped turns). Prefer the run's trace_id (stable,
    # correlatable), else a fresh uuid.
    resolved_message_id = message_id or (
        f"msg-{trace_id}" if trace_id else f"msg-{uuid4().hex}"
    )
    start: Dict[str, Any] = {"type": "start", "messageId": resolved_message_id}
    if session_id is not None:
        start["messageMetadata"] = {"sessionId": session_id}
    yield start
    yield {"type": "start-step"}

    text_seq = 0
    reasoning_seq = 0
    usage: Optional[Dict[str, Any]] = None
    stop_reason: Optional[str] = None
    content_parts_emitted = 0
    # See the dev-twin's `error_emitted` note above: suppresses the zero-content backstop when
    # a real error already went out this turn, live or raised.
    error_emitted = False
    seen_tool_calls: set = set()
    tool_names_by_id: Dict[Any, Any] = {}

    try:
        async for event in events:
            etype = event.get("type")
            data = event.get("data") or {}

            if etype == "message":
                text_seq += 1
                tid = f"text-{text_seq}"
                content_parts_emitted += 1
                yield {"type": "text-start", "id": tid}
                yield {"type": "text-delta", "id": tid, "delta": data.get("text", "")}
                yield {"type": "text-end", "id": tid}
            elif etype == "message_start":
                yield {"type": "text-start", "id": data.get("id")}
            elif etype == "message_delta":
                content_parts_emitted += 1
                yield {
                    "type": "text-delta",
                    "id": data.get("id"),
                    "delta": data.get("delta", ""),
                }
            elif etype == "message_end":
                yield {"type": "text-end", "id": data.get("id")}
            elif etype == "thought":
                reasoning_seq += 1
                rid = f"reasoning-{reasoning_seq}"
                yield {"type": "reasoning-start", "id": rid}
                yield {
                    "type": "reasoning-delta",
                    "id": rid,
                    "delta": data.get("text", ""),
                }
                yield {"type": "reasoning-end", "id": rid}
            elif etype == "thought_start":
                yield {"type": "reasoning-start", "id": data.get("id")}
            elif etype == "thought_delta":
                yield {
                    "type": "reasoning-delta",
                    "id": data.get("id"),
                    "delta": data.get("delta", ""),
                }
            elif etype == "thought_end":
                yield {"type": "reasoning-end", "id": data.get("id")}
            elif etype == "tool_call":
                tool_call_id = data.get("id")
                tool_name = data.get("name")
                # A repeat tool_call for an already-seen id is an input REFRESH: the runner
                # re-emits the call once the real args arrive on a later ACP tool_call_update
                # (Pi announces the call first with absent/`{}` args). Emit `tool-input-start`
                # only the first time — a second start would reset the FE tool part after its
                # approval/output. Mirrors the seen-id refresh in `_interaction_parts`.
                first_seen = tool_call_id not in seen_tool_calls
                seen_tool_calls.add(tool_call_id)
                # Record the name only on first sight. On a repeat (arg-refresh) keep the
                # best-known name: an intervening approval may have upgraded it to the STABLE
                # spec name, and this refresh carries only the drift-prone ACP title — letting it
                # clobber the spec name re-breaks the cross-turn resume key (the HITL loop).
                if first_seen:
                    tool_names_by_id[tool_call_id] = tool_name
                tool_name = tool_names_by_id.get(tool_call_id) or tool_name
                if first_seen:
                    start_part = {
                        "type": "tool-input-start",
                        "toolCallId": tool_call_id,
                        "toolName": tool_name,
                    }
                    if _conform(start_part) is not None:
                        content_parts_emitted += 1
                    yield start_part
                input_part = {
                    "type": "tool-input-available",
                    "toolCallId": tool_call_id,
                    "toolName": tool_name,
                    "input": _tool_call_input(data),
                }
                if _conform(input_part) is not None:
                    content_parts_emitted += 1
                yield input_part
                if data.get("render") is not None:
                    yield _render_part(tool_call_id, data["render"])
            elif etype == "tool_result":
                tool_call_id = data.get("id")
                # A tool part (-error/-available) only ever emits for a tool call this
                # stream actually surfaced; an orphaned one has no tool part to attach to
                # and the client throws. The commit-revision side-channel below is a plain
                # data event, not a tool-result envelope, so it fires regardless.
                has_tool_part = tool_call_id in seen_tool_calls
                if has_tool_part and data.get("denied"):
                    # A user/policy DENIAL of a gated call. The runner stamps `denied` on the
                    # closing result (which still rides `isError`, since the harness closes a
                    # denied call as a failed tool call), so project the AI SDK's dedicated
                    # `tool-output-denied` chunk — a decline the FE renders differently from a
                    # breakage. That chunk is a strict object of ONLY `type` + `toolCallId`
                    # (ai@6 uiMessageChunkSchema), so it carries no errorText/output.
                    denied_part = {
                        "type": "tool-output-denied",
                        "toolCallId": tool_call_id,
                    }
                    if _conform(denied_part) is not None:
                        content_parts_emitted += 1
                    yield denied_part
                elif has_tool_part and data.get("isError"):
                    error_part = {
                        "type": "tool-output-error",
                        "toolCallId": tool_call_id,
                        "errorText": _as_text(data.get("output")),
                    }
                    if _conform(error_part) is not None:
                        content_parts_emitted += 1
                    yield error_part
                elif not data.get("isError"):
                    structured = data.get("data")
                    out = structured if structured is not None else data.get("output")
                    if has_tool_part:
                        output_part = {
                            "type": "tool-output-available",
                            "toolCallId": tool_call_id,
                            "output": out,
                        }
                        if _conform(output_part) is not None:
                            content_parts_emitted += 1
                        yield output_part
                    committed = _committed_revision_data(
                        tool_names_by_id.get(tool_call_id), out
                    )
                    if committed is not None:
                        yield {
                            "type": "data-committed-revision",
                            "data": committed,
                        }
                    if has_tool_part and data.get("render") is not None:
                        yield _render_part(tool_call_id, data["render"])
            elif etype == "interaction_request":
                for part in _interaction_parts(data, seen_tool_calls, tool_names_by_id):
                    if _conform(part) is not None:
                        content_parts_emitted += 1
                    yield part
            elif etype == "data":
                part: Dict[str, Any] = {
                    "type": f"data-{data.get('name', 'data')}",
                    "data": data.get("data"),
                }
                if data.get("transient"):
                    part["transient"] = True
                content_parts_emitted += 1
                yield part
            elif etype == "file":
                file_part = {
                    "type": "file",
                    "url": data.get("url"),
                    "mediaType": data.get("mediaType"),
                }
                if _conform(file_part) is not None:
                    content_parts_emitted += 1
                yield file_part
            elif etype == "attachment_delivery":
                content_parts_emitted += 1
                yield _attachment_delivery_part(data)
            elif etype == "mcp_server_failed":
                content_parts_emitted += 1
                yield _mcp_server_failed_part(data)
            elif etype == "usage":
                usage = _usage_metadata(data)
            elif etype == "error":
                error_emitted = True
                for part in _error_parts(
                    data.get("message", ""),
                    failure_code=_runner_failure_code(data.get("code")),
                    error_detail=data.get("detail"),
                ):
                    yield part
            elif etype == "turn":
                # The runner's admitted execution id, forwarded onto the MESSAGE METADATA so the
                # client reads it as `message.metadata.turnId`, beside the `sessionId` the `start`
                # frame already carries and the `traceId`/`usage` the `finish` frame adds.
                #
                # It cannot ride the `start` frame itself: that frame is emitted before the runner
                # replies at all (see the `start` yield above), so a runner-minted id does not
                # exist yet. A `message-metadata` chunk is the same channel one frame later, and
                # the AI SDK MERGES metadata rather than replacing it (`mergeObjects`), so the id
                # survives the `finish` frame's own metadata to the end of the turn.
                #
                # A client keeps it to name the execution it means to Stop
                # (`expected_execution_id`) instead of cancelling "whatever runs now".
                turn_id = data.get("turnId")
                if isinstance(turn_id, str) and turn_id:
                    yield {
                        "type": "message-metadata",
                        "messageMetadata": {"turnId": turn_id},
                    }
            elif etype == "done":
                # Prefer the LAST non-null stop reason. The handler appends a corrective
                # terminal `done` after the runner's `done` when the authoritative result
                # disagrees — the runner omits stopReason on a HITL pause — so the terminal
                # value wins, while a null-carrying `done` never clobbers a real earlier one.
                # Mirrors fold's terminal-wins precedence (agent_batch / fold.py).
                reason = data.get("stopReason")
                if reason is not None:
                    stop_reason = reason
    except Exception as exc:
        log.error("agent_stream_to_vercel_stream: error mid-stream", exc_info=True)
        if not error_emitted:
            # See the dev-twin's matching note: suppress this when a real error already went
            # out live this turn, so a swallowed-provider-error recovery (live error event, then
            # a failed terminal result raised as this same exception) doesn't duplicate the
            # user-facing message under a second, differently-worded frame.
            for part in _error_parts(sanitize_runner_error(exc), error=exc):
                yield part
        error_emitted = True
    finally:
        # Every exit path — including the raw exception above — must still drain to a
        # finish frame, or a consumer waiting on it hangs.
        yield {"type": "finish-step"}
        # A Stop is not a failure: a turn the user cancelled before any output ends as
        # stopped, never as "The agent produced no output."
        if (
            content_parts_emitted == 0
            and not error_emitted
            and stop_reason != "cancelled"
        ):
            # An ok:true run with zero content parts would otherwise render as a blank bubble.
            # Skip this when a real error already went out above (see the dev-twin's matching
            # note) -- a swallowed-provider-error turn both streams a live error event and fails
            # the terminal result, so this backstop must not double up on it and bury the real
            # message under "The agent produced no output."
            for part in _error_parts(
                "The agent produced no output.", failure_code="no_output"
            ):
                yield part
        finish: Dict[str, Any] = {"type": "finish"}
        finish_reason = _map_finish_reason(stop_reason)
        if finish_reason is not None:
            finish["finishReason"] = finish_reason
        metadata: Dict[str, Any] = {}
        if usage:
            metadata["usage"] = usage
        if trace_id is not None:
            metadata["traceId"] = trace_id
        if metadata:
            finish["messageMetadata"] = metadata
        yield finish


def _interaction_parts(
    data: Dict[str, Any],
    seen_tool_calls: set,
    tool_names_by_id: Optional[Dict[Any, Any]] = None,
) -> Iterator[Dict[str, Any]]:
    """Project a neutral ``interaction_request`` event to Vercel stream parts.

    The event ``kind`` is our interactions vocabulary; this adapter maps it to the AI SDK
    wire. A ``user_approval`` request becomes the ``tool-approval-request`` chunk, which is
    a strict object (only ``type``/``approvalId``/``toolCallId``) and attaches to the tool
    part with the same ``toolCallId``. The runner normally emits that tool call first; if it
    didn't, synthesize a tool part from the request payload so the approval has something to
    render against.
    """
    names = tool_names_by_id if tool_names_by_id is not None else {}
    kind = data.get("kind")
    payload = data.get("payload") or {}
    if kind == "user_approval":
        tool_call_id = _approval_tool_call_id(payload)
        tool_call = payload.get("toolCall")
        if tool_call_id is not None and isinstance(tool_call, dict):
            # Prefer the STABLE resolved spec name over the drift-prone ACP title/kind so the
            # part the FE persists (and folds back on resume) keys the same as the live re-raised
            # gate (responder.ts `permissionToolName`). Otherwise the cross-turn key silently
            # stops matching and the gate re-parks every turn (the HITL resume loop).
            tool_name = _approval_tool_name(tool_call)
            # Record it as the AUTHORITATIVE name for this id, so a later arg-refresh tool_call
            # (which carries only the drift-prone ACP title) cannot downgrade it back and re-break
            # the resume key. See the tool_call handler's `tool_names_by_id.get(...)` preference.
            names[tool_call_id] = tool_name
            real_input = _tool_call_input(tool_call)
            # EGRESS side of the HITL key: what name+args the FE persists on the approval part
            # (and folds back on resume). Compare to the runner's live `[HITL] gate` identity.
            log.info(
                "[HITL] egress approval-request id=%s name=%s spec=%s input_keys=%s",
                tool_call_id,
                tool_name,
                (_tool_spec_of(tool_call) or {}).get("name"),
                list(real_input.keys())
                if isinstance(real_input, dict)
                else type(real_input).__name__,
            )
            if tool_call_id not in seen_tool_calls:
                # The runner parked without first surfacing the tool call, so
                # synthesize a tool part for the approval to render against.
                seen_tool_calls.add(tool_call_id)
                yield {
                    "type": "tool-input-start",
                    "toolCallId": tool_call_id,
                    "toolName": tool_name,
                }
                yield {
                    "type": "tool-input-available",
                    "toolCallId": tool_call_id,
                    "toolName": tool_name,
                    "input": real_input,
                }
            elif real_input:
                # The tool call was already surfaced (often by the tracing tool_call event, whose
                # name is the ACP title/kind, and often with empty input on a cold-replay resume).
                # Re-emit `tool-input-available` to refresh BOTH the stable `toolName` and the real
                # args, instead of persisting a stale name with empty input.
                yield {
                    "type": "tool-input-available",
                    "toolCallId": tool_call_id,
                    "toolName": tool_name,
                    "input": real_input,
                }
        # Workspace content the runner resolved and froze for this gate (imported files, and the
        # diff for a field replaced from one). It rides its OWN data part because
        # `tool-approval-request` is a strict object with an exact key set, and because it is
        # runner-derived metadata, not the model's arguments — putting it in `input` would show
        # the human a payload the model never wrote.
        manifest = payload.get("manifest")
        if manifest is not None:
            yield {
                "type": "data-approval-manifest",
                "id": tool_call_id,
                "data": {
                    "toolCallId": tool_call_id,
                    "approvalId": data.get("id"),
                    "manifest": manifest,
                },
            }
        # The server preview of an agent write (old and new value per changed path). Its own
        # part for the same reasons as the manifest: runner-derived, and not the model's input.
        preview = payload.get("preview")
        if preview is not None:
            yield {
                "type": "data-approval-preview",
                "id": tool_call_id,
                "data": {
                    "toolCallId": tool_call_id,
                    "approvalId": data.get("id"),
                    "preview": preview,
                },
            }
        # A gateway `run_tool` gate names the integration, the configured tool key the runner
        # resolved (the model may have passed the integration-prefixed action id instead), and,
        # for an integration with several accounts, the account. The card's "Always auto-approve"
        # writes that entry's policy under that key. Its own part for the manifest's reasons:
        # runner-derived, and not the model's input.
        integration = payload.get("integration")
        tool_key = payload.get("tool")
        if isinstance(integration, str) and isinstance(tool_key, str):
            gateway_tool: Dict[str, Any] = {
                "integration": integration,
                "toolKey": tool_key,
            }
            account = payload.get("account")
            if isinstance(account, str):
                gateway_tool["account"] = account
            yield {
                "type": "data-approval-gateway-tool",
                "id": tool_call_id,
                "data": {
                    "toolCallId": tool_call_id,
                    "approvalId": data.get("id"),
                    "gatewayTool": gateway_tool,
                },
            }
        # A user MCP tool's server (its configured `mcps[].name`) and the tool name that server
        # advertises. The gate resolved both because the harness-rendered name cannot be split
        # back into the two. The card's "Always auto-approve" writes that server's per-tool policy
        # under that name. It rides its own part because `tool-approval-request` is a strict
        # object with an exact key set, and because it is runner-derived data, not the model's
        # input.
        mcp_server = payload.get("mcpServer")
        mcp_tool_name = payload.get("mcpToolName")
        if isinstance(mcp_server, str) and isinstance(mcp_tool_name, str):
            yield {
                "type": "data-approval-mcp-tool",
                "id": tool_call_id,
                "data": {
                    "toolCallId": tool_call_id,
                    "approvalId": data.get("id"),
                    "mcpTool": {"server": mcp_server, "toolName": mcp_tool_name},
                },
            }
        yield {
            "type": TOOL_APPROVAL_REQUEST,
            "approvalId": data.get("id"),
            "toolCallId": tool_call_id,
        }
        return
    if kind == "user_input":
        yield {"type": "data-input-request", "id": data.get("id"), "data": payload}
        return
    if kind == "client_tool":
        tool_call_id = payload.get("toolCallId")
        tool_call = payload.get("toolCall")
        if tool_call_id is None and isinstance(tool_call, dict):
            tool_call_id = tool_call.get("id") or tool_call.get("toolCallId")
        tool_name = payload.get("toolName")
        if tool_name is None and isinstance(tool_call, dict):
            tool_name = (
                tool_call.get("name") or tool_call.get("title") or tool_call.get("kind")
            )
        real_input = payload.get("input")
        if real_input is None and isinstance(tool_call, dict):
            real_input = (
                tool_call["rawInput"]
                if tool_call.get("rawInput") is not None
                else tool_call.get("input")
            )
        real_input = _unwrap_tool_arguments(real_input)
        if tool_call_id is not None and tool_call_id not in seen_tool_calls:
            seen_tool_calls.add(tool_call_id)
            yield {
                "type": "tool-input-start",
                "toolCallId": tool_call_id,
                "toolName": tool_name,
            }
        if tool_call_id is not None:
            yield {
                "type": "tool-input-available",
                "toolCallId": tool_call_id,
                "toolName": tool_name,
                "input": real_input,
            }
            if payload.get("render") is not None:
                yield _render_part(tool_call_id, payload["render"])
        return
    yield {
        "type": "data-interaction",
        "id": data.get("id"),
        "data": {"kind": kind, "payload": payload},
    }


def _render_part(tool_call_id: Any, render: Any) -> Dict[str, Any]:
    """Carry an agenta render hint as a custom ``data-render`` part.

    The AI SDK ``tool-input/output-available`` chunks are strict objects with no
    ``render`` field, so the hint rides a sibling data part keyed by
    ``toolCallId`` instead of inline on the tool part.
    """
    return {
        "type": "data-render",
        "data": {"toolCallId": tool_call_id, "render": render},
    }


def _tool_spec_of(tool_call: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """The resolved agenta tool spec attached to an ACP tool call, under any of its aliases."""
    for key in ("spec", "toolSpec", "resolvedTool", "tool"):
        spec = tool_call.get(key)
        if isinstance(spec, dict):
            return spec
    return None


def _approval_tool_name(tool_call: Dict[str, Any]) -> Optional[Any]:
    """The gated tool's name for the cross-turn resume key.

    Prefer ``resolvedName`` — the recorded ``tool_call`` name the runner stamps on the gate, the
    SAME value the transcript folds into the stored key — so the egress names the part exactly as
    the responder keys it. Then the resolved spec's canonical ``name`` (when a spec exists). Only
    then the ACP display fields (``title``/``kind``), which drift between the park frame and the
    permission frame and were the resume-loop root cause. Falls back to ``name -> title -> kind``.
    """
    spec = _tool_spec_of(tool_call)
    return (
        tool_call.get("resolvedName")
        or (spec or {}).get("name")
        or tool_call.get("name")
        or tool_call.get("title")
        or tool_call.get("kind")
    )


def _approval_tool_call_id(payload: Dict[str, Any]) -> Optional[Any]:
    tool_call_id = payload.get("toolCallId")
    if tool_call_id is not None:
        return tool_call_id
    tool_call = payload.get("toolCall")
    if isinstance(tool_call, dict):
        return tool_call.get("id") or tool_call.get("toolCallId")
    return None


def _usage_metadata(data: Dict[str, Any]) -> Dict[str, Any]:
    return {
        key: data[key]
        for key in ("input", "output", "total", "cost")
        if data.get(key) is not None
    }


def _committed_revision_data(tool_name: Any, output: Any) -> Optional[Dict[str, Any]]:
    """Project a successful commit_revision tool output to the playground refresh event."""
    if tool_name is not None and tool_name != "commit_revision":
        return None

    payload = output
    if isinstance(payload, str):
        try:
            payload = json.loads(payload)
        except json.JSONDecodeError:
            return None
    if not isinstance(payload, dict):
        return None
    # Two success shapes exist. The handler-mode commit (the migration) answers
    # {"status": "committed", "workflow_revision": {...}} and carries no "count";
    # the legacy route shape carried {"count": N, ...}. Gate on either, because a
    # projector that recognizes only one silently drops the playground's refresh
    # signal for the other (live incident, session b024a6b0: commits stored fine
    # and the playground never switched to the new version).
    if payload.get("status") != "committed" and not payload.get("count"):
        return None

    revision = payload.get("workflow_revision")
    if not isinstance(revision, dict):
        return None

    data = {
        "variantId": revision.get("workflow_variant_id") or revision.get("variant_id"),
        "revisionId": revision.get("id")
        or revision.get("workflow_revision_id")
        or revision.get("revision_id"),
        "version": revision.get("version"),
    }
    if not all(data.values()):
        return None
    return data


def _as_text(value: Any) -> str:
    if value is None:
        return ""
    return value if isinstance(value, str) else str(value)


def _mcp_server_failed_part(data: Dict[str, Any]) -> Dict[str, Any]:
    """An MCP server that did not join the run, as a non-fatal data part.

    A notice, not an error: the turn ran and succeeded, it just ran without that server's
    tools. Emitting it as an `error` part would end the message on the client.

    ``detail`` carries the gateway's own refusal when the handshake body held one, which for a
    disconnected connection is where ``requirement.connect`` lives — the endpoint that reconnects
    it (OR85). It is listed here rather than passed through wholesale because the runner event may
    grow fields that are not a client's business; the cost is that a new field must be added here
    too, and forgetting is silent, which is how the connect action was lost the first time.
    """
    notice = {
        key: data[key]
        for key in ("serverName", "reasonCode", "status", "message", "detail")
        if data.get(key) is not None
    }
    return {"type": "data-mcp-server-failed", "data": notice}


def _attachment_delivery_part(data: Dict[str, Any]) -> Dict[str, Any]:
    delivery = {
        key: data[key]
        for key in ("attachmentId", "outcome", "reasonCode", "workingPath")
        if data.get(key) is not None
    }
    return {"type": "data-attachment-delivery", "data": delivery}


# A runner-authored failure code is a stable slug, never prose. Anything else on the wire (a raw
# provider string, an int, a missing field) falls back to the generic code this site always used,
# so an older runner stays readable and no unvetted text reaches the client as a code.
_FAILURE_CODE = re.compile(r"^[a-z][a-z0-9_]{0,63}$")

#: What a runner-reported error is coded as when the runner names no class of its own.
DEFAULT_RUNNER_FAILURE_CODE = "runner_error"


def _runner_failure_code(code: Any) -> str:
    if isinstance(code, str) and _FAILURE_CODE.match(code):
        return code
    return DEFAULT_RUNNER_FAILURE_CODE


def _error_parts(
    error_text: Any,
    *,
    failure_code: Optional[str] = None,
    error: Optional[BaseException] = None,
    error_detail: Optional[Dict[str, Any]] = None,
) -> Iterator[Dict[str, Any]]:
    resolved_code = failure_code or getattr(error, "failure_code", None)
    if not isinstance(resolved_code, str) or not resolved_code:
        resolved_code = AgentRunFailed.failure_code
    resolved_text = _as_text(error_text)
    # Include recovered gateway error details only when available. The live `error` event carries
    # them in its own `detail` field; a raised terminal failure carries them on the exception.
    resolved_detail = error_detail
    if not resolved_detail:
        resolved_detail = getattr(error, "error_detail", None)
    # OR28: prefer the gateway's own code over the runner's generic one. A NAMED runner class
    # (`starter_credits_exhausted`) answers a different question and wins; the generic fallback
    # carries no information the gateway's code does not carry better.
    if (
        resolved_code == DEFAULT_RUNNER_FAILURE_CODE
        and isinstance(resolved_detail, dict)
        and _FAILURE_CODE.match(str(resolved_detail.get("code", "")))
    ):
        resolved_code = str(resolved_detail["code"])
    data: Dict[str, Any] = {"code": resolved_code, "errorText": resolved_text}
    if resolved_detail:
        data["errorDetail"] = resolved_detail
    yield {"type": "data-agent-error", "data": data}
    yield {"type": "error", "errorText": resolved_text}


def _safe_result(run: AgentStream) -> Optional[AgentResult]:
    try:
        return run.result()
    except Exception:
        return None


# Back-compat alias for the former flat module API.
ui_message_stream = agent_run_to_vercel_parts
