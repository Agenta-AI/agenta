from typing import Dict, List, Optional
from uuid import UUID
import os
import sys
import unicodedata
import re
from urllib.parse import urlparse

import click
import httpx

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


def effective_services_internal_url() -> Optional[str]:
    """The internal address of the services container, without a trailing slash.

    None when `AGENTA_SERVICES_INTERNAL_URL` is unset or equal to `AGENTA_SERVICES_URL`.
    The calls to the services container then use the public address.
    """
    internal = env.agenta.services_internal_url
    if not internal:
        return None

    internal = internal.rstrip("/")
    if internal == env.agenta.services_url.strip().rstrip("/"):
        return None
    return internal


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
    """Warn at startup when the platform runtime key is unset or placeholder."""
    if not is_unconfigured_key(env.agenta.services_internal_key):
        return

    log.warning(
        "AGENTA_SERVICES_INTERNAL_KEY is unset or uses the placeholder; "
        "it is no longer needed to run user calls when services forwarding is on, "
        "but the old direct-exchange path still needs it."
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


_KEY_MIN_LENGTH = 32
_LIVE_STRIPE_KEY_PREFIXES = ("sk_live_", "rk_live_")


def _weak_key_problem(value: str) -> Optional[str]:
    if value != value.strip():
        # A request header never carries the surrounding space.
        return "must not start or end with white space"
    if len(value) < _KEY_MIN_LENGTH:
        return f"must have at least {_KEY_MIN_LENGTH} characters"
    return None


def _shared_platform_keys() -> dict[str, Optional[str]]:
    return {
        "AGENTA_CRYPT_KEY": env.agenta.crypt_key,
        "AGENTA_SERVICES_INTERNAL_KEY": env.agenta.services_internal_key,
        "AGENTA_RUNNER_TOKEN": env.runner.token,
    }


def _refuse_auth_key():
    """Stop startup while the removed AGENTA_AUTH_KEY is still set. The message names the
    new keys that hold the same value, never a value."""
    auth_key = env.agenta.auth_key.strip()
    if not auth_key:
        return

    # Not AGENTA_CRYPT_KEY: a new value there makes the stored secrets unreadable.
    new_keys = {
        "AGENTA_ADMIN_KEY": env.agenta.admin_key,
        "AGENTA_MAINTENANCE_KEY": env.agenta.maintenance_key,
        "AGENTA_SECRET_TOKEN_KEY": env.agenta.secret_token_key,
    }
    reused = [
        name
        for name, value in new_keys.items()
        if not is_unconfigured_key(value) and value.strip() == auth_key
    ]
    raise RuntimeError(
        "AGENTA_AUTH_KEY is set, but Agenta no longer uses it. Remove it from the "
        "configuration of the API and of both workers, then start again. The admin and "
        "maintenance routes are on the private port (8001 by default): scripts that sent "
        "AGENTA_AUTH_KEY must call that port with AGENTA_ADMIN_KEY or "
        "AGENTA_MAINTENANCE_KEY."
        + (
            f" {' and '.join(reused)} must not keep the value of AGENTA_AUTH_KEY: create "
            "a new value for each with `openssl rand -hex 32`."
            if reused
            else ""
        )
    )


def validate_private_port_keys():
    """Stop the API when a key of the private port is missing, weak or reused.

    Each key needs a value of its own, distinct from the other key and from the listed
    platform keys. The messages name variables, never values.
    """
    keys = {
        "AGENTA_ADMIN_KEY": env.agenta.admin_key,
        "AGENTA_MAINTENANCE_KEY": env.agenta.maintenance_key,
    }
    problems = []

    for name, value in keys.items():
        if is_unconfigured_key(value):
            problems.append(
                f"{name} is required and must not use the placeholder "
                f"(`{PLACEHOLDER_KEY}`)."
            )
        elif problem := _weak_key_problem(value):
            problems.append(f"{name} {problem}.")

    configured = {
        name: value for name, value in keys.items() if not is_unconfigured_key(value)
    }
    if len(configured) == 2 and env.agenta.admin_key == env.agenta.maintenance_key:
        problems.append(
            "AGENTA_ADMIN_KEY and AGENTA_MAINTENANCE_KEY must be different values."
        )
    for name, value in configured.items():
        for other_name, other_value in _shared_platform_keys().items():
            if value == other_value:
                problems.append(f"{name} must not have the value of {other_name}.")

    if env.agenta.api.private_routes_on_public_port_enabled:
        if not env.agenta.api.allow_private_routes_on_public_port:
            problems.append(
                "AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED is for test stacks "
                "only and needs AGENTA_TEST_STACK_ENABLED=true."
            )
        elif (env.stripe.api_key or "").startswith(_LIVE_STRIPE_KEY_PREFIXES):
            problems.append(
                "AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED is for test stacks "
                "only and must be off when STRIPE_API_KEY is a live key."
            )
        else:
            log.warning(
                "AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED is on: the public "
                "port also serves the admin and maintenance routes. Use this on test "
                "stacks only."
            )

    if problems:
        raise RuntimeError(
            "The API cannot start. "
            + " ".join(problems)
            + " AGENTA_ADMIN_KEY opens the admin routes and AGENTA_MAINTENANCE_KEY "
            "opens the routes of the scheduled jobs, both on the private port. Create "
            "a new value for each with `openssl rand -hex 32`; do not reuse the value "
            "of another key."
        )


def _validate_secret_token_key():
    """Stop startup when AGENTA_SECRET_TOKEN_KEY is missing, a placeholder, weak or
    reused. The messages name variables, never values.

    It compares only the keys this process has: the workers do not hold the keys of the
    private port. The object store and the SuperTokens core hold some of these keys too.
    """
    key = env.agenta.secret_token_key

    problems = []
    if not key.strip():
        problems.append("it is required")
    elif key.strip() == PLACEHOLDER_KEY:
        problems.append(f"it must not use the placeholder (`{PLACEHOLDER_KEY}`)")
    elif problem := _weak_key_problem(key):
        problems.append(f"it {problem}")
    others = _shared_platform_keys() | {
        "AGENTA_ADMIN_KEY": env.agenta.admin_key,
        "AGENTA_MAINTENANCE_KEY": env.agenta.maintenance_key,
        "AGENTA_STORE_ACCESS_KEY": env.store.access_key,
        "AGENTA_STORE_SECRET_KEY": env.store.secret_key,
        "AGENTA_STORE_SIGNING_KEY": env.store.signing_key,
        "SUPERTOKENS_API_KEY": env.supertokens.api_key,
    }
    problems += [
        f"it must not have the value of {name}"
        for name, value in others.items()
        if not is_unconfigured_key(value) and value.strip() == key.strip()
    ]

    if problems:
        raise RuntimeError(
            f"AGENTA_SECRET_TOKEN_KEY is not valid: {'; '.join(problems)}. "
            "Create a new value with `openssl rand -hex 32` and do not reuse the value "
            "of another key."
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


_HOST_PATTERN = re.compile(rb"[A-Za-z0-9._-]+|[0-9A-Fa-f:.]+")


def _internal_url_problem(value: str) -> Optional[str]:
    """The rule that `value` breaks as an internal address, or None. The text names the
    rule and never contains the value."""
    try:
        url = httpx.URL(value)
    except httpx.InvalidURL:
        return "is not a valid URL"

    if url.scheme not in ("http", "https"):
        return "must start with http:// or https://"
    if "@" in value.partition("://")[2].partition("/")[0]:
        return "must not contain a user name or a password"
    if "?" in value:
        return "must not contain a query"
    if "#" in value:
        return "must not contain a fragment"
    if not url.raw_host:
        return "must contain a host"
    if not _HOST_PATTERN.fullmatch(url.raw_host):
        return "must contain a valid host"
    if url.port is not None and not 1 <= url.port <= 65535:
        return "must have a port between 1 and 65535"
    return None


def validate_services_internal_url():
    """Stop startup on a bad `AGENTA_SERVICES_INTERNAL_URL`, so it does not fail later on
    the first call to the services container."""
    internal = effective_services_internal_url()
    if internal is None:
        return

    problem = _internal_url_problem(internal)
    if problem is None:
        return

    raise RuntimeError(
        f"AGENTA_SERVICES_INTERNAL_URL {problem}. Set it to the address at which the API "
        "and the workers reach the services container, for example http://services:8080, "
        "or set it to the value of AGENTA_SERVICES_URL to use the public address."
    )


def _validate_bundled_store_keys():
    """Check the four keys of the bundled store (AGENTA_STORE_SIGNING_KEY set). Each needs
    a value of this installation: the access key, the secret key and the signing key are
    not a placeholder, and the web-identity key is set."""
    if not env.store.signing_key:
        return

    from oss.src.core.store.webidentity import jwt_key_missing

    invalid = [
        name
        for name, value in (
            ("AGENTA_STORE_ACCESS_KEY", env.store.access_key),
            ("AGENTA_STORE_SECRET_KEY", env.store.secret_key),
            ("AGENTA_STORE_SIGNING_KEY", env.store.signing_key),
        )
        if is_unconfigured_key(value)
    ]
    if jwt_key_missing():
        invalid.append("AGENTA_STORE_JWT_PRIVATE_KEY")
    if invalid:
        raise RuntimeError(
            f"The bundled store needs {', '.join(invalid)} set to your own values. "
            "Generate the keys with `openssl rand -base64 32` and the private key with "
            "`openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048`."
        )


def validate_required_env_vars():
    """
    Ensure required configuration values are present.

    Uses the resolved values from the structured env object (not raw os.getenv),
    so defaults/fallbacks defined in config classes are honored.
    """
    _refuse_auth_key()

    if is_unconfigured_key(env.agenta.crypt_key):
        raise RuntimeError(
            "AGENTA_CRYPT_KEY is required and must not use the placeholder "
            f"(`{PLACEHOLDER_KEY}`). It encrypts stored secrets. Set it to a strong value "
            "before starting Agenta, for example generated with `openssl rand -hex 32`."
        )

    _validate_secret_token_key()
    _validate_bundled_store_keys()
    validate_services_internal_url()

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
