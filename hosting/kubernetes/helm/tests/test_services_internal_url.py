# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Check the address at which the API and the workers call the services container.

Run: uv run hosting/kubernetes/helm/tests/test_services_internal_url.py
Requires the `helm` binary on PATH.
"""

import subprocess
from pathlib import Path

import yaml

CHART_DIR = Path(__file__).resolve().parents[1]
NAME = "AGENTA_SERVICES_INTERNAL_URL"
PUBLIC_URL = "https://agenta.example.com/services"
CALLERS = ("api", "worker-streams", "worker-queues")
BASE_VALUES = (
    "agenta.webUrl=https://agenta.example.com",
    "agenta.apiUrl=https://agenta.example.com/api",
    f"agenta.servicesUrl={PUBLIC_URL}",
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
    "services.port=8082",
)


def render(*values: str) -> list[dict]:
    result = subprocess.run(
        [
            "helm",
            "template",
            "services-url-test",
            str(CHART_DIR),
            "--set",
            ",".join((*BASE_VALUES, *values)),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]


def components(docs: list[dict], kind: str, name: str) -> list[dict]:
    return [
        doc
        for doc in docs
        if doc["kind"] == kind
        and doc["metadata"].get("labels", {}).get("app.kubernetes.io/component") == name
    ]


def values_of(docs: list[dict], component: str, name: str = NAME) -> list[str]:
    [deployment] = components(docs, "Deployment", component)
    env = deployment["spec"]["template"]["spec"]["containers"][0]["env"]
    return [entry["value"] for entry in env if entry["name"] == name]


def test_the_default_is_the_services_service() -> None:
    docs = render()
    [service] = components(docs, "Service", "services")
    url = f"http://{service['metadata']['name']}:{service['spec']['ports'][0]['port']}"
    assert url == "http://custom-agenta-services:8082"
    for caller in CALLERS:
        assert values_of(docs, caller) == [url], caller
        assert values_of(docs, caller, "AGENTA_SERVICES_URL") == [PUBLIC_URL], caller
    assert values_of(docs, "services") == []


def test_an_explicit_value_wins() -> None:
    url = "http://services.other-namespace.svc:8080"
    for values in ((), ("services.enabled=false",)):
        docs = render(f"agenta.servicesInternalUrl={url}", *values)
        for caller in CALLERS:
            assert values_of(docs, caller) == [url], caller


def test_no_default_without_the_services_service() -> None:
    docs = render("services.enabled=false")
    assert components(docs, "Service", "services") == []
    for caller in CALLERS:
        assert values_of(docs, caller) == [], caller


def test_the_public_address_opts_out() -> None:
    docs = render(f"agenta.servicesInternalUrl={PUBLIC_URL}")
    for caller in CALLERS:
        assert values_of(docs, caller) == [PUBLIC_URL], caller


if __name__ == "__main__":
    test_the_default_is_the_services_service()
    test_an_explicit_value_wins()
    test_no_default_without_the_services_service()
    test_the_public_address_opts_out()
    print("OK: the API and the workers get the address of the services container.")
