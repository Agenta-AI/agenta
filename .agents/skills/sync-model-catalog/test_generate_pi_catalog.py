# /// script
# requires-python = ">=3.11"
# dependencies = ["pytest"]
# ///
"""Unit tests for generate_pi_catalog.py.

Run from the repository root:
    uv run --no-project --with pytest pytest .agents/skills/sync-model-catalog/test_generate_pi_catalog.py
"""

import importlib.util
import json
from pathlib import Path

_HERE = Path(__file__).parent
_spec = importlib.util.spec_from_file_location(
    "generate_pi_catalog", _HERE / "generate_pi_catalog.py"
)
generator = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(generator)

KIMI = "openrouter/moonshotai/kimi-k3.1-pro"


def _upstream_kimi():
    return {
        "id": "moonshotai/kimi-k3.1-pro",
        "provider": "openrouter",
        "baseUrl": "https://openrouter.ai/api/v1",
        "type": "chat",
        "api": "openai-completions",
        "cost": {
            "input": 0.2403,
            "output": 8.4023,
            "cacheRead": 0.2,
            "cacheWrite": 0,
            "tiers": [{"inputTokensAbove": 256000, "input": 1, "output": 9}],
        },
        "contextWindow": 1048576,
    }


def test_a_held_price_replaces_the_upstream_base_rates_in_both_files():
    held = generator.HELD_PRICES[KIMI]["cost"]
    entry = generator.with_held_price("openrouter", _upstream_kimi())

    sdk = generator.sdk_entry("openrouter", entry)
    runner = generator.runner_entry(entry)

    assert sdk["pricing"]["input_per_mtok"] == held["input"]
    assert sdk["pricing"]["output_per_mtok"] == held["output"]
    assert {key: runner["cost"][key] for key in held} == held
    # Long-prompt tiers stay Pi's.
    assert runner["cost"]["tiers"] == _upstream_kimi()["cost"]["tiers"]


def test_a_model_without_a_held_price_keeps_the_upstream_price():
    entry = {**_upstream_kimi(), "id": "moonshotai/other"}
    assert generator.with_held_price("openrouter", entry) is entry


def test_every_held_price_has_a_reason():
    for model_id, held in generator.HELD_PRICES.items():
        assert held["reason"], model_id
        assert set(held["cost"]) == {"input", "output", "cacheRead", "cacheWrite"}


def test_the_committed_files_carry_the_held_price():
    held = generator.HELD_PRICES[KIMI]["cost"]
    sdk = json.loads(generator.SDK_FILE.read_text())
    runner = json.loads(generator.RUNNER_FILE.read_text())

    sdk_entry = next(model for model in sdk["models"] if model["id"] == KIMI)
    runner_entry = next(
        model
        for model in runner["providers"]["openrouter"]["models"]
        if model["id"] == "moonshotai/kimi-k3.1-pro"
    )
    assert sdk_entry["pricing"]["input_per_mtok"] == held["input"]
    assert {key: runner_entry["cost"][key] for key in held} == held
