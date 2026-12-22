"""The `fraud-check` PostHog flag payload, read the same way the auth helper reads the
`blocked-domains` payload: live lookup, cached under the `posthog:flags` namespace."""

import asyncio
import json
import math
from typing import Any, Optional

from pydantic import ValidationError

from oss.src.utils.caching import get_cache, set_cache
from oss.src.utils.lazy import _load_posthog
from oss.src.utils.logging import get_module_logger

from ee.src.core.fraud.types import (
    FLAG_READ_TIMEOUT_SECONDS,
    FRAUD_CHECK_FLAG,
    FraudCheckConfig,
)

log = get_module_logger(__name__)

_CACHE_NAMESPACE = "posthog:flags"


def _parse_payload(raw: Any) -> Optional[dict]:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
        except ValueError:
            return None
        return parsed if isinstance(parsed, dict) else None
    return None


# The last payload read with success, kept for a week. A flag that cannot be read, or
# that carries an invalid `mode`, gives this payload, else the defaults. The check is
# never turned off because PostHog failed: only a readable `mode: off` turns it off.
_LAST_KNOWN_KEY = {"ff": FRAUD_CHECK_FLAG, "last_known": True}
_FALLBACK_MARKER = "use_last_known"
_LAST_KNOWN_TTL_SECONDS = 7 * 24 * 3600


_THRESHOLD_FIELDS = ("signup_threshold", "apikey_threshold")

# The invalid fields and values of the last payload, so the same bad payload logs one
# warning per process and not one per signup or key creation.
_last_invalid: Optional[str] = None


def _is_threshold(value: Any) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        # The range first: `math.isfinite` raises on a huge integer.
        and 0 <= value <= 1
        and math.isfinite(value)
    )


def _is_policy(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _drop_invalid_fields(payload: dict) -> dict:
    """The payload without an invalid `policy` or threshold, so that field takes its
    default. `mode` is left as is: an invalid mode gives the last known settings."""
    global _last_invalid
    invalid = tuple(
        field
        for field, valid in (
            ("policy", _is_policy),
            *((name, _is_threshold) for name in _THRESHOLD_FIELDS),
        )
        if field in payload and not valid(payload[field])
    )
    fingerprint = (
        json.dumps({field: payload[field] for field in invalid}, default=repr)
        if invalid
        else None
    )
    if fingerprint is not None and fingerprint != _last_invalid:
        # The field names only. The policy text is never logged.
        log.warning(
            "[fraud] flag payload fields invalid; using defaults",
            feature_flag=FRAUD_CHECK_FLAG,
            fields=list(invalid),
        )
    _last_invalid = fingerprint
    return {key: value for key, value in payload.items() if key not in invalid}


def _config_from_payload(payload: dict) -> Optional[FraudCheckConfig]:
    """The settings of a payload, or None when its `mode` is invalid."""
    try:
        return FraudCheckConfig(**_drop_invalid_fields(payload))
    except ValidationError:
        return None


async def _fall_back(*, cache_key: dict, reason: Optional[str]) -> FraudCheckConfig:
    """The last payload read with success, else the defaults. `reason` is None when
    PostHog returns no payload; any other reason logs an error. While the cached
    marker lives, PostHog is not asked again."""
    last = await get_cache(namespace=_CACHE_NAMESPACE, key=_LAST_KNOWN_KEY, retry=False)
    payload = last if isinstance(last, dict) else {}
    config = _config_from_payload(payload)
    if config is None:
        payload, config = {}, FraudCheckConfig()
    if reason is not None:
        log.error(
            "[fraud] flag unreadable; using fallback settings",
            feature_flag=FRAUD_CHECK_FLAG,
            reason=reason,
            fallback="last_known" if payload else "defaults",
            mode=config.mode.value,
        )
    # Cache the failed lookup without extending the life of the last valid payload.
    await set_cache(namespace=_CACHE_NAMESPACE, key=cache_key, value=_FALLBACK_MARKER)
    return config


async def read_fraud_check_config() -> FraudCheckConfig:
    """The current check settings. PostHog not configured gives the defaults. A flag
    that is missing, cannot be read in time, is malformed or has an invalid `mode` gives
    the last known settings, else the defaults."""
    cache_key = {"ff": FRAUD_CHECK_FLAG}

    cached = await get_cache(namespace=_CACHE_NAMESPACE, key=cache_key, retry=False)
    if cached == _FALLBACK_MARKER:
        last = await get_cache(
            namespace=_CACHE_NAMESPACE, key=_LAST_KNOWN_KEY, retry=False
        )
        return (
            _config_from_payload(last) if isinstance(last, dict) else None
        ) or FraudCheckConfig()
    if isinstance(cached, dict):
        config = _config_from_payload(cached)
        if config is not None:
            return config

    posthog = await _load_posthog()
    if posthog is None:
        log.warning(
            "[fraud] PostHog feature flag lookup skipped; using defaults",
            feature_flag=FRAUD_CHECK_FLAG,
            reason="unavailable",
        )
        return FraudCheckConfig()

    try:
        # The thread is not stopped by the timeout, but the decision no longer waits.
        async with asyncio.timeout(FLAG_READ_TIMEOUT_SECONDS):
            raw = await asyncio.to_thread(
                posthog.get_feature_flag_payload, FRAUD_CHECK_FLAG, "fraud-check"
            )
    except Exception as exc:
        return await _fall_back(cache_key=cache_key, reason=type(exc).__name__)

    if raw is None:
        # The PostHog client returns None both for a missing flag and for a failed
        # request, so this is not logged as an error.
        return await _fall_back(cache_key=cache_key, reason=None)

    payload = _parse_payload(raw)
    if payload is None:
        return await _fall_back(cache_key=cache_key, reason="malformed")

    config = _config_from_payload(payload)
    if config is None:
        return await _fall_back(cache_key=cache_key, reason="invalid_mode")

    # Settings are cached only once their last known copy is stored. Else the next request
    # reads the flag again and retries the copy.
    stored = await set_cache(
        namespace=_CACHE_NAMESPACE,
        key=_LAST_KNOWN_KEY,
        value=payload,
        ttl=_LAST_KNOWN_TTL_SECONDS,
    )
    if stored:
        await set_cache(namespace=_CACHE_NAMESPACE, key=cache_key, value=payload)
    return config
