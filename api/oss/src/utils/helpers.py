from typing import List, Dict
from uuid import UUID
import os
import sys
import unicodedata
import re
from urllib.parse import urlparse

import click

from oss.src.utils.env import PLACEHOLDER_KEY, env, is_unconfigured_key
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)


def get_metrics_keys_from_schema(schema=None, path=()) -> List[Dict[str, str]]:
    metrics = []

    if not isinstance(schema, dict) or "type" not in schema:
        return metrics

    metric_type = None

    t = schema["type"]

    if t == "object":
        if "properties" in schema:
            for key, prop in schema["properties"].items():
                metrics.extend(get_metrics_keys_from_schema(prop, path + (key,)))
        else:
            metric_type = "json"

    elif t == "array" and "items" in schema:
        if schema["items"].get("type") == "string" and "enum" in schema["items"]:
            metric_type = "categorical/multiple"

    elif t == "boolean":
        metric_type = "binary"

    elif t == "string":
        metric_type = "categorical/single" if "enum" in schema else "string"

    elif t == "number":
        metric_type = "numeric/continuous"

    elif t == "integer":
        metric_type = "numeric/discrete"

    if metric_type:
        metrics.append({"path": ".".join(path), "type": metric_type})

    return metrics


def get_slug_from_name_and_id(
    name: str,
    id: UUID,  # pylint: disable=redefined-builtin
) -> str:
    # Normalize Unicode (e.g., é → e)
    name = unicodedata.normalize("NFKD", name)
    # Remove non-ASCII characters
    name = name.encode("ascii", "ignore").decode("ascii")
    # Lowercase and remove non-word characters except hyphens and spaces
    name = re.sub(r"[^\w\s-]", "", name.lower())
    # Replace any sequence of hyphens or whitespace with a single hyphen
    name = re.sub(r"[-\s]+", "-", name)
    # Trim leading/trailing hyphens
    name = name.strip("-")
    # Last 12 characters of the ID
    slug = f"{name}-{id.hex[-12:]}"

    return slug.lower()


def parse_url(url: str) -> str:
    """
    Parses and potentially rewrites a URL based on the environment and Docker network mode.

    Args:
        url (str): The original URL to parse and potentially rewrite.

    Returns:
        str: The parsed or rewritten URL suitable for the current environment and Docker network mode.
    """

    url = url.rstrip("/")
    if "://" not in url:
        url = f"http://{url}"

    parsed = urlparse(url)
    hostname = parsed.hostname
    docker_network_mode = env.docker.network_mode

    is_bridge_mode = (
        not docker_network_mode
        or (docker_network_mode and docker_network_mode.lower()) == "bridge"
    )
    is_local_runtime_host = hostname in {
        "localhost",
        "0.0.0.0",
        "host.docker.internal",
    }

    if not is_local_runtime_host:
        return url

    if is_bridge_mode:
        return url.replace(
            "localhost",
            "host.docker.internal",
        ).replace(
            "0.0.0.0",
            "host.docker.internal",
        )

    if docker_network_mode == "host":
        return url

    return url.replace(
        "localhost",
        "host.docker.internal",
    ).replace(
        "0.0.0.0",
        "host.docker.internal",
    )


def warn_deprecated_env_vars():
    deprecated_env_map = {
        "AGENTA_HOST": None,
        "POSTGRES_DB": None,
        "AGENTA_PORT": "TRAEFIK_PORT",
        "BARE_DOMAIN_NAME": "TRAEFIK_DOMAIN",
        "DOMAIN_NAME": "AGENTA_API_URL",
        "WEBSITE_DOMAIN_NAME": "AGENTA_WEB_URL",
        "SERVICE_URL_TEMPLATE": "AGENTA_SERVICES_URL",
        "POSTGRES_URI": "POSTGRES_URI_CORE, POSTGRES_URI_TRACING, and POSTGRES_URI_SUPERTOKENS",
        "ALEMBIC_CFG_PATH": "ALEMBIC_CFG_PATH_CORE and ALEMBIC_CFG_PATH_TRACING",
    }

    messages = []

    for old_var, new_var in deprecated_env_map.items():
        if os.getenv(old_var) is not None:
            if new_var is not None:
                messages.append(
                    f"Environment variable '{old_var}' is deprecated and will be removed in the next release. "
                    f"Please use '{new_var}' instead."
                    if new_var
                    else ""
                )

            else:
                messages.extend(
                    [
                        f"Environment variable '{old_var}' is deprecated and will be removed in the next release. "
                        f"Please consider removing it."
                    ]
                )

    if messages:
        click.echo(
            click.style(
                "\n———————————————————— [DEPRECATION WARNING] ————————————————————  \n\n Detected deprecated environment variables:\n",
                fg="yellow",
            )
        )
        click.echo(
            click.style(
                "\n".join(f"  - {msg}" for msg in messages),
                fg="yellow",
            )
        )
        click.echo(
            click.style(
                "\n\nPlease refer to the docs for migration details:\n"
                "  → https://agenta.ai/docs/misc/environment-variables\n\n"
                "Some of these values have been migrated automatically, but you must manually remove the old ones.",
                fg="yellow",
            )
        )
        click.echo(
            click.style(
                "\n———————————————————— [END DEPRECATION WARNING] ————————————————————\n",
                fg="yellow",
            )
        )


def validate_platform_runtime_key():
    """Stop startup when nothing can read a write-only secret.

    A run reads a write-only secret only through a credential the platform runtime is
    issued, and the runtime is recognized by a dedicated shared key. If that key is unset
    or still uses the public placeholder from an example env file, platform runs cannot
    read their write-only connections. The failure surfaces as "provide the provider key
    in this run's environment", which is true for a standalone run and useless here, so
    the cause has to be said where an operator will see it.
    """
    if not is_unconfigured_key(env.agenta.services_internal_key):
        return

    raise RuntimeError(
        "AGENTA_SERVICES_INTERNAL_KEY is required and must not use the placeholder. "
        "Without it, platform runs cannot receive the short-lived grant needed to read "
        "write-only secrets. "
        "Set AGENTA_SERVICES_INTERNAL_KEY to the same value on the API and the services "
        "container, for example a value created with `openssl rand -hex 32`."
    )


def validate_unsandboxed_code_setting():
    """Stop startup on Agenta cloud unless user code is limited to a sandbox.

    `AGENTA_UNSANDBOXED_CODE_ALLOWED` lets the services container and the runner run user
    code inside their own containers. It is allowed when unset, which suits a self-hosted
    install whose users are all trusted. Agenta cloud (a cloud license key) must turn it
    off. Only the API can tell that an install is Agenta cloud, so the API refuses both an
    explicit true value and a missing one: a cloud deploy that forgot the setting stops
    here instead of running with the default.
    """
    if not env.agenta.unsandboxed_code_allowed:
        return

    from oss.src.utils.common import is_cloud  # noqa: PLC0415

    if not is_cloud():
        return

    log.error(
        "Refusing to start: user code may run outside a sandbox on a cloud install.",
        component="api",
        setting="AGENTA_UNSANDBOXED_CODE_ALLOWED",
    )
    raise RuntimeError(
        "This install has a cloud license key, and AGENTA_UNSANDBOXED_CODE_ALLOWED is not "
        "false. On Agenta cloud, evaluator code and agent commands must run in a sandbox. "
        "Set AGENTA_UNSANDBOXED_CODE_ALLOWED=false on the API, the services container and "
        "the runner (Helm: agenta.sandboxRequired: true), and set "
        "AGENTA_SERVICES_CODE_SANDBOX_RUNNER=daytona, "
        "AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS=daytona and "
        "AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER=daytona."
    )


def validate_run_credential_deadline():
    """Stop startup when the run credential deadline is below the runner's total run
    deadline: a run's credential would stop working while the runner lets it continue."""
    deadline_seconds = env.run_credential.deadline_seconds
    run_total_timeout_ms = env.runner.run_total_timeout_ms

    if deadline_seconds * 1000 >= run_total_timeout_ms:
        return

    raise RuntimeError(
        f"AGENTA_RUN_CREDENTIAL_DEADLINE_SECONDS ({deadline_seconds}) is below the "
        f"runner's total run deadline AGENTA_RUNNER_RUN_TOTAL_TIMEOUT_MS ({run_total_timeout_ms} ms). "
        "A run's credential would stop working while the runner still lets the run "
        "continue. Raise AGENTA_RUN_CREDENTIAL_DEADLINE_SECONDS to at least "
        f"{-(-run_total_timeout_ms // 1000)}, or lower AGENTA_RUNNER_RUN_TOTAL_TIMEOUT_MS on the "
        "runner and on the API."
    )


def validate_required_env_vars():
    """
    Ensure required configuration values are present.

    Uses the resolved values from the structured env object (not raw os.getenv),
    so defaults/fallbacks defined in config classes are honored.
    """
    invalid_keys = [
        name
        for name, value in (
            ("AGENTA_AUTH_KEY", env.agenta.auth_key),
            ("AGENTA_CRYPT_KEY", env.agenta.crypt_key),
        )
        if is_unconfigured_key(value)
    ]

    if invalid_keys:
        names = " and ".join(invalid_keys)
        verb = "is" if len(invalid_keys) == 1 else "are"
        noun = "value" if len(invalid_keys) == 1 else "distinct values"
        raise RuntimeError(
            f"{names} {verb} required and must not use the placeholder (`{PLACEHOLDER_KEY}`). "
            "AGENTA_AUTH_KEY protects admin endpoints and signs internal tokens; "
            "AGENTA_CRYPT_KEY encrypts stored secrets. "
            f"Set {names} to strong {noun} before starting Agenta, "
            "for example generated with `openssl rand -hex 32`."
        )

    required = {
        "AGENTA_API_URL": env.agenta.api_url,
        "SUPERTOKENS_CONNECTION_URI": env.supertokens.uri_core,
        "POSTGRES_URI_CORE": env.postgres.uri_core,
        "POSTGRES_URI_TRACING": env.postgres.uri_tracing,
        "POSTGRES_URI_SUPERTOKENS": env.postgres.uri_supertokens,
        "ALEMBIC_CFG_PATH_CORE": env.alembic.cfg_path_core,
        "ALEMBIC_CFG_PATH_TRACING": env.alembic.cfg_path_tracing,
    }

    missing = [
        name
        for name, value in required.items()
        if value is None or (isinstance(value, str) and value.strip() == "")
    ]

    if missing:
        click.echo(
            click.style(
                "\n———————————————————— [MISSING VARIABLES] ————————————————————  \n\n Detected missing environment variables:\n",
                fg="yellow",
            )
        )
        click.echo(
            click.style(
                "\n".join(f"  - {var}" for var in missing),
                fg="yellow",
            )
        )
        click.echo(
            click.style(
                "\n Shutting down due to missing configuration.",
                fg="yellow",
            )
        )
        click.echo(
            click.style(
                "\n———————————————————— [END MISSING VARIABLES] ————————————————————\n",
                fg="yellow",
            )
        )
        sys.exit(1)
