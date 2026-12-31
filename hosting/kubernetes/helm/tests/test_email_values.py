# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Rendered-chart guard for email settings: `smtp.*` env reaches the API and the web pod,
the SMTP password stays in the Secret, nothing SMTP-related renders when `smtp.host` is unset,
and `agenta.access.emailDisabled` reaches the web pod as well as the API.

Run: uv run hosting/kubernetes/helm/tests/test_email_values.py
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
    "supertokens.apiKey=test-only-supertokens-core-key-0000",  # gitleaks:allow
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
    "postgres.password=test-postgres-password",
    "--set",
    "agenta.runnerToken=test-runner-token",
]

SMTP_ARGS = [
    "--set",
    "smtp.host=smtp.example.com",
    "--set",
    "smtp.fromEmail=agenta@example.com",
    "--set",
    "smtp.username=agenta@example.com",
    "--set",
    "smtp.password=test-smtp-password",
    "--set",
    "smtp.useTls=false",
]


def render(*extra: str) -> list[dict]:
    out = subprocess.run(
        ["helm", "template", "agenta", str(CHART_DIR), *BASE_ARGS, *extra],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    return [doc for doc in yaml.safe_load_all(out) if doc]


def container_env(docs: list[dict], deployment_suffix: str) -> dict[str, dict]:
    for doc in docs:
        if doc.get("kind") == "Deployment" and doc["metadata"]["name"].endswith(
            deployment_suffix
        ):
            container = doc["spec"]["template"]["spec"]["containers"][0]
            return {entry["name"]: entry for entry in container.get("env", [])}
    raise AssertionError(f"no Deployment ending in {deployment_suffix}")


def secret_data(docs: list[dict]) -> dict:
    for doc in docs:
        if doc.get("kind") == "Secret" and "AGENTA_AUTH_KEY" in (
            doc.get("stringData") or {}
        ):
            return doc["stringData"]
    raise AssertionError("chart Secret not rendered")


def test_smtp_env_reaches_api_and_web() -> None:
    docs = render(*SMTP_ARGS)
    for suffix in ("-api", "-web-mobile"):
        env = container_env(docs, suffix)
        assert env["SMTP_HOST"]["value"] == "smtp.example.com", suffix
        assert env["SMTP_PORT"]["value"] == "587", suffix
        assert env["SMTP_FROM_EMAIL"]["value"] == "agenta@example.com", suffix
    api_env = container_env(docs, "-api")
    assert api_env["SMTP_USE_TLS"]["value"] == "false"
    assert "value" not in api_env["SMTP_PASSWORD"]
    assert (
        api_env["SMTP_PASSWORD"]["valueFrom"]["secretKeyRef"]["key"] == "SMTP_PASSWORD"
    )
    assert secret_data(docs)["SMTP_PASSWORD"] == "test-smtp-password"
    # The web entrypoint reads only host, port and sender; the SMTP login stays off it.
    web_env = container_env(docs, "-web-mobile")
    assert sorted(name for name in web_env if name.startswith("SMTP_")) == [
        "SMTP_FROM_EMAIL",
        "SMTP_HOST",
        "SMTP_PORT",
    ]


def test_no_smtp_env_without_host() -> None:
    docs = render()
    for suffix in ("-api", "-web-mobile"):
        assert not [
            name for name in container_env(docs, suffix) if name.startswith("SMTP_")
        ]
    assert "SMTP_PASSWORD" not in secret_data(docs)


def test_email_disabled_reaches_web_pods() -> None:
    docs = render("--set", "agenta.access.emailDisabled=true")
    for suffix in ("-api", "-web-mobile"):
        env = container_env(docs, suffix)
        assert env["AGENTA_ACCESS_EMAIL_DISABLED"]["value"] == "true", suffix


if __name__ == "__main__":
    test_smtp_env_reaches_api_and_web()
    test_no_smtp_env_without_host()
    test_email_disabled_reaches_web_pods()
    print("ok")
