# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Rendered-chart guard for the Agenta gateway values.

`docs/docs/self-host/reference/01-configuration.mdx` documents a `values.yaml path` for each
gateway setting. The chart's schema keeps `additionalProperties: true` at the root, so before
these keys were real an operator who wrote `mcpGateway: {enabled: false}` got a clean install
and no effect. This test renders the chart and asserts the opposite of that: each documented
key reaches the containers that read it, carrying the value the operator set.

It also asserts the negatives, which is the half a rendered manifest will not tell you by
looking at it. `AGENTA_GATEWAYS_INSECURE_HTTP_ALLOWED` no longer exists: plain http to the
install's own API address is accepted by the SDK and the runner without a setting, so no
container may carry it and the schema refuses the old key. The four switches
`api/oss/src/utils/env.py` resolves must not appear on the runner, whose environment is narrow
on purpose because a local harness process shares its container (see
test_runner_secret_absence.py).

Last, the runner gets the in-cluster API address by default: a harness on the local sandbox runs
in the runner pod and calls the model gateway there, where a `localhost` public address would be
the pod itself.

Run: uv run hosting/kubernetes/helm/tests/test_gateway_values.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import yaml

CHART_DIR = Path(__file__).resolve().parents[1]

# Minimum values needed for the chart to render (URLs and secrets are required by the
# chart's own guards; agenta.validateRequiredSecrets rejects the "replace-me" default).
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

# The four the API image resolves through env.py. They ride commonEnv, which is this chart's
# equivalent of the single env file compose hands to api, workers and cron.
API_SIDE = (
    "AGENTA_LLM_GATEWAY_ENABLED",
    "AGENTA_MCP_GATEWAY_ENABLED",
    "AGENTA_MCP_GATEWAY_HOST_ALLOWLIST",
    "AGENTA_GATEWAYS_INSECURE_EGRESS_ALLOWED",
    "AGENTA_GATEWAYS_CREDENTIALS_TTL_SECONDS",
)

COMMON_ENV_COMPONENTS = ("api", "worker-streams", "worker-queues", "cron")

# These read none of the API-side switches, and their environment is narrow on purpose (see
# test_runner_secret_absence.py and test_services_env.py).
NARROW_COMPONENTS = ("runner", "services")

INSECURE_HTTP = "AGENTA_GATEWAYS_INSECURE_HTTP_ALLOWED"
INTERNAL_URL = "AGENTA_API_INTERNAL_URL"


def render(extra_args: list[str]) -> list[dict]:
    result = subprocess.run(
        [
            "helm",
            "template",
            "gateway-values-test",
            str(CHART_DIR),
            *BASE_ARGS,
            *extra_args,
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]


def container_env(docs: list[dict], component: str) -> dict[str, str | None]:
    """Name -> value for the primary container of a component's Deployment."""
    for doc in docs:
        if doc.get("kind") != "Deployment":
            continue
        labels = doc.get("metadata", {}).get("labels", {})
        if labels.get("app.kubernetes.io/component") != component:
            continue
        container = doc["spec"]["template"]["spec"]["containers"][0]
        return {entry["name"]: entry.get("value") for entry in container.get("env", [])}
    raise AssertionError(f"no {component} Deployment found in the rendered chart")


def expect(
    failures: list[str],
    env: dict[str, str | None],
    component: str,
    name: str,
    value: str,
) -> None:
    if name not in env:
        failures.append(f"{component} env must contain {name}")
    elif env[name] != value:
        failures.append(f"{component} {name} is {env[name]!r}, expected {value!r}")


def expect_absent(
    failures: list[str], env: dict[str, str | None], component: str, name: str
) -> None:
    if name in env:
        failures.append(f"{component} env must not contain {name}")


def collect_failures() -> list[str]:
    failures: list[str] = []

    # --- 1. Chart defaults. ---
    # The egress guard must render NOTHING here, so the application's own default (false)
    # stands and a `helm upgrade` with an unchanged values file cannot turn the guard off. A
    # chart default of `true` would let any user who can create a custom provider or an MCP
    # connection reach private addresses on every install that uses the chart.
    docs = render([])
    envs = {c: container_env(docs, c) for c in COMMON_ENV_COMPONENTS}
    envs["web-mobile"] = container_env(docs, "web-mobile")
    for component in NARROW_COMPONENTS:
        envs[component] = container_env(docs, component)

    for component in COMMON_ENV_COMPONENTS:
        expect(
            failures, envs[component], component, "AGENTA_MCP_GATEWAY_ENABLED", "true"
        )
        expect(
            failures, envs[component], component, "AGENTA_LLM_GATEWAY_ENABLED", "true"
        )
        expect_absent(
            failures,
            envs[component],
            component,
            "AGENTA_GATEWAYS_INSECURE_EGRESS_ALLOWED",
        )
        # Empty allowlist and unset TTL render nothing at all, so the application's own
        # parsing of "absent" applies. An empty-string entry would be a different value.
        expect_absent(
            failures, envs[component], component, "AGENTA_MCP_GATEWAY_HOST_ALLOWLIST"
        )
        expect_absent(
            failures,
            envs[component],
            component,
            "AGENTA_GATEWAYS_CREDENTIALS_TTL_SECONDS",
        )

    # The web-mobile container reads the MCP switch itself (web/entrypoint.sh normalizes it
    # into NEXT_PUBLIC_AGENTA_MCP_GATEWAY_ENABLED), and reads none of the others.
    web_env = envs["web-mobile"]
    expect(failures, web_env, "web-mobile", "AGENTA_MCP_GATEWAY_ENABLED", "true")
    for name in API_SIDE:
        if name == "AGENTA_MCP_GATEWAY_ENABLED":
            continue
        expect_absent(failures, web_env, "web-mobile", name)
    expect_absent(failures, web_env, "web-mobile", INSECURE_HTTP)

    # The removed plain-http setting reaches no container.
    for component in (*COMMON_ENV_COMPONENTS, *NARROW_COMPONENTS, "web-mobile"):
        expect_absent(failures, envs[component], component, INSECURE_HTTP)

    # The narrow environments stay narrow: none of the API-side switches reach them.
    for component in NARROW_COMPONENTS:
        for name in API_SIDE:
            expect_absent(failures, envs[component], component, name)

    # --- 2. Every value set to a non-default. ---
    overrides = render(
        [
            "--set",
            "mcpGateway.enabled=false",
            "--set",
            "llmGateway.enabled=true",
            "--set",
            "mcpGateway.hostAllowlist={mcp.internal,10.0.0.5}",
            "--set",
            "gatewayEgress.insecureAllowed=false",
            "--set",
            "gatewayCredentials.ttlSeconds=900",
        ]
    )
    for component in COMMON_ENV_COMPONENTS:
        env = container_env(overrides, component)
        expect(failures, env, component, "AGENTA_MCP_GATEWAY_ENABLED", "false")
        expect(failures, env, component, "AGENTA_LLM_GATEWAY_ENABLED", "true")
        expect(
            failures, env, component, "AGENTA_GATEWAYS_INSECURE_EGRESS_ALLOWED", "false"
        )
        # A YAML list, joined into the one comma-separated string the application parses.
        expect(
            failures,
            env,
            component,
            "AGENTA_MCP_GATEWAY_HOST_ALLOWLIST",
            "mcp.internal,10.0.0.5",
        )
        expect(
            failures, env, component, "AGENTA_GATEWAYS_CREDENTIALS_TTL_SECONDS", "900"
        )
    expect(
        failures,
        container_env(overrides, "web-mobile"),
        "web-mobile",
        "AGENTA_MCP_GATEWAY_ENABLED",
        "false",
    )
    for component in NARROW_COMPONENTS:
        for name in API_SIDE:
            expect_absent(
                failures, container_env(overrides, component), component, name
            )

    # A comma-separated string is accepted where a list is, for a value pasted straight out
    # of the compose env file.
    string_allowlist = render(
        ["--set", "mcpGateway.hostAllowlist=mcp.internal\\,10.0.0.5"]
    )
    expect(
        failures,
        container_env(string_allowlist, "api"),
        "api",
        "AGENTA_MCP_GATEWAY_HOST_ALLOWLIST",
        "mcp.internal,10.0.0.5",
    )

    # --- 3. An unset ttlSeconds renders nothing at all. ---
    # The defaults pass above covers the key being absent. This covers the other spelling of
    # "I did not set it": an empty string, which a templated values file produces. Neither may
    # render an env entry, because the application reads an empty AGENTA_GATEWAYS_CREDENTIALS_
    # TTL_SECONDS as a value it has to reject rather than as "use your default".
    empty_ttl = render(["--set", "gatewayCredentials.ttlSeconds="])
    for component in COMMON_ENV_COMPONENTS:
        env = container_env(empty_ttl, component)
        if "AGENTA_GATEWAYS_CREDENTIALS_TTL_SECONDS" in env:
            failures.append(
                f"{component} renders AGENTA_GATEWAYS_CREDENTIALS_TTL_SECONDS="
                f"{env['AGENTA_GATEWAYS_CREDENTIALS_TTL_SECONDS']!r} for an empty ttlSeconds"
            )

    # A bare `ttlSeconds:` with nothing after it is a YAML null, and the schema rejects it by
    # name at install time rather than letting the chart guess. That is the chart's existing
    # behavior for every typed leaf, so assert it instead of quietly widening the type.
    null_ttl = subprocess.run(
        [
            "helm",
            "template",
            "gateway-values-test",
            str(CHART_DIR),
            *BASE_ARGS,
            "--set",
            "gatewayCredentials.ttlSeconds=null",
        ],
        capture_output=True,
        text=True,
    )
    if null_ttl.returncode == 0:
        failures.append("a null gatewayCredentials.ttlSeconds should fail the schema")
    elif "gatewayCredentials.ttlSeconds" not in null_ttl.stderr:
        failures.append(
            "a null gatewayCredentials.ttlSeconds fails without naming the key: "
            f"{null_ttl.stderr.strip()!r}"
        )

    # --- 4. Every rendered value is a STRING, whatever type the operator supplied. ---
    # `--set mcpGateway.enabled=true` gives the template a YAML boolean, and an env entry
    # whose `value` is an unquoted `true` is rejected by the Kubernetes API, which types that
    # field as a string. Helm renders the manifest either way, so the install is what breaks,
    # not the render. Every check above happens to depend on the quoting, because a bare
    # `true` parses back as a Python bool and compares unequal to "true". This case says so
    # out loud, so the reason survives an edit to the ones above.
    booleans_via_set = render(
        [
            "--set",
            "mcpGateway.enabled=true",
            "--set",
            "llmGateway.enabled=false",
            "--set",
            "gatewayEgress.insecureAllowed=true",
            "--set",
            "gatewayCredentials.ttlSeconds=900",
        ]
    )
    # The opt-out renders "false", so an operator can still turn the gateway off.
    expect(
        failures,
        container_env(booleans_via_set, "api"),
        "api",
        "AGENTA_LLM_GATEWAY_ENABLED",
        "false",
    )
    typed = {
        "api": (
            "AGENTA_MCP_GATEWAY_ENABLED",
            "AGENTA_LLM_GATEWAY_ENABLED",
            "AGENTA_GATEWAYS_INSECURE_EGRESS_ALLOWED",
            "AGENTA_GATEWAYS_CREDENTIALS_TTL_SECONDS",
        ),
        "web-mobile": ("AGENTA_MCP_GATEWAY_ENABLED",),
    }
    for component, names in typed.items():
        env = container_env(booleans_via_set, component)
        for name in names:
            value = env.get(name)
            if not isinstance(value, str):
                failures.append(
                    f"{component} {name} rendered as {type(value).__name__} {value!r}; "
                    "an env value must be a quoted string or Kubernetes refuses the pod"
                )

    # --- 5. A misspelled gateway key fails the install instead of being ignored. ---
    # The whole point of the schema block: the root is additionalProperties:true, so before
    # these keys were modelled `mcpGateway: {enabled: false}` installed cleanly and did
    # nothing. A typo inside a modelled block must now be refused.
    typo = subprocess.run(
        [
            "helm",
            "template",
            "gateway-values-test",
            str(CHART_DIR),
            *BASE_ARGS,
            "--set",
            "mcpGateway.enable=false",
        ],
        capture_output=True,
        text=True,
    )
    if typo.returncode == 0:
        failures.append("a misspelled mcpGateway key should fail the schema")

    # The removed plain-http key is refused rather than accepted and ignored.
    removed = subprocess.run(
        [
            "helm",
            "template",
            "gateway-values-test",
            str(CHART_DIR),
            *BASE_ARGS,
            "--set",
            "gatewayEgress.insecureHttpAllowed=true",
        ],
        capture_output=True,
        text=True,
    )
    if removed.returncode == 0:
        failures.append(
            "the removed gatewayEgress.insecureHttpAllowed should fail the schema"
        )

    # --- 6. The runner's in-cluster API address. ---
    # Defaults to the API Service, as for the cron deployment, so a local-sandbox harness
    # reaches the gateway when the public address is `localhost`.
    localhost = render(
        [
            "--set",
            "agenta.apiUrl=http://localhost/api",
            "--set",
            "fullnameOverride=custom-agenta",
            "--set",
            "api.port=8081",
        ]
    )
    expect(
        failures,
        container_env(localhost, "runner"),
        "runner",
        INTERNAL_URL,
        "http://custom-agenta-api:8081",
    )
    explicit = render(["--set", "agenta.apiInternalUrl=http://api.internal:9000"])
    expect(
        failures,
        container_env(explicit, "runner"),
        "runner",
        INTERNAL_URL,
        "http://api.internal:9000",
    )
    for extra in (
        ["--set", f"agentRunner.env.{INTERNAL_URL}=http://from-env:1"],
        [
            "--set",
            f"agentRunner.extraEnv[0].name={INTERNAL_URL}",
            "--set",
            "agentRunner.extraEnv[0].value=http://from-extra-env:1",
        ],
    ):
        runner = next(
            doc
            for doc in render(extra)
            if doc.get("kind") == "Deployment"
            and doc["metadata"]["labels"].get("app.kubernetes.io/component") == "runner"
        )
        entries = [
            entry
            for entry in runner["spec"]["template"]["spec"]["containers"][0]["env"]
            if entry["name"] == INTERNAL_URL
        ]
        if len(entries) != 1 or "from-" not in (entries[0].get("value") or ""):
            failures.append(
                f"runner {INTERNAL_URL} set by the operator must be the only entry: {entries!r}"
            )

    return failures


def failure_report(failures: list[str]) -> str:
    return "gateway values do not reach the right containers:\n" + "\n".join(
        f"  - {failure}" for failure in failures
    )


def test_gateway_values_reach_their_readers() -> None:
    """pytest entry point. The module also runs standalone; both call collect_failures()."""
    failures = collect_failures()
    assert not failures, failure_report(failures)


if __name__ == "__main__":
    _failures = collect_failures()
    if _failures:
        raise SystemExit(failure_report(_failures))
    print(
        "OK: gateway values render into their readers only "
        "(API-side switches off the runner, no plain-http setting anywhere)."
    )
