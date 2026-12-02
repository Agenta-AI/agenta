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

`updates_needed` names each harness whose newer build adds a model, with those models and
`cases`: the real-run cases (`harness,provider,model,route`) of each new model. They are also
the routes on which that model fails while the pinned build runs. For Pi,
only models the SDK catalog lists count. An update whose package an open pull request into the
release branch already moves is listed under `pending` with that pull request's number, and not
under `updates_needed`. A failed probe is listed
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
from typing import Any, Dict, List, Optional, Tuple

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[2]
RUNNER_PACKAGE_JSON = REPO_ROOT / "services/runner/package.json"
SDK_CATALOG = REPO_ROOT / "sdks/python/agenta/sdk/agents/data/pi_models.generated.json"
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
            data = response.read()
        partial = target.with_name(target.name + ".part")
        partial.write_bytes(data)
        os.replace(partial, target)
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


def run_clean(command: List[str], timeout: int) -> "subprocess.CompletedProcess[str]":
    """Run a command with a clean environment, so an outer Claude Code session's variables
    do not change the result. A failure carries the end of stderr."""
    env = {"HOME": os.environ["HOME"], "PATH": os.environ["PATH"]}
    try:
        return subprocess.run(
            command,
            check=True,
            capture_output=True,
            text=True,
            env=env,
            timeout=timeout,
        )
    except subprocess.CalledProcessError as error:
        raise RuntimeError(
            f"{' '.join(command[:2])} failed ({error.returncode}): {(error.stderr or '')[-500:]}"
        ) from error


def claude_models(sdk_version: str, work_dir: Path) -> List[str]:
    """The model values one claude-agent-sdk build offers to the local Claude login."""
    prefix = work_dir / f"claude-agent-sdk-{sdk_version}"
    sdk = prefix / "node_modules" / CLAUDE_SDK / "sdk.mjs"
    if not sdk.exists():
        # No install scripts, and only HOME and PATH in the environment, so a new release
        # cannot read the session's secrets.
        run_clean(
            [
                "npm",
                "install",
                "--ignore-scripts",
                "--prefix",
                str(prefix),
                f"{CLAUDE_SDK}@{sdk_version}",
            ],
            timeout=300,
        )
    result = run_clean(
        ["node", str(HERE / "probe_claude_models.mjs"), str(sdk)], timeout=180
    )
    return [line.split("\t", 1)[0] for line in result.stdout.splitlines() if line]


def check(
    pinned: Dict[str, str],
    latest: Dict[str, str],
    installed_pi_ai: str,
    work_dir: Path,
    catalog: set,
    open_pins: Dict[str, List[Tuple[int, str]]],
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
    updates: List[Dict[str, Any]] = []
    pending: List[Dict[str, Any]] = []
    errors: List[Dict[str, str]] = []

    def compare(harness: str, versions: Dict[str, str], probe, resolve) -> None:
        """`resolve` gives the old and new version that `probe` lists models for."""
        try:
            old, new = resolve()
            models = [] if old == new else new_ids(probe(old), probe(new))
        except Exception as error:  # noqa: BLE001 - one failed probe must not stop the others
            errors.append(
                {"harness": harness, "error": f"{type(error).__name__}: {error}"}
            )
            return
        if harness == "pi_core":
            models = [m for m in models if f"openai-codex/{m}" in catalog]
        if not models:
            return
        update = {
            "harness": harness,
            "versions": versions,
            "models": models,
            "cases": harness_cases(harness, models),
        }
        # Pending only when one open PR moves every package of the update to at least
        # the detected version; a PR that moves one package, or to an older version,
        # does not make this update.
        prs = {number for p in versions for number, _ in open_pins.get(p, [])}
        covering = sorted(
            number
            for number in prs
            if all(
                any(
                    n == number and not is_newer(v, pin)
                    for n, pin in open_pins.get(p, [])
                )
                for p, v in versions.items()
            )
        )
        if covering:
            pending.append({**update, "pull_request": covering[0]})
        else:
            updates.append(update)

    if packages["pi_coding_agent"]["newer"]:
        compare(
            "pi_core",
            {PACKAGES["pi_coding_agent"]: latest["pi_coding_agent"]},
            pi_codex_models,
            lambda: (installed_pi_ai, pi_ai_version(latest["pi_coding_agent"])),
        )
    if packages["openai_codex"]["newer"]:
        compare(
            "codex",
            {
                PACKAGES["openai_codex"]: latest["openai_codex"],
                PACKAGES["codex_acp"]: latest["codex_acp"],
            },
            lambda version: codex_list_models(version, work_dir),
            lambda: (pinned["openai_codex"], latest["openai_codex"]),
        )
    if packages["claude_agent_acp"]["newer"]:
        compare(
            "claude",
            {PACKAGES["claude_agent_acp"]: latest["claude_agent_acp"]},
            lambda version: claude_models(version, work_dir),
            lambda: (
                claude_sdk_version(pinned["claude_agent_acp"]),
                claude_sdk_version(latest["claude_agent_acp"]),
            ),
        )
    return {
        "schema_version": 1,
        "packages": packages,
        "updates_needed": updates,
        "pending": pending,
        "errors": errors,
    }


def harness_cases(harness: str, models: List[str]) -> List[str]:
    """The real-run cases of the models a harness update brings. Pi brings `openai-codex`
    models, which run only on the ChatGPT subscription route; the other providers' models run
    on the pinned Pi already, because the runner registers them from its own file."""
    if harness == "pi_core":
        return [f"pi_core,openai-codex,openai-codex/{m},subscription" for m in models]
    provider = "openai" if harness == "codex" else "anthropic"
    return [
        f"{harness},{provider},{m},{route}"
        for m in models
        for route in ("gateway", "subscription")
    ]


def open_pr_pins(release_branch: str) -> Dict[str, List[Tuple[int, str]]]:
    """Package -> (number, version) of each open pull request into the release branch whose
    `services/runner/package.json` changes that package's version."""
    listed = subprocess.run(
        [
            "gh",
            "pr",
            "list",
            "--repo",
            "Agenta-AI/agenta",
            "--state",
            "open",
            "--base",
            release_branch,
            "--limit",
            "200",
            "--json",
            "number,files",
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    pins: Dict[str, List[Tuple[int, str]]] = {}
    for pr in json.loads(listed.stdout):
        if not any(f["path"] == "services/runner/package.json" for f in pr["files"]):
            continue
        files = subprocess.run(
            [
                "gh",
                "api",
                f"repos/Agenta-AI/agenta/pulls/{pr['number']}/files",
                "--paginate",
            ],
            check=True,
            capture_output=True,
            text=True,
        )
        for changed in json.loads(files.stdout):
            if changed["filename"] != "services/runner/package.json":
                continue
            for line in changed.get("patch", "").splitlines():
                if not line.startswith("+"):
                    continue
                for package in PACKAGES.values():
                    match = re.search(rf'"{re.escape(package)}":\s*"([^"]+)"', line)
                    if match:
                        pins.setdefault(package, []).append(
                            (pr["number"], match.group(1))
                        )
    return pins


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, required=True, help="write the JSON here")
    parser.add_argument("--work-dir", type=Path, help="download cache")
    parser.add_argument(
        "--release-branch", required=True, help="the open release branch, from `start`"
    )
    args = parser.parse_args()

    sys.path.insert(0, str(HERE))
    from daily_state import home
    from generate_pi_catalog import installed_pi_ai_version

    work_dir = args.work_dir or home() / "cache"
    package_json = json.loads(RUNNER_PACKAGE_JSON.read_text())
    installed_pi_ai = installed_pi_ai_version()
    result = check(
        pinned_versions(package_json),
        {key: latest_version(name) for key, name in PACKAGES.items()},
        installed_pi_ai,
        work_dir,
        {
            m["id"]
            for m in json.loads(SDK_CATALOG.read_text())["models"]
            if not m.get("retired")
        },
        open_pr_pins(args.release_branch),
    )
    text = json.dumps(result, indent=2) + "\n"
    args.out.write_text(text)
    print(text, end="")
    return 0


if __name__ == "__main__":
    sys.exit(main())
