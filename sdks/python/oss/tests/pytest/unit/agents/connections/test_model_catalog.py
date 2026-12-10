"""The curated model-catalog schema, data files, and loader (design: model-catalog-schema).

Locks: the three JSON data files load and validate (including the 1-5 rating range), the Pi
overlay merges onto the generated facts without overwriting them, each Claude tier alias records the
model it runs, and ``capabilities.py`` publishes ``model_catalog`` ADDITIVELY next to the
unchanged ``models`` map.
"""

from __future__ import annotations

import pytest
from agenta.sdk.agents import model_catalog as model_catalog_module
from agenta.sdk.agents.capabilities import (
    CLAUDE_MODEL_ALIASES,
    CODEX_MODELS,
    HARNESS_CONNECTION_CAPABILITIES,
    MODEL_ID_ALIASES,
    PROVIDER_DEFAULT_MODELS,
    harness_catalog_document,
)
from agenta.sdk.agents.model_catalog import (
    _tagline_from_facts,
    ModelCatalogEntry,
    ModelRatings,
    claude_model_catalog,
    codex_model_catalog,
    load_claude_model_catalog,
    load_codex_model_catalog,
    load_pi_model_catalog,
    model_catalog_entries,
    model_input_modalities,
    pi_model_catalog,
)
from pydantic import ValidationError

_ALL_HARNESSES = ("pi_core", "claude", "codex")


def test_data_files_load_and_validate():
    pi = load_pi_model_catalog()
    claude = load_claude_model_catalog()
    codex = load_codex_model_catalog()
    assert pi.schema_version == "1"
    assert claude.schema_version == "1"
    assert codex.schema_version == "1"
    assert pi.models, "pi catalog is empty"
    assert claude.models, "claude catalog is empty"
    assert codex.models, "codex catalog is empty"
    # Every entry is a validated ModelCatalogEntry (pydantic enforced on load).
    assert all(isinstance(e, ModelCatalogEntry) for e in pi.models)
    assert all(isinstance(e, ModelCatalogEntry) for e in claude.models)
    assert all(isinstance(e, ModelCatalogEntry) for e in codex.models)


def test_every_codex_model_declares_image_input():
    entries = codex_model_catalog().models
    assert entries, "codex catalog is empty"
    assert all(entry.modalities and "image" in entry.modalities for entry in entries)


def test_ratings_are_enforced_1_to_5():
    # Valid boundaries construct.
    ModelRatings(cost=1, intelligence=5, speed=3)
    # Out of range fails loud, in both directions.
    with pytest.raises(ValidationError):
        ModelRatings(cost=0)
    with pytest.raises(ValidationError):
        ModelRatings(intelligence=6)


def test_every_data_file_rating_is_in_range():
    for catalog in (pi_model_catalog(), claude_model_catalog()):
        for entry in catalog.models:
            if entry.ratings is None:
                continue
            for axis in (
                entry.ratings.cost,
                entry.ratings.intelligence,
                entry.ratings.speed,
            ):
                assert axis is None or 1 <= axis <= 5


def test_pi_ids_are_unique_and_provider_prefixed():
    entries = pi_model_catalog().models
    ids = [e.id for e in entries]
    assert len(ids) == len(set(ids)), "duplicate id in the Pi catalog"
    for entry in entries:
        # id is the provider/model join key; its prefix is the entry's provider.
        assert entry.id.startswith(f"{entry.provider}/"), entry.id
        assert entry.source == "pi_generated", entry.id


def test_pi_overlay_merges_without_overwriting_facts():
    # A curated Pi entry gets its label/description/ratings from the overlay while keeping the
    # generated pricing facts (the overlay never carries pricing).
    entry = next(
        e for e in pi_model_catalog().models if e.id == "anthropic/claude-fable-5"
    )
    assert entry.label == "Fable"
    assert entry.description
    assert entry.ratings is not None and entry.ratings.intelligence == 5
    # Facts still come from the generated file, not the overlay.
    assert entry.pricing is not None
    assert entry.pricing.input_per_mtok == 10.0
    assert entry.pricing.output_per_mtok == 50.0
    assert entry.context_window == 1000000


def test_every_described_entry_has_a_short_tagline():
    # The model menu shows the tagline as one short second line; the description is the long text.
    catalogs = [pi_model_catalog(), claude_model_catalog(), codex_model_catalog()]
    for entry in (e for catalog in catalogs for e in catalog.models):
        if entry.description is not None:
            assert entry.tagline, f"{entry.id} has a description but no tagline"
        if not entry.tagline:
            continue
        assert len(entry.tagline) <= 32, (
            f"{entry.id} tagline is too long: {entry.tagline}"
        )


def test_every_pi_model_has_a_tagline_curated_or_from_its_facts():
    # Holds through a regeneration: an untagged model gets one at load, not from the data file.
    untagged = [e.id for e in pi_model_catalog().models if not e.tagline]
    assert untagged == []


@pytest.mark.parametrize(
    ("facts", "tagline"),
    [
        ({"context_window": 1_000_000, "output": 1.2}, "Long documents, low price"),
        ({"modalities": ["text", "image"], "output": 10.0}, "Reads images, mid price"),
        ({"reasoning": True, "output": 2.4}, "Careful reasoning, mid price"),
        ({"output": 40.0}, "Everyday text, premium price"),
        ({}, "Everyday text"),
        ({"id": "openrouter/x/y:free", "output": 0.0}, "Everyday text, free"),
        ({"id": "openrouter/auto", "output": 0.0}, "Everyday text"),
        ({"provider": "openai-codex", "output": 40.0}, "Everyday text"),
    ],
)
def test_tagline_from_facts_names_a_strength_then_a_price(facts, tagline):
    raw = {"id": "x/y", "provider": "x", "source": "pi_generated"}
    raw.update({k: v for k, v in facts.items() if k != "output"})
    if "output" in facts:
        raw["pricing"] = {"input_per_mtok": 1.0, "output_per_mtok": facts["output"]}
    assert _tagline_from_facts(ModelCatalogEntry.model_validate(raw)) == tagline


def test_pi_overlay_merges_the_tagline():
    entry = next(
        e for e in pi_model_catalog().models if e.id == "anthropic/claude-fable-5-2"
    )
    assert entry.tagline == "Most capable"


def test_uncurated_pi_entry_is_valid_with_absent_curated_fields():
    # Optionality is real: an uncurated Pi model is a valid entry with no label/description/ratings.
    uncurated = [
        e for e in pi_model_catalog().models if e.label is None and e.ratings is None
    ]
    assert uncurated, "expected some uncurated Pi entries"
    sample = uncurated[0]
    assert sample.name is not None  # frontend falls back to name


def test_gemini_3_7_flash_is_published_with_its_display_name():
    entries = model_catalog_entries("pi_core")
    entry = next(
        (item for item in entries if item["id"] == "gemini/gemini-3.7-flash"), None
    )
    assert entry is not None, "gemini/gemini-3.7-flash missing from the pi catalog"
    assert entry["name"] == "Gemini 3.7 Flash"
    assert entry["provider"] == "gemini"
    assert entry["source"] == "pi_generated"
    assert entry["context_window"] == 1048576
    assert entry["pricing"]["input_per_mtok"] == 0.75
    assert entry["pricing"]["output_per_mtok"] == 3.75


def test_gemini_3_6_flash_is_published_with_its_display_name():
    # The generated catalog keeps the provider's display name rather than exposing only the id.
    entries = model_catalog_entries("pi_core")
    entry = next(
        (item for item in entries if item["id"] == "gemini/gemini-3.6-flash"), None
    )
    assert entry is not None, "gemini/gemini-3.6-flash missing from the pi catalog"
    assert entry["name"] == "Gemini 3.6 Flash"
    assert entry["provider"] == "gemini"
    assert entry["source"] == "pi_generated"
    assert entry["context_window"] == 1048576


def test_pi_publishes_every_curated_default_in_order():
    # A curated default is dropped when the harness cannot select it, so the catalog entry and the
    # PROVIDER_DEFAULT_MODELS line only work together. Pi spells openai bare.
    defaults = harness_catalog_document()["pi_core"]["capabilities"]["default_models"]
    for provider, curated in PROVIDER_DEFAULT_MODELS.items():
        expected = [
            model_id.split("/", 1)[1] if provider == "openai" else model_id
            for model_id in curated
        ]
        assert defaults[provider] == expected, provider


def test_the_pi_catalog_has_no_hand_written_entries():
    # Every Pi entry comes from the generated file; the overlay adds judgments only.
    curated = model_catalog_module._read_json("pi_models.curated.json")
    assert set(curated) == {"schema_version", "_curation", "overlay"}
    assert set(curated["overlay"]) <= {entry.id for entry in pi_model_catalog().models}


def test_the_pi_catalog_records_the_pi_ai_release_it_was_built_from():
    source = model_catalog_module._read_json("pi_models.generated.json")["_generator"]
    pi_ai = source["sources"]["pi_ai"]
    assert pi_ai["package"] == "@earendil-works/pi-ai"
    assert pi_ai["version"] and pi_ai["integrity"].startswith("sha512-")
    assert pi_ai["manifest_generated_at"]


def test_a_retired_model_keeps_its_facts_but_no_picker_offers_it():
    retired = next(e for e in pi_model_catalog().models if e.id == "openai/o4-mini")
    assert retired.retired is not None
    assert retired.retired.catalog_pi_ai_version == "1.5.2"
    assert retired.pricing is not None and retired.context_window

    capabilities = harness_catalog_document()["pi_core"]["capabilities"]
    published = {entry["id"] for entry in capabilities["model_catalog"]}
    assert "openai/o4-mini" not in published
    assert "o4-mini" not in capabilities["models"]["openai"]
    assert not any(
        entry.retired for entry in pi_model_catalog().models if entry.id in published
    )
    # Its input modalities still resolve for a saved agent.
    assert model_input_modalities("pi_core", "openai/o4-mini") == retired.modalities


def test_pi_entries_carry_the_reasoning_fact(monkeypatch):
    generated = {
        "models": [
            {
                "id": "gemini/thinks",
                "provider": "gemini",
                "source": "pi_generated",
                "reasoning": True,
            },
            {"id": "gemini/no-fact", "provider": "gemini", "source": "pi_generated"},
        ]
    }
    monkeypatch.setattr(
        model_catalog_module,
        "_read_json",
        lambda name: generated if "generated" in name else {"overlay": {}},
    )

    reasoning = {e.id: e.reasoning for e in load_pi_model_catalog().models}
    assert reasoning == {"gemini/thinks": True, "gemini/no-fact": None}


def test_claude_catalog_entries_are_bare_anthropic_aliases():
    for entry in claude_model_catalog().models:
        assert entry.provider == "anthropic"
        assert entry.source == "curated"
        assert "/" not in entry.id  # bare aliases, not provider-prefixed


def test_claude_catalog_uses_stable_harness_request_values():
    assert CLAUDE_MODEL_ALIASES == [
        "default",
        "sonnet",
        "haiku",
        "opus",
        "fable",
    ]


def test_every_claude_tier_alias_records_the_model_it_runs():
    resolved = {e.id: e.resolved_id for e in claude_model_catalog().models}
    assert resolved == {
        "default": None,
        "sonnet": "claude-sonnet-5-5",
        "haiku": "claude-haiku-5-5",
        "opus": "claude-opus-5-5",
        "fable": "claude-fable-5-2",
    }


def test_claude_tier_alias_facts_equal_the_pi_catalog_entry_of_its_resolved_model():
    pi_entries = {e.id: e for e in pi_model_catalog().models}
    for entry in claude_model_catalog().models:
        if entry.resolved_id is None:
            continue
        pi_entry = pi_entries[f"anthropic/{entry.resolved_id}"]
        assert entry.name == pi_entry.name, entry.id
        assert entry.pricing == pi_entry.pricing, entry.id
        assert entry.context_window == pi_entry.context_window, entry.id
        assert entry.modalities == pi_entry.modalities, entry.id


def test_claude_catalog_labels_fable_5_2_as_the_frontier():
    entry = next(e for e in claude_model_catalog().models if e.id == "fable")
    assert entry.name == "Claude Fable 5.2"
    assert entry.ratings is not None and entry.ratings.intelligence == 5


def test_claude_catalog_haiku_is_haiku_5_5():
    entry = next(e for e in claude_model_catalog().models if e.id == "haiku")
    assert entry.name == "Claude Haiku 5.5"
    assert entry.pricing is not None and entry.pricing.input_per_mtok == 0.1


def test_fable_ships_as_a_current_fact_via_the_pi_anthropic_block():
    # Fable is the current Anthropic frontier and reaches the picker through the Pi catalog even
    # though it is not (yet) a Claude Code alias.
    entry = next(
        e for e in pi_model_catalog().models if e.id == "anthropic/claude-fable-5"
    )
    assert entry.name == "Claude Fable 5"
    assert entry.ratings is not None and entry.ratings.intelligence == 5


def test_capabilities_publishes_model_catalog_additively():
    catalog = harness_catalog_document()
    for harness in _ALL_HARNESSES:
        caps = catalog[harness]["capabilities"]
        # The old field is untouched (backward compatible)...
        assert isinstance(caps["models"], dict) and caps["models"]
        # ...and the new field is published alongside it as a non-empty list of dict entries.
        published = caps["model_catalog"]
        assert isinstance(published, list) and published
        assert all(isinstance(item, dict) for item in published)
        assert all("id" in item and "provider" in item for item in published)


def test_model_catalog_entries_helper_matches_the_published_field():
    catalog = harness_catalog_document()
    for harness in _ALL_HARNESSES:
        assert (
            model_catalog_entries(harness)
            == catalog[harness]["capabilities"]["model_catalog"]
        )
    # An unknown harness has an empty catalog, mirroring the models-map default.
    assert model_catalog_entries("some-future-harness") == []


@pytest.mark.parametrize("harness", ["pi_core"])
def test_pi_input_modalities_lookup_joins_resolved_provider_and_model(harness):
    assert model_input_modalities(harness, "gpt-5.5", provider="openai") == [
        "text",
        "image",
    ]


def test_input_modalities_lookup_is_case_insensitive_on_provider():
    # Provider names are matched case-insensitively everywhere else (environment resolver,
    # connection matching); a mixed-case provider must not silently drop the modality fact.
    assert model_input_modalities(
        "pi_core", "gpt-5.5", provider="OpenAI"
    ) == model_input_modalities("pi_core", "gpt-5.5", provider="openai")
    assert model_input_modalities("pi_core", "OpenAI/gpt-5.5", provider="OpenAI") == [
        "text",
        "image",
    ]
    assert model_input_modalities(
        "claude", "claude-sonnet-4-6", provider="Anthropic"
    ) == ["text", "image"]


def test_claude_input_modalities_lookup_uses_bare_alias():
    assert model_input_modalities("claude", "sonnet", provider="anthropic") == [
        "text",
        "image",
    ]


def test_codex_input_modalities_lookup_uses_bare_model_id():
    assert model_input_modalities("codex", "gpt-5.6-sol", provider="openai") == [
        "text",
        "image",
    ]


def test_unknown_codex_model_input_modalities_returns_none():
    assert model_input_modalities("codex", "codex-not-real", provider="openai") is None


@pytest.mark.parametrize("model_id", ["claude-sonnet-4-6", "claude-opus-4-8"])
def test_claude_dated_model_input_modalities_reuse_pi_catalog_fact(model_id):
    assert model_input_modalities("claude", model_id, provider="anthropic") == [
        "text",
        "image",
    ]


def test_input_modalities_lookup_miss_returns_none():
    assert (
        model_input_modalities("pi_core", "workspace-only-model", provider="openai")
        is None
    )
    assert model_input_modalities("future-harness", "sonnet") is None
    assert (
        model_input_modalities("claude", "claude-not-real", provider="anthropic")
        is None
    )


def test_claude_model_catalog_ids_match_the_models_map():
    # For Claude the catalog id set equals the published models map (the accepted alias set), so a
    # picker reading either stays consistent.
    models = HARNESS_CONNECTION_CAPABILITIES["claude"].models["anthropic"]
    catalog_ids = [e.id for e in claude_model_catalog().models]
    assert set(catalog_ids) == set(models)


def test_pricing_and_ratings_never_collide_in_type():
    # A price is a float dollar amount; a rating is an int 1-5. They live in distinct sub-objects.
    for entry in claude_model_catalog().models:
        if entry.pricing is not None:
            assert isinstance(entry.pricing.input_per_mtok, float)
        if entry.ratings is not None and entry.ratings.cost is not None:
            assert isinstance(entry.ratings.cost, int)


def test_default_models_are_published_per_harness_in_its_own_spelling():
    catalog = harness_catalog_document()

    pi_defaults = catalog["pi_core"]["capabilities"]["default_models"]
    assert set(pi_defaults) == set(PROVIDER_DEFAULT_MODELS)
    # Pi spells the openai family bare and every other family provider-prefixed; the defaults
    # follow the accepted set rather than the curated list's canonical spelling.
    assert pi_defaults["openai"] == [
        model_id.split("/", 1)[1] for model_id in PROVIDER_DEFAULT_MODELS["openai"]
    ]
    assert pi_defaults["anthropic"] == PROVIDER_DEFAULT_MODELS["anthropic"]
    assert pi_defaults["openrouter"] == PROVIDER_DEFAULT_MODELS["openrouter"]

    # Claude selects by tier alias: each versioned Anthropic default arrives under the alias
    # Claude Code lists for its tier, once, in the order of the curated list.
    tiers = [
        alias
        for model_id in PROVIDER_DEFAULT_MODELS["anthropic"]
        for prefix, alias in MODEL_ID_ALIASES.items()
        if model_id.startswith(prefix)
    ]
    assert catalog["claude"]["capabilities"]["default_models"] == {
        "anthropic": list(dict.fromkeys(tiers))
    }
    # Codex reaches openai only, names its models bare, and offers only the curated ids it runs.
    assert catalog["codex"]["capabilities"]["default_models"] == {
        "openai": [
            model_id.split("/", 1)[1]
            for model_id in PROVIDER_DEFAULT_MODELS["openai"]
            if model_id.split("/", 1)[1] in CODEX_MODELS
        ]
    }


def test_default_models_are_a_subset_of_what_the_harness_can_select():
    for harness, caps in HARNESS_CONNECTION_CAPABILITIES.items():
        for provider, defaults in caps.default_models.items():
            # Scoped to the provider: an id under another provider's catalog is not something
            # this provider's connection can select.
            catalog_ids = {
                str(entry["id"])
                for entry in caps.model_catalog
                if entry.get("provider") == provider
            }
            assert provider in caps.providers, harness
            selectable = set(caps.models.get(provider) or []) | catalog_ids
            assert set(defaults) <= selectable, (harness, provider)


def test_curated_default_models_exist_in_the_pinned_pi_catalog():
    catalog_ids = {entry.id for entry in pi_model_catalog().models}
    for provider, models in PROVIDER_DEFAULT_MODELS.items():
        for model_id in models:
            assert model_id in catalog_ids, (provider, model_id)
    retired = {e.id for e in pi_model_catalog().models if e.retired}
    for provider, models in PROVIDER_DEFAULT_MODELS.items():
        assert not retired & set(models), provider
    assert "anthropic/claude-opus-5-5" in catalog_ids
    entry = next(
        e for e in pi_model_catalog().models if e.id == "anthropic/claude-opus-5-5"
    )
    assert entry.name == "Claude Opus 5.5" and entry.source == "pi_generated"


def test_every_fable_id_reaches_claude_as_the_fable_alias():
    # Claude Code lists no concrete Fable 5.x value, so every curated Fable id runs on `fable`.
    for model_id in ("anthropic/claude-fable-5-2", "anthropic/claude-fable-5-1"):
        fable_aliases = {
            alias
            for prefix, alias in MODEL_ID_ALIASES.items()
            if model_id.startswith(prefix)
        }
        assert fable_aliases == {"fable"}, model_id
    claude_defaults = harness_catalog_document()["claude"]["capabilities"][
        "default_models"
    ]["anthropic"]
    assert "fable" in claude_defaults


def test_opus_5_5_is_a_prompt_model_and_a_default():
    from agenta.sdk.utils.assets import supported_llm_models

    assert supported_llm_models["anthropic"][0] == "anthropic/claude-opus-5-5"
    assert "anthropic/claude-fable-5-1" in supported_llm_models["anthropic"]


@pytest.mark.parametrize(
    "model_id,provider,expected",
    [
        ("vertex_ai/gemini-3.7-flash", "openai", ["text", "image"]),
        ("vertex_ai/gemini-3.7-flash", "OpenAI", ["text", "image"]),
        ("openai/vertex_ai/gemini-3.7-flash", None, ["text", "image"]),
        ("Agenta/custom/vertex_ai/gemini-3.7-flash", None, ["text", "image"]),
        ("Agenta/custom/vertex_ai/gemini-3.7-flash", "Agenta", ["text", "image"]),
        ("Agenta/custom/vertex_ai/gemini-3.6-flash", "openai", ["text", "image"]),
        ("vertex_ai/gemini-3.6-flash", "openai", ["text", "image"]),
        ("vertex/gemini-3.7-flash", None, ["text", "image"]),
        ("vertex_ai/gemini-3.7-flash", "vertex_ai", ["text", "image"]),
        ("vertex/gemini-3.7-flash", "vertex", ["text", "image"]),
        ("Agenta/custom/mistral/codestral-latest", "openai", ["text"]),
        ("gemini/gemini-3.7-flash", "openai", ["text", "image"]),
        ("anthropic/claude-sonnet-5-5", "openai", ["text", "image"]),
        ("openrouter/google/gemini-3.7-flash", "openai", ["text", "image"]),
        ("Agenta/custom/vertex_ai/unknown-model", None, None),
        ("Agenta/custom/company-vision-v2", None, None),
        ("Agenta/custom/custom/vertex_ai/gemini-3.7-flash", None, None),
        ("vertex_ai/unknown-model", "openai", None),
        ("company-vision-v2", "openai", None),
        ("other/gemini-3.7-flash", "openai", None),
        ("vertex_ai/gemini-3.7-flash", "anthropic", None),
    ],
)
def test_custom_input_modalities_use_only_catalog_facts(model_id, provider, expected):
    assert model_input_modalities("pi_core", model_id, provider=provider) == expected


@pytest.mark.parametrize("modalities", [["text"], None])
def test_bridge_alias_uses_catalog_facts(monkeypatch, modalities):
    catalog = model_catalog_module.ModelCatalog(
        models=[
            ModelCatalogEntry(
                id="gemini/gemini-3.7-flash",
                provider="gemini",
                source="curated",
                modalities=modalities,
            )
        ]
    )
    monkeypatch.setattr(model_catalog_module, "_PI_CATALOG", catalog)
    assert (
        model_input_modalities(
            "pi_core", "vertex_ai/gemini-3.7-flash", provider="openai"
        )
        == modalities
    )


def test_bridge_alias_does_not_override_an_exact_entry(monkeypatch):
    catalog = model_catalog_module.ModelCatalog(
        models=[
            ModelCatalogEntry(
                id="openai/vertex_ai/gemini-3.7-flash",
                provider="openai",
                source="curated",
                modalities=["text"],
            ),
            ModelCatalogEntry(
                id="gemini/gemini-3.7-flash",
                provider="gemini",
                source="curated",
                modalities=["text", "image"],
            ),
        ]
    )
    monkeypatch.setattr(model_catalog_module, "_PI_CATALOG", catalog)
    assert model_input_modalities(
        "pi_core", "vertex_ai/gemini-3.7-flash", provider="openai"
    ) == ["text"]


def test_sonnet_5_5_is_a_prompt_model_a_default_and_a_pi_generated_model():
    from agenta.sdk.utils.assets import supported_llm_models

    assert "anthropic/claude-sonnet-5-5" in supported_llm_models["anthropic"]
    # pi-ai 0.99.1 carries Sonnet 5.5, so its facts come from the generated catalog and the
    # curated addition retired.
    entry = next(
        e for e in pi_model_catalog().models if e.id == "anthropic/claude-sonnet-5-5"
    )
    assert entry.name == "Claude Sonnet 5.5" and entry.source == "pi_generated"
    assert entry.label == "Sonnet 5.5"
    assert entry.pricing is not None
    assert (entry.pricing.input_per_mtok, entry.pricing.output_per_mtok) == (2, 10)
    assert entry.context_window == 1_000_000
    # Claude names the tier: the pinned Claude Code build resolves `sonnet` to Sonnet 5.5.
    sonnet = next(e for e in claude_model_catalog().models if e.id == "sonnet")
    assert sonnet.name == "Claude Sonnet 5.5"


@pytest.mark.parametrize("model", ["argon", "carbon", "hydrogen", "neon"])
def test_gemini_4_models_are_published_with_their_display_names(model):
    # `builtin/agenta` serves google/gemini-4-<model>. The picker matches a catalog entry whose
    # id, minus its provider prefix, equals that id, as the OpenRouter Flash entries do.
    entries = model_catalog_entries("pi_core")
    entry = next(
        (
            item
            for item in entries
            if item["id"] == f"openrouter/google/gemini-4-{model}"
        ),
        None,
    )
    assert entry is not None, (
        f"openrouter/google/gemini-4-{model} missing from the pi catalog"
    )
    assert entry["name"] == f"Google: Gemini 4 {model.capitalize()}"
    assert entry["provider"] == "openrouter"


def test_kimi_k3_1_pro_is_published_with_a_clean_label():
    # The facts come from the generated catalog and the overlay keeps the clean label.
    entries = harness_catalog_document()["pi_core"]["capabilities"]["model_catalog"]
    entry = next(
        (
            item
            for item in entries
            if item["id"] == "openrouter/moonshotai/kimi-k3.1-pro"
        ),
        None,
    )
    assert entry is not None, (
        "openrouter/moonshotai/kimi-k3.1-pro missing from the pi catalog"
    )
    assert entry["provider"] == "openrouter"
    assert entry["source"] == "pi_generated"
    assert entry["name"] == "MoonshotAI: Kimi K3.1 Pro"
    assert entry["label"] == "Kimi K3.1 Pro"
    assert entry["context_window"] == 1048576
    assert entry["modalities"] == ["text", "image"]
    assert entry["pricing"]["currency"] == "USD"


def test_curated_defaults_follow_the_daily_job_rules():
    # The daily job (`.agents/skills/sync-model-catalog/daily.md`) sets these lists by rule; the
    # tests check the rules, not the ids, so a rule-driven change needs no test edit.
    entries = {entry.id: entry for entry in pi_model_catalog().models}
    for provider, models in PROVIDER_DEFAULT_MODELS.items():
        assert models, provider
        assert len(models) == len(set(models)), provider
        for model_id in models:
            assert model_id in entries, (provider, model_id)
            assert getattr(entries[model_id], "retired", None) is None, model_id
            assert not model_id.endswith(":free"), model_id
    assert len(PROVIDER_DEFAULT_MODELS["openrouter"]) <= 10
