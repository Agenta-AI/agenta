# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Generate the Pi model catalog from the newest ``@earendil-works/pi-ai`` on npm.

Job 1 of the ``sync-model-catalog`` skill. It writes two files from the same input:

- ``sdks/python/agenta/sdk/agents/data/pi_models.generated.json``: one ``ModelCatalogEntry`` per
  model, in Agenta's provider names (``gemini/...``). The picker reads it.
- ``services/runner/config/pi-models.generated.json``: Pi's own ``models.json`` entries, in Pi's
  provider names (``google/...``). The runner registers an entry from it when the installed Pi
  lacks the model.

The input is the npm tarball. Its ``integrity`` hash is checked, and only the data files
``dist/providers/data/*.json`` and ``.manifest.json`` are read; no package code runs. Only entries
of type ``chat`` for the providers in ``PROVIDER_MAP`` are kept.

Run from the repository root:

    uv run .agents/skills/sync-model-catalog/generate_pi_catalog.py \\
        [--pi-ai-version 1.7.0] [--changes-out changes.json]

The default version is npm ``dist-tags.latest``. When the models of both files are equal to the
committed files, nothing is written, so an unchanged day has no diff.
"""

from __future__ import annotations

import argparse
import base64
import datetime
import hashlib
import io
import json
import re
import sys
import tarfile
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

PACKAGE = "@earendil-works/pi-ai"
REGISTRY = "https://registry.npmjs.org"

REPO_ROOT = Path(__file__).resolve().parents[3]
SDK_FILE = REPO_ROOT / "sdks/python/agenta/sdk/agents/data/pi_models.generated.json"
CURATED_FILE = REPO_ROOT / "sdks/python/agenta/sdk/agents/data/pi_models.curated.json"
RUNNER_FILE = REPO_ROOT / "services/runner/config/pi-models.generated.json"
RUNNER_PACKAGE_JSON = REPO_ROOT / "services/runner/package.json"

# Pi provider id -> Agenta provider name. The runner's `PI_PROVIDER_IDS`
# (`services/runner/src/engines/sandbox_agent/pi-model-config.ts`) holds the reverse map, and the
# runner test that compares the two files reads them through it.
PROVIDER_MAP: Dict[str, str] = {
    "openai": "openai",
    "anthropic": "anthropic",
    "google": "gemini",
    "mistral": "mistral",
    "groq": "groq",
    "minimax": "minimax",
    "together": "together_ai",
    "openrouter": "openrouter",
    "xai": "xai",
    "openai-codex": "openai-codex",
}

# The keys of Pi's entry that the runner file keeps. The provider is the block key, the type is
# always `chat`, and the endpoint (`baseUrl`, `headers`) comes from the installed Pi's provider or
# the route, never from this file.
RUNNER_KEYS = (
    "id",
    "name",
    "api",
    "reasoning",
    "thinkingLevelMap",
    "input",
    "inputLimits",
    "cost",
    "promptCache",
    "contextWindow",
    "maxTokens",
    "compat",
)

# Prices the catalog keeps at a reviewed value instead of the upstream one, keyed by catalog id.
# `cost` replaces the base rates of Pi's entry; any long-prompt tiers stay Pi's. Remove an entry
# once the upstream price is right again.
HELD_PRICES: Dict[str, Dict[str, Any]] = {
    "openrouter/moonshotai/kimi-k3.1-pro": {
        "cost": {"input": 2, "output": 10, "cacheRead": 0.2, "cacheWrite": 0},
        "reason": (
            "pi-ai 1.7.0 cut the input price from $2 to $0.2403 per million tokens (88% "
            "lower) while the output price barely moved ($10 to $8.4023). OpenRouter's own API "
            "listed $0.253 input, $8.80 output and $0.18 cache read on 2026-12-02. Held at the "
            "pi-ai 1.5.2 price until the price is checked again."
        ),
    },
    "gemini/gemini-4-argon": {
        "cost": {"input": 4, "output": 20, "cacheRead": 0.2, "cacheWrite": 0},
        "reason": (
            "Google's price is $4 input, $0.20 cached input and $20 output per million tokens "
            "starting December 1, 2026 (aistudio.google.com/docs/pricing, read 2026-12-01), "
            "and the rate card bills that price. pi-ai 1.7.0 still lists the earlier $2 / "
            "$0.10 / $10."
        ),
    },
    "gemini/gemini-4-carbon": {
        "cost": {"input": 4, "output": 20, "cacheRead": 0.2, "cacheWrite": 0},
        "reason": (
            "Google's price is $4 input, $0.20 cached input and $20 output per million tokens "
            "starting December 1, 2026 (aistudio.google.com/docs/pricing, read 2026-12-01), "
            "and the rate card bills that price. pi-ai 1.7.0 still lists the earlier $2 / "
            "$0.10 / $10."
        ),
    },
}

PRICE_FIELDS = (
    ("input", "input_per_mtok"),
    ("output", "output_per_mtok"),
    ("cacheRead", "cache_read_per_mtok"),
    ("cacheWrite", "cache_write_per_mtok"),
)


def fetch_json(url: str) -> Any:
    with urllib.request.urlopen(url, timeout=60) as response:
        return json.load(response)


def download_package(version: Optional[str]) -> Tuple[Dict[str, Any], tarfile.TarFile]:
    """Download the tarball of ``version`` (default: ``latest``) and check its integrity hash."""
    name = PACKAGE.replace("/", "%2F")
    if version is None:
        version = fetch_json(f"{REGISTRY}/{name}")["dist-tags"]["latest"]
    meta = fetch_json(f"{REGISTRY}/{name}/{version}")
    dist = meta["dist"]
    with urllib.request.urlopen(dist["tarball"], timeout=120) as response:
        data = response.read()
    algorithm, _, expected = dist["integrity"].partition("-")
    actual = base64.b64encode(hashlib.new(algorithm, data).digest()).decode()
    if actual != expected:
        raise SystemExit(f"integrity mismatch for {PACKAGE}@{version}")
    return (
        {"version": meta["version"], "integrity": dist["integrity"]},
        tarfile.open(fileobj=io.BytesIO(data), mode="r:gz"),
    )


def read_member(archive: tarfile.TarFile, path: str) -> Any:
    member = archive.extractfile(f"package/{path}")
    if member is None:
        raise SystemExit(f"{path} is missing from the {PACKAGE} tarball")
    return json.load(member)


def chat_entries(archive: tarfile.TarFile) -> Dict[str, List[Dict[str, Any]]]:
    """Pi provider id -> its `chat` entries, in Pi's file order."""
    names = set(archive.getnames())
    out: Dict[str, List[Dict[str, Any]]] = {}
    for pi_provider in PROVIDER_MAP:
        path = f"dist/providers/data/{pi_provider}.json"
        if f"package/{path}" not in names:
            raise SystemExit(f"{path} is missing from the {PACKAGE} tarball")
        by_api = read_member(archive, path)
        out[pi_provider] = [
            entry
            for entries in by_api.values()
            for entry in entries.values()
            if entry.get("type") == "chat"
        ]
    return out


def pricing(cost: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not cost:
        return None
    out: Dict[str, Any] = {
        name: cost.get(field)
        for field, name in PRICE_FIELDS
        if field in ("input", "output") or cost.get(field) is not None
    }
    out["currency"] = "USD"
    return out


def with_held_price(pi_provider: str, entry: Dict[str, Any]) -> Dict[str, Any]:
    """Pi's entry with its base rates replaced by a held price, when one is listed."""
    held = HELD_PRICES.get(f"{PROVIDER_MAP[pi_provider]}/{entry['id']}")
    if held is None:
        return entry
    return {**entry, "cost": {**(entry.get("cost") or {}), **held["cost"]}}


def sdk_entry(agenta_provider: str, entry: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": f"{agenta_provider}/{entry['id']}",
        "provider": agenta_provider,
        "source": "pi_generated",
        "name": entry.get("name"),
        "pricing": pricing(entry.get("cost")),
        "context_window": entry.get("contextWindow"),
        "modalities": entry.get("input"),
        "reasoning": entry.get("reasoning"),
        "label": None,
        "description": None,
        "ratings": None,
    }


def runner_entry(entry: Dict[str, Any]) -> Dict[str, Any]:
    out = {key: value for key, value in entry.items() if key in RUNNER_KEYS}
    compat = out.get("compat")
    if isinstance(compat, dict) and "allowedFallbackModels" in compat:
        # Pi sends this list as a `fallbacks` request field, which the gateway refuses.
        compat = {k: v for k, v in compat.items() if k != "allowedFallbackModels"}
        if compat:
            out["compat"] = compat
        else:
            del out["compat"]
    return out


def retired_entries(
    old_sdk: Dict[str, Any],
    old_runner: Dict[str, Any],
    listed_ids: set,
    today: str,
) -> Tuple[List[Dict[str, Any]], Dict[str, List[Dict[str, Any]]]]:
    """Keep each committed model the newest pi-ai no longer lists, marked `retired` (SKILL.md)."""
    pi_providers = {agenta: pi for pi, agenta in PROVIDER_MAP.items()}
    catalog_version = (
        old_sdk.get("_generator", {}).get("sources", {}).get("pi_ai", {}).get("version")
    )
    sdk: List[Dict[str, Any]] = []
    runner: Dict[str, List[Dict[str, Any]]] = {}
    for model in old_sdk.get("models", []):
        if model["id"] in listed_ids:
            continue
        if model["provider"] not in pi_providers:
            raise SystemExit(
                f"{model['id']}: provider {model['provider']} is not in PROVIDER_MAP"
            )
        pi_provider = pi_providers[model["provider"]]
        pi_id = model["id"][len(model["provider"]) + 1 :]
        runner_models = old_runner.get("providers", {}).get(pi_provider, {})
        entry = next(
            (e for e in runner_models.get("models", []) if e["id"] == pi_id), None
        )
        if entry is None:
            raise SystemExit(
                f"{model['id']} left pi-ai, and the runner file has no entry to keep for it"
            )
        if not model.get("retired") and not catalog_version:
            raise SystemExit("the committed SDK file records no pi-ai version")
        retired = model.get("retired") or {
            "since": today,
            "catalog_pi_ai_version": catalog_version,
        }
        sdk.append({**model, "retired": retired})
        runner.setdefault(pi_provider, []).append(entry)
    return sdk, runner


def installed_pi_ai_version() -> str:
    """The pi-ai version the installed Pi harness runs (the runner's alias for it)."""
    dependencies = json.loads(RUNNER_PACKAGE_JSON.read_text())["dependencies"]
    spec = dependencies["pi-coding-agent-pi-ai"]
    match = re.fullmatch(rf"npm:{re.escape(PACKAGE)}@(.+)", spec)
    if not match:
        raise SystemExit(f"unexpected pi-coding-agent-pi-ai spec: {spec}")
    return match.group(1)


def read_json(path: Path) -> Dict[str, Any]:
    return json.loads(path.read_text()) if path.exists() else {}


def price_row(field_prefix: str, prices: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    prices = prices or {}
    return {f"{field_prefix}_{name}": prices.get(name) for _, name in PRICE_FIELDS}


def changes(
    old_models: List[Dict[str, Any]],
    new_models: List[Dict[str, Any]],
    overlay_ids: List[str],
    installed: Dict[str, List[Dict[str, Any]]],
    installed_version: str,
) -> Dict[str, Any]:
    old = {model["id"]: model for model in old_models}
    new = {model["id"]: model for model in new_models}
    facts = ("name", "context_window", "modalities", "reasoning")
    changed = []
    price_changes = []
    for model_id in sorted(old.keys() & new.keys()):
        before, after = old[model_id], new[model_id]
        fields = [field for field in facts if before.get(field) != after.get(field)]
        if fields:
            changed.append({"id": model_id, "fields": fields})
        if before.get("pricing") != after.get("pricing"):
            price_changes.append(
                {
                    "id": model_id,
                    "old": before.get("pricing"),
                    "new": after.get("pricing"),
                }
            )

    installed_prices: Dict[str, Dict[str, Any]] = {}
    for pi_provider, entries in installed.items():
        for entry in entries:
            installed_prices[f"{PROVIDER_MAP[pi_provider]}/{entry['id']}"] = (
                pricing(entry.get("cost")) or {}
            )
    differences = []
    for model_id, model in new.items():
        if model_id not in installed_prices:
            continue
        before = installed_prices[model_id]
        after = model.get("pricing") or {}
        if any(before.get(name) != after.get(name) for _, name in PRICE_FIELDS):
            differences.append(
                {
                    "model": model_id,
                    "installed_pi_version": installed_version,
                    **price_row("installed", before),
                    **price_row("catalog", after),
                }
            )

    return {
        "added": sorted(new.keys() - old.keys()),
        "removed": sorted(old.keys() - new.keys()),
        "retired": sorted(
            model_id
            for model_id, model in new.items()
            if model.get("retired") and not old.get(model_id, {}).get("retired")
        ),
        "relisted": sorted(
            model_id
            for model_id, model in new.items()
            if old.get(model_id, {}).get("retired") and not model.get("retired")
        ),
        "changed": changed,
        "price_changes": price_changes,
        "overlay_ids_not_in_catalog": sorted(set(overlay_ids) - new.keys()),
        "installed_pi_price_differences": differences,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--pi-ai-version", help="pi-ai version (default: npm latest)")
    parser.add_argument(
        "--changes-out", type=Path, help="write the change summary here"
    )
    args = parser.parse_args()

    source, archive = download_package(args.pi_ai_version)
    manifest = read_member(archive, "dist/providers/data/.manifest.json")
    upstream = chat_entries(archive)
    entries = {
        pi_provider: [with_held_price(pi_provider, entry) for entry in provider_entries]
        for pi_provider, provider_entries in upstream.items()
    }

    generator = {
        "generated_by": ".agents/skills/sync-model-catalog/generate_pi_catalog.py",
        "sources": {
            "pi_ai": {
                "package": PACKAGE,
                "version": source["version"],
                "integrity": source["integrity"],
                "manifest_generated_at": manifest.get("generatedAt"),
            }
        },
        "note": "Generated file. Do not hand-edit.",
    }
    sdk_models = [
        sdk_entry(PROVIDER_MAP[pi_provider], entry)
        for pi_provider, provider_entries in entries.items()
        for entry in provider_entries
    ]
    runner_providers = {
        pi_provider: {"models": [runner_entry(entry) for entry in provider_entries]}
        for pi_provider, provider_entries in entries.items()
    }

    old_sdk = read_json(SDK_FILE)
    old_runner = read_json(RUNNER_FILE)
    retired_sdk, retired_runner = retired_entries(
        old_sdk,
        old_runner,
        {model["id"] for model in sdk_models},
        datetime.datetime.now(datetime.timezone.utc).date().isoformat(),
    )
    sdk_models += retired_sdk
    for pi_provider, models in retired_runner.items():
        runner_providers.setdefault(pi_provider, {"models": []})["models"] += models
    unchanged = (
        old_sdk.get("models") == sdk_models
        and old_runner.get("providers") == runner_providers
    )
    if unchanged:
        print(f"unchanged: {PACKAGE}@{source['version']} lists the committed models")
    else:
        SDK_FILE.write_text(
            json.dumps(
                {"schema_version": "1", "_generator": generator, "models": sdk_models},
                indent=2,
                ensure_ascii=False,
            )
            + "\n"
        )
        RUNNER_FILE.write_text(
            json.dumps(
                {"_generator": generator, "providers": runner_providers},
                indent=2,
                ensure_ascii=False,
            )
            + "\n"
        )
        print(
            f"wrote {len(sdk_models)} models from {PACKAGE}@{source['version']} "
            f"to {SDK_FILE.relative_to(REPO_ROOT)} and {RUNNER_FILE.relative_to(REPO_ROOT)}"
        )

    if args.changes_out:
        installed_version = installed_pi_ai_version()
        _, installed_archive = download_package(installed_version)
        overlay = read_json(CURATED_FILE).get("overlay", {})
        upstream_costs = {
            f"{PROVIDER_MAP[pi_provider]}/{entry['id']}": entry.get("cost")
            for pi_provider, provider_entries in upstream.items()
            for entry in provider_entries
        }
        summary = {
            "pi_ai_version": source["version"],
            "written": not unchanged,
            "held_prices": [
                {
                    "id": model_id,
                    "held": held["cost"],
                    "upstream": upstream_costs.get(model_id),
                    "reason": held["reason"],
                }
                for model_id, held in HELD_PRICES.items()
            ],
            **changes(
                old_sdk.get("models", []),
                sdk_models,
                list(overlay),
                chat_entries(installed_archive),
                installed_version,
            ),
        }
        args.changes_out.write_text(json.dumps(summary, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
