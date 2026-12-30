# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Rendered-chart coverage for `agenta.api.docsEnabled`.

The value reaches the api as `AGENTA_API_DOCS_ENABLED` only when it is set, so an unset
value leaves the api's own default (on) in place.

Run: uv run hosting/kubernetes/helm/tests/test_api_docs_values.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import subprocess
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
    "agenta.cryptKey=test-crypt-key",
    "--set",
    "agenta.adminKey=test-admin-key-0123456789abcdef0123",  # gitleaks:allow
    "--set",
    "agenta.maintenanceKey=test-maintenance-key-0123456789abcdef",  # gitleaks:allow
    "--set",
    "agenta.secretTokenKey=test-secret-token-key-0123456789abcdef",  # gitleaks:allow
    "--set",
    "agenta.servicesInternalKey=test-services-internal-key",
    "--set",
    "agenta.runnerToken=test-runner-token",
    "--set",
    "postgres.password=test-postgres-password",
    "--set",
    "supertokens.apiKey=test-only-supertokens-core-key-0000",  # gitleaks:allow
]


def api_env(extra_args: list[str] | None = None) -> dict[str, str]:
    result = subprocess.run(
        [
            "helm",
            "template",
            "api-docs-chart-test",
            str(CHART_DIR),
            *BASE_ARGS,
            *(extra_args or []),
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
    return {item["name"]: item.get("value") for item in container.get("env", [])}


def main() -> int:
    # --- Unset: the api keeps its own default. ---
    assert "AGENTA_API_DOCS_ENABLED" not in api_env()

    # --- Set: the value reaches the api. ---
    env = api_env(["--set", "agenta.api.docsEnabled=false"])
    assert env["AGENTA_API_DOCS_ENABLED"] == "false", env
    env = api_env(["--set", "agenta.api.docsEnabled=true"])
    assert env["AGENTA_API_DOCS_ENABLED"] == "true", env

    print("OK: agenta.api.docsEnabled renders.")
    return 0


def test_api_docs_values_render() -> None:
    """pytest entry point. The module also runs standalone; both call main()."""
    assert main() == 0


if __name__ == "__main__":
    raise SystemExit(main())
