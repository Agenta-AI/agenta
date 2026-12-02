# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
"""Propose recommended models for OpenRouter, Anthropic, OpenAI and Google by fixed rules.

Run from the repository root, after the Pi catalog is regenerated:

    uv run .agents/skills/sync-model-catalog/audit_provider_models.py --out proposal.json

The rules (design D10 of the model-catalog-automation change):

- OpenRouter: the 10 most used models that support tools, in response order, for both
  `supported_llm_models["openrouter"]` and `PROVIDER_DEFAULT_MODELS["openrouter"]`. The
  ranking is public; no key is needed.
- Anthropic: the newest `active` model of each `line`, from `GET /v1/models`. Needs
  `ANTHROPIC_API_KEY`; without it the provider is reported `not_checked`.
- OpenAI and Google: the newest stable model of each tier in `TIERS`, from models.dev v2
  `release_date` and `status`. Previews and deprecated models are skipped.

A model is proposed only when the Pi catalog lists it. A newer model the catalog lacks is
reported under `not_in_catalog`. A model the tier table does not place, and that `IGNORED`
does not name, is reported under `unplaced` for the session to place. Other providers keep
their hand-kept defaults. The script changes no file.
"""

from __future__ import annotations

import argparse
import ast
import json
import os
import re
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

REPO_ROOT = Path(__file__).resolve().parents[3]
ASSETS = REPO_ROOT / "sdks/python/agenta/sdk/utils/assets.py"
CAPABILITIES = REPO_ROOT / "sdks/python/agenta/sdk/agents/capabilities.py"
PI_CATALOG = REPO_ROOT / "sdks/python/agenta/sdk/agents/data/pi_models.generated.json"
OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"
MODELS_DEV_V2_URL = "https://models.dev/experimental/v2.0/api.json"
ANTHROPIC_MODELS_URL = "https://api.anthropic.com/v1/models"
OPENROUTER_SIZE = 10

# Agenta provider -> models.dev v2 provider.
MODELS_DEV_PROVIDERS = {"openai": "openai", "gemini": "google"}

# Per provider, the tiers in the order the defaults list them, each with the id pattern of its
# models. The newest stable model of each tier is recommended.
TIERS: Dict[str, List[tuple]] = {
    "openai": [
        ("largest", r"^gpt-[\d.]+-astra$"),
        ("balanced", r"^gpt-[\d.]+-sol$"),
        ("fast", r"^gpt-[\d.]+-terra$"),
        ("small", r"^gpt-[\d.]+-(luna|mini|nano)$"),
    ],
    "gemini": [
        ("largest", r"^gemini-[\d.]+-(pro|argon|carbon)(-preview)?$"),
        ("balanced", r"^gemini-[\d.]+-neon$"),
        ("everyday", r"^gemini-[\d.]+-hydrogen$"),
        ("fast", r"^gemini-[\d.]+-flash(-preview)?$"),
        ("small", r"^gemini-[\d.]+-flash-lite(-preview)?$"),
    ],
}

# Models that are never recommended: older naming, special-purpose variants and moving
# aliases. A chat model that matches neither TIERS nor IGNORED is reported as `unplaced`.
IGNORED: Dict[str, List[str]] = {
    "openai": [
        r"^gpt-[\d.]+$",
        r"^gpt-4",
        r"^o\d",
        r"-(pro|cyber|healthcare)$",
        r"codex",
        r"latest$",
        r"^gpt-daybreak-",
    ],
    "gemini": [
        r"latest$",
        r"-customtools$",
        r"^deep-research",
        r"robotics",
        r"^gemma-",
        r"computer-use",
    ],
}

# Anthropic `line` values in the order the defaults list them.
ANTHROPIC_LINES = ("fable", "opus", "sonnet", "haiku")


def assignment(path: Path, name: str):
    tree = ast.parse(path.read_text())
    for node in tree.body:
        if not isinstance(node, (ast.Assign, ast.AnnAssign)):
            continue
        targets = node.targets if isinstance(node, ast.Assign) else [node.target]
        if any(
            isinstance(target, ast.Name) and target.id == name for target in targets
        ):
            return ast.literal_eval(node.value)
    raise RuntimeError(f"{name} was not found in {path}")


def fetch_json(url: str, headers: Optional[Dict[str, str]] = None) -> Any:
    # models.dev refuses the default urllib agent (403).
    request = urllib.request.Request(
        url, headers={"User-Agent": "agenta-model-catalog-audit", **(headers or {})}
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def openrouter_url() -> str:
    query = urllib.parse.urlencode(
        {
            "sort": "most-popular",
            "supported_parameters": "tools",
            "output_modalities": "text",
        }
    )
    return f"{OPENROUTER_MODELS_URL}?{query}"


def fetch_anthropic(api_key: str) -> List[Dict[str, Any]]:
    models: List[Dict[str, Any]] = []
    after: Optional[str] = None
    while True:
        query = {"limit": 1000, **({"after_id": after} if after else {})}
        page = fetch_json(
            f"{ANTHROPIC_MODELS_URL}?{urllib.parse.urlencode(query)}",
            {"x-api-key": api_key, "anthropic-version": "2023-06-01"},
        )
        models += page["data"]
        if not page.get("has_more"):
            return models
        after = page["last_id"]


def openrouter_proposal(
    live: List[Dict[str, Any]], catalog: set, current: List[str]
) -> Dict[str, Any]:
    """The first OPENROUTER_SIZE ranked models that the catalog lists, in response order."""
    ranked: List[Dict[str, Any]] = []
    not_in_catalog: List[str] = []
    for model in live:
        if len(ranked) == OPENROUTER_SIZE:
            break
        if f"openrouter/{model['id']}" in catalog:
            ranked.append(model)
        else:
            not_in_catalog.append(f"openrouter/{model['id']}")
    return {
        "status": "checked",
        "current": current,
        "proposed": [f"openrouter/{model['id']}" for model in ranked],
        "names": {
            f"openrouter/{model['id']}": model.get("name") or model["id"]
            for model in ranked
        },
        "not_in_catalog": not_in_catalog,
    }


def anthropic_proposal(
    live: List[Dict[str, Any]], catalog: set, current: List[str]
) -> Dict[str, Any]:
    """Newest active model per line. The API lists models newest first."""
    newest: Dict[str, str] = {}
    not_in_catalog: List[str] = []
    unplaced: List[Dict[str, Any]] = []
    for model in live:
        if model.get("lifecycle", "active") != "active":
            continue
        line = model.get("line")
        if line not in ANTHROPIC_LINES:
            unplaced.append({"id": f"anthropic/{model['id']}", "line": line})
            continue
        if line in newest:
            continue
        model_id = f"anthropic/{model['id']}"
        if model_id in catalog:
            newest[line] = model_id
        elif model_id not in not_in_catalog:
            not_in_catalog.append(model_id)
    return {
        "status": "checked",
        "current": current,
        "proposed": [newest[line] for line in ANTHROPIC_LINES if line in newest],
        "tiers": newest,
        "not_in_catalog": not_in_catalog,
        "unplaced": unplaced,
    }


def is_preview(model_id: str, model: Dict[str, Any]) -> bool:
    return (
        "preview" in model_id
        or re.search(r"-exp(-|$)", model_id) is not None
        or model.get("status") in ("alpha", "beta")
    )


def tier_proposal(
    provider: str,
    models: Dict[str, Dict[str, Any]],
    catalog: set,
    current: List[str],
) -> Dict[str, Any]:
    """Newest stable model of each tier, among the models.dev chat models of one provider."""
    tiers = TIERS[provider]
    ignored = IGNORED[provider]
    ordered = sorted(
        (
            (model_id, model)
            for model_id, model in models.items()
            if model.get("type", "chat") == "chat"
            and model.get("status") != "deprecated"
        ),
        key=lambda item: (item[1].get("release_date") or "", item[0]),
        reverse=True,
    )
    chosen: Dict[str, str] = {}
    skipped_preview: List[str] = []
    not_in_catalog: List[str] = []
    waiting: set = set()
    unplaced: List[Dict[str, Any]] = []
    for model_id, model in ordered:
        catalog_id = f"{provider}/{model_id}"
        tier = next(
            (name for name, pattern in tiers if re.match(pattern, model_id)), None
        )
        if tier is None:
            if catalog_id in catalog and not any(
                re.search(p, model_id) for p in ignored
            ):
                unplaced.append(
                    {
                        "id": catalog_id,
                        "family": model.get("family"),
                        "release_date": model.get("release_date"),
                    }
                )
            continue
        if tier in chosen or tier in waiting:
            continue
        if is_preview(model_id, model):
            skipped_preview.append(catalog_id)
        elif catalog_id not in catalog:
            # The newest stable model of the tier waits for Pi. An older model of the
            # same tier is not recommended in its place.
            not_in_catalog.append(catalog_id)
            waiting.add(tier)
        else:
            chosen[tier] = catalog_id
    return {
        "status": "checked",
        "current": current,
        "proposed": [chosen[name] for name, _ in tiers if name in chosen],
        "tiers": chosen,
        "skipped_preview": skipped_preview,
        "not_in_catalog": not_in_catalog,
        "unplaced": unplaced,
    }


def supported_spelling(provider: str, model_id: str) -> str:
    """`supported_llm_models` spells OpenAI ids without the provider prefix."""
    return model_id.split("/", 1)[1] if provider == "openai" else model_id


def supported_changes(
    providers: Dict[str, Dict[str, Any]], supported: Dict[str, List[str]]
) -> Dict[str, Any]:
    """OpenRouter's list follows the ranking. Other providers only gain recommended models;
    the prompt apps keep every model they list."""
    out: Dict[str, Any] = {}
    for provider, proposal in providers.items():
        if proposal["status"] != "checked":
            continue
        if provider == "openrouter":
            if proposal["proposed"] != supported.get("openrouter"):
                out["openrouter"] = {
                    "current": supported.get("openrouter"),
                    "proposed": proposal["proposed"],
                }
            continue
        listed = supported.get(provider, [])
        add = [
            supported_spelling(provider, model_id)
            for model_id in proposal["proposed"]
            if supported_spelling(provider, model_id) not in listed
        ]
        if add:
            out[provider] = {"add": add}
    return out


def build(
    openrouter_live: List[Dict[str, Any]],
    models_dev: Dict[str, Any],
    anthropic_live: Optional[List[Dict[str, Any]]],
    catalog: set,
    defaults: Dict[str, List[str]],
    supported: Dict[str, List[str]],
) -> Dict[str, Any]:
    providers: Dict[str, Dict[str, Any]] = {
        "openrouter": openrouter_proposal(
            openrouter_live, catalog, defaults["openrouter"]
        ),
    }
    if anthropic_live is None:
        providers["anthropic"] = {
            "status": "not_checked",
            "reason": "ANTHROPIC_API_KEY is not set",
        }
    else:
        providers["anthropic"] = anthropic_proposal(
            anthropic_live, catalog, defaults["anthropic"]
        )
    for provider, source in MODELS_DEV_PROVIDERS.items():
        providers[provider] = tier_proposal(
            provider, models_dev[source]["models"], catalog, defaults[provider]
        )
    return {
        "schema_version": 1,
        "providers": providers,
        "supported_llm_models": supported_changes(providers, supported),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, help="write the proposal JSON here")
    args = parser.parse_args()

    catalog = {
        model["id"]
        for model in json.loads(PI_CATALOG.read_text())["models"]
        if not model.get("retired")
    }
    api_key = os.environ.get("ANTHROPIC_API_KEY")
    proposal = build(
        openrouter_live=fetch_json(openrouter_url())["data"],
        models_dev=fetch_json(MODELS_DEV_V2_URL),
        anthropic_live=fetch_anthropic(api_key) if api_key else None,
        catalog=catalog,
        defaults=assignment(CAPABILITIES, "PROVIDER_DEFAULT_MODELS"),
        supported=assignment(ASSETS, "supported_llm_models"),
    )
    proposal["sources"] = {
        "openrouter": openrouter_url(),
        "models_dev": MODELS_DEV_V2_URL,
        "anthropic": ANTHROPIC_MODELS_URL if api_key else None,
    }
    text = json.dumps(proposal, indent=2) + "\n"
    if args.out:
        args.out.write_text(text)
    print(text, end="")


if __name__ == "__main__":
    main()
