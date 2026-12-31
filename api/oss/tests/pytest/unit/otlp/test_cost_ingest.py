"""OTLP attributes from each instrumentation, through the adapters, to a priced span.

Expected dollar values come from litellm 1.101.0's bundled price map:
claude-sonnet-4-5 input 3e-6, cache read 3e-7, cache write 3.75e-6, output 1.5e-5;
gpt-4o input 2.5e-6, output 1e-5.
"""

from datetime import datetime, timezone
from json import dumps

import pytest

from oss.src.apis.fastapi.otlp.extractors.adapter_registry import AdapterRegistry
from oss.src.apis.fastapi.otlp.extractors.canonical_attributes import (
    CanonicalAttributes,
)
from oss.src.core.otel.dtos import OTelSpanKind, OTelStatusCode
from oss.src.core.tracing.dtos import OTelFlatSpan, SpanType
from oss.src.core.tracing.utils.attributes import unmarshall_attributes
from oss.src.core.tracing.utils.trees import calculate_costs


def _ingest(span_attributes: dict) -> OTelFlatSpan:
    bag = CanonicalAttributes(
        span_name="chat",
        trace_id="aaaa" * 8,
        span_id="bbbb" * 4,
        span_kind=OTelSpanKind.SPAN_KIND_CLIENT,
        start_time=datetime(2026, 1, 1, tzinfo=timezone.utc),
        end_time=datetime(2026, 1, 1, 0, 0, 1, tzinfo=timezone.utc),
        status_code=OTelStatusCode.STATUS_CODE_OK,
        span_attributes=span_attributes,
    )
    features = AdapterRegistry().extract_features(bag)

    # Mirrors OTelFlatSpanBuilder's key rewrite for metrics.
    flat = {f"ag.meta.{k}": v for k, v in features.meta.items()}
    for key, value in features.metrics.items():
        key = key.replace("unit.tokens.", "tokens.incremental.")
        key = key.replace("unit.costs.", "costs.incremental.")
        flat[f"ag.metrics.{key}"] = value

    span = OTelFlatSpan(
        trace_id="31d6cfe0-4b90-11ec-8001-42010a8000b0",
        span_id="31d6cfe0-4b90-11ec-31d6-cfe04b9011ec",
        span_name="chat",
        span_type=SpanType(features.type["node"]),
        start_time=datetime(2026, 1, 1, tzinfo=timezone.utc),
        attributes=unmarshall_attributes(flat),
    )
    calculate_costs({span.span_id: span})

    return span


def _costs(span: OTelFlatSpan) -> dict:
    return span.attributes["ag"]["metrics"]["costs"]["incremental"]


def test_openinference_nested_cache_counts_are_priced():
    span = _ingest(
        {
            "openinference.span.kind": "LLM",
            "llm.model_name": "claude-sonnet-4-5",
            "llm.token_count.prompt": 1000,
            "llm.token_count.completion": 100,
            "llm.token_count.prompt_details.cache_read": 200,
            "llm.token_count.prompt_details.cache_write": 300,
        }
    )

    assert _costs(span)["prompt"] == pytest.approx(0.002685)
    assert _costs(span)["completion"] == pytest.approx(0.0015)


@pytest.mark.parametrize(
    "marker, prompt_tokens",
    [
        # The Agenta runner: input excludes the cache buckets and says so.
        (False, 500),
        # OpenTelemetry meaning: input includes them.
        (None, 1000),
    ],
)
def test_runner_span_is_priced_by_its_cache_contract(marker, prompt_tokens):
    attributes = {
        "openinference.span.kind": "LLM",
        "gen_ai.operation.name": "chat",
        "gen_ai.system": "anthropic",
        "gen_ai.request.model": "claude-sonnet-4-5",
        "gen_ai.usage.prompt_tokens": prompt_tokens,
        "gen_ai.usage.completion_tokens": 100,
        "gen_ai.usage.cache_read.input_tokens": 200,
        "gen_ai.usage.cache_creation.input_tokens": 300,
    }
    if marker is not None:
        attributes["agenta.usage.input_tokens_includes_cache"] = marker

    span = _ingest(attributes)

    assert _costs(span)["prompt"] == pytest.approx(0.002685)
    assert _costs(span)["completion"] == pytest.approx(0.0015)


@pytest.mark.parametrize(
    "ttl, prompt_cost",
    [
        # Claude Code writes 1-hour cache entries and the runner says so.
        ("1h", 0.0022),
        # Absent means the 5-minute TTL.
        (None, 0.00175),
    ],
)
def test_runner_span_prices_cache_writes_at_their_ttl(ttl, prompt_cost):
    attributes = {
        "openinference.span.kind": "LLM",
        "gen_ai.operation.name": "chat",
        "gen_ai.system": "anthropic",
        "gen_ai.request.model": "claude-sonnet-5",
        "gen_ai.usage.prompt_tokens": 500,
        "gen_ai.usage.completion_tokens": 100,
        "gen_ai.usage.cache_read.input_tokens": 0,
        "gen_ai.usage.cache_creation.input_tokens": 300,
        "agenta.usage.input_tokens_includes_cache": False,
    }
    if ttl is not None:
        attributes["agenta.usage.cache_write_ttl"] = ttl

    span = _ingest(attributes)

    # 500 input at 2e-6, 300 writes at 4e-6 (1h) or 2.5e-6 (5m).
    assert _costs(span)["prompt"] == pytest.approx(prompt_cost)


@pytest.mark.parametrize("prefix", ["llm.usage", "gen_ai.usage"])
def test_openllmetry_prompt_and_completion_tokens_are_priced(prefix):
    span = _ingest(
        {
            "llm.request.type": "chat",
            "gen_ai.request.model": "gpt-4o",
            f"{prefix}.prompt_tokens": 1000,
            f"{prefix}.completion_tokens": 100,
            "llm.usage.total_tokens": 1100,
        }
    )

    tokens = span.attributes["ag"]["metrics"]["tokens"]["incremental"]
    assert tokens["prompt"] == 1000
    assert tokens["completion"] == 100
    assert _costs(span)["total"] == pytest.approx(0.0035)


def test_openllmetry_span_with_current_genai_usage_keys_is_priced():
    # OpenLLMetry's newer releases emit the current GenAI names. The Logfire adapter maps
    # them for every span, so an OpenLLMetry span needs no second mapping to be priced.
    span = _ingest(
        {
            "llm.request.type": "chat",
            "gen_ai.request.model": "gpt-4o",
            "gen_ai.usage.input_tokens": 1000,
            "gen_ai.usage.output_tokens": 100,
            "gen_ai.usage.cache_read.input_tokens": 400,
        }
    )

    tokens = span.attributes["ag"]["metrics"]["tokens"]["incremental"]
    assert tokens["prompt"] == 1000
    assert tokens["completion"] == 100
    assert tokens["cache_read"] == 400
    # 600 fresh input at 2.5e-6, 400 cached at 1.25e-6, 100 output at 1e-5.
    assert _costs(span)["total"] == pytest.approx(0.003)


@pytest.mark.parametrize(
    "tier, prompt_cost, completion_cost",
    [
        # gpt-5-mini: input 2.5e-7, output 2e-6; flex is half of that, priority 1.8 times.
        ("flex", 0.00125, 0.001),
        ("priority", 0.0045, 0.0036),
        ("default", 0.0025, 0.002),
        ("unknown", 0.0025, 0.002),
        (None, 0.0025, 0.002),
    ],
)
@pytest.mark.parametrize("source", ["openllmetry", "vercelai"])
def test_openai_calls_are_priced_at_their_service_tier(
    source, tier, prompt_cost, completion_cost
):
    if source == "openllmetry":
        attributes = {
            "gen_ai.operation.name": "chat",
            "gen_ai.request.model": "gpt-5-mini",
            "gen_ai.usage.input_tokens": 10000,
            "gen_ai.usage.output_tokens": 1000,
        }
        if tier is not None:
            attributes["openai.response.service_tier"] = tier
    else:
        attributes = {
            "ai.operationId": "ai.generateText.doGenerate",
            "ai.model.id": "gpt-5-mini",
            "ai.usage.inputTokens": 10000,
            "ai.usage.outputTokens": 1000,
            "ai.response.providerMetadata": dumps({"openai": {"serviceTier": tier}}),
        }

    span = _ingest(attributes)

    assert _costs(span)["prompt"] == pytest.approx(prompt_cost)
    assert _costs(span)["completion"] == pytest.approx(completion_cost)


def test_every_tier_that_litellm_prices_is_used():
    call = {
        "gen_ai.operation.name": "chat",
        "gen_ai.request.model": "gpt-6-astra",
        "gen_ai.usage.input_tokens": 1000,
        "gen_ai.usage.output_tokens": 100,
    }
    standard = _ingest(call)
    ultrafast = _ingest({**call, "openai.response.service_tier": "ultrafast"})

    # The price list has a separate ultrafast price, at 6 times the standard one.
    assert _costs(ultrafast)["total"] == pytest.approx(6 * _costs(standard)["total"])


def test_service_tier_without_its_own_price_uses_the_standard_rate():
    span = _ingest(
        {
            "gen_ai.operation.name": "chat",
            "gen_ai.request.model": "gpt-4-turbo",
            "gen_ai.usage.input_tokens": 1000,
            "gen_ai.usage.output_tokens": 100,
            "openai.response.service_tier": "flex",
        }
    )

    # 1000 input at 1e-5, 100 output at 3e-5.
    assert _costs(span)["total"] == pytest.approx(0.013)


@pytest.mark.parametrize("marker", [True, "true"])
def test_custom_connection_span_is_not_priced_from_the_public_list(marker):
    span = _ingest(
        {
            "gen_ai.operation.name": "chat",
            "gen_ai.request.model": "gpt-4o",
            "gen_ai.usage.input_tokens": 1000,
            "gen_ai.usage.output_tokens": 100,
            "agenta.model.custom_connection": marker,
        }
    )

    metrics = span.attributes["ag"]["metrics"]
    assert "costs" not in metrics
    assert metrics["tokens"]["incremental"]["prompt"] == 1000
    assert span.attributes["ag"]["meta"]["pricing"] == {
        "error": "custom_connection",
        "model": "gpt-4o",
    }


GEMINI_THINKING_METADATA = dumps(
    {
        "google": {
            "usageMetadata": {
                "promptTokenCount": 1000,
                "candidatesTokenCount": 200,
                "thoughtsTokenCount": 3000,
                "totalTokenCount": 4200,
            }
        }
    }
)


@pytest.mark.parametrize(
    "usage, completion_tokens, includes_reasoning",
    [
        # v5 generateText: the output excludes the thinking tokens.
        (
            {
                "ai.operationId": "ai.generateText.doGenerate",
                "ai.usage.promptTokens": 1000,
                "ai.usage.completionTokens": 200,
            },
            200,
            False,
        ),
        # v5 streamText: the same, with the thinking tokens next to it.
        (
            {
                "ai.operationId": "ai.streamText.doStream",
                "ai.usage.inputTokens": 1000,
                "ai.usage.outputTokens": 200,
                "ai.usage.reasoningTokens": 3000,
                "ai.usage.totalTokens": 4200,
            },
            200,
            False,
        ),
        # v6: the output includes them.
        (
            {
                "ai.operationId": "ai.generateText.doGenerate",
                "ai.usage.inputTokens": 1000,
                "ai.usage.outputTokens": 3200,
                "ai.usage.outputTokenDetails.reasoningTokens": 3000,
                "ai.usage.reasoningTokens": 3000,
                "ai.usage.totalTokens": 4200,
            },
            3200,
            None,
        ),
    ],
)
def test_vercelai_gemini_thinking_tokens_are_priced_as_output(
    usage, completion_tokens, includes_reasoning
):
    span = _ingest(
        {
            "ai.model.id": "gemini-2.5-flash",
            "ai.model.provider": "google.generative-ai",
            "ai.response.providerMetadata": GEMINI_THINKING_METADATA,
            **usage,
        }
    )

    # 1000 input at 3e-7, 200 + 3000 output at 2.5e-6.
    assert _costs(span)["prompt"] == pytest.approx(0.0003)
    assert _costs(span)["completion"] == pytest.approx(0.008)

    # The reported output count stays as it is; the v5 spans get the marker instead.
    ag = span.attributes["ag"]
    assert ag["metrics"]["tokens"]["incremental"]["completion"] == completion_tokens
    marker = ag["meta"].get("usage", {}).get("output_tokens_includes_reasoning")
    assert marker is includes_reasoning


@pytest.mark.parametrize(
    "usage_metadata",
    [None, [], {"candidatesTokenCount": 200}, {"thoughtsTokenCount": "3000"}],
)
def test_vercelai_gemini_without_thinking_tokens_keeps_its_output_count(usage_metadata):
    span = _ingest(
        {
            "ai.operationId": "ai.generateText.doGenerate",
            "ai.model.id": "gemini-2.5-flash",
            "ai.usage.promptTokens": 1000,
            "ai.usage.completionTokens": 200,
            "ai.response.providerMetadata": dumps(
                {"google": {"usageMetadata": usage_metadata}}
            ),
        }
    )

    assert _costs(span)["completion"] == pytest.approx(0.0005)


def test_standard_connection_span_is_still_priced():
    span = _ingest(
        {
            "gen_ai.operation.name": "chat",
            "gen_ai.request.model": "gpt-4o",
            "gen_ai.usage.input_tokens": 1000,
            "gen_ai.usage.output_tokens": 100,
            "agenta.model.custom_connection": False,
        }
    )

    assert _costs(span)["total"] == pytest.approx(0.0035)


@pytest.mark.parametrize("operation", ["ai.embed", "ai.embedMany"])
def test_vercelai_embedding_calls_are_priced_once(operation):
    attributes = {
        "ai.model.id": "text-embedding-3-small",
        "ai.model.provider": "openai.embedding",
        "ai.usage.tokens": 1000,
    }
    call = _ingest({**attributes, "ai.operationId": f"{operation}.doEmbed"})
    parent = _ingest({**attributes, "ai.operationId": operation})

    # 1000 input at 2e-8.
    assert _costs(call)["total"] == pytest.approx(0.00002)
    assert call.attributes["ag"]["metrics"]["tokens"]["incremental"]["prompt"] == 1000
    # The parent repeats the usage of its calls.
    assert "metrics" not in parent.attributes["ag"]


@pytest.mark.parametrize("tokens", [float("nan"), -1, "1000", None])
def test_vercelai_embedding_without_a_token_count_is_not_priced(tokens):
    span = _ingest(
        {
            "ai.operationId": "ai.embed.doEmbed",
            "ai.model.id": "text-embedding-3-small",
            "ai.usage.tokens": tokens,
        }
    )

    assert "metrics" not in span.attributes["ag"]


def test_provider_billed_cost_keeps_its_source():
    span = _ingest(
        {
            "gen_ai.operation.name": "chat",
            "gen_ai.request.model": "anthropic/claude-sonnet-4.5",
            "gen_ai.usage.input_tokens": 1000,
            "gen_ai.usage.output_tokens": 100,
            "gen_ai.usage.cost": 0.0123,
            "agenta.usage.cost_source": "provider",
        }
    )

    assert span.attributes["ag"]["meta"]["usage"]["cost_source"] == "provider"
    # The billed charge is kept as reported, not replaced by a price-list estimate.
    assert _costs(span) == {"total": 0.0123}


@pytest.mark.parametrize(
    "attributes",
    [
        # Vercel AI SDK v5 generateText: exclusive promptTokens, cache only in providerMetadata (camelCase).
        {
            "ai.operationId": "ai.generateText.doGenerate",
            "ai.model.id": "claude-sonnet-4-5",
            "ai.usage.promptTokens": 5000,
            "ai.usage.completionTokens": 500,
            "ai.response.providerMetadata": (
                '{"anthropic":{"cacheReadInputTokens":2000,'
                '"cacheCreationInputTokens":3000}}'
            ),
        },
        # Vercel AI SDK v5 generateText: raw snake_case anthropic.usage shape.
        {
            "ai.operationId": "ai.generateText.doGenerate",
            "ai.model.id": "claude-sonnet-4-5",
            "ai.usage.promptTokens": 5000,
            "ai.usage.completionTokens": 500,
            "ai.response.providerMetadata": (
                '{"anthropic":{"usage":{"input_tokens":5000,"output_tokens":500,'
                '"cache_read_input_tokens":2000,"cache_creation_input_tokens":3000}}}'
            ),
        },
        # Vercel AI SDK v5 streamText: exclusive inputTokens, cache write only in providerMetadata.
        {
            "ai.operationId": "ai.streamText.doStream",
            "ai.model.id": "claude-sonnet-4-5",
            "ai.usage.inputTokens": 5000,
            "ai.usage.outputTokens": 500,
            "ai.usage.cachedInputTokens": 2000,
            "ai.response.providerMetadata": (
                '{"anthropic":{"cacheReadInputTokens":2000,'
                '"cacheCreationInputTokens":3000}}'
            ),
        },
        # Vercel AI SDK v6 generateText / streamText: inclusive inputTokens + inputTokenDetails.
        {
            "ai.operationId": "ai.generateText.doGenerate",
            "ai.model.id": "claude-sonnet-4-5",
            "ai.usage.inputTokens": 10000,
            "ai.usage.outputTokens": 500,
            "ai.usage.cachedInputTokens": 2000,
            "ai.usage.inputTokenDetails.cacheWriteTokens": 3000,
        },
        # Vercel AI SDK v6 with providerMetadata present too: must stay inclusive (no double-count).
        {
            "ai.operationId": "ai.streamText.doStream",
            "ai.model.id": "claude-sonnet-4-5",
            "ai.usage.inputTokens": 10000,
            "ai.usage.outputTokens": 500,
            "ai.usage.cachedInputTokens": 2000,
            "ai.usage.inputTokenDetails.cacheWriteTokens": 3000,
            "ai.response.providerMetadata": (
                '{"anthropic":{"cacheReadInputTokens":2000,'
                '"cacheCreationInputTokens":3000}}'
            ),
        },
        # Inclusive inputTokens without inputTokenDetails, distinguished by raw anthropic.usage.input_tokens.
        {
            "ai.operationId": "ai.generateText.doGenerate",
            "ai.model.id": "claude-sonnet-4-5",
            "ai.usage.inputTokens": 10000,
            "ai.usage.outputTokens": 500,
            "ai.usage.cachedInputTokens": 2000,
            "ai.response.providerMetadata": (
                '{"anthropic":{"usage":{"input_tokens":5000,"output_tokens":500,'
                '"cache_read_input_tokens":2000,"cache_creation_input_tokens":3000}}}'
            ),
        },
    ],
)
def test_vercelai_anthropic_prompt_caching_matches_bill(attributes):
    # claude-sonnet-4-5: 5000 * 3e-6 + 2000 * 0.3e-6 + 3000 * 3.75e-6 + 500 * 15e-6 = 0.03435
    span = _ingest(attributes)

    assert _costs(span)["prompt"] == pytest.approx(0.02685)
    assert _costs(span)["completion"] == pytest.approx(0.0075)
    assert _costs(span)["total"] == pytest.approx(0.03435)


@pytest.mark.parametrize(
    "writes_5m, writes_1h, prompt_cost",
    [
        # 5000 * 3e-6 + 2000 * 0.3e-6 + 3000 * 6e-6 (1h) or 3.75e-6 (5m).
        (0, 3000, 0.0336),
        (3000, 0, 0.02685),
        # Both TTLs on one span: the default rate.
        (1000, 2000, 0.02685),
    ],
)
def test_vercelai_anthropic_cache_writes_are_priced_at_their_ttl(
    writes_5m, writes_1h, prompt_cost
):
    span = _ingest(
        {
            "ai.operationId": "ai.generateText.doGenerate",
            "ai.model.id": "claude-sonnet-4-5",
            "ai.usage.inputTokens": 10000,
            "ai.usage.outputTokens": 500,
            "ai.usage.inputTokenDetails.cacheReadTokens": 2000,
            "ai.usage.inputTokenDetails.cacheWriteTokens": 3000,
            "ai.response.providerMetadata": dumps(
                {
                    "anthropic": {
                        "usage": {
                            "input_tokens": 5000,
                            "cache_read_input_tokens": 2000,
                            "cache_creation_input_tokens": 3000,
                            "cache_creation": {
                                "ephemeral_5m_input_tokens": writes_5m,
                                "ephemeral_1h_input_tokens": writes_1h,
                            },
                        }
                    }
                }
            ),
        }
    )

    assert _costs(span)["prompt"] == pytest.approx(prompt_cost)


BEDROCK_CALL = {
    "ai.model.id": "anthropic.claude-sonnet-4-5-20250929-v1:0",
    "ai.model.provider": "amazon-bedrock",
}


def _bedrock_metadata(writes, ttls=None):
    usage = {"cacheWriteInputTokens": writes}
    if ttls:
        usage["cacheDetails"] = [
            {"inputTokens": tokens, "ttl": ttl} for ttl, tokens in ttls.items()
        ]
    return dumps({"bedrock": {"usage": usage}})


@pytest.mark.parametrize(
    "reads, writes, prompt_cost",
    [
        # 5000 * 3e-6 + reads * 0.3e-6 + writes * 3.75e-6.
        (2000, 3000, 0.02685),
        (2000, 0, 0.0156),
        (0, 3000, 0.02625),
        (0, 0, 0.015),
    ],
)
def test_vercelai_v5_bedrock_stream_prices_cache_outside_the_input_count(
    reads, writes, prompt_cost
):
    span = _ingest(
        {
            **BEDROCK_CALL,
            "ai.operationId": "ai.streamText.doStream",
            "ai.usage.inputTokens": 5000,
            "ai.usage.outputTokens": 500,
            "ai.usage.cachedInputTokens": reads,
            "ai.response.providerMetadata": _bedrock_metadata(writes),
        }
    )

    assert _costs(span)["prompt"] == pytest.approx(prompt_cost)


def test_vercelai_v5_bedrock_generate_prices_the_cache_writes():
    # This span has no cache read count at all, so only the writes can be priced.
    span = _ingest(
        {
            **BEDROCK_CALL,
            "ai.operationId": "ai.generateText.doGenerate",
            "ai.usage.promptTokens": 5000,
            "ai.usage.completionTokens": 500,
            "ai.response.providerMetadata": _bedrock_metadata(3000),
        }
    )

    assert _costs(span)["prompt"] == pytest.approx(0.02625)


@pytest.mark.parametrize(
    "user_agent, prompt_cost",
    [
        # 10000 - 3000 at 3e-6, 3000 writes at 3.75e-6.
        ("ai/6.0.0", 0.03225),
        # 10000 at 3e-6 next to the writes.
        ("ai/5.0.303", 0.04125),
        (None, 0.04125),
    ],
)
def test_vercelai_bedrock_input_without_details_includes_the_cache_in_v6(
    user_agent, prompt_cost
):
    attributes = {
        **BEDROCK_CALL,
        "ai.operationId": "ai.generateText.doGenerate",
        "ai.usage.promptTokens": 10000,
        "ai.usage.completionTokens": 500,
        "ai.response.providerMetadata": _bedrock_metadata(3000),
    }
    if user_agent is not None:
        attributes["ai.request.headers.user-agent"] = user_agent

    span = _ingest(attributes)

    assert _costs(span)["prompt"] == pytest.approx(prompt_cost)


@pytest.mark.parametrize(
    "ttls, prompt_cost",
    [
        ({"1h": 3000}, 0.0336),
        ({"5m": 3000}, 0.02685),
        ({"5m": 0, "1h": 3000}, 0.0336),
        # Both TTLs on one span: the default rate.
        ({"5m": 1000, "1h": 2000}, 0.02685),
    ],
)
def test_vercelai_v6_bedrock_cache_writes_are_priced_at_their_ttl(ttls, prompt_cost):
    span = _ingest(
        {
            **BEDROCK_CALL,
            "ai.operationId": "ai.generateText.doGenerate",
            "ai.usage.inputTokens": 10000,
            "ai.usage.outputTokens": 500,
            "ai.usage.cachedInputTokens": 2000,
            "ai.usage.inputTokenDetails.cacheReadTokens": 2000,
            "ai.usage.inputTokenDetails.cacheWriteTokens": 3000,
            "ai.response.providerMetadata": _bedrock_metadata(3000, ttls),
        }
    )

    assert _costs(span)["prompt"] == pytest.approx(prompt_cost)


@pytest.mark.parametrize("ttl", [[], {}, None, 1])
def test_vercelai_bedrock_cache_writes_with_an_unknown_ttl_keep_the_default(ttl):
    details = [{"inputTokens": 1000, "ttl": ttl}, {"inputTokens": 2000, "ttl": "1h"}]
    span = _ingest(
        {
            **BEDROCK_CALL,
            "ai.operationId": "ai.generateText.doGenerate",
            "ai.usage.inputTokens": 10000,
            "ai.usage.outputTokens": 500,
            "ai.usage.inputTokenDetails.cacheReadTokens": 2000,
            "ai.usage.inputTokenDetails.cacheWriteTokens": 3000,
            "ai.response.providerMetadata": dumps(
                {"bedrock": {"usage": {"cacheDetails": details}}}
            ),
        }
    )

    assert _costs(span)["prompt"] == pytest.approx(0.02685)


@pytest.mark.parametrize(
    "metadata", ["not json", "[]", '{"bedrock": 1}', '{"bedrock": {"usage": []}}']
)
def test_vercelai_bedrock_ignores_malformed_metadata(metadata):
    span = _ingest(
        {
            **BEDROCK_CALL,
            "ai.operationId": "ai.generateText.doGenerate",
            "ai.usage.promptTokens": 5000,
            "ai.usage.completionTokens": 500,
            "ai.response.providerMetadata": metadata,
        }
    )

    assert _costs(span)["prompt"] == pytest.approx(0.015)
