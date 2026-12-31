# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""The services workload gets only the settings the services program reads.

The services container must not hold the platform admin key, the key of the sign-in core,
or other platform secrets. This test checks three things:

1. Every Compose file under hosting/docker-compose: the `services` service loads no
   env_file, and its environment names are exactly SERVICES_ENV.
2. The rendered Helm chart: the services Deployment gets only names from SERVICES_ENV (plus
   the operator's own secrets.llmProviders keys), while the API keeps its keys.
3. Every environment name that the services code and the Python SDK read by a literal is in
   SERVICES_ENV, so a new setting cannot silently miss the services container.
4. Railway: the services service in the template and in configure.sh gets only names from
   SERVICES_ENV and RAILWAY_EXTRA, configure.sh removes PLATFORM_SECRETS from a project
   that had them on a path that CONFIGURE_SKIP_UNSETS does not skip, and a preview clone
   gives services no CI key and removes PLATFORM_SECRETS from it. The two removal helpers
   run in bash with the Railway calls replaced by stubs: they stop when a name stays, when
   the read-back fails, and with CONFIGURE_SKIP_UNSETS=true.

Run: uv run hosting/kubernetes/helm/tests/test_services_env.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import ast
import json
import subprocess
import tempfile
from pathlib import Path

import yaml

CHART_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = CHART_DIR.parents[2]
COMPOSE_DIR = REPO_ROOT / "hosting" / "docker-compose"
RAILWAY_DIR = REPO_ROOT / "hosting" / "railway" / "oss"

# Keep in step with the `services` environment in every Compose file.
SERVICES_ENV = set(
    """
    AGENTA_SERVICES_INTERNAL_KEY SCRIPT_NAME DOCKER_NETWORK_MODE
    AGENTA_RUNNER_INTERNAL_URL AGENTA_API_INTERNAL_URL AGENTA_RUNNER_TOKEN
    AGENTA_LICENSE AGENTA_HOST AGENTA_API_URL
    AGENTA_SCOPE_TYPE AGENTA_SCOPE_ID AGENTA_REGION AGENTA_RUNTIME_PREFIX
    AGENTA_SERVICES_PATH_PREFIX AGENTA_SERVICES_ALLOWED_ORIGINS AGENTA_USE_CORS
    AGENTA_SERVICES_MIDDLEWARE_AUTH_ENABLED AGENTA_SERVICES_MIDDLEWARE_CACHING_ENABLED
    AGENTA_SERVICES_FORWARD_USER_RUNS
    AGENTA_SERVICE_MIDDLEWARE_AUTH_ENABLED AGENTA_SERVICE_MIDDLEWARE_CACHE_ENABLED
    AGENTA_MIDDLEWARE_CACHE_CAPACITY AGENTA_MIDDLEWARE_CACHE_TTL
    AGENTA_SERVICES_ENV_PROVIDER_KEYS_ENABLED
    AGENTA_SERVICES_CODE_SANDBOX_RUNNER AGENTA_SERVICES_SANDBOX_RUNNER
    AGENTA_SERVICES_CODE_SANDBOX_TIMEOUT AGENTA_SERVICES_CODE_SANDBOX_WAIT_TIMEOUT
    AGENTA_UNSANDBOXED_CODE_ALLOWED
    AGENTA_INSECURE_EGRESS_ALLOWED AGENTA_SERVICES_HOOK_ALLOW_INSECURE
    AGENTA_WEBHOOKS_ALLOW_INSECURE AGENTA_WEBHOOK_ALLOW_INSECURE
    AGENTA_CUSTOM_PROVIDER_ALLOW_INSECURE
    AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER
    AGENTA_RUNNER_TIMEOUT_SECONDS AGENTA_RUNNER_DIR AGENTA_AGENT_TEMPLATE_DIR
    AGENTA_AGENT_CONTENT_CAPTURE_ENABLED AGENTA_AGENT_ENABLE_PLATFORM_HANDLERS
    AGENTA_AGENT_SESSION_CONTEXT_TIMEOUT AGENTA_AGENT_SSE_KEEPALIVE_SECONDS
    AGENTA_AGENT_TOOLS_TIMEOUT
    AGENTA_LOG_FORMAT AGENTA_LOG_CONSOLE_ENABLED AGENTA_LOG_CONSOLE_LEVEL GOOGLE_CLOUD_PROJECT
    AGENTA_OTLP_ASYNC_EXPORT AGENTA_SERVER_TRACING_ENDPOINT AGENTA_SERVER_TRACING_SAMPLE_RATIO
    OTEL_SERVICE_NAME
    AGENTA_REDACTION_MODE AGENTA_REDACTED_PREFIXES AGENTA_REDACTED_SUFFIXES
    AGENTA_REDACTED_BLOCKLIST AGENTA_REDACTED_ALLOWLIST
    AGENTA_SDK_ERRORS_INCLUDE_STACKTRACE AGENTA_LITELLM_MOCK
    DAYTONA_API_KEY DAYTONA_API_URL DAYTONA_TARGET DAYTONA_SNAPSHOT DAYTONA_SNAPSHOT_CODE
    OPENAI_API_KEY ANTHROPIC_API_KEY GEMINI_API_KEY MISTRAL_API_KEY MISTRALAI_API_KEY
    COHERE_API_KEY ANYSCALE_API_KEY DEEPINFRA_API_KEY ALEPHALPHA_API_KEY GROQ_API_KEY
    MINIMAX_API_KEY PERPLEXITYAI_API_KEY TOGETHERAI_API_KEY TOGETHER_API_KEY TOGETHER_AI_API_KEY
    OPENROUTER_API_KEY XAI_API_KEY AZURE_API_KEY AZURE_OPENAI_API_KEY AZURE_AI_API_KEY
    AZURE_AD_TOKEN AZURE_OPENAI_AD_TOKEN VERTEXAI_CREDENTIALS VERTEX_CREDENTIALS
    AZURE_API_BASE AZURE_API_VERSION AZURE_API_TYPE AZURE_AI_API_BASE AZURE_AI_API_VERSION
    GOOGLE_APPLICATION_CREDENTIALS AWS_BEARER_TOKEN_BEDROCK BEDROCK_MANTLE_API_KEY
    AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_SECURITY_TOKEN
    AWS_SESSION_NAME AWS_ROLE_NAME AWS_ROLE_ARN AWS_PROFILE AWS_PROFILE_NAME
    AWS_WEB_IDENTITY_TOKEN AWS_WEB_IDENTITY_TOKEN_FILE AWS_STS_ENDPOINT AWS_EXTERNAL_ID
    AWS_CONTAINER_CREDENTIALS_FULL_URI AWS_CONTAINER_CREDENTIALS_RELATIVE_URI
    AWS_CONTAINER_AUTHORIZATION_TOKEN AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE
    AWS_SHARED_CREDENTIALS_FILE AWS_CONFIG_FILE AWS_REGION AWS_DEFAULT_REGION AWS_REGION_NAME
    HTTP_PROXY HTTPS_PROXY NO_PROXY http_proxy https_proxy no_proxy
    SSL_CERT_FILE SSL_CERT_DIR REQUESTS_CA_BUNDLE
    """.split()
)

# Never on the services container, whatever else changes.
FORBIDDEN = {"AGENTA_AUTH_KEY", "SUPERTOKENS_API_KEY", "API_KEYS"}

# Platform secrets the services program does not read.
PLATFORM_SECRETS = FORBIDDEN | {
    "AGENTA_CRYPT_KEY",
    "POSTGRES_URI_CORE",
    "POSTGRES_URI_TRACING",
    "POSTGRES_URI_SUPERTOKENS",
    "AGENTA_STORE_ACCESS_KEY",
    "AGENTA_STORE_SECRET_KEY",
    "AGENTA_STORE_SIGNING_KEY",
}

# Railway also gives services its public URLs and the port it listens on.
RAILWAY_EXTRA = {"AGENTA_WEB_URL", "AGENTA_SERVICES_URL", "PORT"}

# Read by the SDK for a client app's own static key, and not passed to services on purpose:
# services uses the credential of each request. USE_LITELLM_PROXY is read only to refuse
# litellm's proxy mode.
NOT_PASSED = {"AGENTA_API_KEY", "AGENTA_CREDENTIALS", "USE_LITELLM_PROXY"}

# The dev files run uvicorn, which does not read SCRIPT_NAME.
OPTIONAL_IN_COMPOSE = {"SCRIPT_NAME"}

# Code that runs in the services container.
SERVICES_CODE = [
    REPO_ROOT / "services" / "entrypoints",
    REPO_ROOT / "services" / "oss" / "src",
    REPO_ROOT / "sdks" / "python" / "agenta",
]

HELM_ARGS = [
    "--set", "agenta.webUrl=https://agenta.example.com",
    "--set", "agenta.apiUrl=https://agenta.example.com/api",
    "--set", "agenta.servicesUrl=https://agenta.example.com/services",
    "--set", "agenta.authKey=test-auth-key",
    "--set", "agenta.adminKey=test-admin-key-0123456789abcdef0123",  # gitleaks:allow
    "--set", "agenta.maintenanceKey=test-maintenance-key-0123456789abcdef",  # gitleaks:allow
    "--set", "agenta.secretTokenKey=test-secret-token-key-0123456789abcdef",  # gitleaks:allow
    "--set", "supertokens.apiKey=test-only-supertokens-core-key-0000",  # gitleaks:allow
    "--set", "agenta.cryptKey=test-crypt-key",
    "--set", "agenta.servicesInternalKey=test-services-internal-key",
    "--set", "agenta.runnerToken=test-runner-token",
    "--set", "postgres.password=test-postgres-password",
    "--set", "agentRunner.enabled=true",
    # Turn on every optional secret commonEnv can render, so a filter gap shows.
    "--set", "redisVolatile.password=test-redis-volatile",
    "--set", "redisDurable.password=test-redis-durable",
    "--set", "store.enabled=true",
    "--set", "store.signingKey=test-store-signing-key",
    "--set", "smtp.host=smtp.example.com",
    "--set", "smtp.username=mailer",
    "--set", "loops.apiKey=test-loops",
    "--set", "sendgrid.apiKey=test-sendgrid",
    "--set", "composio.apiKey=test-composio",
    "--set", "agenta.aiServices.apiKey=test-ai-services",
    "--set", "identity.google.clientId=test-google-id",
    "--set", "identity.google.clientSecret=test-google-secret",
    "--set", "secrets.oauth.GITHUB_OAUTH_CLIENT_SECRET=test-github",
    "--set", "llm.openai=test-openai",
    "--set", "llm.anthropic=test-anthropic",
    "--set", "secrets.llmProviders.CUSTOM_PROVIDER_API_KEY=test-custom",
    "--set", "daytona.apiKey=test-daytona",
    "--set", "daytona.apiUrl=https://daytona.example.com",
]  # fmt: skip

HELM_REQUIRED = {
    "AGENTA_LICENSE",
    "AGENTA_API_URL",
    "AGENTA_SERVICES_INTERNAL_KEY",
    "AGENTA_RUNNER_INTERNAL_URL",
    "AGENTA_RUNNER_TOKEN",
    "AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS",
    "SCRIPT_NAME",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "CUSTOM_PROVIDER_API_KEY",
    "DAYTONA_API_KEY",
    "DAYTONA_API_URL",
}


def _env_names(environment) -> set[str]:
    if environment is None:
        return set()
    if isinstance(environment, dict):
        return set(environment)
    return {str(item).split("=", 1)[0] for item in environment}


def compose_failures() -> list[str]:
    failures: list[str] = []
    files = sorted(COMPOSE_DIR.glob("*/docker-compose*.yml"))
    checked = 0
    for path in files:
        doc = yaml.safe_load(path.read_text())
        service = (doc.get("services") or {}).get("services")
        if service is None:
            continue
        checked += 1
        rel = path.relative_to(REPO_ROOT)
        if "env_file" in service:
            failures.append(f"{rel}: services must not load env_file")
        names = _env_names(service.get("environment"))
        for name in sorted(names & (FORBIDDEN | NOT_PASSED)):
            failures.append(f"{rel}: services must not receive {name}")
        for name in sorted(names - SERVICES_ENV):
            failures.append(
                f"{rel}: services receives {name}, which is not in SERVICES_ENV"
            )
        for name in sorted(SERVICES_ENV - OPTIONAL_IN_COMPOSE - names):
            failures.append(f"{rel}: services is missing {name} from SERVICES_ENV")
    if checked == 0:
        failures.append(f"no Compose file with a services service under {COMPOSE_DIR}")
    return failures


def _deployment_env(docs: list[dict], component: str) -> list[dict]:
    for doc in docs:
        if doc.get("kind") != "Deployment":
            continue
        labels = doc.get("metadata", {}).get("labels", {})
        if labels.get("app.kubernetes.io/component") == component:
            return doc["spec"]["template"]["spec"]["containers"][0].get("env", [])
    raise AssertionError(f"no {component} Deployment found in the rendered chart")


def helm_failures() -> list[str]:
    result = subprocess.run(
        ["helm", "template", "services-env-test", str(CHART_DIR), *HELM_ARGS],
        capture_output=True,
        text=True,
        check=True,
    )
    docs = [doc for doc in yaml.safe_load_all(result.stdout) if doc]
    failures: list[str] = []

    services = [entry["name"] for entry in _deployment_env(docs, "services")]
    names = set(services)
    allowed = SERVICES_ENV | {"CUSTOM_PROVIDER_API_KEY"}
    for name in sorted(names & (FORBIDDEN | NOT_PASSED)):
        failures.append(f"helm services must not receive {name}")
    for name in sorted(names - allowed):
        failures.append(f"helm services receives {name}, which is not in SERVICES_ENV")
    for name in sorted(HELM_REQUIRED - names):
        failures.append(f"helm services is missing {name}")
    duplicates = sorted({n for n in services if services.count(n) > 1})
    if duplicates:
        failures.append(f"helm services sets these names twice: {duplicates}")

    # The other workloads keep the shared block.
    api = {entry["name"] for entry in _deployment_env(docs, "api")}
    for name in ("AGENTA_AUTH_KEY", "SUPERTOKENS_API_KEY", "AGENTA_CRYPT_KEY"):
        if name not in api:
            failures.append(f"helm api lost {name}")
    return failures


def _reads(path: Path) -> set[str]:
    """Names passed as a literal (or a module constant) to getenv or os.environ."""
    tree = ast.parse(path.read_text())
    consts = {
        target.id: node.value.value
        for node in tree.body
        if isinstance(node, ast.Assign)
        and isinstance(node.value, ast.Constant)
        and isinstance(node.value.value, str)
        for target in node.targets
        if isinstance(target, ast.Name)
    }

    def is_environ(node: ast.AST) -> bool:
        return (isinstance(node, ast.Name) and node.id == "environ") or (
            isinstance(node, ast.Attribute) and node.attr == "environ"
        )

    found: set[str] = set()
    for node in ast.walk(tree):
        arg = None
        if isinstance(node, ast.Call) and node.args:
            func = node.func
            if (isinstance(func, ast.Name) and func.id == "getenv") or (
                isinstance(func, ast.Attribute)
                and (
                    func.attr == "getenv"
                    or (func.attr in ("get", "pop") and is_environ(func.value))
                )
            ):
                arg = node.args[0]
        elif isinstance(node, ast.Subscript) and is_environ(node.value):
            arg = node.slice
        if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
            found.add(arg.value)
        elif isinstance(arg, ast.Name) and arg.id in consts:
            found.add(consts[arg.id])
    return found


def coverage_failures() -> list[str]:
    failures: list[str] = []
    for root in SERVICES_CODE:
        for path in sorted(root.rglob("*.py")):
            if "tests" in path.parts:
                continue
            for name in sorted(_reads(path) - SERVICES_ENV - NOT_PASSED):
                rel = path.relative_to(REPO_ROOT)
                failures.append(
                    f"{rel} reads {name}, which the services container does not receive: "
                    "add it to SERVICES_ENV and to the services environment in every "
                    "Compose file (and to agenta.servicesCommonEnv if commonEnv sets it)"
                )
    return failures


def _configure_sh_names(script: str, command: str) -> set[str]:
    """The names in the `<command> services ...` call of configure.sh."""
    lines = script.splitlines()
    for index, line in enumerate(lines):
        if line.strip().startswith(f"{command} services"):
            call = line.strip()
            while call.endswith("\\") and index + 1 < len(lines):
                index += 1
                call = call[:-1] + " " + lines[index].strip()
            words = call.split()[2:]
            return {word.strip('"').split("=", 1)[0] for word in words}
    raise AssertionError(f"no `{command} services` call in configure.sh")


def _shell_list(script: str, name: str) -> set[str]:
    """The words of a `NAME="..."` assignment in a shell script."""
    for line in script.splitlines():
        if line.startswith(f'{name}="'):
            return set(line.split("=", 1)[1].strip('"').split())
    raise AssertionError(f"no {name} assignment")


def _clone_call_failures(clone: str) -> list[str]:
    """remove_unread_vars runs once for services in main, stops the script on failure, and
    comes before every deploy."""
    lines = [line.strip() for line in clone.splitlines()]
    calls = [
        index
        for index, line in enumerate(lines)
        if line.startswith("remove_unread_vars services ")
    ]
    deploys = [
        index for index, line in enumerate(lines) if line.startswith("deploy_all ")
    ]
    if len(calls) != 1 or not lines[calls[0]].startswith(
        'remove_unread_vars services $SERVICES_REMOVED_VARS || die "'
    ):
        return [
            "railway preview clone: remove_unread_vars services must be called once "
            'as `remove_unread_vars services $SERVICES_REMOVED_VARS || die "..."`'
        ]
    if not deploys or any(index < calls[0] for index in deploys):
        return [
            "railway preview clone: remove_unread_vars services must run before deploy_all"
        ]
    return []


def railway_failures() -> list[str]:
    failures: list[str] = []
    # API_KEYS is the name only the SuperTokens core reads; no script ever set it.
    removed_required = PLATFORM_SECRETS - {"API_KEYS"}
    allowed = SERVICES_ENV | RAILWAY_EXTRA

    service = json.loads((RAILWAY_DIR / "template" / "template.json").read_text())[
        "services"
    ]["services"]
    names = set(service["variables"]) | set(service.get("optionalVariables") or [])
    for name in sorted(names & PLATFORM_SECRETS):
        failures.append(f"railway template: services must not receive {name}")
    for name in sorted(names - allowed):
        failures.append(
            f"railway template: services receives {name}, not in SERVICES_ENV"
        )

    script = (RAILWAY_DIR / "scripts" / "configure.sh").read_text()
    names = _configure_sh_names(script, "set_vars") | _configure_sh_names(
        script, "set_optional_vars"
    )
    for name in sorted(names & PLATFORM_SECRETS):
        failures.append(f"railway configure.sh: services must not receive {name}")
    for name in sorted(names - allowed):
        failures.append(
            f"railway configure.sh: services receives {name}, not in SERVICES_ENV"
        )
    for name in sorted(
        removed_required - _configure_sh_names(script, "remove_required_vars")
    ):
        failures.append(
            f"railway configure.sh: remove_required_vars services must remove {name}"
        )
    calls = [
        line.strip()
        for line in script.splitlines()
        if line.strip().startswith("remove_required_vars services")
    ]
    if len(calls) != 1 or "||" in calls[0] or "&&" in calls[0]:
        failures.append(
            "railway configure.sh: remove_required_vars services must be called once, "
            "on its own, so a failure stops the script"
        )
    helper = script[script.index("remove_required_vars() {") :]
    helper = helper[: helper.index("\n}\n")]
    if "SKIP_UNSETS" in helper:
        failures.append(
            "railway configure.sh: remove_required_vars must not be skippable"
        )

    clone = (RAILWAY_DIR / "scripts" / "preview-clone-create.sh").read_text()
    key_services = clone.split("local key_services=(")[1].split(")")[0].split()
    if "web-mobile" not in key_services or "services" in key_services:
        failures.append(
            "railway preview clone: apply_ci_keys must not give services a key"
        )
    for name in sorted(removed_required - _shell_list(clone, "SERVICES_REMOVED_VARS")):
        failures.append(f"railway preview clone: services must lose {name}")
    failures += _clone_call_failures(clone)
    return failures


def _shell_function(script: str, name: str) -> str:
    start = script.index(f"{name}() {{")
    return script[start : script.index("\n}\n", start) + 3]


# `railway_call variable delete` succeeds unless the stub is told to fail;
# `railway_call variable list -k` prints the stub's KEY=VALUE lines, or fails.
_RAILWAY_STUB = r"""
railway_call() {
    case "$2" in
        delete) [ -z "${STUB_DELETE_FAILS:-}" ] && STUB_DELETED="$STUB_DELETED $3"; return 0 ;;
        list)
            [ -n "${STUB_LIST_FAILS:-}" ] && return 1
            local line
            for line in $STUB_PRESENT; do
                case " $STUB_DELETED " in *" ${line%%=*} "*) continue ;; esac
                printf '%s\n' "$line"
            done
            # A long read-back: the check must not depend on the output size.
            local i
            for i in $(seq 1 4000); do printf 'FILLER_%s=%0128d\n' "$i" 0; done
            ;;
    esac
}
"""

# rw_graphql answers the variables query with the stub's names, and a delete by
# removing the name. STUB_DELETE_FAILS makes a delete fail, STUB_DELETE_NOOP makes it
# succeed and keep the name, and STUB_LIST_FAILS_AT=N makes the Nth read fail (the
# reads run in command substitutions, so the count lives in a file).
_GRAPHQL_STUB = r"""
clone_service_id() { echo svc-1; }
rw_graphql() {
    case "$1" in
        *variableDelete*)
            [ -n "${STUB_DELETE_FAILS:-}" ] && return 1
            [ -n "${STUB_DELETE_NOOP:-}" ] && return 0
            local name
            name="$(jq -r '.in.name' <<<"$2")"
            STUB_PRESENT="$(tr ' ' '\n' <<<"$STUB_PRESENT" | grep -vx "$name" | tr '\n' ' ')"
            ;;
        *variables*)
            local reads
            reads=$(( $(cat "$STUB_COUNT_FILE") + 1 ))
            echo "$reads" >"$STUB_COUNT_FILE"
            [ "${STUB_LIST_FAILS_AT:-0}" = "$reads" ] && return 1
            jq -nc --arg v "$STUB_PRESENT" \
                '{data: {variables: ($v | split(" ") | map(select(. != "")) | map({(.): "x"}) | add // {})}}'
            ;;
    esac
}
"""


def _run_helper(body: str, call: str, env: dict[str, str]) -> int:
    result = subprocess.run(
        ["bash", "-c", f"set -euo pipefail\n{body}\n{call}"],
        env={"PATH": "/usr/bin:/bin:/usr/local/bin", **env},
        capture_output=True,
        text=True,
        check=False,
    )
    return result.returncode


def railway_behavior_failures() -> list[str]:
    failures: list[str] = []
    configure = (RAILWAY_DIR / "scripts" / "configure.sh").read_text()
    body = (
        _RAILWAY_STUB
        + "ENV_NAME=test\nSKIP_UNSETS=true\nSTUB_DELETED=\n"
        + _shell_function(configure, "remove_required_vars")
    )
    call = "remove_required_vars services AGENTA_AUTH_KEY AGENTA_CRYPT_KEY"
    held = {"STUB_PRESENT": "AGENTA_AUTH_KEY=a AGENTA_CRYPT_KEY=b OPENAI_API_KEY=c"}
    cases = [
        ("removes both names", {**held}, 0),
        ("stops when a delete fails", {**held, "STUB_DELETE_FAILS": "1"}, 1),
        ("stops when the read-back fails", {**held, "STUB_LIST_FAILS": "1"}, 1),
    ]
    for label, env, expected in cases:
        code = _run_helper(body, call, env)
        if (code == 0) != (expected == 0):
            failures.append(
                f"railway configure.sh remove_required_vars {label}: exit {code}"
            )

    clone = (RAILWAY_DIR / "scripts" / "preview-clone-create.sh").read_text()
    body = (
        _GRAPHQL_STUB
        + "PROJECT_ID=p\nCLONE_ENV_ID=e\n"
        + _shell_function(clone, "service_vars")
        + _shell_function(clone, "service_var_names")
        + _shell_function(clone, "remove_unread_vars")
    )
    # Called as the script calls it, in an `||` list, where errexit does not apply inside
    # the function, so each failure must be returned by the helper itself.
    call = (
        'echo 0 >"$STUB_COUNT_FILE"; '
        "remove_unread_vars services AGENTA_AUTH_KEY AGENTA_CRYPT_KEY || exit 1"
    )
    with tempfile.TemporaryDirectory() as count_dir:
        failures += _clone_helper_failures(body, call, count_dir)
    return failures


def _clone_helper_failures(body: str, call: str, count_dir: str) -> list[str]:
    failures: list[str] = []
    held = {
        "STUB_PRESENT": "AGENTA_AUTH_KEY AGENTA_CRYPT_KEY OPENAI_API_KEY",
        "STUB_COUNT_FILE": str(Path(count_dir) / "reads"),
    }
    cases = [
        ("removes both names", {**held}, 0),
        ("stops when a delete fails", {**held, "STUB_DELETE_FAILS": "1"}, 1),
        ("stops when a delete keeps the name", {**held, "STUB_DELETE_NOOP": "1"}, 1),
        ("stops when the first read fails", {**held, "STUB_LIST_FAILS_AT": "1"}, 1),
        ("stops when the read-back fails", {**held, "STUB_LIST_FAILS_AT": "2"}, 1),
    ]
    for label, env, expected in cases:
        code = _run_helper(body, call, env)
        if (code == 0) != (expected == 0):
            failures.append(
                f"railway preview clone remove_unread_vars {label}: exit {code}"
            )
    return failures


def collect_failures() -> list[str]:
    return (
        compose_failures()
        + helm_failures()
        + coverage_failures()
        + railway_failures()
        + railway_behavior_failures()
    )


def failure_report(failures: list[str]) -> str:
    return "services environment check failed:\n" + "\n".join(
        f"  - {failure}" for failure in failures
    )


def test_services_env() -> None:
    failures = collect_failures()
    assert not failures, failure_report(failures)


if __name__ == "__main__":
    _failures = collect_failures()
    if _failures:
        raise SystemExit(failure_report(_failures))
    print("OK: the services container gets only the settings it reads.")
