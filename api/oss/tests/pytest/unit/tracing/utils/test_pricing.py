import subprocess
import sys

import litellm
import pytest
from agenta.sdk.agents.model_catalog import claude_model_catalog

from oss.src.core.tracing.utils.pricing import (
    MODEL_ALIASES,
    price_tokens,
    resolve_pricing_model,
)


@pytest.fixture(autouse=True)
def _fresh_pricing_caches():
    resolve_pricing_model.cache_clear()
    yield
    resolve_pricing_model.cache_clear()


@pytest.mark.parametrize(
    "model, expected",
    [
        ("claude-sonnet-4-5", "claude-sonnet-4-5"),
        ("gpt-4o", "gpt-4o"),
        ("GPT-4o", "gpt-4o"),
        ("openai/gpt-5.3-codex", "gpt-5.3-codex"),
        # OpenRouter-style ids: dotted version, provider prefix.
        ("anthropic/claude-sonnet-4.5", "claude-sonnet-4-5"),
        (
            "openrouter/anthropic/claude-sonnet-4.5",
            "openrouter/anthropic/claude-sonnet-4.5",
        ),
        ("amazon/nova-lite-v1", "openrouter/amazon/nova-lite-v1"),
        ("claude-sonnet-4-5-20990101", "claude-sonnet-4-5"),
        ("sonnet", MODEL_ALIASES["sonnet"]),
        ("sonnet[1m]", MODEL_ALIASES["sonnet"]),
        ("opus", MODEL_ALIASES["opus"]),
        ("haiku", MODEL_ALIASES["haiku"]),
        # Current Claude 5 family ids, in the spellings harnesses and OpenRouter send.
        ("claude-opus-5-6", "claude-opus-5-6"),
        ("claude-opus-5-5", "claude-opus-5-5"),
        ("claude-opus-5-5[1m]", "claude-opus-5-5"),
        ("anthropic/claude-opus-5.5", "claude-opus-5-5"),
        ("claude-opus-5", "claude-opus-5"),
        ("claude-sonnet-5", "claude-sonnet-5"),
        ("claude-sonnet-5-6", "claude-sonnet-5-6"),
        ("claude-sonnet-5-5", "claude-sonnet-5-5"),
        ("claude-sonnet-5-5[1m]", "claude-sonnet-5-5"),
        ("anthropic/claude-sonnet-5-5", "claude-sonnet-5-5"),
        ("anthropic/claude-sonnet-5.5", "claude-sonnet-5-5"),
        ("claude-fable-5-1", "claude-fable-5-1"),
        ("anthropic/claude-fable-5.1", "claude-fable-5-1"),
        ("claude-fable-5-2", "claude-fable-5-2"),
        ("anthropic/claude-fable-5-2", "claude-fable-5-2"),
        ("fable", MODEL_ALIASES["fable"]),
    ],
)
def test_resolve_pricing_model_finds_the_litellm_key(model, expected):
    assert resolve_pricing_model(model) == expected


@pytest.mark.parametrize(
    "model",
    [
        "totally-unknown-model",
        # Only litellm provider prefixes are stripped: a custom gateway keeps its own name.
        "my-gateway/gpt-5.3-codex",
        "my-gateway/claude-sonnet-4.5",
    ],
)
def test_resolve_pricing_model_returns_none_without_a_price(model):
    assert resolve_pricing_model(model) is None


@pytest.mark.parametrize(
    "entry",
    [entry for entry in claude_model_catalog().models if entry.resolved_id],
    ids=lambda entry: entry.id,
)
def test_every_claude_alias_prices_at_its_resolved_model(entry):
    assert resolve_pricing_model(entry.id) == entry.resolved_id


@pytest.mark.parametrize(
    "model, input_rate, output_rate",
    [
        # Anthropic list prices, USD per million tokens.
        ("claude-opus-5-6", 4.0, 20.0),
        ("claude-opus-5-5", 4.0, 20.0),
        ("claude-opus-5", 5.0, 25.0),
        ("claude-sonnet-5", 2.0, 10.0),
        ("claude-sonnet-5-6", 2.0, 10.0),
        ("claude-sonnet-5-5", 2.0, 10.0),
        ("sonnet", 2.0, 10.0),
        ("claude-fable-5-1", 10.0, 50.0),
        ("claude-fable-5-2", 8.0, 40.0),
        ("fable", 8.0, 40.0),
        ("haiku", 0.1, 0.5),
    ],
)
def test_claude_5_family_uses_the_anthropic_list_price(model, input_rate, output_rate):
    # 100k tokens stay at the base rate: some models bill more above 100k.
    prompt_cost, completion_cost = price_tokens(
        model=resolve_pricing_model(model),
        prompt_tokens=100_000,
        completion_tokens=100_000,
    )

    assert prompt_cost == pytest.approx(input_rate / 10)
    assert completion_cost == pytest.approx(output_rate / 10)


def test_a_model_only_the_catalog_prices_uses_the_catalog_price():
    # The bundled litellm map lacks gpt-6.2-sol; the catalog prices openai/gpt-6.2-sol at
    # $2 input, $10 output, $0.10 cache read, $2.50 cache write per million tokens.
    assert resolve_pricing_model("openai/gpt-6.2-sol") == "gpt-6.2-sol"

    prompt_cost, completion_cost = price_tokens(
        model="gpt-6.2-sol",
        prompt_tokens=3_000_000,
        completion_tokens=1_000_000,
        cache_read_tokens=1_000_000,
        cache_write_tokens=1_000_000,
    )
    assert prompt_cost == pytest.approx(2.0 + 0.1 + 2.5)
    assert completion_cost == pytest.approx(10.0)


def test_a_retired_catalog_model_keeps_its_price():
    # pi-ai 1.7.0 no longer lists Seed 1.6, and the bundled litellm map lacks it. The catalog
    # keeps it as a retired entry at $0.25 input and $2 output per million tokens, so a saved
    # agent that still runs it is priced.
    assert resolve_pricing_model("openrouter/bytedance-seed/seed-1.6") is not None

    prompt_cost, completion_cost = price_tokens(
        model=resolve_pricing_model("openrouter/bytedance-seed/seed-1.6"),
        prompt_tokens=1_000_000,
        completion_tokens=1_000_000,
    )
    assert prompt_cost == pytest.approx(0.25)
    assert completion_cost == pytest.approx(2.0)


def test_litellm_keeps_its_own_entries():
    # The Codex catalog prices gpt-5.6-luna at $1 input; litellm's own $0.20 stays. 100K
    # tokens stay below litellm's long-prompt tier.
    prompt_cost, _ = price_tokens(
        model=resolve_pricing_model("gpt-5.6-luna"),
        prompt_tokens=100_000,
        completion_tokens=0,
    )
    assert prompt_cost == pytest.approx(0.02)


def test_catalog_prices_skip_providers_litellm_does_not_know():
    # Catalog prices are registered on first use; price something so they are in place.
    resolve_pricing_model("gpt-6.2-sol")

    assert not any(key.startswith("openai-codex/") for key in litellm.model_cost)


def test_a_router_model_listed_at_zero_gets_no_price():
    assert resolve_pricing_model("openrouter/auto") is None


def test_anthropic_catalog_prices_bill_one_hour_cache_writes_at_twice_the_input():
    # claude-sonnet-5-5: $2 input, $0.10 cache read, $2.50 5-minute write, so $4 1-hour write.
    kwargs = dict(
        model="claude-sonnet-5-5",
        prompt_tokens=3_000_000,
        completion_tokens=0,
        cache_read_tokens=1_000_000,
        cache_write_tokens=1_000_000,
    )

    assert price_tokens(**kwargs)[0] == pytest.approx(2.0 + 0.1 + 2.5)
    assert price_tokens(**kwargs, one_hour_cache_writes=True)[0] == pytest.approx(
        2.0 + 0.1 + 4.0
    )


def test_resolve_pricing_model_is_cached():
    resolve_pricing_model("anthropic/claude-sonnet-4.5")
    resolve_pricing_model("anthropic/claude-sonnet-4.5")

    assert resolve_pricing_model.cache_info().hits == 1


def test_one_hour_cache_writes_use_the_one_hour_rate():
    # claude-sonnet-5: $2 input, $10 output, $0.20 cache read, $2.50 5-minute write,
    # $4 1-hour write per million tokens.
    kwargs = dict(
        model="claude-sonnet-5",
        prompt_tokens=3_000_000,
        completion_tokens=1_000_000,
        cache_read_tokens=1_000_000,
        cache_write_tokens=1_000_000,
    )

    assert price_tokens(**kwargs) == pytest.approx((2.0 + 0.2 + 2.5, 10.0))
    assert price_tokens(**kwargs, one_hour_cache_writes=True) == pytest.approx(
        (2.0 + 0.2 + 4.0, 10.0)
    )


def test_importing_the_pricing_module_does_not_import_litellm():
    # Importing litellm downloads its price table; the module must defer that to first use.
    code = (
        "import sys\n"
        "import oss.src.core.tracing.utils.pricing\n"
        "assert 'litellm' not in sys.modules, 'litellm imported at module import'\n"
    )
    subprocess.run([sys.executable, "-c", code], check=True)
