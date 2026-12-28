import httpx

from supertokens_python.framework.request import BaseRequest

from oss.src.utils.exceptions import UnauthorizedException
from oss.src.utils.client_ip import get_client_ip
from oss.src.utils.env import env
from oss.src.utils.logging import get_module_logger

TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
TURNSTILE_TOKEN_HEADER = "x-turnstile-token"
TURNSTILE_FAILURE_MESSAGE = "Security check failed. Please try again."

log = get_module_logger(__name__)
_turnstile_disabled_reason_logged = False


def is_turnstile_enabled() -> bool:
    return env.cloudflare.turnstile.enabled


def has_turnstile_token(request: BaseRequest) -> bool:
    return bool((request.get_header(TURNSTILE_TOKEN_HEADER) or "").strip())


def _normalize_hostname(hostname: str | None) -> str:
    return (hostname or "").strip().lower()


async def verify_turnstile_or_raise(
    *,
    request: BaseRequest,
    auth_flow: str | None = None,
) -> None:
    global _turnstile_disabled_reason_logged

    config = env.cloudflare.turnstile

    # Required, or set up with one key only: the check cannot run, so it refuses.
    if config.misconfigured:
        log.error(
            "[AUTH] Turnstile refused: the check is required or half configured "
            "but its site key or secret key is missing auth_flow=%s",
            auth_flow,
        )
        raise UnauthorizedException(message=TURNSTILE_FAILURE_MESSAGE)

    # Not configured at all (no key, not required): the bot check is off.
    if not config.enabled:
        if not _turnstile_disabled_reason_logged:
            log.info("[AUTH] Turnstile verification skipped reason=not_configured")
            _turnstile_disabled_reason_logged = True
        return

    token = (request.get_header(TURNSTILE_TOKEN_HEADER) or "").strip()
    if not token:
        log.warning(
            "[AUTH] Turnstile token missing auth_flow=%s client_ip=%s",
            auth_flow,
            get_client_ip(request),
        )
        raise UnauthorizedException(message="Please complete the security check.")

    payload = {
        "secret": env.cloudflare.turnstile.secret_key or "",
        "response": token,
    }

    remote_ip = get_client_ip(request)
    if remote_ip:
        payload["remoteip"] = remote_ip

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.post(TURNSTILE_VERIFY_URL, data=payload)
            response.raise_for_status()
        verification_result = response.json()
    except (httpx.HTTPError, ValueError):
        log.error(
            "[AUTH] Turnstile verification failed auth_flow=%s client_ip=%s",
            auth_flow,
            remote_ip,
            exc_info=True,
        )
        raise UnauthorizedException(message=TURNSTILE_FAILURE_MESSAGE) from None

    if verification_result.get("success") is True:
        actual_hostname = _normalize_hostname(verification_result.get("hostname"))
        expected_hostnames = env.cloudflare.turnstile.allowed_hostnames

        if expected_hostnames and actual_hostname not in expected_hostnames:
            log.warning(
                "[AUTH] Turnstile verification rejected auth_flow=%s hostname=%s expected_hostnames=%s client_ip=%s",
                auth_flow,
                actual_hostname or None,
                sorted(expected_hostnames),
                remote_ip,
            )
            raise UnauthorizedException(message=TURNSTILE_FAILURE_MESSAGE)

        actual_action = (verification_result.get("action") or "").strip().lower()
        expected_actions = env.cloudflare.turnstile.allowed_actions

        if expected_actions and actual_action not in expected_actions:
            log.warning(
                "[AUTH] Turnstile verification rejected auth_flow=%s action=%s expected_actions=%s client_ip=%s",
                auth_flow,
                actual_action or None,
                sorted(expected_actions),
                remote_ip,
            )
            raise UnauthorizedException(message=TURNSTILE_FAILURE_MESSAGE)

        log.info(
            "[AUTH] Turnstile verification succeeded auth_flow=%s hostname=%s action=%s client_ip=%s",
            auth_flow,
            actual_hostname or None,
            verification_result.get("action"),
            remote_ip,
        )
        return

    log.warning(
        "[AUTH] Turnstile verification failed auth_flow=%s error_codes=%s hostname=%s action=%s client_ip=%s",
        auth_flow,
        verification_result.get("error-codes"),
        verification_result.get("hostname"),
        verification_result.get("action"),
        remote_ip,
    )
    raise UnauthorizedException(message=TURNSTILE_FAILURE_MESSAGE)
