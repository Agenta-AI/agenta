from typing import Dict, Optional, Any, Callable, Tuple, List
from json import loads

from oss.src.apis.fastapi.otlp.extractors.base_adapter import BaseAdapter
from oss.src.apis.fastapi.otlp.extractors.canonical_attributes import (
    CanonicalAttributes,
    SpanFeatures,
)
from oss.src.apis.fastapi.otlp.utils.serialization import (
    process_attribute,
    NAMESPACE_PREFIX_FEATURE_MAPPING,
)
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)


def _try_parse_json(value: Any) -> Any:
    """Try to parse a JSON string; return the original value if parsing fails."""
    if isinstance(value, str):
        try:
            return loads(value)
        except (ValueError, RecursionError):
            return value
    return value


def _parse_provider_metadata(raw_metadata: Any) -> Dict[str, dict]:
    """The entries of `ai.response.providerMetadata`, by provider."""
    metadata = _try_parse_json(raw_metadata)
    if not isinstance(metadata, dict):
        return {}
    return {name: entry for name, entry in metadata.items() if isinstance(entry, dict)}


# Operation ID -> node type mapping. The `.do*` spans are the single model calls, which
# are priced. Their parent span repeats the usage of all its steps, so it stays a task.
OPERATION_TYPE_MAP: Dict[str, str] = {
    "ai.generateText": "task",
    "ai.generateText.doGenerate": "chat",
    "ai.streamText": "task",
    "ai.streamText.doStream": "chat",
    "ai.generateObject": "task",
    "ai.generateObject.doGenerate": "chat",
    "ai.streamObject": "task",
    "ai.streamObject.doStream": "chat",
    "ai.toolCall": "tool",
    "ai.embed": "embedding",
    "ai.embed.doEmbed": "embedding",
    "ai.embedMany": "embedding",
    "ai.embedMany.doEmbed": "embedding",
}


# ──────────────────────────────────────────────────────────────────────
# Exact key-to-key mappings  (source_key → ag_key)
# ──────────────────────────────────────────────────────────────────────
VERCELAI_ATTRIBUTES_EXACT: List[Tuple[str, str]] = [
    # Model / meta
    ("ai.model.id", "ag.meta.request.model"),
    ("ai.model.provider", "ag.meta.system"),
    ("ai.response.model", "ag.meta.response.model"),
    ("ai.response.id", "ag.meta.response.id"),
    ("ai.response.timestamp", "ag.meta.response.timestamp"),
    # Settings → request params
    ("ai.settings.temperature", "ag.meta.request.temperature"),
    ("ai.settings.topP", "ag.meta.request.top_p"),
    ("ai.settings.topK", "ag.meta.request.top_k"),
    ("ai.settings.maxOutputTokens", "ag.meta.request.max_tokens"),
    ("ai.settings.frequencyPenalty", "ag.meta.request.frequency_penalty"),
    ("ai.settings.presencePenalty", "ag.meta.request.presence_penalty"),
    ("ai.settings.stopSequences", "ag.meta.request.stop_sequences"),
    ("ai.settings.seed", "ag.meta.request.seed"),
    ("ai.settings.maxRetries", "ag.meta.request.max_retries"),
    # Token usage — generateText naming
    ("ai.usage.promptTokens", "ag.metrics.unit.tokens.prompt"),
    ("ai.usage.completionTokens", "ag.metrics.unit.tokens.completion"),
    # Token usage — streamText naming
    ("ai.usage.inputTokens", "ag.metrics.unit.tokens.prompt"),
    ("ai.usage.outputTokens", "ag.metrics.unit.tokens.completion"),
    ("ai.usage.totalTokens", "ag.metrics.unit.tokens.total"),
    # Token usage — v6 inputTokenDetails
    (
        "ai.usage.inputTokenDetails.cacheWriteTokens",
        "ag.metrics.unit.tokens.cache_creation",
    ),
    (
        "ai.usage.inputTokenDetails.cacheReadTokens",
        "ag.metrics.unit.tokens.cache_read",
    ),
    # Extra token fields
    ("ai.usage.reasoningTokens", "ag.metrics.unit.tokens.reasoning"),
    ("ai.usage.cachedInputTokens", "ag.metrics.unit.tokens.cached"),
    # Simple data fields
    ("ai.response.text", "ag.data.outputs"),
    ("ai.response.reasoning", "ag.data.outputs.reasoning"),
]


def _first_non_negative_int(*values: Any) -> Optional[int]:
    for value in values:
        if (
            isinstance(value, (int, float))
            and not isinstance(value, bool)
            and 0 <= value < float("inf")
        ):
            return int(value)
    return None


def _extract_google_thinking_tokens(
    google: Dict[str, Any], transformed: Dict[str, Any]
) -> None:
    """Mark the thinking tokens that Vercel AI SDK v5 leaves out of the output count.

    Gemini bills them as output. v5 reports `candidatesTokenCount` alone as the output,
    v6 reports the sum of both. The output count stays as reported, because the parent
    span repeats it and a trace counts the two once only while they are equal.
    """
    usage = google.get("usageMetadata")
    if not isinstance(usage, dict):
        return

    thoughts = _first_non_negative_int(usage.get("thoughtsTokenCount"))
    candidates = _first_non_negative_int(usage.get("candidatesTokenCount"), 0)
    output = _first_non_negative_int(
        transformed.get("ag.metrics.unit.tokens.completion"), 0
    )
    if not thoughts or output != candidates:
        return

    transformed["ag.metrics.unit.tokens.reasoning"] = thoughts
    transformed["ag.meta.usage.output_tokens_includes_reasoning"] = False


def _extract_anthropic_cache_metadata(
    anthropic: Dict[str, Any],
    transformed: Dict[str, Any],
    span_attributes: Dict[str, Any],
    features: SpanFeatures,
) -> None:
    """Fill Anthropic cache counts and exclusivity marker from Anthropic's provider metadata.

    Vercel AI SDK v5 omits cache-write counts (and in `generateText`, cache-read counts
    too) from `ai.usage.*` and keeps them in `ai.response.providerMetadata.anthropic`.
    Its `promptTokens` / `inputTokens` are Anthropic's raw exclusive input count, unlike
    v6 where `ai.usage.inputTokens` includes cache and `ai.usage.inputTokenDetails.*`
    is emitted.
    """
    anthropic_usage = (
        anthropic.get("usage") if isinstance(anthropic.get("usage"), dict) else {}
    )
    cache_read = _first_non_negative_int(
        anthropic.get("cacheReadInputTokens"),
        anthropic_usage.get("cache_read_input_tokens"),
    )
    cache_write = _first_non_negative_int(
        anthropic.get("cacheCreationInputTokens"),
        anthropic_usage.get("cache_creation_input_tokens"),
    )

    if (
        cache_read is not None
        and "ag.metrics.unit.tokens.cache_read" not in transformed
        and "unit.tokens.cache_read" not in features.metrics
    ):
        transformed["ag.metrics.unit.tokens.cache_read"] = cache_read
    if (
        cache_write is not None
        and "ag.metrics.unit.tokens.cache_creation" not in transformed
        and "unit.tokens.cache_creation" not in features.metrics
    ):
        transformed["ag.metrics.unit.tokens.cache_creation"] = cache_write

    # The marker covers all cache writes of the span, so a mix of both TTLs keeps the default.
    writes_by_ttl = anthropic_usage.get("cache_creation")
    if (
        isinstance(writes_by_ttl, dict)
        and _first_non_negative_int(writes_by_ttl.get("ephemeral_1h_input_tokens"))
        and not _first_non_negative_int(writes_by_ttl.get("ephemeral_5m_input_tokens"))
    ):
        transformed["ag.meta.usage.cache_write_ttl"] = "1h"

    has_v6_details = any(
        k.startswith("ai.usage.inputTokenDetails.") for k in span_attributes
    )
    if (
        has_v6_details
        or (cache_read in (None, 0) and cache_write in (None, 0))
        or "usage.input_tokens_includes_cache" in features.meta
    ):
        return

    raw_input = _first_non_negative_int(anthropic_usage.get("input_tokens"))
    prompt = _first_non_negative_int(
        transformed.get("ag.metrics.unit.tokens.prompt"),
        features.metrics.get("unit.tokens.prompt"),
    )
    if raw_input is not None and prompt is not None and prompt != raw_input:
        return

    transformed["ag.meta.usage.input_tokens_includes_cache"] = False


def _extract_bedrock_cache_metadata(
    raw_metadata: Any,
    transformed: Dict[str, Any],
    span_attributes: Dict[str, Any],
) -> None:
    """Fill Bedrock cache writes, their TTL and the exclusivity marker.

    Bedrock's `inputTokens` excludes both cache buckets. Vercel AI SDK v5 reports it
    unchanged and keeps the cache writes in `ai.response.providerMetadata.bedrock`; v6
    reports a total that includes the cache. v5 `generateText` puts the cache reads
    nowhere on the span, so those stay unknown.

    v6 before 6.0.119 emits no `inputTokenDetails`. Its `generateText` spans are known by
    their user agent; its `streamText` spans look the same as those of v5.
    """
    if span_attributes.get("ai.model.provider") != "amazon-bedrock":
        return

    provider_meta = _try_parse_json(raw_metadata)
    bedrock = provider_meta.get("bedrock") if isinstance(provider_meta, dict) else None
    usage = bedrock.get("usage") if isinstance(bedrock, dict) else None
    usage = usage if isinstance(usage, dict) else {}

    # The marker covers all cache writes of the span, so a mix of both TTLs keeps the default.
    details = usage.get("cacheDetails")
    ttls = {
        detail.get("ttl") if isinstance(detail.get("ttl"), str) else None
        for detail in (details if isinstance(details, list) else [])
        if isinstance(detail, dict)
        and _first_non_negative_int(detail.get("inputTokens"))
    }
    if ttls == {"1h"}:
        transformed["ag.meta.usage.cache_write_ttl"] = "1h"

    if any(k.startswith("ai.usage.inputTokenDetails.") for k in span_attributes):
        return

    cache_write = _first_non_negative_int(usage.get("cacheWriteInputTokens"))
    if cache_write:
        transformed["ag.metrics.unit.tokens.cache_creation"] = cache_write

    user_agent = span_attributes.get("ai.request.headers.user-agent")
    if isinstance(user_agent, str) and user_agent.startswith("ai/6."):
        return

    if cache_write or transformed.get("ag.metrics.unit.tokens.cached"):
        transformed["ag.meta.usage.input_tokens_includes_cache"] = False


# ──────────────────────────────────────────────────────────────────────
# Dynamic mappings  (source_key → transform(value) -> (ag_key, ag_value))
# These handle JSON parsing, value wrapping, and other transforms.
# ──────────────────────────────────────────────────────────────────────
VERCELAI_ATTRIBUTES_DYNAMIC: List[
    Tuple[str, Callable[[Any], Optional[Tuple[str, Any]]]]
] = [
    # Prompt (outer span) — JSON string with {system?, prompt?, messages?}
    (
        "ai.prompt",
        lambda v: ("ag.data.inputs", _try_parse_json(v)),
    ),
    # Prompt messages (inner span) — normalized prompt array
    (
        "ai.prompt.messages",
        lambda v: ("ag.data.inputs.prompt", _try_parse_json(v)),
    ),
    # Response object (generateObject) — JSON string
    (
        "ai.response.object",
        lambda v: ("ag.data.outputs", _try_parse_json(v)),
    ),
    # Response tool calls — JSON string array
    (
        "ai.response.toolCalls",
        lambda v: ("ag.data.outputs.toolCalls", _try_parse_json(v)),
    ),
    # Tool call inputs
    (
        "ai.toolCall.name",
        lambda v: ("ag.data.inputs.name", v),
    ),
    (
        "ai.toolCall.args",
        lambda v: ("ag.data.inputs.args", _try_parse_json(v)),
    ),
    # Tool call result — JSON string
    (
        "ai.toolCall.result",
        lambda v: ("ag.data.outputs", _try_parse_json(v)),
    ),
    # Finish reason → wrap in array
    (
        "ai.response.finishReason",
        lambda v: ("ag.meta.response.finish_reasons", [v]),
    ),
    # Operation ID → node type
    (
        "ai.operationId",
        lambda v: ("ag.type.node", OPERATION_TYPE_MAP.get(v, "task")) if v else None,
    ),
    # Telemetry metadata — user and session
    (
        "ai.telemetry.metadata.userId",
        lambda v: ("ag.user.id", v),
    ),
    (
        "ai.telemetry.metadata.sessionId",
        lambda v: ("ag.session.id", v),
    ),
]


class VercelAIAdapter(BaseAdapter):
    """Adapter for Vercel AI SDK spans.

    Maps `ai.*` span attributes to `ag.*` canonical attributes.
    Only handles `ai.*` — existing adapters (OpenLLMetry, Logfire)
    already handle the `gen_ai.*` attributes emitted on inner spans.
    """

    feature_name = None  # Contributes to multiple top-level feature keys

    def __init__(self):
        self._exact_map: Dict[str, str] = {
            otel: ag for otel, ag in VERCELAI_ATTRIBUTES_EXACT
        }
        self._dynamic_map: Dict[str, Callable[[Any], Optional[Tuple[str, Any]]]] = {
            otel: func for otel, func in VERCELAI_ATTRIBUTES_DYNAMIC
        }

    def process(self, bag: CanonicalAttributes, features: SpanFeatures) -> None:
        transformed_attributes: Dict[str, Any] = {}
        has_vercelai_data = False

        for key, value in bag.span_attributes.items():
            if not key.startswith("ai."):
                continue

            # 1. Check exact mappings
            if key in self._exact_map:
                ag_key = self._exact_map[key]
                transformed_attributes[ag_key] = value
                has_vercelai_data = True

            # 2. Check dynamic mappings
            elif key in self._dynamic_map:
                try:
                    transform_func = self._dynamic_map[key]
                    result = transform_func(value)
                    if result is not None:
                        ag_key, transformed_value = result
                        transformed_attributes[ag_key] = transformed_value
                        has_vercelai_data = True
                except Exception as e:
                    log.warning(
                        f"VercelAIAdapter: Error in dynamic transform for {key}: {e}"
                    )

        # `ai.embed` and `ai.embedMany` are embedding spans too and repeat the usage of their
        # calls, so the tokens are read from the calls only.
        if str(bag.span_attributes.get("ai.operationId")).endswith(".doEmbed"):
            tokens = _first_non_negative_int(bag.span_attributes.get("ai.usage.tokens"))
            if tokens is not None:
                transformed_attributes["ag.metrics.unit.tokens.prompt"] = tokens

        # The parent span carries the metadata of its last step only, next to the usage of
        # all steps, so the metadata is read from the model call spans.
        if transformed_attributes.get("ag.type.node") == "chat":
            provider_metadata = _parse_provider_metadata(
                bag.span_attributes.get("ai.response.providerMetadata")
            )
            service_tier = provider_metadata.get("openai", {}).get("serviceTier")
            if service_tier:
                transformed_attributes["ag.meta.response.service_tier"] = service_tier
            _extract_google_thinking_tokens(
                provider_metadata.get("google", {}), transformed_attributes
            )
            _extract_anthropic_cache_metadata(
                provider_metadata.get("anthropic", {}),
                transformed_attributes,
                bag.span_attributes,
                features,
            )
            _extract_bedrock_cache_metadata(
                bag.span_attributes.get("ai.response.providerMetadata"),
                transformed_attributes,
                bag.span_attributes,
            )

        if not has_vercelai_data:
            return

        # Group transformed attributes by namespace prefix and update SpanFeatures
        for k, v in transformed_attributes.items():
            for namespace, feature in NAMESPACE_PREFIX_FEATURE_MAPPING.items():
                if k.startswith(namespace):
                    flat_attribute = process_attribute((k, v), namespace)
                    getattr(features, feature).update(flat_attribute)
