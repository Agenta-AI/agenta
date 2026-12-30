# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6", "pytest>=8"]
# ///
"""The chart owns AGENTA_UNSANDBOXED_CODE_ALLOWED, and agenta.sandboxRequired makes it strict.

With AGENTA_UNSANDBOXED_CODE_ALLOWED=false the services container refuses the local and
restricted code runners, and the runner refuses the local provider. Unset means allowed. Only
the API can tell that an install is Agenta Cloud; the services container and the runner cannot.
So agenta.sandboxRequired: true must render "false" into every container that reads the
variable, with no way to leave one out or to override one. The chart also renders
agenta.unsandboxedCodeAllowed when it is set, refuses a per-component override, and the Compose
files pass the variable to the runner.

Run: uv run hosting/kubernetes/helm/tests/test_unsandboxed_code_allowed.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

import yaml

CHART_DIR = Path(__file__).resolve().parents[1]
REPO = Path(__file__).resolve().parents[4]
FLAG = "AGENTA_UNSANDBOXED_CODE_ALLOWED"
COMPONENTS = (
    "api",
    "services",
    "worker-queues",
    "worker-streams",
    "cron",
    "alembic",
    "runner",
)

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


def helm(extra_args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["helm", "template", "sandbox-test", str(CHART_DIR), *BASE_ARGS, *extra_args],
        capture_output=True,
        text=True,
    )


def render(extra_args: list[str]) -> list[dict]:
    result = helm(extra_args)
    if result.returncode != 0:
        raise AssertionError(f"render failed: {result.stderr}")
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]


WORKLOAD_KINDS = ("Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob")


def pod_spec(doc: dict) -> dict:
    spec = doc["spec"]
    if doc["kind"] == "CronJob":
        spec = spec["jobTemplate"]["spec"]
    return spec["template"]["spec"]


# The images that run Agenta code which reads the variable. The api image also runs the workers,
# cron and alembic. A new workload on one of these images is checked without a change here.
READER_IMAGES = ("agenta-api", "agenta-services", "agenta-runner")


def flag_values(docs: list[dict]) -> dict[str, list[str]]:
    """The values of the variable in every container of a reader image, init containers
    included. Key: kind/workload/container."""
    found: dict[str, list[str]] = {}
    for doc in docs:
        if doc.get("kind") not in WORKLOAD_KINDS:
            continue
        spec = pod_spec(doc)
        for container in [*spec.get("initContainers", []), *spec["containers"]]:
            image = container.get("image", "").rsplit("/", 1)[-1]
            if not image.startswith(READER_IMAGES):
                continue
            key = f"{doc['kind']}/{doc['metadata']['name']}/{container['name']}"
            found[key] = [
                str(entry.get("value"))
                for entry in container.get("env", [])
                if entry["name"] == FLAG
            ]
    return found


def wrong_values(found: dict[str, list[str]], expected: list[str]) -> list[str]:
    """Readers with another value, and components that are missing from the render."""
    wrong = [
        f"{key} renders {FLAG}={values}, expected {expected!r}"
        for key, values in found.items()
        if values != expected
    ]
    for component in COMPONENTS:
        if not any(key.endswith(f"/{component}") for key in found):
            wrong.append(f"no {component} container in the render")
    return wrong


STRICT = ["--set", "agenta.sandboxRequired=true"]
EE = ["--set", "agenta.license=ee"]
EXTRA_ENV_COMPONENTS = (
    "api",
    "services",
    "agentRunner",
    "workerQueues",
    "workerStreams",
    "cron",
    "alembic",
)


def strict_failures() -> list[str]:
    """agenta.sandboxRequired: true is the guard for Agenta Cloud."""
    failures: list[str] = []

    for label, args in (
        ("strict", STRICT),
        ("strict, license ee", [*STRICT, *EE]),
        (
            "strict, unsandboxedCodeAllowed false",
            [*STRICT, "--set", "agenta.unsandboxedCodeAllowed=false"],
        ),
    ):
        # Every container that reads the variable carries "false" once. None lacks it.
        for problem in wrong_values(flag_values(render(args)), ["false"]):
            failures.append(f"{label}: {problem}")

    refused = {
        "strict with unsandboxedCodeAllowed true": [
            *STRICT,
            "--set",
            "agenta.unsandboxedCodeAllowed=true",
        ],
        "strict, license ee, unsandboxedCodeAllowed true": [
            *STRICT,
            *EE,
            "--set",
            "agenta.unsandboxedCodeAllowed=true",
        ],
    }
    for component in EXTRA_ENV_COMPONENTS:
        refused[f"strict with {component}.extraEnv"] = [
            *STRICT,
            "--set",
            f"{component}.extraEnv[0].name={FLAG}",
            "--set-string",
            f"{component}.extraEnv[0].value=true",
        ]
        refused[f"strict with {component}.env"] = [
            *STRICT,
            "--set-string",
            f"{component}.env.{FLAG}=true",
        ]
    for label, args in refused.items():
        result = helm(args)
        if result.returncode == 0 or "CONFIGURATION ERROR" not in result.stderr:
            failures.append(f"{label}: the chart rendered; it must refuse")

    # A string is not "on": the schema refuses it, and the template refuses it when the
    # schema check is skipped, so "True" cannot render as not strict.
    for key in ("sandboxRequired", "unsandboxedCodeAllowed"):
        for extra in ([], ["--skip-schema-validation"]):
            result = helm(["--set-string", f"agenta.{key}=True", *extra])
            # With the schema check skipped, the refusal must be the template's own.
            wanted = "must be true or false" if extra else ""
            if result.returncode == 0 or wanted not in result.stderr:
                failures.append(
                    f"agenta.{key}='True' (a string) rendered with {extra or 'the schema'}"
                )
    return failures


def collect_failures() -> list[str]:
    failures: list[str] = strict_failures()

    for args, expected in (
        ([], []),
        (EE, []),
        (["--set", "agenta.unsandboxedCodeAllowed=true"], ["true"]),
        (["--set", "agenta.unsandboxedCodeAllowed=false"], ["false"]),
        ([*EE, "--set", "agenta.unsandboxedCodeAllowed=true"], ["true"]),
    ):
        for problem in wrong_values(flag_values(render(args)), expected):
            failures.append(f"{args or 'default'}: {problem}")

    refused = {
        "api.extraEnv": [
            "--set",
            f"api.extraEnv[0].name={FLAG}",
            "--set-string",
            "api.extraEnv[0].value=true",
        ],
        "services.env": ["--set-string", f"services.env.{FLAG}=true"],
        "services.extraEnv": [
            "--set",
            f"services.extraEnv[0].name={FLAG}",
            "--set-string",
            "services.extraEnv[0].value=true",
        ],
        "agentRunner.extraEnv": [
            "--set",
            f"agentRunner.extraEnv[0].name={FLAG}",
            "--set-string",
            "agentRunner.extraEnv[0].value=true",
        ],
        "agentRunner.env": ["--set-string", f"agentRunner.env.{FLAG}=true"],
    }
    for label, args in refused.items():
        result = helm(args)
        if result.returncode == 0 or "CONFIGURATION ERROR" not in result.stderr:
            failures.append(f"{label}: the chart rendered; it must refuse")

    # The examples leave both keys out: a copied example keeps the default (allowed), and it is
    # not strict.
    for example in (
        "hosting/kubernetes/oss/values.oss.example.yaml",
        "hosting/kubernetes/ee/values.ee.example.yaml",
    ):
        agenta = yaml.safe_load((REPO / example).read_text())["agenta"]
        for key in ("unsandboxedCodeAllowed", "sandboxRequired"):
            if key in agenta:
                failures.append(
                    f"{example}: agenta.{key} is set; the example leaves it out"
                )

    compose = sorted((REPO / "hosting/docker-compose").glob("*/docker-compose*.yml"))
    with_runner = 0
    for path in compose:
        services = (yaml.safe_load(path.read_text()) or {}).get("services") or {}
        runner = services.get("runner")
        if runner is None:
            continue
        with_runner += 1
        environment = runner.get("environment") or {}
        if environment.get(FLAG) != f"${{{FLAG}:-}}":
            failures.append(
                f"{path.name}: the runner does not get {FLAG} from the env file"
            )
    if with_runner < 7:
        failures.append(f"found {with_runner} Compose files with a runner, expected 7")

    # The Railway apply script deletes a variable that the template does not list. The API and the
    # queue worker check the same selectors as the services container and the runner, and the web
    # app offers the enabled providers for a new agent, so they must keep them too.
    railway = json.loads(
        (REPO / "hosting/railway/oss/template/template.json").read_text()
    )["services"]
    selectors = (
        "AGENTA_SERVICES_CODE_SANDBOX_RUNNER",
        "AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS",
        "AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER",
    )
    script = (REPO / "hosting/railway/oss/scripts/configure.sh").read_text()
    script = script.replace("\\\n", " ")
    for component, names in (
        ("api", (FLAG, *selectors)),
        ("worker-queues", (FLAG, *selectors)),
        (
            "services",
            (FLAG, *selectors, "DAYTONA_API_KEY", "DAYTONA_SNAPSHOT"),
        ),
        ("runner", (FLAG, *selectors[1:])),
        ("web-mobile", (selectors[1],)),
    ):
        service = railway[component]
        kept = {*service["variables"], *service.get("optionalVariables", [])}
        for name in names:
            if name not in kept:
                failures.append(f"railway template: {component} does not keep {name}")
            passed = any(
                re.match(rf"\s*set_(optional_)?vars {component}\s", line)
                and re.search(rf"[\s\"]{name}=", line)
                for line in script.splitlines()
            )
            if not passed:
                failures.append(
                    f"railway configure.sh: {component} does not get {name}"
                )

    # Every service gets the same providers as the runner, also when the shell exports none.
    for name in selectors[1:]:
        if f"${{{name}:-}}" in script:
            failures.append(f"railway configure.sh: {name} has two different defaults")
    helper = script[script.index("require_enabled_default_provider() {") :]
    helper = helper[: helper.index("\n}\n") + 3]
    for enabled, default, accepted in (
        ("", "", True),
        ("daytona", "daytona", True),
        ("Daytona", "inprocess", True),
        ("local, daytona", "daytona", True),
        ("daytona", "", False),
        ("", "daytona", False),
    ):
        result = subprocess.run(
            ["bash", "-c", helper + "require_enabled_default_provider"],
            env={**os.environ, selectors[1]: enabled, selectors[2]: default},
            capture_output=True,
        )
        if (result.returncode == 0) != accepted:
            failures.append(
                f"railway configure.sh: enabled {enabled!r} with default {default!r} "
                f"must be {'accepted' if accepted else 'refused'}"
            )

    # The env examples document the setting and do not set it.
    for path in sorted((REPO / "hosting/docker-compose").glob("*/env.*.example")):
        lines = [line.strip() for line in path.read_text().splitlines()]
        if lines.count(f"# {FLAG}=false") != 1:
            failures.append(f"{path.name}: expected one commented {FLAG}=false line")
        if any(line.startswith(f"{FLAG}=") for line in lines):
            failures.append(f"{path.name}: the example must not set {FLAG}")

    return failures


def test_unsandboxed_code_is_one_chart_owned_value() -> None:
    failures = collect_failures()
    assert not failures, "\n".join(failures)


if __name__ == "__main__":
    _failures = collect_failures()
    if _failures:
        raise SystemExit("\n".join(_failures))
    print(
        "OK: the chart owns the setting, and agenta.sandboxRequired renders false everywhere."
    )
