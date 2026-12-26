"""The per-harness connection-capability table (the data behind ``/inspect``).

Locks what this project contributes: the REAL provider lists each harness reaches (Pi's eight
vault-mapped providers; Claude anthropic-only), the deployment surfaces it can consume in v1,
the two connection modes, the permissive default for an unknown harness, and the document shape
published on ``/inspect`` ``meta``.
"""

from __future__ import annotations

from agenta.sdk.agents.capabilities import (
    CLAUDE_MODEL_ALIASES,
    HARNESS_CONNECTION_CAPABILITIES,
    PI_SUBSCRIPTION_MODELS,
    PI_SUBSCRIPTION_PROVIDERS,
    PI_VAULT_PROVIDERS,
    harness_allows_deployment,
    harness_allows_mode,
    harness_allows_pair,
    harness_allows_provider,
    harness_capabilities_document,
)
from agenta.sdk.agents.model_catalog import model_catalog_entries
from agenta.sdk.utils.assets import supported_llm_models


def test_claude_is_anthropic_only():
    assert harness_allows_provider("claude", "anthropic") is True
    assert harness_allows_provider("claude", "openai") is False
    assert harness_allows_provider("claude", "OpenAI") is False  # case-insensitive


def test_pi_reaches_the_vault_providers_not_arbitrary_ones():
    for harness in ("pi_core",):
        # Real list, not "*": the eight vault-mapped providers are reachable...
        for provider in PI_VAULT_PROVIDERS:
            assert harness_allows_provider(harness, provider) is True
        # ...but an arbitrary unmapped provider is NOT (the old "*" wildcard is gone).
        assert harness_allows_provider(harness, "anything-custom") is False


def test_pi_reaches_the_openai_codex_subscription_provider():
    """The ChatGPT/Codex subscription provider is reachable (OAuth login, no vault key).

    Without this, an ``openai-codex`` model fails the agent-layer pre-resolve provider check
    even though the runner drives the subscription fine. ``self_managed`` is the subscription
    path; the provider must be allowed for that mode to ever reach the runner.
    """
    for harness in ("pi_core",):
        for provider in PI_SUBSCRIPTION_PROVIDERS:
            assert harness_allows_provider(harness, provider) is True
        assert harness_allows_provider(harness, "openai-codex") is True
        # case-insensitive, like the vault providers
        assert harness_allows_provider(harness, "OpenAI-Codex") is True
        # the subscription is a Pi reach only; Claude stays anthropic-only
        assert harness_allows_provider("claude", "openai-codex") is False


def test_unknown_harness_is_closed():
    # An unmapped harness gets no capability: fail closed, not permissive.
    assert harness_allows_provider("some-future-harness", "openai") is False
    assert harness_allows_mode("some-future-harness", "agenta") is False
    assert harness_allows_deployment("some-future-harness", "bedrock") is False


def test_two_modes_supported_on_all_known_harnesses():
    for harness in HARNESS_CONNECTION_CAPABILITIES:
        # Every harness supports the managed `agenta` mode and the `self_managed` subscription mode
        # (Codex reaches its ChatGPT/Codex subscription OAuth via the mounted CODEX_HOME login).
        assert harness_allows_mode(harness, "agenta") is True
        assert harness_allows_mode(harness, "self_managed") is True
        # The removed `default` mode is no longer supported.
        assert harness_allows_mode(harness, "default") is False
    assert harness_allows_mode("pi_core", "bogus") is False


def test_openai_harnesses_consume_direct_and_custom_deployment_in_v1():
    # Pi and Codex publish `custom` (the OpenAI-compatible surface) alongside `direct` so the UI
    # can surface those connections. Pi also consumes Bedrock, for Claude through the gateway;
    # the other cloud surfaces remain unconsumed. The openai-only pairing on `custom` is
    # enforced by `harness_allows_pair`, not this per-axis list.
    for harness in ("pi_core",):
        assert harness_allows_deployment(harness, "direct") is True
        assert harness_allows_deployment(harness, "custom") is True
        assert harness_allows_deployment(harness, "bedrock") is True
        assert harness_allows_pair(harness, "anthropic", "bedrock") is True
        for deployment in ("vertex_ai", "azure"):
            assert harness_allows_deployment(harness, deployment) is False


def test_resolved_pair_validation_matches_decision_3_table():
    # Every row of design Decision 3's allowed-pairs table.
    for harness in ("pi_core",):
        # Pi + openai + direct/custom -> allowed.
        assert harness_allows_pair(harness, "openai", "direct") is True
        assert harness_allows_pair(harness, "openai", "custom") is True
        # An OpenAI-compatible harness + arbitrary family + custom -> rejected, even for
        # a family Pi otherwise reaches directly (anthropic).
        assert harness_allows_pair(harness, "anthropic", "custom") is False
        assert harness_allows_pair(harness, "anything-custom", "custom") is False
        # A family the harness cannot reach at all is rejected on any deployment.
        assert harness_allows_pair(harness, "anything-custom", "direct") is False

    # Claude + anthropic + direct/custom -> allowed; the cloud surfaces it consumes too.
    for deployment in ("direct", "custom", "bedrock", "vertex_ai", "vertex"):
        assert harness_allows_pair("claude", "anthropic", deployment) is True
    # Claude + openai + custom -> rejected (Claude reaches anthropic only).
    assert harness_allows_pair("claude", "openai", "custom") is False
    assert harness_allows_pair("claude", "openai", "direct") is False

    # Unknown harness -> rejected for any pair (closed, not permissive).
    assert harness_allows_pair("some-future-harness", "openai", "direct") is False
    assert harness_allows_pair("some-future-harness", "openai", "custom") is False


def test_claude_consumes_custom_gateway_bedrock_and_vertex():
    for deployment in ("direct", "custom", "bedrock", "vertex_ai", "vertex"):
        assert harness_allows_deployment("claude", deployment) is True
    assert harness_allows_deployment("claude", "azure") is False


def test_capabilities_document_shape():
    doc = harness_capabilities_document()
    assert set(doc) == {"pi_core", "claude", "codex", "mock"}
    assert doc["claude"]["providers"] == ["anthropic"]
    assert doc["claude"]["model_selection"] == "alias"
    assert doc["pi_core"]["providers"] == list(PI_VAULT_PROVIDERS) + list(
        PI_SUBSCRIPTION_PROVIDERS
    )
    assert doc["pi_core"]["connection_modes"] == ["agenta", "self_managed"]
    assert doc["pi_core"]["deployments"] == ["direct", "custom", "bedrock"]
    assert doc["claude"]["deployments"] == [
        "direct",
        "custom",
        "bedrock",
        "vertex_ai",
        "vertex",
    ]
    assert doc["claude"]["mcp"] == {
        "user_servers": {
            "connection_types": ["http"],
            "credentials": ["none", "header_secret_refs"],
        }
    }
    assert doc["codex"]["mcp"] == {
        "user_servers": {
            "connection_types": ["http"],
            "credentials": ["none", "header_secret_refs"],
        }
    }
    assert doc["pi_core"]["mcp"] == {
        "user_servers": {
            "connection_types": ["http"],
            "credentials": ["none", "header_secret_refs"],
        }
    }


def test_real_harnesses_publish_user_mcp_servers():
    """Pi drives gateway MCP servers through its extension, so it must publish the capability.

    The frontend hides the whole "MCP servers" section when the selected harness does not
    publish ``mcp.user_servers``; Pi omitting it hid servers that in fact run.
    """
    doc = harness_capabilities_document()
    for harness in ("pi_core", "claude", "codex"):
        assert doc[harness]["mcp"]["user_servers"]["connection_types"] == ["http"]
    # The offline QA harness never connects to external MCP servers.
    assert "mcp" not in doc["mock"]


def test_every_harness_publishes_a_models_map():
    doc = harness_capabilities_document()
    for harness in ("pi_core", "claude"):
        assert isinstance(doc[harness]["models"], dict)
        assert doc[harness]["models"], f"{harness} has an empty models map"


def _pi_catalog_id(provider: str, model_id: str) -> str:
    return model_id if model_id.startswith(f"{provider}/") else f"{provider}/{model_id}"


def test_pi_models_are_the_shared_catalog_ids_pi_can_run():
    # Each Pi harness publishes, per vault provider, the shared catalog's ids that Pi's own model
    # catalog carries, plus the subscription/OAuth providers' explicit ids (which the shared
    # catalog does not list).
    pi_ids = {entry["id"] for entry in model_catalog_entries("pi_core")}
    for harness in ("pi_core",):
        models = HARNESS_CONNECTION_CAPABILITIES[harness].models
        # The published providers are the vault-mapped ones plus the subscription providers.
        assert set(models) == set(PI_VAULT_PROVIDERS) | set(PI_SUBSCRIPTION_PROVIDERS)
        for provider in PI_VAULT_PROVIDERS:
            # Shared catalog order and spelling (most are provider-prefixed like
            # ``anthropic/...``, but some providers, e.g. openai, list bare ids like ``gpt-5.5``).
            assert models[provider] == [
                model_id
                for model_id in supported_llm_models[provider]
                if _pi_catalog_id(provider, model_id) in pi_ids
            ]
        for provider, ids in PI_SUBSCRIPTION_MODELS.items():
            # The subscription providers carry their explicit ids and are NOT in the shared
            # catalog (they authenticate via OAuth, not a vault provider_key).
            assert models[provider] == list(ids)
            assert provider not in supported_llm_models


def test_pi_chatgpt_models_exclude_ids_a_chatgpt_account_refuses():
    # Pi's catalog still lists these under ``openai-codex``, but a ChatGPT login refuses them
    # with "not supported when using Codex with a ChatGPT account", so the picker must not offer
    # them.
    models = HARNESS_CONNECTION_CAPABILITIES["pi_core"].models["openai-codex"]
    assert "gpt-5.5" not in models
    assert "gpt-5.3-codex-spark" not in models


def test_every_published_pi_model_is_one_pi_accepts():
    # Pi selects only models its pinned pi-ai catalog carries; anything else fails at run time.
    pi_ids = {entry["id"] for entry in model_catalog_entries("pi_core")}
    caps = HARNESS_CONNECTION_CAPABILITIES["pi_core"]
    for field in (caps.models, caps.default_models):
        for provider, ids in field.items():
            for model_id in ids:
                assert _pi_catalog_id(provider, model_id) in pi_ids, (
                    provider,
                    model_id,
                )


def test_pi_publishes_current_models_for_both_openai_providers():
    gpt_6 = [
        "gpt-6.2-astra",
        "gpt-6.2-sol",
        "gpt-6.1-terra",
        "gpt-6-astra",
        "gpt-6.1-sol",
        "gpt-6-sol",
        "gpt-6-luna",
    ]
    gpt_5_6 = ["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"]

    for harness in ("pi_core",):
        models = HARNESS_CONNECTION_CAPABILITIES[harness].models
        assert models["openai"][:10] == gpt_6 + gpt_5_6
        # The ChatGPT subscription set follows the Pi catalog (pi-ai 1.11.0 adds GPT-6.3
        # Astra to `openai-codex`; GPT-6.1 Sol stays the Codex default).
        codex = models["openai-codex"]
        assert codex[:8] == [
            "gpt-6.1-sol",
            "gpt-6.3-astra",
            "gpt-6.2-sol",
            "gpt-6.2-astra",
            "gpt-6.1-terra",
            "gpt-6-sol",
            "gpt-6-astra",
            "gpt-6-luna",
        ]
        assert codex[8:11] == gpt_5_6
        assert "openrouter/openai/gpt-6-luna" in models["openrouter"]
        assert "gpt-5.4" not in codex and "gpt-5.4-mini" not in codex
        for provider in ("openai", "openai-codex"):
            assert "gpt-5.6" not in models[provider]


def test_claude_models_are_the_alias_set_under_anthropic():
    models = HARNESS_CONNECTION_CAPABILITIES["claude"].models
    assert set(models) == {"anthropic"}
    assert models["anthropic"] == list(CLAUDE_MODEL_ALIASES)
    # Exact harness config values: the tier aliases the pinned build lists for every login.
    assert "opus" in models["anthropic"]
    assert "fable" in models["anthropic"]
    # The pinned build lists no concrete Fable value for an API key.
    assert "claude-fable-5-2" not in models["anthropic"]
    assert "claude-fable-5-1" not in models["anthropic"]
    assert all("/" not in alias for alias in models["anthropic"])


def test_models_round_trip_as_a_plain_dict():
    doc = harness_capabilities_document()
    # The published document is plain JSON-able dicts/lists, no model objects.
    for harness, entry in doc.items():
        assert isinstance(entry, dict)
        assert isinstance(entry["models"], dict)
        for provider, ids in entry["models"].items():
            assert isinstance(provider, str)
            assert isinstance(ids, list)
            assert all(isinstance(model_id, str) for model_id in ids)


def test_hosted_subscription_pairs_need_no_new_capability():
    # A hosted subscription run resolves to `self_managed` plus a provider family the harness
    # already publishes. If either pair ever closed, every subscription run would fail the
    # post-resolve capability check, so pin both.
    for harness, provider in (("pi_core", "openai-codex"), ("codex", "openai")):
        assert harness_allows_mode(harness, "self_managed") is True
        assert harness_allows_provider(harness, provider) is True
        assert harness_allows_pair(harness, provider, "direct") is True
