"""Unit tests for `pi_dropped_models.py`.

Run: uv run --with pytest pytest .agents/skills/sync-model-catalog/test_pi_dropped_models.py
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from pi_dropped_models import dropped  # noqa: E402

PROVIDER_MAP = {
    "google": "gemini",
    "openai-codex": "openai-codex",
    "openrouter": "openrouter",
}


def test_dropped_ids_are_listed_in_agenta_spelling_per_provider():
    old = {
        "google": {"gemini-3.1-flash-lite-preview", "gemini-3.8-flash"},
        "openai-codex": {"gpt-5.3-codex", "gpt-6-luna"},
        "openrouter": {"a/gone", "a/kept"},
    }
    new = {
        "google": {"gemini-3.8-flash"},
        "openai-codex": {"gpt-6-luna"},
        "openrouter": {"a/kept"},
    }

    result = dropped(old, new, PROVIDER_MAP, {"a/gone"})

    assert result == {
        "gemini": [
            {"id": "gemini/gemini-3.1-flash-lite-preview", "still_served": None}
        ],
        "openai-codex": [{"id": "openai-codex/gpt-5.3-codex", "still_served": None}],
        "openrouter": [{"id": "openrouter/a/gone", "still_served": True}],
    }


def test_nothing_dropped_gives_an_empty_result():
    same = {"google": {"gemini-3.8-flash"}}

    assert dropped(same, same, PROVIDER_MAP, set()) == {}
