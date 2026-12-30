# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6", "pytest>=8"]
# ///
"""The two settings of the key that protects the stored secrets.

The API, both workers and the migrations job read and write stored secrets, or check at start
that the settings fit the database. So all of them must get the same
AGENTA_SECRETS_KMS_KEY_NAME and AGENTA_SECRETS_LOCAL_KEY_ALLOWED. By default the chart renders
neither.

Run: uv run hosting/kubernetes/helm/tests/test_secrets_kms_key.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
import yaml

CHART_DIR = Path(__file__).resolve().parents[1]
REPO = Path(__file__).resolve().parents[4]
NAME = "AGENTA_SECRETS_KMS_KEY_NAME"
ALLOWED = "AGENTA_SECRETS_LOCAL_KEY_ALLOWED"
KEY = "projects/example/locations/us/keyRings/agenta/cryptoKeys/secrets"
KEY_USERS = {"api", "worker-streams", "worker-queues", "alembic"}

BASE_ARGS = [
    "--set",
    "agenta.webUrl=https://agenta.example.com",
    "--set",
    "agenta.apiUrl=https://agenta.example.com/api",
    "--set",
    "agenta.servicesUrl=https://agenta.example.com/services",
    "--set",
    "agenta.adminKey=test-admin-key-0123456789abcdef0123",  # gitleaks:allow
    "--set",
    "agenta.maintenanceKey=test-maintenance-key-0123456789abcdef",  # gitleaks:allow
    "--set",
    "agenta.authKey=test-auth-key",
    "--set",
    "agenta.secretTokenKey=test-secret-token-key-0123456789abcdef",  # gitleaks:allow
    "--set",
    "agenta.cryptKey=test-crypt-key",
    "--set",
    "agenta.servicesInternalKey=test-services-internal-key",
    "--set",
    "agenta.runnerToken=test-runner-token",
    "--set",
    "supertokens.apiKey=test-supertokens-key",
    "--set",
    "postgresql.auth.password=test",
]


def _helm(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["helm", "template", "agenta", str(CHART_DIR), *BASE_ARGS, *args],
        capture_output=True,
        text=True,
    )


def _render(*args: str) -> dict[str, dict[str, str]]:
    """The two settings of each workload, by component."""
    result = _helm(*args)
    assert result.returncode == 0, result.stderr
    found = {}
    for doc in yaml.safe_load_all(result.stdout):
        if not doc or doc["kind"] not in ("Deployment", "Job", "CronJob"):
            continue
        spec = doc["spec"].get("jobTemplate", doc)["spec"]["template"]["spec"]
        component = doc["metadata"]["labels"]["app.kubernetes.io/component"]
        for container in spec["containers"]:
            for item in container.get("env") or []:
                if item["name"] in (NAME, ALLOWED):
                    found.setdefault(component, {})[item["name"]] = item["value"]
    return found


def test_the_chart_renders_neither_setting_by_default():
    assert _render() == {}


def test_every_key_user_gets_both_settings():
    found = _render(
        "--set",
        f"agenta.secretsKmsKeyName={KEY}",
        "--set",
        "agenta.secretsLocalKeyAllowed=true",
    )
    assert KEY_USERS <= set(found)
    assert all(env == {NAME: KEY, ALLOWED: "true"} for env in found.values())


def test_the_key_name_works_without_the_second_setting():
    found = _render("--set", f"agenta.secretsKmsKeyName={KEY}")
    assert KEY_USERS <= set(found)
    assert all(env.get(NAME) == KEY for env in found.values())
    assert all(env.get(ALLOWED, "false") == "false" for env in found.values())


def test_the_compose_api_environment_passes_both_settings():
    text = (REPO / "hosting/docker-compose/api-environment.yml").read_text()
    assert NAME in text and ALLOWED in text


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q", "-p", "no:cacheprovider"]))
