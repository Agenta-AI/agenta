# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Each Compose container reads only the platform Secret keys on its workload's list.

The key lists in hosting/kubernetes/helm/values.yaml (secretAccess.keys) are the one source for
the chart and for Compose. This test parses every compose file under hosting/docker-compose and
fails when:
- a container's environment reads a platform Secret key that is not on its workload's list, by
  its own name (a name without a value) or through ${...} in a value;
- a container gets a connection string (POSTGRES_URI_*, POSTGRESQL_CONNECTION_URI, REDIS_URI*)
  and its list does not have the password key of that string;
- a container loads the env file whole with env_file;
- a compose service has no row in WORKLOADS, so a new container cannot skip the rule;
- a container that calls the runner or the services container has no default address for it;
- the api container does not get a setting that api/oss/src/utils/env.py reads, apart from the
  model provider keys, which only services gets, and the former crypt key;
- a container gets the former crypt key, which only one run of a command may have;
- API code reads a model provider key;
- the web-mobile container does not get a setting that web/entrypoint.sh reads.

Run: uv run hosting/kubernetes/helm/tests/test_compose_secret_lists.py
"""

from __future__ import annotations

import re
import sys
import tempfile
from pathlib import Path

import yaml

TESTS_DIR = Path(__file__).resolve().parent
CHART_DIR = TESTS_DIR.parent
REPO = CHART_DIR.parents[2]
COMPOSE_DIR = REPO / "hosting" / "docker-compose"
ENV_PY = REPO / "api" / "oss" / "src" / "utils" / "env.py"
WEB_ENTRYPOINT = REPO / "web" / "entrypoint.sh"

sys.path.insert(0, str(TESTS_DIR))
from test_secret_lists import EXPECTED, PROVIDER_KEYS  # noqa: E402

# An operator gives this key to one run of entrypoints/secret_data_keys.py. No list has it, so
# no service may get it.
COMMAND_ONLY = {"AGENTA_CRYPT_KEY_FORMER"}
# The keys of the platform Secret: every key templates/secrets.yaml writes, plus the runner's
# Daytona key, which Compose reads from the env file.
KEYS = (
    set(
        re.findall(
            r"^\s+([A-Z][A-Z0-9_]+):",
            (CHART_DIR / "templates" / "secrets.yaml").read_text(),
            re.M,
        )
    )
    | {"AGENTA_RUNNER_DAYTONA_API_KEY"}
    | COMMAND_ONLY
)
# Sign-in secrets that the chart takes from the secrets.oauth map. Compose reads them from the
# env file, so a list stands for them when it has "secrets.oauth".
OAUTH_MAP = re.compile(r"_OAUTH_CLIENT_SECRET$")
# Connection strings, by the password key they hold.
CONNECTION_STRINGS = {
    # The legacy name the EE migration utilities still read.
    "POSTGRES_URI": "POSTGRES_PASSWORD",
    "POSTGRES_URI_CORE": "POSTGRES_PASSWORD",
    "POSTGRES_URI_TRACING": "POSTGRES_PASSWORD",
    "POSTGRES_URI_SUPERTOKENS": "POSTGRES_PASSWORD",
    "POSTGRESQL_CONNECTION_URI": "POSTGRES_PASSWORD",
    "REDIS_URI": "REDIS_VOLATILE_PASSWORD",
    "REDIS_URI_VOLATILE": "REDIS_VOLATILE_PASSWORD",
    "REDIS_URI_DURABLE": "REDIS_DURABLE_PASSWORD",
}

LISTS = yaml.safe_load((CHART_DIR / "values.yaml").read_text())["secretAccess"]["keys"]

# Compose service name -> the keys it may read. A chart workload uses its list in values.yaml.
# The data stores have no list; they use the fixed sets that test_secret_lists.py pins for the
# chart. A container outside the chart reads no platform Secret key unless named here.
WORKLOADS: dict[str, set[str]] = {
    ".api": set(),
    ".services": set(),
    ".runner": set(),
    "api": set(LISTS["api"]),
    "worker-streams": set(LISTS["workerStreams"]),
    "worker-queues": set(LISTS["workerQueues"]),
    "cron": set(LISTS["cron"]),
    "alembic": set(LISTS["alembic"]),
    "services": set(LISTS["services"]),
    "web-mobile": set(LISTS["webMobile"]),
    # Compose gives the runner its Daytona key from the env file, the case that values.yaml
    # describes for a Daytona key in the platform Secret.
    "runner": set(LISTS["agentRunner"]) | {"AGENTA_RUNNER_DAYTONA_API_KEY"},
    "supertokens": set(LISTS["supertokens"]),
    "postgres": {"POSTGRES_PASSWORD"},
    "redis-volatile": EXPECTED["redis-volatile"],
    "redis-durable": EXPECTED["redis-durable"],
    "seaweedfs": EXPECTED["seaweedfs"],
    # The Composio trigger listener of the dev stacks.
    "composio": {"COMPOSIO_API_KEY"},
    "traefik": set(),
    "nginx": set(),
    "stripe": set(),
    "ngrok-mounts": set(),
    "ngrok-ingress": set(),
    "mock-llm-gateway": set(),
    "mock-mcp-gateway": set(),
    "otel-collector": set(),
}
# Names a container must pass on from the env file. SuperTokens reads its own API key setting.
REQUIRED_NAMES = {"supertokens": {"API_KEYS"}, "cron": {"AGENTA_HEARTBEAT_FILE"}}
# The cron jobs read three settings. DOCKER_NETWORK_MODE is a setting of the Compose files.
CRON_NAMES = {
    "AGENTA_API_PRIVATE_URL",
    "AGENTA_HEARTBEAT_FILE",
    "AGENTA_MAINTENANCE_KEY",
    "DOCKER_NETWORK_MODE",
}
# Quoted names in env.py that are not settings from the env file: log level words, two names
# that the platform sets, two settings of test stacks, and the removed key that the API refuses.
NOT_FROM_ENV_FILE = {"INFO", "TRACE", "WARNING", "KUBERNETES_SERVICE_HOST", "CI"} | {
    "AGENTA_TEST_STACK_ENABLED",
    "AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED",
    "AGENTA_AUTH_KEY",
}

# Top-level Compose features that can carry a value into a container and that this check does
# not read.
UNCHECKED_TOP_LEVEL = {"secrets", "configs", "include"}
# Service fields the check reads for the environment; every other field is checked for ${...}.
ENV_FIELDS = {"environment", "env_file", "extends"}

REF = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)|\$([A-Za-z_][A-Za-z0-9_]*)")


def environment(service: dict) -> dict[str, str | None]:
    env = service.get("environment") or {}
    if isinstance(env, dict):
        return {k: (None if v is None else str(v)) for k, v in env.items()}
    out: dict[str, str | None] = {}
    for item in env:
        name, sep, value = str(item).partition("=")
        out[name] = value if sep else None
    return out


def resolve(path: Path, name: str, seen: tuple = ()) -> dict:
    """The service with its extends chain merged: environment, env_file, and the other fields
    of each service in the chain."""
    if (path, name) in seen:
        raise ValueError(f"extends loop at {path}:{name}")
    services = yaml.safe_load(path.read_text())["services"]
    service = services[name]
    merged: dict = {"environment": {}, "env_file": None, "others": []}
    ext = service.get("extends")
    if ext:
        if isinstance(ext, str):
            ext = {"service": ext}
        base_path = (path.parent / ext["file"]).resolve() if "file" in ext else path
        base = resolve(base_path, ext["service"], seen + ((path, name),))
        merged["environment"].update(base["environment"])
        merged["env_file"] = base["env_file"]
        merged["others"] += base["others"]
    merged["environment"].update(environment(service))
    merged["others"].append({k: v for k, v in service.items() if k not in ENV_FIELDS})
    if service.get("env_file"):
        merged["env_file"] = service["env_file"]
    return merged


def reads(name: str, value: str | None) -> set[str]:
    if value is None:
        return {name}
    return {a or b for a, b in REF.findall(value)}


def allowed(key: str, keys: set[str]) -> bool:
    if key in keys:
        return True
    return bool(OAUTH_MAP.search(key)) and "secrets.oauth" in keys


def compose_files() -> list[Path]:
    return sorted(COMPOSE_DIR.glob("*/docker-compose*.yml"))


RUNNER_PRIVILEGES = {
    "cap_add": ["SYS_ADMIN"],
    "devices": ["/dev/fuse"],
    "security_opt": ["apparmor:unconfined"],
}


def exposes_env_file(source: str | None, folder: Path) -> bool:
    """A bind mount of an env file, or of a folder that holds the env files."""
    if not source or not source.startswith((".", "/", "~")):
        return False
    path = (folder / source).resolve()
    return path.name.startswith((".env", "env.")) or folder.resolve().is_relative_to(
        path
    )


def isolation_errors(name: str, fields: dict, folder: Path) -> list[str]:
    errors = []
    for field in ("pid", "ipc", "network_mode"):
        mode = fields.get(field) or ""
        if mode == "host" or mode.startswith(("service:", "container:")):
            errors.append(f"shares {field}")
    for field in ("privileged", "volumes_from"):
        if fields.get(field):
            errors.append(f"uses {field}")
    for field, approved in RUNNER_PRIVILEGES.items():
        if fields.get(field) and (name != "runner" or fields[field] != approved):
            errors.append(f"uses {field}")
    for mount in fields.get("volumes") or []:
        source = (
            mount.get("source") if isinstance(mount, dict) else mount.partition(":")[0]
        )
        if name != "traefik" and source == "/var/run/docker.sock":
            errors.append("mounts the Docker socket")
        if exposes_env_file(source, folder):
            errors.append("mounts the env file or its folder")
    return errors


def has_address_default(value: str | None) -> bool:
    # Follow nested Compose defaults with all variables unset.
    while value and (match := re.fullmatch(r"\$\{\w+:-(.*)\}", value)):
        value = match[1]
    return bool(value and value.strip() and "$" not in value)


def entrypoint_inputs() -> set[str]:
    """The names web/entrypoint.sh reads and never sets. AGENTA_LICENSE and
    AGENTA_MCP_GATEWAY_ENABLED are inputs too, but the script also sets them. So are
    SUPERTOKENS_URI_CORE and SUPERTOKENS_CONNECTION_URI, which are left out: the script only
    copies one to the other and no web code reads them."""
    text = re.sub(r"^\s*#.*$", "", WEB_ENTRYPOINT.read_text(), flags=re.M)
    names = {a or b for a, b in REF.findall(text)}
    set_by_script = set(re.findall(r"\b([A-Z][A-Z0-9_]+)=", text))
    return (names - set_by_script) | {"AGENTA_LICENSE", "AGENTA_MCP_GATEWAY_ENABLED"}


def api_provider_key_readers() -> list[str]:
    """API code that reads a model provider key. env.py and core/secrets/utils.py define the
    readers; nothing may call them, because the api container gets no such key. A read inside
    a library is not seen."""
    names = "|".join(sorted(PROVIDER_KEYS))
    reader = re.compile(
        r"\benv\.llm\b|\bget_(?:system_|user_)?llm_providers_secrets\b"
        rf"|\b(?:getenv\(|environ(?:\.get\(|\[))\s*[\"'](?:{names})[\"']"
    )
    api = REPO / "api"
    return [
        f"{path.relative_to(REPO)} reads a model provider key, which api does not get"
        for folder in ("entrypoints", "oss/src", "ee/src")
        for path in sorted((api / folder).rglob("*.py"))
        if path not in (ENV_PY, api / "oss/src/core/secrets/utils.py")
        and reader.search(path.read_text())
    ]


def missing_names(rel, name: str, wanted: set[str], service: dict) -> list[str]:
    missing = sorted(wanted - set(service["environment"]))
    if not missing:
        return []
    shown = ", ".join(missing[:10])
    return [f"{rel}: {name} does not get {len(missing)} names: {shown}"]


def check_file(path: Path) -> list[str]:
    failures: list[str] = []
    rel = (
        path.name
        if not path.is_relative_to(COMPOSE_DIR)
        else path.relative_to(COMPOSE_DIR)
    )
    document = yaml.safe_load(path.read_text())
    for top in sorted(UNCHECKED_TOP_LEVEL & set(document)):
        failures.append(f"{rel}: uses top-level {top}, which this check does not read")
    services = document.get("services") or {}
    for name in services:
        if name not in WORKLOADS:
            failures.append(f"{rel}: {name} has no row in WORKLOADS")
            continue
        keys = WORKLOADS[name]
        service = resolve(path, name)
        for fields in service["others"]:
            failures.extend(
                f"{rel}: {name} {error}"
                for error in isolation_errors(name, fields, path.parent)
            )
        if name in {"worker-streams", "worker-queues"} and not has_address_default(
            service["environment"].get("AGENTA_RUNNER_INTERNAL_URL")
        ):
            failures.append(f"{rel}: {name} lacks a runner address default")
        if name in {"api", "worker-streams", "worker-queues"} and not (
            has_address_default(
                service["environment"].get("AGENTA_SERVICES_INTERNAL_URL")
            )
        ):
            failures.append(f"{rel}: {name} lacks a services address default")
        if service["env_file"]:
            failures.append(f"{rel}: {name} loads the env file whole (env_file)")
        # ${...} in command, entrypoint, healthcheck, labels, build args and the other fields.
        entries = list(service["environment"].items())
        entries.append(("(other fields)", yaml.safe_dump(service["others"])))
        for var, value in entries:
            for read in reads(var, value):
                is_key = read in KEYS or bool(OAUTH_MAP.search(read))
                if is_key and not allowed(read, keys):
                    failures.append(
                        f"{rel}: {name}.{var} reads {read}, not on its list"
                    )
                password = CONNECTION_STRINGS.get(read)
                if password and password not in keys:
                    failures.append(
                        f"{rel}: {name}.{var} reads {read}, but the list lacks {password}"
                    )
        if name == "cron":
            for var, value in sorted(service["environment"].items()):
                if value != "" and var not in CRON_NAMES:
                    failures.append(
                        f"{rel}: cron gets {var}, which its jobs do not read"
                    )
        for required in sorted(
            REQUIRED_NAMES.get(name, set()) - set(service["environment"])
        ):
            failures.append(f"{rel}: {name} does not pass {required}")
        if name == "api":
            env_py = set(
                re.findall(r"[\"']([A-Z][A-Z0-9_]{2,})[\"']", ENV_PY.read_text())
            )
            failures += missing_names(
                rel,
                name,
                env_py - NOT_FROM_ENV_FILE - PROVIDER_KEYS - COMMAND_ONLY,
                service,
            )
        if name == "web-mobile":
            failures += missing_names(rel, name, entrypoint_inputs(), service)
    return failures


def self_check() -> list[str]:
    """The rule itself catches a key outside a list, a connection string and an env_file."""
    failures: list[str] = []
    helpers = {
        "services": {
            ".base": {
                "volumes": ["/var/run/docker.sock:/var/run/docker.sock"],
                "env_file": ["./.env"],
                "environment": {"COMPOSIO_API_KEY": None},
            },
            ".middle": {
                "extends": {"service": ".base"},
                "healthcheck": {"test": "check ${AGENTA_SERVICES_INTERNAL_KEY}"},
            },
        }
    }
    probe = {
        "secrets": {"s": {"file": "./s"}},
        "services": {
            ".runner": {"environment": ["AGENTA_MAINTENANCE_KEY"]},
            ".unknown": {},
            "runner": {"cap_add": ["SYS_ADMIN", "NET_ADMIN"]},
            "worker-queues": {
                "environment": ["AGENTA_RUNNER_INTERNAL_URL=${URL:-${ALT:-}}"],
                "volumes": [{"source": "/var/run/docker.sock", "target": "/socket"}],
                "privileged": True,
                "pid": "host",
            },
            "supertokens": {"environment": {"POSTGRESQL_HOST": "postgres"}},
            "alembic": {"environment": ["X=${AGENTA_CRYPT_KEY_FORMER:-}"]},
            "cron": {
                "environment": [
                    "AGENTA_CRYPT_KEY",
                    "X=${POSTGRES_URI_CORE}",
                    "Y=${UNSET:-${REDIS_URI_DURABLE:-}}",
                    "Z=prefix-$AGENTA_STORE_SECRET_KEY",
                    "V=${POSTGRES_URI}",
                    "STRIPE_API_KEY",
                ],
                "volumes": ["./.env.oss.gh:/tmp/all-env:ro"],
            },
            "worker-streams": {
                "extends": {"file": "helpers.yml", "service": ".middle"}
            },
            "postgres": {
                "command": "run --key ${AGENTA_MAINTENANCE_KEY}",
                "volumes": [{"source": "..", "target": "/hosting"}],
            },
            "api": {"environment": ["OPENAI_API_KEY", "AGENTA_CRYPT_KEY_FORMER"]},
            "web-mobile": {
                "env_file": ["./.env"],
                "environment": ["AGENTA_CRYPT_KEY", "SENDGRID_API_KEY"],
            },
        },
    }
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "docker-compose.yml"
        (path.parent / "helpers.yml").write_text(yaml.safe_dump(helpers))
        path.write_text(yaml.safe_dump(probe))
        found = "\n".join(check_file(path))
    for expected in (
        "cron.AGENTA_CRYPT_KEY reads AGENTA_CRYPT_KEY, not on its list",
        "cron.X reads POSTGRES_URI_CORE, but the list lacks POSTGRES_PASSWORD",
        "cron.Y reads REDIS_URI_DURABLE, but the list lacks REDIS_DURABLE_PASSWORD",
        "cron.Z reads AGENTA_STORE_SECRET_KEY, not on its list",
        "cron.V reads POSTGRES_URI, but the list lacks POSTGRES_PASSWORD",
        "cron gets STRIPE_API_KEY, which its jobs do not read",
        ".runner.AGENTA_MAINTENANCE_KEY reads AGENTA_MAINTENANCE_KEY",
        ".unknown has no row",
        "cron mounts the env file or its folder",
        "postgres mounts the env file or its folder",
        "runner uses cap_add",
        "worker-queues uses privileged",
        "worker-queues shares pid",
        "worker-queues mounts the Docker socket",
        "worker-streams mounts the Docker socket",
        "worker-streams lacks a runner address default",
        "worker-queues lacks a runner address default",
        "api lacks a services address default",
        "worker-streams lacks a services address default",
        "worker-queues lacks a services address default",
        "worker-streams loads the env file whole",
        "worker-streams.COMPOSIO_API_KEY reads COMPOSIO_API_KEY",
        "postgres.(other fields) reads AGENTA_MAINTENANCE_KEY, not on its list",
        "worker-streams.(other fields) reads AGENTA_SERVICES_INTERNAL_KEY, not on its list",
        "supertokens does not pass API_KEYS",
        "api.OPENAI_API_KEY reads OPENAI_API_KEY, not on its list",
        "api.AGENTA_CRYPT_KEY_FORMER reads AGENTA_CRYPT_KEY_FORMER, not on its list",
        "alembic.X reads AGENTA_CRYPT_KEY_FORMER, not on its list",
        "web-mobile loads the env file whole",
        "web-mobile.AGENTA_CRYPT_KEY reads AGENTA_CRYPT_KEY, not on its list",
        "uses top-level secrets",
    ):
        if expected not in found:
            failures.append(f"the check misses: {expected}")
    return failures


def collect_failures() -> list[str]:
    files = compose_files()
    failures = [] if files else [f"no compose files under {COMPOSE_DIR}"]
    for path in files:
        failures += check_file(path)
    return failures + api_provider_key_readers() + self_check()


def failure_report(failures: list[str]) -> str:
    return "compose secret lists do not hold:\n" + "\n".join(
        f"  - {f}" for f in failures
    )


def test_compose_secret_lists() -> None:
    failures = collect_failures()
    assert not failures, failure_report(failures)


if __name__ == "__main__":
    _failures = collect_failures()
    if _failures:
        raise SystemExit(failure_report(_failures))
    print("OK: each Compose container reads only the platform Secret keys on its list.")
