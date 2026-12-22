import asyncio
import hashlib
import ipaddress
from typing import Optional

from supertokens_python.framework.request import BaseRequest

from oss.src.core.auth.emails import normalize_email
from oss.src.core.auth.helper import email_log_ref
from oss.src.utils.client_ip import get_client_ip
from oss.src.dbs.redis.shared.engine import get_cache_engine
from oss.src.utils.env import env
from oss.src.utils.exceptions import (
    ServiceUnavailableException,
    TooManyRequestsException,
)
from oss.src.utils.logging import get_module_logger
from oss.src.core.auth.helper import email_domain

log = get_module_logger(__name__)

AUTH_CODE_RATE_LIMIT_MESSAGE = "Too many sign-in attempts. Try again in a few minutes."
AUTH_CODE_UNAVAILABLE_MESSAGE = (
    "Sign-in with an email code is not available right now. Try again later."
)

_KEY_PREFIX = "auth:code:rate_limit:"
_EMAIL_KEY_PREFIX = "auth:code:email:"
_DEVICE_KEY_PREFIX = "auth:code:device:"
_DAY_SECONDS = 86400
_UNKNOWN_CLIENT = "unknown"

# The most time the check adds to a sign-in request. redis-py retries a failed command with
# backoff, so without a bound a Redis outage would add seconds to every sign-in.
_REDIS_TIMEOUT_SECONDS = 0.5

# True while Redis is failing, so an outage logs one warning and not one per request.
_redis_failing = False

# INCR and the first EXPIRE in one step, so a worker that dies between the two cannot
# leave a counter that never expires.
_INCR_WITH_WINDOW = """
local count = redis.call('INCR', KEYS[1])
if count == 1 then
    redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return count
"""


async def _count_in_window(key: str, window_seconds: int) -> int:
    """Add one to the counter at `key` and return it. Raise when Redis does not answer."""
    count = await asyncio.wait_for(
        get_cache_engine().eval(_INCR_WITH_WINDOW, 1, key, window_seconds),
        timeout=_REDIS_TIMEOUT_SECONDS,
    )
    return int(count)


async def enforce_auth_code_rate_limit(
    *,
    request: BaseRequest,
    api_name: str,
) -> None:
    """Allow at most `requests_per_window` code and sign-up requests per client IP per
    `window_seconds`. The counter is shared by every endpoint that calls this, so the
    limit covers them together."""
    config = env.agenta.auth_code_rate_limit
    await _enforce_ip_limit(
        request=request,
        api_name=api_name,
        key_prefix=_KEY_PREFIX,
        limit=config.requests_per_window,
    )


async def enforce_auth_code_consume_rate_limit(
    *,
    request: BaseRequest,
    api_name: str,
) -> None:
    """Allow at most `consume_requests_per_window` codes entered per client IP per
    `window_seconds`, in a counter of its own, so code and sign-up requests from one IP
    do not stop the people behind it from entering the codes they got. It runs before
    the device lookup, so it fails closed: when Redis does not answer, the request is
    refused, and requests without a usable client IP count in one shared counter."""
    config = env.agenta.auth_code_rate_limit
    await _enforce_ip_limit(
        request=request,
        api_name=api_name,
        key_prefix=_KEY_PREFIX + "consume:",
        limit=config.consume_requests_per_window,
        fail_closed=True,
    )


def _peer_ip(request: BaseRequest) -> Optional[str]:
    """The address of the connection to the API, or None when the framework has none."""
    client = getattr(getattr(request, "request", None), "client", None)
    host = getattr(client, "host", None)
    if not host:
        return None
    try:
        return str(ipaddress.ip_address(host))
    except ValueError:
        return None


async def _enforce_ip_limit(
    *,
    request: BaseRequest,
    api_name: str,
    key_prefix: str,
    limit: int,
    fail_closed: bool = False,
) -> None:
    """The window is fixed: it starts at the first request and the counter is dropped
    when it expires. When Redis cannot be reached or is slow, the request is refused
    with `fail_closed`, and otherwise allowed, with the outage logged once."""
    global _redis_failing

    config = env.agenta.auth_code_rate_limit
    if not config.enabled:
        return

    client_ip = get_client_ip(request)
    if not client_ip:
        if not fail_closed:
            return
        # Without a usable forwarded address the connection peer counts, and without
        # a peer one shared counter, so no request skips the limit.
        client_ip = _peer_ip(request) or _UNKNOWN_CLIENT

    try:
        count = await _count_in_window(key_prefix + client_ip, config.window_seconds)
    except Exception:
        if fail_closed:
            log.error(
                "[AUTH] Auth code rate limit refused the request api_name=%s client_ip=%s reason=redis_unavailable",
                api_name,
                client_ip,
            )
            raise ServiceUnavailableException(
                message=AUTH_CODE_UNAVAILABLE_MESSAGE
            ) from None
        if not _redis_failing:
            _redis_failing = True
            log.warning(
                "[AUTH] Auth code rate limit skipped until Redis answers again api_name=%s reason=redis_unavailable",
                api_name,
                exc_info=True,
            )
        return

    if _redis_failing:
        _redis_failing = False
        log.info("[AUTH] Auth code rate limit active again, Redis answers")

    if int(count) <= limit:
        return

    log.warning(
        "[AUTH] Auth code rate limit exceeded api_name=%s client_ip=%s count=%s limit=%s window_seconds=%s",
        api_name,
        client_ip,
        count,
        limit,
        config.window_seconds,
    )
    raise TooManyRequestsException(message=AUTH_CODE_RATE_LIMIT_MESSAGE)


def _digest(value: str) -> str:
    # Redis keys hold a hash, so the store never lists the addresses people sign in with.
    return hashlib.sha256(value.encode()).hexdigest()


async def _enforce_limits(
    *,
    api_name: str,
    limits: list[tuple[str, str, int, int]],
    email: Optional[str],
    client_ip: Optional[str],
) -> None:
    """Count one call against each (name, key, limit, window) and refuse above a limit.

    These limits do not depend on the client IP, so they fail closed: when Redis does
    not answer, the request is refused. The log lines name the target e-mail by
    `email_log_ref` of the counted address, and the client IP.
    """
    for name, key, limit, window_seconds in limits:
        try:
            count = await _count_in_window(key, window_seconds)
        except Exception:
            log.error(
                "[AUTH] Auth code limit refused the request api_name=%s limit=%s email_ref=%s client_ip=%s reason=redis_unavailable",
                api_name,
                name,
                email_log_ref(_counted_address(email)),
                client_ip,
            )
            raise ServiceUnavailableException(
                message=AUTH_CODE_UNAVAILABLE_MESSAGE
            ) from None

        if count > limit:
            log.warning(
                "[AUTH] Auth code limit exceeded api_name=%s limit=%s email_ref=%s client_ip=%s count=%s max=%s window_seconds=%s",
                api_name,
                name,
                email_log_ref(_counted_address(email)),
                client_ip,
                count,
                limit,
                window_seconds,
            )
            raise TooManyRequestsException(message=AUTH_CODE_RATE_LIMIT_MESSAGE)


def _counted_address(email: Optional[str]) -> Optional[str]:
    """The address the per-address counters count: `normalize_email`, so the +tag forms
    on every domain, and the dot and googlemail.com forms of Gmail, are one address."""
    return normalize_email(email) if email else None


def _email_key(email: str) -> str:
    return _digest(_counted_address(email))


async def enforce_auth_code_email_request_limit(
    *,
    email: str,
    api_name: str,
    client_ip: Optional[str],
) -> None:
    """Limit the codes created for one e-mail address, from any client."""
    config = env.agenta.auth_code_rate_limit
    if not config.enabled:
        return

    key = _EMAIL_KEY_PREFIX + "requests:" + _email_key(email)
    await _enforce_limits(
        api_name=api_name,
        limits=[
            (
                "email_requests_per_window",
                key + ":window",
                config.email_requests_per_window,
                config.window_seconds,
            ),
            (
                "email_requests_per_day",
                key + ":day",
                config.email_requests_per_day,
                _DAY_SECONDS,
            ),
        ],
        email=email,
        client_ip=client_ip,
    )


async def enforce_auth_code_resend_limit(
    *,
    device_id: str,
    email: str,
    api_name: str,
    client_ip: Optional[str],
) -> None:
    """Limit the code e-mails re-sent per code device and window, and per e-mail address
    and day. Resends have their own budget and do not count against the codes created
    for an address, so resends cannot use up the codes of an address."""
    config = env.agenta.auth_code_rate_limit
    if not config.enabled:
        return

    await _enforce_limits(
        api_name=api_name,
        limits=[
            (
                "device_resends_per_window",
                _DEVICE_KEY_PREFIX + "resends:" + _digest(device_id),
                config.device_resends_per_window,
                config.window_seconds,
            ),
            (
                "email_resends_per_day",
                _EMAIL_KEY_PREFIX + "resends:" + _email_key(email) + ":day",
                config.email_resends_per_day,
                _DAY_SECONDS,
            ),
        ],
        email=email,
        client_ip=client_ip,
    )


async def enforce_auth_code_guess_limit(
    *,
    pre_auth_session_id: str,
    email: str,
    api_name: str,
    client_ip: Optional[str],
) -> None:
    """Limit the codes entered for one code device.

    The counter is atomic, so parallel guesses on one device count exactly. The limit is
    per device and not per e-mail address, so guesses on other devices cannot use up the
    guesses of the device that holds the right code.
    """
    config = env.agenta.auth_code_rate_limit
    if not config.enabled:
        return

    await _enforce_limits(
        api_name=api_name,
        limits=[
            (
                "device_guesses_per_window",
                _DEVICE_KEY_PREFIX + "guesses:" + _digest(pre_auth_session_id),
                config.device_guesses_per_window,
                config.window_seconds,
            )
        ],
        email=email,
        client_ip=client_ip,
    )


async def enforce_auth_discover_rate_limit(
    *,
    request: BaseRequest,
) -> None:
    """Allow at most `discover_requests_per_window` discover requests per client IP per
    `window_seconds`, in a counter of its own."""
    config = env.agenta.auth_code_rate_limit
    await _enforce_ip_limit(
        request=request,
        api_name="discover",
        key_prefix=_KEY_PREFIX + "discover:",
        limit=config.discover_requests_per_window,
        fail_closed=True,
    )


# ---------------------------------------------------------------------------
# Limits over all client IPs together
# ---------------------------------------------------------------------------
#
# One counter per route, and one per sign-up path, for the whole deployment, whatever
# the client IP and the e-mail address. They fail closed: when Redis does not answer,
# the request is refused.

SIGNUP_LIMIT_MESSAGE = "Too many sign-ups right now. Try again later."
SIGNUP_UNAVAILABLE_MESSAGE = "Sign-up is not available right now. Try again later."

_TOTAL_KEY_PREFIX = "auth:total:"

ROUTE_DISCOVER = "discover"
ROUTE_CODE_REQUEST = "code_request"
ROUTE_CODE_ENTRY = "code_entry"

SIGNUP_PATH_EMAIL_OTP = "email:otp"
SIGNUP_PATH_EMAIL_PASSWORD = "email:password"
SIGNUP_PATH_SSO = "sso"
SIGNUP_PATH_INVITATION = "invitation"
SIGNUP_PATH_ADMIN = "admin"


def _log_total_refusal(
    *,
    kind: str,
    name: str,
    reason: str,
    source: Optional[str],
    count: Optional[int] = None,
    limit: Optional[int] = None,
    window_seconds: Optional[int] = None,
    email: Optional[str] = None,
    request: Optional[BaseRequest] = None,
    caller: Optional[str] = None,
) -> None:
    """One line per refusal, with the reason. It names the e-mail domain, never the
    address. A refusal because a check could not run is an error."""
    write = log.warning if reason == "over_limit" else log.error
    write(
        "[AUTH] Total auth limit refused the request kind=%s name=%s reason=%s source=%s count=%s max=%s window_seconds=%s email_domain=%r client_ip=%r caller=%s",
        kind,
        name,
        reason,
        source,
        count,
        limit,
        window_seconds,
        email_domain(email),
        (get_client_ip(request) or _peer_ip(request)) if request is not None else None,
        caller,
    )


async def _enforce_totals(
    *,
    kind: str,
    source: str,
    limits: list[tuple[str, str, int, int]],
    limit_message: str,
    unavailable_message: str,
    email: Optional[str] = None,
    request: Optional[BaseRequest] = None,
    caller: Optional[str] = None,
) -> None:
    """Count one call against each (name, key, limit, window). Refuse above a limit,
    and when Redis does not answer. Each refusal writes one log line."""
    for name, key, limit, window_seconds in limits:
        fields = dict(
            kind=kind,
            name=name,
            source=source,
            window_seconds=window_seconds,
            email=email,
            request=request,
            caller=caller,
        )
        try:
            count = await _count_in_window(_TOTAL_KEY_PREFIX + key, window_seconds)
        except Exception:
            _log_total_refusal(reason="redis_unavailable", **fields)
            raise ServiceUnavailableException(message=unavailable_message) from None

        if count > limit:
            _log_total_refusal(reason="over_limit", count=count, limit=limit, **fields)
            raise TooManyRequestsException(message=limit_message)


async def enforce_auth_route_total_limit(
    *,
    route: str,
    api_name: str,
    request: Optional[BaseRequest],
) -> None:
    """Allow at most the configured number of requests to `route` per window, from all
    client IPs together. The answer does not depend on the e-mail address."""
    config = env.agenta.auth_total_limit
    if not config.enabled:
        return

    limits = {
        ROUTE_DISCOVER: config.discover_per_window,
        ROUTE_CODE_REQUEST: config.code_requests_per_window,
        ROUTE_CODE_ENTRY: config.code_entries_per_window,
    }
    await _enforce_totals(
        kind="route",
        source=api_name,
        limits=[(route, "route:" + route, limits[route], config.route_window_seconds)],
        limit_message=AUTH_CODE_RATE_LIMIT_MESSAGE,
        unavailable_message=AUTH_CODE_UNAVAILABLE_MESSAGE,
        request=request,
    )


def refuse_signup_unavailable(
    *,
    reason: str,
    source: str,
    email: Optional[str],
    request: Optional[BaseRequest],
) -> None:
    """Refuse a sign-up whose limit cannot be checked, with one log line."""
    _log_total_refusal(
        kind="signup",
        name=source,
        reason=reason,
        source=source,
        email=email,
        request=request,
    )
    raise ServiceUnavailableException(message=SIGNUP_UNAVAILABLE_MESSAGE)


def signup_path(method: str, *, invited: bool) -> str:
    """The sign-up path a new account counts on. `method` is the sign-in method name:
    email:otp, email:password, social:<provider> or sso:<organization>:<provider>. A new
    user with a pending invitation counts on the invitation path."""
    if invited:
        return SIGNUP_PATH_INVITATION
    if method.startswith("sso:"):
        return SIGNUP_PATH_SSO
    return method


def _signup_limit(path: str) -> tuple[int, bool]:
    """The limit per window of a sign-up path, and whether the path is open to
    everyone and so also counts in the day total of the open paths."""
    config = env.agenta.auth_total_limit
    if path == SIGNUP_PATH_EMAIL_OTP:
        return config.signups_email_otp_per_window, True
    if path == SIGNUP_PATH_EMAIL_PASSWORD:
        return config.signups_email_password_per_window, True
    if path.startswith("social:"):
        return config.signups_social_per_window, True
    if path == SIGNUP_PATH_SSO:
        return config.signups_sso_per_window, False
    if path == SIGNUP_PATH_INVITATION:
        return config.signups_invitation_per_window, False
    if path == SIGNUP_PATH_ADMIN:
        return config.signups_admin_per_window, False
    raise ValueError(f"Unknown sign-up path: {path}")


async def enforce_signup_total_limit(
    *,
    path: str,
    email: Optional[str],
    request: Optional[BaseRequest],
    caller: Optional[str] = None,
) -> None:
    """Count one new account on its sign-up path, from all client IPs together, and on
    the day total when the path is open to everyone. Refuse above a limit."""
    config = env.agenta.auth_total_limit
    if not config.enabled:
        return

    path_limit, is_open = _signup_limit(path)
    limits = [
        (path, "signup:" + path, path_limit, config.signup_window_seconds),
    ]
    if is_open:
        limits.append(
            (
                "open_per_day",
                "signup:open:day",
                config.signups_open_per_day,
                _DAY_SECONDS,
            )
        )
    await _enforce_totals(
        kind="signup",
        source=path,
        limits=limits,
        limit_message=SIGNUP_LIMIT_MESSAGE,
        unavailable_message=SIGNUP_UNAVAILABLE_MESSAGE,
        email=email,
        request=request,
        caller=caller,
    )
