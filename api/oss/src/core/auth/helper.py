import asyncio
import hashlib
import hmac
from dataclasses import dataclass
from typing import Any, Optional, Set

from oss.src.core.auth.emails import fold_gmail_variant
from oss.src.utils.exceptions import UnauthorizedException
from oss.src.utils.caching import get_cache, set_cache
from oss.src.utils.env import env
from oss.src.utils.lazy import _load_posthog
from oss.src.utils.logging import get_module_logger


log = get_module_logger(__name__)


@dataclass(frozen=True)
class AuthInfo:
    email: str
    domain: Optional[str]


def email_domain(email: Optional[str]) -> Optional[str]:
    """The lowercased text after the last "@" (a quoted local part can hold another
    "@"), or None when the address has no "@", no local part or no domain."""
    if not isinstance(email, str):
        return None
    local, at, domain = email.strip().lower().rpartition("@")
    if not at or not local or not domain:
        return None
    return domain


def is_sso_required_email(email: Optional[str]) -> bool:
    """True when the domain of the address is in AGENTA_ACCESS_SSO_REQUIRED_DOMAINS."""
    domains = env.agenta.access.sso_required_domains
    if not domains:
        return False
    domain = email_domain(email)
    return domain is not None and domain in domains


def parse_auth_info(email: Optional[str]) -> Optional[AuthInfo]:
    if not isinstance(email, str):
        return None

    normalized_email = email.strip().lower()
    if not normalized_email:
        return None

    return AuthInfo(email=normalized_email, domain=email_domain(normalized_email))


# Purpose labels of the sub-keys that the log references derive from AGENTA_CRYPT_KEY, so
# they do not use the key that also signs and encrypts other values, and one kind of
# reference cannot be matched against another.
_EMAIL_LOG_REF_PURPOSE = b"auth-log-email-ref"
_API_KEY_PREFIX_LOG_REF_PURPOSE = b"auth-log-api-key-prefix-ref"


def keyed_log_ref(value: str, *, purpose: bytes) -> str:
    """A keyed hash of `value` (HMAC-SHA256, 16 hex characters), with a sub-key derived
    from AGENTA_CRYPT_KEY for `purpose`. Log lines use it to name one value without the
    value."""
    sub_key = hmac.new(env.agenta.crypt_key.encode(), purpose, hashlib.sha256).digest()
    return hmac.new(sub_key, value.encode(), hashlib.sha256).hexdigest()[:16]


def email_log_ref(email: Optional[str]) -> Optional[str]:
    """The keyed hash of the normalized address."""
    auth_info = parse_auth_info(email)
    if auth_info is None:
        return None
    return keyed_log_ref(auth_info.email, purpose=_EMAIL_LOG_REF_PURPOSE)


def api_key_prefix_log_ref(prefix: str) -> str:
    """The keyed hash of an API key prefix. The prefix is not a secret, but it names one
    key, so log lines and Redis counters hold this instead."""
    return keyed_log_ref(prefix, purpose=_API_KEY_PREFIX_LOG_REF_PURPOSE)


def _normalize_string_set(values: Any) -> Set[str]:
    if isinstance(values, str):
        return {value.strip().lower() for value in values.split(",") if value.strip()}

    if not isinstance(values, (list, set, tuple)):
        return set()

    return {
        value.strip().lower()
        for value in values
        if isinstance(value, str) and value.strip()
    }


async def _get_posthog_string_entries(feature_flag: str) -> Set[str]:
    cache_key = {
        "ff": feature_flag,
    }

    cached_entries = await get_cache(
        namespace="posthog:flags",
        key=cache_key,
        retry=False,
    )

    if cached_entries is not None:
        return _normalize_string_set(cached_entries)

    posthog = await _load_posthog()
    if posthog is None:
        # Expected when the telemetry switch is off.
        log.debug(
            "[AUTH] PostHog feature flag lookup skipped",
            feature_flag=feature_flag,
            reason="unavailable",
        )
        return set()

    try:
        # The PostHog client is synchronous; a thread keeps a slow lookup off the event loop.
        flag_entries = await asyncio.to_thread(
            posthog.get_feature_flag_payload,
            feature_flag,
            "user distinct id",
        )
    except Exception as exc:
        log.warning(
            "[AUTH] PostHog feature flag lookup skipped",
            feature_flag=feature_flag,
            reason=str(exc),
        )
        return set()

    normalized_entries = _normalize_string_set(flag_entries)

    # log.debug(
    #     "[AUTH] PostHog entries resolved",
    #     feature_flag=feature_flag,
    #     entries=sorted(normalized_entries),
    # )

    await set_cache(
        namespace="posthog:flags",
        key=cache_key,
        value=sorted(normalized_entries),
        ttl=env.agenta.access.blocklist_cache_ttl,
    )

    return normalized_entries


async def get_blocked_domains() -> Set[str]:
    if env.agenta.access.blocked_domains:
        return _normalize_string_set(env.agenta.access.blocked_domains)

    if env.posthog.enabled:
        return await _get_posthog_string_entries("blocked-domains")

    return set()


async def get_blocked_emails() -> Set[str]:
    if env.agenta.access.blocked_emails:
        return _normalize_string_set(env.agenta.access.blocked_emails)

    if env.posthog.enabled:
        return await _get_posthog_string_entries("blocked-emails")

    return set()


async def get_allowed_domains() -> Set[str]:
    return _normalize_string_set(env.agenta.access.allowed_domains)


def matches_exact_or_subdomain(
    candidate_domain: str, configured_domains: Set[str]
) -> bool:
    return any(
        candidate_domain == configured_domain
        or candidate_domain.endswith(f".{configured_domain}")
        for configured_domain in configured_domains
    )


async def _blocking_rule(auth_info: AuthInfo) -> Optional[str]:
    # Folded on both sides: one blocked Gmail inbox also blocks its dot and `+tag`
    # variants, which Gmail delivers to the same mailbox. Other domains match exactly.
    blocked_emails = {fold_gmail_variant(email) for email in await get_blocked_emails()}
    if fold_gmail_variant(auth_info.email) in blocked_emails:
        return "blocked_email"

    domain = auth_info.domain or ""

    allowed_domains = await get_allowed_domains()
    is_domain_allowed = bool(domain and allowed_domains) and matches_exact_or_subdomain(
        domain, allowed_domains
    )
    if allowed_domains:
        return None if is_domain_allowed else "domain_not_allowed"

    blocked_domains = await get_blocked_domains()
    is_domain_blocked = bool(domain and blocked_domains) and matches_exact_or_subdomain(
        domain, blocked_domains
    )
    if blocked_domains:
        return "blocked_domain" if is_domain_blocked else None

    return None


async def is_auth_info_blocked(auth_info: AuthInfo) -> bool:
    """True when the access lists refuse the address. Logs each refusal with the rule,
    the domain and the keyed hash of the address, never the address."""
    rule = await _blocking_rule(auth_info)
    if rule is None:
        return False
    log.warning(
        "[AUTH] Access refused by the access lists",
        rule=rule,
        email_domain=auth_info.domain,
        email_ref=email_log_ref(auth_info.email),
    )
    return True


async def ensure_auth_info_not_blocked(
    auth_info: Optional[AuthInfo],
) -> Optional[AuthInfo]:
    if auth_info and await is_auth_info_blocked(auth_info):
        raise UnauthorizedException(message="Access Denied.")

    return auth_info
