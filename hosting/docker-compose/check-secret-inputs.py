"""Check the selected env file and final Compose model without printing values."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys


def config(command, **kwargs):
    # Compose diagnostics can contain interpolated strings or malformed file lines.
    result = subprocess.run(
        [*command, "config", "--format", "json"], capture_output=True, **kwargs
    )
    if result.returncode:
        sys.exit("Cannot resolve Compose configuration")
    return json.loads(result.stdout)["services"]


def selected_inputs(path):
    # Read the API secret list, excluding settings already interpolated explicitly
    # before the move from env_file. Let Compose handle quotes and interpolation.
    source = Path(__file__).with_name("api-environment.yml").read_text()
    block = source.split("    .api-environment:", 1)[1].split("    .worker-", 1)[0]
    names = set(re.findall(r"^ +- ([A-Z0-9_]+)$", block, re.M))
    names -= {
        "AGENTA_RUNNER_TOKEN",
        "AGENTA_SERVICES_INTERNAL_KEY",
        "AGENTA_STORE_ACCESS_KEY",
        "AGENTA_STORE_SECRET_KEY",
        "AGENTA_STORE_SIGNING_KEY",
    }
    names.update({"CLOUDFLARE_TURNSTILE_SITE_KEY", "POSTGRESQL_CONNECTION_URI"})
    probe = {"services": {"probe": {"image": "scratch", "environment": sorted(names)}}}
    data = config(
        ["docker", "compose", "--env-file", path, "-f", "-"],
        input=json.dumps(probe).encode(),
        env={k: v for k, v in os.environ.items() if k not in names},
    )["probe"]["environment"]
    errors = {k for k in names if k in os.environ and os.environ[k] != data.get(k)}
    for key in ("AGENTA_AUTH_KEY", "AGENTA_CRYPT_KEY"):
        if not data.get(key):
            errors.add(key)
    if not re.fullmatch(r"[A-Za-z0-9=-]{20,}", data.get("SUPERTOKENS_API_KEY") or ""):
        errors.add("SUPERTOKENS_API_KEY")
    if bool(data.get("CLOUDFLARE_TURNSTILE_SECRET_KEY")) != bool(
        data.get("CLOUDFLARE_TURNSTILE_SITE_KEY")
    ):
        errors.update(
            {"CLOUDFLARE_TURNSTILE_SITE_KEY", "CLOUDFLARE_TURNSTILE_SECRET_KEY"}
        )
    if errors:
        sys.exit(
            "Missing or conflicting selected-file inputs: " + ", ".join(sorted(errors))
        )
    return data


def check(path, web_mode, command):
    selected = selected_inputs(path)
    services = config(command)
    errors = set()

    def require(service, name, expected):
        value = services.get(service, {}).get("environment", {}).get(name)
        if not value or value != expected:
            errors.add(f"{service}.{name}")

    backend = ("api", "worker-streams", "worker-queues")
    for service in (*backend, "cron"):
        require(service, "AGENTA_AUTH_KEY", selected["AGENTA_AUTH_KEY"])
    for service in (*backend, "alembic"):
        require(service, "AGENTA_CRYPT_KEY", selected["AGENTA_CRYPT_KEY"])
        for name in (
            "POSTGRES_URI",
            "POSTGRES_URI_CORE",
            "POSTGRES_URI_TRACING",
            "POSTGRES_PASSWORD",
            "REDIS_URI",
            "REDIS_URI_VOLATILE",
            "REDIS_VOLATILE_PASSWORD",
            "REDIS_URI_DURABLE",
            "REDIS_DURABLE_PASSWORD",
        ):
            if service == "alembic" and "DURABLE" in name:
                continue
            if selected.get(name):
                require(service, name, selected[name])
                if "URI" in name and ("$(" in selected[name] or "${" in selected[name]):
                    errors.add(f"{service}.{name}")
    core_uri = selected.get("POSTGRES_URI_SUPERTOKENS") or selected.get(
        "POSTGRESQL_CONNECTION_URI"
    )
    if core_uri:
        require("supertokens", "POSTGRESQL_CONNECTION_URI", core_uri)
    elif selected.get("POSTGRES_PASSWORD"):
        require("supertokens", "POSTGRESQL_PASSWORD", selected["POSTGRES_PASSWORD"])
    if selected.get("POSTGRES_PASSWORD") and "postgres" in services:
        require("postgres", "POSTGRES_PASSWORD", selected["POSTGRES_PASSWORD"])
    require("api", "SUPERTOKENS_API_KEY", selected["SUPERTOKENS_API_KEY"])
    require("supertokens", "API_KEYS", selected["SUPERTOKENS_API_KEY"])
    api = services.get("api", {}).get("environment", {})
    require(
        "services",
        "AGENTA_SERVICES_INTERNAL_KEY",
        api.get("AGENTA_SERVICES_INTERNAL_KEY"),
    )
    runner = services.get("runner", {}).get("environment", {})
    for service in (*backend, "services"):
        require(service, "AGENTA_RUNNER_TOKEN", runner.get("AGENTA_RUNNER_TOKEN"))
    providers = (runner.get("AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS") or "").split(",")
    providers.append(runner.get("AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER") or "")
    if "daytona" in (p.strip() for p in providers):
        if not runner.get("AGENTA_RUNNER_DAYTONA_API_KEY"):
            errors.add("runner.AGENTA_RUNNER_DAYTONA_API_KEY")
    for name in ("CLOUDFLARE_TURNSTILE_SECRET_KEY", "CLOUDFLARE_TURNSTILE_SITE_KEY"):
        for service in ("api", "web-mobile") if web_mode == "docker" else ("api",):
            actual = services.get(service, {}).get("environment", {}).get(name)
            if (actual or "") != (selected.get(name) or ""):
                errors.add(f"{service}.{name}")
    if errors:
        sys.exit("Missing or conflicting Compose inputs: " + ", ".join(sorted(errors)))


if __name__ == "__main__":
    check(sys.argv[1], sys.argv[2], sys.argv[3:])
