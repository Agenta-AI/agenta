import os
import hashlib
import warnings
from typing import List, Literal, Optional
from uuid import getnode
from json import loads
from urllib.parse import urlparse, quote_plus

from pydantic import BaseModel, ConfigDict, Field, model_validator


_TRUTHY = {"true", "1", "t", "y", "yes", "on", "enable", "enabled"}
# `AGENTA_LICENSE` only names the default database prefix, so an install keeps the
# databases it was created with. It does not choose the code path or the plan.
_DB_PREFIX_DEFAULT = (
    "agenta_ee" if os.getenv("AGENTA_LICENSE") == "ee" else "agenta_oss"
)
MAC_ADDRESS = ":".join(f"{(getnode() >> ele) & 0xFF:02x}" for ele in range(40, -1, -8))


# ---------------------------------------------------------------------------
# Helper JSON loaders (used by access + billing configs).
# ---------------------------------------------------------------------------


def _load_json_env_raw(name: str) -> object | None:
    raw = os.getenv(name)
    if raw is None:
        return None
    raw = raw.strip()
    if not raw:
        return None
    try:
        return loads(raw)
    except Exception as e:
        raise ValueError(f"{name} is not valid JSON: {e}") from e


def _load_json_env_dict(name: str) -> dict | None:
    """Parse `name` as a JSON object, or return None if unset/empty."""
    value = _load_json_env_raw(name)
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ValueError(f"{name} must be a JSON object, got {type(value).__name__}")
    return value


def _load_json_env_dict_first(*names: str) -> dict | None:
    """Parse the first set JSON object from `names`, or return None."""
    for name in names:
        value = _load_json_env_dict(name)
        if value is not None:
            return value
    return None


def _load_json_env_list(name: str) -> list | None:
    """Parse `name` as a JSON array, or return None if unset/empty."""
    value = _load_json_env_raw(name)
    if value is None:
        return None
    if not isinstance(value, list):
        raise ValueError(f"{name} must be a JSON array, got {type(value).__name__}")
    return value


def _comma_set(name: str, *legacy_names: str) -> set:
    """Parse `name` (or any legacy alias) as comma-separated lowercase set."""
    raw = os.getenv(name)
    if raw is None:
        for legacy in legacy_names:
            raw = os.getenv(legacy)
            if raw is not None:
                break
    if not raw:
        return set()
    return {e.strip().lower() for e in raw.split(",") if e.strip()}


def _comma_set_optional(name: str, *legacy_names: str) -> set | None:
    s = _comma_set(name, *legacy_names)
    return s or None


def _parse_optional_int_env(name: str) -> int | None:
    raw = os.getenv(name)
    if raw is None:
        return None

    value = raw.strip()
    if not value:
        return None
    try:
        return int(value)
    except ValueError as e:
        raise ValueError(f"{name} must be a valid integer, got {raw!r}") from e


def _parse_optional_port_env(name: str) -> int | None:
    port = _parse_optional_int_env(name)
    if port is not None and not 1 <= port <= 65535:
        raise ValueError(f"{name} must be between 1 and 65535, got {port}")
    return port


def _parse_optional_positive_int_env(name: str) -> int | None:
    value = _parse_optional_int_env(name)

    if value is not None and value <= 0:
        raise ValueError(f"{name} must be greater than 0, got {value}")

    return value


def _parse_non_negative_int_env(name: str, default: int) -> int:
    """Read a count that may legitimately be zero, so `or default` cannot be used."""
    value = _parse_optional_int_env(name)

    if value is None:
        return default

    if value < 0:
        raise ValueError(f"{name} must be 0 or greater, got {value}")

    return value


def _parse_bool_env(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default

    value = raw.strip()
    if not value:
        return default

    return value.lower() in _TRUTHY


_FALSY = {"false", "0", "f", "n", "no", "off", "disable", "disabled"}


def _parse_on_unless_false_env(name: str) -> bool:
    """On unless the value is a false word: unset, empty or unknown keeps it on."""
    return (os.getenv(name) or "").strip().lower() not in _FALSY


def _parse_fail_closed_bool_env(name: str) -> bool:
    """Off when unset, empty or a false word; on for a true word. Any other value
    turns the setting on and warns once, naming the setting but not the value."""
    value = (os.getenv(name) or "").strip().lower()
    if not value or value in _FALSY:
        return False
    if value not in _TRUTHY:
        warnings.warn(
            f"{name} has a value that is not true or false. It is read as true.",
            stacklevel=2,
        )
    return True


# ---------------------------------------------------------------------------
# agenta.access — access controls.
# ---------------------------------------------------------------------------


class AccessConfig(BaseModel):
    """Access controls (allow/block lists, plans + roles, default plan).

    JSON env vars are parsed here at startup. The auth/onboarding controls
    (allow/block lists, allowed owner emails, email kill-switch) are OSS and
    consumed in both editions. Plans (`plans`, `default_plan*`) and custom-role
    overrides (`roles`, `roles_overlay`) are EE features: they are parsed here
    but only validated/applied by EE (`ee.src.core.access`). OSS enforces the
    code-default role catalog regardless of `roles`/`roles_overlay`.

    `default_plan` lives here (not under `agenta`) because it's part of the
    access-controls surface: it selects which entry of the effective plan
    map a new organization is onboarded onto, even on Stripe-disabled
    deployments.
    """

    allowed_domains: set = _comma_set(
        "AGENTA_ACCESS_ALLOWED_DOMAINS",
        "AGENTA_ALLOWED_DOMAINS",
    )
    allowed_owner_emails: set | None = _comma_set_optional(
        "AGENTA_ACCESS_ALLOWED_OWNER_EMAILS",
        "AGENTA_ACCESS_ALLOWED_ORGANIZATION_OWNERS",
        "AGENTA_ACCESS_ORG_CREATION_ALLOWLIST",
        "AGENTA_ORG_CREATION_ALLOWLIST",
    )
    blocked_domains: set = _comma_set(
        "AGENTA_ACCESS_BLOCKED_DOMAINS",
        "AGENTA_BLOCKED_DOMAINS",
    )
    blocked_emails: set = _comma_set(
        "AGENTA_ACCESS_BLOCKED_EMAILS",
        "AGENTA_BLOCKED_EMAILS",
    )
    # Seconds the PostHog-backed blocklists are cached. Lower means a new entry blocks sign-ups sooner.
    blocklist_cache_ttl: int = (
        _parse_optional_positive_int_env("AGENTA_ACCESS_BLOCKLIST_CACHE_TTL") or 60
    )
    # Unset means no limit. Counts the organizations a user owns now, so deleting one frees a slot.
    max_owned_organizations: int | None = _parse_optional_positive_int_env(
        "AGENTA_ACCESS_MAX_OWNED_ORGANIZATIONS"
    )

    # How many proxies in front of the API append to X-Forwarded-For. Set to N, the client IP
    # is the Nth entry from the right, so entries a client sends itself are ignored. Unset
    # keeps the first entry, which a client can set. Read through oss/src/utils/client_ip.py
    # by the sign-in limits, Turnstile, the auth logs and the access log.
    trusted_proxy_hops: int | None = _parse_optional_positive_int_env(
        "AGENTA_ACCESS_TRUSTED_PROXY_HOPS"
    )
    # Read CF-Connecting-IP only when Cloudflare proxies the API. Otherwise a client can set it.
    trust_cloudflare_ip: bool = _parse_bool_env(
        "AGENTA_ACCESS_TRUST_CLOUDFLARE_IP", False
    )
    # E-mail domains whose addresses must sign in with their organization's single
    # sign-on. Google, GitHub, e-mail and password, and e-mail code sign-in refuse such
    # an address. A request for a sign-in code or a password reset e-mail to such an
    # address gets the normal answer, but no e-mail is sent, so the answer does not tell
    # whether the account exists.
    sso_required_domains: set = _comma_set("AGENTA_ACCESS_SSO_REQUIRED_DOMAINS")
    # Refuse new accounts. Read only on Agenta cloud (`is_cloud()`); other installs
    # ignore it. Existing users still sign in with every method. A new user still gets
    # in when invited or through their organization's SSO, without a personal
    # organization. A value that is not a true or false word turns it on.
    signups_paused: bool = _parse_fail_closed_bool_env("AGENTA_ACCESS_SIGNUPS_PAUSED")

    default_plan: str | None = (
        os.getenv("AGENTA_ACCESS_DEFAULT_PLAN")
        or os.getenv("AGENTA_DEFAULT_PLAN")
        or None
    )
    default_plan_overlay: dict | None = _load_json_env_dict(
        "AGENTA_ACCESS_DEFAULT_PLAN_OVERLAY"
    )

    email_disabled: bool = (
        os.getenv("AGENTA_ACCESS_EMAIL_DISABLED")
        or os.getenv("SUPERTOKENS_EMAIL_DISABLED")
        or "false"
    ).lower() in _TRUTHY

    # People may store their own accounts (custom secrets, Composio connections, MCP
    # sign-ins), and an agent's "user" items use them. On by default. An installation can
    # set it to false. Set it to false until every API pod, services pod and runner of the deployment
    # runs the release that added them: an older pod reads a person's row as an
    # organization row.
    personal_accounts_enabled: bool = _parse_bool_env(
        "AGENTA_ACCESS_PERSONAL_ACCOUNTS_ENABLED", True
    )

    plans: dict | None = _load_json_env_dict("AGENTA_ACCESS_PLANS")
    roles: dict | None = _load_json_env_dict("AGENTA_ACCESS_ROLES")
    roles_overlay: dict | None = _load_json_env_dict("AGENTA_ACCESS_ROLES_OVERLAY")

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# agenta.ai_services
# ---------------------------------------------------------------------------


class AIServicesConfig(BaseModel):
    """AI services configuration.

    Feature is enabled only when all required env vars are present.
    """

    api_key: str | None = os.getenv("AGENTA_AI_SERVICES_API_KEY")
    api_url: str | None = os.getenv("AGENTA_AI_SERVICES_API_URL")
    environment_slug: str | None = os.getenv("AGENTA_AI_SERVICES_ENVIRONMENT_SLUG")
    refine_prompt_key: str | None = os.getenv("AGENTA_AI_SERVICES_REFINE_PROMPT_KEY")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        required = [
            self.api_key,
            self.api_url,
            self.environment_slug,
            self.refine_prompt_key,
        ]
        return all(isinstance(v, str) and v.strip() for v in required)


# ---------------------------------------------------------------------------
# agenta.billing
# ---------------------------------------------------------------------------


class BillingConfig(BaseModel):
    """Billing settings (catalog + Stripe pricing).

    JSON env vars are parsed here at startup. Schema validation happens in
    ``ee.src.core.subscriptions.settings``. The free-plan marker and
    reverse-trial duration live per-entry inside ``AGENTA_BILLING_PRICING``
    (`{"free": true}` / `{"trial": N}`).
    """

    catalog: list | None = _load_json_env_list("AGENTA_BILLING_CATALOG")
    pricing: dict | None = _load_json_env_dict_first(
        "AGENTA_BILLING_PRICING",
        "AGENTA_PRICING",
        "STRIPE_PRICING",
    )

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# agenta.accounts — self-service account lifecycle.
# ---------------------------------------------------------------------------


class AccountsConfig(BaseModel):
    """Self-service account deletion (EE).

    A deletion leaves a tombstone keyed by the email hash. An email that signs up
    again inside `tombstone_days` of its deletion gets no free credits.
    """

    tombstone_days: int = (
        _parse_optional_positive_int_env("AGENTA_ACCOUNT_TOMBSTONE_DAYS") or 365
    )

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# agenta.api — API-specific sub-namespace (caching, etc.)
# ---------------------------------------------------------------------------


class ApiCachingConfig(BaseModel):
    """API response caching feature flag."""

    enabled: bool = (
        os.getenv("AGENTA_API_CACHING_ENABLED")
        or os.getenv("AGENTA_CACHING_ENABLED")
        or os.getenv("AGENTA_CACHE_ENABLED")
        or "true"
    ).lower() in _TRUTHY

    model_config = ConfigDict(extra="ignore")


class SkillsImportConfig(BaseModel):
    """Skill-registry import (repo/marketplace fetch) limits."""

    fetch_timeout_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_SKILLS_IMPORT_TIMEOUT_SECONDS") or 30
    )
    # Cap on the DOWNLOADED tarball; per-file caps live in the parser contract.
    max_tarball_mb: int = (
        _parse_optional_positive_int_env("AGENTA_SKILLS_IMPORT_MAX_TARBALL_MB") or 50
    )

    model_config = ConfigDict(extra="ignore")


class ApiThrottlingConfig(BaseModel):
    """Throttling budgets that do not come from an organization's plan."""

    # The platform's own turn bookkeeping (heartbeats, record reads, turn rows, interactions,
    # mounts, credential refresh), sent with a run credential. Its volume follows the
    # platform's design, not the user's intent, so it has its own per-organization budget
    # instead of spending the plan's; requests per minute. The middleware uses the larger of
    # this and the plan's own bucket, so no organization gets less than its plan gave it before.
    # Model-driven platform calls with the same credential are NOT bookkeeping and stay on the
    # plan budget. The routes: `_BOOKKEEPING_ROUTES` in `ee/src/middlewares/throttling.py`.
    bookkeeping_capacity: int = (
        _parse_optional_positive_int_env("AGENTA_API_THROTTLING_BOOKKEEPING_CAPACITY")
        or 60000
    )
    bookkeeping_rate: int = (
        _parse_optional_positive_int_env("AGENTA_API_THROTTLING_BOOKKEEPING_RATE")
        or 60000
    )

    model_config = ConfigDict(extra="ignore")


class CostLimitConfig(BaseModel):
    """At most `user` requests by one user and `organization` requests by one
    organization in each fixed window of `window_seconds`. 0 refuses every request."""

    user: int = Field(ge=0)
    organization: int = Field(ge=0)
    window_seconds: int = Field(gt=0)

    model_config = ConfigDict(extra="forbid", strict=True)


_HOUR_SECONDS = 3600
_DAY_SECONDS = 86400

# The defaults; `AGENTA_API_COST_LIMITS` overrides them.
_COST_LIMIT_DEFAULTS: dict[str, CostLimitConfig] = {
    "model_calls": CostLimitConfig(
        user=1500, organization=6000, window_seconds=_HOUR_SECONDS
    ),
    "sandbox_turns": CostLimitConfig(
        user=120, organization=600, window_seconds=_HOUR_SECONDS
    ),
    "ai_services": CostLimitConfig(
        user=60, organization=300, window_seconds=_HOUR_SECONDS
    ),
    "evaluations": CostLimitConfig(
        user=60, organization=300, window_seconds=_HOUR_SECONDS
    ),
    "emails": CostLimitConfig(user=50, organization=200, window_seconds=_DAY_SECONDS),
    "uploads": CostLimitConfig(
        user=1000, organization=5000, window_seconds=_HOUR_SECONDS
    ),
    "tools": CostLimitConfig(
        user=3000, organization=15000, window_seconds=_HOUR_SECONDS
    ),
}


def _parse_cost_limits_enabled() -> bool | None:
    """None when unset or empty: the limits then follow Stripe billing (the cloud).
    Off only for a clear "off" value; any other value, a typo included, turns them on."""
    value = (os.getenv("AGENTA_API_COST_LIMITS_ENABLED") or "").strip().lower()
    if not value:
        return None
    return value not in _FALSY


def _parse_cost_limits() -> dict[str, CostLimitConfig]:
    """The defaults, with the fields `AGENTA_API_COST_LIMITS` sets, for example
    `{"model_calls": {"user": 3000}}`. An unknown group or a bad value stops the start."""
    overrides = _load_json_env_dict("AGENTA_API_COST_LIMITS") or {}
    unknown = sorted(set(overrides) - set(_COST_LIMIT_DEFAULTS))
    if unknown:
        raise ValueError(f"AGENTA_API_COST_LIMITS names unknown groups: {unknown}")
    limits = dict(_COST_LIMIT_DEFAULTS)
    for name, fields in overrides.items():
        if not isinstance(fields, dict):
            raise ValueError(f"AGENTA_API_COST_LIMITS.{name} must be a JSON object")
        limits[name] = CostLimitConfig(**{**limits[name].model_dump(), **fields})
    return limits


class ApiCostLimitsConfig(BaseModel):
    """Limits per user and per organization on routes that make the platform pay a
    vendor. The groups and their routes: `oss/src/core/cost_limits/types.py`."""

    enabled: bool | None = _parse_cost_limits_enabled()
    limits: dict[str, CostLimitConfig] = _parse_cost_limits()

    model_config = ConfigDict(extra="ignore")


class ApiTracingConfig(BaseModel):
    """Bounds on span and trace list queries: `POST /spans/query`, `POST /traces/query`
    and the legacy `POST /tracing/spans/query`. With focus=trace, the limit counts traces.
    A request for spans by trace id alone (the trace drawer) is not bounded."""

    # Used when the request sends no `windowing.limit`. The response carries the
    # `windowing` of the next page when the page is full.
    query_default_limit: int = (
        _parse_optional_positive_int_env("AGENTA_API_TRACING_QUERY_DEFAULT_LIMIT")
        or 100
    )
    # A larger `windowing.limit` is lowered to this value. 1000 is the largest page a
    # first-party client asks for (the tool spans of the analytics runs list).
    query_max_limit: int = (
        _parse_optional_positive_int_env("AGENTA_API_TRACING_QUERY_MAX_LIMIT") or 1000
    )

    model_config = ConfigDict(extra="ignore")


class ApiConfig(BaseModel):
    """Agenta API sub-namespace."""

    profile: Literal["full", "agent"] = Field(
        default=os.getenv("AGENTA_API_PROFILE") or "full", validate_default=True
    )

    # The interactive API docs pages (`/api/docs`, `/api/redoc`). Off, they answer like
    # a path no route claims. `/api/openapi.json` is served either way.
    docs_enabled: bool = _parse_bool_env("AGENTA_API_DOCS_ENABLED", True)

    caching: ApiCachingConfig = ApiCachingConfig()
    cost_limits: ApiCostLimitsConfig = ApiCostLimitsConfig()
    skills_import: SkillsImportConfig = SkillsImportConfig()
    throttling: ApiThrottlingConfig = ApiThrottlingConfig()
    tracing: ApiTracingConfig = ApiTracingConfig()

    # The private port: the second listener of the API process. It serves the admin
    # and maintenance routes, and the load balancer never routes to it. The gunicorn
    # command binds it; this value tells the API which local port is the private one.
    private_port: int = int(os.getenv("AGENTA_API_PRIVATE_PORT") or "8001")
    # For test stacks only (CI, previews, local development): also serve the private
    # routes on the public port, with the same keys. The API refuses to start with
    # this on unless the stack is marked for tests and has no live Stripe key.
    test_stack_enabled: bool = (
        os.getenv("AGENTA_TEST_STACK_ENABLED") or "false"
    ).lower() in _TRUTHY
    private_routes_on_public_port_enabled: bool = (
        os.getenv("AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED") or "false"
    ).lower() in _TRUTHY

    @property
    def allow_private_routes_on_public_port(self) -> bool:
        return self.test_stack_enabled and self.private_routes_on_public_port_enabled

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# agenta.logging
# ---------------------------------------------------------------------------


class LoggingConfig(BaseModel):
    """Logging configuration"""

    console_enabled: bool = (
        os.getenv("AGENTA_LOGGING_CONSOLE_ENABLED")
        or os.getenv("AGENTA_LOG_CONSOLE_ENABLED")
        or "true"
    ).lower() in _TRUTHY
    console_level: str = (
        os.getenv("AGENTA_LOGGING_CONSOLE_LEVEL")
        or os.getenv("AGENTA_LOG_CONSOLE_LEVEL")
        or "TRACE"
    ).upper()

    file_enabled: bool = (
        os.getenv("AGENTA_LOGGING_FILE_ENABLED")
        or os.getenv("AGENTA_LOG_FILE_ENABLED")
        or "true"
    ).lower() in _TRUTHY
    file_level: str = (
        os.getenv("AGENTA_LOGGING_FILE_LEVEL")
        or os.getenv("AGENTA_LOG_FILE_LEVEL")
        or "WARNING"
    ).upper()
    file_path: str = (
        os.getenv("AGENTA_LOGGING_FILE_PATH")
        or os.getenv("AGENTA_LOG_FILE_PATH")
        or "error"
    )

    otlp_enabled: bool = (
        os.getenv("AGENTA_LOGGING_OTLP_ENABLED")
        or os.getenv("AGENTA_LOG_OTLP_ENABLED")
        or "false"
    ).lower() in _TRUTHY
    otlp_level: str = (
        os.getenv("AGENTA_LOGGING_OTLP_LEVEL")
        or os.getenv("AGENTA_LOG_OTLP_LEVEL")
        or "INFO"
    ).upper()

    # One access line per API request: who called which route, with what credential.
    access_enabled: bool = _parse_on_unless_false_env("AGENTA_LOGGING_ACCESS_ENABLED")

    # "text" (colored, the default) or "json" (one object per line)
    format: str = (os.getenv("AGENTA_LOG_FORMAT") or "text").strip().lower()
    # Prefixes trace ids in JSON logs for Google Cloud Logging
    google_cloud_project: str | None = os.getenv("GOOGLE_CLOUD_PROJECT") or None

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# agenta.otlp
# ---------------------------------------------------------------------------


class OTLPConfig(BaseModel):
    """OpenTelemetry Protocol configuration"""

    max_batch_bytes: int = int(
        os.getenv("AGENTA_OTLP_MAX_BATCH_BYTES") or str(10 * 1024 * 1024)
    )

    # Traces with more spans than this keep their per-request totals.
    totals_max_spans: int = Field(
        default_factory=lambda: int(
            os.getenv("AGENTA_OTLP_TOTALS_MAX_SPANS") or 10_000
        ),
        ge=1,
        validate_default=True,
    )

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# agenta.server_tracing — spans about the Agenta servers themselves, sent to an
# OTLP collector. Separate from product tracing, which goes to Agenta.
# ---------------------------------------------------------------------------


class ServerTracingConfig(BaseModel):
    # OTLP/HTTP base URL, e.g. http://collector:4318. Unset turns server tracing off.
    endpoint: str | None = os.getenv("AGENTA_SERVER_TRACING_ENDPOINT") or None
    # A ratio from 0 to 1, parsed and checked when tracing starts (default 0.1).
    sample_ratio: str | None = os.getenv("AGENTA_SERVER_TRACING_SAMPLE_RATIO") or None

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# agenta.services — code, hook, middleware sub-models.
# ---------------------------------------------------------------------------


_SANDBOX_RUNNER_LOCAL_WARNED = False


class ServicesCodeConfig(BaseModel):
    sandbox_runner: str = (
        os.getenv("AGENTA_SERVICES_CODE_SANDBOX_RUNNER")
        or os.getenv("AGENTA_SERVICES_SANDBOX_RUNNER")
        or "local"
    )

    model_config = ConfigDict(extra="ignore")

    @model_validator(mode="after")
    def _warn_sandbox_runner_mode(self) -> "ServicesCodeConfig":
        global _SANDBOX_RUNNER_LOCAL_WARNED
        if self.sandbox_runner == "local" and not _SANDBOX_RUNNER_LOCAL_WARNED:
            _SANDBOX_RUNNER_LOCAL_WARNED = True
            warnings.warn(
                "AGENTA_SERVICES_CODE_SANDBOX_RUNNER is 'local' (default): code execution "
                "has no sandbox restrictions. Use it only when everyone who can create evaluators is "
                "trusted. Set it to 'daytona' to isolate code from users you do not "
                "fully trust.",
                stacklevel=2,
            )
        return self


class ServicesMiddlewareConfig(BaseModel):
    caching_enabled: bool = (
        os.getenv("AGENTA_SERVICES_MIDDLEWARE_CACHING_ENABLED")
        or os.getenv("AGENTA_SERVICES_MIDDLEWARE_CACHE_ENABLED")
        or "true"
    ).lower() in _TRUTHY

    model_config = ConfigDict(extra="ignore")


class ServicesConfig(BaseModel):
    code: ServicesCodeConfig = ServicesCodeConfig()
    middleware: ServicesMiddlewareConfig = ServicesMiddlewareConfig()

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# agenta.workers
# ---------------------------------------------------------------------------


def _load_csv_env_list(name: str) -> list[str]:
    """Parse `name` as a comma-separated list, trimming blanks. Empty/unset -> []."""
    raw = os.getenv(name) or ""
    return [item.strip() for item in raw.split(",") if item.strip()]


class WorkersConfig(BaseModel):
    """Topology selectors for the merged `worker-streams`/`worker-queues` entrypoints.

    Empty list means "all loops in that family" — see
    docs/design/workers-sprawl/specs.md.
    """

    streams: list[str] = _load_csv_env_list("AGENTA_WORKER_STREAMS")
    queues: list[str] = _load_csv_env_list("AGENTA_WORKER_QUEUES")

    # Where a long-running loop records that it is still turning. A liveness probe
    # then fails when the file goes stale, which is the only way to notice a worker
    # that is alive and no longer working: its process is PID 1 in its container, so
    # the container lifecycle already covers a process that exits, and nothing covers
    # one that stops making progress.
    #
    # Empty means write nothing, which is the default. A deployment that wants the
    # probe sets this and points the probe at the same path, so the writer and the
    # reader can never disagree. The Helm chart does both from one value.
    heartbeat_file: str = os.getenv("AGENTA_HEARTBEAT_FILE") or ""

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# agenta.webhooks
# ---------------------------------------------------------------------------


_EGRESS_INSECURE_WARNED = False


class WebhooksConfig(BaseModel):
    # Same names and order as `default_egress_allowed` in the SDK. Importing the SDK here
    # would load LiteLLM in every process that reads the settings.
    allow_insecure: bool = Field(
        default_factory=lambda: (
            (
                os.getenv("AGENTA_INSECURE_EGRESS_ALLOWED")
                or os.getenv("AGENTA_WEBHOOKS_ALLOW_INSECURE")
                or os.getenv("AGENTA_WEBHOOK_ALLOW_INSECURE")
                or "false"
            ).lower()
            in _TRUTHY
        )
    )

    model_config = ConfigDict(extra="ignore")

    @model_validator(mode="after")
    def _warn_egress_mode(self) -> "WebhooksConfig":
        global _EGRESS_INSECURE_WARNED
        if self.allow_insecure and not _EGRESS_INSECURE_WARNED:
            _EGRESS_INSECURE_WARNED = True
            warnings.warn(
                "AGENTA_INSECURE_EGRESS_ALLOWED is on: webhook/egress targets may include "
                "http and private/loopback/metadata hosts. Unset it, or set it to false, on "
                "a shared/multi-tenant deployment.",
                stacklevel=2,
            )
        return self


# ---------------------------------------------------------------------------
# agenta.redaction
# ---------------------------------------------------------------------------

_REDACTION_LIVE_MODES = {"off", "known"}
_REDACTION_INERT_MODES = {"pattern", "full"}


class RedactionConfig(BaseModel):
    """Online redaction filter mode. Only `off`/`known` are live in Slice 1; `pattern`/`full`
    are declared-but-inert (Slice 2) and behave as `known` with a warning."""

    mode: str = os.getenv("AGENTA_REDACTION_MODE") or "known"

    # Operator additions to the SDK's name/value matchers; the SDK (seed.py) owns the
    # defaults and the merge-onto-default semantics — these are the raw overrides only.
    prefixes: list[str] = _load_csv_env_list("AGENTA_REDACTED_PREFIXES")
    suffixes: list[str] = _load_csv_env_list("AGENTA_REDACTED_SUFFIXES")
    blocklist: list[str] = _load_csv_env_list("AGENTA_REDACTED_BLOCKLIST")
    allowlist: list[str] = _load_csv_env_list("AGENTA_REDACTED_ALLOWLIST")

    model_config = ConfigDict(extra="ignore")

    @model_validator(mode="after")
    def _validate_mode(self) -> "RedactionConfig":
        mode = (self.mode or "known").strip().lower()
        if mode in _REDACTION_INERT_MODES:
            warnings.warn(
                f"AGENTA_REDACTION_MODE={mode} is declared but inert (Slice 2 not shipped); behaving as 'known'.",
                stacklevel=2,
            )
            mode = "known"
        elif mode not in _REDACTION_LIVE_MODES:
            warnings.warn(
                f"AGENTA_REDACTION_MODE={mode!r} is not recognized; behaving as 'known'.",
                stacklevel=2,
            )
            mode = "known"
        self.mode = mode
        return self


# ---------------------------------------------------------------------------
# agenta.sessions
# ---------------------------------------------------------------------------


def _parse_sessions_late_output() -> Literal["quarantine", "reject"]:
    value = (os.getenv("AGENTA_SESSIONS_LATE_OUTPUT") or "quarantine").strip().lower()
    if value in ("quarantine", "reject"):
        return value
    warnings.warn(
        f"AGENTA_SESSIONS_LATE_OUTPUT={value!r} is not recognized; "
        "behaving as 'quarantine'.",
        stacklevel=2,
    )
    return "quarantine"


def _parse_sessions_watchdog_stale_heartbeat_seconds() -> int:
    configured = _parse_optional_positive_int_env(
        "AGENTA_SESSIONS_WATCHDOG_STALE_HEARTBEAT_SECONDS"
    )
    if configured is not None:
        return configured
    return 90


class SessionsRecordsConfig(BaseModel):
    """Durable session-record ingest tuning (server-side history reconstruction)."""

    # How long a record message the worker failed to write sits unacknowledged before the
    # worker claims it back and tries again.
    reclaim_idle_ms: int = Field(
        default_factory=lambda: int(
            os.getenv("AGENTA_RECORDS_RECLAIM_IDLE_MS") or 30_000
        ),
        ge=0,
        validate_default=True,
    )

    # Deliveries after which a record message is dropped instead of retried forever. A message
    # Postgres never accepts would otherwise hold every later message in the group.
    max_deliveries: int = Field(
        default_factory=lambda: int(os.getenv("AGENTA_RECORDS_MAX_DELIVERIES") or 5),
        ge=1,
        validate_default=True,
    )

    model_config = ConfigDict(extra="ignore")


class SessionAttachmentsConfig(BaseModel):
    max_image_bytes: int = int(
        os.getenv("AGENTA_ATTACHMENTS_MAX_IMAGE_BYTES") or 10_485_760
    )
    max_audio_bytes: int = int(
        os.getenv("AGENTA_ATTACHMENTS_MAX_AUDIO_BYTES") or 15_728_640
    )
    max_document_bytes: int = int(
        os.getenv("AGENTA_ATTACHMENTS_MAX_DOCUMENT_BYTES") or 10_485_760
    )
    max_other_bytes: int = int(
        os.getenv("AGENTA_ATTACHMENTS_MAX_OTHER_BYTES") or 10_485_760
    )
    max_per_session_count: int = int(
        os.getenv("AGENTA_ATTACHMENTS_MAX_PER_SESSION_COUNT") or 1000
    )
    max_per_session_bytes: int = int(
        os.getenv("AGENTA_ATTACHMENTS_MAX_PER_SESSION_BYTES") or 268_435_456
    )
    max_pending_per_session: int = int(
        os.getenv("AGENTA_ATTACHMENTS_MAX_PENDING_PER_SESSION") or 20
    )
    pending_ttl_seconds: int = int(
        os.getenv("AGENTA_ATTACHMENTS_PENDING_TTL_SECONDS") or 900
    )
    unreferenced_ttl_seconds: int = int(
        os.getenv("AGENTA_ATTACHMENTS_UNREFERENCED_TTL_SECONDS") or 86_400
    )
    sweep_interval_seconds: int = int(
        os.getenv("AGENTA_ATTACHMENTS_SWEEP_INTERVAL_SECONDS") or 3_600
    )

    model_config = ConfigDict(extra="ignore")


class SessionWatchdogConfig(BaseModel):
    """The execution watchdog: how long a running turn may go silent before it is settled.

    The rule is HEARTBEAT AGE, not lease expiry. The Redis `alive` and `running` keys carry a
    one-hour TTL, so "shortly after the lease expires" would mean an hour after the runner
    died. The runner beats every `heartbeat_interval_seconds` (30) and the beat is mirrored
    onto `session_streams.updated_at`, so the age of that column is the real liveness signal.

    A turn is declared lost when its stream row still claims `is_running` and its last
    heartbeat is older than `stale_heartbeat_seconds`, 90 seconds by default (three missed
    beats).

    Only a turn that still claims `is_running` is eligible. A turn parked for a human sends a
    final beat with `is_running: false` and then stops beating on purpose; that state is
    resumable, not lost, and the watchdog must never end it.

    Raise `stale_heartbeat_seconds` if a healthy deployment settles live turns. Lower it to
    settle a dead turn sooner. It is a plain restart-time setting; nothing else changes.
    """

    # Maximum age of the last heartbeat before a RUNNING turn is declared lost.
    stale_heartbeat_seconds: int = _parse_sessions_watchdog_stale_heartbeat_seconds()

    # How long an ALIVE-but-not-running row (between turns, or parked awaiting a human) is left
    # alone before it is RECLAIMED. That state is resumable, so it is keyed to the 30-minute
    # approval TTL rather than to three missed beats. It does not govern whether such a row owes
    # its turn a terminal record: that question is asked of the records plane on the
    # `stale_heartbeat_seconds` clock, because a durable Stop clears `is_running` before the
    # runner has written its own ending.
    idle_grace_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_WATCHDOG_IDLE_GRACE_SECONDS")
        or 1_800
    )

    # How often the watchdog runs.
    interval_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_WATCHDOG_INTERVAL_SECONDS")
        or 60
    )

    # Rows settled per pass. A backlog drains over successive passes, not one huge commit.
    batch_size: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_WATCHDOG_BATCH_SIZE") or 500
    )

    model_config = ConfigDict(extra="ignore")


class SessionsCommandsConfig(BaseModel):
    """Durable session commands: how a Stop reaches the runner, and how long it may wait.

    `adapter` picks the control-delivery transport behind `ControlDeliveryPort`:

      * `direct` — the API posts the command to the runner's own `/cancel`, over the
        authenticated hop that already carries hard kill. One runner process, no held
        connection, no poll loop. This is the default.
      * `long_poll` — the runner holds a claim request open and the API answers it. Correct for
        two or more runner replicas and for a runner the API cannot reach inbound. Not built in
        this slice; naming it here fails loudly rather than silently falling back.

    `direct` calls one service address, so with two runner replicas behind a load balancer the
    call lands on the right process only by luck. Nothing here guards that, on purpose: the
    detector is exact and lives in the service, where a `not_held` for a session that is alive
    and beating is the wrong-replica failure and nothing else produces it.
    """

    adapter: str = os.getenv("AGENTA_SESSIONS_CONTROL_ADAPTER") or "direct"

    # How long a claimed command may go unreported before the settlement sweep acts. Three
    # heartbeat intervals.
    lease_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_COMMAND_LEASE_SECONDS") or 90
    )
    # Bounds a delivery loop where a runner accepts a command and never reports.
    max_deliveries: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_COMMAND_MAX_DELIVERIES") or 3
    )
    sweep_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_COMMAND_SWEEP_SECONDS") or 10
    )
    # A command nobody ever claimed is a runner that is not there.
    admission_timeout_seconds: int = (
        _parse_optional_positive_int_env(
            "AGENTA_SESSIONS_COMMAND_ADMISSION_TIMEOUT_SECONDS"
        )
        or 90
    )
    # How long the direct call waits for the runner to acknowledge. The runner answers before
    # it cancels anything, so this covers a network hop, not a harness cancel.
    delivery_timeout_seconds: float = float(
        os.getenv("AGENTA_SESSIONS_COMMAND_DELIVERY_TIMEOUT_SECONDS") or 5.0
    )
    model_config = ConfigDict(extra="ignore")


class SessionsConfig(BaseModel):
    """Agenta sessions sub-namespace."""

    late_output: Literal["quarantine", "reject"] = _parse_sessions_late_output()
    attachments: SessionAttachmentsConfig = SessionAttachmentsConfig()
    commands: SessionsCommandsConfig = SessionsCommandsConfig()
    records: SessionsRecordsConfig = SessionsRecordsConfig()
    watchdog: SessionWatchdogConfig = SessionWatchdogConfig()
    # Turns in a row in one session that no person sent. At this count a server input
    # waits in the queue until a person sends a message.
    turns_without_person_limit: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_TURNS_WITHOUT_PERSON_LIMIT")
        or 20
    )
    # Running child sessions of one calling session. `start_session`, and a send that
    # would start a turn in an idle child, are refused at this count.
    child_sessions_limit: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_CHILD_SESSIONS_LIMIT") or 5
    )
    # Levels of child sessions. A session that a person started is level 0, its child
    # is level 1, the child of that child is level 2. `start_session` is refused when
    # the new child would be deeper than this level.
    child_session_depth_limit: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_CHILD_SESSION_DEPTH_LIMIT")
        or 3
    )
    # Queued messages from one calling session in one child session. A send that would
    # queue one more is refused.
    child_queued_messages_limit: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_CHILD_QUEUED_MESSAGES_LIMIT")
        or 3
    )
    # Minutes after a start or a send before the calling session gets the still-running
    # update, when the agent gives no `update_after_minutes`.
    still_running_update_minutes: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_STILL_RUNNING_UPDATE_MINUTES")
        or 30
    )

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# agenta — top-level Agenta core config.
# ---------------------------------------------------------------------------


# The public placeholder the example env files ship with.
PLACEHOLDER_KEY = "replace-me"


def is_unconfigured_key(value: Optional[str]) -> bool:
    """Whether a key is unset, blank, or still the public placeholder."""
    key = (value or "").strip()
    return not key or key == PLACEHOLDER_KEY


def _services_internal_key_from_environment() -> str | None:
    """Read the dedicated runtime proof without accepting public placeholders."""
    runtime_key = (os.getenv("AGENTA_SERVICES_INTERNAL_KEY") or "").strip()

    if is_unconfigured_key(runtime_key):
        return None

    return runtime_key


class AuthCodeRateLimitConfig(BaseModel):
    """Exact per-client-IP limit on the sign-in code and sign-up endpoints.

    The edge rate limit counts per front-end server and approximately, so a slow bot
    creating one account every 30 seconds passed it. One Redis counter per IP is exact.
    """

    enabled: bool = _parse_bool_env("AGENTA_AUTH_CODE_RATE_LIMIT_ENABLED", True)
    requests_per_window: int = (
        _parse_optional_positive_int_env("AGENTA_AUTH_CODE_REQUESTS_PER_WINDOW") or 5
    )
    window_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_AUTH_CODE_WINDOW_SECONDS") or 600
    )
    # Per client IP, codes entered, in a counter apart from the requests above.
    consume_requests_per_window: int = (
        _parse_optional_positive_int_env("AGENTA_AUTH_CODE_CONSUME_REQUESTS_PER_WINDOW")
        or 30
    )
    # Per target e-mail, whatever the client IP. Requests count code creations; resends
    # count code e-mails re-sent, apart from the requests. The device limits count the
    # codes entered on, and the code e-mails re-sent for, one sign-in code device.
    # When Redis does not answer, these limits refuse the request.
    email_requests_per_window: int = (
        _parse_optional_positive_int_env("AGENTA_AUTH_CODE_EMAIL_REQUESTS_PER_WINDOW")
        or 5
    )
    email_requests_per_day: int = (
        _parse_optional_positive_int_env("AGENTA_AUTH_CODE_EMAIL_REQUESTS_PER_DAY")
        or 20
    )
    device_guesses_per_window: int = (
        _parse_optional_positive_int_env("AGENTA_AUTH_CODE_DEVICE_GUESSES_PER_WINDOW")
        or 5
    )
    device_resends_per_window: int = (
        _parse_optional_positive_int_env("AGENTA_AUTH_CODE_DEVICE_RESENDS_PER_WINDOW")
        or 3
    )
    email_resends_per_day: int = (
        _parse_optional_positive_int_env("AGENTA_AUTH_CODE_EMAIL_RESENDS_PER_DAY") or 10
    )
    # Per client IP, discover requests, in a counter of their own.
    discover_requests_per_window: int = (
        _parse_optional_positive_int_env(
            "AGENTA_AUTH_CODE_DISCOVER_REQUESTS_PER_WINDOW"
        )
        or 20
    )

    model_config = ConfigDict(extra="ignore")


def _parse_auth_total_limit_enabled() -> bool:
    """On unless the value is a false word. Any other value keeps the limits on and
    warns once, naming the setting but not the value."""
    name = "AGENTA_AUTH_TOTAL_LIMIT_ENABLED"
    value = (os.getenv(name) or "").strip().lower()
    if value in _FALSY:
        return False
    if value and value not in _TRUTHY:
        warnings.warn(
            f"{name} has a value that is not true or false. It is read as true.",
            stacklevel=2,
        )
    return True


class AuthTotalLimitConfig(BaseModel):
    """Deployment-wide counters on the sign-in routes and on each way a new account is
    made: one counter per route or sign-up path, over all client IPs and e-mail
    addresses. When Redis does not answer, the request is refused.

    A value of 0 refuses every request of that route or path.
    """

    enabled: bool = _parse_auth_total_limit_enabled()

    # Routes, per window: the discover route, the code requests (new codes and
    # resends together) and the codes entered.
    route_window_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_AUTH_TOTAL_ROUTE_WINDOW_SECONDS") or 60
    )
    discover_per_window: int = _parse_non_negative_int_env(
        "AGENTA_AUTH_TOTAL_DISCOVER_PER_WINDOW", 60
    )
    code_requests_per_window: int = _parse_non_negative_int_env(
        "AGENTA_AUTH_TOTAL_CODE_REQUESTS_PER_WINDOW", 30
    )
    code_entries_per_window: int = _parse_non_negative_int_env(
        "AGENTA_AUTH_TOTAL_CODE_ENTRIES_PER_WINDOW", 60
    )

    # New accounts, per window and sign-up path. Each social provider has its own
    # counter with the social value. A new user with a pending invitation counts on
    # the invitation path, whatever the sign-in method.
    signup_window_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_AUTH_TOTAL_SIGNUP_WINDOW_SECONDS")
        or 3600
    )
    signups_email_otp_per_window: int = _parse_non_negative_int_env(
        "AGENTA_AUTH_TOTAL_SIGNUPS_EMAIL_OTP_PER_WINDOW", 20
    )
    signups_email_password_per_window: int = _parse_non_negative_int_env(
        "AGENTA_AUTH_TOTAL_SIGNUPS_EMAIL_PASSWORD_PER_WINDOW", 20
    )
    signups_social_per_window: int = _parse_non_negative_int_env(
        "AGENTA_AUTH_TOTAL_SIGNUPS_SOCIAL_PER_WINDOW", 20
    )
    signups_sso_per_window: int = _parse_non_negative_int_env(
        "AGENTA_AUTH_TOTAL_SIGNUPS_SSO_PER_WINDOW", 50
    )
    signups_invitation_per_window: int = _parse_non_negative_int_env(
        "AGENTA_AUTH_TOTAL_SIGNUPS_INVITATION_PER_WINDOW", 30
    )
    signups_admin_per_window: int = _parse_non_negative_int_env(
        "AGENTA_AUTH_TOTAL_SIGNUPS_ADMIN_PER_WINDOW", 1000
    )
    # New accounts per day on the open paths together: e-mail code, e-mail and
    # password, and social providers. Invitations, organization SSO and the admin
    # route have only their own limits.
    signups_open_per_day: int = _parse_non_negative_int_env(
        "AGENTA_AUTH_TOTAL_SIGNUPS_OPEN_PER_DAY", 200
    )

    model_config = ConfigDict(extra="ignore")


class ApiKeyRefusalLimitConfig(BaseModel):
    """Limit on refused API keys, counted in Redis over all client addresses.

    Each refused key counts once in three fixed windows: all refused keys, the refused
    keys with one key prefix, and the refused keys for one project (the key's project
    when known, else the project the request names). When a counter is above its limit,
    a refused key gets 429 instead of 401. A valid key is never counted and never
    refused by this limit. Above `total`, no new prefix or project counter is made, so
    a client cannot fill Redis with counters.
    """

    enabled: bool = _parse_bool_env("AGENTA_API_KEY_REFUSAL_LIMIT_ENABLED", True)
    window_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_API_KEY_REFUSAL_LIMIT_WINDOW_SECONDS")
        or 600
    )
    per_prefix: int = (
        _parse_optional_positive_int_env("AGENTA_API_KEY_REFUSAL_LIMIT_PER_PREFIX")
        or 20
    )
    per_project: int = (
        _parse_optional_positive_int_env("AGENTA_API_KEY_REFUSAL_LIMIT_PER_PROJECT")
        or 200
    )
    total: int = (
        _parse_optional_positive_int_env("AGENTA_API_KEY_REFUSAL_LIMIT_TOTAL") or 2000
    )

    model_config = ConfigDict(extra="ignore")


class AgentaConfig(BaseModel):
    """Agenta core configuration"""

    web_url: str = os.getenv("AGENTA_WEB_URL") or "http://localhost"
    services_url: str = os.getenv("AGENTA_SERVICES_URL") or "http://localhost/services"
    # Where the API and the workers dial the services container. `services_url` is the
    # address for browsers. The address in force is
    # `effective_services_internal_url` (utils/helpers.py).
    services_internal_url: str | None = (
        os.getenv("AGENTA_SERVICES_INTERNAL_URL", "").strip() or None
    )
    api_url: str = os.getenv("AGENTA_API_URL") or "http://localhost/api"
    api_internal_url: str | None = os.getenv("AGENTA_API_INTERNAL_URL")
    # Every origin this deployment's app is served from, beyond `web_url`.
    #
    # The OAuth callback page posts the consent result to its opener and is refused
    # unless it names that window's exact origin, so a deployment reachable at more than
    # one address had the completion delivered nowhere for everyone not using the one
    # configured address: the dialog waited out its timeout on a connection that was
    # already authorized. One value cannot describe a deployment behind both a tunnel and
    # a local address, which is the ordinary shape of a test or preview stack (D71).
    #
    # Declared rather than inferred: the page could read the address the browser used to
    # reach it, but that comes from the Host header, which the caller sets.
    app_origins: list[str] = _load_csv_env_list("AGENTA_APP_ORIGINS")

    auth_key: str = os.getenv("AGENTA_AUTH_KEY") or ""
    crypt_key: str = os.getenv("AGENTA_CRYPT_KEY") or ""
    # Read only by `entrypoints/secret_data_keys.py`, and only to open what the former
    # AGENTA_CRYPT_KEY protected.
    crypt_key_former: str = os.getenv("AGENTA_CRYPT_KEY_FORMER") or ""
    # The Google Cloud KMS key that wraps the data keys of the stored secrets, as
    # `projects/.../locations/.../keyRings/.../cryptoKeys/...`. Without it, the master key
    # is derived from AGENTA_CRYPT_KEY.
    secrets_kms_key_name: str = (os.getenv("AGENTA_SECRETS_KMS_KEY_NAME") or "").strip()
    # On only while an install moves to or from KMS: secrets that depend on
    # AGENTA_CRYPT_KEY are then accepted next to KMS.
    secrets_local_key_allowed: bool = (
        os.getenv("AGENTA_SECRETS_LOCAL_KEY_ALLOWED") or "false"
    ).strip().lower() in _TRUTHY
    # The two keys of the private port. The admin key opens the admin routes (accounts,
    # billing). The maintenance key opens the routes that the scheduled jobs call.
    # Neither opens the other class. Only the API holds the admin key; the API and cron
    # hold the maintenance key.
    admin_key: str = os.getenv("AGENTA_ADMIN_KEY") or ""
    maintenance_key: str = os.getenv("AGENTA_MAINTENANCE_KEY") or ""
    # Signs the first token of each run, with the key id `secret-token-1`, and verifies the
    # tokens that name it. Required, and held by the API and the two workers only.
    # `auth_key` signs and verifies only the runs that started before it.
    secret_token_key: str = os.getenv("AGENTA_SECRET_TOKEN_KEY") or ""
    # Shared secret that proves a caller IS the platform runtime (the workflow service),
    # as opposed to a browser or an ApiKey holder reaching the same public route. Only a
    # caller holding it can be issued a credential that reads write-only secret values.
    # This is deliberately separate from the administrator key: deployments must opt in
    # by configuring the same dedicated value on the API and platform services. NEVER
    # sent to the runner or into a sandbox.
    services_internal_key: str | None = _services_internal_key_from_environment()
    # Lets the services container run evaluator code with the `local` or `restricted` runner
    # and the runner enable the `local` provider: user code then runs inside a platform
    # container with no sandbox. Allowed when unset, so an install without a sandbox vendor
    # keeps working. Any value that is not a true value turns it off: those processes then
    # refuse to start with such a runner or provider. Agenta cloud must turn it off: the API
    # refuses to start there while it is allowed (`validate_unsandboxed_code_setting`).
    # The same parsing as the services container and the runner: only a missing or exactly
    # empty value takes the default, and the value is compared as it is, with no trimming
    # (Python and JavaScript trim different characters). So spaces or any other typo turn
    # it off in every reader.
    unsandboxed_code_allowed: bool = (
        os.getenv("AGENTA_UNSANDBOXED_CODE_ALLOWED") or "true"
    ).lower() in {"true", "1", "yes", "on"}

    access: AccessConfig = AccessConfig()
    accounts: AccountsConfig = AccountsConfig()
    ai_services: AIServicesConfig = AIServicesConfig()
    api: ApiConfig = ApiConfig()
    api_key_refusal_limit: ApiKeyRefusalLimitConfig = ApiKeyRefusalLimitConfig()
    auth_code_rate_limit: AuthCodeRateLimitConfig = AuthCodeRateLimitConfig()
    auth_total_limit: AuthTotalLimitConfig = AuthTotalLimitConfig()
    billing: BillingConfig = BillingConfig()
    logging: LoggingConfig = LoggingConfig()
    otlp: OTLPConfig = OTLPConfig()
    redaction: RedactionConfig = RedactionConfig()
    server_tracing: ServerTracingConfig = ServerTracingConfig()
    services: ServicesConfig = ServicesConfig()
    sessions: SessionsConfig = SessionsConfig()
    webhooks: WebhooksConfig = WebhooksConfig()
    workers: WorkersConfig = WorkersConfig()

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# alembic
# ---------------------------------------------------------------------------


class AlembicConfig(BaseModel):
    """Database migration configuration"""

    auto_migrations: bool = (
        os.getenv("ALEMBIC_AUTO_MIGRATIONS")
        or os.getenv("AGENTA_AUTO_MIGRATIONS")
        or "true"
    ).lower() in _TRUTHY

    cfg_path_core: str = (
        os.getenv("ALEMBIC_CFG_PATH_CORE")
        or "/app/ee/databases/postgres/migrations/core/alembic.ini"
    )
    cfg_path_tracing: str = (
        os.getenv("ALEMBIC_CFG_PATH_TRACING")
        or "/app/ee/databases/postgres/migrations/tracing/alembic.ini"
    )

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# channels.slack — the Agenta-owned Slack app (hosted install), one
# deployment's credentials, never a project's. See channels/adapters/slack.
# ---------------------------------------------------------------------------


class ChannelsSlackConfig(BaseModel):
    client_id: str | None = os.getenv("SLACK_CLIENT_ID")
    client_secret: str | None = os.getenv("SLACK_CLIENT_SECRET")
    signing_secret: str | None = os.getenv("SLACK_SIGNING_SECRET")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(self.client_id and self.client_secret and self.signing_secret)


# ---------------------------------------------------------------------------
# channels.telegram — the Agenta-owned Telegram bot (hosted bind), one
# deployment's bot, shared by every project. A custom bot uses a per-project
# token in the vault instead; these are only for the hosted bot.
# ---------------------------------------------------------------------------


class ChannelsTelegramConfig(BaseModel):
    # One shared bot token for the whole deployment, never a project's.
    bot_token: str | None = os.getenv("TELEGRAM_HOSTED_BOT_TOKEN")
    # The @username of the hosted bot, for the deep link t.me/<username>.
    bot_username: str | None = os.getenv("TELEGRAM_HOSTED_BOT_USERNAME")
    # The secret token Telegram echoes on every hosted webhook call, set once
    # per deployment at setWebhook time; the ingress verifies it before it
    # consumes a bind token or writes anything.
    webhook_secret: str | None = os.getenv("TELEGRAM_HOSTED_WEBHOOK_SECRET")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        # A username is required too: without it the deep link degrades to
        # https://t.me/?start=... , which connects nothing.
        return bool(self.bot_token and self.webhook_secret and self.bot_username)


# ---------------------------------------------------------------------------
# channels.whatsapp — Meta's WhatsApp Cloud API. Each connection brings its own
# number, token and app secret; the deployment only chooses the Graph API base.
# ---------------------------------------------------------------------------


class ChannelsWhatsAppConfig(BaseModel):
    # The versioned Graph API base. Overridable so a local stack can point the
    # adapter at a fake Graph API instead of Meta.
    graph_api_url: str = (
        os.getenv("WHATSAPP_GRAPH_API_URL") or "https://graph.facebook.com/v24.0"
    )

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# channels.embed — the public chat widget. Its ingress has no Agenta login,
# so it limits itself: per embed, per visitor key, and per request size.
# ---------------------------------------------------------------------------


class ChannelsEmbedConfig(BaseModel):
    requests_per_minute_per_embed: int = Field(
        default_factory=lambda: (
            _parse_optional_positive_int_env(
                "AGENTA_CHANNELS_EMBED_REQUESTS_PER_MINUTE_PER_EMBED"
            )
            or 600
        )
    )
    requests_per_minute_per_key: int = Field(
        default_factory=lambda: (
            _parse_optional_positive_int_env(
                "AGENTA_CHANNELS_EMBED_REQUESTS_PER_MINUTE_PER_KEY"
            )
            or 30
        )
    )
    # The four visitor read routes. Larger than the ingress buckets: the
    # widget polls the list after a first message and reconnects the stream.
    read_requests_per_minute_per_embed: int = Field(
        default_factory=lambda: (
            _parse_optional_positive_int_env(
                "AGENTA_CHANNELS_EMBED_READ_REQUESTS_PER_MINUTE_PER_EMBED"
            )
            or 6000
        )
    )
    read_requests_per_minute_per_key: int = Field(
        default_factory=lambda: (
            _parse_optional_positive_int_env(
                "AGENTA_CHANNELS_EMBED_READ_REQUESTS_PER_MINUTE_PER_KEY"
            )
            or 240
        )
    )
    # Open live streams per embed in one API process (each holds a Redis
    # connection). Over the cap the widget gets a 429 and retries.
    max_live_streams_per_embed: int = Field(
        default_factory=lambda: (
            _parse_optional_positive_int_env(
                "AGENTA_CHANNELS_EMBED_MAX_LIVE_STREAMS_PER_EMBED"
            )
            or 200
        )
    )
    # Applies to the message text and to the serialized host context.
    max_message_chars: int = Field(
        default_factory=lambda: (
            _parse_optional_positive_int_env("AGENTA_CHANNELS_EMBED_MAX_MESSAGE_CHARS")
            or 10000
        )
    )
    # Uploads ride in the request body as base64 and stay in the inbox row.
    max_file_bytes: int = Field(
        default_factory=lambda: (
            _parse_optional_positive_int_env("AGENTA_CHANNELS_EMBED_MAX_FILE_BYTES")
            or 5 * 1024 * 1024
        )
    )

    model_config = ConfigDict(extra="ignore")


class ChannelsConfig(BaseModel):
    slack: ChannelsSlackConfig = ChannelsSlackConfig()
    telegram: ChannelsTelegramConfig = ChannelsTelegramConfig()
    whatsapp: ChannelsWhatsAppConfig = ChannelsWhatsAppConfig()
    embed: ChannelsEmbedConfig = ChannelsEmbedConfig()

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# cloudflare.turnstile
# ---------------------------------------------------------------------------


class CloudflareTurnstileConfig(BaseModel):
    site_key: str | None = os.getenv("CLOUDFLARE_TURNSTILE_SITE_KEY")
    secret_key: str | None = os.getenv("CLOUDFLARE_TURNSTILE_SECRET_KEY")
    allowed_hostnames_raw: str = (
        os.getenv("CLOUDFLARE_TURNSTILE_ALLOWED_HOSTNAMES") or ""
    )
    # Turnstile `action` values the API accepts. Empty accepts any action.
    allowed_actions: set = _comma_set("CLOUDFLARE_TURNSTILE_ALLOWED_ACTIONS")
    # On, the bot check never turns itself off: missing keys refuse every check. Any
    # value other than unset, empty or a false word (`_FALSY`) turns it on,
    # so a typo cannot turn the requirement off.
    required: bool = _parse_fail_closed_bool_env("CLOUDFLARE_TURNSTILE_REQUIRED")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        """Turnstile enabled if both site and secret keys are configured."""
        return bool(self.site_key and self.secret_key)

    @property
    def misconfigured(self) -> bool:
        """Turnstile is required, or only one of its two keys is set, and it cannot
        run. The bot check then refuses instead of turning itself off."""
        if self.enabled:
            return False
        return self.required or bool(self.site_key or self.secret_key)

    @property
    def allowed_hostnames(self) -> set[str]:
        """Expected hostnames for successful Turnstile verifications."""
        configured_hostnames = {
            hostname.strip().lower()
            for hostname in self.allowed_hostnames_raw.split(",")
            if hostname.strip()
        }
        if configured_hostnames:
            return configured_hostnames

        derived_hostnames = set()
        for candidate_url in (env.agenta.web_url, env.agenta.api_url):
            try:
                parsed = urlparse(
                    candidate_url
                    if "://" in candidate_url
                    else f"https://{candidate_url}"
                )
            except Exception:
                continue

            hostname = (parsed.hostname or "").strip().lower()
            if hostname and hostname not in {"localhost", "127.0.0.1", "::1"}:
                derived_hostnames.add(hostname)

        return derived_hostnames


class CloudflareConfig(BaseModel):
    turnstile: CloudflareTurnstileConfig = CloudflareTurnstileConfig()

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# composio
# ---------------------------------------------------------------------------


# The REST scope discovery and execution have to agree on (#5174). Named, because it is the
# value the code ships and a deployment may override, and a test that reads the field default
# instead reads whatever COMPOSIO_API_URL says in the shell it runs in (D95).
COMPOSIO_DEFAULT_API_URL = "https://backend.composio.dev/api/v3.1"


def composio_api_url() -> str:
    """The Composio REST scope: the deployment's override, else the shipped default."""
    return os.getenv("COMPOSIO_API_URL") or COMPOSIO_DEFAULT_API_URL


class ComposioConfig(BaseModel):
    """Composio integration configuration"""

    api_key: str | None = os.getenv("COMPOSIO_API_KEY")
    # The Composio organization key. Set, every Agenta organization gets its own Composio
    # project, made on first use. Only the API reads it, and only to make a
    # project and its key. Unset, every call uses `api_key` (one shared project).
    org_api_key: str | None = os.getenv("COMPOSIO_ORG_API_KEY")
    # Outbound IPs or CIDRs allowed to use newly created per-organization project keys.
    project_key_allowed_ips: list[str] = Field(
        default_factory=lambda: _load_csv_env_list("COMPOSIO_PROJECT_KEY_ALLOWED_IPS")
    )
    api_url: str = composio_api_url()
    # Dev: when set, unknown-trigger drops log at WARNING instead of INFO.
    webhook_target: str | None = os.getenv("COMPOSIO_WEBHOOK_TARGET")
    # Override the registered webhook URL. Composio requires public HTTPS; in dev
    # (http://localhost) the tunnel delivers over WebSocket, so this only needs to
    # be a valid public HTTPS placeholder to mint the subscription's secret.
    webhook_url: str | None = os.getenv("COMPOSIO_WEBHOOK_URL")
    # Bounded replay/freshness window (seconds) for inbound webhook-timestamp; also
    # the TTL for the webhook-id dedup entry.
    webhook_replay_window_seconds: int = int(
        os.getenv("COMPOSIO_WEBHOOK_REPLAY_WINDOW_SECONDS") or 300
    )
    # Full trigger-types and tool catalogs: project-agnostic cache TTL + whole-fetch
    # deadline. Both crawl the same Composio catalog surface.
    catalog_cache_ttl_seconds: int = int(
        os.getenv("COMPOSIO_CATALOG_CACHE_TTL_SECONDS") or 24 * 60 * 60
    )
    catalog_fetch_deadline_seconds: float = float(
        os.getenv("COMPOSIO_CATALOG_FETCH_DEADLINE_SECONDS") or 30
    )

    @property
    def enabled(self) -> bool:
        """Composio enabled if API key is present"""
        return bool(self.api_key)

    @property
    def project_per_organization(self) -> bool:
        """Whether new connections go to a Composio project of their own organization."""
        return self.enabled and bool(self.org_api_key)

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# Gateway mocks
# ---------------------------------------------------------------------------


class MockGatewaysConfig(BaseModel):
    """Development-only gateway mock configuration.

    The URLs have safe defaults so the compose services can share one image, but generated
    gateway entries are opt-in.  A production process must therefore not accidentally expose
    an endpoint merely because a Docker DNS name happens to resolve.
    """

    enabled: bool = _parse_bool_env("AGENTA_GATEWAYS_MOCKS_ENABLED", default=False)

    llm_url: str = os.getenv(
        "AGENTA_MOCK_LLM_GATEWAY_URL", "http://mock-llm-gateway:9091"
    )
    mcp_url: str = os.getenv(
        "AGENTA_MOCK_MCP_GATEWAY_URL", "http://mock-mcp-gateway:9092"
    )
    # The address the mock OAuth issuer publishes itself under, for the case where that has
    # to differ from the Docker address above: a browser completing the consent flow cannot
    # resolve a container name, so a tunnelled stack points this at its public HTTPS address.
    # Empty means "the address the gateway dials", which is every stack with no browser leg.
    mcp_public_url: str = os.getenv("AGENTA_MOCK_MCP_GATEWAY_PUBLIC_URL", "")
    upstream_token: str = os.getenv(
        "AGENTA_GATEWAYS_MOCKS_UPSTREAM_TOKEN", "agenta-gateway-mock-token"
    )
    # The header-authenticated mock MCP surface, which is the only one a person can drive
    # from a browser to reach the connect journey's API-key screen. The bearer profile on
    # `/` is selected by a request header nothing but a test sends, and `/oauth/mcp`
    # publishes OAuth metadata, so neither produces the 401-without-metadata a key server
    # answers with.
    #
    # Both halves are configurable so a stack can move them, and both have defaults so the
    # QA runbook can name one pair. The name is what an endpoint's credential binding
    # names, as a header or a query parameter; the surface also accepts the value as
    # `Authorization: Bearer <value>` and as the password of `Authorization: Basic`.
    mcp_key_header: str = os.getenv("AGENTA_MOCK_MCP_GATEWAY_KEY_HEADER", "X-Api-Key")
    mcp_key_value: str = os.getenv("AGENTA_MOCK_MCP_GATEWAY_KEY", "agenta-mock-mcp-key")

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# MCP adapter
# ---------------------------------------------------------------------------


class GatewayEgressConfig(BaseModel):
    """Whether the gateway's outbound boundary (`core/gateways/egress.py`) enforces.

    Separate from `AGENTA_INSECURE_EGRESS_ALLOWED`, which governs webhook delivery, OIDC
    issuer probes and provider-endpoint checks. The gateway does not inherit that switch: its
    targets are tenant data
    and upstream-supplied URLs reached with a provider credential attached, so the range
    check and the https requirement are on unless an operator turns them off deliberately.

    Turning this on does not open every internal address by accident on a dev stack: the
    narrower escape hatches are `AGENTA_MCP_GATEWAY_HOST_ALLOWLIST` and the mock upstreams
    admitted while `AGENTA_GATEWAYS_MOCKS_ENABLED` is on.

    The same boundary applies to a workflow or evaluator revision whose `url` is not under
    `AGENTA_SERVICES_URL`, so this flag and `AGENTA_MCP_GATEWAY_HOST_ALLOWLIST` are also how
    an operator lets custom workflows on a private network or plain http be called.
    """

    insecure_allowed: bool = _parse_bool_env(
        "AGENTA_GATEWAYS_INSECURE_EGRESS_ALLOWED", default=False
    )

    model_config = ConfigDict(extra="ignore")


class GatewayCredentialsConfig(BaseModel):
    """How long the sandbox-scoped gateway credential a run carries stays valid.

    Its own lifetime, separate from the 15 minutes every other secret token gets, because
    the two are bounded by different things. An ordinary secret token is handed to a browser
    or a short server-to-server hop and a short life is the point of it. This one is minted
    once when a run's connections resolve and is then held INSIDE a sandbox for as long as
    the turn lasts: nothing re-mints it mid-turn and nothing delivers a new one, so its
    lifetime is a hard ceiling on how long an agent may use a gateway MCP server or the LLM
    gateway. At 15 minutes a single long turn lost both partway through.

    43200 (12h) matches `MountsConfig.credentials_ttl_seconds`, and for the same reason: it
    has to sit above the runner's total run deadline, or the credential dies under a turn
    that was still allowed to be running.

    The run credential deadline (`RunCredentialConfig`) ends it sooner: the credential is
    signed from a run credential and never expires after that run's deadline.
    """

    ttl_seconds: int = Field(
        default_factory=lambda: (
            _parse_optional_positive_int_env("AGENTA_GATEWAYS_CREDENTIALS_TTL_SECONDS")
            or 43200
        )
    )

    model_config = ConfigDict(extra="ignore")


class RunCredentialConfig(BaseModel):
    """How long one run may keep renewing its credential: the run credential deadline.

    A secret token lives 15 minutes and its holder renews it. The first token of a run
    gets a run credential deadline, this many seconds after it is signed, and every
    renewal and every credential made from it carries the same one. No token of the run
    is valid after it, so a run cannot renew past it.

    43200 (12h) sits above the runner's total run deadline
    (`RunnerConfig.run_total_timeout_ms`, 11h). The API refuses to start when it does not
    (`validate_run_credential_deadline`).
    """

    deadline_seconds: int = Field(
        default_factory=lambda: (
            _parse_optional_positive_int_env("AGENTA_RUN_CREDENTIAL_DEADLINE_SECONDS")
            or 43200
        )
    )

    model_config = ConfigDict(extra="ignore")


class LLMGatewayConfig(BaseModel):
    """Whether this deployment serves the LLM gateway plane at all.

    The product switch, not a security or mock escape hatch: with it off the API refuses
    every LLM gateway route and the agent SDK resolves a model the way it did before the
    gateway existed, by reading the project's vault key and injecting it into the sandbox.
    Default on, so a provider key stays out of the sandbox. `AGENTA_LLM_GATEWAY_ENABLED=false`
    turns it off.

    The API is the authority. The SDK carries no matching flag of its own: it learns the
    plane is off from the refusal this flag produces (`llm_gateway_disabled`), so one
    deployment cannot end up with a runtime routing through a gateway the API has closed.
    """

    enabled: bool = _parse_bool_env("AGENTA_LLM_GATEWAY_ENABLED", default=True)

    # The platform's own Vertex AI account, which the `builtin/agenta` endpoint serves its
    # models from. The endpoint exists only when the service-account document and the project
    # are both set.
    vertex_sa_json_b64: str | None = (
        os.getenv("AGENTA_LLM_GATEWAY_VERTEX_SA_JSON_B64") or None
    )
    vertex_project: str | None = os.getenv("AGENTA_LLM_GATEWAY_VERTEX_PROJECT") or None
    # Send `builtin/agenta` calls on Vertex's Priority PayGo tier instead of Standard. Google
    # bills Priority above Standard and the wallet still charges Standard rates, so the
    # platform pays the difference. On staging it cut stalls by about two thirds, not to zero.
    vertex_priority: bool = _parse_bool_env(
        "AGENTA_LLM_GATEWAY_VERTEX_PRIORITY", default=False
    )

    model_config = ConfigDict(extra="ignore")

    @property
    def vertex_configured(self) -> bool:
        return bool(self.vertex_sa_json_b64 and self.vertex_project)


class MCPGatewayConfig(BaseModel):
    """The MCP gateway plane: whether it serves, and its outbound-guard escape hatch.

    `enabled` is the operator's kill switch, default on, because the MCP gateway is the
    feature this release ships. Off, the API refuses every MCP gateway route, the settings
    navigation hides the MCP endpoints tab, and an agent run dials its declared MCP servers
    directly with the named secrets the runtime already injects — the pre-gateway behavior.

    `host_allowlist` mirrors the runner's `AGENTA_AGENT_MCPS_HOST_ALLOWLIST`: a `custom` MCP
    server whose host is listed here skips the SSRF guard (`core/webhooks/utils.py`)
    entirely, so a self-hoster can reach one known internal server without disabling the
    guard globally via AGENTA_INSECURE_EGRESS_ALLOWED. The list applies to every target of
    the gateway egress boundary, custom workflow service URLs included."""

    enabled: bool = _parse_bool_env("AGENTA_MCP_GATEWAY_ENABLED", default=True)

    host_allowlist: list[str] = _load_csv_env_list("AGENTA_MCP_GATEWAY_HOST_ALLOWLIST")

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# crisp
# ---------------------------------------------------------------------------


class CrispConfig(BaseModel):
    """Crisp Chat configuration"""

    website_id: str | None = os.getenv("CRISP_WEBSITE_ID")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        """Crisp enabled if website ID present"""
        return bool(self.website_id)


# ---------------------------------------------------------------------------
# daytona
# ---------------------------------------------------------------------------


class DaytonaConfig(BaseModel):
    api_key: str | None = os.getenv("DAYTONA_API_KEY")
    api_url: str | None = os.getenv("DAYTONA_API_URL")
    # Code-evaluator override first, then the snapshot shared with the agent runner.
    snapshot: str | None = os.getenv("DAYTONA_SNAPSHOT_CODE") or os.getenv(
        "DAYTONA_SNAPSHOT"
    )
    target: str | None = os.getenv("DAYTONA_TARGET")

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# docker
# ---------------------------------------------------------------------------


class DockerConfig(BaseModel):
    """Docker runtime configuration"""

    network_mode: str = os.getenv("DOCKER_NETWORK_MODE") or "bridge"

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# identity — OIDC providers grouped by vendor.
# ---------------------------------------------------------------------------


class IdentityAppleConfig(BaseModel):
    client_id: str | None = os.getenv("APPLE_OAUTH_CLIENT_ID")
    client_secret: str | None = os.getenv("APPLE_OAUTH_CLIENT_SECRET")
    key_id: str | None = os.getenv("APPLE_KEY_ID")
    private_key: str | None = os.getenv("APPLE_PRIVATE_KEY")
    team_id: str | None = os.getenv("APPLE_TEAM_ID")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(
            self.client_id
            and (
                self.client_secret
                or (self.key_id and self.team_id and self.private_key)
            )
        )


class IdentityAzureADConfig(BaseModel):
    client_id: str | None = os.getenv("AZURE_AD_OAUTH_CLIENT_ID") or os.getenv(
        "ACTIVE_DIRECTORY_OAUTH_CLIENT_ID"
    )
    client_secret: str | None = os.getenv("AZURE_AD_OAUTH_CLIENT_SECRET") or os.getenv(
        "ACTIVE_DIRECTORY_OAUTH_CLIENT_SECRET"
    )
    directory_id: str | None = os.getenv("AZURE_AD_DIRECTORY_ID") or os.getenv(
        "ACTIVE_DIRECTORY_DIRECTORY_ID"
    )

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(self.client_id and self.client_secret and self.directory_id)


class IdentityBitbucketConfig(BaseModel):
    client_id: str | None = os.getenv("BITBUCKET_OAUTH_CLIENT_ID")
    client_secret: str | None = os.getenv("BITBUCKET_OAUTH_CLIENT_SECRET")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(self.client_id and self.client_secret)


class IdentityBoxySamlConfig(BaseModel):
    client_id: str | None = os.getenv("BOXY_SAML_OAUTH_CLIENT_ID")
    client_secret: str | None = os.getenv("BOXY_SAML_OAUTH_CLIENT_SECRET")
    url: str | None = os.getenv("BOXY_SAML_URL")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(self.client_id and self.client_secret and self.url)


class IdentityDiscordConfig(BaseModel):
    client_id: str | None = os.getenv("DISCORD_OAUTH_CLIENT_ID")
    client_secret: str | None = os.getenv("DISCORD_OAUTH_CLIENT_SECRET")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(self.client_id and self.client_secret)


class IdentityFacebookConfig(BaseModel):
    client_id: str | None = os.getenv("FACEBOOK_OAUTH_CLIENT_ID")
    client_secret: str | None = os.getenv("FACEBOOK_OAUTH_CLIENT_SECRET")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(self.client_id and self.client_secret)


class IdentityGithubConfig(BaseModel):
    client_id: str | None = os.getenv("GITHUB_OAUTH_CLIENT_ID")
    client_secret: str | None = os.getenv("GITHUB_OAUTH_CLIENT_SECRET")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(self.client_id and self.client_secret)


class IdentityGitlabConfig(BaseModel):
    base_url: str | None = os.getenv("GITLAB_BASE_URL")
    client_id: str | None = os.getenv("GITLAB_OAUTH_CLIENT_ID")
    client_secret: str | None = os.getenv("GITLAB_OAUTH_CLIENT_SECRET")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(self.client_id and self.client_secret)


class IdentityGoogleConfig(BaseModel):
    client_id: str | None = os.getenv("GOOGLE_OAUTH_CLIENT_ID")
    client_secret: str | None = os.getenv("GOOGLE_OAUTH_CLIENT_SECRET")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(self.client_id and self.client_secret)


class IdentityGoogleWorkspacesConfig(BaseModel):
    client_id: str | None = os.getenv("GOOGLE_WORKSPACES_OAUTH_CLIENT_ID")
    client_secret: str | None = os.getenv("GOOGLE_WORKSPACES_OAUTH_CLIENT_SECRET")
    hd: str | None = os.getenv("GOOGLE_WORKSPACES_HD")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(self.client_id and self.client_secret)


class IdentityLinkedinConfig(BaseModel):
    client_id: str | None = os.getenv("LINKEDIN_OAUTH_CLIENT_ID")
    client_secret: str | None = os.getenv("LINKEDIN_OAUTH_CLIENT_SECRET")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(self.client_id and self.client_secret)


class IdentityOktaConfig(BaseModel):
    client_id: str | None = os.getenv("OKTA_OAUTH_CLIENT_ID")
    client_secret: str | None = os.getenv("OKTA_OAUTH_CLIENT_SECRET")
    domain: str | None = os.getenv("OKTA_DOMAIN")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(self.client_id and self.client_secret and self.domain)


class IdentityTwitterConfig(BaseModel):
    client_id: str | None = os.getenv("TWITTER_OAUTH_CLIENT_ID")
    client_secret: str | None = os.getenv("TWITTER_OAUTH_CLIENT_SECRET")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(self.client_id and self.client_secret)


class IdentityConfig(BaseModel):
    apple: IdentityAppleConfig = IdentityAppleConfig()
    azure_ad: IdentityAzureADConfig = IdentityAzureADConfig()
    bitbucket: IdentityBitbucketConfig = IdentityBitbucketConfig()
    boxy_saml: IdentityBoxySamlConfig = IdentityBoxySamlConfig()
    discord: IdentityDiscordConfig = IdentityDiscordConfig()
    facebook: IdentityFacebookConfig = IdentityFacebookConfig()
    github: IdentityGithubConfig = IdentityGithubConfig()
    gitlab: IdentityGitlabConfig = IdentityGitlabConfig()
    google: IdentityGoogleConfig = IdentityGoogleConfig()
    google_workspaces: IdentityGoogleWorkspacesConfig = IdentityGoogleWorkspacesConfig()
    linkedin: IdentityLinkedinConfig = IdentityLinkedinConfig()
    okta: IdentityOktaConfig = IdentityOktaConfig()
    twitter: IdentityTwitterConfig = IdentityTwitterConfig()

    model_config = ConfigDict(extra="ignore")

    @property
    def any_oidc_enabled(self) -> bool:
        return (
            self.apple.enabled
            or self.azure_ad.enabled
            or self.bitbucket.enabled
            or self.boxy_saml.enabled
            or self.discord.enabled
            or self.facebook.enabled
            or self.github.enabled
            or self.gitlab.enabled
            or self.google.enabled
            or self.google_workspaces.enabled
            or self.linkedin.enabled
            or self.okta.enabled
            or self.twitter.enabled
        )


# ---------------------------------------------------------------------------
# license — the self-hosted license key. `AGENTA_LICENSE` is only the database prefix.
# ---------------------------------------------------------------------------


class LicenseConfig(BaseModel):
    """License key set by the operator. It takes priority over a key added in the app."""

    key: str | None = (os.getenv("AGENTA_LICENSE_KEY") or "").strip() or None

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# llm — provider API keys (top-level by vendor).
# ---------------------------------------------------------------------------


class LLMConfig(BaseModel):
    """LLM Provider API Keys configuration"""

    alephalpha: str = os.getenv("ALEPHALPHA_API_KEY", "")
    anthropic: str = os.getenv("ANTHROPIC_API_KEY", "")
    anyscale: str = os.getenv("ANYSCALE_API_KEY", "")
    cohere: str = os.getenv("COHERE_API_KEY", "")
    deepinfra: str = os.getenv("DEEPINFRA_API_KEY", "")
    gemini: str = os.getenv("GEMINI_API_KEY", "")
    groq: str = os.getenv("GROQ_API_KEY", "")
    mistral: str = os.getenv("MISTRAL_API_KEY", "")
    openai: str = os.getenv("OPENAI_API_KEY", "")
    openrouter: str = os.getenv("OPENROUTER_API_KEY", "")
    perplexityai: str = os.getenv("PERPLEXITYAI_API_KEY", "")
    togetherai: str = os.getenv("TOGETHERAI_API_KEY", "")
    minimax: str = os.getenv("MINIMAX_API_KEY", "")
    xai: str = os.getenv("XAI_API_KEY", "")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled_providers(self) -> list[str]:
        """Return list of enabled LLM providers"""
        return [
            name
            for name in [
                "alephalpha",
                "anthropic",
                "anyscale",
                "cohere",
                "deepinfra",
                "gemini",
                "groq",
                "mistral",
                "openai",
                "openrouter",
                "perplexityai",
                "togetherai",
                "minimax",
                "xai",
            ]
            if getattr(self, name)
        ]


# ---------------------------------------------------------------------------
# loops
# ---------------------------------------------------------------------------


class LoopsConfig(BaseModel):
    """Loops email marketing configuration"""

    api_key: str | None = os.getenv("LOOPS_API_KEY")

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        """Loops enabled if API key present"""
        return bool(self.api_key)


# ---------------------------------------------------------------------------
# runner — agent runner sidecar (services/runner). Node-process config; documented
# here for the canonical env-var mapping even though the runner reads process.env
# directly (it is a separate Node process, not this Python process).
# ---------------------------------------------------------------------------


_SANDBOX_LOCAL_WARNED = False

# Sandbox providers this runner can provision. Kept in lockstep with the runner's
# KNOWN_SANDBOX_PROVIDER_IDS and the SDK's KNOWN_SANDBOX_PROVIDERS so all three readers agree.
_KNOWN_SANDBOX_PROVIDERS = ("local", "daytona", "inprocess")


def _parse_enabled_sandbox_providers(raw: Optional[str]) -> List[str]:
    """Parse ``AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS`` with the runner's rules.

    Unset -> ``["local"]``; explicit empty invalid; ids normalized lowercase; unknown and
    duplicate ids invalid. Reimplements the TypeScript runner parser so the API's provider
    pre-filter matches the runner's final authority (runner-selfhosting-cleanup/interface.md
    sections 2 and 4).
    """
    if raw is None:
        return ["local"]
    trimmed = raw.strip()
    if trimmed == "":
        raise ValueError(
            "AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS is set but empty; unset it for the "
            "default 'local', or list at least one provider."
        )
    ids = [part.strip().lower() for part in trimmed.split(",")]
    seen: set = set()
    for provider_id in ids:
        if provider_id == "":
            raise ValueError(
                f"AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS has an empty entry in '{trimmed}'."
            )
        if provider_id not in _KNOWN_SANDBOX_PROVIDERS:
            raise ValueError(
                f"AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS lists unknown provider "
                f"'{provider_id}'; known: {', '.join(_KNOWN_SANDBOX_PROVIDERS)}."
            )
        if provider_id in seen:
            raise ValueError(
                f"AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS lists provider '{provider_id}' "
                f"more than once."
            )
        seen.add(provider_id)
    return ids


def _parse_default_sandbox_provider(raw: Optional[str], enabled: List[str]) -> str:
    """Parse ``AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER``; unset -> ``local``; must be enabled."""
    value = (raw or "").strip().lower() or "local"
    if value not in _KNOWN_SANDBOX_PROVIDERS:
        raise ValueError(
            f"AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER is unknown provider '{value}'; "
            f"known: {', '.join(_KNOWN_SANDBOX_PROVIDERS)}."
        )
    if value not in enabled:
        raise ValueError(
            f"AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER '{value}' is not in the enabled set "
            f"[{', '.join(enabled)}]."
        )
    return value


def _with_implied_sandbox_providers(ids: List[str]) -> List[str]:
    """``inprocess`` is enabled wherever ``daytona`` is (the runner's withImpliedProviders)."""
    if "daytona" in ids and "inprocess" not in ids:
        return [*ids, "inprocess"]
    return list(ids)


def _enabled_sandbox_providers_default() -> List[str]:
    return _with_implied_sandbox_providers(
        _parse_enabled_sandbox_providers(
            os.getenv("AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS")
        )
    )


def _default_sandbox_provider_default() -> str:
    return _parse_default_sandbox_provider(
        os.getenv("AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER"),
        _enabled_sandbox_providers_default(),
    )


class RunnerConfig(BaseModel):
    """Agent runner (services/runner) sidecar configuration."""

    concurrency_limit: int = int(os.getenv("AGENTA_RUNNER_CONCURRENCY_LIMIT") or "1000")

    # The sandbox-provider registry the runner and API share. `local` is unconfined host bash —
    # not a tenant boundary; enabled by default for zero-config self-host. Canonical declaration;
    # services/oss and the SDK read the same variables directly with the same rules.
    enabled_sandbox_providers: List[str] = Field(
        default_factory=_enabled_sandbox_providers_default
    )
    default_sandbox_provider: str = Field(
        default_factory=_default_sandbox_provider_default
    )

    # Direct API -> runner hop for `kill` (W7.3): the same base URL and shared-secret token
    # the Python agent service (services/oss/src/agent/config.py's `runner_url()`) already
    # uses to reach the runner's HTTP surface. None/blank means kill only edits the Redis
    # nest + row (best-effort; the runner's own orphan sweep/TTL expiry still reclaims the
    # sandbox eventually, just not immediately).
    internal_url: Optional[str] = os.getenv("AGENTA_RUNNER_INTERNAL_URL") or None
    token: Optional[str] = os.getenv("AGENTA_RUNNER_TOKEN") or None

    # The runner's total run deadline, read from the runner's own variable with the
    # runner's default (`DEFAULT_TOTAL_DEADLINE_MS` in services/runner run-limits.ts; change
    # both together). The API only compares it with the run credential deadline at startup.
    run_total_timeout_ms: int = Field(
        default_factory=lambda: (
            _parse_optional_positive_int_env("AGENTA_RUNNER_RUN_TOTAL_TIMEOUT_MS")
            or 39_600_000
        )
    )

    model_config = ConfigDict(extra="ignore")

    @model_validator(mode="after")
    def _warn_local_sandbox(self) -> "RunnerConfig":
        global _SANDBOX_LOCAL_WARNED
        if "local" in self.enabled_sandbox_providers and not _SANDBOX_LOCAL_WARNED:
            _SANDBOX_LOCAL_WARNED = True
            warnings.warn(
                "local sandbox is enabled (default): it is unconfined host bash, not a "
                "tenant boundary. Set AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS=daytona to "
                "harden a shared/multi-tenant deployment.",
                stacklevel=2,
            )
        return self


# ---------------------------------------------------------------------------
# store — shared S3-compatible object store
# ---------------------------------------------------------------------------


def _store_version_retention_days_default() -> int:
    days = _parse_optional_int_env("AGENTA_STORE_VERSION_RETENTION_DAYS")
    if days is None:
        return 30
    if days < 0:
        raise ValueError(
            f"AGENTA_STORE_VERSION_RETENTION_DAYS must be 0 or greater, got {days}"
        )
    return days


class StoreConfig(BaseModel):
    """Shared S3-compatible object store credentials.

    Dev points at SeaweedFS; prod points at real S3 / R2 — same code path.
    """

    # Everything except the keys/secrets carries a dev default in code (mirrors RedisConfig):
    # the bundled SeaweedFS store works zero-config, and a self-hosted deploy that uses it
    # inherits the same values; only ACCESS_KEY / SECRET_KEY must be supplied.
    endpoint_url: str | None = (
        os.getenv("AGENTA_STORE_ENDPOINT_URL") or "http://seaweedfs:8333"
    )
    access_key: str | None = os.getenv("AGENTA_STORE_ACCESS_KEY")
    secret_key: str | None = os.getenv("AGENTA_STORE_SECRET_KEY")
    region: str = os.getenv("AGENTA_STORE_REGION") or "us-east-1"
    bucket: str | None = os.getenv("AGENTA_STORE_BUCKET") or "agenta-store"
    namespace: str | None = os.getenv("AGENTA_STORE_NAMESPACE") or None

    # STS endpoint for the GetFederationToken path (non-SeaweedFS stores). Defaults to the S3
    # endpoint (MinIO co-locates STS there); override only when the store splits STS onto
    # another host (AWS: https://sts.<region>.amazonaws.com).
    sts_endpoint_url: str | None = os.getenv("AGENTA_STORE_STS_ENDPOINT_URL") or None

    # Backend selector: SIGNING_KEY present => bundled SeaweedFS (STS via OIDC/web-identity);
    # absent => remote S3-compatible store (STS via GetFederationToken). Also passed to the
    # bundled SeaweedFS as its STS HMAC key; the API only reads it to pick the signing path.
    signing_key: str | None = os.getenv("AGENTA_STORE_SIGNING_KEY") or None

    # AssumeRoleWithWebIdentity issuer (SeaweedFS only): the in-network API URL the store's OIDC
    # IAM uses to fetch our JWKS, and the RSA key signing the web-identity token. The API does
    # not start the bundled store without this key (see utils/helpers.py).
    jwt_private_key: str | None = os.getenv("AGENTA_STORE_JWT_PRIVATE_KEY")
    jwt_issuer: str = os.getenv("AGENTA_STORE_JWT_ISSUER") or "http://api:8000"

    # How long the bundled SeaweedFS keeps a version that is no longer current — every
    # overwritten body and every deleted object. Without it a DeleteObject is final, so a
    # runaway delete (an agent running `rm -rf` over a FUSE mount) is unrecoverable. Applies
    # to the bundled store only; a remote S3 bucket's versioning and lifecycle stay under the
    # operator's control. 0 removes Agenta's expiration rule and leaves existing versioning enabled.
    version_retention_days: int = Field(
        default_factory=_store_version_retention_days_default
    )

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(self.access_key and self.secret_key)


# ---------------------------------------------------------------------------
# mounts
# ---------------------------------------------------------------------------


class MountsConfig(BaseModel):
    """Mounts-domain config. Store credentials live in StoreConfig."""

    # Lifetime of signed mount credentials, in seconds. The store backends clamp it to their
    # own STS bounds. The default is 43200 (12h) because that is SeaweedFS's maxSessionLength
    # ceiling (AWS GetFederationToken accepts up to 129600), and because it must stay ABOVE the
    # runner's default total run deadline (11h, DEFAULT_TOTAL_DEADLINE_MS in run-limits.ts) plus
    # its 60s lease skew: the runner only reuses a warm sandbox when the lease covers
    # `now + deadline + skew`, so a TTL at or below the deadline forces every mount-backed
    # session to rebuild cold.
    credentials_ttl_seconds: int = Field(
        default_factory=lambda: (
            _parse_optional_positive_int_env("AGENTA_MOUNTS_CREDENTIALS_TTL_SECONDS")
            or 43200
        )
    )

    # Largest request body the drive upload and write routes accept, in bytes. The API holds
    # the whole file in memory while it writes it to the store, so this bounds the memory one
    # request can take. A larger request gets 413: before its body is read when it declares
    # Content-Length, and as soon as it passes the limit when it does not.
    max_upload_bytes: int = Field(
        default_factory=lambda: (
            _parse_optional_positive_int_env("AGENTA_MOUNTS_MAX_UPLOAD_BYTES")
            or 100 * 1024 * 1024
        )
    )

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# postgres
# ---------------------------------------------------------------------------


class PostgresConfig(BaseModel):
    """PostgreSQL database configuration"""

    # Database-name resolution: explicit POSTGRES_URI_* wins; else compose from
    # POSTGRES_DB_PREFIX (e.g. an EE stack adopting an OSS database sets
    # POSTGRES_DB_PREFIX=agenta_oss); else agenta_{AGENTA_LICENSE}, agenta_oss when unset.
    db_prefix: str = os.getenv("POSTGRES_DB_PREFIX") or _DB_PREFIX_DEFAULT

    user: str = os.getenv("POSTGRES_USER") or "username"
    password: str = os.getenv("POSTGRES_PASSWORD") or "password"
    # Compose service name in-network; set POSTGRES_HOST=localhost to reach the
    # published port from the host (tests run outside the network).
    host: str = os.getenv("POSTGRES_HOST") or "postgres"
    # The bundled Postgres always listens on 5432 inside the Docker network.
    # POSTGRES_PORT only remaps the host-published port (compose
    # "${POSTGRES_PORT:-5432}:5432") and must NOT feed the in-network URIs below.
    # To point at an external database on a non-default port, set POSTGRES_URI_*.

    # URL-encode credentials so reserved characters (@ : / ? #) in a real
    # password don't corrupt the composed DSN.
    _user_q: str = quote_plus(user)
    _password_q: str = quote_plus(password)

    # How long a checked commit waits for the variant row lock before it gives up. The
    # wait must be bounded, or a stuck holder pins a connection for the whole pool.
    commit_lock_timeout_ms: int = (
        _parse_optional_positive_int_env("POSTGRES_COMMIT_LOCK_TIMEOUT_MS") or 5_000
    )

    # Connection-pool sizing, per engine, per process. Every process builds two
    # engines (core and tracing), so a process reserves 2 x (pool_size +
    # max_overflow) connections. The defaults fit the smallest supported server,
    # 400 connections shared by about ten processes: 10 processes x 2 engines x
    # (5 + 10) = 300, which leaves headroom for migrations, the cron and a psql
    # session. Raise them deliberately against `SHOW max_connections`, not by
    # guessing: a pool wider than the server grants turns a traffic burst into
    # TooManyConnectionsError for every process at once.
    pool_size: int = _parse_non_negative_int_env("POSTGRES_POOL_SIZE", 5)
    max_overflow: int = _parse_non_negative_int_env("POSTGRES_MAX_OVERFLOW", 10)

    # The queue and stream consumers are long-lived and bursty: they open many
    # connections during an evaluation run and then idle, and an idle checked-in
    # connection is never closed while it stays within pool_size. A narrow pool
    # keeps the steady state small and sends the burst through overflow, which
    # does close on check-in.
    worker_pool_size: int = _parse_non_negative_int_env("POSTGRES_WORKER_POOL_SIZE", 2)
    worker_max_overflow: int = _parse_non_negative_int_env(
        "POSTGRES_WORKER_MAX_OVERFLOW", 8
    )

    # A pooled connection is discarded after this long, so a server-side restart
    # or a failover does not leave the pool holding dead sockets for hours.
    pool_recycle_seconds: int = (
        _parse_optional_positive_int_env("POSTGRES_POOL_RECYCLE_SECONDS") or 30 * 60
    )

    # How long a caller waits for a connection once the pool and its overflow are
    # exhausted. Bounded, so a saturated pool fails the request instead of
    # blocking the event loop forever.
    pool_timeout_seconds: int = (
        _parse_optional_positive_int_env("POSTGRES_POOL_TIMEOUT_SECONDS") or 30
    )

    # The server's own `max_connections`, and how many of our processes share it.
    # Used only to warn at start when the configured pool cannot fit; nothing
    # reads them at request time.
    max_connections: int = (
        _parse_optional_positive_int_env("POSTGRES_MAX_CONNECTIONS") or 400
    )
    pool_consumers: int = (
        _parse_optional_positive_int_env("POSTGRES_POOL_CONSUMERS") or 10
    )

    uri_core: str = os.getenv("POSTGRES_URI_CORE") or (
        f"postgresql+asyncpg://{_user_q}:{_password_q}@{host}:5432/{db_prefix}_core"
    )
    uri_tracing: str = os.getenv("POSTGRES_URI_TRACING") or (
        f"postgresql+asyncpg://{_user_q}:{_password_q}@{host}:5432/{db_prefix}_tracing"
    )
    uri_supertokens: str = os.getenv("POSTGRES_URI_SUPERTOKENS") or (
        f"postgresql://{_user_q}:{_password_q}@{host}:5432/{db_prefix}_supertokens"
    )

    # Stable signed-64-bit advisory-lock key for this deployment. We mix
    # AGENTA_AUTH_KEY with the core Postgres URI so two deployments that
    # both forget to set AGENTA_AUTH_KEY (and thus share the literal
    # "replace-me" fallback) still get distinct keys as long as they point
    # at different databases.
    advisory_lock: int = int.from_bytes(
        hashlib.blake2b(
            b"|".join(
                (
                    (os.getenv("AGENTA_AUTH_KEY") or "replace-me").encode(),
                    uri_core.encode(),
                )
            ),
            digest_size=8,
        ).digest(),
        "big",
        signed=True,
    )

    model_config = ConfigDict(extra="ignore")

    # Backwards-compat property for any code reading `username` instead of `user`.
    @property
    def username(self) -> str:
        return self.user


# ---------------------------------------------------------------------------
# posthog
# ---------------------------------------------------------------------------


class PostHogConfig(BaseModel):
    """PostHog Analytics configuration"""

    api_url: str = (
        os.getenv("POSTHOG_API_URL")
        or os.getenv("POSTHOG_HOST")
        or "https://alef.agenta.ai"
    )
    api_key: str | None = (
        os.getenv("POSTHOG_API_KEY")
        or "phc_hmVSxIjTW1REBHXgj2aw4HW9X6CXb6FzerBgP9XenC7"
    )
    # Whether THIS deployment supplied the key, as opposed to falling back to the
    # built-in project key above. `enabled` cannot answer that — the fallback makes it
    # true in every checkout — and a consumer that must tell "this operator runs
    # PostHog" from "this is a stock local stack" needs the difference.
    api_key_configured: bool = bool(os.getenv("POSTHOG_API_KEY"))

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        """PostHog enabled if API key present"""
        return bool(self.api_key)


# ---------------------------------------------------------------------------
# typesafe
# ---------------------------------------------------------------------------


class TypeSafeConfig(BaseModel):
    """TypeSafe judgment model (Jev), used by the EE fraud check at signup and at
    API key creation. Without a key the check is skipped and every signup is allowed."""

    api_url: str = os.getenv("TYPESAFE_API_URL") or "https://api.typesafe.ai"
    api_key: str | None = os.getenv("TYPESAFE_API_KEY") or None
    model: str = os.getenv("TYPESAFE_MODEL") or "jev-latest"

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        return bool(self.api_key)


# ---------------------------------------------------------------------------
# redis
# ---------------------------------------------------------------------------


class RedisConfig(BaseModel):
    """Redis/Valkey configuration with precedence-based URI resolution"""

    uri: str | None = os.getenv("REDIS_URI")

    uri_volatile: str | None = (
        os.getenv("REDIS_URI_VOLATILE")
        or os.getenv("REDIS_URI")
        or "redis://redis-volatile:6379/0"
    )
    uri_durable: str | None = (
        os.getenv("REDIS_URI_DURABLE")
        or os.getenv("REDIS_URI")
        or "redis://redis-durable:6381/0"
    )

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        """Redis enabled if URIs are configured"""
        return bool(self.uri_volatile or self.uri_durable)


# ---------------------------------------------------------------------------
# releases
# ---------------------------------------------------------------------------


class ReleasesConfig(BaseModel):
    """The update check: the API downloads Agenta's public release feed and sends the
    running version and the instance kind, nothing else. It does not follow
    AGENTA_TELEMETRY_ENABLED."""

    update_check_enabled: bool = _parse_bool_env("AGENTA_UPDATE_CHECK_ENABLED", True)
    # Change it only to test a different feed. An empty value uses the default.
    feed_url: str = (
        os.getenv("AGENTA_RELEASE_FEED_URL") or "https://agenta.ai/releases.json"
    )

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# Session settings used by core/sessions/coordination/types.py and dbs/redis/sessions/contract.py
# ---------------------------------------------------------------------------


class SessionsRedisConfig(BaseModel):
    """TTLs and caps for the session coordination-plane Redis keys.

    Defaults mirror the golden fixture (services/runner/tests/fixtures/sessions/
    redis_contract.json) shared with the TypeScript runner. Do not change a default
    without updating that fixture and the TS side in lockstep.

    AGENTA_SESSIONS_SEQUENCE_WRITES independently gates atomic record sequencing.
    """

    sequence_writes: bool = (
        os.getenv("AGENTA_SESSIONS_SEQUENCE_WRITES") or "true"
    ).lower() in _TRUTHY
    alive_ttl_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_REDIS_ALIVE_TTL_SECONDS")
        or 3600
    )
    running_ttl_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_REDIS_RUNNING_TTL_SECONDS")
        or 3600
    )
    attached_ttl_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_REDIS_ATTACHED_TTL_SECONDS")
        or 60
    )
    heartbeat_interval_seconds: int = (
        _parse_optional_positive_int_env(
            "AGENTA_SESSIONS_REDIS_HEARTBEAT_INTERVAL_SECONDS"
        )
        or 30
    )
    heartbeat_write_threshold_seconds: int = (
        _parse_optional_positive_int_env(
            "AGENTA_SESSIONS_REDIS_HEARTBEAT_WRITE_THRESHOLD_SECONDS"
        )
        or 60
    )
    concurrency_limit: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_REDIS_CONCURRENCY_LIMIT")
        or 1000
    )
    live_stream_maxlen: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_LIVE_STREAM_MAXLEN")
        or 100_000
    )
    live_frame_max_age_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_LIVE_FRAME_MAX_AGE_SECONDS")
        or 900
    )
    shared_reader: bool = (
        os.getenv("AGENTA_SESSIONS_SHARED_READER") or "true"
    ).lower() in _TRUTHY
    live_auth_recheck_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_LIVE_AUTH_RECHECK_SECONDS")
        or 60
    )
    live_reader_buffer_limit: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_LIVE_READER_BUFFER_LIMIT")
        or 256
    )
    # API-side only (SSE watch endpoint keep-alive cadence) — NOT part of the
    # runner golden fixture; safe to tune without touching the TS side.
    watch_heartbeat_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_WATCH_HEARTBEAT_SECONDS")
        or 15
    )
    # SSE `retry:` preamble — the browser's OWN auto-reconnect delay after a
    # server-side drop (restart/deploy). Without it the interval is
    # implementation-defined, and a restart reconnect-storms the API.
    watch_retry_milliseconds: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_WATCH_RETRY_MILLISECONDS")
        or 5000
    )
    # API-side only (turn-supersession tombstones) — NOT part of the runner golden
    # fixture; the runner never reads this key, it learns supersession from
    # `is_current_turn`. Defaults to the alive TTL so a tombstone always outlives the
    # lock whose displacement created it.
    superseded_ttl_seconds: int = (
        _parse_optional_positive_int_env("AGENTA_SESSIONS_REDIS_SUPERSEDED_TTL_SECONDS")
        or 3600
    )

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# email delivery
# ---------------------------------------------------------------------------


class SmtpConfig(BaseModel):
    """SMTP Email configuration"""

    host: str | None = os.getenv("SMTP_HOST")
    port: int | None = _parse_optional_port_env("SMTP_PORT")
    username: str | None = os.getenv("SMTP_USERNAME")
    password: str | None = os.getenv("SMTP_PASSWORD")
    from_email: str | None = (
        os.getenv("SMTP_FROM_EMAIL")
        or os.getenv("AGENTA_AUTHN_EMAIL_FROM")
        or os.getenv("AGENTA_SEND_EMAIL_FROM_ADDRESS")
    )
    use_tls: bool = _parse_bool_env("SMTP_USE_TLS", default=True)
    use_ssl: bool = _parse_bool_env("SMTP_USE_SSL", default=False)
    timeout: int | None = _parse_optional_positive_int_env("SMTP_TIMEOUT")

    model_config = ConfigDict(extra="ignore")

    @model_validator(mode="after")
    def _validate_security(self) -> "SmtpConfig":
        if self.use_tls and self.use_ssl:
            raise ValueError("SMTP_USE_TLS and SMTP_USE_SSL cannot both be true")

        return self

    @property
    def enabled(self) -> bool:
        """SMTP enabled only if host, port, and sender are present"""
        return bool(self.host and self.port is not None and self.from_email)


class SendgridConfig(BaseModel):
    """SendGrid Email configuration"""

    api_key: str | None = os.getenv("SENDGRID_API_KEY")
    from_email: str | None = (
        os.getenv("SENDGRID_FROM_EMAIL")
        or os.getenv("SENDGRID_FROM_ADDRESS")
        or os.getenv("AGENTA_AUTHN_EMAIL_FROM")
        or os.getenv("AGENTA_SEND_EMAIL_FROM_ADDRESS")
    )

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        """SendGrid enabled only if API key and sender email are present"""
        return bool(self.api_key and self.from_email)


# ---------------------------------------------------------------------------
# signup_grant_policy — who gets the wallet signup grant (EE).
# ---------------------------------------------------------------------------


class SignupGrantPolicyConfig(BaseModel):
    """Signup grant policy (EE): the velocity caps and email rules that decide whether a
    new organization gets the wallet signup grant.

    The policy itself ships as the payload of a PostHog flag, so no real value lives in
    source. Without a resolvable payload the policy is unresolved and the signup grant
    fails closed. Only the flag's NAME is configurable here. A deployment with NO PostHog
    of its own runs on the built-in development policy in `wallets/signup_policy.py`.

    The variable names come from the retired starter-credits program. They are kept so
    deployments that set them need no change.
    """

    policy_flag: str = (
        os.getenv("AGENTA_STARTER_CREDITS_BRIDGE_POLICY_FLAG")
        or "starter-credits-bridge-policy"
    )
    # Optional operator webhook ({"text": ...} POST), called when the live payload is
    # malformed.
    alert_webhook: str | None = (
        os.getenv("AGENTA_STARTER_CREDITS_BRIDGE_ALERT_WEBHOOK") or None
    )

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# stripe
# ---------------------------------------------------------------------------


class StripeConfig(BaseModel):
    """Stripe Billing configuration"""

    api_key: str | None = os.getenv("STRIPE_API_KEY")
    webhook_secret: str | None = os.getenv("STRIPE_WEBHOOK_SECRET")
    webhook_target: str | None = (
        os.getenv("STRIPE_WEBHOOK_TARGET") or os.getenv("STRIPE_TARGET") or MAC_ADDRESS
    )

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        """Stripe enabled if API key present"""
        return bool(self.api_key)


# ---------------------------------------------------------------------------
# supertokens
# ---------------------------------------------------------------------------


class SuperTokensConfig(BaseModel):
    """SuperTokens provider configuration"""

    api_key: str | None = os.getenv("SUPERTOKENS_API_KEY")
    application: str = os.getenv("SUPERTOKENS_APPLICATION") or "default"

    # ---------------------------------------------------------------------------
    # Password policy
    # ---------------------------------------------------------------------------
    password_max_length: int | None = (
        int(os.getenv("SUPERTOKENS_PASSWORD_MAX_LENGTH"))
        if os.getenv("SUPERTOKENS_PASSWORD_MAX_LENGTH")
        else None
    )
    password_min_length: int = int(os.getenv("SUPERTOKENS_PASSWORD_MIN_LENGTH") or "8")
    password_policy: str = os.getenv("SUPERTOKENS_PASSWORD_POLICY") or "strong"
    password_regex: str | None = os.getenv("SUPERTOKENS_PASSWORD_REGEX") or None

    tenant: str = os.getenv("SUPERTOKENS_TENANT") or "tenant"

    uri_core: str = (
        os.getenv("SUPERTOKENS_URI_CORE")
        or os.getenv("SUPERTOKENS_CONNECTION_URI")
        or "http://supertokens:3567"
    )

    model_config = ConfigDict(extra="ignore")

    @property
    def enabled(self) -> bool:
        """SuperTokens enabled if both connection URI and API key present"""
        return bool(self.uri_core and self.api_key)

    def validate_config(self) -> None:
        """Validate SuperTokens configuration"""
        if not self.enabled:
            raise ValueError(
                "SuperTokens configuration required:\n"
                "  - SUPERTOKENS_URI_CORE\n"
                "  - SUPERTOKENS_API_KEY\n"
            )


# ---------------------------------------------------------------------------
# telemetry
# ---------------------------------------------------------------------------

_DEPLOYMENT_METHODS = ("compose", "helm", "railway", "kubernetes", "docker")

DeploymentMethod = Literal["compose", "helm", "railway", "kubernetes", "docker"]


def _detect_deployment_method() -> Optional[DeploymentMethod]:
    """How the API runs, when AGENTA_DEPLOYMENT_METHOD does not say."""

    if os.getenv("KUBERNETES_SERVICE_HOST"):
        return "kubernetes"
    if os.path.exists("/.dockerenv"):
        return "docker"
    return None


def _parse_deployment_method() -> Optional[DeploymentMethod]:
    value = (os.getenv("AGENTA_DEPLOYMENT_METHOD") or "").strip().lower()
    if not value:
        return _detect_deployment_method()
    if value in _DEPLOYMENT_METHODS:
        return value
    warnings.warn(
        f"AGENTA_DEPLOYMENT_METHOD={value!r} is not recognized; "
        "expected one of compose, helm, railway, kubernetes, docker. "
        "Reporting no deployment method.",
        stacklevel=2,
    )
    return None


_INSTANCE_KINDS = ("production", "development", "ci", "test")

InstanceKind = Literal["production", "development", "ci", "test"]


def _parse_instance_kind() -> Optional[InstanceKind]:
    """AGENTA_TELEMETRY_INSTANCE_KIND, when set: Agenta's own test and QA stacks set
    `test` so their events can be filtered out. Empty means the API detects it."""

    value = (os.getenv("AGENTA_TELEMETRY_INSTANCE_KIND") or "").strip().lower()
    if not value:
        return None
    if value in _INSTANCE_KINDS:
        return value
    warnings.warn(
        f"AGENTA_TELEMETRY_INSTANCE_KIND={value!r} is not recognized; "
        "expected one of production, development, ci, test. "
        "Detecting the instance kind instead.",
        stacklevel=2,
    )
    return None


class TelemetryConfig(BaseModel):
    """What a self-hosted instance sends to Agenta's PostHog project."""

    enabled: bool = _parse_bool_env("AGENTA_TELEMETRY_ENABLED", default=True)
    # Whether the operator set the switch, so the startup log can name the reason.
    enabled_set: bool = bool((os.getenv("AGENTA_TELEMETRY_ENABLED") or "").strip())
    deployment_method: Optional[DeploymentMethod] = _parse_deployment_method()
    # Overrides the detected instance kind when set.
    instance_kind: Optional[InstanceKind] = _parse_instance_kind()
    ci: bool = bool(os.getenv("CI"))

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# Triggers
# ---------------------------------------------------------------------------


class TriggersConfig(BaseModel):
    """Guardrails for trigger schedules."""

    # The smallest gap allowed between two consecutive fires of a schedule's cron
    # expression. Every fire starts an agent run in its own sandbox, so `* * * * *`
    # bills 1440 runs a day; and because a run routinely outlives one minute, such a
    # schedule also overlaps itself. Enforced on create and edit only, so rows stored
    # before the floor existed keep firing until someone edits them.
    #
    # The web mirrors this default as MIN_CRON_INTERVAL_MINUTES so the drawer can
    # reject a value before submitting. Lowering this below that constant makes the
    # client stricter than the server until the two are changed together.
    schedule_min_interval_minutes: int = (
        _parse_optional_positive_int_env(
            "AGENTA_TRIGGERS_SCHEDULE_MIN_INTERVAL_MINUTES"
        )
        or 15
    )

    # The most one-time schedules (`data.run_at`) that one schedule tick fires,
    # earliest `run_at` first; the rest fire in the next tick. A total over all
    # projects: there is no limit per project.
    one_time_schedules_max_per_tick: int = (
        _parse_optional_positive_int_env(
            "AGENTA_TRIGGERS_ONE_TIME_SCHEDULES_MAX_PER_TICK"
        )
        or 2000
    )

    # The most scheduled wake-ups (`set_wakeup`: active, not deleted) for one target
    # session, and for one project. A guard against runaway use, checked without a lock.
    wakeups_max_per_session: int = (
        _parse_optional_positive_int_env("AGENTA_TRIGGERS_WAKEUPS_MAX_PER_SESSION")
        or 20
    )
    wakeups_max_per_project: int = (
        _parse_optional_positive_int_env("AGENTA_TRIGGERS_WAKEUPS_MAX_PER_PROJECT")
        or 500
    )


# ---------------------------------------------------------------------------
# Wallets
# ---------------------------------------------------------------------------


class WalletsConfig(BaseModel):
    """Master switch for the credit wallet (EE only).

    Off until the ledger works end to end. While off, an organization gets no
    balance row and no signup grant, and the `measurements`/`debits` stream consumers are not started — so no
    row is written that a later, corrected implementation would have to undo.
    Organizations created while it was off get their balance row lazily on
    first use; their missed signup grant comes only from the one-off
    `entrypoints.backfill_wallet_signup_grants` job, run before turning it on.
    """

    enabled: bool = _parse_bool_env("AGENTA_WALLETS_ENABLED", default=False)

    model_config = ConfigDict(extra="ignore")


# ---------------------------------------------------------------------------
# Auth — derived flags. Kept as a convenience facade reading from
# identity.* (OIDC) and agenta.access.email_disabled (email).
# ---------------------------------------------------------------------------


class AuthFacade(BaseModel):
    """Derived auth flags.

    This is a thin facade. The source of truth lives in:
      - `env.agenta.access.email_disabled` (email kill switch)
      - `env.identity.<provider>.enabled` (OIDC providers)
      - `env.cloudflare.turnstile.*` (captcha)
    """

    model_config = ConfigDict(extra="ignore")

    @property
    def email_method(self) -> str:
        """Returns email auth method: 'password', 'otp', or '' (disabled)"""
        if env.agenta.access.email_disabled:
            return ""

        return "otp" if env.smtp.enabled or env.sendgrid.enabled else "password"

    @property
    def email_enabled(self) -> bool:
        return self.email_method != ""

    @property
    def oidc_enabled(self) -> bool:
        return env.identity.any_oidc_enabled

    @property
    def any_enabled(self) -> bool:
        return self.email_enabled or self.oidc_enabled

    def validate_config(self) -> None:
        if not self.any_enabled:
            raise ValueError(
                "At least one authentication method must be configured:\n"
                "  - AGENTA_ACCESS_EMAIL_DISABLED must be false (or unset) for email auth\n"
                "  - Any supported OAuth provider credentials, e.g.\n"
                "    GOOGLE_OAUTH_CLIENT_ID + GOOGLE_OAUTH_CLIENT_SECRET\n"
                "    GITHUB_OAUTH_CLIENT_ID + GITHUB_OAUTH_CLIENT_SECRET\n"
            )


# ---------------------------------------------------------------------------
# EnvironSettings — the singleton container.
# ---------------------------------------------------------------------------


class EnvironSettings(BaseModel):
    """
    Main environment settings container with nested Pydantic models.

    The shape mirrors the canonical mapping documented at
    https://docs.agenta.ai/self-host/configuration — env var name,
    env.py attribute path, and helm values.yaml path all encode the
    same nesting.
    """

    agenta: AgentaConfig = AgentaConfig()
    alembic: AlembicConfig = AlembicConfig()
    auth: AuthFacade = AuthFacade()
    channels: ChannelsConfig = ChannelsConfig()
    cloudflare: CloudflareConfig = CloudflareConfig()
    composio: ComposioConfig = ComposioConfig()
    crisp: CrispConfig = CrispConfig()
    daytona: DaytonaConfig = DaytonaConfig()
    docker: DockerConfig = DockerConfig()
    gateway_credentials: GatewayCredentialsConfig = GatewayCredentialsConfig()
    gateway_egress: GatewayEgressConfig = GatewayEgressConfig()
    identity: IdentityConfig = IdentityConfig()
    license: LicenseConfig = LicenseConfig()
    llm: LLMConfig = LLMConfig()
    llm_gateway: LLMGatewayConfig = LLMGatewayConfig()
    loops: LoopsConfig = LoopsConfig()
    mcp_gateway: MCPGatewayConfig = MCPGatewayConfig()
    mock_gateways: MockGatewaysConfig = MockGatewaysConfig()
    mounts: MountsConfig = MountsConfig()
    postgres: PostgresConfig = PostgresConfig()
    posthog: PostHogConfig = PostHogConfig()
    redis: RedisConfig = RedisConfig()
    releases: ReleasesConfig = ReleasesConfig()
    run_credential: RunCredentialConfig = RunCredentialConfig()
    runner: RunnerConfig = RunnerConfig()
    sessions: SessionsRedisConfig = SessionsRedisConfig()
    smtp: SmtpConfig = SmtpConfig()
    sendgrid: SendgridConfig = SendgridConfig()
    signup_grant_policy: SignupGrantPolicyConfig = SignupGrantPolicyConfig()
    store: StoreConfig = StoreConfig()
    stripe: StripeConfig = StripeConfig()
    supertokens: SuperTokensConfig = SuperTokensConfig()
    telemetry: TelemetryConfig = TelemetryConfig()
    triggers: TriggersConfig = TriggersConfig()
    typesafe: TypeSafeConfig = TypeSafeConfig()
    wallets: WalletsConfig = WalletsConfig()

    model_config = ConfigDict(extra="ignore")

    @model_validator(mode="after")
    def validate_api_profile(self):
        if self.agenta.api.profile == "agent" and (
            self.stripe.enabled
            or _parse_fail_closed_bool_env("AGENTA_WALLETS_ENABLED")
            or self.wallets.enabled
            or self.agenta.api.cost_limits.enabled
        ):
            raise ValueError(
                "AGENTA_API_PROFILE=agent cannot run with Stripe, wallets or API cost limits. "
                "Use AGENTA_API_PROFILE=full."
            )
        return self


# Create singleton global env instance
env = EnvironSettings()
