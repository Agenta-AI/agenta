# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Rendered-chart coverage: CPU and memory of the bundled PostgreSQL.

The Bitnami default (`nano`, 192Mi) let Kubernetes stop the database for lack of memory. The chart
sets the preset `small`. It sets a preset and not `resources`, so that every setting of the operator
still wins: `resources` in full, without values of the chart merged into it, and any other preset.
The preset changes nothing else in the StatefulSet, such as the volume.

Run: uv run hosting/kubernetes/helm/tests/test_postgresql_resources.py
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
    "agenta.secretTokenKey=test-secret-token-key-0123456789abcdef",  # gitleaks:allow
    "--set",
    "supertokens.apiKey=test-only-supertokens-core-key-0000",  # gitleaks:allow
    "--set",
    "agenta.cryptKey=test-crypt-key",
    "--set",
    "agenta.adminKey=test-admin-key-0123456789abcdef0123",  # gitleaks:allow
    "--set",
    "agenta.maintenanceKey=test-maintenance-key-0123456789abcdef",  # gitleaks:allow
    "--set",
    "agenta.servicesInternalKey=test-services-internal-key",
    "--set",
    "agenta.runnerToken=test-runner-token",
    "--set",
    "postgres.password=test-postgres-password",
]


def statefulset(*extra_args: str) -> dict:
    """The PostgreSQL StatefulSet, with the resources of its container taken out into `resources`."""
    result = subprocess.run(
        ["helm", "template", "agenta", str(CHART_DIR), *BASE_ARGS, *extra_args],
        capture_output=True,
        text=True,
        check=True,
    )
    [found] = [
        doc
        for doc in yaml.safe_load_all(result.stdout)
        if doc
        and doc["kind"] == "StatefulSet"
        and doc["metadata"]["name"] == "agenta-postgresql"
    ]
    [container] = found["spec"]["template"]["spec"]["containers"]
    return {"resources": container.pop("resources"), "rest": found}


def memory(rendered: dict) -> tuple[str, str]:
    resources = rendered["resources"]
    return resources["requests"]["memory"], resources["limits"]["memory"]


def main() -> None:
    default = statefulset()
    assert memory(default) == ("512Mi", "768Mi"), default["resources"]

    old = statefulset("--set", "postgresql.primary.resourcesPreset=nano")
    assert memory(old) == ("128Mi", "192Mi"), "the operator's smaller preset must win"
    assert default["rest"] == old["rest"], "only the resources may differ"

    larger = statefulset("--set", "postgresql.primary.resourcesPreset=large")
    assert memory(larger) == ("2048Mi", "3072Mi"), "the operator's preset must win"

    own = statefulset("--set", "postgresql.primary.resources.limits.memory=256Mi")
    assert own["resources"] == {"limits": {"memory": "256Mi"}}, (
        f"a partial resources block must stay as written: {own['resources']}"
    )
    print("ok: bundled PostgreSQL resources")


if __name__ == "__main__":
    main()
