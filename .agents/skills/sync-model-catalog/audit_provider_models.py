# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
"""Propose recommended models for OpenRouter, Anthropic, OpenAI and Google by fixed rules.

Run from the repository root, after the Pi catalog is regenerated:

    uv run .agents/skills/sync-model-catalog/audit_provider_models.py --out proposal.json
    uv run .agents/skills/sync-model-catalog/audit_provider_models.py --apply proposal.json \\
        [--exclude <model id> ...] [--overlay drafts.json] [--date YYYY-MM-DD]

The rules (design D10 of the model-catalog-automation change):

- OpenRouter: the 10 most used models that support tools, for both
  `supported_llm_models["openrouter"]` and `PROVIDER_DEFAULT_MODELS["openrouter"]`. The
  ranking is public; no key is needed. Free variants (`:free`) are never proposed: they carry no
  price, so the real-run check cannot pass them. Usage order moves every day, so the order is
  kept stable: the current first model stays first while it is among the 3 most used (owner
  decision, 2026-12-02), else the most used model is first. When the 10 models are the ones
  listed today, the others keep their current order; else they follow in usage order.
- Anthropic: the newest `active` model of each `line`, from `GET /v1/models`, in the order of
  `ANTHROPIC_LINES`. Needs `AGENTA_MODEL_CHECK_ANTHROPIC_API_KEY`; without it the provider is
  reported `not_checked`.
- OpenAI and Google: the newest stable model of each tier in `TIERS`, from models.dev v2
  `release_date` and `status`, in the order of `TIERS`. Previews and deprecated models are
  skipped.

The first model of a list is the default of a new agent. It is a balanced model (owner decision,
2026-12-02): the first tier of `TIERS` and the first line of `ANTHROPIC_LINES` are the balanced
ones. OpenRouter's first model is the current one while it stays among the 3 most used, else
the most used one.

A model is proposed only when the Pi catalog lists it. A newer model the catalog lacks is
reported under `not_in_catalog`. A model the tier table does not place, and that `IGNORED`
does not name, is reported under `unplaced` for the session to place. Other providers keep
their hand-kept defaults.

`--out` changes no file. `--apply` writes a saved proposal into `capabilities.py` and
`assets.py`: each changed list and the comment above it. `--exclude` takes a model out of
`PROVIDER_DEFAULT_MODELS` only (a model that failed the real-run check); no other model takes
its place. `--changes-out` (with `--apply`) writes, per provider, the list before and after,
the ids that enter and leave it, and the first model before and after. `--overlay` writes draft labels, descriptions and ratings into
`pi_models.curated.json` as text, so the file keeps its hand format.
"""

from __future__ import annotations

import argparse
import ast
import datetime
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
PI_OVERLAY = REPO_ROOT / "sdks/python/agenta/sdk/agents/data/pi_models.curated.json"
ANTHROPIC_KEY_VARIABLE = "AGENTA_MODEL_CHECK_ANTHROPIC_API_KEY"
OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"
MODELS_DEV_V2_URL = "https://models.dev/experimental/v2.0/api.json"
ANTHROPIC_MODELS_URL = "https://api.anthropic.com/v1/models"
OPENROUTER_SIZE = 10

# Agenta provider -> models.dev v2 provider.
MODELS_DEV_PROVIDERS = {"openai": "openai", "gemini": "google"}

# Per provider, the tiers in the order the defaults list them, each with the id pattern of its
# models. The newest stable model of each tier is recommended. `balanced` comes first: its model
# is the default of a new agent.
TIERS: Dict[str, List[tuple]] = {
    "openai": [
        ("balanced", r"^gpt-[\d.]+-terra$"),
        ("largest", r"^gpt-[\d.]+-astra$"),
        ("large", r"^gpt-[\d.]+-sol$"),
        ("small", r"^gpt-[\d.]+-(luna|mini|nano)$"),
    ],
    "gemini": [
        ("balanced", r"^gemini-[\d.]+-flash(-preview)?$"),
        ("largest", r"^gemini-[\d.]+-(pro|argon|carbon)(-preview)?$"),
        ("large", r"^gemini-[\d.]+-neon$"),
        ("everyday", r"^gemini-([\d.]+-hydrogen|helium)$"),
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

# Anthropic `line` values in the order the defaults list them; `sonnet` is the balanced line.
ANTHROPIC_LINES = ("sonnet", "fable", "opus", "haiku")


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


OPENROUTER_FIRST_HOLD = 3


def stable_order(ranked: List[str], current: List[str]) -> List[str]:
    """The ranked ids in an order that does not move with daily usage. The current first id
    stays first while it is among the OPENROUTER_FIRST_HOLD most used, else the most used id
    is first. The others keep their current order when the set is the same, else they follow
    in rank order."""
    if not ranked:
        return []
    held = bool(current) and current[0] in ranked[:OPENROUTER_FIRST_HOLD]
    first = current[0] if held else ranked[0]
    others = current if set(ranked) == set(current) else ranked
    return [first, *(model_id for model_id in others if model_id != first)]


def openrouter_proposal(
    live: List[Dict[str, Any]], catalog: set, current: List[str]
) -> Dict[str, Any]:
    """The first OPENROUTER_SIZE ranked models that the catalog lists, in a stable order."""
    ranked: List[Dict[str, Any]] = []
    not_in_catalog: List[str] = []
    for model in live:
        if len(ranked) == OPENROUTER_SIZE:
            break
        if model["id"].endswith(":free"):
            continue
        if f"openrouter/{model['id']}" in catalog:
            ranked.append(model)
        else:
            not_in_catalog.append(f"openrouter/{model['id']}")
    usage_order = [f"openrouter/{model['id']}" for model in ranked]
    return {
        "status": "checked",
        "current": current,
        "proposed": stable_order(usage_order, current),
        "usage_order": usage_order,
        # The usage rank (1 is the most used) of today's first model, or None when it is
        # not among the OPENROUTER_SIZE most used models that the catalog lists.
        "first_rank": (
            usage_order.index(current[0]) + 1
            if current and current[0] in usage_order
            else None
        ),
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
            "reason": f"{ANTHROPIC_KEY_VARIABLE} is not set",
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


RULE_COMMENTS = {
    "openrouter": "the 10 most used OpenRouter models with tools that the Pi catalog lists, from "
    "GET /api/v1/models?sort=most-popular&supported_parameters=tools&output_modalities=text",
    "anthropic": "the newest active Anthropic model of each line, from GET /v1/models",
    "openai": "the newest stable OpenAI model of each tier, from models.dev",
    "gemini": "the newest stable Google model of each tier, from models.dev",
}


def _dict_entry(source: str, variable: str, key: str) -> Optional[tuple]:
    """(first line, last line) of `key: [...]` in the dict literal assigned to `variable`, both
    0-based and inclusive, with the comment lines right above the key. None when absent."""
    tree = ast.parse(source)
    lines = source.splitlines()
    for node in tree.body:
        targets = (
            node.targets
            if isinstance(node, ast.Assign)
            else [node.target]
            if isinstance(node, ast.AnnAssign)
            else []
        )
        if not any(isinstance(t, ast.Name) and t.id == variable for t in targets):
            continue
        for k, v in zip(node.value.keys, node.value.values):
            if isinstance(k, ast.Constant) and k.value == key:
                first = k.lineno - 1
                while first > 0 and lines[first - 1].strip().startswith("#"):
                    first -= 1
                return first, v.end_lineno - 1
    return None


def _dict_list(source: str, variable: str, key: str) -> List[str]:
    """The ids now in `key: [...]` of the dict literal assigned to `variable`."""
    for node in ast.parse(source).body:
        target = node.target if isinstance(node, ast.AnnAssign) else None
        targets = node.targets if isinstance(node, ast.Assign) else [target]
        if not any(isinstance(t, ast.Name) and t.id == variable for t in targets):
            continue
        for k, v in zip(node.value.keys, node.value.values):
            if isinstance(k, ast.Constant) and k.value == key:
                return ast.literal_eval(v)
    return []


def replace_list(
    source: str, variable: str, key: str, ids: List[str], comment: str
) -> str:
    """Rewrite `key: [...]` of a module-level dict and the comment above it."""
    span = _dict_entry(source, variable, key)
    if span is None:
        raise SystemExit(f"{variable}[{key!r}] was not found")
    lines = source.splitlines(keepends=True)
    words = comment.split()
    comment_lines: List[str] = []
    line = "    #"
    for word in words:
        if len(line) + 1 + len(word) > 96:
            comment_lines.append(line + "\n")
            line = "    #"
        line += " " + word
    comment_lines.append(line + "\n")
    block = [
        *comment_lines,
        f'    "{key}": [\n',
        *[f'        "{model_id}",\n' for model_id in ids],
        "    ],\n",
    ]
    return "".join(lines[: span[0]] + block + lines[span[1] + 1 :])


def append_to_list(source: str, variable: str, key: str, ids: List[str]) -> str:
    """Add ids at the end of `key: [...]` of a module-level dict, keeping everything else."""
    span = _dict_entry(source, variable, key)
    if span is None:
        raise SystemExit(f"{variable}[{key!r}] was not found")
    lines = source.splitlines(keepends=True)
    added = [f'        "{model_id}",\n' for model_id in ids]
    return "".join(lines[: span[1]] + added + lines[span[1] :])


def render_overlay_entry(model_id: str, entry: Dict[str, Any]) -> str:
    fields = []
    for name in ("label", "tagline", "description"):
        if name in entry:
            fields.append(
                f'      "{name}": {json.dumps(entry[name], ensure_ascii=False)}'
            )
    if "ratings" in entry:
        ratings = ", ".join(f'"{k}": {v}' for k, v in entry["ratings"].items())
        fields.append(f'      "ratings": {{{ratings}}}')
    return f'    "{model_id}": {{\n' + ",\n".join(fields) + "\n    }"


def apply_overlay(text: str, drafts: Dict[str, Dict[str, Any]]) -> str:
    """Add or replace overlay entries as text. Each entry keeps the file's hand format
    (`ratings` on one line), and every other line stays as it is."""
    for model_id, draft in drafts.items():
        current = json.loads(text)["overlay"].get(model_id, {})
        block = render_overlay_entry(model_id, {**current, **draft})
        pattern = re.compile(
            rf"^    {re.escape(json.dumps(model_id))}: \{{\n.*?^    \}}", re.M | re.S
        )
        if pattern.search(text):
            text = pattern.sub(lambda _: block, text, count=1)
        else:
            end = text.index("\n  }", text.index('\n  "overlay": {'))
            text = text[:end] + ",\n" + block + text[end:]
    json.loads(text)
    return text


def ordinal(n: int) -> str:
    suffix = (
        "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    )
    return f"{n}{suffix}"


def first_reason(
    p: Dict[str, Any], before: List[str], after: List[str], exclude: List[str]
) -> Optional[str]:
    """One sentence on why the first model (the default of a new agent) changes, or None
    when it stays. Only OpenRouter has a usage rank (`first_rank`)."""
    first_before = before[0] if before else None
    first_after = after[0] if after else None
    if first_after == first_before:
        return None
    if not first_after:
        return (
            "every proposed model is held out by an open owner item, "
            "so no model is recommended"
            if p.get("proposed")
            else "the proposal has no model, so no model is recommended"
        )
    if not first_before:
        return f"the list was empty, so `{first_after}` becomes first"
    first_proposed = p["proposed"][0] if p.get("proposed") else None
    if first_proposed != first_after and first_proposed in exclude:
        # Only when holding a model out changes which model wins.
        return (
            f"`{first_proposed}` is held out by an open owner item, "
            f"so `{first_after}` becomes first"
        )
    if "first_rank" not in p:
        return f"the tier rule of step 4 puts `{first_after}` first"
    most_used = (
        "the most used model"
        if p.get("usage_order") and p["usage_order"][0] == first_after
        else "the next model"
    )
    if p["first_rank"] is None:
        where = "is not in the ranked list of eligible models"
    else:
        where = (
            f"is now {ordinal(p['first_rank'])} by usage, outside the top "
            f"{OPENROUTER_FIRST_HOLD}"
        )
    return f"`{first_before}` {where}, so {most_used}, `{first_after}`, becomes first"


def recommended_changes(proposal: Dict[str, Any], exclude: List[str]) -> Dict[str, Any]:
    """Per checked provider, the recommended list before and after `--apply`, the ids that
    enter and leave it, its first model (the default of a new agent) before and after, and
    why the first model changes."""
    out: Dict[str, Any] = {}
    for provider, p in proposal["providers"].items():
        if p["status"] != "checked":
            continue
        before = p["current"]
        after = [model_id for model_id in p["proposed"] if model_id not in exclude]
        out[provider] = {
            "before": before,
            "after": after,
            "added": [model_id for model_id in after if model_id not in before],
            "removed": [model_id for model_id in before if model_id not in after],
            "excluded": [model_id for model_id in p["proposed"] if model_id in exclude],
            "first_before": before[0] if before else None,
            "first_after": after[0] if after else None,
            "first_reason": first_reason(p, before, after, exclude),
        }
    return out


def apply(
    proposal: Dict[str, Any],
    capabilities: str,
    assets: str,
    exclude: List[str],
    date: str,
) -> tuple:
    """`capabilities.py` and `assets.py` with the proposal written in."""
    for provider, change in recommended_changes(proposal, exclude).items():
        ids = change["after"]
        # Compare with the list in the file, not the saved proposal: a retry with
        # `--exclude` must also undo an earlier apply of the same proposal.
        if ids != _dict_list(capabilities, "PROVIDER_DEFAULT_MODELS", provider):
            capabilities = replace_list(
                capabilities,
                "PROVIDER_DEFAULT_MODELS",
                provider,
                ids,
                f"Set by audit_provider_models.py on {date}: {RULE_COMMENTS[provider]}.",
            )
    for provider, change in proposal["supported_llm_models"].items():
        if provider == "openrouter":
            assets = replace_list(
                assets,
                "supported_llm_models",
                "openrouter",
                change["proposed"],
                f"Set by audit_provider_models.py on {date}: {RULE_COMMENTS['openrouter']}.",
            )
        else:
            present = _dict_list(assets, "supported_llm_models", provider)
            assets = append_to_list(
                assets,
                "supported_llm_models",
                provider,
                [model_id for model_id in change["add"] if model_id not in present],
            )
    return capabilities, assets


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, help="write the proposal JSON here")
    parser.add_argument("--apply", type=Path, help="write this saved proposal")
    parser.add_argument("--exclude", action="append", default=[])
    parser.add_argument("--overlay", type=Path, help="draft overlay entries to write")
    parser.add_argument(
        "--changes-out",
        type=Path,
        help="with --apply: write the recommended list changes per provider here",
    )
    parser.add_argument(
        "--date",
        default=datetime.datetime.now(datetime.timezone.utc).date().isoformat(),
        help="date for the comments (the date of `daily_state.py start`)",
    )
    args = parser.parse_args()

    if args.apply or args.overlay:
        if args.apply:
            proposal = json.loads(args.apply.read_text())
            capabilities, assets = apply(
                proposal,
                CAPABILITIES.read_text(),
                ASSETS.read_text(),
                args.exclude,
                args.date,
            )
            CAPABILITIES.write_text(capabilities)
            ASSETS.write_text(assets)
            if args.changes_out:
                args.changes_out.write_text(
                    json.dumps(
                        {
                            "schema_version": 1,
                            "providers": recommended_changes(proposal, args.exclude),
                        },
                        indent=2,
                    )
                    + "\n"
                )
        if args.overlay:
            PI_OVERLAY.write_text(
                apply_overlay(
                    PI_OVERLAY.read_text(), json.loads(args.overlay.read_text())
                )
            )
        return

    catalog = {
        model["id"]
        for model in json.loads(PI_CATALOG.read_text())["models"]
        if not model.get("retired")
    }
    api_key = os.environ.get(ANTHROPIC_KEY_VARIABLE)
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
