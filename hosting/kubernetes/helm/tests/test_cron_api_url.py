# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Check that the cron workload can reach the API Service rendered by Helm."""

import subprocess
from pathlib import Path

import yaml

CHART_DIR = Path(__file__).resolve().parents[1]
API_URL_ENV = "AGENTA_API_INTERNAL_URL"
BASE_VALUES = (
    "agenta.webUrl=https://agenta.example.com",
    "agenta.apiUrl=https://agenta.example.com/api",
    "agenta.servicesUrl=https://agenta.example.com/services",
    "agenta.authKey=test-auth-key",
    "supertokens.apiKey=test-only-supertokens-core-key-0000",  # gitleaks:allow
    "agenta.cryptKey=test-crypt-key",
    "agenta.adminKey=test-admin-key-0123456789abcdef0123",  # gitleaks:allow
    "agenta.maintenanceKey=test-maintenance-key-0123456789abcdef",  # gitleaks:allow
    "agenta.servicesInternalKey=test-services-internal-key",
    "agenta.runnerToken=test-runner-token",
    "postgres.password=test-postgres-password",
    "fullnameOverride=custom-agenta",
    "api.port=8081",
)


def render(*values: str) -> list[dict]:
    result = subprocess.run(
        [
            "helm",
            "template",
            "cron-test",
            str(CHART_DIR),
            "--set",
            ",".join((*BASE_VALUES, *values)),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]


def component(docs: list[dict], kind: str, name: str) -> dict:
    return next(
        doc
        for doc in docs
        if doc["kind"] == kind
        and doc["metadata"].get("labels", {}).get("app.kubernetes.io/component") == name
    )


def cron_api_url_env(docs: list[dict]) -> list[dict]:
    cron = component(docs, "Deployment", "cron")
    env = cron["spec"]["template"]["spec"]["containers"][0]["env"]
    return [entry for entry in env if entry["name"] == API_URL_ENV]


def test_cron_uses_api_service() -> None:
    docs = render()
    api = component(docs, "Service", "api")
    url = f"http://{api['metadata']['name']}:{api['spec']['ports'][0]['port']}"
    assert cron_api_url_env(docs) == [{"name": API_URL_ENV, "value": url}]


def test_cron_honors_explicit_internal_api_url() -> None:
    url = "http://api.other-namespace.svc:8080"
    assert cron_api_url_env(render(f"agenta.apiInternalUrl={url}")) == [
        {"name": API_URL_ENV, "value": url}
    ]


def test_cron_honors_workload_env() -> None:
    url = "http://api.other-namespace.svc:8080"
    assert cron_api_url_env(render(f"cron.env.{API_URL_ENV}={url}")) == [
        {"name": API_URL_ENV, "value": url}
    ]

    secret_ref = {"name": "cron-config", "key": "api-url"}
    assert cron_api_url_env(
        render(
            f"cron.extraEnv[0].name={API_URL_ENV}",
            f"cron.extraEnv[0].valueFrom.secretKeyRef.name={secret_ref['name']}",
            f"cron.extraEnv[0].valueFrom.secretKeyRef.key={secret_ref['key']}",
        )
    ) == [{"name": API_URL_ENV, "valueFrom": {"secretKeyRef": secret_ref}}]


if __name__ == "__main__":
    test_cron_uses_api_service()
    test_cron_honors_explicit_internal_api_url()
    test_cron_honors_workload_env()
    print("OK: the cron workload uses the API Service and honors an internal URL.")
