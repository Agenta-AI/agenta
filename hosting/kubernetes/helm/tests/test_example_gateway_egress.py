# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6", "pytest>=8"]
# ///
"""The production-style examples keep the gateway's outbound guard on.

`AGENTA_GATEWAYS_INSECURE_EGRESS_ALLOWED=true` lets any user who can create a custom provider
or an MCP connection make the API call an address inside the network. The `.gh` Compose env
examples and the Helm example values files are what a self-hosted install copies, so they set
it to `false`. The `.dev` Compose examples keep `true` for local development.

Run: uv run hosting/kubernetes/helm/tests/test_example_gateway_egress.py
"""

from __future__ import annotations

from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parents[4]
FLAG = "AGENTA_GATEWAYS_INSECURE_EGRESS_ALLOWED"

ENV_EXAMPLES = {
    "hosting/docker-compose/oss/env.oss.gh.example": "false",
    "hosting/docker-compose/ee/env.ee.gh.example": "false",
    "hosting/docker-compose/oss/env.oss.dev.example": "true",
    "hosting/docker-compose/ee/env.ee.dev.example": "true",
}

VALUES_EXAMPLES = (
    "hosting/kubernetes/oss/values.oss.example.yaml",
    "hosting/kubernetes/ee/values.ee.example.yaml",
)


def env_values(path: Path) -> list[str]:
    values = []
    for line in path.read_text().splitlines():
        key, sep, value = line.strip().partition("=")
        if sep and key == FLAG:
            values.append(value.strip())
    return values


def collect_failures() -> list[str]:
    failures: list[str] = []
    for rel, expected in ENV_EXAMPLES.items():
        found = env_values(REPO / rel)
        if found != [expected]:
            failures.append(f"{rel}: {FLAG} is {found}, expected [{expected!r}]")
    for rel in VALUES_EXAMPLES:
        values = yaml.safe_load((REPO / rel).read_text()) or {}
        found = (values.get("gatewayEgress") or {}).get("insecureAllowed")
        if found is not False:
            failures.append(
                f"{rel}: gatewayEgress.insecureAllowed is {found!r}, expected False"
            )
    return failures


def test_production_examples_keep_the_gateway_guard_on() -> None:
    failures = collect_failures()
    assert not failures, "\n".join(failures)


if __name__ == "__main__":
    _failures = collect_failures()
    if _failures:
        raise SystemExit("\n".join(_failures))
    print("OK: the .gh and Helm examples keep the gateway's outbound guard on.")
