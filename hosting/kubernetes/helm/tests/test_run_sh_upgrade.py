# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""run.sh passes only the default secretAccess lists on top of --reuse-values.

A release from an older chart has no secretAccess lists, and the chart needs them. The other new
defaults must stay out: they can move the bundled PostgreSQL to a new major version. Lists that
the operator saved in the release stay as they are.

Run: uv run hosting/kubernetes/helm/tests/test_run_sh_upgrade.py
"""

import json
import os
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[4]


def upgrade(saved: str) -> dict:
    with tempfile.TemporaryDirectory() as tmp:
        # A stand-in for helm: it reports an existing release and records the upgrade.
        helm = Path(tmp) / "helm"
        helm.write_text(
            "#!/usr/bin/env python3\n"
            "import json, os, sys\n"
            "args = sys.argv[1:]\n"
            "if args[:2] == ['get', 'values']:\n"
            "    if os.environ['SAVED'] == 'unreadable':\n"
            "        sys.exit(1)\n"
            "    print(os.environ['SAVED'])\n"
            "if args[0] == 'upgrade':\n"
            "    files = [args[i + 1] for i, a in enumerate(args) if a == '-f']\n"
            "    record = {'args': args, 'files': [open(f).read() for f in files]}\n"
            "    open(os.environ['RECORD'], 'w').write(json.dumps(record))\n"
        )
        helm.chmod(0o755)
        own = Path(tmp) / "own.yaml"
        own.write_text("secretAccess: {keys: {cron: [OWN]}}\n")
        record = Path(tmp) / "record.json"
        subprocess.run(
            ["bash", "hosting/kubernetes/run.sh", "--oss", "--values", own],
            cwd=ROOT,
            env=os.environ
            | {
                "PATH": f"{tmp}{os.pathsep}{os.environ['PATH']}",
                "RECORD": str(record),
                "SAVED": saved,
            },
            check=True,
            capture_output=True,
        )
        return json.loads(record.read_text())


def test_upgrade() -> None:
    got = upgrade("agenta:\n  license: oss")
    assert "--reuse-values" in got["args"]
    assert "--reset-then-reuse-values" not in got["args"]
    defaults, operator = (yaml.safe_load(text) for text in got["files"])
    chart = yaml.safe_load((ROOT / "hosting/kubernetes/helm/values.yaml").read_text())
    assert defaults == {"secretAccess": chart["secretAccess"]}
    # The operator's file comes last, so its lists win.
    assert operator == {"secretAccess": {"keys": {"cron": ["OWN"]}}}

    # Saved settings stay: only the operator's file is passed.
    got = upgrade("agenta:\n  license: oss\nsecretAccess:\n  enforce: false")
    assert "--reuse-values" in got["args"]
    assert [yaml.safe_load(text) for text in got["files"]] == [operator]

    # Without the saved values the script cannot know, so it does not upgrade.
    try:
        upgrade("unreadable")
    except subprocess.CalledProcessError as error:
        assert b"The upgrade did not start" in error.stderr
    else:
        raise AssertionError("run.sh upgraded without the saved values")


if __name__ == "__main__":
    test_upgrade()
    print(
        "OK: an upgrade with run.sh gets the default secret lists and no other new default."
    )
