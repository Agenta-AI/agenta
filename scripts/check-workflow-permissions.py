"""Fail when a workflow job can get actions: write, or does not state its permissions.

The check covers every workflow that starts on any event other than
`workflow_call`. For each job:

1. The job states its token permissions, in the job or in its workflow.
2. The permissions do not include `actions: write` or `write-all`. That right
   can start, cancel and re-run other workflows.

A reusable workflow (only `workflow_call`) is not checked on its own: GitHub
never gives a called job more than the calling job holds, and the calling job
is checked.

Dependencies: scripts/check-workflow-permissions.requirements.txt
Usage: check-workflow-permissions.py [workflow-dir]
       check-workflow-permissions.py --self-test
"""

from __future__ import annotations

import sys
import tempfile
from pathlib import Path

import yaml


def triggers(workflow):
    # PyYAML reads the bare key `on` as the boolean True.
    value = workflow.get("on", workflow.get(True))
    if isinstance(value, str):
        return {value}
    if isinstance(value, (list, dict)):
        return set(value)
    return set()


def grants_actions_write(permissions):
    if permissions == "write-all":
        return True
    return isinstance(permissions, dict) and permissions.get("actions") == "write"


def check(root):
    """Return the errors and the number of workflows checked."""
    errors = []
    checked = 0
    for path in sorted(list(root.glob("*.yml")) + list(root.glob("*.yaml"))):
        workflow = yaml.safe_load(path.read_text()) or {}
        if not triggers(workflow) - {"workflow_call"}:
            continue
        checked += 1
        top = workflow.get("permissions")
        for name, job in (workflow.get("jobs") or {}).items():
            effective = job.get("permissions", top)
            if effective is None:
                errors.append(f"{path.name} job {name}: no permissions block")
            elif grants_actions_write(effective):
                errors.append(f"{path.name} job {name}: grants actions: write")
    return errors, checked


JOB = "    runs-on: ubuntu-latest\n    steps: []\n"
SELF_TEST_BAD = {
    "actions write in the workflow": "on: pull_request\npermissions:\n"
    "  actions: write\njobs:\n  a:\n" + JOB,
    "write-all in a job": "on: [pull_request]\npermissions: {}\n"
    "jobs:\n  a:\n    permissions: write-all\n" + JOB,
    "no permissions block": "on: workflow_dispatch\njobs:\n  a:\n" + JOB,
    "mapping form of on": "on:\n  pull_request:\n    types: [opened]\n  push:\n"
    "    branches: [main]\njobs:\n  a:\n    permissions:\n"
    "      actions: write\n" + JOB,
    "issue_comment": "on: issue_comment\njobs:\n  a:\n    permissions:\n"
    "      actions: write\n" + JOB,
    "schedule": "on: schedule\npermissions:\n  actions: write\njobs:\n  a:\n" + JOB,
    "a caller job": "on: workflow_run\npermissions: {}\njobs:\n  a:\n"
    "    permissions:\n      actions: write\n"
    "    uses: ./.github/workflows/b.yml\n",
}
SELF_TEST_CLEAN = {
    "a.yml": "on: pull_request\npermissions:\n  contents: read\n"
    "jobs:\n  a:\n    uses: ./.github/workflows/b.yml\n",
    "b.yml": "on: workflow_call\njobs:\n  b:\n" + JOB,
    "c.yml": "on: push\njobs:\n  c:\n    permissions:\n      actions: read\n" + JOB,
}


def self_test():
    with tempfile.TemporaryDirectory() as tmp:
        for index, (label, text) in enumerate(SELF_TEST_BAD.items()):
            root = Path(tmp) / f"bad-{index}"
            root.mkdir()
            (root / "a.yml").write_text(text)
            if not check(root)[0]:
                print(f"self-test failed: '{label}' was not reported")
                return 1
        root = Path(tmp) / "clean"
        root.mkdir()
        for name, text in SELF_TEST_CLEAN.items():
            (root / name).write_text(text)
        errors, checked = check(root)
        if errors or checked != 2:
            print(f"self-test failed: clean set gave {errors}, {checked} checked")
            return 1
    print("self-test passed")
    return 0


def main(argv):
    if argv[1:] == ["--self-test"]:
        return self_test()
    root = Path(argv[1]) if len(argv) > 1 else Path(".github/workflows")
    errors, checked = check(root)
    if not checked:
        print(f"::error::No workflow was checked in {root}")
        return 1
    for error in errors:
        print(f"::error::{error}")
    if errors:
        print("Every job must state its permissions and must not hold actions: write.")
        return 1
    print(
        f"{checked} workflows checked. Every job states its permissions and holds no actions: write."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
