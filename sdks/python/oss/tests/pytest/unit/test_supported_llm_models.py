"""
Tests that all models in `supported_llm_models` are recognised by litellm.

litellm.model_cost is the authoritative model registry (mirrors models.litellm.ai).
Each model must appear there either:
  - directly (e.g. "gpt-4o", "gemini/gemini-2.5-pro"), or
  - after stripping the provider prefix (e.g. "anthropic/claude-3-5-sonnet-20241022"
    lives in litellm as "claude-3-5-sonnet-20241022").

Run:
    pytest sdk/oss/tests/pytest/unit/test_supported_llm_models.py -v
"""

import pytest

try:
    import litellm

    LITELLM_AVAILABLE = True
    LITELLM_MODEL_COST: set = set(litellm.model_cost.keys())
except ImportError:
    LITELLM_AVAILABLE = False
    LITELLM_MODEL_COST = set()

from agenta.sdk.assets import supported_llm_models


def _model_exists_in_litellm(model: str) -> bool:
    """
    Return True if *model* is known to litellm.

    Strategy:
    1. Direct lookup in litellm.model_cost.
    2. Strip the first path segment and retry.
       Covers providers like Anthropic where Agenta stores
       "anthropic/claude-X" but litellm indexes costs as "claude-X".
    """
    if model in LITELLM_MODEL_COST:
        return True
    if "/" in model:
        without_prefix = model.split("/", 1)[1]
        if without_prefix in LITELLM_MODEL_COST:
            return True
    return False


def _all_models():
    """Yield (model, provider) pairs for every entry in supported_llm_models."""
    for provider, models in supported_llm_models.items():
        for model in models:
            yield model, provider


# OpenRouter's catalog moves ahead of litellm's vendored `model_cost` snapshot: our list
# tracks OpenRouter's current top-used models, which routinely include ids the pinned
# litellm build hasn't indexed yet. For that provider a miss is an expected lag, not a bug,
# so it is reported as xfail (still runs, still flags a typo'd id via the structural check
# below) instead of failing CI. Every other provider must resolve in litellm exactly.
_LITELLM_LAGGING_PROVIDERS = {"openrouter"}


def _agent_catalog_ids() -> set:
    """Every model id the agent-side catalog (Pi's vendored list) knows.

    A second, independently-sourced registry. An id present there but absent from litellm's
    pinned `model_cost` is a snapshot lag, not a typo — which is the distinction this test
    exists to make.
    """
    try:
        from agenta.sdk.agents.model_catalog import pi_model_catalog

        # Inside the guard as well: this runs at import, so an exception here would fail
        # collection of the whole module instead of degrading to an empty set.
        return {entry.id for entry in pi_model_catalog().models}
    except Exception:  # pragma: no cover - agent extras not installed
        return set()


_AGENT_CATALOG_IDS: set = _agent_catalog_ids()

# Ids checked against litellm's live price map when they were added, but carried neither by the
# map bundled with the pinned litellm (the tests pin it, see conftest.py) nor by the agent
# catalog. Remove an id once a litellm bump indexes it.
_KNOWN_LIVE_MAP_ONLY = {
    "gemini/gemini-4-argon",
    "gemini/gemini-4-carbon",
    "gemini/gemini-4-hydrogen",
    "gemini/gemini-4-neon",
    "gpt-5.6-cyber",
    "xai/grok-4.20-0309-non-reasoning",
}

# Ids that litellm dropped from both its bundled and its live price map (gone as of 1.106.2).
# Calls still route, but litellm has no cost data for them. Remove an id once the catalog
# drops or renames it.
_DROPPED_FROM_LITELLM = {
    "together_ai/deepseek-ai/DeepSeek-R1",
    "together_ai/meta-llama/Llama-3.2-3B-Instruct-Turbo",
    "together_ai/meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8",
    "together_ai/meta-llama/Meta-Llama-3.1-405B-Instruct-Turbo",
}


# Ids their provider no longer serves (Groq's model list, checked 2026-12-01), which neither
# litellm nor the agent catalog lists any more. Remove an id once the list drops it.
_RETIRED_BY_PROVIDER = {"groq/qwen/qwen3.6-27b"}


@pytest.mark.skipif(not LITELLM_AVAILABLE, reason="litellm not installed")
@pytest.mark.parametrize("model,provider", list(_all_models()))
def test_model_exists_in_litellm(model: str, provider: str) -> None:
    """Every model in supported_llm_models must exist in litellm's model registry."""
    found = _model_exists_in_litellm(model)
    if not found and provider in _LITELLM_LAGGING_PROVIDERS:
        # Structural guard even when we can't cost-check: the id must still be
        # `openrouter/<vendor>/<model>` so a typo'd prefix is caught here, not in prod.
        assert model.startswith(f"{provider}/") and model.count("/") >= 2, (
            f"Malformed OpenRouter id '{model}': expected 'openrouter/<vendor>/<model>'."
        )
        pytest.xfail(
            f"'{model}' not yet in this litellm build's model_cost (OpenRouter lag)"
        )
    if not found and model in _KNOWN_LIVE_MAP_ONLY:
        pytest.xfail(
            f"'{model}' is only in litellm's live price map, not the one bundled with this build"
        )
    if not found and model in _DROPPED_FROM_LITELLM:
        pytest.xfail(f"'{model}' was dropped from litellm's price maps")
    if not found and model in _RETIRED_BY_PROVIDER:
        pytest.xfail(f"'{model}' is no longer served by its provider")
    if not found and (
        model in _AGENT_CATALOG_IDS or f"{provider}/{model}" in _AGENT_CATALOG_IDS
    ):
        # Corroborated by the agent catalog, so the id is real and this litellm build simply
        # has not indexed it yet. Cost data will be missing until the pin moves.
        pytest.xfail(
            f"'{model}' not yet in this litellm build's model_cost "
            f"(present in the agent catalog, so this is snapshot lag)"
        )
    assert found, (
        f"Model '{model}' (provider: '{provider}') was not found in "
        f"litellm.model_cost.  It may be outdated or incorrectly named.  "
        f"Check https://models.litellm.ai/ for the current list."
    )
