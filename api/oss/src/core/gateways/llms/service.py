"""Manage LLM endpoints and relay requests through policy and provider adapters."""

import asyncio
import json
import random
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from dataclasses import dataclass
from typing import Any, AsyncIterator, Dict, List, Optional, Tuple
from uuid import UUID

from agenta.sdk.agents.connections import AmbiguousConnectionError

from oss.src.core.access.permissions.types import Permission
from oss.src.core.gateways.cleanup import run_shielded
from oss.src.core.gateways.dtos import GatewayEndpointNamespace, GatewaySecretBindings
from oss.src.core.gateways.llms.catalog import (
    AGENTA_PROVIDER,
    BUILTIN_LLM_PROVIDERS,
    RETIRED_STARTER_CREDITS_MODEL_ALIASES,
    RETIRED_STARTER_CREDITS_SLUG,
    builtin_llm_endpoint,
    builtin_llm_secret,
    standard_llm_endpoint,
    standard_llm_endpoints,
)
from oss.src.core.gateways.llms.dtos import (
    LLMCallContext,
    LLMDeploymentKind,
    LLMEndpoint,
    LLMEndpointSettings,
    LLMModelFilter,
    LLMEndpointCreate,
    LLMEndpointEdit,
    LLMEndpointQuery,
    LLMEndpointRoute,
    LLMGatewayConnectionResolution,
    LLMProtocol,
    LLMResolvedRoute,
)
from oss.src.core.gateways.llms.interfaces import (
    LLMEndpointsDAOInterface,
    LLMRelayResult,
    LLMUpstreamInterface,
)
from oss.src.core.gateways.llms.providers.passthrough.auth import bedrock_api_key
from oss.src.core.gateways.llms.providers.passthrough.routing import (
    bedrock_route_known,
)
from oss.src.core.gateways.llms.registrar import map_custom_provider_secret_to_endpoint
from oss.src.core.gateways.llms.registry import LLMUpstreamRegistry, select_upstream
from oss.src.core.secrets.enums import ORGANIZATION_GATEWAY_KINDS, SecretKind
from oss.src.core.secrets.headers import (
    restore_data_header_values,
)
from oss.src.core.gateways.llms.types import (
    LLM_GATEWAY_SERVED_DEPLOYMENT_KINDS,
    LLMCapabilityNotAllowedError,
    LLMAgentModelNotAvailableError,
    LLMCustomProviderNotRegisteredError,
    LLMAmbiguousConnectionError,
    LLMConnectionNotRoutableError,
    LLMConnectionProviderRequiredError,
    LLMEndpointNotFoundError,
    LLMEndpointProviderMissingError,
    LLMModelNotAllowedError,
    LLMNamedConnectionNotFoundError,
    LLMOrganizationConnectionSlugRequiredError,
    LLMRoutingFieldNotAllowedError,
    LLMUpstreamTimeoutError,
)
from oss.src.core.gateways.policy.dtos import (
    BoundSecretRef,
    SecretRef,
    GatewayOutcome,
    GatewayPlane,
    GatewayTarget,
    PolicyDecision,
    ProviderKeyRef,
    ResolvedSecret,
    SecretOrigin,
    SecretOwnerKind,
)
from oss.src.core.gateways.policy.interfaces import SecretsResolverInterface
from oss.src.core.gateways.secret_destinations import (
    bound_destination,
    check_secret_destinations,
    kept_destinations,
)
from oss.src.core.gateways.policy.service import GatewayPolicyService
from oss.src.core.gateways.policy.types import (
    SecretNotFoundError,
    CeilingExceededError,
    EntitlementDeniedError,
    PolicyDeniedError,
    SpendRefusedError,
)
from oss.src.core.gateways.types import (
    GatewayEndpointInactiveError,
    GatewaysError,
    LLMGatewayConnectionNotServedError,
)
from oss.src.core.shared.dtos import Windowing
from oss.src.utils.context import AuthScope
from oss.src.utils.logging import get_module_logger


log = get_module_logger(__name__)


def _custom_upstream_names(allowlist: List[str]) -> Dict[str, str]:
    """Each Agenta spelling of a custom endpoint's models, mapped to the upstream's own id.

    The registrar writes the allowlist as one qualified key `<provider_slug>/<kind>/<slug>`
    per saved model slug, then the slugs (`custom_provider_model_allowlist`). The row keeps
    no record of which entry is which, and neither half can be told apart by its shape: a
    provider's own id may hold any number of slashes (`accounts/fireworks/routers/<name>`),
    and so may a provider name. So the shared `<provider_slug>/<kind>` envelope is recovered
    from the structure instead: it is the one prefix that splits the allowlist exactly into
    keys and the slugs they name. Anything else, or more than one such prefix, maps nothing,
    and the model then relays as the caller spelled it.

    The deployment-prefixed `<kind>/<slug>` spelling maps too, as the SDK's direct path
    accepts it (`selected_model_id`). A slug never maps, so mapping twice changes nothing.
    """
    entries = set(allowlist)
    candidates = {
        entry[: -len(slug) - 1]
        for entry in entries
        for slug in entries
        if entry != slug and entry.endswith(f"/{slug}")
    }

    envelopes = []
    for prefix in candidates:
        keys = {
            entry
            for entry in entries
            if entry.startswith(f"{prefix}/") and entry[len(prefix) + 1 :] in entries
        }
        slugs = {key[len(prefix) + 1 :] for key in keys}
        if len(keys) == len(slugs) and keys | slugs == entries and not keys & slugs:
            envelopes.append((prefix, slugs))
    if len(envelopes) != 1:
        return {}

    prefix, slugs = envelopes[0]
    names = {f"{prefix}/{slug}": slug for slug in slugs}
    kind = prefix.rsplit("/", 1)[-1]
    for slug in slugs:
        deployment_spelling = f"{kind}/{slug}"
        if deployment_spelling not in entries:
            names[deployment_spelling] = slug
    return names


def _retired_starter_credits_model(
    *, namespace: GatewayEndpointNamespace, name: str, model: str
) -> Optional[str]:
    """The `builtin/agenta` model that replaces a retired starter-credits model, or None.

    Applies only after the custom lookup missed, and the caller also checks that the vault
    holds no connection under the slug: the transfer job deleted the seeded connection, so
    a saved agent still naming it would fail. Only the funded model ids map, and only where
    this deployment serves `builtin/agenta`; anything else keeps the not-found error. The call then runs on the platform's account,
    so the wallet admits and charges it like any other built-in call.
    """
    if namespace != GatewayEndpointNamespace.CUSTOM:
        return None
    if name != RETIRED_STARTER_CREDITS_SLUG:
        return None
    if builtin_llm_endpoint(provider_key=AGENTA_PROVIDER) is None:
        return None
    return RETIRED_STARTER_CREDITS_MODEL_ALIASES.get(model)


@dataclass
class _ResolvedLlmTarget:
    """A resolved endpoint and its namespace."""

    namespace: GatewayEndpointNamespace
    name: str
    provider_key: Optional[str]
    deployment_kind: LLMDeploymentKind
    models: LLMModelFilter
    route_data: LLMEndpointRoute
    settings: LLMEndpointSettings
    endpoint_id: Optional[UUID] = None
    secret_id: Optional[UUID] = None
    is_active: bool = True
    # Whose row `secret_id` names (M5). An organization row is pinned as an organization
    # reference, so it is answered only while it is available to the project.
    secret_owner_kind: SecretOwnerKind = SecretOwnerKind.PROJECT
    # An organization target carries the row it was built from (read from the project's
    # one cache entry), so the relay reads nothing more. In process only.
    resolved_secret: Optional[ResolvedSecret] = None
    # A saved row's bindings (`GatewaySecretBinding`), checked when its secret is sent.
    secret_bindings: Optional[GatewaySecretBindings] = None
    # The namespace whose model rules the target follows, when it differs from its own: an
    # organization `provider_key` follows `standard`, an organization `custom_provider`
    # follows `custom`.
    rules_namespace: Optional[GatewayEndpointNamespace] = None

    @property
    def model_rules(self) -> GatewayEndpointNamespace:
        return self.rules_namespace or self.namespace

    def target_path(self) -> str:
        return f"{self.namespace.value}/{self.name}"

    def as_policy_target(self, *, model: Optional[str] = None) -> GatewayTarget:
        return GatewayTarget(
            plane=GatewayPlane.LLM,
            namespace=self.namespace,
            name=self.name,
            provider=self.provider_key,
            endpoint_id=self.endpoint_id,
            model=model,
        )

    def secret_ref(self) -> Optional[SecretRef]:
        # A named secret wins over the provider scan, on every namespace. A standard
        # target carries one only when the caller named the connection by slug (OR53),
        # and the whole point of naming it is that the scan — first match for the
        # provider family — is not what the caller asked for.
        if self.secret_id is not None:
            return BoundSecretRef(
                secret_id=self.secret_id,
                owner_kind=self.secret_owner_kind,
                destination=bound_destination(
                    secret_id=self.secret_id,
                    url=self.route_data.base_url,
                    bindings=self.secret_bindings,
                ),
            )
        if self.namespace == GatewayEndpointNamespace.STANDARD:
            return ProviderKeyRef(provider_key=self.provider_key)
        # Custom endpoints without a secret require no secret resolution.
        return None

    def upstream_model(self, model: str) -> str:
        """The name the upstream knows a model by, for a model this endpoint allows.

        A custom endpoint's allowlist holds two spellings of each model
        (`custom_provider_model_allowlist`): Agenta's qualified key
        `<provider_slug>/<kind>/<model slug>` and the bare model slug. Only the bare slug
        means anything to the upstream, so a qualified key is mapped back to it here, the
        same strip the SDK's direct path does (`selected_model_id`). The id is never split
        on `/`; `_custom_upstream_names` says why and how the pairs are found instead.

        Every other namespace, and every model that is not a qualified key, is returned
        unchanged.
        """
        if (
            self.model_rules != GatewayEndpointNamespace.CUSTOM
            or not self.models.allowlist
        ):
            return model
        return _custom_upstream_names(self.models.allowlist).get(model, model)

    def route(self, context: LLMCallContext) -> LLMResolvedRoute:
        return LLMResolvedRoute(
            provider_key=self.provider_key,
            deployment_kind=self.deployment_kind,
            model=context.model,
            label=self.name,
            base_url=self.route_data.base_url,
            api_version=self.route_data.api_version,
            region=self.route_data.region,
            headers=self.route_data.headers,
            extras=self.route_data.extras,
            settings=self.settings,
        )


# How long the gateway keeps reading a platform-funded stream after its caller disconnected,
# to reach the usage on its last frame.
STREAM_DRAIN_AFTER_DISCONNECT_SECONDS = 120.0

# LiteLLM's router retry: 408, 409, 429 and any 5xx, at most twice, 0.5 s doubled up to 8 s
# plus jitter, or the provider's `Retry-After` when it asks for 60 s or less. The route's own
# timeout is not retried (LiteLLM's `TimeoutErrorRetries=0`); a streaming attempt cut by the
# route's `response_headers_timeout_seconds` is, at once, from the same retry budget.
UPSTREAM_MAX_RETRIES = 2
_RETRYABLE_STATUSES = frozenset({408, 409, 429})
_RETRY_BASE_DELAY_SECONDS = 0.5
_RETRY_MAX_DELAY_SECONDS = 8.0
_RETRY_JITTER_SECONDS = 0.75
_RETRY_AFTER_MAX_SECONDS = 60.0


def _retry_after_seconds(value: Optional[str]) -> Optional[float]:
    """A `Retry-After` header in seconds, from either of its two forms."""
    if not value:
        return None
    try:
        return float(value)
    except ValueError:
        pass
    try:
        when = parsedate_to_datetime(value)
    except (TypeError, ValueError):
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    return (when - datetime.now(timezone.utc)).total_seconds()


def _may_retry(retry: int, delay: float, deadline: Optional[float], now: float) -> bool:
    """Whether retry number `retry` may start after `delay` and still meet `deadline`."""
    return retry < UPSTREAM_MAX_RETRIES and (deadline is None or now + delay < deadline)


async def _read_to_end(body: AsyncIterator[bytes]) -> None:
    async for _ in body:
        pass


def _retry_delay(retry: int, retry_after: Optional[str]) -> float:
    """Seconds to wait before retry number `retry`, counted from zero."""
    asked = _retry_after_seconds(retry_after)
    if asked is not None and 0 < asked <= _RETRY_AFTER_MAX_SECONDS:
        return asked
    backoff = min(_RETRY_BASE_DELAY_SECONDS * 2**retry, _RETRY_MAX_DELAY_SECONDS)
    return backoff + random.uniform(0, _RETRY_JITTER_SECONDS)


_END = object()


class _UpstreamReader:
    """Reads an upstream body in a task of its own and hands its chunks over a queue.

    Cancelling the consumer, which is what a client disconnect does, does not reach the
    task, so the upstream is read to its end and the adapter fills the call's usage. The
    queue is bounded, so a slow consumer slows the read instead of buffering the response.
    Once the consumer has left, queued chunks are dropped and new ones discarded.
    """

    _BUFFERED_CHUNKS = 64

    def __init__(self, body: AsyncIterator[bytes]) -> None:
        self._queue: "asyncio.Queue[Any]" = asyncio.Queue(maxsize=self._BUFFERED_CHUNKS)
        self._abandoned = False
        self._task = asyncio.ensure_future(self._read(body))

    async def _read(self, body: AsyncIterator[bytes]) -> None:
        try:
            async for chunk in body:
                if not self._abandoned:
                    await self._queue.put(chunk)
        finally:
            # A connected consumer must see the end even when the last chunk filled the
            # queue; `finish` empties the queue on abandonment, which unblocks this put.
            if not self._abandoned:
                await self._queue.put(_END)

    async def chunks(self) -> AsyncIterator[bytes]:
        while True:
            chunk = await self._queue.get()
            if chunk is _END:
                break
            yield chunk
        # The read is over; this raises what the upstream raised, as a direct read would.
        await self._task

    async def finish(self, *, timeout: float) -> None:
        """Wait for the read to end, at most `timeout`, then stop it and wait for its
        cleanup. Never raises: a failed or overlong upstream is recorded with whatever
        usage it reached."""
        self._abandoned = True
        while not self._queue.empty():
            self._queue.get_nowait()  # frees a reader blocked on a full queue
        try:
            await asyncio.wait_for(asyncio.shield(self._task), timeout=timeout)
        except Exception:  # pylint: disable=broad-except
            pass
        if not self._task.done():
            self._task.cancel()
        try:
            await self._task
        except (Exception, asyncio.CancelledError):  # pylint: disable=broad-except
            # Its outcome is read here, so asyncio does not log it as unhandled; the
            # caller already received any error the read raised while it was reading.
            pass


async def _replay_body(payload: bytes) -> AsyncIterator[bytes]:
    """An already-consumed body, handed back as the iterator the caller expects."""
    yield payload


def _json_object(body: bytes) -> Dict[str, Any]:
    """The request body as a JSON object, or an empty one when it is not readable as such."""
    try:
        payload = json.loads(body) if body else {}
    except (json.JSONDecodeError, TypeError):
        return {}
    return payload if isinstance(payload, dict) else {}


def _parse_call_context(body: bytes, protocol: LLMProtocol) -> LLMCallContext:
    """Extract model and streaming fields without coupling the core to the API layer."""
    payload = _json_object(body)
    model = payload.get("model")
    if not model:
        raise ValueError("request body names no model")
    return LLMCallContext(
        model=model, stream=bool(payload.get("stream", False)), protocol=protocol
    )


# OpenRouter's fallback array: model ids tried in order when the primary fails. The gateway
# understands it, so every entry is measured against the allowlist exactly as `model` is.
_FALLBACK_MODELS_FIELD = "models"

# Routing extensions whose effect on model selection the allowlist cannot evaluate. Each
# one decides which model or which upstream actually serves the call, and forwarding one
# means forwarding a routing decision nobody checked (OR44). Aliases and fallbacks are
# deliberately outside this increment (`models.md`), so refusing costs no supported feature
# — and refusing, rather than ignoring, is what stops the next such field a provider ships
# from silently reopening the allowlist.
_UNSUPPORTED_ROUTING_FIELDS: Tuple[str, ...] = (
    "route",  # OpenRouter's legacy `"route": "fallback"` auto-router
    "provider",  # OpenRouter provider preferences: order / only / ignore / allow_fallbacks
    "preset",  # OpenRouter preset: a stored model-and-provider routing configuration
    "fallbacks",  # proxy-style fallback lists (LiteLLM and the gateways modelled on it)
)


# Fields that turn on what a provider bills beyond the reported tokens. A `builtin` call is
# charged from its tokens alone, so these are refused there (`_check_builtin_capabilities`).
_UNPRICED_BUILTIN_FIELDS: Tuple[str, ...] = (
    "web_search_options",  # OpenAI's web search; Vertex maps it to Google Search grounding
    "extra_body",  # Vertex's `google` extensions, cached content and grounding among them
)


# The request field each protocol spells its output-token maximum with (specs-wp23.md §2).
# EVERY alias is checked, and the FIRST is the one the gateway writes when a request names
# none of them: `max_tokens` is the spelling every OpenAI-compatible upstream in the
# catalogue understands, so writing `max_completion_tokens` instead would leave the ceiling
# quietly unenforced on most of them.
_CEILING_FIELDS: Dict[LLMProtocol, Tuple[str, ...]] = {
    LLMProtocol.CHAT_COMPLETIONS: ("max_tokens", "max_completion_tokens"),
    LLMProtocol.RESPONSES: ("max_output_tokens",),
    LLMProtocol.MESSAGES: ("max_tokens",),
}


# What a native Gemini request may carry on the built-in endpoint. An allowlist, because the
# native request has many fields that pick another model or a feature priced beyond the tokens
# (`generationConfig.routingConfig`, `modelConfig`, `responseModalities`, `speechConfig`,
# hosted tools, `cachedContent`, ...). Exact camelCase keys, so snake_case aliases are refused.
_GEMINI_REQUEST_FIELDS = frozenset(
    {
        "contents",
        "systemInstruction",
        "tools",
        "toolConfig",
        "generationConfig",
        "safetySettings",
    }
)
_GEMINI_GENERATION_FIELDS = frozenset(
    {
        "temperature",
        "topP",
        "topK",
        "maxOutputTokens",
        "stopSequences",
        "seed",
        "presencePenalty",
        "frequencyPenalty",
        "responseMimeType",
        "responseSchema",
        "responseJsonSchema",
        "thinkingConfig",
        "candidateCount",
    }
)
# Each protocol object's fields, checked at every depth a part can appear. `fileData` is not a
# part field: Vertex would fetch the URL it names on the platform's account. Opaque values
# (function arguments, function responses, JSON schemas) are not walked.
_GEMINI_PART_FIELDS = frozenset(
    {
        "text",
        "inlineData",
        "functionCall",
        "functionResponse",
        "thought",
        "thoughtSignature",
    }
)
_GEMINI_CONTENT_FIELDS = frozenset({"role", "parts"})
_GEMINI_INLINE_DATA_FIELDS = frozenset({"mimeType", "data", "displayName"})
_GEMINI_FUNCTION_CALL_FIELDS = frozenset({"id", "name", "args"})
_GEMINI_FUNCTION_RESPONSE_FIELDS = frozenset({"id", "name", "response", "parts"})
_GEMINI_DECLARATION_FIELDS = frozenset(
    {
        "name",
        "description",
        "parameters",
        "parametersJsonSchema",
        "response",
        "responseJsonSchema",
    }
)
_GEMINI_THINKING_FIELDS = frozenset(
    {"thinkingLevel", "thinkingBudget", "includeThoughts"}
)
_GEMINI_FUNCTION_CALLING_FIELDS = frozenset({"mode", "allowedFunctionNames"})
_GEMINI_SAFETY_FIELDS = frozenset({"category", "threshold", "method"})


def _unknown(value: Any, allowed: frozenset, path: str) -> Optional[str]:
    """The path of the first field of `value` outside `allowed`, or `path` itself when `value`
    is not an object; None when every field is allowed."""
    if not isinstance(value, dict):
        return path
    for key in value:
        if key not in allowed:
            return f"{path}.{key}"
    return None


def _list_refusal(items: Any, path: str, check) -> Optional[str]:
    """The first refusal among a list's items, or `path` when it is not a list."""
    if not isinstance(items, list):
        return path
    for item in items:
        refused = check(item, path)
        if refused:
            return refused
    return None


def _part_refusal(part: Any, path: str) -> Optional[str]:
    refused = _unknown(part, _GEMINI_PART_FIELDS, path)
    if refused:
        return refused
    for field, allowed in (
        ("inlineData", _GEMINI_INLINE_DATA_FIELDS),
        ("functionCall", _GEMINI_FUNCTION_CALL_FIELDS),
        ("functionResponse", _GEMINI_FUNCTION_RESPONSE_FIELDS),
    ):
        if field in part:
            refused = _unknown(part[field], allowed, f"{path}.{field}")
            if refused:
                return refused
    # A function response can carry parts of its own, `fileData` among them.
    nested = (part.get("functionResponse") or {}).get("parts")
    if nested is not None:
        return _list_refusal(nested, f"{path}.functionResponse.parts", _part_refusal)
    return None


def _content_refusal(content: Any, path: str) -> Optional[str]:
    refused = _unknown(content, _GEMINI_CONTENT_FIELDS, path)
    if refused or content.get("parts") is None:
        return refused
    return _list_refusal(content["parts"], f"{path}.parts", _part_refusal)


def _tool_refusal(tool: Any, path: str) -> Optional[str]:
    if not isinstance(tool, dict) or set(tool) != {"functionDeclarations"}:
        return path
    return _list_refusal(
        tool["functionDeclarations"],
        f"{path}.functionDeclarations",
        lambda declaration, at: _unknown(declaration, _GEMINI_DECLARATION_FIELDS, at),
    )


def _gemini_refusal(payload: Dict[str, Any]) -> Optional[str]:
    """The first field of a native Gemini request the built-in endpoint does not serve, as a
    dotted path, or None when every field is one it serves."""
    refused = _unknown(payload, _GEMINI_REQUEST_FIELDS, "")
    if refused:
        return refused.lstrip(".")

    contents = payload.get("contents")
    if contents is not None:
        refused = _list_refusal(contents, "contents", _content_refusal)
        if refused:
            return refused

    instruction = payload.get("systemInstruction")
    if instruction is not None:
        refused = _content_refusal(instruction, "systemInstruction")
        if refused:
            return refused

    tools = payload.get("tools")
    if tools is not None:
        refused = _list_refusal(tools, "tools", _tool_refusal)
        if refused:
            return refused

    safety = payload.get("safetySettings")
    if safety is not None:
        refused = _list_refusal(
            safety,
            "safetySettings",
            lambda setting, at: _unknown(setting, _GEMINI_SAFETY_FIELDS, at),
        )
        if refused:
            return refused

    tool_config = payload.get("toolConfig")
    if tool_config is not None:
        refused = _unknown(
            tool_config, frozenset({"functionCallingConfig"}), "toolConfig"
        )
        if refused:
            return refused
        calling = tool_config.get("functionCallingConfig")
        if calling is not None:
            refused = _unknown(
                calling,
                _GEMINI_FUNCTION_CALLING_FIELDS,
                "toolConfig.functionCallingConfig",
            )
            if refused:
                return refused

    config = payload.get("generationConfig")
    if config is not None:
        refused = _unknown(config, _GEMINI_GENERATION_FIELDS, "generationConfig")
        if refused:
            return refused
        if config.get("candidateCount") not in (None, 1):
            return "generationConfig.candidateCount"
        thinking = config.get("thinkingConfig")
        if thinking is not None:
            refused = _unknown(
                thinking, _GEMINI_THINKING_FIELDS, "generationConfig.thinkingConfig"
            )
            if refused:
                return refused
    return None


def _requested_max_output_tokens(value: Any) -> Optional[float]:
    """One alias's value as a token count, or None when it names no usable maximum.

    `bool` is excluded on purpose: `isinstance(True, int)` is True in Python, and `true` is
    not a token count. A numeric string is read as the number it spells, so a client sending
    `"999999"` is measured rather than waved through for being the wrong type.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        number: float = value
    elif isinstance(value, str):
        try:
            number = float(value)
        except ValueError:
            return None
    else:
        return None
    return number if number > 0 else None


def _person_fix(exc: Exception, code: str) -> Optional[Dict[str, str]]:
    """`{code, message}` for a refusal that wrote its fix for the person, else None."""
    fix = getattr(exc, "person_fix", None)
    return {"code": code, "message": fix} if fix else None


def _same_derived_address(current: LLMEndpoint, edit: LLMEndpointEdit) -> bool:
    """Whether an edit keeps the fields that pick the host of a route without a base_url:
    the provider, the region and the Vertex project. An omitted provider_key keeps the
    stored one; every other route field is a full overwrite. A stored row with neither a
    provider nor a base_url names no address, so nothing in it is kept."""
    if edit.provider_key not in (None, current.provider_key):
        return False
    route, stored = edit.data.route, current.data.route
    if route.base_url:
        return True
    if current.provider_key is None:
        return False
    return route.region == stored.region and (route.extras or {}).get(
        "vertex_project"
    ) == (stored.extras or {}).get("vertex_project")


class LLMGatewayService:
    def __init__(
        self,
        *,
        llm_endpoints_dao: LLMEndpointsDAOInterface,
        policy: GatewayPolicyService,
        resolver: SecretsResolverInterface,
        upstream_registry: LLMUpstreamRegistry,
    ) -> None:
        self.llm_endpoints_dao = llm_endpoints_dao
        self.policy = policy
        self.resolver = resolver
        self.upstream_registry = upstream_registry

    # --- management: thin over the DAO, plus the generated merge ------------ #

    async def create_endpoint(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        scope: AuthScope,
        can_view_secrets: bool,
        #
        endpoint: LLMEndpointCreate,
    ) -> Optional[LLMEndpoint]:
        # A new row has no stored value a mask could stand for, so a mask is refused.
        endpoint = restore_data_header_values(endpoint, stored=None)
        bindings = await check_secret_destinations(
            resolver=self.resolver,
            scope=scope,
            can_view_secrets=can_view_secrets,
            wanted=[(endpoint.secret_id, endpoint.data.route.base_url)],
        )
        endpoint = endpoint.model_copy(
            update={
                "data": endpoint.data.model_copy(
                    update={"secret_bindings": bindings or None}
                )
            }
        )
        return await self.llm_endpoints_dao.create_endpoint(
            project_id=project_id, user_id=user_id, endpoint=endpoint
        )

    async def fetch_endpoint(
        self,
        *,
        project_id: UUID,
        #
        endpoint_id: UUID,
    ) -> Optional[LLMEndpoint]:
        return await self.llm_endpoints_dao.fetch_endpoint(
            project_id=project_id, endpoint_id=endpoint_id
        )

    async def edit_endpoint(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        scope: AuthScope,
        can_view_secrets: bool,
        #
        endpoint: LLMEndpointEdit,
    ) -> Optional[LLMEndpoint]:
        current = await self.llm_endpoints_dao.fetch_endpoint(
            project_id=project_id, endpoint_id=endpoint.id
        )
        if current is None:
            return None
        # Reads mask `route.headers`; a form sends the masks back to keep the values.
        # With no `base_url`, the provider, the region and the Vertex project choose the
        # host, so a kept value is bound to them too: a change of one refuses the masks.
        same_address = _same_derived_address(current, endpoint)
        endpoint = restore_data_header_values(
            endpoint, stored=current if same_address else None
        )
        bindings = await check_secret_destinations(
            resolver=self.resolver,
            scope=scope,
            can_view_secrets=can_view_secrets,
            wanted=[(endpoint.secret_id, endpoint.data.route.base_url)],
            kept=(
                kept_destinations(
                    [(current.secret_id, current.data.route.base_url)],
                    current.data.secret_bindings,
                )
                if same_address
                else []
            ),
        )
        # Write the provider that was checked, not the one stored at write time.
        endpoint = endpoint.model_copy(
            update={
                "provider_key": endpoint.provider_key or current.provider_key,
                "data": endpoint.data.model_copy(
                    update={"secret_bindings": bindings or None}
                ),
            }
        )
        return await self.llm_endpoints_dao.edit_endpoint(
            project_id=project_id, user_id=user_id, endpoint=endpoint
        )

    async def delete_endpoint(
        self,
        *,
        project_id: UUID,
        #
        endpoint_id: UUID,
    ) -> bool:
        return await self.llm_endpoints_dao.delete_endpoint(
            project_id=project_id, endpoint_id=endpoint_id
        )

    async def query_endpoints(
        self,
        *,
        project_id: UUID,
        #
        endpoint: Optional[LLMEndpointQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[LLMEndpoint]:
        return await self.llm_endpoints_dao.query_endpoints(
            project_id=project_id, endpoint=endpoint, windowing=windowing
        )

    async def list_endpoints(self, *, scope: AuthScope) -> List[LLMEndpoint]:
        """List generated standard and builtin endpoints and persisted custom endpoints.

        A builtin endpoint is listed only where this deployment serves it (its credential
        is configured, or, for the mock, the development switch is on); that is what lets an
        agent picker offer a platform-funded model.

        Takes the scope rather than a bare project_id (R14): existence is a per-owner fact
        the moment user-owned secrets ship, and fabricating an AuthScope to satisfy the port
        put a nil UUID where a user identity goes."""
        project_id = scope.project_id
        provider_keys = await self.resolver.available_provider_keys(scope=scope)

        generated = [
            endpoint
            for endpoint in standard_llm_endpoints()
            if endpoint.provider_key in provider_keys
        ]
        builtin = [
            endpoint
            for provider_key in BUILTIN_LLM_PROVIDERS
            if (endpoint := builtin_llm_endpoint(provider_key=provider_key)) is not None
        ]
        custom = await self.llm_endpoints_dao.query_endpoints(project_id=project_id)
        return generated + builtin + custom

    async def resolve_agent_connection(
        self,
        *,
        scope: AuthScope,
        model: str,
        provider_key: Optional[str],
        connection_slug: Optional[str],
        connection_namespace: Optional[GatewayEndpointNamespace] = None,
        connection_scope: SecretOwnerKind = SecretOwnerKind.PROJECT,
    ) -> LLMGatewayConnectionResolution:
        """Resolve an agent connection to public gateway route metadata.

        Both refusals here are typed rather than bare `ValueError`s: this is the seam every
        resolve request passes through, and a bare raise reached the caller as a generic 500
        with nothing to act on. `LLMGatewayConnectionResolution.provider_key` stays a required
        field, so the invariant no construction path can dodge is still enforced underneath.
        """
        target, model = await self._agent_connection_target(
            scope=scope,
            model=model,
            provider_key=provider_key,
            connection_slug=connection_slug,
            connection_namespace=connection_namespace,
            connection_scope=connection_scope,
        )
        if target.deployment_kind == LLMDeploymentKind.BEDROCK and (
            # The upstream id, not the qualified key: a connection slug may itself
            # contain "anthropic.claude".
            "anthropic.claude" not in target.upstream_model(model)
            or not bedrock_route_known(
                base_url=target.route_data.base_url, region=target.route_data.region
            )
            or not bedrock_api_key(await self._agent_target_secret(scope, target))
        ):
            raise LLMGatewayConnectionNotServedError()
        self._check_active(target=target)
        self._check_agent_model(target=target, model=model)
        resolved_provider = target.provider_key or provider_key
        if not resolved_provider:
            raise LLMEndpointProviderMissingError(
                namespace=target.namespace, name=target.name
            )
        deployment_kind = target.deployment_kind
        protocol: Optional[LLMProtocol] = None
        if deployment_kind == LLMDeploymentKind.MOCK:
            resolved_provider = "anthropic" if model.startswith("claude-") else "openai"
        elif target.namespace == GatewayEndpointNamespace.BUILTIN:
            # A real `builtin` endpoint answers the harness on one OpenAI-compatible
            # chat-completions surface, whatever upstream serves it behind the gateway. The
            # harness drives that surface as it drives any OpenAI-compatible custom route.
            # The Vertex-backed one also serves Gemini's native protocol, which a harness that
            # knows `protocol` speaks instead (`docs/design/gemini-native-door`).
            if deployment_kind == LLMDeploymentKind.VERTEX:
                protocol = LLMProtocol.GEMINI
            resolved_provider = "openai"
            deployment_kind = LLMDeploymentKind.CUSTOM
        elif deployment_kind == LLMDeploymentKind.BEDROCK:
            # The gateway relays Claude to Bedrock's Anthropic Messages route. The endpoint
            # row's provider is the OpenAI default the registrar gives a connection that
            # states no protocol, which Claude Code refuses and which Pi would drive with the
            # wrong client.
            resolved_provider = "anthropic"
        elif (
            deployment_kind == LLMDeploymentKind.VERTEX
            and resolved_provider == "openai"
        ):
            # The same for a Vertex endpoint that speaks OpenAI's shape: the gateway relays it to
            # Vertex's OpenAI-compatible endpoint and mints the Google token itself, so the
            # harness sees a custom route and never a Vertex credential. An Anthropic-shaped
            # Vertex endpoint keeps its deployment: Claude drives Vertex natively.
            deployment_kind = LLMDeploymentKind.CUSTOM
        return LLMGatewayConnectionResolution(
            namespace=target.namespace,
            name=target.name,
            provider_key=resolved_provider,
            deployment_kind=deployment_kind,
            # The harness sends this id to the gateway, and the gateway relays it to the
            # upstream, so it must be the upstream's own name for the model.
            model=target.upstream_model(model),
            protocol=protocol,
            custom_provider=(
                target.resolved_secret.secret.kind == SecretKind.CUSTOM_PROVIDER
                if target.namespace == GatewayEndpointNamespace.ORGANIZATION
                and target.resolved_secret is not None
                else None
            ),
        )

    async def _agent_target_secret(
        self, scope: AuthScope, target: _ResolvedLlmTarget
    ) -> Optional[ResolvedSecret]:
        if target.resolved_secret is not None:
            return target.resolved_secret
        ref = target.secret_ref()
        return await self.resolver.resolve(scope=scope, ref=ref) if ref else None

    async def _agent_connection_target(
        self,
        *,
        scope: AuthScope,
        model: str,
        provider_key: Optional[str],
        connection_slug: Optional[str],
        connection_namespace: Optional[GatewayEndpointNamespace],
        connection_scope: SecretOwnerKind,
    ) -> Tuple[_ResolvedLlmTarget, str]:
        """The target an agent connection names, and the model it runs there.

        The model changes only for a retired starter-credits model, which resolves to the
        built-in model."""
        if (
            connection_scope == SecretOwnerKind.ORGANIZATION
            or connection_namespace == GatewayEndpointNamespace.ORGANIZATION
        ):
            # An organization connection is used only when the agent named it (M5).
            if connection_scope != SecretOwnerKind.ORGANIZATION or not connection_slug:
                raise LLMOrganizationConnectionSlugRequiredError()
            if connection_namespace not in (
                None,
                GatewayEndpointNamespace.ORGANIZATION,
            ):
                raise LLMOrganizationConnectionSlugRequiredError()
            namespace = GatewayEndpointNamespace.ORGANIZATION
            name = connection_slug
        elif connection_slug and connection_namespace:
            namespace = connection_namespace
            name = connection_slug
        elif connection_slug:
            namespace = None
            name = connection_slug
        elif provider_key:
            namespace, name = await self._unnamed_connection_route(
                scope=scope, provider_key=provider_key, model=model
            )
        else:
            raise LLMConnectionProviderRequiredError()

        try:
            if namespace is None:
                # A bare slug: one pass over the namespaces in today's order.
                namespace = GatewayEndpointNamespace.CUSTOM
                target = await self._resolve_slug_target(scope=scope, slug=name)
            else:
                target = await self._resolve_target(
                    scope=scope, namespace=namespace, name=name
                )
        except LLMEndpointNotFoundError as exc:
            builtin_model = _retired_starter_credits_model(
                namespace=namespace, name=name, model=model
            )
            # The endpoint row alone does not prove the connection is gone: a user's own
            # connection under this slug, or one whose registration failed, keeps failing
            # rather than moving to the platform's account.
            in_vault = await self.resolver.has_connection(scope=scope, slug=name)
            if builtin_model is None or in_vault:
                # A provider the vault holds with no gateway record: saving it in Settings
                # writes the record. A slug the vault does not hold keeps the plain miss.
                if namespace == GatewayEndpointNamespace.CUSTOM and in_vault:
                    raise LLMCustomProviderNotRegisteredError(name=name) from exc
                raise
            log.info(
                "[gateways] retired starter-credits model resolved to the built-in model",
                project_id=str(scope.project_id),
                saved_model=model,
                builtin_model=builtin_model,
            )
            target = await self._resolve_target(
                scope=scope,
                namespace=GatewayEndpointNamespace.BUILTIN,
                name=AGENTA_PROVIDER,
            )
            model = builtin_model
        return target, model

    async def _unnamed_connection_route(
        self, *, scope: AuthScope, provider_key: str, model: str
    ) -> Tuple[GatewayEndpointNamespace, str]:
        """The route to the connection the direct route would choose for an agent that
        names none (`unnamed_connection`), so the same account pays on both routes.

        A chosen row with its own slug is pinned by it: a provider key as `standard/<slug>`,
        a custom provider as its endpoint `custom/<slug>`. Any other row is reached through
        `standard/<provider>` only when that route's scan reads the same row; otherwise no
        route reaches it, and the resolve refuses rather than bill another account."""
        try:
            chosen = await self.resolver.unnamed_connection(
                scope=scope, provider_key=provider_key, model=model
            )
        except AmbiguousConnectionError as error:
            raise LLMAmbiguousConnectionError(
                provider=error.provider, candidates=error.candidates
            ) from None
        if chosen is None:
            return GatewayEndpointNamespace.STANDARD, provider_key
        if chosen.slug and chosen.kind == SecretKind.CUSTOM_PROVIDER:
            return GatewayEndpointNamespace.CUSTOM, chosen.slug
        # A slug that is itself a provider name addresses that provider's scan instead.
        if chosen.slug and standard_llm_endpoint(provider_key=chosen.slug) is None:
            return GatewayEndpointNamespace.STANDARD, chosen.slug
        try:
            scanned = await self.resolver.resolve(
                scope=scope, ref=ProviderKeyRef(provider_key=provider_key)
            )
        except SecretNotFoundError:
            scanned = None
        if scanned is not None and scanned.secret.id == chosen.id:
            return GatewayEndpointNamespace.STANDARD, provider_key
        raise LLMConnectionNotRoutableError(provider=provider_key, slug=chosen.slug)

    @staticmethod
    def _check_agent_model(*, target: _ResolvedLlmTarget, model: str) -> None:
        """Refuse a model the target's own allowlist does not offer. A standard provider
        key spends the caller's key and leaves the model to the provider (see
        `_check_allowlist`), so it is never refused here."""
        if target.model_rules == GatewayEndpointNamespace.STANDARD:
            return
        # The relay checks the name the harness sends, which is the upstream's own name.
        if not target.models.allows(target.upstream_model(model)):
            raise LLMAgentModelNotAvailableError(
                model=model, namespace=target.namespace, name=target.name
            )

    async def agent_connection_requirement(
        self,
        *,
        scope: AuthScope,
        model: str,
        provider_key: Optional[str],
        connection_slug: Optional[str],
        connection_namespace: Optional[GatewayEndpointNamespace] = None,
        connection_scope: SecretOwnerKind = SecretOwnerKind.PROJECT,
    ) -> Tuple[
        Optional[Tuple[str, str, Optional[Dict[str, str]]]],
        Optional[LLMGatewayConnectionResolution],
    ]:
        """What an agent's model connection needs, as `(kind, reason, detail)`, and the
        resolution when it needs nothing. `detail` is `{code, message}` when the refusal
        wrote its fix for the person, else None.

        The run's own resolve, so the check reads the connection exactly as the run does:
        the same target, the same active flag, the same model allowlist. One more rule the
        resolve does not apply: a connection with no slug needs a project key for its
        provider (a built-in provider needs none)."""
        try:
            resolution = await self.resolve_agent_connection(
                scope=scope,
                model=model,
                provider_key=provider_key,
                connection_slug=connection_slug,
                connection_namespace=connection_namespace,
                connection_scope=connection_scope,
            )
        except (LLMEndpointNotFoundError, LLMNamedConnectionNotFoundError) as exc:
            return (
                "model_key",
                "not_found",
                _person_fix(exc, "endpoint_not_found"),
            ), None
        except GatewayEndpointInactiveError:
            return ("model_key", "turned_off", None), None
        except LLMAgentModelNotAvailableError as exc:
            return (
                "model",
                "not_available",
                _person_fix(exc, "model_not_available"),
            ), None
        except (LLMAmbiguousConnectionError, LLMConnectionNotRoutableError):
            # The agent must name a connection: none is chosen, or the chosen one has no
            # route of its own.
            return ("model_key", "not_chosen", None), None
        except GatewaysError:
            # A refusal that is not a missing item (a malformed or unserved connection):
            # the run reports it on its own.
            return None, None
        if (
            not connection_slug
            and provider_key
            and resolution.namespace == GatewayEndpointNamespace.STANDARD
            and provider_key
            not in await self.resolver.available_provider_keys(scope=scope)
        ):
            return ("model_key", "not_chosen", None), None
        return None, resolution

    # Data plane

    async def list_models(
        self,
        *,
        scope: AuthScope,
        namespace: GatewayEndpointNamespace,
        name: str,
    ) -> List[str]:
        """Backs `GET /v1/models` (R3): the allowlist itself, per endpoint. No secret
        resolved, no upstream called."""
        target = await self._resolve_target(scope=scope, namespace=namespace, name=name)
        self._check_active(target=target)

        decision = await self.policy.authorize(
            scope=scope,
            permission=Permission.USE_LLM_ENDPOINTS,
            target=target.as_policy_target(),
        )
        if not decision.allowed:
            await self.policy.record(
                scope=scope,
                target=target.as_policy_target(),
                decision=decision,
                outcome=GatewayOutcome(status_code=403),
            )
            raise PolicyDeniedError(
                permission=Permission.USE_LLM_ENDPOINTS, target=target.target_path()
            )

        return target.models.enumerate()

    async def relay_chat_completion(
        self,
        *,
        scope: AuthScope,
        namespace: GatewayEndpointNamespace,
        name: str,
        #
        body: bytes,
        headers: Dict[str, str],
        protocol: LLMProtocol = LLMProtocol.CHAT_COMPLETIONS,
        run_id: Optional[str] = None,
        run_labels: Optional[Dict[str, str]] = None,
        context: Optional[LLMCallContext] = None,
    ) -> LLMRelayResult:
        """Relay one request for the specified protocol.

        A protocol that names the model outside its body (Gemini's native door carries it in
        the URL) passes the `context` the door built; every other protocol's is read from the
        body.
        """
        target = await self._resolve_target(scope=scope, namespace=namespace, name=name)
        self._check_active(target=target)
        if context is None:
            context = _parse_call_context(body, protocol)
        payload = _json_object(body)

        # Allowlist and ceiling before secret (§8): a refused model must not cost a
        # vault read, and the refusal reason must be the allowlist, never a coincidental
        # secret gap.
        self._check_allowlist(target=target, context=context, payload=payload)
        self._check_builtin_capabilities(
            target=target, payload=payload, protocol=context.protocol
        )
        body = self._enforce_ceilings(
            target=target, context=context, body=body, payload=payload
        )
        body = self._request_stream_usage(target=target, context=context, body=body)
        upstream_body, context = (
            # The native door's model is in the URL and the body names none to rename.
            (body, context)
            if context.protocol == LLMProtocol.GEMINI
            else self._upstream_model_names(target=target, context=context, body=body)
        )
        if upstream_body is not body:
            # The renamed spelling is measured too, so a model denied under one of its two
            # names is not reached through the other.
            self._check_allowlist(
                target=target, context=context, payload=_json_object(upstream_body)
            )
            body = upstream_body

        policy_target = target.as_policy_target(model=context.model)
        decision = await self.policy.authorize(
            scope=scope,
            permission=Permission.USE_LLM_ENDPOINTS,
            target=policy_target,
        )
        if not decision.allowed:
            # Denial recorded before the exception leaves — an audit trail that only
            # records successes answers "did every call get checked" wrongly.
            await self.policy.record(
                scope=scope,
                target=policy_target,
                decision=decision,
                outcome=GatewayOutcome(status_code=403),
                run_id=run_id,
            )
            raise PolicyDeniedError(
                permission=Permission.USE_LLM_ENDPOINTS, target=target.target_path()
            )

        # Spend admission, only where we pay: a `builtin` call runs on the platform's
        # account, while `standard` and `custom` spend the customer's own credential and
        # are never refused for our balance. After permission, so a caller who may not call
        # at all never has a balance consulted; before the secret and the dispatch, so a
        # refused call costs nothing.
        if target.namespace == GatewayEndpointNamespace.BUILTIN:
            # The session label names the agent turn a call belongs to; a turn the runner
            # admitted is served to its end (`WalletSpendAdmission`).
            admission = await self.policy.admit(
                scope=scope,
                target=policy_target,
                session_id=(run_labels or {}).get("session_id"),
            )
            if not admission.allowed:
                await self.policy.record(
                    scope=scope,
                    target=policy_target,
                    decision=PolicyDecision(
                        allowed=False,
                        permission=decision.permission,
                        reason="entitlement_denied",
                    ),
                    outcome=GatewayOutcome(status_code=403),
                    run_id=run_id,
                )
                if admission.reason and admission.message:
                    raise SpendRefusedError(
                        code=admission.reason,
                        message=admission.message,
                        target=target.target_path(),
                    )
                raise EntitlementDeniedError(
                    key="wallet_balance", target=target.target_path()
                )

        # A `builtin` endpoint authenticates with the platform's own credential, never one
        # from the project's vault.
        if target.namespace == GatewayEndpointNamespace.BUILTIN:
            secret = builtin_llm_secret(provider_key=target.name)
        elif target.resolved_secret is not None:
            # An organization connection: the target lookup already read the row.
            secret = target.resolved_secret
        else:
            ref = target.secret_ref()
            secret = (
                await self.resolver.resolve(scope=scope, ref=ref)
                if ref is not None
                else None
            )

        adapter = self.upstream_registry.get(
            select_upstream(target.provider_key, target.deployment_kind)
        )
        result = await self._relay_with_retries(
            adapter=adapter,
            target=target,
            secret=secret,
            context=context,
            body=body,
            headers=headers,
        )

        # Both paths record after the drain, never before: every adapter fills
        # `result.usage` while its body generator runs, so reading usage here would record
        # None on every call (§8). WHO does the draining is what differs, and it has to,
        # because only one of the two callers drains at all.
        if context.stream:
            # Starlette iterates a `StreamingResponse` to exhaustion, so the drain belongs
            # to the caller and the record rides its end.
            result.body = self._drain_and_record(
                body=result.body,
                scope=scope,
                target=policy_target,
                decision=decision,
                result=result,
                secret=secret,
                run_id=run_id,
                run_labels=run_labels,
            )
            return result

        # A non-streaming caller builds a plain `Response` from one chunk and stops, so
        # nothing ever advances the generator past its first yield. Deferring the record to
        # a `finally` that only runs when an abandoned generator is finalised put the whole
        # default path outside the audit trail: `policy.record` ran at garbage collection,
        # after the request, with `result.usage` still unset because the adapter assigns it
        # on the statement AFTER its yield (OR33). Drain here instead, while the call is
        # still the call.
        result.body = await self._drain_now_and_record(
            body=result.body,
            scope=scope,
            target=policy_target,
            decision=decision,
            result=result,
            secret=secret,
            run_id=run_id,
            run_labels=run_labels,
        )
        return result

    # --- internals ------------------------------------------------------------ #

    @staticmethod
    async def _relay_with_retries(
        *,
        adapter: LLMUpstreamInterface,
        target: _ResolvedLlmTarget,
        secret: Optional[ResolvedSecret],
        context: LLMCallContext,
        body: bytes,
        headers: Dict[str, str],
    ) -> LLMRelayResult:
        """Call the upstream, retrying its transient answers before any byte is relayed.

        The caller admitted the call once and records only the answer returned here, so a
        retried attempt is neither admitted again nor charged.
        """
        route = target.route(context)
        loop = asyncio.get_running_loop()
        # A route's `timeout_seconds` bounds the whole sequence, retries and their waits
        # included, so the caller's own deadline can be set above it.
        timeout = target.settings.timeout_seconds
        deadline = loop.time() + timeout if timeout is not None else None
        headers_limit = (
            target.settings.response_headers_timeout_seconds if context.stream else None
        )
        retry = 0
        while True:
            # Enforced here, not per adapter: `timeout_seconds` is a property of the
            # endpoint, and an adapter that forgets it would otherwise have no ceiling at
            # all. Streaming bounds time-to-first-byte — the proxy drains the body after
            # this returns, and a long legitimate stream is not a timeout.
            remaining = None if deadline is None else deadline - loop.time()
            stall_cut = headers_limit is not None and (
                remaining is None or headers_limit < remaining
            )
            try:
                result = await asyncio.wait_for(
                    adapter.relay_chat_completion(
                        route=route,
                        secret=secret,
                        #
                        context=context,
                        body=body,
                        headers=headers,
                    ),
                    timeout=headers_limit if stall_cut else remaining,
                )
            except asyncio.TimeoutError as e:
                # An attempt that sent nothing for `response_headers_timeout_seconds` is stalled,
                # not slow: sent again it usually answers in seconds. Cancelling it closes its
                # connection, and nothing of it reached the caller. The adapter learns the
                # count from the context and may vary the retried request.
                if not stall_cut or not _may_retry(retry, 0.0, deadline, loop.time()):
                    raise LLMUpstreamTimeoutError(
                        provider_key=target.provider_key
                    ) from e
                retry += 1
                context = context.model_copy(
                    update={"stalled_attempts": context.stalled_attempts + 1}
                )
                log.warning(
                    "[gateways] retrying a stalled LLM call",
                    target=target.target_path(),
                    model=context.model,
                    retry=retry,
                    response_headers_timeout_seconds=headers_limit,
                )
                continue
            status_code = result.status_code
            retry_after = result.headers.get("retry-after")
            delay = _retry_delay(retry, retry_after)
            # The relay adapter answers every upstream 5xx as a 502 result.
            retryable = status_code in _RETRYABLE_STATUSES or status_code >= 500
            if not retryable or not _may_retry(retry, delay, deadline, loop.time()):
                return result
            # Read to its end so the adapter closes the upstream response, within the
            # deadline: a body that trickles in must not hold the call past it.
            try:
                await asyncio.wait_for(
                    _read_to_end(result.body),
                    timeout=None if deadline is None else deadline - loop.time(),
                )
            except asyncio.TimeoutError as e:
                raise LLMUpstreamTimeoutError(provider_key=target.provider_key) from e
            # The read took time too: a wait that would now pass the deadline is not started.
            if deadline is not None and loop.time() + delay >= deadline:
                raise LLMUpstreamTimeoutError(provider_key=target.provider_key)

            retry += 1
            log.warning(
                "[gateways] retrying an LLM call",
                target=target.target_path(),
                model=context.model,
                status_code=status_code,
                retry=retry,
                delay_seconds=round(delay, 2),
            )
            await asyncio.sleep(delay)

    async def _resolve_slug_target(
        self, *, scope: AuthScope, slug: str
    ) -> _ResolvedLlmTarget:
        """The target a bare project `connection_slug` names (OR53), in one pass, in
        today's order.

        1. The project's custom endpoint row with that slug (one statement).
        2. A builtin provider of that name (no read).
        3. A provider family (`openai`), which leaves the credential to the provider scan
           (no read).
        4. A project `provider_key` connection with that slug (one read of the project's
           rows), pinned to it.
        5. Else a custom miss, `custom/<slug>`.

        An organization connection is never reached from here: an agent names one with
        scope `organization`, which resolves in its own namespace.
        """
        row = await self.llm_endpoints_dao.fetch_endpoint_by_slug(
            project_id=scope.project_id, slug=slug
        )
        if row is not None:
            return self._custom_target(name=slug, row=row)

        if builtin_llm_endpoint(provider_key=slug) is not None:
            return await self._resolve_target(
                scope=scope, namespace=GatewayEndpointNamespace.BUILTIN, name=slug
            )

        standard = await self._standard_connection(scope=scope, name=slug)
        if standard is not None:
            return self._standard_target(name=slug, standard=standard)

        raise LLMEndpointNotFoundError(
            namespace=GatewayEndpointNamespace.CUSTOM, name=slug
        )

    @staticmethod
    def _custom_target(*, name: str, row: LLMEndpoint) -> _ResolvedLlmTarget:
        return _ResolvedLlmTarget(
            namespace=GatewayEndpointNamespace.CUSTOM,
            name=row.slug or name,
            provider_key=row.provider_key,
            deployment_kind=row.deployment_kind,
            models=row.data.models,
            route_data=row.data.route,
            settings=row.data.settings,
            endpoint_id=row.id,
            secret_id=row.secret_id,
            secret_bindings=row.data.secret_bindings,
            is_active=row.flags.is_active,
        )

    async def _organization_target(
        self, *, scope: AuthScope, slug: str
    ) -> _ResolvedLlmTarget:
        """The target of the organization connection an agent named by slug (M5).

        Read from the project's one cache entry (the request memo makes a second read
        free): the organization row with that slug that is available to the project. A
        `provider_key` routes like a standard endpoint of its family; a `custom_provider`
        builds its target from the row, with no endpoint row. Either way the target is
        pinned to that row, and the relay uses the row it carries."""
        secret = await self.resolver.organization_connection(scope=scope, slug=slug)
        # A subscription login is not a gateway connection: it is named with mode
        # `self_managed`, and the gateway never routes it.
        if (
            secret is None
            or secret.id is None
            or secret.kind not in ORGANIZATION_GATEWAY_KINDS
        ):
            raise LLMNamedConnectionNotFoundError(
                scope=SecretOwnerKind.ORGANIZATION, slug=slug
            )
        resolved = ResolvedSecret(
            secret=secret, owner=secret.owner, origin=SecretOrigin.VAULT
        )

        if secret.kind == SecretKind.PROVIDER_KEY:
            family = getattr(secret.data, "kind", None)
            family = getattr(family, "value", family)
            endpoint = (
                standard_llm_endpoint(provider_key=str(family)) if family else None
            )
            rules = GatewayEndpointNamespace.STANDARD
        else:
            endpoint = map_custom_provider_secret_to_endpoint(secret)
            rules = GatewayEndpointNamespace.CUSTOM
        if endpoint is None:
            raise LLMNamedConnectionNotFoundError(
                scope=SecretOwnerKind.ORGANIZATION, slug=slug
            )
        if endpoint.deployment_kind not in LLM_GATEWAY_SERVED_DEPLOYMENT_KINDS:
            raise LLMGatewayConnectionNotServedError()
        return _ResolvedLlmTarget(
            namespace=GatewayEndpointNamespace.ORGANIZATION,
            name=slug,
            provider_key=endpoint.provider_key,
            deployment_kind=endpoint.deployment_kind,
            models=endpoint.data.models,
            route_data=endpoint.data.route,
            settings=endpoint.data.settings,
            secret_id=secret.id,
            secret_owner_kind=SecretOwnerKind.ORGANIZATION,
            resolved_secret=resolved,
            rules_namespace=rules,
        )

    @staticmethod
    def _standard_target(
        *, name: str, standard: Tuple[LLMEndpoint, Optional[UUID]]
    ) -> _ResolvedLlmTarget:
        endpoint, pinned = standard
        return _ResolvedLlmTarget(
            namespace=GatewayEndpointNamespace.STANDARD,
            name=name,
            provider_key=endpoint.provider_key,
            deployment_kind=endpoint.deployment_kind,
            models=endpoint.data.models,
            route_data=endpoint.data.route,
            settings=endpoint.data.settings,
            secret_id=pinned,
        )

    async def _standard_connection(
        self, *, scope: AuthScope, name: str
    ) -> Optional[Tuple[LLMEndpoint, Optional[UUID]]]:
        """The standard endpoint `name` addresses, with the secret it pins, or None.

        Two spellings reach the same generated endpoint, and the difference between them is
        the whole of OR53. A provider family (`openai`) leaves the credential to the
        provider scan, which is how every standard route has always resolved. The slug of a
        `provider_key` connection pins that connection's own secret instead, so a project
        holding two OpenAI keys can route through the one it named rather than whichever the
        scan returns first. A connection created before connections were slugged has no slug
        and is still addressed by its family, unchanged.
        """
        endpoint = standard_llm_endpoint(provider_key=name)
        if endpoint is not None:
            return endpoint, None

        connection = await self.resolver.provider_connection_by_slug(
            scope=scope, slug=name
        )
        if connection is None:
            return None

        endpoint = standard_llm_endpoint(provider_key=connection.provider_key)
        if endpoint is None:
            return None

        return endpoint, connection.secret_id

    async def _resolve_target(
        self, *, scope: AuthScope, namespace: GatewayEndpointNamespace, name: str
    ) -> _ResolvedLlmTarget:
        if namespace == GatewayEndpointNamespace.STANDARD:
            standard = await self._standard_connection(scope=scope, name=name)
            if standard is None:
                raise LLMEndpointNotFoundError(namespace=namespace, name=name)
            return self._standard_target(name=name, standard=standard)

        if namespace == GatewayEndpointNamespace.CUSTOM:
            row = await self.llm_endpoints_dao.fetch_endpoint_by_slug(
                project_id=scope.project_id, slug=name
            )
            if row is None:
                raise LLMEndpointNotFoundError(namespace=namespace, name=name)
            return self._custom_target(name=name, row=row)

        if namespace == GatewayEndpointNamespace.ORGANIZATION:
            return await self._organization_target(scope=scope, slug=name)

        if namespace == GatewayEndpointNamespace.BUILTIN:
            endpoint = builtin_llm_endpoint(provider_key=name)
            if endpoint is None:
                raise LLMEndpointNotFoundError(namespace=namespace, name=name)
            return _ResolvedLlmTarget(
                namespace=GatewayEndpointNamespace.BUILTIN,
                name=name,
                provider_key=endpoint.provider_key,
                deployment_kind=endpoint.deployment_kind,
                models=endpoint.data.models,
                route_data=endpoint.data.route,
                settings=endpoint.data.settings,
            )

        raise LLMEndpointNotFoundError(namespace=namespace, name=name)

    @staticmethod
    def _check_active(*, target: _ResolvedLlmTarget) -> None:
        if not target.is_active:
            raise GatewayEndpointInactiveError(target=target.target_path())

    def _check_allowlist(
        self,
        *,
        target: _ResolvedLlmTarget,
        context: LLMCallContext,
        payload: Dict[str, Any],
    ) -> None:
        """Measure every field that can select a model, not only the one named first.

        OR44: `model` was the whole check while the body travelled to the upstream
        unchanged, so `{"model": "gpt-4o", "models": ["forbidden-model"]}` passed an
        endpoint allowing only `gpt-4o` and the forbidden fallback ran on the primary's
        failure. Exact-string matching was never the weakness and is untouched here; the
        second field was.

        A `standard` endpoint's allowlist is the SDK catalogue, and the call spends the
        caller's own key, so the model is left to the provider to judge. Harnesses name
        models the catalogue does not list: Claude Code sends dated ids
        (`claude-haiku-4-5-20251001`), and authors type OpenRouter variants
        (`deepseek/deepseek-v4-flash:nitro`) and models newer than the catalogue.
        """
        for field in _UNSUPPORTED_ROUTING_FIELDS:
            # A JSON null names no routing, so only a field carrying a value is refused.
            if payload.get(field) is not None:
                raise LLMRoutingFieldNotAllowedError(
                    field=field, namespace=target.namespace, name=target.name
                )

        if target.model_rules == GatewayEndpointNamespace.STANDARD:
            return

        if not target.models.allows(context.model):
            raise LLMModelNotAllowedError(
                model=context.model, namespace=target.namespace, name=target.name
            )

        fallbacks = payload.get(_FALLBACK_MODELS_FIELD)
        if fallbacks is not None:
            if not isinstance(fallbacks, list) or not all(
                isinstance(entry, str) for entry in fallbacks
            ):
                raise LLMRoutingFieldNotAllowedError(
                    field=_FALLBACK_MODELS_FIELD,
                    namespace=target.namespace,
                    name=target.name,
                    reason="it must be a list of model ids for the allowlist to check it",
                )
            for fallback in fallbacks:
                if not target.models.allows(fallback):
                    raise LLMModelNotAllowedError(
                        model=fallback, namespace=target.namespace, name=target.name
                    )

    @staticmethod
    def _check_builtin_capabilities(
        *,
        target: _ResolvedLlmTarget,
        payload: Dict[str, Any],
        protocol: LLMProtocol = LLMProtocol.CHAT_COMPLETIONS,
    ) -> None:
        """Refuse what a `builtin` endpoint's provider bills beyond the reported tokens.

        Only function tools pass. A provider-side tool (Google Search grounding through
        `web_search_options` or a non-function `tools` entry) and the provider extension
        object `extra_body` are refused, so nothing runs on the platform's account that the
        rate card does not price. The native Gemini door is checked against an allowlist
        instead (`_gemini_refusal`).
        """
        if target.namespace != GatewayEndpointNamespace.BUILTIN:
            return
        if protocol == LLMProtocol.GEMINI:
            field = _gemini_refusal(payload)
            if field is not None:
                raise LLMCapabilityNotAllowedError(
                    field=field, namespace=target.namespace, name=target.name
                )
            return
        for field in _UNPRICED_BUILTIN_FIELDS:
            if payload.get(field) is not None:
                raise LLMCapabilityNotAllowedError(
                    field=field, namespace=target.namespace, name=target.name
                )
        tools = payload.get("tools")
        if tools is None:
            return
        if not isinstance(tools, list) or any(
            not isinstance(tool, dict) or tool.get("type") != "function"
            for tool in tools
        ):
            raise LLMCapabilityNotAllowedError(
                field="tools", namespace=target.namespace, name=target.name
            )

    def _enforce_ceilings(
        self,
        *,
        target: _ResolvedLlmTarget,
        context: LLMCallContext,
        body: bytes,
        payload: Dict[str, Any],
    ) -> bytes:
        """Refuse a request above the ceiling, and write the ceiling into one that names none.

        OR50: the parser returned the FIRST recognised alias, so `{"max_tokens": 1,
        "max_completion_tokens": 999999}` passed a ceiling of 10, and a request naming no
        maximum at all returned `None` and was waved through to inherit the upstream's own
        default. A ceiling a request can decline by omission is not a ceiling.

        The body is re-serialised only in that last case, and only on an endpoint that
        configured a ceiling; every other request still relays byte-for-byte (D34).
        """
        ceiling = target.settings.max_output_tokens
        # No endpoint behind the native Gemini door sets a ceiling: the built-in one does not,
        # and a Gemini provider key's generated endpoint has no settings.
        if ceiling is None or context.protocol == LLMProtocol.GEMINI:
            return body

        aliases = _CEILING_FIELDS[context.protocol]
        bounded = False
        for field in aliases:
            requested = _requested_max_output_tokens(payload.get(field))
            if requested is None:
                # Absent, null, or not a usable count. It names no maximum, so it cannot
                # satisfy the ceiling either: the write below covers it.
                continue
            if requested > ceiling:
                raise CeilingExceededError(
                    ceiling="max_output_tokens",
                    requested=requested,
                    allowed=ceiling,
                    target=target.target_path(),
                )
            bounded = True

        if bounded:
            return body

        # D25 forbids clamping a request that asked for more than the ceiling; this one
        # asked for nothing. Unusable spellings of the same alias are dropped rather than
        # left beside the value written, so the upstream cannot pick the other one.
        rewritten: Dict[str, Any] = {
            key: value for key, value in payload.items() if key not in aliases
        }
        rewritten[aliases[0]] = ceiling
        return json.dumps(rewritten).encode()

    @staticmethod
    def _upstream_model_names(
        *, target: _ResolvedLlmTarget, context: LLMCallContext, body: bytes
    ) -> Tuple[bytes, LLMCallContext]:
        """Name every model in the request the way the upstream knows it.

        After the allowlist check, which measures the spelling the caller sent. A caller may
        name a custom endpoint's model by Agenta's qualified key (the playground does, and so
        did the agent resolve), and relaying that key unchanged made the upstream answer 404
        "model not found". The fallback array is renamed the same way, since each entry is a
        model the upstream must serve. A request that names no qualified key relays unchanged.
        """
        payload = _json_object(body)
        changed = False

        model = target.upstream_model(context.model)
        if model != context.model:
            payload["model"] = model
            context = context.model_copy(update={"model": model})
            changed = True

        fallbacks = payload.get(_FALLBACK_MODELS_FIELD)
        if isinstance(fallbacks, list):
            renamed = [
                target.upstream_model(entry) if isinstance(entry, str) else entry
                for entry in fallbacks
            ]
            if renamed != fallbacks:
                payload[_FALLBACK_MODELS_FIELD] = renamed
                changed = True

        if not changed:
            return body, context
        return json.dumps(payload).encode(), context

    @staticmethod
    def _request_stream_usage(
        *, target: _ResolvedLlmTarget, context: LLMCallContext, body: bytes
    ) -> bytes:
        """Ask a streamed `builtin` chat completion to report its usage.

        A `builtin` call is charged from the usage the upstream reports, and an OpenAI-style
        stream reports none unless asked. Asked here, the usage rides the stream's last
        frame, so a stream cut off before that frame still reports nothing; the gateway
        cannot measure what the upstream never sent. Every other request relays unchanged.
        """
        if (
            target.namespace != GatewayEndpointNamespace.BUILTIN
            or not context.stream
            or context.protocol != LLMProtocol.CHAT_COMPLETIONS
        ):
            return body
        payload = _json_object(body)
        options = payload.get("stream_options")
        if isinstance(options, dict) and options.get("include_usage") is True:
            return body
        payload["stream_options"] = {
            **(options if isinstance(options, dict) else {}),
            "include_usage": True,
        }
        return json.dumps(payload).encode()

    def _outcome_from(
        self,
        *,
        result: LLMRelayResult,
        secret: Optional[ResolvedSecret],
        target: GatewayTarget,
    ) -> GatewayOutcome:
        # The payer follows the namespace (D30): a `builtin` call runs on the platform's
        # account whatever credential, if any, answered it. A `builtin` target resolves no
        # customer secret, so without this stamp its payer would read as unknown.
        if target.namespace == GatewayEndpointNamespace.BUILTIN:
            origin: Optional[SecretOrigin] = SecretOrigin.LOCAL
        else:
            origin = secret.origin if secret is not None else None
        return GatewayOutcome(
            status_code=result.status_code,
            usage=result.usage,
            owner=secret.owner if secret is not None else None,
            origin=origin,
        )

    async def _drain_now_and_record(
        self,
        *,
        body: AsyncIterator[bytes],
        scope: AuthScope,
        target: GatewayTarget,
        decision: PolicyDecision,
        result: LLMRelayResult,
        secret: Optional[ResolvedSecret],
        run_id: Optional[str],
        run_labels: Optional[Dict[str, str]],
    ) -> AsyncIterator[bytes]:
        """Consume a non-streaming body now, record the call, and hand back the bytes.

        Byte-preserving: the chunks are concatenated and replayed as one, which is what the
        caller reads anyway — and what it used to read was only the FIRST chunk, so an
        adapter that answered in more than one truncated its own response.
        """
        chunks: List[bytes] = []
        try:
            async for chunk in body:
                chunks.append(chunk)
        finally:
            # In a `finally` for the same reason the streaming drain is: a body that failed
            # part-way is still a call that happened, and it records whatever usage the
            # adapter had reached. Shielded for the reason given on the streaming drain
            # below (OR48).
            await run_shielded(
                self.policy.record(
                    scope=scope,
                    target=target,
                    decision=decision,
                    outcome=self._outcome_from(
                        result=result, secret=secret, target=target
                    ),
                    run_id=run_id,
                    run_labels=run_labels,
                )
            )
        return _replay_body(b"".join(chunks))

    async def _drain_and_record(
        self,
        *,
        body: AsyncIterator[bytes],
        scope: AuthScope,
        target: GatewayTarget,
        decision: PolicyDecision,
        result: LLMRelayResult,
        secret: Optional[ResolvedSecret],
        run_id: Optional[str],
        run_labels: Optional[Dict[str, str]],
    ) -> AsyncIterator[bytes]:
        # A platform-funded stream is read by a task of its own (`_UpstreamReader`), so a
        # client disconnect cancels only this generator and never the upstream read: the
        # usage on the stream's last frame still arrives. Any other stream is read here and
        # closes with its caller, as before.
        reader = (
            _UpstreamReader(body)
            if target.namespace == GatewayEndpointNamespace.BUILTIN
            else None
        )
        try:
            if reader is None:
                async for chunk in body:
                    yield chunk
            else:
                async for chunk in reader.chunks():
                    yield chunk
        finally:
            # Fires on natural exhaustion and on a mid-stream break alike — usage is
            # whatever the adapter had populated by then, None if the crash pre-dated it.
            # A mid-stream break is usually a client disconnect, which reaches this
            # `finally` as a cancellation of the whole task: a bare `await` here would
            # raise before the record was made and the call would leave no trace at all
            # (OR48). Shielded, the record completes and the cancellation still propagates.
            # One shielded step, because the first shielded await re-raises the
            # cancellation and nothing after it in this `finally` would run.
            await run_shielded(
                self._finish_and_record(
                    reader=reader,
                    scope=scope,
                    target=target,
                    decision=decision,
                    result=result,
                    secret=secret,
                    run_id=run_id,
                    run_labels=run_labels,
                )
            )

    async def _finish_and_record(
        self,
        *,
        reader: Optional["_UpstreamReader"],
        scope: AuthScope,
        target: GatewayTarget,
        decision: PolicyDecision,
        result: LLMRelayResult,
        secret: Optional[ResolvedSecret],
        run_id: Optional[str],
        run_labels: Optional[Dict[str, str]],
    ) -> None:
        """Record the call; first let a platform-funded stream the caller left run out.

        Usage rides a stream's last frame. A caller that disconnects before it would
        otherwise receive the model's output and leave no usage behind, so a `builtin`
        call nobody pays for. The reader keeps reading and discards what it reads, up to
        `STREAM_DRAIN_AFTER_DISCONNECT_SECONDS`, so the usage is measured.
        """
        if reader is not None:
            await reader.finish(timeout=STREAM_DRAIN_AFTER_DISCONNECT_SECONDS)
        await self.policy.record(
            scope=scope,
            target=target,
            decision=decision,
            outcome=self._outcome_from(result=result, secret=secret, target=target),
            run_id=run_id,
            run_labels=run_labels,
        )
