"""The API refuses to start on Agenta cloud unless user code is limited to a sandbox.

Outside Agenta cloud the setting is allowed when unset, so an older env file keeps working.
"""

import ast
import os
import subprocess
import sys
from pathlib import Path

import pytest

import oss.src.utils.common as common
import oss.src.utils.helpers as helpers
from oss.src.utils.env import env
from oss.src.utils.helpers import validate_unsandboxed_code_setting

_API_ROOT = Path(__file__).resolve().parents[5]


def _configure(monkeypatch, *, allowed, cloud):
    monkeypatch.setattr(env.agenta, "unsandboxed_code_allowed", allowed)
    monkeypatch.setattr(common, "is_cloud", lambda: cloud)


def test_cloud_with_the_setting_on_fails_startup(monkeypatch):
    _configure(monkeypatch, allowed=True, cloud=True)
    with pytest.raises(RuntimeError, match="AGENTA_UNSANDBOXED_CODE_ALLOWED"):
        validate_unsandboxed_code_setting()


def test_the_cloud_refusal_names_the_fix_and_is_logged(monkeypatch):
    """An unset value parses as allowed (see the parsing test below), so a cloud deploy that
    forgot the setting stops here too."""
    records = []
    monkeypatch.setattr(
        helpers.log, "error", lambda message, **fields: records.append(fields)
    )
    _configure(monkeypatch, allowed=True, cloud=True)
    with pytest.raises(RuntimeError, match="agenta.sandboxRequired: true"):
        validate_unsandboxed_code_setting()
    assert records == [
        {"component": "api", "setting": "AGENTA_UNSANDBOXED_CODE_ALLOWED"}
    ]


def test_cloud_with_the_setting_off_starts(monkeypatch):
    _configure(monkeypatch, allowed=False, cloud=True)
    validate_unsandboxed_code_setting()


@pytest.mark.parametrize("allowed", [True, False])
def test_self_hosted_starts_either_way(monkeypatch, allowed):
    _configure(monkeypatch, allowed=allowed, cloud=False)
    validate_unsandboxed_code_setting()


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (None, True),
        ("", True),
        ("true", True),
        ("TRUE", True),
        ("1", True),
        # The value is not trimmed: the services container and the runner read these the same.
        (" ", False),
        ("  ", False),
        (" false ", False),
        (" true ", False),
        ("true\n", False),
        ("\ttrue", False),
        ("\ufefftrue", False),
        ("true\u001f", False),
        ("true\u0085", False),
        ('"true"', False),
        ("false", False),
        ("FALSE", False),
        ("0", False),
        ("no", False),
        ("enabled", False),
    ],
)
def test_the_setting_is_allowed_when_unset_and_off_for_any_other_value(value, expected):
    script = (
        "from oss.src.utils.env import env; print(env.agenta.unsandboxed_code_allowed)"
    )
    child_env = {
        k: v for k, v in os.environ.items() if k != "AGENTA_UNSANDBOXED_CODE_ALLOWED"
    }
    if value is not None:
        child_env["AGENTA_UNSANDBOXED_CODE_ALLOWED"] = value
    result = subprocess.run(
        [sys.executable, "-c", script],
        cwd=_API_ROOT,
        env=child_env,
        capture_output=True,
        text=True,
        check=True,
    )
    assert result.stdout.strip().splitlines()[-1] == str(expected)


def test_the_api_runs_the_check_at_startup():
    tree = ast.parse((_API_ROOT / "entrypoints" / "routers.py").read_text())
    called = {
        node.func.id
        for node in ast.walk(tree)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
    }
    assert "validate_unsandboxed_code_setting" in called
