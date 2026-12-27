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
    # Compose writes each literal dollar as $$ in this output.
    return json.loads(result.stdout.replace(b"$$", b"$"))["services"]


def selected_inputs(path):
    # Include credentials and connection components inherited from .settings.
    source = Path(__file__).with_name("api-environment.yml").read_text()
    settings, workloads = source.split("    .api-environment:", 1)
    names = set(re.findall(r"^ +- ([A-Z0-9_]+)$", workloads, re.M))
    names.update(
        re.findall(
            r"^ +- ([A-Z0-9_]+_(?:KEY|TOKEN|SECRET|URI|URI_CORE))$", settings, re.M
        )
    )
    names.update(
        {
            "AGENTA_ADMIN_KEY",
            "AGENTA_AUTH_KEY",
            "AGENTA_LICENSE",
            "AGENTA_LLM_GATEWAY_VERTEX_SA_JSON_B64",
            "AGENTA_STARTER_CREDITS_BRIDGE_ALERT_WEBHOOK",
            "AGENTA_MAINTENANCE_KEY",
            "AGENTA_SECRET_TOKEN_KEY",
            "ACTIVE_DIRECTORY_OAUTH_CLIENT_ID",
            "ACTIVE_DIRECTORY_DIRECTORY_ID",
            "POSTGRES_DB_PREFIX",
            "POSTGRES_HOST",
            "POSTGRES_USER",
            "POSTGRESQL_CONNECTION_URI",
            "SMTP_USERNAME",
            "SLACK_CLIENT_ID",
        }
    )
    # Only services gets the model provider keys, so api-environment.yml does not name them.
    names.update(
        f"{provider}_API_KEY"
        for provider in (
            "ALEPHALPHA ANTHROPIC ANYSCALE COHERE DEEPINFRA GEMINI GROQ MINIMAX MISTRAL"
            " OPENAI OPENROUTER PERPLEXITYAI TOGETHERAI XAI"
        ).split()
    )
    # These inputs already supported explicit shell interpolation.
    names -= {
        "AGENTA_RUNNER_TOKEN",
        "AGENTA_STORE_ACCESS_KEY",
        "AGENTA_STORE_SECRET_KEY",
        "AGENTA_STORE_SIGNING_KEY",
    }
    probe = {"services": {"probe": {"image": "scratch", "environment": sorted(names)}}}
    data = config(
        ["docker", "compose", "--env-file", path, "-f", "-"],
        input=json.dumps(probe).encode(),
        env={k: v for k, v in os.environ.items() if k not in names},
    )["probe"]["environment"]
    if (data.get("AGENTA_AUTH_KEY") or os.environ.get("AGENTA_AUTH_KEY", "")).strip():
        sys.exit(
            "AGENTA_AUTH_KEY is set, but Agenta no longer uses it. Remove it from the env "
            "file and from the shell, then start again. Scripts that sent it must call the "
            "private port with AGENTA_ADMIN_KEY or AGENTA_MAINTENANCE_KEY."
        )
    errors = {k for k in names if k in os.environ and os.environ[k] != data.get(k)}
    for key in (
        "AGENTA_ADMIN_KEY",
        "AGENTA_MAINTENANCE_KEY",
        "AGENTA_SECRET_TOKEN_KEY",
        "AGENTA_CRYPT_KEY",
        "AGENTA_SERVICES_INTERNAL_KEY",
    ):
        if (data.get(key) or "").strip() in ("", "replace-me"):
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
    return names, data


def check(path, web_mode, command):
    protected, selected = selected_inputs(path)
    services = config(command)
    errors = set()

    def require(service, name, expected):
        value = services.get(service, {}).get("environment", {}).get(name)
        if not value or value != expected:
            errors.add(f"{service}.{name}")

    backend = ("api", "worker-streams", "worker-queues")
    # Render the shipped file alone to preserve edition-specific defaults.
    # Compare absent inputs too, including credentials added by an override.
    base = config(
        [*command[: command.index("-f") + 2], "--env-file", path, "--profile", "*"],
        env={k: v for k, v in os.environ.items() if k not in protected},
    )
    for service in base.keys() & services.keys():
        expected = base.get(service, {}).get("environment", {})
        actual = services.get(service, {}).get("environment", {})
        for name in protected | {k for k in expected if k.startswith("POSTGRESQL_")}:
            value = actual.get(name) or ""
            if value != (expected.get(name) or "") or (
                "_URI" in name and re.search(r"\$\([^)]+\)|\$\{[^}]+\}", value)
            ):
                errors.add(f"{service}.{name}")
    for service in ("api", "cron"):
        require(service, "AGENTA_MAINTENANCE_KEY", selected["AGENTA_MAINTENANCE_KEY"])
    for service in backend:
        require(service, "AGENTA_SECRET_TOKEN_KEY", selected["AGENTA_SECRET_TOKEN_KEY"])
    for service in (*backend, "alembic"):
        require(service, "AGENTA_CRYPT_KEY", selected["AGENTA_CRYPT_KEY"])
    require("api", "SUPERTOKENS_API_KEY", selected["SUPERTOKENS_API_KEY"])
    require("supertokens", "API_KEYS", selected["SUPERTOKENS_API_KEY"])
    for service in ("api", "services"):
        require(
            service,
            "AGENTA_SERVICES_INTERNAL_KEY",
            selected["AGENTA_SERVICES_INTERNAL_KEY"],
        )
    runner = services.get("runner", {}).get("environment", {})
    # The runner refuses a blank token at start.
    if not (runner.get("AGENTA_RUNNER_TOKEN") or "").strip():
        errors.add("runner.AGENTA_RUNNER_TOKEN")
    for service in (*backend, "services"):
        require(service, "AGENTA_RUNNER_TOKEN", runner.get("AGENTA_RUNNER_TOKEN"))
    providers = (runner.get("AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS") or "").split(",")
    providers.append(runner.get("AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER") or "")
    if any(p.strip().lower() in {"daytona", "inprocess"} for p in providers):
        if not (runner.get("AGENTA_RUNNER_DAYTONA_API_KEY") or "").strip():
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
