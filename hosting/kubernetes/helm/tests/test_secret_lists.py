# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Each workload gets exactly the platform Secret keys on its list.

The chart gives each workload only the keys of the platform Secret that
`secretAccess.keys.<workload>` lists. This test renders the chart once with every optional
secret turned on (tests/values/all-secrets.yaml) and compares the keys that each workload reads
with the exact set below. A key that a workload gets and that this file does not expect fails
the test, and so does an expected key that is missing. A change to a list in values.yaml must
therefore change this file too, so a reviewer sees it.

It also checks that the render fails when an operator's extraEnv reads a key that is not on the
list, or when envFrom pulls the whole platform Secret, and that secretAccess.enforce: false
turns that check off.

Run: uv run hosting/kubernetes/helm/tests/test_secret_lists.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import yaml

CHART_DIR = Path(__file__).resolve().parents[1]
VALUES = CHART_DIR / "tests" / "values" / "all-secrets.yaml"

# The keys of the legacy flat maps that tests/values/all-secrets.yaml sets.
LEGACY_OAUTH = {"OKTA_OAUTH_CLIENT_SECRET"}

# Exact platform Secret keys per workload, keyed by the app.kubernetes.io/component label.
EXPECTED: dict[str, set[str]] = {
    "api": {
        "AGENTA_AI_SERVICES_API_KEY",
        "AGENTA_AI_SERVICES_REFINE_PROMPT_KEY",
        "AGENTA_AUTH_KEY",
        "AGENTA_CRYPT_KEY",
        "AGENTA_RUNNER_TOKEN",
        "AGENTA_SERVICES_INTERNAL_KEY",
        "AGENTA_STORE_ACCESS_KEY",
        "AGENTA_STORE_JWT_PRIVATE_KEY",
        "AGENTA_STORE_SECRET_KEY",
        "AGENTA_STORE_SIGNING_KEY",
        "ANTHROPIC_API_KEY",
        "CLOUDFLARE_TURNSTILE_SECRET_KEY",
        "COMPOSIO_API_KEY",
        "DAYTONA_API_KEY",
        "GITHUB_OAUTH_CLIENT_ID",
        "GITHUB_OAUTH_CLIENT_SECRET",
        "GOOGLE_OAUTH_CLIENT_ID",
        "GOOGLE_OAUTH_CLIENT_SECRET",
        "GROQ_API_KEY",
        "LOOPS_API_KEY",
        "OPENAI_API_KEY",
        "POSTGRES_PASSWORD",
        "REDIS_DURABLE_PASSWORD",
        "REDIS_VOLATILE_PASSWORD",
        "SENDGRID_API_KEY",
        "SMTP_PASSWORD",
        "SUPERTOKENS_API_KEY",
    }
    | LEGACY_OAUTH,
    "worker-streams": {
        "AGENTA_AUTH_KEY",
        "AGENTA_CRYPT_KEY",
        "AGENTA_STORE_ACCESS_KEY",
        "AGENTA_STORE_JWT_PRIVATE_KEY",
        "AGENTA_STORE_SECRET_KEY",
        "AGENTA_STORE_SIGNING_KEY",
        "POSTGRES_PASSWORD",
        "REDIS_DURABLE_PASSWORD",
        "REDIS_VOLATILE_PASSWORD",
        "SENDGRID_API_KEY",
        "SMTP_PASSWORD",
    },
    "worker-queues": {
        "AGENTA_AUTH_KEY",
        "AGENTA_CRYPT_KEY",
        "AGENTA_STORE_ACCESS_KEY",
        "AGENTA_STORE_JWT_PRIVATE_KEY",
        "AGENTA_STORE_SECRET_KEY",
        "AGENTA_STORE_SIGNING_KEY",
        "POSTGRES_PASSWORD",
        "REDIS_DURABLE_PASSWORD",
        "REDIS_VOLATILE_PASSWORD",
        "SENDGRID_API_KEY",
        "SMTP_PASSWORD",
    },
    "cron": {"AGENTA_AUTH_KEY"},
    "alembic": {"AGENTA_CRYPT_KEY", "POSTGRES_PASSWORD"},
    "runner": {"AGENTA_RUNNER_TOKEN"},
    "supertokens": {"POSTGRES_PASSWORD", "SUPERTOKENS_API_KEY"},
    "redis-volatile": {"REDIS_VOLATILE_PASSWORD"},
    "redis-durable": {"REDIS_DURABLE_PASSWORD"},
    "seaweedfs": {
        "AGENTA_STORE_ACCESS_KEY",
        "AGENTA_STORE_SECRET_KEY",
        "AGENTA_STORE_SIGNING_KEY",
    },
}

EXPECTED["services"] = {
    "AGENTA_AI_SERVICES_API_KEY",
    "AGENTA_AI_SERVICES_REFINE_PROMPT_KEY",
    "AGENTA_AUTH_KEY",
    "AGENTA_CRYPT_KEY",
    "AGENTA_RUNNER_TOKEN",
    "AGENTA_SERVICES_INTERNAL_KEY",
    "AGENTA_STORE_ACCESS_KEY",
    "AGENTA_STORE_JWT_PRIVATE_KEY",
    "AGENTA_STORE_SECRET_KEY",
    "AGENTA_STORE_SIGNING_KEY",
    "ANTHROPIC_API_KEY",
    "CLOUDFLARE_TURNSTILE_SECRET_KEY",
    "COMPOSIO_API_KEY",
    "DAYTONA_API_KEY",
    "GITHUB_OAUTH_CLIENT_ID",
    "GITHUB_OAUTH_CLIENT_SECRET",
    "GOOGLE_OAUTH_CLIENT_ID",
    "GOOGLE_OAUTH_CLIENT_SECRET",
    "GROQ_API_KEY",
    "LOOPS_API_KEY",
    "OPENAI_API_KEY",
    "POSTGRES_PASSWORD",
    "REDIS_DURABLE_PASSWORD",
    "REDIS_VOLATILE_PASSWORD",
    "SENDGRID_API_KEY",
    "SMTP_PASSWORD",
    "SUPERTOKENS_API_KEY",
} | LEGACY_OAUTH

EXPECTED["web-mobile"] = {
    "AGENTA_AUTH_KEY",
    "AGENTA_CRYPT_KEY",
    "CLOUDFLARE_TURNSTILE_SECRET_KEY",
    "COMPOSIO_API_KEY",
    "SENDGRID_API_KEY",
    "SUPERTOKENS_API_KEY",
} | LEGACY_OAUTH

WORKLOAD_KINDS = {"Deployment", "StatefulSet", "Job"}


def helm_template(extra_args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["helm", "template", "secret-lists-test", str(CHART_DIR), "-f", str(VALUES), *extra_args],
        capture_output=True,
        text=True,
    )


def render(extra_args: list[str] | None = None) -> list[dict]:
    result = helm_template(extra_args or [])
    if result.returncode != 0:
        raise AssertionError(f"helm template failed:\n{result.stderr}")
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]


def platform_secret_name(docs: list[dict]) -> str:
    for doc in docs:
        if doc.get("kind") == "Secret" and "AGENTA_AUTH_KEY" in (doc.get("stringData") or {}):
            return doc["metadata"]["name"]
    raise AssertionError("no platform Secret in the rendered chart")


def keys_per_workload(docs: list[dict]) -> dict[str, set[str]]:
    """Platform Secret keys that each chart workload reads, by component label.

    Workloads from subcharts (the bundled Postgres) have no component label of ours and use
    their own Secret, so they are skipped.
    """
    secret = platform_secret_name(docs)
    out: dict[str, set[str]] = {}
    for doc in docs:
        if doc.get("kind") not in WORKLOAD_KINDS:
            continue
        component = doc["metadata"].get("labels", {}).get("app.kubernetes.io/component")
        if component not in EXPECTED:
            continue
        spec = doc["spec"]["template"]["spec"]
        keys: set[str] = set()
        for container in spec.get("containers", []) + spec.get("initContainers", []):
            for entry in container.get("env") or []:
                ref = (entry.get("valueFrom") or {}).get("secretKeyRef")
                if ref and ref.get("name") == secret:
                    keys.add(ref["key"])
            for source in container.get("envFrom") or []:
                if (source.get("secretRef") or {}).get("name") == secret:
                    keys.add("<the whole platform Secret, through envFrom>")
        out[component] = keys
    return out


def compare(rendered: dict[str, set[str]]) -> list[str]:
    failures: list[str] = []
    for component, expected in sorted(EXPECTED.items()):
        if component not in rendered:
            failures.append(f"{component}: workload not rendered")
            continue
        got = rendered[component]
        for key in sorted(got - expected):
            failures.append(f"{component} gets {key}, which is not on its list")
        for key in sorted(expected - got):
            failures.append(f"{component} does not get {key}, which its list expects")
    return failures


def render_must_fail(extra_args: list[str], expected_text: str, label: str) -> list[str]:
    result = helm_template(extra_args)
    if result.returncode == 0:
        return [f"{label}: the render passed, but it must fail"]
    if expected_text not in result.stderr:
        return [f"{label}: the render failed for another reason:\n{result.stderr.strip()}"]
    return []


def collect_failures() -> list[str]:
    failures = compare(keys_per_workload(render()))

    # extraEnv that reads an unlisted platform Secret key fails the render.
    failures += render_must_fail(
        [
            "--set",
            "cron.extraEnv[0].name=AGENTA_CRYPT_KEY",
            "--set",
            "cron.extraEnv[0].valueFrom.secretKeyRef.name=secret-lists-test-agenta",
            "--set",
            "cron.extraEnv[0].valueFrom.secretKeyRef.key=AGENTA_CRYPT_KEY",
        ],
        "cron.extraEnv reads AGENTA_CRYPT_KEY",
        "unlisted key in extraEnv",
    )

    # envFrom with the whole platform Secret fails the render.
    env_from = ["--set", "webMobile.envFrom[0].secretRef.name=secret-lists-test-agenta"]
    failures += render_must_fail(
        env_from, "webMobile.envFrom pulls the whole platform Secret", "envFrom of the Secret"
    )

    # The switch for one release: enforce false lets both through.
    relaxed = env_from + ["--set", "secretAccess.enforce=false"]
    result = helm_template(relaxed)
    if result.returncode != 0:
        failures.append(f"secretAccess.enforce=false still fails:\n{result.stderr.strip()}")

    # A workload without a list fails the render, so a new workload cannot skip the rule.
    failures += render_must_fail(
        ["--set", "secretAccess.keys.cron=null"],
        "secretAccess.keys.cron is missing",
        "workload without a list",
    )
    return failures


def failure_report(failures: list[str]) -> str:
    return "secret lists do not hold:\n" + "\n".join(f"  - {f}" for f in failures)


def test_secret_lists() -> None:
    """pytest entry point. The failures name environment variable names, never values."""
    failures = collect_failures()
    assert not failures, failure_report(failures)


if __name__ == "__main__":
    _failures = collect_failures()
    if _failures:
        raise SystemExit(failure_report(_failures))
    print("OK: each workload gets exactly the platform Secret keys on its list.")
