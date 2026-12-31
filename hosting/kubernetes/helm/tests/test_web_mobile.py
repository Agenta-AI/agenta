# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Rendered-chart regression coverage for web-mobile, the only web workload.

Run: uv run hosting/kubernetes/helm/tests/test_web_mobile.py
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
    "agenta.runnerToken=test-runner-token",
    "--set",
    "postgres.password=test-postgres-password",
]


def render(extra_args: list[str] | None = None) -> list[dict]:
    result = subprocess.run(
        [
            "helm",
            "template",
            "mobile-chart-test",
            str(CHART_DIR),
            *BASE_ARGS,
            *(extra_args or []),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]


def component(docs: list[dict], kind: str, name: str) -> dict:
    for doc in docs:
        labels = doc.get("metadata", {}).get("labels", {})
        if (
            doc.get("kind") == kind
            and labels.get("app.kubernetes.io/component") == name
        ):
            return doc
    raise AssertionError(f"no {kind} with component {name!r}")


def components(docs: list[dict], name: str) -> list[dict]:
    return [
        doc
        for doc in docs
        if (
            doc.get("metadata", {}).get("labels", {}).get("app.kubernetes.io/component")
            == name
        )
    ]


def container(deployment: dict) -> dict:
    return deployment["spec"]["template"]["spec"]["containers"][0]


def env_value(deployment: dict, name: str) -> str | None:
    entry = next(
        (item for item in container(deployment)["env"] if item["name"] == name), None
    )
    return entry["value"] if entry else None


def ingress_paths(docs: list[dict]) -> list[dict]:
    ingress = next(doc for doc in docs if doc.get("kind") == "Ingress")
    return ingress["spec"]["rules"][0]["http"]["paths"]


def main() -> int:
    docs = render()
    mobile_deployment = component(docs, "Deployment", "web-mobile")
    mobile_container = container(mobile_deployment)
    mobile_service = component(docs, "Service", "web-mobile")
    assert components(docs, "web") == [], "the desktop web workload is gone"

    assert mobile_deployment["spec"]["replicas"] == 1
    assert mobile_container["image"].startswith("ghcr.io/agenta-ai/agenta-web-mobile:")
    assert mobile_container["command"] == ["/app/entrypoint.sh"]
    assert mobile_container["args"] == ["node", "mobile/server.js"]
    assert mobile_service["spec"]["ports"][0]["port"] == 3000
    # The gate keys are gone; the mobile app reads no gate setting at all.
    for key in (
        "AGENTA_MOBILE_GATE",
        "AGENTA_MOBILE_REVERSE_GATE",
        "AGENTA_MOBILE_ENABLED",
    ):
        assert env_value(mobile_deployment, key) is None
    for probe in ("startupProbe", "livenessProbe", "readinessProbe"):
        assert mobile_container[probe]["httpGet"]["path"] == "/m/__env.js"

    mobile_path = next(path for path in ingress_paths(docs) if path["path"] == "/m")
    assert mobile_path["pathType"] == "Prefix"
    assert mobile_path["backend"]["service"]["name"].endswith("-web-mobile")
    root_path = next(path for path in ingress_paths(docs) if path["path"] == "/")
    assert root_path["pathType"] == "Prefix"
    assert root_path["backend"]["service"]["name"].endswith("-web-mobile")

    # The embed widget page reads AGENTA_API_INTERNAL_URL; tests/test_api_internal_url.py
    # covers its default.
    internal_docs = render(["--set", "agenta.apiInternalUrl=http://agenta-api:8000"])
    assert (
        env_value(
            component(internal_docs, "Deployment", "web-mobile"),
            "AGENTA_API_INTERNAL_URL",
        )
        == "http://agenta-api:8000"
    )

    custom_docs = render(
        [
            "--set",
            "webMobile.replicas=2",
            "--set",
            "webMobile.port=3456",
            "--set",
            "webMobile.image.repository=registry.example.com/mobile",
            "--set",
            "webMobile.image.tag=test",
        ]
    )
    custom_deployment = component(custom_docs, "Deployment", "web-mobile")
    assert custom_deployment["spec"]["replicas"] == 2
    assert container(custom_deployment)["image"] == "registry.example.com/mobile:test"
    assert (
        component(custom_docs, "Service", "web-mobile")["spec"]["ports"][0]["port"]
        == 3456
    )

    ee_docs = render(["--set", "agenta.license=ee"])
    assert container(component(ee_docs, "Deployment", "web-mobile"))[
        "image"
    ].startswith("ghcr.io/agenta-ai/agenta-web-mobile:")

    mobile_only_docs = render(
        [
            "--set",
            "api.enabled=false",
            "--set",
            "services.enabled=false",
            "--set",
            "cron.enabled=false",
        ]
    )
    assert component(mobile_only_docs, "Deployment", "web-mobile")
    assert [path["path"] for path in ingress_paths(mobile_only_docs)] == ["/m", "/"]

    # There is no opt-out: the schema refuses webMobile.enabled.
    refused = subprocess.run(
        [
            "helm",
            "template",
            "mobile-chart-test",
            str(CHART_DIR),
            *BASE_ARGS,
            "--set",
            "webMobile.enabled=false",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert refused.returncode != 0, "webMobile.enabled=false must be refused"

    assert_stale_web_values_are_ignored()

    print("OK: Helm always deploys and routes web-mobile.")
    return 0


def assert_stale_web_values_are_ignored() -> None:
    """An upgrade keeps the values of the retired desktop app. They must not fail the
    render, bring back a `web` workload, or lose the root route's pathType."""
    docs = render(
        [
            "--set",
            "web.enabled=true",
            "--set",
            "web.replicas=2",
            "--set",
            "web.image.repository=ghcr.io/agenta-ai/agenta-web",
            "--set",
            "web.image.tag=v0.128.0",
            "--set-json",
            'web.service.annotations={"cloud.google.com/neg": "ingress"}',
            "--set",
            "ingress.paths.web.pathType=ImplementationSpecific",
        ]
    )
    assert components(docs, "web") == []
    assert not any(
        doc.get("metadata", {}).get("name", "").endswith("-web") for doc in docs
    )
    root_path = next(path for path in ingress_paths(docs) if path["path"] == "/")
    assert root_path["pathType"] == "ImplementationSpecific"
    assert (
        root_path["backend"]["service"]["name"] == "mobile-chart-test-agenta-web-mobile"
    )


def test_web_mobile_is_deployed_and_routed() -> None:
    """pytest entry point. The module also runs standalone; both call main()."""
    assert main() == 0, "web-mobile is deployed and routed"


def test_upgrade_with_stale_web_values() -> None:
    assert_stale_web_values_are_ignored()


if __name__ == "__main__":
    raise SystemExit(main())
