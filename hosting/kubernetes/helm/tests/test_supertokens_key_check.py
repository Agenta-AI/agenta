# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6", "pytest"]
# ///
"""The SuperTokens pod checks its core key before the core starts.

`helm template` and `--dry-run` cannot read an existing Secret, so the render-time check
skips it. The pod's init container refuses an empty or malformed key instead.

Run: uv run hosting/kubernetes/helm/tests/test_supertokens_key_check.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest
import yaml

CHART_DIR = Path(__file__).resolve().parents[1]
SECRET = "my-agenta-secret"


BASE = [
    "--set",
    "agenta.webUrl=https://agenta.example.com",
    "--set",
    "agenta.apiUrl=https://agenta.example.com/api",
    "--set",
    "agenta.servicesUrl=https://agenta.example.com/services",
    "--set",
    f"secrets.existingSecret={SECRET}",
    "--set",
    "secrets.existingAdminKeySecret=my-agenta-admin-key",
    "--set",
    f"global.postgresql.auth.existingSecret={SECRET}",
]


def _render(extra: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["helm", "template", "st-key-test", str(CHART_DIR), *BASE, *extra],
        capture_output=True,
        text=True,
    )


def _key_check() -> dict:
    result = subprocess.run(
        [
            "helm",
            "template",
            "st-key-test",
            str(CHART_DIR),
            "--set",
            "agenta.webUrl=https://agenta.example.com",
            "--set",
            "agenta.apiUrl=https://agenta.example.com/api",
            "--set",
            "agenta.servicesUrl=https://agenta.example.com/services",
            "--set",
            f"secrets.existingSecret={SECRET}",
            "--set",
            "secrets.existingAdminKeySecret=my-agenta-admin-key",
            "--set",
            f"global.postgresql.auth.existingSecret={SECRET}",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    for doc in yaml.safe_load_all(result.stdout):
        if (
            doc
            and doc.get("kind") == "Deployment"
            and "supertokens" in doc["metadata"]["name"]
        ):
            spec = doc["spec"]["template"]["spec"]
            names = [c["name"] for c in spec["initContainers"]]
            assert names[0] == "check-api-key", names
            return spec["initContainers"][0]
    raise AssertionError("no SuperTokens Deployment rendered")


@pytest.fixture(scope="module")
def key_check() -> dict:
    return _key_check()


def test_the_check_reads_the_key_the_core_reads(key_check) -> None:
    assert key_check["image"].startswith(
        "registry.supertokens.io/supertokens/supertokens-postgresql:"
    )
    (env,) = key_check["env"]
    assert env["name"] == "API_KEYS"
    assert env["valueFrom"]["secretKeyRef"] == {
        "name": SECRET,
        "key": "SUPERTOKENS_API_KEY",
    }


@pytest.mark.parametrize(
    "value, starts",
    [
        ("", False),
        ("short-key", False),
        ("a" * 19, False),
        ("key with spaces 0000000000", False),
        ("first-key-0000000000000,second-key-000000000000", False),
        ("test-only-supertokens-core-key-0000\n", False),  # gitleaks:allow
        ("test-only-supertokens-core-key-0000\nmore text", False),  # gitleaks:allow
        ("a" * 20, True),
        ("test-only-supertokens-core-key-0000", True),  # gitleaks:allow
    ],
)
def test_the_check_refuses_an_empty_or_malformed_key(key_check, value, starts) -> None:
    command = key_check["command"]
    result = subprocess.run(
        command,
        env={"PATH": os.environ["PATH"], "API_KEYS": value},
        capture_output=True,
        text=True,
    )
    assert (result.returncode == 0) is starts


@pytest.mark.parametrize(
    "extra",
    [
        ["--set", "supertokens.env.API_KEYS="],
        ["--set", "supertokens.extraEnv[0].name=API_KEYS"],
    ],
    ids=["env", "extraEnv"],
)
def test_an_env_entry_cannot_replace_the_checked_key(extra) -> None:
    result = _render(extra)

    assert result.returncode != 0
    assert "sets API_KEYS" in result.stderr


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q"]))
