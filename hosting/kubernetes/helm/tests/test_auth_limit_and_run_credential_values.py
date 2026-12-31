# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Rendered-chart coverage for `agenta.authTotalLimit` and `agenta.runCredential`.

An explicit `env` entry wins over the same name loaded with `envFrom`. The chart must
therefore write these settings only when the operator sets them, or its defaults would
replace values that a self-hoster loads with `api.envFrom`. A value the operator does
set reaches the api, `false` and `0` included.

Run: uv run hosting/kubernetes/helm/tests/test_auth_limit_and_run_credential_values.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import json
import subprocess
import tempfile
from pathlib import Path

import yaml

CHART_DIR = Path(__file__).resolve().parents[1]
BASE_ARGS = [
    "--set",
    "agenta.webUrl=https://agenta.example.com",
    "--set",
    "agenta.apiUrl=https://agenta.example.com/api",
    "--set",
    "agenta.servicesUrl=https://agenta.example.com/services",
    "--set",
    "agenta.authKey=test-auth-key",
    "--set",
    "supertokens.apiKey=test-only-supertokens-core-key-0000",  # gitleaks:allow
    "--set",
    "agenta.adminKey=test-admin-key-0123456789abcdef0123",  # gitleaks:allow
    "--set",
    "agenta.maintenanceKey=test-maintenance-key-0123456789abcdef",  # gitleaks:allow
    "--set",
    "agenta.secretTokenKey=test-secret-token-key-0123456789abcdef",  # gitleaks:allow
    "--set",
    "agenta.cryptKey=test-crypt-key",
    "--set",
    "agenta.servicesInternalKey=test-services-internal-key",
    "--set",
    "agenta.runnerToken=test-runner-token",
    "--set",
    "postgres.password=test-postgres-password",
]
ENV_FROM = ["--set", "api.envFrom[0].secretRef.name=agenta-extra"]
SETTINGS = {
    "agenta.authTotalLimit.enabled": "AGENTA_AUTH_TOTAL_LIMIT_ENABLED",
    "agenta.authTotalLimit.routeWindowSeconds": "AGENTA_AUTH_TOTAL_ROUTE_WINDOW_SECONDS",
    "agenta.authTotalLimit.discoverPerWindow": "AGENTA_AUTH_TOTAL_DISCOVER_PER_WINDOW",
    "agenta.authTotalLimit.codeRequestsPerWindow": "AGENTA_AUTH_TOTAL_CODE_REQUESTS_PER_WINDOW",
    "agenta.authTotalLimit.codeEntriesPerWindow": "AGENTA_AUTH_TOTAL_CODE_ENTRIES_PER_WINDOW",
    "agenta.authTotalLimit.signupWindowSeconds": "AGENTA_AUTH_TOTAL_SIGNUP_WINDOW_SECONDS",
    "agenta.authTotalLimit.signupsEmailOtpPerWindow": "AGENTA_AUTH_TOTAL_SIGNUPS_EMAIL_OTP_PER_WINDOW",
    "agenta.authTotalLimit.signupsEmailPasswordPerWindow": "AGENTA_AUTH_TOTAL_SIGNUPS_EMAIL_PASSWORD_PER_WINDOW",
    "agenta.authTotalLimit.signupsSocialPerWindow": "AGENTA_AUTH_TOTAL_SIGNUPS_SOCIAL_PER_WINDOW",
    "agenta.authTotalLimit.signupsSsoPerWindow": "AGENTA_AUTH_TOTAL_SIGNUPS_SSO_PER_WINDOW",
    "agenta.authTotalLimit.signupsInvitationPerWindow": "AGENTA_AUTH_TOTAL_SIGNUPS_INVITATION_PER_WINDOW",
    "agenta.authTotalLimit.signupsAdminPerWindow": "AGENTA_AUTH_TOTAL_SIGNUPS_ADMIN_PER_WINDOW",
    "agenta.authTotalLimit.signupsOpenPerDay": "AGENTA_AUTH_TOTAL_SIGNUPS_OPEN_PER_DAY",
    "agenta.runCredential.deadlineSeconds": "AGENTA_RUN_CREDENTIAL_DEADLINE_SECONDS",
}


def api_container(extra_args: list[str]) -> dict:
    result = subprocess.run(
        [
            "helm",
            "template",
            "auth-limit-chart-test",
            str(CHART_DIR),
            *BASE_ARGS,
            *extra_args,
        ],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    api = next(
        doc
        for doc in yaml.safe_load_all(result.stdout)
        if doc
        and doc.get("kind") == "Deployment"
        and doc["metadata"]["labels"].get("app.kubernetes.io/component") == "api"
    )
    [container] = [
        c for c in api["spec"]["template"]["spec"]["containers"] if c["name"] == "api"
    ]
    return container


def env_of(container: dict) -> dict[str, str]:
    return {item["name"]: item.get("value") for item in container["env"]}


def main() -> int:
    # --- Nothing set: no explicit entry, with and without envFrom. ---
    for args in ([], ENV_FROM):
        container = api_container(args)
        written = set(SETTINGS.values()) & set(env_of(container))
        assert not written, f"{args}: the chart writes unset settings: {written}"
    assert container["envFrom"] == [{"secretRef": {"name": "agenta-extra"}}]

    # --- Each set value reaches the api under its own name. ---
    values = {path: str(100 + i) for i, path in enumerate(SETTINGS)}
    values["agenta.authTotalLimit.enabled"] = "false"
    values["agenta.authTotalLimit.discoverPerWindow"] = "0"
    values["agenta.runCredential.deadlineSeconds"] = "50000"
    args = [
        arg for path, value in values.items() for arg in ("--set", f"{path}={value}")
    ]
    env = env_of(api_container([*ENV_FROM, *args]))
    for path, name in SETTINGS.items():
        assert env.get(name) == values[path], (path, name, env.get(name))

    # --- A large number from a values file stays a plain integer, not 2.592e+06. ---
    with tempfile.NamedTemporaryFile("w", suffix=".json") as values_file:
        json.dump(
            {"agenta": {"runCredential": {"deadlineSeconds": 2592000}}}, values_file
        )
        values_file.flush()
        env = env_of(api_container(["--values", values_file.name]))
    assert env["AGENTA_RUN_CREDENTIAL_DEADLINE_SECONDS"] == "2592000", env

    # --- One set value leaves the others to envFrom. ---
    env = env_of(
        api_container([*ENV_FROM, "--set", "agenta.authTotalLimit.enabled=true"])
    )
    assert set(SETTINGS.values()) & set(env) == {"AGENTA_AUTH_TOTAL_LIMIT_ENABLED"}

    print("ok: auth limit and run credential values")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
