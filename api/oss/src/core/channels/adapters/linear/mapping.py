"""Pure mapping between Linear's agent session events, its activities and
core's shapes. No I/O: the adapter owns the HTTP calls."""

import json
import re
from datetime import datetime
from typing import Any, Dict, List, Optional

from oss.src.core.channels.adapters.linear.capabilities import COMMAND_SIGIL
from oss.src.core.channels.dtos import (
    ChannelEventKind,
    ChannelInboundEvent,
    ChannelInboxEventProcessed,
    ChannelSpaceKind,
)
from oss.src.core.channels.render.approval import approval_details
from oss.src.core.channels.render.render import INDICATOR_TEXT

_EVENT_TYPE = "AgentSessionEvent"
_MARKDOWN = re.compile(r"([\\*_~`|<\[])")


def parse_body(body: bytes) -> Dict[str, Any]:
    try:
        payload = json.loads(body) if body else {}
    except (ValueError, RecursionError):  # RecursionError: nested too deep
        return {}
    return payload if isinstance(payload, dict) else {}


def _object(container: Dict[str, Any], key: str) -> Dict[str, Any]:
    value = container.get(key)
    return value if isinstance(value, dict) else {}


def _text(container: Dict[str, Any], key: str) -> str:
    value = container.get(key)
    return value.strip() if isinstance(value, str) else ""


# --- inbound ------------------------------------------------------------- #


def connection_locator(payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    linear_organization_id = _text(payload, "organizationId")
    app_user_id = _text(payload, "appUserId")
    if not linear_organization_id or not app_user_id:
        return None
    return {
        "linear_organization_id": linear_organization_id,
        "app_user_id": app_user_id,
    }


def _sender(user: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    user_id = _text(user, "id")
    if not user_id:
        return None
    sender = {"id": user_id}
    name = _text(user, "name")
    if name:
        sender["name"] = name
    return sender


def _sent_at(value: str) -> Optional[datetime]:
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


def _title(issue: Dict[str, Any]) -> str:
    return " ".join(
        part for part in (_text(issue, "identifier"), _text(issue, "title")) if part
    )


def parse_event(payload: Dict[str, Any]) -> Optional[ChannelInboundEvent]:
    """A mention or a delegation (`created`), or a later message in the same
    session (`prompted`). None for everything else, and for a session with no
    person behind it: another agent started it.

    `agentSession.status` is never read: it does not say that an approval is
    open."""

    if payload.get("type") != _EVENT_TYPE:
        return None
    session = _object(payload, "agentSession")
    activity = _object(payload, "agentActivity")
    issue = _object(session, "issue")
    linear_organization_id = _text(payload, "organizationId")
    agent_session_id = _text(session, "id")
    title = _title(issue)
    words = _text(_object(activity, "content"), "body")
    display_content = None

    action = payload.get("action")
    if action == "created":
        external_id = f"created:{agent_session_id}"
        sender = _sender(_object(session, "creator"))
        # `promptContext` already holds the issue, the comments and the request.
        text = _text(payload, "promptContext") or "\n\n".join(
            part for part in (title, _text(issue, "description")) if part
        )
        display_content = "\n".join(part for part in (title, words) if part) or None
    elif action == "prompted":
        external_id = _text(activity, "id")
        sender = _sender(_object(activity, "user"))
        text = f"{COMMAND_SIGIL}stop" if activity.get("signal") == "stop" else words
    else:
        return None
    if not (
        linear_organization_id and agent_session_id and external_id and sender and text
    ):
        return None

    locator = {
        "linear_organization_id": linear_organization_id,
        "agent_session_id": agent_session_id,
    }
    if title:
        locator["title"] = title
    return ChannelInboundEvent(
        external_id=external_id,
        kind=ChannelEventKind.MESSAGE,
        space_kind=ChannelSpaceKind.PRIVATE,
        external_locator=locator,
        processed=ChannelInboxEventProcessed(
            content=[{"type": "text", "text": text}],
            sender=sender,
            sent_at=_sent_at(_text(activity, "createdAt")),
            message_ref=_text(activity, "id") or None,
            display_content=display_content,
        ),
        addressed=True,
    )


# --- outbound ------------------------------------------------------------ #

# An `ephemeral` activity disappears when the next one arrives.
THINKING_ACTIVITY: Dict[str, Any] = {
    "content": {"type": "thought", "body": INDICATOR_TEXT},
    "ephemeral": True,
}


def step_activity(label: str) -> Dict[str, Any]:
    return {"content": {"type": "action", "action": "Using", "parameter": label}}


def _approval_body(content: List[Dict[str, Any]]) -> str:
    blocks: List[str] = []
    for part in content:
        if part.get("type") == "text" and part.get("text"):
            blocks.append(part["text"])
        elif part.get("type") == "card":
            if part.get("title"):
                # A harness can report a whole command as the tool's name.
                title = _MARKDOWN.sub(r"\\\1", " ".join(part["title"].split()))
                blocks.append(f"**{title}**")
            if part.get("text"):
                blocks.append(part["text"])
            details = approval_details(part.get("arguments"))
            if details:
                # A fence inside an argument would close the block early.
                details = details.replace("```", "`\u200b``")
                blocks.append(f"```\n{details}\n```")
    return "\n\n".join(blocks)


def build_activity(content: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """The one activity for one message, or None when it has no text."""

    # Linear shows an option's value as the person's own message, so the value
    # is the word they chose and never the choice token.
    options = [
        {"value": part["label"], "label": part["label"]}
        for part in content
        if part.get("type") == "button" and part.get("label")
    ]
    if options:
        return {
            "content": {"type": "elicitation", "body": _approval_body(content)},
            "signal": "select",
            "signalMetadata": {"options": options},
        }

    if any(part.get("indicator") for part in content):
        return THINKING_ACTIVITY
    text = "\n".join(
        part["text"]
        for part in content
        if part.get("type") == "text" and part.get("text")
    )
    if not text:
        return None
    failed = any(part.get("error") for part in content)
    return {"content": {"type": "error" if failed else "response", "body": text}}
