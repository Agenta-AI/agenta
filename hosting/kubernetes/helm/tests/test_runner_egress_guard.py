# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6", "pytest>=8"]
# ///
"""The runner's outbound address guard follows agenta.insecureEgressAllowed.

The runner refuses user MCP servers on private, link-local, metadata and loopback addresses
unless AGENTA_INSECURE_EGRESS_ALLOWED is true. The runner does not get the API's common
environment, so the chart renders this one flag into the runner itself. Unset in the values,
nothing is rendered and the runner's own default (the guard on) applies.

Run: uv run hosting/kubernetes/helm/tests/test_runner_egress_guard.py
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
    "agentRunner.enabled=true",
    "--set",
    "agenta.adminKey=test-admin-key-0123456789abcdef0123",  # gitleaks:allow
    "--set",
    "agenta.maintenanceKey=test-maintenance-key-0123456789abcdef",  # gitleaks:allow
    "--set",
    "agenta.secretTokenKey=test-secret-token-key-0123456789abcdef",  # gitleaks:allow
    "--set",
    "agenta.authKey=test-auth-key",
    "--set",
    "agenta.cryptKey=test-crypt-key",
    "--set",
    "agenta.servicesInternalKey=test-services-internal-key",
    "--set",
    "postgres.password=test-postgres-password",
    "--set",
    "agenta.runnerToken=test-runner-token",
    "--set",
    "supertokens.apiKey=test-only-supertokens-core-key-0000",  # gitleaks:allow
]

FLAG = "AGENTA_INSECURE_EGRESS_ALLOWED"


def render(extra_args: list[str]) -> list[dict]:
    result = subprocess.run(
        ["helm", "template", "runner-egress-test", str(CHART_DIR), *BASE_ARGS]
        + extra_args,
        capture_output=True,
        text=True,
        check=True,
    )
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]


def flag_values(docs: list[dict], component: str) -> list[str]:
    for doc in docs:
        if doc.get("kind") != "Deployment":
            continue
        labels = doc.get("metadata", {}).get("labels", {})
        if labels.get("app.kubernetes.io/component") != component:
            continue
        container = doc["spec"]["template"]["spec"]["containers"][0]
        return [
            str(entry.get("value"))
            for entry in container.get("env", [])
            if entry["name"] == FLAG
        ]
    raise AssertionError(f"no {component} Deployment found in the rendered chart")


def collect_failures() -> list[str]:
    failures: list[str] = []

    unset = render([])
    for component in ("runner", "api"):
        if flag_values(unset, component):
            failures.append(
                f"{component}: {FLAG} is rendered while agenta.insecureEgressAllowed "
                "is unset, so the code default (guard on) does not apply"
            )

    opened = render(["--set", "agenta.insecureEgressAllowed=true"])
    for component in ("runner", "api"):
        if flag_values(opened, component) != ["true"]:
            failures.append(
                f"{component}: agenta.insecureEgressAllowed=true does not reach {FLAG}"
            )

    closed = render(["--set", "agenta.insecureEgressAllowed=false"])
    if flag_values(closed, "runner") != ["false"]:
        failures.append(
            f"runner: agenta.insecureEgressAllowed=false does not reach {FLAG}"
        )

    for deprecated in (
        "agenta.webhooks.allowInsecure",
        "agenta.services.hook.allowInsecure",
    ):
        legacy = render(["--set", f"{deprecated}=true"])
        for component in ("runner", "api"):
            if flag_values(legacy, component) != ["true"]:
                failures.append(
                    f"{component}: the deprecated {deprecated} does not reach {FLAG}"
                )

    override = render(
        [
            "--set",
            "agenta.insecureEgressAllowed=true",
            "--set-string",
            f"agentRunner.env.{FLAG}=false",
        ]
    )
    if flag_values(override, "runner") != ["false"]:
        failures.append(f"runner: an agentRunner.env {FLAG} entry does not win")

    extra = render(
        [
            "--set",
            "agenta.insecureEgressAllowed=true",
            "--set",
            f"agentRunner.extraEnv[0].name={FLAG}",
            "--set-string",
            "agentRunner.extraEnv[0].value=false",
        ]
    )
    if flag_values(extra, "runner") != ["false"]:
        failures.append(
            f"runner: an agentRunner.extraEnv {FLAG} entry does not win alone"
        )

    return failures


def test_runner_egress_guard_follows_the_chart_value() -> None:
    failures = collect_failures()
    assert not failures, "\n".join(failures)


if __name__ == "__main__":
    _failures = collect_failures()
    if _failures:
        raise SystemExit("\n".join(_failures))
    print("OK: the runner's address guard follows agenta.insecureEgressAllowed.")
