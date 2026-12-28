# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""State and report of the daily model catalog run.

The files live outside the repository, in `$AGENTA_MODEL_SYNC_HOME` (default
`~/agenta-model-sync/`):

- `state.json`: what the next run continues from.
- `runs/<date>/report.json` and `runs/<date>/report.md`: one run's report.

Commands, run from the repository root:

    uv run .agents/skills/sync-model-catalog/daily_state.py start [--dry-run]
    uv run .agents/skills/sync-model-catalog/daily_state.py cases --run-dir <run dir> [--skip-harness <harness> ...]
    uv run .agents/skills/sync-model-catalog/daily_state.py finish --report <draft.json> [--dry-run]
    uv run .agents/skills/sync-model-catalog/daily_state.py compose-unset
    uv run .agents/skills/sync-model-catalog/daily_state.py deploy-mode --release-branch <release branch>
    uv run .agents/skills/sync-model-catalog/daily_state.py stack-check --release-branch <release branch>

`start` refuses an env file that sets a variable the docker-compose files read, creates the
state file when it is absent, clears pull requests that are no longer open, finds the open
release branch (the newest `release/v*` on origin), checks that the release branch carries
every file the job runs, empties today's run folder (UTC date), and prints all of it as JSON,
with `exclude`: the models that earlier runs took out of a recommended list and that have not
passed a real run since. It exits with code 1 and an `error` when there is no release branch
or a file is missing.

`cases` prints the real-run case list of step 7 from the step outputs in the run folder.

`finish` reads the draft report (date, release branch, pull requests, changes, owner items,
the real-run case count, errors) and the step outputs in the run folder that exist
(`catalog-changes.json`, `proposal.json`, `recommended-changes.json`, `harness.json`,
`model-runs/results.json`). A job worktree with work that is not pushed is an error. It
derives the outcome, writes both report files, updates the state file and prints `report.md`.
Every open owner item of the state stays until today's data resolves it (`is_resolved`); the
draft does not need to repeat it.

`--dry-run`: `start` saves nothing to the state file, and `finish` gives outcome `dry_run`,
lists work that is not pushed without an error, writes the report and leaves the state file
alone.

`compose-unset` prints `-u NAME` for each variable of the current environment that a
docker-compose file reads, for `env $(... compose-unset) bash ./hosting/docker-compose/run.sh`.
It never unsets a variable of `KEEP_VARIABLES`: the compose files read `HOME` for the Pi login
mount, and `run.sh` needs the shell's own variables.

`deploy-mode`, run from the job worktree, prints how step 7 deploys the runner. The runner
image holds `services/runner` (also `config/pi-models.generated.json`), so a branch that changes
a file there needs `--rebuild runner`; a recreate would run the catalog of the old image.

`stack-check`, run from the job worktree, prints the files that make step 7 refuse the deploy:
the migrations, compose files and Dockerfiles of the test stack (`stack_paths`) that the
branch changes, or that the test stack's HEAD differs in from the release branch.
"""

from __future__ import annotations

import argparse
import ast
import datetime
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

REPO = "Agenta-AI/agenta"
REPO_ROOT = Path(__file__).resolve().parents[3]
ENV_FILE = Path.home() / ".agenta-model-check.env"
PR_KINDS = ("catalog", "rate_card")
PR_ACTIONS = ("opened", "updated", "unchanged")
RUN_STATUSES = ("pass", "fail", "no_credit", "not_run")
SKILL_DIR = ".agents/skills/sync-model-catalog"
# Every file the job runs. A release branch without one of them cannot run the job.
REQUIRED_FILES = (
    f"{SKILL_DIR}/daily.md",
    f"{SKILL_DIR}/harness-update.md",
    f"{SKILL_DIR}/daily_state.py",
    f"{SKILL_DIR}/generate_pi_catalog.py",
    f"{SKILL_DIR}/audit_provider_models.py",
    f"{SKILL_DIR}/check_rate_card.py",
    f"{SKILL_DIR}/check_harness_versions.py",
    f"{SKILL_DIR}/check_model_runs.py",
    f"{SKILL_DIR}/pi_dropped_models.py",
    "services/runner/scripts/cut-pi-cost-patch-fixtures.ts",
)
# Today's generated catalog and the files of the lists a `model_removed` item names.
SDK_CATALOG = "sdks/python/agenta/sdk/agents/data/pi_models.generated.json"
MODEL_LIST_FILES = (
    "api/oss/src/core/gateways/llms/catalog.py",  # AGENTA_CATALOG
    "sdks/python/agenta/sdk/utils/assets.py",
    "sdks/python/agenta/sdk/agents/capabilities.py",
)
# Step 7 owner items whose subject names the catalog branch: the position of the branch in
# the subject's words.
STACK_ITEM_BRANCH = {
    "stack_refused": 0,
    "stack_merge_conflict": 0,
    "stack_not_restored": -1,
}
# Owner item kinds that take a model out of a recommended list. The item names the model.
EXCLUDING_KINDS = ("model_run_failed", "price_check")
PROVIDER_ORDER = ("openrouter", "anthropic", "openai", "gemini")
DAILY_CASE_LIMIT = 20
# Agenta provider of a recommended list -> provider prefix of `AGENTA_MODELS`.
AGENTA_MODEL_PREFIXES = {"gemini": "google"}
AGENTA_CATALOG = "api/oss/src/core/gateways/llms/catalog.py"
# Variables that `compose-unset` never unsets, also when a compose file reads them. The
# compose files mount `${HOME}/.pi/agent` (the Pi logins) into the runner.
KEEP_VARIABLES = ("HOME", "PATH", "USER", "LOGNAME", "SHELL", "PWD", "TMPDIR", "LANG")
RUNNER_DIR = "services/runner/"
# Step 7 refuses a merge into the test stack that changes one of these paths: a migration
# cannot be undone by a reset, and `run.sh` reads the compose files and builds from the
# Dockerfiles. `stack_paths` adds the compose files and Dockerfiles of the stack's `run.sh`
# flags. Other files under `hosting/` (env examples, Kubernetes, Railway) do not change the
# running docker-compose stack.
MIGRATION_DIRS = (
    "api/oss/databases/postgres/migrations",
    "api/ee/databases/postgres/migrations",
)
RUNSH = "hosting/docker-compose/run.sh"
# Free disk that step 7 needs, in GB, by the deploy of the runner.
DEPLOY_DISK_GB = {"recreate": 3, "rebuild": 12}


def home() -> Path:
    return Path(
        os.environ.get("AGENTA_MODEL_SYNC_HOME") or Path.home() / "agenta-model-sync"
    )


def empty_state() -> Dict[str, Any]:
    return {
        "schema_version": 1,
        "last_run": None,
        "pull_requests": {kind: None for kind in PR_KINDS},
        "versions_seen": {},
        "owner_items": [],
    }


def load_state(path: Path) -> Dict[str, Any]:
    if not path.exists():
        return empty_state()
    return json.loads(path.read_text())


def save_json(path: Path, data: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n")


def newest_release(refs: List[str]) -> Optional[str]:
    """The newest `release/vX.Y.Z` among branch names, by version."""
    versions = []
    for ref in refs:
        match = re.fullmatch(r"(?:refs/heads/)?(release/v(\d+)\.(\d+)\.(\d+))", ref)
        if match:
            versions.append((tuple(int(n) for n in match.groups()[1:]), match.group(1)))
    return max(versions)[1] if versions else None


@dataclass
class RunFacts:
    """What today's run found, for deciding whether an open owner item is resolved. A field
    is None when today's run did not produce it: the step did not run, or the run stopped
    with an error. An item whose facts are None stays open."""

    # False when the run stopped with an error: no step output counts then.
    completed: bool = False
    catalog_changes: Optional[Dict[str, Any]] = None
    proposal: Optional[Dict[str, Any]] = None
    harness: Optional[Dict[str, Any]] = None
    run_results: Optional[List[Dict[str, Any]]] = None
    # Today's generated catalog by model id.
    catalog: Optional[Dict[str, Dict[str, Any]]] = None
    # The text of MODEL_LIST_FILES, without the models that no picker offers.
    model_lists: Optional[str] = None
    # Whether `$AGENTA_MODEL_SYNC_HOME/stack-before` exists: the test stack is not restored.
    stack_not_restored: bool = True
    # Whether a branch still has an open pull request, or exists without one.
    branch_open: Callable[[str], bool] = field(default=lambda branch: True)


def price_below_cache_read(pricing: Optional[Dict[str, Any]]) -> bool:
    if not pricing or not pricing.get("cache_read_per_mtok"):
        return False
    cache_read = pricing["cache_read_per_mtok"]
    return any(
        pricing.get(key) is not None and pricing[key] < cache_read
        for key in ("input_per_mtok", "output_per_mtok")
    )


def is_resolved(item: Dict[str, Any], facts: RunFacts) -> bool:
    """Whether today's data shows that an open owner item is resolved. The subjects follow
    the owner item table of daily.md, so the first word names the model, provider, harness,
    package or branch."""
    kind = item["kind"]
    words = item["subject"].split()
    first = words[0].rstrip(":") if words else ""
    model = item.get("model") or first
    if kind in STACK_ITEM_BRANCH and not facts.branch_open(
        words[STACK_ITEM_BRANCH[kind]]
    ):
        return True
    if kind == "held_price":
        if facts.catalog_changes is None:
            return False
        held = {entry["id"] for entry in facts.catalog_changes.get("held_prices", [])}
        return model not in held
    if kind == "price_check":
        if facts.catalog is None:
            return False
        entry = facts.catalog.get(model)
        return entry is None or not price_below_cache_read(entry.get("pricing"))
    if kind == "model_removed":
        if facts.catalog is None or facts.model_lists is None:
            return False
        entry = facts.catalog.get(model)
        if entry is not None and not entry.get("retired"):
            return True  # the provider lists it again
        provider, _, name = model.partition("/")
        spellings = {model, f"{AGENTA_MODEL_PREFIXES.get(provider, provider)}/{name}"}
        if provider == "openai":
            spellings.add(name)  # `supported_llm_models` spells OpenAI ids without it
        return not any(f'"{s}"' in facts.model_lists for s in spellings)
    if kind == "unplaced_family":
        if facts.proposal is None:
            return False
        providers = facts.proposal.get("providers", {}).values()
        # A provider that was not checked (no key) has no `unplaced` list: unknown.
        if any("unplaced" not in provider for provider in providers):
            return False
        unplaced = {
            entry["id"] for provider in providers for entry in provider["unplaced"]
        }
        return model not in unplaced
    if kind in ("harness_update_pending", "harness_update_failed"):
        if facts.harness is None or len(words) < 2:
            return False
        version = words[1].rstrip(":")
        if facts.harness.get("errors"):
            return False  # a probe failed today, so an absent entry proves nothing
        entries = facts.harness.get("pending", [])
        if kind == "harness_update_failed":
            entries = [*entries, *facts.harness.get("updates_needed", [])]
        return not any(e["versions"].get(first) == version for e in entries)
    if kind == "probe_failed":
        if facts.harness is None:
            return False
        return first not in {e["harness"] for e in facts.harness.get("errors", [])}
    if kind == "model_run_failed":
        return facts.run_results is not None and any(
            c["status"] == "pass" and c["case"]["model"] == model
            for c in facts.run_results
        )
    if kind == "no_credit":
        return facts.run_results is not None and any(
            c["status"] == "pass" and c["case"]["provider"] == first
            for c in facts.run_results
        )
    if kind == "stack_not_restored":
        return not facts.stack_not_restored
    if kind in ("stack_not_clean", "stack_merge_conflict", "stack_refused"):
        # Step 7 wrote results only after the stack passed every precondition.
        return facts.run_results is not None
    if kind in ("merge_conflict", "run_check_skipped"):
        # A run past step 2 merged the release branch; `finish` adds `run_check_skipped`
        # again when it still applies.
        return facts.completed
    return False


def merge_owner_items(
    previous: List[Dict[str, Any]],
    today: List[Dict[str, Any]],
    date: str,
    facts: RunFacts,
) -> List[Dict[str, Any]]:
    """Today's items, then every open item of the state that today's data does not resolve.
    Each item keeps the first date it was reported. The session does not need to copy an
    open item into the draft: an item leaves only when `is_resolved` says so."""
    first_seen = {(i["kind"], i["subject"]): i["first_seen"] for i in previous}
    items = [
        {
            "kind": item["kind"],
            "subject": item["subject"],
            **{key: item[key] for key in ("model", "detail") if item.get(key)},
            "first_seen": first_seen.get((item["kind"], item["subject"]), date),
            "reported_on": date,
        }
        for item in today
    ]
    reported = {(i["kind"], i["subject"]) for i in items}
    items += [
        i
        for i in previous
        if (i["kind"], i["subject"]) not in reported and not is_resolved(i, facts)
    ]
    return items


def excluded_models(owner_items: List[Dict[str, Any]]) -> List[str]:
    """The models that open owner items keep out of the recommended lists."""
    # Items saved before owner items kept `model` have none; they exclude nothing.
    models = [i.get("model") for i in owner_items if i["kind"] in EXCLUDING_KINDS]
    return sorted({m for m in models if m})


def outcome(report: Dict[str, Any], dry_run: bool = False) -> str:
    actions = {pr["action"] for pr in report.get("pull_requests", [])}
    if report.get("errors"):
        return "error"
    if dry_run:
        return "dry_run"
    if "opened" in actions:
        return "pr_opened"
    if "updated" in actions:
        return "pr_updated"
    return "no_change"


def check_draft(report: Dict[str, Any]) -> List[str]:
    """What is wrong with a draft report; empty when it is valid."""
    problems = []
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(report.get("date"))):
        problems.append("date must be YYYY-MM-DD")
    if not str(report.get("release_branch", "")).startswith("release/v"):
        problems.append("release_branch must be the branch `start` printed")
    for pr in report.get("pull_requests", []):
        if pr.get("kind") not in PR_KINDS or pr.get("action") not in PR_ACTIONS:
            problems.append(f"pull request entry {pr} needs a kind and an action")
        elif not isinstance(pr.get("number"), int) or not pr.get("branch"):
            problems.append(f"pull request entry {pr} needs a number and a branch")
    for item in report.get("owner_items", []):
        if not item.get("kind") or not item.get("subject"):
            problems.append(f"owner item {item} needs a kind and a subject")
        elif item["kind"] in EXCLUDING_KINDS and not item.get("model"):
            problems.append(f"owner item {item} needs the model it names")
    real_run = report.get("real_run")
    if real_run is None:
        if not report.get("errors"):
            problems.append(
                "real_run.cases is required: the length of the step 7 case list (0 when empty)"
            )
    elif not isinstance(real_run.get("cases"), int) or real_run["cases"] < 0:
        problems.append("real_run.cases must be the length of the step 7 case list")
    return problems


def run_outputs(run_dir: Path, real_run: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """The report fields that come from the step outputs in the run folder."""
    out: Dict[str, Any] = {
        "run_check": {status: 0 for status in RUN_STATUSES},
        "run_check_missing": None,
        "recommended": {},
        "installed_pi_price_differences": [],
        "versions_seen": None,
    }
    results = run_dir / "model-runs/results.json"
    cases = json.loads(results.read_text())["cases"] if results.exists() else []
    for case in cases:
        out["run_check"][case["status"]] += 1
    planned = (real_run or {}).get("cases", 0)
    missing = max(planned - len(cases), 0)
    if missing:
        reason = (real_run or {}).get("not_run_reason") or (
            "daily limit"
            if len(cases) == DAILY_CASE_LIMIT
            else "the check wrote no result for them"
        )
        out["run_check"]["not_run"] += missing
        out["run_check_missing"] = {
            "count": missing,
            "planned": planned,
            "reason": reason,
        }
    recommended = run_dir / "recommended-changes.json"
    if recommended.exists():
        out["recommended"] = json.loads(recommended.read_text())["providers"]
    changes = run_dir / "catalog-changes.json"
    if changes.exists():
        out["installed_pi_price_differences"] = json.loads(changes.read_text())[
            "installed_pi_price_differences"
        ]
    harness = run_dir / "harness.json"
    if harness.exists():
        packages = json.loads(harness.read_text())["packages"]
        out["versions_seen"] = {key: p["latest"] for key, p in packages.items()}
    return out


def apply_run(
    state: Dict[str, Any],
    report: Dict[str, Any],
    report_path: str,
    versions_seen: Optional[Dict[str, str]],
) -> Dict[str, Any]:
    pull_requests = dict(state["pull_requests"])
    for pr in report.get("pull_requests", []):
        pull_requests[pr["kind"]] = {
            key: pr[key] for key in ("number", "url", "branch", "base") if key in pr
        }
    return {
        **state,
        "last_run": {
            "date": report["date"],
            "outcome": report["outcome"],
            "report": report_path,
        },
        "pull_requests": pull_requests,
        "versions_seen": versions_seen or state["versions_seen"],
        "owner_items": report["owner_items"],
    }


OUTCOME_TEXT = {
    "no_change": "Nothing changed. No pull request.",
    "pr_opened": "Pull request opened.",
    "pr_updated": "Pull request updated.",
    "dry_run": "Dry run. Nothing was pushed.",
    "error": "The run stopped with an error.",
}


def render_report(report: Dict[str, Any]) -> str:
    recommended = report.get("recommended", {})
    first_changes = {
        provider: change
        for provider, change in recommended.items()
        if change["first_after"] != change["first_before"]
    }
    lines = [
        f"# Model catalog daily run, {report['date']}",
        "",
        OUTCOME_TEXT[report["outcome"]],
        "",
        "## Needs your decision",
        "",
    ]
    items = report.get("owner_items", [])
    decisions = [
        f"- {item['subject']} (since {item['first_seen']})"
        + (f": {item['detail']}" if item.get("detail") else "")
        for item in items
    ]
    decisions += [
        f"- The first model (the default of a new agent) of {provider} changes: "
        f"{change['first_before']} -> {change['first_after']}"
        + (f". {change['first_reason']}." if change.get("first_reason") else "")
        for provider, change in first_changes.items()
    ]
    decisions += [
        f"- {provider}: {', '.join(change['removed'])} leave the recommended list"
        for provider, change in recommended.items()
        if change["removed"]
    ]
    lines += decisions or ["Nothing."]
    prs = report.get("pull_requests", [])
    if prs:
        lines += ["", "## Pull requests", ""]
        lines += [
            f"- {pr['kind'].replace('_', ' ')}: {pr.get('url', '')} ({pr['action']})"
            for pr in prs
        ]
    if recommended:
        lines += ["", "## Recommended models", ""]
        for provider, change in recommended.items():
            first = (
                f"first model {change['first_before']} -> {change['first_after']}"
                if provider in first_changes
                else f"first model {change['first_after']} (same)"
            )
            moved = [
                *(["added: " + ", ".join(change["added"])] if change["added"] else []),
                *(
                    ["removed: " + ", ".join(change["removed"])]
                    if change["removed"]
                    else []
                ),
                *(
                    ["held out: " + ", ".join(change["excluded"])]
                    if change.get("excluded")
                    else []
                ),
            ]
            lines.append(
                f"- {provider}: {first}; "
                + ("; ".join(moved) if moved else "no other change")
                + "."
            )
    changes = report.get("changes", {})
    lines += [
        "",
        "## Changes",
        "",
        f"- Catalog models added: {changes.get('models_added', 0)}, removed: "
        f"{changes.get('models_removed', 0)}.",
        f"- Prices changed: {changes.get('prices_changed', 0)}.",
        "- Harness updates: "
        + (", ".join(changes.get("harness_updates", [])) or "none")
        + ".",
    ]
    run_check = report.get("run_check", {})
    lines += [
        "",
        "## Real-run check",
        "",
        ", ".join(f"{status}: {run_check.get(status, 0)}" for status in RUN_STATUSES)
        + ".",
    ]
    missing = report.get("run_check_missing")
    if missing:
        lines += [
            "",
            f"{missing['count']} of {missing['planned']} cases did not run: "
            f"{missing['reason']}. Those models are not proven by a real run.",
        ]
    differences = report.get("installed_pi_price_differences", [])
    details = [
        *report.get("details", []),
        *(
            [
                {
                    "title": "Installed Pi prices that differ from the catalog",
                    "path": "catalog-changes.json (installed_pi_price_differences)",
                    "count": len(differences),
                }
            ]
            if differences
            else []
        ),
    ]
    if details:
        lines += ["", "## Details in files", ""]
        lines += [f"- {d['title']}: {d['count']} rows, in {d['path']}" for d in details]
    unpushed = report.get("unpushed", [])
    if unpushed:
        lines += ["", "## Not pushed", ""] + [f"- {u}" for u in unpushed]
    errors = report.get("errors", [])
    if errors:
        lines += ["", "## Errors", ""] + [f"- {error}" for error in errors]
    return "\n".join(lines) + "\n"


def compose_variables(root: Path) -> set:
    """Every variable name a docker-compose file of the repository reads."""
    names: set = set()
    for path in (root / "hosting" / "docker-compose").rglob("docker-compose*.yml"):
        names |= set(re.findall(r"\$\{?([A-Z_][A-Z0-9_]*)", path.read_text()))
    return names


def compose_unset_names(compose_names: set, environ: set) -> List[str]:
    """The variables that `compose-unset` unsets: set, read by a compose file, not kept."""
    return sorted((compose_names & environ) - set(KEEP_VARIABLES))


def deploy_mode(changed_files: List[str]) -> Dict[str, Any]:
    """How step 7 deploys the runner, from the files the branch changes."""
    runner_files = sorted(f for f in changed_files if f.startswith(RUNNER_DIR))
    runner = "rebuild" if runner_files else "recreate"
    return {
        "runner": runner,
        "runsh_runner": f"--{runner} runner",
        "disk_gb_needed": DEPLOY_DISK_GB[runner],
        "runner_files": runner_files,
    }


def compose_builds(text: str) -> List[Dict[str, str]]:
    """The `context` and `dockerfile` of each `build:` mapping of a compose file, in any key
    order. A short form (`build: <context>`) gives the context only."""
    builds: List[Dict[str, str]] = []
    indent: Optional[int] = None
    for raw in text.splitlines():
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            continue
        level = len(raw) - len(raw.lstrip())
        if indent is not None and level <= indent:
            indent = None
        if match := re.match(r"build:\s*(\S*)", stripped):
            if match.group(1):
                builds.append({"context": match.group(1)})
            else:
                builds.append({})
                indent = level
        elif indent is not None and (
            match := re.match(r"(context|dockerfile):\s*(\S+)", stripped)
        ):
            builds[-1][match.group(1)] = match.group(2).strip("'\"")
    return builds


def in_repo(path: str, root: Path) -> bool:
    return not os.path.isabs(path) or Path(path).resolve().is_relative_to(
        root.resolve()
    )


def stack_paths(runsh_args: str, root: Path) -> List[str]:
    """The paths whose change reaches the test stack that `run.sh <runsh_args>` deploys: the
    migrations, `run.sh`, the compose files it reads (as `run.sh` picks them from the license
    and image flags, plus `--compose-file`), and the Dockerfiles those compose files build."""
    args = shlex.split(runsh_args)
    license, image, local, ssl = "oss", "gh", False, False
    extra: List[str] = []
    for arg, value in zip(args, [*args[1:], ""]):
        if arg == "--license":
            license = value
        elif arg in ("--oss", "--ee"):
            license = arg[2:]
        elif arg in ("--dev", "--gh"):
            image = arg[2:]
        elif arg in ("--image", "--dockerfile"):
            image = value
        elif arg == "--local":
            local = True
        elif arg == "--ssl":
            ssl = True
        elif arg == "--compose-file":
            extra.append(value)
    stage = (
        "dev" if image == "dev" else "gh.local" if local else "gh.ssl" if ssl else "gh"
    )
    compose_dir = f"hosting/docker-compose/{license}"
    compose = [f"{compose_dir}/docker-compose.{stage}.yml"] + [
        name if "/" in name else f"{compose_dir}/{name}" for name in extra
    ]
    # Compose resolves a relative `build.context` of every merged file against the
    # directory of the first file.
    base_dir = os.path.dirname(compose[0])
    dockerfiles = set()
    for path in compose:
        if not (root / path).exists():
            continue
        for build in compose_builds((root / path).read_text()):
            context = build.get("context", ".")
            dockerfile = build.get("dockerfile", "Dockerfile")
            dockerfiles.add(
                os.path.normpath(os.path.join(base_dir, context, dockerfile))
            )
    # `run.sh` accepts a compose file outside the repository. It is read above, but git
    # gets only the paths inside the repository.
    inside = [p for p in [*compose, *sorted(dockerfiles)] if in_repo(p, root)]
    return [*MIGRATION_DIRS, RUNSH, *inside]


def git_diff_names(*revisions: str, paths: List[str]) -> List[str]:
    result = subprocess.run(
        ["git", "diff", "--name-only", *revisions, "--", *paths],
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout.split()


def stack_check(release_branch: str) -> Dict[str, Any]:
    """The files that make step 7 refuse the deploy: what the branch changes, and what the
    test stack's HEAD differs in from the release branch, on the paths of `stack_paths`."""
    paths = stack_paths(os.environ.get("AGENTA_MODEL_CHECK_RUNSH_ARGS", ""), REPO_ROOT)
    stack_head = subprocess.run(
        ["git", "-C", os.environ["AGENTA_MODEL_CHECK_STACK_DIR"], "rev-parse", "HEAD"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    branch_files = git_diff_names(f"origin/{release_branch}...HEAD", paths=paths)
    stack_files = git_diff_names(stack_head, f"origin/{release_branch}", paths=paths)
    return {
        "refused": bool(branch_files or stack_files),
        "branch_files": branch_files,
        "stack_files": stack_files,
        "paths": paths,
    }


def branch_changed_files(release_branch: str) -> List[str]:
    """The files that HEAD of the current folder changes against the release branch."""
    result = subprocess.run(
        ["git", "diff", "--name-only", f"origin/{release_branch}...HEAD"],
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout.split()


def env_file_names(path: Path) -> set:
    if not path.exists():
        return set()
    return {
        match.group(1)
        for line in path.read_text().splitlines()
        if (match := re.match(r"\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=", line))
    }


def unpushed_work(worktree: Path, release_branch: str) -> Optional[str]:
    """What a job worktree holds that its remote branch does not, or None."""
    if not worktree.is_dir():
        return None

    def git(*args: str) -> str:
        return subprocess.run(
            ["git", "-C", str(worktree), *args],
            capture_output=True,
            text=True,
        ).stdout.strip()

    if git("status", "--porcelain", "--untracked-files=no"):
        return f"{worktree} has uncommitted changes"
    base = git("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}") or (
        f"origin/{release_branch}"
    )
    ahead = git("rev-list", "--count", f"{base}..HEAD")
    if ahead and ahead != "0":
        return f"{worktree} has {ahead} commits that {base} does not have"
    return None


def gh_pr_state(number: int) -> str:
    result = subprocess.run(
        ["gh", "pr", "view", str(number), "--repo", REPO, "--json", "state"],
        check=True,
        capture_output=True,
        text=True,
    )
    return json.loads(result.stdout)["state"]


def remote_release_branches() -> List[str]:
    result = subprocess.run(
        ["git", "ls-remote", "--heads", "origin", "release/v*"],
        check=True,
        capture_output=True,
        text=True,
    )
    return [
        line.split("\t", 1)[1] for line in result.stdout.splitlines() if "\t" in line
    ]


def start(dry_run: bool = False) -> Dict[str, Any]:
    clash = sorted(env_file_names(ENV_FILE) & compose_variables(REPO_ROOT))
    if clash:
        raise SystemExit(
            f"{ENV_FILE} sets {', '.join(clash)}, which the docker-compose files read. "
            "Rename them (see daily.md, Local files)."
        )
    root = home()
    state_path = root / "state.json"
    state = load_state(state_path)
    closed = []
    for kind, pr in state["pull_requests"].items():
        if pr and gh_pr_state(pr["number"]) != "OPEN":
            closed.append({"kind": kind, **pr})
            state["pull_requests"][kind] = None
    if not dry_run:
        save_json(state_path, state)
    today = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    run_dir = root / "runs" / today
    # An earlier run of the same day left its files here; this run writes all of them again.
    shutil.rmtree(run_dir, ignore_errors=True)
    run_dir.mkdir(parents=True)
    release_branch = newest_release(remote_release_branches())
    started: Dict[str, Any] = {
        "home": str(root),
        "dry_run": dry_run,
        "date": today,
        "run_dir": str(run_dir),
        "release_branch": release_branch,
        "closed_pull_requests": closed,
        "exclude": excluded_models(state["owner_items"]),
        "state": state,
    }
    if release_branch is None:
        started["error"] = "origin has no release/v* branch"
    else:
        missing = missing_files(release_branch)
        if missing:
            started["missing_files"] = missing
            started["error"] = (
                f"origin/{release_branch} does not carry the job's files yet: "
                + ", ".join(missing)
            )
    return started


def missing_files(release_branch: str) -> List[str]:
    """The files of REQUIRED_FILES that `origin/<release_branch>` does not carry."""
    return [
        path
        for path in REQUIRED_FILES
        if subprocess.run(
            [
                "git",
                "-C",
                str(REPO_ROOT),
                "cat-file",
                "-e",
                f"origin/{release_branch}:{path}",
            ],
            capture_output=True,
        ).returncode
        != 0
    ]


def agenta_models(root: Path) -> List[str]:
    """`AGENTA_MODELS` of the API catalog: the models of the built-in Agenta provider."""
    tree = ast.parse((root / AGENTA_CATALOG).read_text())
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            isinstance(t, ast.Name) and t.id == "AGENTA_MODELS" for t in node.targets
        ):
            return list(ast.literal_eval(node.value))
    raise SystemExit(f"AGENTA_MODELS was not found in {AGENTA_CATALOG}")


def build_cases(
    recommended: Dict[str, Any],
    changed: List[str],
    harness_updates: List[Dict[str, Any]],
    builtin_models: List[str],
) -> List[str]:
    """The step 7 case list (`harness,provider,model,route`), in the order of daily.md."""
    providers = [p for p in PROVIDER_ORDER if p in recommended] + [
        p for p in recommended if p not in PROVIDER_ORDER
    ]
    cases: List[str] = []

    def add(case: str) -> None:
        if case not in cases:
            cases.append(case)

    firsts = [
        (p, recommended[p]["first_after"])
        for p in providers
        if recommended[p]["first_after"]
        and recommended[p]["first_after"] != recommended[p]["first_before"]
    ]
    entering = [(p, m) for p in providers for m in recommended[p]["added"]]
    for provider, model in firsts + entering:
        add(f"pi_core,{provider},{model},gateway")
    for update in harness_updates:
        for case in update.get("cases", []):
            add(case)
    for provider, model in firsts + entering:
        prefix = AGENTA_MODEL_PREFIXES.get(provider)
        name = model.split("/", 1)[1]
        if prefix and f"{prefix}/{name}" in builtin_models:
            add(f"pi_core,{provider},{model},direct")
            add(f"pi_core,agenta,{prefix}/{name},builtin")
    for provider in providers:
        for model in recommended[provider]["after"]:
            if model in changed:
                add(f"pi_core,{provider},{model},gateway")
    for provider in providers:
        for model in recommended[provider].get("excluded", []):
            add(f"pi_core,{provider},{model},gateway")
    return cases


def cases(run_dir: Path, skip_harness: List[str]) -> Dict[str, Any]:
    """The step 7 case list from the step outputs in the run folder."""

    def read(name: str) -> Dict[str, Any]:
        path = run_dir / name
        return json.loads(path.read_text()) if path.exists() else {}

    all_cases = build_cases(
        recommended=read("recommended-changes.json").get("providers", {}),
        changed=[
            c["id"] for c in read("catalog-changes-step3.json").get("changed", [])
        ],
        harness_updates=[
            u
            for u in read("harness.json").get("updates_needed", [])
            if u["harness"] not in skip_harness
        ],
        builtin_models=agenta_models(REPO_ROOT),
    )
    return {
        "count": len(all_cases),
        "cases": all_cases[:DAILY_CASE_LIMIT],
        "over_limit": all_cases[DAILY_CASE_LIMIT:],
    }


def branch_open(branch: str) -> bool:
    """False when origin no longer has the branch, or every pull request of it is merged or
    closed. True when gh or git cannot tell: the item then stays."""
    try:
        heads = subprocess.run(
            ["git", "-C", str(REPO_ROOT), "ls-remote", "--heads", "origin", branch],
            check=True,
            capture_output=True,
            text=True,
        ).stdout
        if not heads.strip():
            return False
        prs = json.loads(
            subprocess.run(
                ["gh", "pr", "list", "--repo", REPO, "--head", branch]
                + ["--state", "all", "--json", "state"],
                check=True,
                capture_output=True,
                text=True,
            ).stdout
        )
    except (subprocess.CalledProcessError, OSError, ValueError):
        return True
    return not prs or any(pr["state"] == "OPEN" for pr in prs)


def offered_lists_text(path: Path) -> str:
    """The text of a model list file without `retired_llm_models`. That list keeps the ids that
    left `supported_llm_models`, so an id in it is no longer offered."""
    text = path.read_text()
    for node in ast.parse(text).body:
        if isinstance(node, ast.Assign) and any(
            isinstance(t, ast.Name) and t.id == "retired_llm_models"
            for t in node.targets
        ):
            lines = text.splitlines()
            return "\n".join(lines[: node.lineno - 1] + lines[node.end_lineno :])
    return text


def run_facts(run_dir: Path, completed: bool) -> RunFacts:
    """What `finish` reads to decide which open owner items today's run resolved: the step
    outputs in the run folder and, after a run without an error, the job worktree's files."""

    def read(name: str) -> Optional[Dict[str, Any]]:
        path = run_dir / name
        return json.loads(path.read_text()) if completed and path.exists() else None

    results = read("model-runs/results.json")
    sdk_catalog = REPO_ROOT / SDK_CATALOG
    list_files = [REPO_ROOT / path for path in MODEL_LIST_FILES]
    worktree_ok = completed and sdk_catalog.exists()
    return RunFacts(
        completed=completed,
        catalog_changes=read("catalog-changes.json"),
        proposal=read("proposal.json"),
        harness=read("harness.json"),
        run_results=results["cases"] if results else None,
        catalog=(
            {m["id"]: m for m in json.loads(sdk_catalog.read_text())["models"]}
            if worktree_ok
            else None
        ),
        model_lists=(
            "\n".join(offered_lists_text(path) for path in list_files)
            if worktree_ok and all(path.exists() for path in list_files)
            else None
        ),
        stack_not_restored=(home() / "stack-before").exists(),
        branch_open=branch_open,
    )


def job_worktrees() -> List[Path]:
    catalog = Path(os.environ.get("AGENTA_MODEL_SYNC_WORKTREE") or home() / "worktree")
    return [catalog, Path(f"{catalog}-rate-card")]


def finish(draft_path: Path, dry_run: bool = False) -> str:
    root = home()
    state_path = root / "state.json"
    state = load_state(state_path)
    draft = json.loads(draft_path.read_text())
    problems = check_draft(draft)
    if problems:
        raise SystemExit("The draft report is not valid:\n- " + "\n- ".join(problems))
    run_dir = root / "runs" / draft["date"]
    if not run_dir.is_dir():
        raise SystemExit(
            f"{run_dir} does not exist: the draft date must be the date of `start`"
        )
    outputs = run_outputs(run_dir, draft.get("real_run"))
    versions = outputs.pop("versions_seen")
    today_items = list(draft.get("owner_items", []))
    missing = outputs["run_check_missing"]
    if missing and missing["reason"] != "daily limit":
        today_items.append(
            {
                "kind": "run_check_skipped",
                "subject": "the real-run check did not run",
                "detail": f"{missing['count']} of {missing['planned']} cases not run: "
                f"{missing['reason']}",
            }
        )
    unpushed = [
        problem
        for worktree in job_worktrees()
        if (problem := unpushed_work(worktree, draft["release_branch"]))
    ]
    errors = list(draft.get("errors", []))
    if not dry_run:
        errors += unpushed
    report = {
        "schema_version": 1,
        "date": draft["date"],
        "pull_requests": draft.get("pull_requests", []),
        "changes": draft.get("changes", {}),
        **outputs,
        "details": draft.get("details", []),
        "unpushed": unpushed if dry_run else [],
        "errors": errors,
    }
    report["outcome"] = outcome(report, dry_run)
    report["owner_items"] = merge_owner_items(
        state["owner_items"],
        today_items,
        draft["date"],
        run_facts(run_dir, completed=report["outcome"] != "error"),
    )
    save_json(run_dir / "report.json", report)
    text = render_report(report)
    (run_dir / "report.md").write_text(text)
    if not dry_run:
        save_json(
            state_path,
            apply_run(state, report, f"runs/{report['date']}/report.md", versions),
        )
    return text


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    start_parser = commands.add_parser("start", help="read the state, prepare the run")
    start_parser.add_argument("--dry-run", action="store_true")
    finish_parser = commands.add_parser("finish", help="write the report and the state")
    finish_parser.add_argument("--report", type=Path, required=True)
    finish_parser.add_argument("--dry-run", action="store_true")
    cases_parser = commands.add_parser("cases", help="the real-run case list of step 7")
    cases_parser.add_argument("--run-dir", type=Path, required=True)
    cases_parser.add_argument("--skip-harness", action="append", default=[])
    commands.add_parser("compose-unset", help="env -u flags for run.sh")
    deploy_parser = commands.add_parser(
        "deploy-mode", help="recreate or rebuild the runner in step 7"
    )
    deploy_parser.add_argument("--release-branch", required=True)
    stack_parser = commands.add_parser(
        "stack-check", help="the files that make step 7 refuse the deploy"
    )
    stack_parser.add_argument("--release-branch", required=True)
    args = parser.parse_args()
    if args.command == "start":
        started = start(args.dry_run)
        print(json.dumps(started, indent=2))
        if started.get("error"):
            print(f"Stop with outcome error: {started['error']}", file=sys.stderr)
            return 1
    elif args.command == "cases":
        print(json.dumps(cases(args.run_dir, args.skip_harness), indent=2))
    elif args.command == "finish":
        print(finish(args.report, args.dry_run), end="")
    elif args.command == "deploy-mode":
        changed = branch_changed_files(args.release_branch)
        print(json.dumps(deploy_mode(changed), indent=2))
    elif args.command == "stack-check":
        print(json.dumps(stack_check(args.release_branch), indent=2))
    else:
        names = compose_unset_names(compose_variables(REPO_ROOT), set(os.environ))
        print(" ".join(f"-u {name}" for name in names))
    return 0


if __name__ == "__main__":
    sys.exit(main())
