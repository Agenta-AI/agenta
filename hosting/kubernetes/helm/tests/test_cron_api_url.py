# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Check that the cron workload calls the private API Service rendered by Helm."""

import subprocess
from pathlib import Path

import yaml

CHART_DIR = Path(__file__).resolve().parents[1]
API_URL_ENV = "AGENTA_API_PRIVATE_URL"
BASE_VALUES = (
    "agenta.webUrl=https://agenta.example.com",
    "agenta.apiUrl=https://agenta.example.com/api",
    "agenta.servicesUrl=https://agenta.example.com/services",
    "agenta.authKey=test-auth-key",
    "supertokens.apiKey=test-only-supertokens-core-key-0000",  # gitleaks:allow
    "agenta.cryptKey=test-crypt-key",
    "agenta.adminKey=test-admin-key-0123456789abcdef0123",  # gitleaks:allow
    "agenta.maintenanceKey=test-maintenance-key-0123456789abcdef",  # gitleaks:allow
    "agenta.secretTokenKey=test-secret-token-key-0123456789abcdef",  # gitleaks:allow
    "agenta.servicesInternalKey=test-services-internal-key",
    "agenta.runnerToken=test-runner-token",
    "postgres.password=test-postgres-password",
    "fullnameOverride=custom-agenta",
    "api.port=8081",
    "api.privatePort=9100",
)


def helm(*values: str) -> subprocess.CompletedProcess:
    return subprocess.run(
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
        check=False,
    )


def render(*values: str) -> list[dict]:
    result = helm(*values)
    assert result.returncode == 0, result.stderr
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


def test_cron_uses_the_private_api_service() -> None:
    # agenta.apiInternalUrl is the address of the public port, so it does not matter here.
    for values in ((), ("agenta.apiInternalUrl=http://api.other-namespace.svc:8080",)):
        docs = render(*values)
        private = component(docs, "Service", "api-private")
        url = f"http://{private['metadata']['name']}:{private['spec']['ports'][0]['port']}"
        assert url == "http://custom-agenta-api-private:9100"
        assert cron_api_url_env(docs) == [{"name": API_URL_ENV, "value": url}]


def test_cron_honors_workload_env() -> None:
    url = "http://api.other-namespace.svc:8001"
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


def test_a_release_without_an_api_must_name_one_for_cron() -> None:
    refused = helm("api.enabled=false")
    assert refused.returncode != 0
    assert f"Set cron.env.{API_URL_ENV}" in refused.stderr
    assert "or set cron.enabled=false" in refused.stderr

    url = "http://api.other-namespace.svc:8001"
    docs = render("api.enabled=false", f"cron.env.{API_URL_ENV}={url}")
    assert cron_api_url_env(docs) == [{"name": API_URL_ENV, "value": url}]
    render("api.enabled=false", "cron.enabled=false")


def test_an_empty_address_is_refused() -> None:
    for values in (
        (f"cron.env.{API_URL_ENV}=",),
        (f"cron.extraEnv[0].name={API_URL_ENV}", "cron.extraEnv[0].value="),
        # Kubernetes uses the last entry of a name, and extraEnv comes after env.
        (
            f"cron.env.{API_URL_ENV}=http://other-api:8001",
            f"cron.extraEnv[0].name={API_URL_ENV}",
        ),
    ):
        for api in ("true", "false"):
            refused = helm(f"api.enabled={api}", *values)
            assert refused.returncode != 0, values
            assert f"sets {API_URL_ENV} to an empty value" in refused.stderr


def test_the_old_address_alone_is_refused() -> None:
    old = "http://api.other-namespace.svc:8000"
    for values in (
        (f"cron.env.AGENTA_API_INTERNAL_URL={old}",),
        (
            "cron.extraEnv[0].name=AGENTA_API_INTERNAL_URL",
            f"cron.extraEnv[0].value={old}",
        ),
    ):
        refused = helm(*values)
        assert refused.returncode != 0
        assert "cron no longer reads AGENTA_API_INTERNAL_URL" in refused.stderr
        assert f"Set cron.env.{API_URL_ENV}" in refused.stderr
        render(*values, f"cron.env.{API_URL_ENV}={old}")
        render(*values, "cron.enabled=false")


if __name__ == "__main__":
    test_cron_uses_the_private_api_service()
    test_cron_honors_workload_env()
    test_a_release_without_an_api_must_name_one_for_cron()
    test_an_empty_address_is_refused()
    test_the_old_address_alone_is_refused()
    print(
        "OK: the cron workload uses the private API Service, honors its own setting, "
        "and needs an address when there is no API."
    )
