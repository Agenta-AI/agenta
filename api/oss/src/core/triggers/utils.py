"""Trigger helpers: the Composio webhook signing-secret resolver, and the
composition of an event into a subscription's agent inputs.

The secret is Composio-generated (one per project, not user-supplied), so
Composio is the source of truth and the value is cached encrypted in Redis.
"""

import json
from copy import deepcopy
from datetime import datetime, timezone
from ipaddress import ip_address
from typing import Any, Dict, Optional
from uuid import UUID
from urllib.parse import urlsplit, urlunsplit

from agenta.sdk.decorators.running import WorkflowServiceRequest

from oss.src.core.gateway.providers.composio.errors import composio_log_reason
from oss.src.core.gateway.providers.composio.projects import ComposioProjects
from oss.src.core.gateway.scope import ProviderScope
from oss.src.core.sessions.inputs.dtos import PendingInputKind
from oss.src.core.sharing.admission import EXPECTED_REVISION_FLAG
from oss.src.core.triggers.dtos import TriggerSchedule, TriggerScheduleSessionInput
from oss.src.core.triggers.exceptions import WebhookAddressError
from oss.src.core.triggers.interfaces import TriggersDAOInterface
from oss.src.core.triggers.registry import TriggersGatewayRegistry
from oss.src.core.git.types import RetrieveRefsInconsistent, RetrieveRefsInsufficient
from oss.src.core.workflows.dtos import ResolvedTarget
from oss.src.utils.caching import get_cache, set_cache
from oss.src.utils.crypting import decrypt, encrypt
from oss.src.utils.logging import get_module_logger
from oss.src.utils.env import env

log = get_module_logger(__name__)

_CACHE_NAMESPACE = "composio:triggers"
_CACHE_KEY = "webhook_secret"
_CACHE_URL_KEY = "webhook_url"
_CACHE_TTL = 3600  # 1h — re-derived from Composio on expiry; flush is harmless
_INGRESS_PATH = "/triggers/composio/events/"
# Composio requires public HTTPS; in dev the tunnel delivers over WebSocket so
# the URL is only a placeholder for the secret. RFC 2606 reserved host — resolves
# (passes Composio's SSRF check) but is never actually delivered to.
_DUMMY_HTTPS_URL = "https://example.com/"


class WebhookSecretResolver:
    """Resolve the Composio webhook signing secret: cache → Composio → cache.

    The deployment's shared Composio project has one webhook at the ingress path. An
    organization with its own Composio project has its own webhook, at the ingress path
    followed by the organization id, with its own secret."""

    def __init__(
        self,
        *,
        adapter_registry: TriggersGatewayRegistry,
        provider_key: str = "composio",
        projects: Optional[ComposioProjects] = None,
    ):
        self._registry = adapter_registry
        self._provider_key = provider_key
        self._projects = projects
        self._registered_url: Optional[str] = None

    def _webhook_url(self, organization_id: Optional[UUID] = None) -> str:
        suffix = f"{organization_id}/" if organization_id else ""
        if env.composio.webhook_url:
            base = env.composio.webhook_url
            return f"{base.rstrip('/')}/{suffix}" if suffix else base
        url = f"{env.agenta.api_url.rstrip('/')}{_INGRESS_PATH}{suffix}"
        return url if url.startswith("https://") else _DUMMY_HTTPS_URL

    def has_public_address(self) -> bool:
        """False when events cannot reach this API safely: no HTTPS, a local name, or
        an address that is not public."""
        url = self._webhook_url()
        parts = urlsplit(url)
        host = (parts.hostname or "").rstrip(".")
        if url == _DUMMY_HTTPS_URL or parts.scheme != "https" or not host:
            return False
        try:
            return ip_address(host).is_global
        except ValueError:
            return host != "localhost" and not host.endswith(".localhost")

    async def resolve(
        self,
        *,
        organization_id: Optional[UUID] = None,
        force_refresh: bool = False,
        for_setup: bool = False,
    ) -> Optional[str]:
        """Return the signing secret, or None if it cannot be resolved.

        `for_setup`, for a trigger on an organization's project: raise
        `WebhookAddressError` when that project sends its events to another address. An
        event that does arrive is still verified, for example through an older name of
        this API.

        With `organization_id`, the secret of that organization's own Composio project;
        None when the organization has no project of its own, so its address accepts
        nothing. Without `organization_id`, None when project-per-organization is on, so
        the shared address accepts nothing."""
        scope: Optional[ProviderScope] = None
        cache_key = _CACHE_KEY
        if organization_id is None:
            if self._projects is not None and self._projects.project_per_organization:
                return None
        else:
            project = (
                await self._projects.project(organization_id=organization_id)
                if self._projects is not None
                else None
            )
            if project is None:
                log.warning(
                    "[TRIGGER SIGNATURE] organization has no Composio project of its own",
                    organization_id=str(organization_id),
                )
                return None
            scope = ProviderScope.in_project(
                organization_id=organization_id,
                provider_project_id=project.provider_project_id,
            )
            cache_key = f"{_CACHE_KEY}:{organization_id}"
            if not self.has_public_address():
                # The placeholder address would accept the webhook and lose its events.
                log.error(
                    "[TRIGGER SIGNATURE] an organization's Composio project needs a "
                    "public HTTPS address of the API (COMPOSIO_WEBHOOK_URL)"
                )
                return None

        url_key = f"{_CACHE_URL_KEY}:{organization_id}" if organization_id else None
        expected = self._webhook_url(organization_id)
        # A setup trusts the cache only when it names this deployment's address, so a
        # corrected webhook is seen at once.
        if for_setup and url_key:
            registered = await get_cache(namespace=_CACHE_NAMESPACE, key=url_key)
            force_refresh = force_refresh or not _same_url(registered, expected)

        if not force_refresh:
            cached = await get_cache(namespace=_CACHE_NAMESPACE, key=cache_key)
            if cached:
                return decrypt(cached)

        try:
            adapter = self._registry.get(self._provider_key)
            registration = await adapter.ensure_webhook_subscription(
                webhook_url=expected,
                scope=scope,
            )
        except Exception as e:
            log.error(
                "failed to ensure Composio webhook subscription: %s",
                composio_log_reason(e),
            )
            return None

        await set_cache(
            namespace=_CACHE_NAMESPACE,
            key=cache_key,
            value=encrypt(registration.secret),
            ttl=_CACHE_TTL,
        )
        if url_key:
            await set_cache(
                namespace=_CACHE_NAMESPACE,
                key=url_key,
                value=registration.webhook_url or "",
                ttl=_CACHE_TTL,
            )
            if registration.webhook_url and not _same_url(
                registration.webhook_url, expected
            ):
                log.error(
                    "Composio sends the events of organization %s to %s, but this "
                    "deployment expects %s. Correct the webhook of its Composio project.",
                    organization_id,
                    _loggable_url(registration.webhook_url),
                    _loggable_url(expected),
                )
                if for_setup:
                    raise WebhookAddressError()
            return registration.secret
        # Written even when unknown, so a refresh never leaves an older URL behind.
        self._registered_url = registration.webhook_url or ""
        await set_cache(
            namespace=_CACHE_NAMESPACE,
            key=_CACHE_URL_KEY,
            value=self._registered_url,
            ttl=_CACHE_TTL,
        )

        return registration.secret

    async def report_webhook_url(self) -> None:
        """Log the registered webhook URL; warn when it is not this deployment's.

        The webhook is never updated here: the Composio project may serve another
        deployment, so only an operator can decide which one it belongs to.
        """
        registered = self._registered_url
        if registered is None:
            registered = await get_cache(
                namespace=_CACHE_NAMESPACE,
                key=_CACHE_URL_KEY,
                retry=False,
            )
        if not registered:
            return

        log.info(
            "Composio trigger webhook is registered at %s", _loggable_url(registered)
        )

        expected = self._webhook_url()
        # The dev tunnel delivers over WebSocket, so the registered URL is unused.
        if expected == _DUMMY_HTTPS_URL:
            return
        if not _same_url(registered, expected):
            log.warning(
                "Composio trigger webhook is registered at %s, but this deployment "
                "expects %s. Composio sends this deployment's events to the other "
                "address. Change the webhook of the Composio project, or use a "
                "separate Composio project for this deployment.",
                _loggable_url(registered),
                _loggable_url(expected),
            )


def _same_url(registered: Optional[str], expected: str) -> bool:
    return bool(registered) and registered.rstrip("/") == expected.rstrip("/")


def _loggable_url(url: str) -> str:
    """Drop user info, query and fragment, where a URL can carry a credential."""
    parts = urlsplit(url)
    host = parts.netloc.rpartition("@")[2]
    return urlunsplit((parts.scheme, host, parts.path, "", ""))


def format_event_text(event_type: Optional[str], attributes: Any) -> str:
    """The event as agent-facing text. Starts with a blank line because the runner
    joins text blocks with no separator. The web preview mirrors this format."""
    header = f"Event data ({event_type}):" if event_type else "Event data:"
    body = json.dumps(attributes, indent=2, ensure_ascii=False, default=str)
    return f"\n\n{header}\n```json\n{body}\n```"


def _as_text(value: Any) -> str:
    if isinstance(value, str):
        return value
    if value is None:
        return ""
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False, default=str)


def _coerce_message(message: Any) -> Any:
    # A pill on a number, object or absent field resolves to a non-string, which the
    # agent handler rejects (or sends as an empty part).
    if not isinstance(message, dict) or "content" not in message:
        return message
    content = message["content"]
    if isinstance(content, list):
        content = [
            {**part, "text": _as_text(part.get("text"))}
            if isinstance(part, dict) and part.get("type") == "text"
            else part
            for part in content
        ]
    else:
        content = _as_text(content)
    return {**message, "content": content}


def compose_event_inputs(
    inputs: Dict[str, Any],
    *,
    context: Dict[str, Any],
    include_event: bool,
) -> Dict[str, Any]:
    """A subscription's resolved inputs with message text coerced to strings and,
    when ``include_event`` is on, the event text added to the last user message.
    Inputs without a ``messages`` list (other than ``{}``) are returned unchanged."""
    messages = inputs.get("messages")
    if isinstance(messages, list):
        messages = [_coerce_message(message) for message in messages]
        inputs = {**inputs, "messages": messages}

    event = context.get("event") or {}
    attributes = event.get("attributes")
    if not include_event or attributes is None:
        return inputs

    text = format_event_text(event.get("event_type"), attributes)
    if not inputs:
        return {"messages": [{"role": "user", "content": text.lstrip("\n")}]}
    if not isinstance(messages, list):
        return inputs

    last = messages[-1] if messages else None
    if not isinstance(last, dict) or last.get("role") != "user":
        return {
            **inputs,
            "messages": [*messages, {"role": "user", "content": text.lstrip("\n")}],
        }
    content = last.get("content")
    if isinstance(content, list):
        content = [*content, {"type": "text", "text": text}]
    else:
        content = (content or "") + text
    return {**inputs, "messages": [*messages[:-1], {**last, "content": content}]}


async def purge_hidden_schedule(
    *,
    dao: TriggersDAOInterface,
    project_id: UUID,
    schedule_id: UUID,
) -> bool:
    """Remove a schedule that server code created, with its deliveries, from the table,
    and log the schedule id, the target session and the principal, so an operator can
    trace a fire after the row is gone. A schedule that is gone (or is not hidden) is
    left as it is, and the call answers False."""

    removed = await dao.purge_hidden_schedule(
        project_id=project_id,
        schedule_id=schedule_id,
    )
    if removed is None:
        return False
    log_hidden_schedule_purged(project_id=project_id, schedule=removed)
    return True


def log_hidden_schedule_purged(*, project_id: UUID, schedule: TriggerSchedule) -> None:
    """The log line of every purge of a hidden schedule: the schedule id, the target
    session and the principal."""
    log.info(
        "[SCHEDULE] Purged hidden schedule",
        schedule_id=str(schedule.id),
        project_id=str(project_id),
        session_id=schedule.data.session_id,
        principal_kind=schedule.principal.kind.value if schedule.principal else None,
        principal_id=str(schedule.principal.id) if schedule.principal else None,
    )


def schedule_is_wakeup(schedule: TriggerSchedule) -> bool:
    """A wake-up schedule (`set_wakeup`). The SQL predicate is `_schedule_is_wakeup` in
    the triggers DAO."""
    session_input = schedule.data.session_input
    return session_input is not None and session_input.kind == PendingInputKind.wakeup


def _utc_minute(value: datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


def wakeup_prefix(
    *, agent_name: Optional[str], set_at: datetime, sent_at: datetime
) -> str:
    """The first line of a wake-up message. Without a stored agent name it names no
    agent, so it never shows an id."""
    times = f"set at {_utc_minute(set_at)}, sent at {_utc_minute(sent_at)}"
    if agent_name:
        return f'[Scheduled wake-up from agent "{agent_name}", {times}]'
    return f"[Scheduled wake-up, {times}]"


def wakeup_content(
    *,
    session_input: TriggerScheduleSessionInput,
    references: Optional[Dict[str, Any]],
    set_at: datetime,
    sent_at: datetime,
) -> Dict[str, Any]:
    """The request a wake-up sends into its target session: the stored request with
    the target session's `references`, and the prefix line before the message text."""
    content = deepcopy(session_input.content)
    if references:
        content["references"] = references
    prefix = wakeup_prefix(
        agent_name=session_input.set_by.agent_name, set_at=set_at, sent_at=sent_at
    )
    for message in content["data"]["inputs"]["messages"]:
        message["content"] = f"{prefix}\n{message['content']}"
    return content


# A trigger runs as its owner (its principal), so a revision of its workflow that
# another person committed runs only after the owner confirms it. The owner confirms
# by saving the trigger or by starting it; a session schedule confirms the revision
# its session runs when it is set. The confirmed revision is kept in `meta`.
CONFIRMED_REVISION_KEY = "confirmed_revision_id"
UNCONFIRMED_CHANGE_REASON = "unconfirmed_change"


async def resolve_trigger_target(
    workflows_service: Any,
    *,
    project_id: UUID,
    references: Optional[Dict[str, Any]],
    selector: Optional[Dict[str, Any]] = None,
) -> Optional[ResolvedTarget]:
    """The revision that a run with these references would run now, resolved as the
    dispatcher resolves it. None when they resolve to nothing."""

    if not references or workflows_service is None:
        return None
    request = WorkflowServiceRequest(references=references, selector=selector)
    try:
        return await workflows_service.resolve_request_target(
            project_id=project_id, request=request
        )
    except (RetrieveRefsInconsistent, RetrieveRefsInsufficient):
        return None


def pin_revision(references: Dict[str, Any], revision_id: UUID) -> Dict[str, Any]:
    """`references` that name `revision_id` in their own family, so the turn runs the
    revision that was checked, or fails when the references no longer agree. Environment
    references are dropped: they resolve again when the turn starts and take precedence
    over the revision."""

    family = next(
        (
            name
            for name in ("workflow", "application", "evaluator")
            if any(
                references.get(key)
                for key in (name, f"{name}_variant", f"{name}_revision")
            )
        ),
        "workflow",
    )
    pinned = {
        key: value
        for key, value in references.items()
        if not key.startswith("environment")
    }
    pinned[f"{family}_revision"] = {"id": str(revision_id)}
    return pinned


def expect_revision(content: Dict[str, Any], target: ResolvedTarget) -> Dict[str, Any]:
    """`content` that runs only `target`, the revision the owner check passed. A stored
    revision is pinned in the references. Every target, also platform code with no
    stored change, is named in the request flag `EXPECTED_REVISION_FLAG`, which the
    admission checks when the input is delivered."""

    references = content["references"]
    if not target.is_static:
        references = pin_revision(references, target.revision_id)
    flags = {**(content.get("flags") or {})}
    flags[EXPECTED_REVISION_FLAG] = str(target.revision_id)
    return {**content, "references": references, "flags": flags}


def confirmed_revision_id(meta: Optional[Dict[str, Any]]) -> Optional[str]:
    value = (meta or {}).get(CONFIRMED_REVISION_KEY)
    return value if isinstance(value, str) else None


def with_confirmed_revision(
    meta: Optional[Dict[str, Any]], revision_id: Optional[UUID]
) -> Optional[Dict[str, Any]]:
    """`meta` with the confirmed revision set to `revision_id`, or removed when it is
    None. A value that the client sent is never kept."""

    rest = {k: v for k, v in dict(meta or {}).items() if k != CONFIRMED_REVISION_KEY}
    if revision_id is not None:
        rest[CONFIRMED_REVISION_KEY] = str(revision_id)
    return rest or (None if meta is None else {})


def needs_owner_confirmation(
    *,
    owner_id: Optional[UUID],
    meta: Optional[Dict[str, Any]],
    target: ResolvedTarget,
) -> bool:
    """True when the revision that would run was committed by someone other than the
    trigger's owner and the owner has not confirmed it. `owner_id` is the user the
    owner acts as (`AccessService.acting_user_id`), the id a commit by the owner
    records as its author. Platform code (a static revision with no stored change)
    never needs it."""

    if target.is_static:
        return False
    if confirmed_revision_id(meta) == str(target.revision_id):
        return False
    return owner_id is None or target.author != owner_id
