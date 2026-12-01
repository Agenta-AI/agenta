# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Compare the pinned harness versions with npm `latest`, and list the models a newer build adds.

Run from the repository root:

    uv run .agents/skills/sync-model-catalog/check_harness_versions.py \\
        --out harness.json [--work-dir <cache folder>]

Pins come from `services/runner/package.json`. For each harness with a newer release:

- Pi: the `openai-codex` chat models of the newest pi-ai that the installed pi-ai lacks. Other
  providers need no Pi update, because the runner registers a model the installed Pi lacks
  from its own file. A local ChatGPT login writes no `models.json`, so it does.
- Codex: the `list` presets of the newest `@openai/codex` binary that the pinned binary lacks
  (read with `codex_bundled_models.py`; the binary is not run).
- Claude: the models the `claude-agent-sdk` bundled by the newest claude-agent-acp offers that
  the pinned one does not (`probe_claude_models.mjs`, with the local Claude login).

`updates_needed` names each harness whose newer build adds a model. A failed probe is listed
under `errors` and does not stop the others. Downloads are kept in `--work-dir` (default
`$AGENTA_MODEL_SYNC_HOME/cache`).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tarfile
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[2]
RUNNER_PACKAGE_JSON = REPO_ROOT / "services/runner/package.json"
REGISTRY = "https://registry.npmjs.org"
CODEX_BINARY = "package/vendor/x86_64-unknown-linux-musl/bin/codex"
CLAUDE_SDK = "@anthropic-ai/claude-agent-sdk"

# State key -> npm package. The keys are the `versions_seen` keys of the daily state file.
PACKAGES = {
    "pi_coding_agent": "@earendil-works/pi-coding-agent",
    "pi_acp": "pi-acp",
    "claude_agent_acp": "@agentclientprotocol/claude-agent-acp",
    "codex_acp": "@agentclientprotocol/codex-acp",
    "openai_codex": "@openai/codex",
}


def version_key(version: str) -> tuple:
    """Numeric parts of a release version, for ordering (`1.10.0` > `1.9.2`)."""
    return tuple(int(part) for part in re.findall(r"\d+", version.split("-")[0]))


def is_newer(latest: str, pinned: str) -> bool:
    return version_key(latest) > version_key(pinned)


def pinned_versions(package_json: Dict[str, Any]) -> Dict[str, str]:
    dependencies = package_json["dependencies"]
    runtime = package_json["runtimeAgentPins"]
    return {
        key: runtime.get(name) or dependencies[name] for key, name in PACKAGES.items()
    }


def registry(package: str, version: Optional[str] = None) -> Dict[str, Any]:
    url = f"{REGISTRY}/{package.replace('/', '%2F')}" + (
        f"/{version}" if version else ""
    )
    with urllib.request.urlopen(url, timeout=60) as response:
        return json.load(response)


def latest_version(package: str) -> str:
    return registry(package)["dist-tags"]["latest"]


def download(url: str, target: Path) -> Path:
    if not target.exists():
        target.parent.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(url, timeout=600) as response:
            target.write_bytes(response.read())
    return target


def new_ids(old: List[str], new: List[str]) -> List[str]:
    return [model for model in new if model not in old]


def pi_ai_version(pi_coding_agent_version: str) -> str:
    meta = registry(PACKAGES["pi_coding_agent"], pi_coding_agent_version)
    return meta["dependencies"]["@earendil-works/pi-ai"]


def pi_codex_models(version: str) -> List[str]:
    """The `openai-codex` chat model ids of one pi-ai release."""
    sys.path.insert(0, str(HERE))
    from generate_pi_catalog import chat_entries, download_package

    _, archive = download_package(version)
    return [entry["id"] for entry in chat_entries(archive)["openai-codex"]]


def codex_list_models(version: str, work_dir: Path) -> List[str]:
    """The `list` presets of one `@openai/codex` Linux x64 build, in priority order."""
    sys.path.insert(0, str(HERE))
    from codex_bundled_models import bundled_models

    build = f"{version}-linux-x64"
    meta = registry(PACKAGES["openai_codex"], build)
    tarball = download(meta["dist"]["tarball"], work_dir / f"openai-codex-{build}.tgz")
    with tarfile.open(tarball, mode="r:gz") as archive:
        member = archive.extractfile(CODEX_BINARY)
        if member is None:
            raise RuntimeError(f"{CODEX_BINARY} is missing from @openai/codex@{build}")
        presets = bundled_models(member.read())
    listed = [
        (int(info.get("priority", "999")), slug)
        for slug, info in presets.items()
        if info.get("visibility") == "list"
    ]
    return [slug for _, slug in sorted(listed)]


def claude_sdk_version(acp_version: str) -> str:
    meta = registry(PACKAGES["claude_agent_acp"], acp_version)
    return meta["dependencies"][CLAUDE_SDK]


def claude_models(sdk_version: str, work_dir: Path) -> List[str]:
    """The model values one claude-agent-sdk build offers to the local Claude login."""
    prefix = work_dir / f"claude-agent-sdk-{sdk_version}"
    sdk = prefix / "node_modules" / CLAUDE_SDK / "sdk.mjs"
    if not sdk.exists():
        subprocess.run(
            ["npm", "install", "--prefix", str(prefix), f"{CLAUDE_SDK}@{sdk_version}"],
            check=True,
            capture_output=True,
        )
    # A clean environment, so an outer Claude Code session's variables do not change the list.
    env = {"HOME": os.environ["HOME"], "PATH": os.environ["PATH"]}
    result = subprocess.run(
        ["node", str(HERE / "probe_claude_models.mjs"), str(sdk)],
        check=True,
        capture_output=True,
        text=True,
        env=env,
        timeout=180,
    )
    return [line.split("\t", 1)[0] for line in result.stdout.splitlines() if line]


def check(
    pinned: Dict[str, str],
    latest: Dict[str, str],
    installed_pi_ai: str,
    work_dir: Path,
) -> Dict[str, Any]:
    packages = {
        key: {
            "package": PACKAGES[key],
            "pinned": pinned[key],
            "latest": latest[key],
            "newer": is_newer(latest[key], pinned[key]),
        }
        for key in PACKAGES
    }
    new_models: Dict[str, Any] = {}
    updates: List[Dict[str, Any]] = []
    errors: List[Dict[str, str]] = []

    def compare(harness: str, versions: Dict[str, str], probe, old: str, new: str):
        try:
            models = new_ids(probe(old), probe(new))
        except Exception as error:  # noqa: BLE001 - one failed probe must not stop the others
            errors.append(
                {"harness": harness, "error": f"{type(error).__name__}: {error}"}
            )
            return
        new_models[harness] = {"from": old, "to": new, "models": models}
        if models:
            updates.append({"harness": harness, "versions": versions, "models": models})

    if packages["pi_coding_agent"]["newer"]:
        compare(
            "pi_core",
            {PACKAGES["pi_coding_agent"]: latest["pi_coding_agent"]},
            pi_codex_models,
            installed_pi_ai,
            pi_ai_version(latest["pi_coding_agent"]),
        )
    if packages["openai_codex"]["newer"]:
        compare(
            "codex",
            {
                PACKAGES["openai_codex"]: latest["openai_codex"],
                PACKAGES["codex_acp"]: latest["codex_acp"],
            },
            lambda version: codex_list_models(version, work_dir),
            pinned["openai_codex"],
            latest["openai_codex"],
        )
    if packages["claude_agent_acp"]["newer"]:
        try:
            old_sdk = claude_sdk_version(pinned["claude_agent_acp"])
            new_sdk = claude_sdk_version(latest["claude_agent_acp"])
        except Exception as error:  # noqa: BLE001
            errors.append(
                {"harness": "claude", "error": f"{type(error).__name__}: {error}"}
            )
        else:
            if old_sdk != new_sdk:
                compare(
                    "claude",
                    {PACKAGES["claude_agent_acp"]: latest["claude_agent_acp"]},
                    lambda version: claude_models(version, work_dir),
                    old_sdk,
                    new_sdk,
                )
    return {
        "schema_version": 1,
        "packages": packages,
        "new_models": new_models,
        "updates_needed": updates,
        "errors": errors,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, required=True, help="write the JSON here")
    parser.add_argument("--work-dir", type=Path, help="download cache")
    args = parser.parse_args()

    home = Path(
        os.environ.get("AGENTA_MODEL_SYNC_HOME") or Path.home() / "agenta-model-sync"
    )
    work_dir = args.work_dir or home / "cache"
    package_json = json.loads(RUNNER_PACKAGE_JSON.read_text())
    installed_pi_ai = package_json["dependencies"]["pi-coding-agent-pi-ai"].rsplit(
        "@", 1
    )[1]
    result = check(
        pinned_versions(package_json),
        {key: latest_version(name) for key, name in PACKAGES.items()},
        installed_pi_ai,
        work_dir,
    )
    text = json.dumps(result, indent=2) + "\n"
    args.out.write_text(text)
    print(text, end="")
    return 0


if __name__ == "__main__":
    sys.exit(main())
