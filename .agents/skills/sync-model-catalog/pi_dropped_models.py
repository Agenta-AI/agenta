# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""List the chat models an older pi-ai release lists and a newer one does not.

Step 6 of `harness-update.md`: a saved agent can name such a model, so after a Pi update it
must still run. Run from the repository root:

    uv run .agents/skills/sync-model-catalog/pi_dropped_models.py <OLD> <NEW> --out dropped.json

OLD and NEW are pi-ai versions. Output, by Agenta provider name (`gemini`, `together_ai`,
`openai-codex`, ...), each dropped id in Agenta's spelling. For OpenRouter models,
`still_served` says whether OpenRouter's public model list still has the id; for other
providers it is null (not checked).
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

HERE = Path(__file__).resolve().parent
OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"


def dropped(
    old: Dict[str, Set[str]],
    new: Dict[str, Set[str]],
    provider_map: Dict[str, str],
    openrouter_listed: Optional[Set[str]],
) -> Dict[str, List[Dict[str, Any]]]:
    """Pi provider -> ids, for two releases, to Agenta provider -> dropped entries."""
    out: Dict[str, List[Dict[str, Any]]] = {}
    for pi_provider, ids in old.items():
        gone = sorted(ids - new.get(pi_provider, set()))
        if not gone:
            continue
        provider = provider_map[pi_provider]
        out[provider] = [
            {
                "id": f"{provider}/{model_id}",
                "still_served": (model_id in openrouter_listed)
                if provider == "openrouter" and openrouter_listed is not None
                else None,
            }
            for model_id in gone
        ]
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("old")
    parser.add_argument("new")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    sys.path.insert(0, str(HERE))
    from generate_pi_catalog import PROVIDER_MAP, chat_entries, download_package

    def ids(version: str) -> Dict[str, Set[str]]:
        _, archive = download_package(version)
        return {p: {e["id"] for e in es} for p, es in chat_entries(archive).items()}

    request = urllib.request.Request(
        OPENROUTER_MODELS_URL, headers={"User-Agent": "agenta-model-catalog-audit"}
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        listed = {model["id"] for model in json.load(response)["data"]}
    result = dropped(ids(args.old), ids(args.new), PROVIDER_MAP, listed)
    text = json.dumps(result, indent=2) + "\n"
    args.out.write_text(text)
    print(text, end="")
    return 0


if __name__ == "__main__":
    sys.exit(main())
