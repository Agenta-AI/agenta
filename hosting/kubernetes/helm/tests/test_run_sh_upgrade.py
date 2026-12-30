# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""run.sh upgrades a release with --reuse-values and an empty auth key.

The old defaults of the release stay: new ones can move the bundled PostgreSQL to a new major
version. The chart refuses a saved agenta.authKey, so run.sh empties it before the operator's
own values files. It adds the secretAccess lists of the chart when the release has none. No
saved value reaches a file, and no --set value reaches the output.

Run: uv run hosting/kubernetes/helm/tests/test_run_sh_upgrade.py
"""

import json
import os
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[4]
SAVED_KEY = "saved-auth-key"
SET_VALUE = "admin-key-of-the-command"
EMPTY = {"agenta": {"authKey": ""}, "secrets": {"agentaAuthKey": ""}}


def upgrade(saved: str) -> list[dict]:
    """Run run.sh with a stand-in for helm. Returns the values files of the upgrade."""
    with tempfile.TemporaryDirectory() as tmp:
        # It reports an existing release and records the upgrade.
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
        result = subprocess.run(
            ["bash", "hosting/kubernetes/run.sh", "--oss", "--values", own]
            + ["--set", f"agenta.adminKey={SET_VALUE}"],
            cwd=ROOT,
            env=os.environ
            | {
                "PATH": f"{tmp}{os.pathsep}{os.environ['PATH']}",
                "RECORD": str(record),
                "SAVED": saved,
            },
            check=True,
            capture_output=True,
            text=True,
        )
        got = json.loads(record.read_text())
        assert "--reuse-values" in got["args"]
        assert f"agenta.adminKey={SET_VALUE}" in got["args"]
        assert "--set agenta.adminKey=***" in result.stdout, result.stdout
        assert SET_VALUE not in result.stdout + result.stderr
        assert SAVED_KEY not in result.stdout + result.stderr + "".join(got["files"])
        return [yaml.safe_load(text) for text in got["files"]]


def test_upgrade() -> None:
    chart = yaml.safe_load((ROOT / "hosting/kubernetes/helm/values.yaml").read_text())
    operator = {"secretAccess": {"keys": {"cron": ["OWN"]}}}
    # The operator's file comes last, so its lists win and a key in it is still refused.
    expected = [EMPTY | {"secretAccess": chart["secretAccess"]}, operator]
    for key in (SAVED_KEY, f"|\n    {SAVED_KEY}\n    second line"):
        saved = f"agenta:\n  apiUrl: http://a\n  authKey: {key}\n  license: oss"
        assert upgrade(saved) == expected

    # Lists that the operator saved stay.
    own = "secretAccess:\n  enforce: false"
    assert upgrade(f"agenta:\n  license: oss\n{own}") == [EMPTY, operator]

    # Without the saved values the script cannot know, so it does not upgrade.
    try:
        upgrade("unreadable")
    except subprocess.CalledProcessError as error:
        assert "The upgrade did not start" in error.stderr
    else:
        raise AssertionError("run.sh upgraded without the saved values")


if __name__ == "__main__":
    test_upgrade()
    print("OK: an upgrade with run.sh empties the saved auth key and shows no value.")
