# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""State and report of the daily model catalog run.

The files live outside the repository, in `$AGENTA_MODEL_SYNC_HOME` (default
`~/agenta-model-sync/`):

- `state.json`: what the next run continues from.
- `runs/<date>/report.json` and `runs/<date>/report.md`: one run's report.

Two commands, run from the repository root:

    uv run .agents/skills/sync-model-catalog/daily_state.py start
    uv run .agents/skills/sync-model-catalog/daily_state.py finish --report <draft.json>

`start` creates the state file when it is absent, clears pull requests that are no longer
open, finds the open release branch (the newest `release/v*` on origin), creates today's run
folder, and prints all of it as JSON.

`finish` reads the draft report (date, pull requests, changes, owner items, errors) and the
step outputs in the run folder that exist (`catalog-changes.json`, `harness.json`,
`model-runs/results.json`). It derives the outcome, writes both report files, updates the
state file and prints `report.md`.
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

REPO = "Agenta-AI/agenta"
PR_KINDS = ("catalog", "rate_card")
PR_ACTIONS = ("opened", "updated", "unchanged")
RUN_STATUSES = ("pass", "fail", "no_credit", "not_run")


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


def merge_owner_items(
    previous: List[Dict[str, Any]],
    today: List[Dict[str, Any]],
    date: str,
    keep_unreported: bool,
) -> List[Dict[str, Any]]:
    """Today's items, each keeping the first date it was reported. An item that today's
    run does not report again is resolved and leaves the list, unless the run stopped early
    (`keep_unreported`) and could not check it."""
    first_seen = {(i["kind"], i["subject"]): i["first_seen"] for i in previous}
    items = [
        {
            "kind": item["kind"],
            "subject": item["subject"],
            "first_seen": first_seen.get((item["kind"], item["subject"]), date),
            "reported_on": date,
        }
        for item in today
    ]
    if keep_unreported:
        reported = {(i["kind"], i["subject"]) for i in items}
        items += [i for i in previous if (i["kind"], i["subject"]) not in reported]
    return items


def outcome(report: Dict[str, Any]) -> str:
    actions = {pr["action"] for pr in report.get("pull_requests", [])}
    if report.get("errors"):
        return "error"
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
    for pr in report.get("pull_requests", []):
        if pr.get("kind") not in PR_KINDS or pr.get("action") not in PR_ACTIONS:
            problems.append(f"pull request entry {pr} needs a kind and an action")
        elif not isinstance(pr.get("number"), int) or not pr.get("branch"):
            problems.append(f"pull request entry {pr} needs a number and a branch")
    for item in report.get("owner_items", []):
        if not item.get("kind") or not item.get("subject"):
            problems.append(f"owner item {item} needs a kind and a subject")
    return problems


STEP_OUTPUTS = ("catalog-changes.json", "harness.json", "model-runs/results.json")


def run_outputs(run_dir: Path) -> Dict[str, Any]:
    """The report fields that come from the step outputs in the run folder."""
    out: Dict[str, Any] = {
        "run_check": {status: 0 for status in RUN_STATUSES},
        "installed_pi_price_differences": [],
        "versions_seen": None,
    }
    results = run_dir / "model-runs/results.json"
    if results.exists():
        for case in json.loads(results.read_text())["cases"]:
            out["run_check"][case["status"]] += 1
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


def render_report(report: Dict[str, Any]) -> str:
    outcome = {
        "no_change": "Nothing changed. No pull request.",
        "pr_opened": "Pull request opened.",
        "pr_updated": "Pull request updated.",
        "error": "The run stopped with an error.",
    }[report["outcome"]]
    lines = [f"# Model catalog daily run, {report['date']}", "", outcome, ""]
    lines += ["## Needs your decision", ""]
    items = report.get("owner_items", [])
    lines += [
        f"- {item['subject']} (since {item['first_seen']})" for item in items
    ] or ["Nothing."]
    prs = report.get("pull_requests", [])
    if prs:
        lines += ["", "## Pull requests", ""]
        lines += [
            f"- {pr['kind'].replace('_', ' ')}: {pr.get('url', '')} ({pr['action']})"
            for pr in prs
        ]
    changes = report.get("changes", {})
    lines += [
        "",
        "## Changes",
        "",
        f"- Models added: {changes.get('models_added', 0)}, removed: "
        f"{changes.get('models_removed', 0)}.",
        f"- Prices changed: {changes.get('prices_changed', 0)}.",
        f"- Recommended models changed: {changes.get('recommended_changed', 0)}.",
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
    differences = report.get("installed_pi_price_differences", [])
    if differences:
        lines += [
            "",
            "## Installed Pi prices that differ from the catalog",
            "",
            "| Model | Installed Pi | Installed input $/M | Catalog input $/M |",
            "| --- | --- | --- | --- |",
        ]
        lines += [
            f"| {row['model']} | {row['installed_pi_version']} | "
            f"{row.get('installed_input_per_mtok')} | {row.get('catalog_input_per_mtok')} |"
            for row in differences
        ]
    errors = report.get("errors", [])
    if errors:
        lines += ["", "## Errors", ""] + [f"- {error}" for error in errors]
    return "\n".join(lines) + "\n"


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


def start() -> Dict[str, Any]:
    root = home()
    state_path = root / "state.json"
    state = load_state(state_path)
    closed = []
    for kind, pr in state["pull_requests"].items():
        if pr and gh_pr_state(pr["number"]) != "OPEN":
            closed.append({"kind": kind, **pr})
            state["pull_requests"][kind] = None
    save_json(state_path, state)
    today = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    run_dir = root / "runs" / today
    run_dir.mkdir(parents=True, exist_ok=True)
    for name in STEP_OUTPUTS:
        (run_dir / name).unlink(missing_ok=True)
    return {
        "home": str(root),
        "date": today,
        "run_dir": str(run_dir),
        "release_branch": newest_release(remote_release_branches()),
        "closed_pull_requests": closed,
        "state": state,
    }


def finish(draft_path: Path) -> str:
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
    outputs = run_outputs(run_dir)
    outputs["run_check"]["not_run"] += draft.get("cases_over_limit", 0)
    versions = outputs.pop("versions_seen")
    report = {
        "schema_version": 1,
        "date": draft["date"],
        "outcome": outcome(draft),
        "pull_requests": draft.get("pull_requests", []),
        "changes": draft.get("changes", {}),
        **outputs,
        "errors": draft.get("errors", []),
    }
    report["owner_items"] = merge_owner_items(
        state["owner_items"],
        draft.get("owner_items", []),
        draft["date"],
        keep_unreported=report["outcome"] == "error",
    )
    save_json(run_dir / "report.json", report)
    text = render_report(report)
    (run_dir / "report.md").write_text(text)
    save_json(
        state_path,
        apply_run(state, report, f"runs/{report['date']}/report.md", versions),
    )
    return text


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("start", help="read the state and prepare today's run")
    finish_parser = commands.add_parser("finish", help="write the report and the state")
    finish_parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    if args.command == "start":
        print(json.dumps(start(), indent=2))
    else:
        print(finish(args.report), end="")
    return 0


if __name__ == "__main__":
    sys.exit(main())
