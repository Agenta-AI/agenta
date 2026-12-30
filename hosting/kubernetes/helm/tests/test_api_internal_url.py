# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Which address of the API each pod gets as AGENTA_API_INTERNAL_URL.

The default is the API Service of the release. The chart gives no default when it does not
create the API, and none to the services pod when the operator names the runner or sets the
address of the runner pod. A value for one pod replaces the chart's entry for that pod, so the
name never appears twice in a container.

Run: uv run hosting/kubernetes/helm/tests/test_api_internal_url.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import yaml

CHART_DIR = Path(__file__).resolve().parents[1]
NAME = "AGENTA_API_INTERNAL_URL"
RUNNER_NAME = "AGENTA_RUNNER_INTERNAL_URL"
PUBLIC = "https://agenta.example.com/api"
IN_CLUSTER = "http://custom-agenta-api:8081"
EXPLICIT = "http://api.other-namespace.svc:8080"
OUTSIDE_RUNNER = "https://runner.example.com"
BASE_VALUES = (
    "agenta.webUrl=https://agenta.example.com",
    f"agenta.apiUrl={PUBLIC}",
    "agenta.servicesUrl=https://agenta.example.com/services",
    "agenta.authKey=test-auth-key",
    "supertokens.apiKey=test-test-test-test-test-test",
    "agenta.cryptKey=test-crypt-key",
    "agenta.adminKey=admin-test-test-test-test-test-test-test",
    "agenta.maintenanceKey=maintenance-test-test-test-test-test-test",
    "agenta.secretTokenKey=secret-token-test-test-test-test-test",
    "agenta.servicesInternalKey=test-services-internal-key",
    "agenta.runnerToken=test-runner-token",
    "postgres.password=test-postgres-password",
    "fullnameOverride=custom-agenta",
    "api.port=8081",
)
# The section of the values file for each workload that reads or carries the address.
SECTIONS = {
    "alembic": "alembic",
    "api": "api",
    "runner": "agentRunner",
    "services": "services",
    "web-mobile": "webMobile",
    "worker-queues": "workerQueues",
    "worker-streams": "workerStreams",
}


# The chart refuses a cron that has only an address that its scripts do not read.
CRON_PRIVATE_URL = "cron.env.AGENTA_API_PRIVATE_URL=http://other-api:8001"


def api_urls(*values: str) -> dict[str, list]:
    """Render the chart. Return, for each workload, the value of every entry of the name.

    cron calls only the private port, so the chart must never give it this address.
    """
    result = subprocess.run(
        [
            "helm",
            "template",
            "internal-url-test",
            str(CHART_DIR),
            "--set",
            ",".join((*BASE_VALUES, *values)),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    urls = {}
    for doc in yaml.safe_load_all(result.stdout):
        if not doc or doc["kind"] not in ("Deployment", "Job"):
            continue
        component = doc["metadata"]["labels"].get("app.kubernetes.io/component")
        if component in SECTIONS:
            (container,) = doc["spec"]["template"]["spec"]["containers"]
            urls[component] = [
                entry.get("value", entry.get("valueFrom"))
                for entry in container["env"]
                if entry["name"] == NAME
            ]
        elif component == "cron":
            (container,) = doc["spec"]["template"]["spec"]["containers"]
            assert NAME not in [entry["name"] for entry in container["env"]]
    return urls


def test_the_default_is_the_api_service() -> None:
    assert api_urls() == {component: [IN_CLUSTER] for component in SECTIONS}


def test_an_explicit_value_wins() -> None:
    expected = {component: [EXPLICIT] for component in SECTIONS}
    explicit = f"agenta.apiInternalUrl={EXPLICIT}"

    assert api_urls(explicit) == expected
    # The operator's value also goes to a services pod with an outside runner.
    assert api_urls(explicit, f"agentRunner.externalUrl={OUTSIDE_RUNNER}") == expected


def test_no_default_without_the_api_of_the_chart() -> None:
    # Without the api of the chart, cron needs the private address of another one.
    urls = api_urls("api.enabled=false", CRON_PRIVATE_URL)

    assert urls and all(entries == [] for entries in urls.values()), urls


def test_no_default_for_services_with_a_runner_that_the_operator_names() -> None:
    for values in (
        (f"agentRunner.externalUrl={OUTSIDE_RUNNER}",),
        (f"services.env.{RUNNER_NAME}={OUTSIDE_RUNNER}",),
        (
            f"services.extraEnv[0].name={RUNNER_NAME}",
            f"services.extraEnv[0].value={OUTSIDE_RUNNER}",
        ),
        ("agentRunner.enabled=false",),
    ):
        urls = api_urls(*values)
        assert urls["services"] == [], values
        assert urls["web-mobile"] == [IN_CLUSTER], values


def test_no_default_for_services_when_the_runner_pod_has_its_own() -> None:
    expected = {component: [IN_CLUSTER] for component in SECTIONS}
    for values in (
        (f"agentRunner.env.{NAME}={PUBLIC}",),
        (
            f"agentRunner.extraEnv[0].name={NAME}",
            f"agentRunner.extraEnv[0].value={PUBLIC}",
        ),
    ):
        assert api_urls(*values) == {**expected, "runner": [PUBLIC], "services": []}


def test_the_value_of_one_pod_leaves_the_other_pods_alone() -> None:
    expected = {component: [IN_CLUSTER] for component in SECTIONS}
    assert api_urls(f"services.env.{NAME}={PUBLIC}") == {
        **expected,
        "services": [PUBLIC],
    }


def test_the_value_of_a_pod_replaces_the_entry_of_the_chart() -> None:
    in_env = [f"{section}.env.{NAME}={PUBLIC}" for section in SECTIONS.values()]
    in_extra_env = [
        value
        for section in SECTIONS.values()
        for value in (
            f"{section}.extraEnv[0].name={NAME}",
            f"{section}.extraEnv[0].value={PUBLIC}",
        )
    ]
    for pod_values in (in_env, in_extra_env):
        for chart_values in ((), (f"agenta.apiInternalUrl={EXPLICIT}",)):
            assert api_urls(*chart_values, *pod_values) == {
                component: [PUBLIC] for component in SECTIONS
            }, (chart_values, pod_values)


if __name__ == "__main__":
    test_the_default_is_the_api_service()
    test_an_explicit_value_wins()
    test_no_default_without_the_api_of_the_chart()
    test_no_default_for_services_with_a_runner_that_the_operator_names()
    test_no_default_for_services_when_the_runner_pod_has_its_own()
    test_the_value_of_one_pod_leaves_the_other_pods_alone()
    test_the_value_of_a_pod_replaces_the_entry_of_the_chart()
    print("OK: each pod gets one in-cluster API address, or the operator's own.")
