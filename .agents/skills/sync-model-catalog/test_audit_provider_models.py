"""Unit tests for the recommended-model rules of `audit_provider_models.py`.

Run: uv run --with pytest pytest .agents/skills/sync-model-catalog/test_audit_provider_models.py
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import audit_provider_models as audit  # noqa: E402

# Shapes as models.dev v2 returns them, trimmed to the fields the rules read.
GOOGLE = {
    "gemini-4-carbon": {"type": "chat", "release_date": "2026-11-10"},
    "gemini-5-carbon-preview": {"type": "chat", "release_date": "2026-11-30"},
    "gemini-4-neon": {"type": "chat", "release_date": "2026-11-18"},
    "gemini-3.8-flash": {"type": "chat", "release_date": "2026-09-02"},
    "gemini-3.9-flash": {
        "type": "chat",
        "release_date": "2026-11-29",
        "status": "beta",
    },
    "gemini-3.7-flash": {
        "type": "chat",
        "release_date": "2026-08-13",
        "status": "deprecated",
    },
    "gemini-flash-latest": {"type": "chat", "release_date": "2026-09-02"},
    "gemini-4-krypton": {
        "type": "chat",
        "release_date": "2026-11-20",
        "family": "gemini",
    },
    "gemini-3.8-flash-tts": {"type": "speech", "release_date": "2026-09-22"},
}
GOOGLE_CATALOG = {
    "gemini/gemini-4-carbon",
    "gemini/gemini-5-carbon-preview",
    "gemini/gemini-4-neon",
    "gemini/gemini-3.8-flash",
    "gemini/gemini-3.9-flash",
    "gemini/gemini-flash-latest",
    "gemini/gemini-4-krypton",
}


def test_newest_stable_model_per_tier_in_tier_order():
    proposal = audit.tier_proposal("gemini", GOOGLE, GOOGLE_CATALOG, [])

    assert proposal["proposed"] == [
        "gemini/gemini-3.8-flash",
        "gemini/gemini-4-carbon",
        "gemini/gemini-4-neon",
    ]


def test_a_preview_is_skipped_and_the_newest_stable_model_kept():
    proposal = audit.tier_proposal("gemini", GOOGLE, GOOGLE_CATALOG, [])

    assert proposal["tiers"]["largest"] == "gemini/gemini-4-carbon"
    assert proposal["tiers"]["balanced"] == "gemini/gemini-3.8-flash"
    assert proposal["skipped_preview"] == [
        "gemini/gemini-5-carbon-preview",
        "gemini/gemini-3.9-flash",
    ]


def test_an_unknown_family_is_reported_and_an_ignored_alias_is_not():
    proposal = audit.tier_proposal("gemini", GOOGLE, GOOGLE_CATALOG, [])

    assert [item["id"] for item in proposal["unplaced"]] == ["gemini/gemini-4-krypton"]


def test_a_newer_model_the_catalog_lacks_waits_for_pi():
    catalog = (GOOGLE_CATALOG - {"gemini/gemini-4-neon"}) | {"gemini/gemini-3.9-neon"}
    models = {
        **GOOGLE,
        "gemini-3.9-neon": {"type": "chat", "release_date": "2026-01-01"},
    }

    proposal = audit.tier_proposal("gemini", models, catalog, [])

    assert proposal["not_in_catalog"] == ["gemini/gemini-4-neon"]
    assert "large" not in proposal["tiers"]


def test_openai_variants_and_umbrella_ids_are_never_recommended():
    models = {
        "gpt-6.2-astra": {"type": "chat", "release_date": "2026-11-17"},
        "gpt-6.2-astra-healthcare": {"type": "chat", "release_date": "2026-11-24"},
        "gpt-6.2": {"type": "chat", "release_date": "2026-11-25"},
        "gpt-6-luna": {"type": "chat", "release_date": "2026-09-22"},
        "gpt-5.4-mini": {"type": "chat", "release_date": "2026-03-17"},
    }
    catalog = {f"openai/{model_id}" for model_id in models}

    proposal = audit.tier_proposal("openai", models, catalog, [])

    assert proposal["proposed"] == ["openai/gpt-6.2-astra", "openai/gpt-6-luna"]
    assert proposal["unplaced"] == []


def test_openrouter_keeps_the_response_order():
    live = [{"id": f"vendor/model-{n}", "name": f"Model {n}"} for n in range(12)]
    live[0], live[1] = live[1], live[0]
    catalog = {f"openrouter/{model['id']}" for model in live} - {
        "openrouter/vendor/model-3"
    }

    proposal = audit.openrouter_proposal(live, catalog, [])

    assert proposal["proposed"][:3] == [
        "openrouter/vendor/model-1",
        "openrouter/vendor/model-0",
        "openrouter/vendor/model-2",
    ]
    assert len(proposal["proposed"]) == audit.OPENROUTER_SIZE
    assert proposal["not_in_catalog"] == ["openrouter/vendor/model-3"]


def test_anthropic_newest_active_model_per_line():
    live = [
        {"id": "claude-fable-5-2", "line": "fable", "lifecycle": "active"},
        {"id": "claude-haiku-5-5", "line": "haiku", "lifecycle": "active"},
        {"id": "claude-mythos-1", "line": "mythos", "lifecycle": "active"},
        {"id": "claude-opus-5-5", "line": "opus", "lifecycle": "deprecated"},
        {"id": "claude-opus-5", "line": "opus", "lifecycle": "active"},
        {"id": "claude-fable-5-1", "line": "fable", "lifecycle": "active"},
    ]
    catalog = {f"anthropic/{model['id']}" for model in live}

    proposal = audit.anthropic_proposal(live, catalog, [])

    assert proposal["proposed"] == [
        "anthropic/claude-fable-5-2",
        "anthropic/claude-opus-5",
        "anthropic/claude-haiku-5-5",
    ]  # no active sonnet in this sample
    assert proposal["unplaced"] == [
        {"id": "anthropic/claude-mythos-1", "line": "mythos"}
    ]


def test_supported_lists_only_gain_models_except_openrouter():
    providers = {
        "openai": {"status": "checked", "proposed": ["openai/gpt-6.2-astra"]},
        "gemini": {"status": "checked", "proposed": ["gemini/gemini-4-neon"]},
        "anthropic": {"status": "not_checked"},
        "openrouter": {"status": "checked", "proposed": ["openrouter/a/b"]},
    }
    supported = {
        "openai": ["gpt-6.2-astra", "gpt-4o"],
        "gemini": ["gemini/gemini-2.5-pro"],
        "openrouter": ["openrouter/c/d"],
    }

    changes = audit.supported_changes(providers, supported)

    assert changes == {
        "gemini": {"add": ["gemini/gemini-4-neon"]},
        "openrouter": {"current": ["openrouter/c/d"], "proposed": ["openrouter/a/b"]},
    }


def test_nothing_changed_when_the_proposal_equals_the_lists():
    proposal = audit.build(
        openrouter_live=[{"id": "a/b"}],
        models_dev={
            "openai": {"models": {"gpt-6-luna": {"type": "chat", "release_date": "x"}}},
            "google": {"models": {}},
        },
        anthropic_live=None,
        catalog={"openrouter/a/b", "openai/gpt-6-luna"},
        defaults={
            "openrouter": ["openrouter/a/b"],
            "openai": ["openai/gpt-6-luna"],
            "gemini": [],
            "anthropic": ["anthropic/claude-fable-5-2"],
        },
        supported={"openrouter": ["openrouter/a/b"], "openai": ["gpt-6-luna"]},
    )

    assert proposal["providers"]["anthropic"]["status"] == "not_checked"
    assert proposal["supported_llm_models"] == {}
    assert all(
        p["proposed"] == p["current"]
        for p in proposal["providers"].values()
        if p["status"] == "checked"
    )


def test_openrouter_never_proposes_a_free_variant():
    live = [{"id": "vendor/big:free"}, {"id": "vendor/big"}]
    catalog = {"openrouter/vendor/big:free", "openrouter/vendor/big"}

    proposal = audit.openrouter_proposal(live, catalog, [])

    assert proposal["proposed"] == ["openrouter/vendor/big"]


def test_the_first_model_of_each_provider_is_the_balanced_one():
    models = {
        "gemini-4-carbon": {"type": "chat", "release_date": "2026-11-10"},
        "gemini-3.8-flash": {"type": "chat", "release_date": "2026-09-02"},
        "gemini-3.8-flash-lite": {"type": "chat", "release_date": "2026-09-20"},
    }
    gemini = audit.tier_proposal("gemini", models, {f"gemini/{m}" for m in models}, [])
    openai_models = {
        "gpt-6.2-astra": {"type": "chat", "release_date": "2026-11-17"},
        "gpt-6.1-terra": {"type": "chat", "release_date": "2026-10-26"},
    }
    openai = audit.tier_proposal(
        "openai", openai_models, {f"openai/{m}" for m in openai_models}, []
    )
    live = [
        {"id": "claude-fable-5-2", "line": "fable", "lifecycle": "active"},
        {"id": "claude-sonnet-5-5", "line": "sonnet", "lifecycle": "active"},
    ]
    anthropic = audit.anthropic_proposal(
        live, {f"anthropic/{m['id']}" for m in live}, []
    )
    openrouter = audit.openrouter_proposal(
        [{"id": "v/top:free"}, {"id": "v/next"}],
        {"openrouter/v/top:free", "openrouter/v/next"},
        [],
    )

    assert gemini["proposed"][0] == "gemini/gemini-3.8-flash"
    assert openai["proposed"][0] == "openai/gpt-6.1-terra"
    assert anthropic["proposed"][0] == "anthropic/claude-sonnet-5-5"
    assert openrouter["proposed"][0] == "openrouter/v/next"
    for provider, tiers in audit.TIERS.items():
        assert tiers[0][0] == "balanced", provider
    assert audit.ANTHROPIC_LINES[0] == "sonnet"


SOURCE = """from typing import Dict, List

PROVIDER_DEFAULT_MODELS: Dict[str, List[str]] = {
    # An old comment that the rule makes wrong.
    "openai": [
        "openai/gpt-6-astra",
        "openai/gpt-6-sol",
    ],
    # Hand-kept.
    "mistral": [
        "mistral/mistral-medium-latest",
    ],
}
"""


def test_apply_rewrites_a_changed_list_and_its_comment_only():
    proposal = {
        "providers": {
            "openai": {
                "status": "checked",
                "current": ["openai/gpt-6-astra", "openai/gpt-6-sol"],
                "proposed": ["openai/gpt-6.2-astra", "openai/gpt-6-luna"],
            }
        },
        "supported_llm_models": {},
    }

    capabilities, _ = audit.apply(
        proposal, SOURCE, "", ["openai/gpt-6-luna"], "2026-12-02"
    )

    assert capabilities == SOURCE.replace(
        """    # An old comment that the rule makes wrong.
    "openai": [
        "openai/gpt-6-astra",
        "openai/gpt-6-sol",
    ],""",
        """    # Set by audit_provider_models.py on 2026-12-02: the newest stable OpenAI model of each
    # tier, from models.dev.
    "openai": [
        "openai/gpt-6.2-astra",
    ],""",
    )


def test_apply_adds_prompt_models_at_the_end_of_the_list():
    assets = (
        'supported_llm_models = {\n    "gemini": [\n        "gemini/a",\n    ],\n}\n'
    )
    proposal = {
        "providers": {},
        "supported_llm_models": {"gemini": {"add": ["gemini/b"]}},
    }

    _, written = audit.apply(proposal, "", assets, [], "2026-12-02")

    assert written == assets.replace(
        '"gemini/a",\n', '"gemini/a",\n        "gemini/b",\n'
    )


def test_an_exclusion_retry_undoes_an_earlier_apply_of_the_same_proposal():
    proposal = {
        "providers": {
            "openai": {
                "status": "checked",
                "current": ["openai/gpt-6-astra", "openai/gpt-6-sol"],
                "proposed": [
                    "openai/gpt-6.2-astra",
                    "openai/gpt-6-astra",
                    "openai/gpt-6-sol",
                ],
            }
        },
        "supported_llm_models": {"openai": {"add": ["openai/gpt-6.2-astra"]}},
    }
    assets = (
        'supported_llm_models = {\n    "openai": [\n        "openai/a",\n    ],\n}\n'
    )

    first, assets_first = audit.apply(proposal, SOURCE, assets, [], "2026-12-02")
    retry, assets_retry = audit.apply(
        proposal, first, assets_first, ["openai/gpt-6.2-astra"], "2026-12-02"
    )

    assert audit._dict_list(retry, "PROVIDER_DEFAULT_MODELS", "openai") == [
        "openai/gpt-6-astra",
        "openai/gpt-6-sol",
    ]
    assert assets_retry == assets_first
    assert assets_first.count("openai/gpt-6.2-astra") == 1


OVERLAY = """{
  "schema_version": "1",
  "overlay": {
    "openai/gpt-6-luna": {
      "label": "GPT-6 Luna",
      "ratings": {"cost": 5, "intelligence": 3, "speed": 5}
    }
  },
  "additions": []
}
"""


def test_overlay_drafts_keep_the_hand_format():
    text = audit.apply_overlay(
        OVERLAY,
        {
            "openai/gpt-6-luna": {
                "tagline": "Small, low cost",
                "description": "Small and fast.",
            },
            "gemini/gemini-4-neon": {
                "ratings": {"cost": 2, "intelligence": 5, "speed": 3}
            },
        },
    )

    assert '      "ratings": {"cost": 5, "intelligence": 3, "speed": 5}\n' in text
    assert '      "ratings": {"cost": 2, "intelligence": 5, "speed": 3}\n' in text
    assert json.loads(text)["overlay"]["openai/gpt-6-luna"] == {
        "label": "GPT-6 Luna",
        "tagline": "Small, low cost",
        "description": "Small and fast.",
        "ratings": {"cost": 5, "intelligence": 3, "speed": 5},
    }
    assert text.endswith('  },\n  "additions": []\n}\n')


def test_openrouter_keeps_the_current_order_when_only_usage_moved():
    live = [{"id": "v/b"}, {"id": "v/a"}, {"id": "v/c"}]
    catalog = {f"openrouter/{model['id']}" for model in live}
    current = ["openrouter/v/a", "openrouter/v/b", "openrouter/v/c"]

    proposal = audit.openrouter_proposal(live, catalog, current)

    assert proposal["proposed"] == current
    assert proposal["usage_order"][0] == "openrouter/v/b"


def test_openrouter_keeps_the_first_model_only_while_it_is_in_the_top_3():
    live = [{"id": "v/free:free"}] + [{"id": f"v/m{n}"} for n in range(5)]
    catalog = {f"openrouter/{model['id']}" for model in live}
    ranked = [f"openrouter/v/m{n}" for n in range(5)]

    third = audit.openrouter_proposal(live, catalog, [ranked[2], *ranked[:2]])
    fourth = audit.openrouter_proposal(live, catalog, [ranked[3], *ranked[:3]])
    fourth_same_set = audit.openrouter_proposal(
        live, catalog, [ranked[3], ranked[4], ranked[2], ranked[1], ranked[0]]
    )
    gone = audit.openrouter_proposal(live, catalog, ["openrouter/v/gone", ranked[1]])

    assert third["proposed"] == [ranked[2], ranked[0], ranked[1], *ranked[3:]]
    assert fourth["proposed"] == ranked
    assert fourth_same_set["proposed"] == [
        ranked[0],
        ranked[3],
        ranked[4],
        ranked[2],
        ranked[1],
    ]
    assert gone["proposed"][0] == ranked[0]
    assert third["first_rank"] == 3
    assert fourth["first_rank"] == 4
    assert gone["first_rank"] is None


def test_the_first_model_change_says_where_the_old_first_model_ranks_now():
    live = [{"id": f"v/m{n}"} for n in range(6)]
    catalog = {f"openrouter/{model['id']}" for model in live}
    ranked = [f"openrouter/v/m{n}" for n in range(6)]
    fifth = audit.openrouter_proposal(live, catalog, [ranked[4], *ranked[:4]])
    gone = audit.openrouter_proposal(live, catalog, ["openrouter/v/gone", ranked[0]])
    held = audit.openrouter_proposal(live, catalog, [ranked[1], ranked[0]])

    def reason(provider_proposal, exclude=()):
        changes = audit.recommended_changes(
            {"providers": {"openrouter": provider_proposal}}, list(exclude)
        )
        return changes["openrouter"]["first_reason"]

    assert reason(fifth) == (
        "`openrouter/v/m4` is now 5th by usage, outside the top 3, so the most used "
        "model, `openrouter/v/m0`, becomes first"
    )
    assert reason(gone) == (
        "`openrouter/v/gone` is not in the ranked list of eligible models, so the "
        "most used model, `openrouter/v/m0`, becomes first"
    )
    # Holding out a model that usage already moved down does not change the winner.
    assert reason(fifth, exclude=[ranked[4]]) == (
        "`openrouter/v/m4` is now 5th by usage, outside the top 3, so the most used "
        "model, `openrouter/v/m0`, becomes first"
    )
    lone = {"status": "checked", "current": ["a/x"], "proposed": ["a/x"]}
    assert reason(lone, exclude=["a/x"]) == (
        "every proposed model is held out by an open owner item, "
        "so no model is recommended"
    )
    assert reason(held) is None
    assert reason(held, exclude=[ranked[1]]) == (
        "`openrouter/v/m1` is held out by an open owner item, so `openrouter/v/m0` "
        "becomes first"
    )


def test_recommended_changes_name_what_enters_and_leaves_each_list():
    proposal = {
        "providers": {
            "openai": {
                "status": "checked",
                "current": ["openai/gpt-6.2-astra", "openai/gpt-6-sol"],
                "proposed": [
                    "openai/gpt-6.1-terra",
                    "openai/gpt-6.2-astra",
                    "openai/gpt-6-luna",
                ],
            },
            "anthropic": {"status": "not_checked"},
        }
    }

    changes = audit.recommended_changes(proposal, ["openai/gpt-6-luna"])

    assert changes == {
        "openai": {
            "before": ["openai/gpt-6.2-astra", "openai/gpt-6-sol"],
            "after": ["openai/gpt-6.1-terra", "openai/gpt-6.2-astra"],
            "added": ["openai/gpt-6.1-terra"],
            "removed": ["openai/gpt-6-sol"],
            "excluded": ["openai/gpt-6-luna"],
            "first_before": "openai/gpt-6.2-astra",
            "first_after": "openai/gpt-6.1-terra",
            "first_reason": "the tier rule of step 4 puts `openai/gpt-6.1-terra` first",
        }
    }


def test_the_gemini_default_is_the_newest_flash_that_is_not_lite():
    models = {
        "gemini-3.8-flash": {"type": "chat", "release_date": "2026-09-02"},
        "gemini-4-flash": {"type": "chat", "release_date": "2026-12-01"},
        "gemini-4-flash-lite": {"type": "chat", "release_date": "2026-12-02"},
        "gemini-4-hydrogen": {"type": "chat", "release_date": "2026-12-02"},
    }

    proposal = audit.tier_proposal(
        "gemini", models, {f"gemini/{m}" for m in models}, []
    )

    assert proposal["proposed"][0] == "gemini/gemini-4-flash"
    assert proposal["tiers"]["small"] == "gemini/gemini-4-flash-lite"


def test_gemini_helium_is_the_everyday_tier_after_hydrogen():
    models = {
        "gemini-4-hydrogen": {"type": "chat", "release_date": "2026-11-18"},
        "gemini-helium": {"type": "chat", "release_date": "2026-12-18"},
    }

    proposal = audit.tier_proposal(
        "gemini", models, {f"gemini/{m}" for m in models}, []
    )

    assert proposal["tiers"]["everyday"] == "gemini/gemini-helium"
    assert proposal["unplaced"] == []
