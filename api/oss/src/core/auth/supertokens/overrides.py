import asyncio
import hashlib
import json
import time
from base64 import b64decode
from typing import Callable, Dict, Any, List, Optional, Union
from socket import gaierror
from traceback import extract_tb
from urllib.parse import urlparse

import httpx
from fastapi import HTTPException

from oss.src.utils.logging import get_module_logger
from oss.src.utils.lazy import _load_posthog

from supertokens_python.recipe.thirdparty.provider import (
    ProviderInput,
    ProviderConfig,
    ProviderClientConfig,
    Provider,
    RedirectUriInfo,
)
from supertokens_python.recipe.thirdparty.providers.custom import (
    get_supertokens_user_info_result_from_raw_user_info,
)
from supertokens_python.recipe.thirdparty.types import (
    RawUserInfoFromProvider,
    UserInfo,
)
from supertokens_python.recipe.thirdparty.interfaces import (
    RecipeInterface as ThirdPartyRecipeInterface,
    APIInterface as ThirdPartyAPIInterface,
    SignInUpOkResult,
    SignInUpNotAllowed,
    APIOptions,
)
from supertokens_python.recipe.thirdparty.recipe_implementation import (
    find_and_create_provider_instance,
)
from supertokens_python.asyncio import (
    delete_user as delete_supertokens_user,
    list_users_by_account_info,
    get_user as get_user_from_supertokens,
)
from supertokens_python.recipe.passwordless.interfaces import (
    RecipeInterface as PasswordlessRecipeInterface,
    APIInterface as PasswordlessAPIInterface,
    APIOptions as PasswordlessAPIOptions,
    ConsumeCodeOkResult,
    SignInUpPostNotAllowedResponse,
)
from supertokens_python.recipe.emailpassword.interfaces import (
    ConsumePasswordResetTokenOkResult,
    EmailAlreadyExistsError,
    GeneratePasswordResetTokenPostOkResult,
    PasswordResetTokenInvalidError,
    RecipeInterface as EmailPasswordRecipeInterface,
    APIInterface as EmailPasswordAPIInterface,
    APIOptions as EmailPasswordAPIOptions,
    SignInOkResult as EmailPasswordSignInOkResult,
    SignUpOkResult as EmailPasswordSignUpOkResult,
    SignInPostNotAllowedResponse,
    SignUpPostNotAllowedResponse,
    WrongCredentialsError,
)
from supertokens_python.recipe.emailpassword.types import FormField
from supertokens_python.recipe.session.interfaces import (
    RecipeInterface as SessionRecipeInterface,
)
from supertokens_python.recipe.session import SessionContainer
from supertokens_python.recipe.session.asyncio import get_session
from supertokens_python.framework import BaseRequest
from supertokens_python.types import RecipeUserId, AccountInfo


from oss.src.utils.common import is_cloud
from oss.src.utils.env import env
from oss.src.utils.exceptions import (
    ServiceUnavailableException,
    TooManyRequestsException,
    UnauthorizedException,
)
from oss.src.utils.request_text import INVALID_REQUEST_DETAIL, loggable_text
from oss.src.utils.validators import is_input_email
from oss.src.core.auth.helper import (
    email_domain,
    email_log_ref,
    ensure_auth_info_not_blocked,
    is_auth_info_blocked,
    is_sso_required_email,
    parse_auth_info,
)
from oss.src.core.auth.service import AuthService
from oss.src.core.telemetry.service import (
    cloud_event_properties,
    cloud_region,
    deployment_url,
    distinct_id_for,
    instance_groups,
    self_hosted_event_properties,
)
from oss.src.utils.version import get_agenta_version
from oss.src.core.webhooks.utils import resolve_validated_webhook_ip
from oss.src.core.gateways.egress import _pin_to_resolved_address
from oss.src.dbs.postgres.users.dao import IdentitiesDAO
from oss.src.core.users.types import UserIdentityCreate
from oss.src.core.auth.rate_limit import (
    ROUTE_CODE_REQUEST,
    SIGNUP_LIMIT_MESSAGE,
    SIGNUP_UNAVAILABLE_MESSAGE,
    enforce_auth_code_consume_rate_limit,
    enforce_auth_code_rate_limit,
    enforce_auth_route_total_limit,
    enforce_signup_total_limit,
    refuse_signup_unavailable,
    signup_path,
)
from oss.src.core.auth.passwordless_guard import (
    guard_consume_code,
    guard_create_code,
    guard_resend_code,
)
from oss.src.utils.client_ip import get_client_ip
from oss.src.core.auth.turnstile import (
    has_turnstile_token,
    verify_turnstile_or_raise,
)
from oss.src.services import db_manager

from oss.src.services.db_manager import get_user_with_email

log = get_module_logger(__name__)

# DAOs for accessing user identities (always available)
identities_dao = IdentitiesDAO()

# Organization providers DAO (EE). These imports stay below the module setup above
# to keep the import order they had under the old edition check.
from oss.src.services.commoners import (  # noqa: E402
    AccountAlreadyExistsError,
    create_accounts,
)
from ee.src.dbs.postgres.organizations.dao import OrganizationProvidersDAO  # noqa: E402
from oss.src.core.secrets.services import VaultService  # noqa: E402
from oss.src.dbs.postgres.secrets.dao import SecretsDAO  # noqa: E402

providers_dao = OrganizationProvidersDAO()

# Auth service for domain policy enforcement
auth_service = AuthService()


def _log_auth_attempt(
    *,
    auth_method: str,
    api_name: str,
    api_options: Union[APIOptions, EmailPasswordAPIOptions, PasswordlessAPIOptions],
    email: Optional[str] = None,
    tenant_id: Optional[str] = None,
    provider_id: Optional[str] = None,
) -> None:
    log.info(
        "[AUTH] Auth attempt auth_method=%s api_name=%s email_domain=%s client_ip=%s turnstile_token_present=%s tenant_id=%s provider_id=%s",
        auth_method,
        api_name,
        email_domain(email),
        get_client_ip(api_options.request),
        has_turnstile_token(api_options.request),
        tenant_id,
        provider_id,
    )


def _merge_session_identities(
    session: Optional[Any], method: Optional[str]
) -> List[str]:
    session_identities: List[str] = []
    if session is not None:
        try:
            payload = session.get_access_token_payload()
            session_identities = payload.get("session_identities") or []
        except Exception:
            session_identities = []
    if method:
        if method not in session_identities:
            session_identities = list(session_identities) + [method]
    return session_identities or ([method] if method else [])


# user_context key for the session the third-party API override loaded.
_SIGNED_IN_SESSION_KEY = "agenta_signed_in_session"

_EXISTING_ACCOUNT_MESSAGE = "An account with this email already exists. Sign in with the method you used before."

# The one answer for a provider address that the provider has not verified. It is the
# same whether or not the address has an account.
UNVERIFIED_PROVIDER_EMAIL_MESSAGE = (
    "This sign-in provider has not confirmed your email address. "
    "Confirm it with the provider, or continue with your email address instead."
)

# The web app matches this exact text to link "Contact sales" (SIGNUPS_PAUSED_MESSAGE in @agenta/auth).
SIGNUPS_PAUSED_MESSAGE = (
    "We're experiencing heavy traffic and have paused new signups. "
    "Contact sales to get access."
)


def _signups_paused() -> bool:
    """True when new sign-ups are paused. Only Agenta cloud reads the setting; every
    other install ignores it."""
    return is_cloud() and env.agenta.access.signups_paused


class SignupsPausedError(UnauthorizedException):
    """The account step refused a new user because sign-ups are paused."""

    def __init__(self) -> None:
        super().__init__(message=SIGNUPS_PAUSED_MESSAGE)


async def _is_signup_refused(
    email: Optional[str],
    *,
    method: str,
    request: Optional[BaseRequest] = None,
    via_org_sso: bool = False,
) -> bool:
    """The one sign-up pause rule. True when sign-ups are paused and the email may
    not create an account: it has no Agenta user, no pending invitation, and does not
    come through its organization's SSO. An address without one valid domain part is
    refused, and so is an address whose check fails. Each refusal writes one log
    line."""
    if not _signups_paused():
        return False
    auth_info = parse_auth_info(email)
    if auth_info is not None and auth_info.domain:
        try:
            if await get_user_with_email(email=auth_info.email) is not None:
                return False
            if via_org_sso:
                return False
            if await db_manager.has_pending_invitation(auth_info.email):
                return False
        except Exception:
            _log_signup_refused(
                method=method,
                email_domain=auth_info.domain,
                request=request,
                check_failed=True,
            )
            return True
    _log_signup_refused(
        method=method,
        email_domain=auth_info.domain if auth_info is not None else None,
        request=request,
    )
    return True


def _log_signup_refused(
    *,
    method: str,
    email_domain: Optional[str],
    request: Optional[BaseRequest],
    check_failed: bool = False,
) -> None:
    log.warning(
        "[AUTH] Sign-up refused rule=signups_paused method=%s email_domain=%s client_ip=%s check_failed=%s",
        method,
        email_domain,
        get_client_ip(request) if request is not None else None,
        check_failed,
    )


async def _is_stored_code_refused(
    *,
    api_options: PasswordlessAPIOptions,
    tenant_id: str,
    pre_auth_session_id: str,
    device_id: str,
    user_context: Dict[str, Any],
) -> bool:
    """True when the pause refuses the address of the stored e-mail code of a resend:
    a code sent before the pause started, or to an invitation that ended since, gets
    no new e-mail.

    The resend finds its code by `device_id`, as SuperTokens does, and the code must
    belong to the request's `pre_auth_session_id`. No matching code, or a failed
    lookup, refuses."""
    if not _signups_paused():
        return False
    try:
        device = await api_options.recipe_implementation.list_codes_by_device_id(
            device_id=device_id,
            tenant_id=tenant_id,
            user_context=user_context,
        )
        if device is not None and device.pre_auth_session_id != pre_auth_session_id:
            device = None
    except Exception:
        _log_signup_refused(
            method="email:otp",
            email_domain=None,
            request=api_options.request,
            check_failed=True,
        )
        return True
    if device is None:
        _log_signup_refused(
            method="email:otp", email_domain=None, request=api_options.request
        )
        return True
    return await _is_signup_refused(
        device.email, method="email:otp", request=api_options.request
    )


# The refusal text for an address whose domain must use single sign-on.
_ACCESS_DENIED_MESSAGE = "Access Denied."


def _request_from_user_context(user_context: Dict[str, Any]) -> Optional[Any]:
    # The SDK keeps the request of its own API routes in the user context.
    default = user_context.get("_default")
    return default.get("request") if isinstance(default, dict) else None


def _is_refused_for_sso_required_domain(
    email: Optional[str],
    *,
    method: str,
    user_context: Dict[str, Any],
    request: Optional[Any] = None,
) -> bool:
    """True when the address is in a domain that must sign in with its organization's
    SSO. Logs each refusal with the domain and the keyed hash of the address, never the
    address."""
    if not is_sso_required_email(email):
        return False
    request = request or _request_from_user_context(user_context)
    log.info(
        "[AUTH] Sign-in refused, the domain requires SSO",
        method=method,
        email_domain=email_domain(email),
        email_ref=email_log_ref(email),
        client_ip=get_client_ip(request) if request is not None else None,
    )
    return True


# user_context key: the code request is for an address that may not sign up now.
_SKIP_CODE_EMAIL_KEY = "agenta_skip_code_email"

# Code e-mails that are being sent. A reference keeps each task alive until it ends.
_code_email_tasks: "set[asyncio.Task]" = set()
# At most this many code e-mails wait or run in one worker; above it a new one is dropped.
_CODE_EMAIL_MAX_PENDING = 1000
_CODE_EMAIL_MAX_SENDING = 20
_CODE_EMAIL_SEND_TIMEOUT_SECONDS = 30
_code_email_slots = asyncio.Semaphore(_CODE_EMAIL_MAX_SENDING)


# user_context key: who asked for the code, for the delivery log lines.
_CODE_REQUEST_KEY = "agenta_code_request"


def _code_email_fields(template_vars, user_context: Dict[str, Any]) -> Dict[str, Any]:
    """Log fields of one code e-mail. Never the address or the code."""
    pre_auth_session_id = getattr(template_vars, "pre_auth_session_id", None) or ""
    return {
        **(user_context.get(_CODE_REQUEST_KEY) or {}),
        "email_domain": email_domain(getattr(template_vars, "email", None)),
        "pre_auth_session_id_prefix": pre_auth_session_id[:8] or None,
    }


async def _send_code_email(send_email, template_vars, user_context) -> None:
    try:
        async with _code_email_slots:
            await asyncio.wait_for(
                send_email(template_vars, user_context),
                timeout=_CODE_EMAIL_SEND_TIMEOUT_SECONDS,
            )
    except asyncio.CancelledError:
        log.error(
            "[AUTH] Passwordless code e-mail cancelled",
            **_code_email_fields(template_vars, user_context),
        )
        raise
    except Exception as error:  # pylint: disable=broad-exception-caught
        log.error(
            "[AUTH] Passwordless code e-mail failed",
            error_type=type(error).__name__,
            **_code_email_fields(template_vars, user_context),
        )


async def drain_code_emails(timeout: float) -> None:
    """Wait up to `timeout` seconds for the code e-mails that are still being sent."""
    if not _code_email_tasks:
        return
    _done, pending = await asyncio.wait(set(_code_email_tasks), timeout=timeout)
    if pending:
        log.error(
            "[AUTH] Passwordless code e-mails not sent at shutdown", count=len(pending)
        )


def override_passwordless_email_delivery(original_implementation):
    """Send code e-mails outside the request, so the answer to a code request does not
    depend on the delivery. Send none for a request marked with `_SKIP_CODE_EMAIL_KEY`."""
    original_send_email = original_implementation.send_email

    async def send_email(template_vars, user_context: Dict[str, Any]) -> None:
        if user_context.get(_SKIP_CODE_EMAIL_KEY):
            return
        if len(_code_email_tasks) >= _CODE_EMAIL_MAX_PENDING:
            log.error(
                "[AUTH] Passwordless code e-mail dropped: too many pending",
                pending=len(_code_email_tasks),
                **_code_email_fields(template_vars, user_context),
            )
            return
        task = asyncio.create_task(
            _send_code_email(original_send_email, template_vars, user_context)
        )
        _code_email_tasks.add(task)
        task.add_done_callback(_code_email_tasks.discard)

    original_implementation.send_email = send_email  # type: ignore
    return original_implementation


def _prepare_code_email(
    *,
    refused: bool,
    api_name: str,
    tenant_id: str,
    api_options: PasswordlessAPIOptions,
    user_context: Dict[str, Any],
) -> None:
    """Keep the request fields for the delivery log lines. A code request or resend
    that the sign-up pause refuses gets the normal answer, and no e-mail. The answer is
    the same for every address."""
    request_fields = {
        "api_name": api_name,
        "client_ip": get_client_ip(api_options.request),
        "tenant_id": tenant_id,
    }
    user_context[_CODE_REQUEST_KEY] = request_fields
    if refused:
        user_context[_SKIP_CODE_EMAIL_KEY] = True
        log.info(
            "[AUTH] Passwordless code e-mail skipped: sign-ups paused",
            **request_fields,
        )


def _thirdparty_method_name(third_party_id: str) -> str:
    if third_party_id.startswith("sso:"):
        return third_party_id
    if third_party_id == "google":
        return "social:google"
    if third_party_id == "github":
        return "social:github"
    return f"social:{third_party_id}"


def _has_emailpassword_login_method(st_users: List[Any]) -> bool:
    return any(
        getattr(lm, "recipe_id", None) == "emailpassword"
        for user in st_users
        for lm in (getattr(user, "login_methods", None) or [])
    )


def _is_only_matching_thirdparty_login(
    st_users: List[Any],
    *,
    third_party_id: str,
    third_party_user_id: str,
) -> bool:
    """True when SuperTokens has at least one login method for this email and every
    login method is this exact (third_party_id, third_party_user_id) credential."""
    login_methods = [
        lm for user in st_users for lm in (getattr(user, "login_methods", None) or [])
    ]
    if not login_methods:
        return False

    for lm in login_methods:
        if getattr(lm, "recipe_id", None) != "thirdparty":
            return False
        tp = getattr(lm, "third_party", None)
        if (
            tp is None
            or getattr(tp, "id", None) != third_party_id
            or getattr(tp, "user_id", None) != third_party_user_id
        ):
            return False
    return True


def _has_only_unverified_emailpassword(
    existing_st_users: List[Any],
    existing_identities: List[Any],
    email: str,
) -> bool:
    """True when the existing account has an unverified email/password login
    and no verified login method for `email`."""
    login_methods = [
        lm
        for user in existing_st_users
        for lm in (getattr(user, "login_methods", None) or [])
        if _login_method_has_email(lm, email)
    ]
    if login_methods:
        has_unverified_ep = any(
            getattr(lm, "recipe_id", None) == "emailpassword"
            and not getattr(lm, "verified", False)
            for lm in login_methods
        )
        if not has_unverified_ep:
            return False

        # An org SSO login passed the verified-domain check when it was added,
        # even when its identity provider sent no email_verified claim.
        has_verified_login = any(
            getattr(lm, "recipe_id", None) == "passwordless"
            or bool(getattr(lm, "verified", False))
            or str(
                getattr(getattr(lm, "third_party", None), "id", None) or ""
            ).startswith("sso:")
            for lm in login_methods
        )
        return not has_verified_login

    identity_methods = {
        getattr(identity, "method", None) for identity in existing_identities
    }
    identity_methods.discard(None)
    return identity_methods == {"email:password"}


def _login_method_has_email(login_method: Any, email: str) -> bool:
    parsed = parse_auth_info(getattr(login_method, "email", None))
    return parsed is not None and parsed.email == email


def _is_supertokens_email_verified(st_user: Any, email: str) -> bool:
    for lm in getattr(st_user, "login_methods", None) or []:
        parsed = parse_auth_info(getattr(lm, "email", None))
        if parsed is None or parsed.email != email:
            continue
        if getattr(lm, "verified", False):
            return True
    return False


async def _session_has_email(session: Optional[Any], email: str) -> bool:
    """True only when `session` is an active session of a SuperTokens user that
    already holds `email`. Email-based resolution maps that session to the same
    Agenta user, so the caller has proved it owns the account."""
    if session is None:
        return False

    try:
        session_user_id = session.get_user_id()
    except Exception:
        return False

    if not session_user_id:
        return False

    session_st_user = await get_user_from_supertokens(session_user_id)
    if session_st_user is None:
        return False

    target = parse_auth_info(email)
    if target is None:
        return False

    for candidate in getattr(session_st_user, "emails", None) or []:
        parsed = parse_auth_info(candidate)
        if parsed is not None and parsed.email == target.email:
            return True
    return False


async def _remove_refused_login(recipe_user_id: RecipeUserId, uid: str) -> None:
    """Delete the SuperTokens login of a refused sign-up, so it cannot sign in
    later. Retries a few times, because a login left behind still signs in."""
    for attempt in range(3):
        try:
            await delete_supertokens_user(
                recipe_user_id.get_as_string(),
                remove_all_linked_accounts=False,
            )
            return
        except Exception:
            if attempt < 2:
                await asyncio.sleep(0.2 * (attempt + 1))
    log.error(
        "[AUTH] Failed to remove the SuperTokens login of a refused sign-up",
        uid=uid,
        recipe_user_id=recipe_user_id.get_as_string(),
    )


async def _create_account(
    email: str,
    uid: str,
    *,
    allow_existing: bool = True,
    email_verified: bool = False,
    via_org_sso: bool = False,
    method: str,
    request: Optional[BaseRequest] = None,
) -> bool:
    """
    Create the internal user and related entities if missing.

    When `allow_existing` is True, an existing user returns False.
    When `allow_existing` is False, an existing user raises
    AccountAlreadyExistsError (from create_accounts, under its lock) instead of
    attaching the new login to it.

    While sign-ups are paused, a refused new user raises SignupsPausedError.

    Returns:
        True if a new user was created, False if user already existed.
    """
    auth_info = await ensure_auth_info_not_blocked(parse_auth_info(email))
    assert auth_info is not None

    # The pause rule runs before any row is created. A failed check refuses too.
    if await _is_signup_refused(
        auth_info.email, method=method, request=request, via_org_sso=via_org_sso
    ):
        raise SignupsPausedError()

    log.info(
        "[AUTH] _create_account start",
        email_ref=email_log_ref(auth_info.email),
        uid=uid,
    )
    existing_user = await get_user_with_email(email=auth_info.email)
    if existing_user is not None and allow_existing:
        log.info(
            "[AUTH] _create_account skip existing user",
            email_ref=email_log_ref(auth_info.email),
            uid=uid,
        )
        return False

    # While sign-ups are paused, a new user the rule above admits (invited, or
    # through their organization's SSO) gets no personal organization.
    create_personal_organization = not _signups_paused()

    payload = {
        "uid": uid,
        "email": auth_info.email,
    }

    # Both editions: create_accounts creates the user and, when the
    # allowlist permits, a personal organization. Users not allowed to
    # create an organization sign in org-less and join via invitation.
    user = await create_accounts(
        payload,
        allow_existing=allow_existing,
        email_verified=email_verified,
        create_personal_organization=create_personal_organization,
    )

    posthog = await _load_posthog()
    if posthog is not None:
        try:
            properties = {
                "source": "auth",
                "is_cloud": is_cloud(),
                "cloud_region": cloud_region(deployment_url()),
                "agenta_version": get_agenta_version(),
                **self_hosted_event_properties(),
            }
            # Self-hosted events carry no email and no instance URL.
            if env.stripe.enabled:
                properties.update(cloud_event_properties())
                properties["$set"] = {"email": auth_info.email}
            else:
                properties["$groups"] = await instance_groups()
            posthog.capture(
                distinct_id=await distinct_id_for(user.id),
                event="user_signed_up_v1",
                properties=properties,
            )
        except Exception as exc:
            log.warning(
                "[AUTH] PostHog signup event capture skipped",
                reason=str(exc),
            )
    log.info(
        "[AUTH] _create_account done", email_ref=email_log_ref(auth_info.email), uid=uid
    )
    return True


async def _enforce_new_account_limit(
    email: str,
    *,
    method: str,
    request: Optional[Any],
) -> None:
    """Count a new account on its sign-up path, over all client IPs. Call it only when
    the sign-in will make a new Agenta user. Raises TooManyRequestsException above the
    limit, and ServiceUnavailableException when the counter cannot be read."""
    if not env.agenta.auth_total_limit.enabled:
        return
    try:
        invited = await db_manager.has_pending_invitation(email)
    except Exception:
        # Without the answer the path is not known, so the sign-up is refused.
        refuse_signup_unavailable(
            reason="invitation_check_failed",
            source=method,
            email=email,
            request=request,
        )
    await enforce_signup_total_limit(
        path=signup_path(method, invited=invited),
        email=email,
        request=request,
    )


async def _create_identity_if_user_exists(
    email: str,
    method: str,
    subject: str,
    domain: Optional[str],
) -> Optional[Any]:
    internal_user = await get_user_with_email(email)
    if not internal_user:
        return None

    existing = await identities_dao.get_by_method_subject(
        method=method,
        subject=subject,
    )

    if not existing:
        await identities_dao.create(
            UserIdentityCreate(
                user_id=internal_user.id,
                method=method,
                subject=subject,
                domain=domain,
            )
        )

    return internal_user


async def _get_identities_for_user(
    internal_user: Optional[Any],
    fallback_method: str,
) -> List[str]:
    if internal_user:
        all_identities = await identities_dao.list_by_user(internal_user.id)
        return [identity.method for identity in all_identities]
    return [fallback_method]


_OIDC_ENDPOINT_FIELDS = (
    "authorization_endpoint",
    "token_endpoint",
    "userinfo_endpoint",
    "jwks_uri",
)


async def _oidc_pinned_request(
    method: str,
    url: str,
    *,
    data: Optional[Dict[str, Any]] = None,
    headers: Optional[Dict[str, str]] = None,
    timeout: float = 30.0,
) -> httpx.Response:
    """Resolve, range-check, and dial an OIDC endpoint pinned to its validated IP with
    redirects disabled."""
    resolved_ip = await asyncio.to_thread(resolve_validated_webhook_ip, url)
    pinned_url, host_header = _pin_to_resolved_address(url, resolved_ip)
    request_headers = dict(headers or {})
    request_headers["Host"] = host_header
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
        response = await client.request(
            method,
            pinned_url,
            data=data,
            headers=request_headers,
            extensions={"sni_hostname": urlparse(url).hostname or ""},
        )
    if 300 <= response.status_code < 400:
        raise ValueError("OIDC endpoint returned a redirect.")
    return response


async def _verify_oidc_id_token_pinned(
    id_token: str, jwks_uri: str, audience: str
) -> Dict[str, Any]:
    """Fetch `jwks_uri` over the pinned no-redirect transport and verify the RS256 ID token."""
    from jwt import decode as jwt_decode
    from jwt.algorithms import RSAAlgorithm

    response = await _oidc_pinned_request("GET", jwks_uri)
    key_payload = response.json()
    public_keys = [RSAAlgorithm.from_jwk(key) for key in key_payload["keys"]]

    err: Exception = Exception("id token verification failed")
    for key in public_keys:
        try:
            return jwt_decode(
                jwt=id_token,
                key=key,  # type: ignore[arg-type]
                audience=[audience],
                algorithms=["RS256"],
            )
        except Exception as exc:
            err = exc
    raise err


def _override_dynamic_oidc_provider(provider: Provider) -> Provider:
    """Pin SuperTokens' server-side OIDC calls (token, JWKS, userinfo) to validated IPs.

    Checking endpoint URLs during discovery alone leaves a check-then-dial gap: SuperTokens'
    default `GenericProvider` later opens its own unpinned `httpx.AsyncClient` and
    re-resolves `token_endpoint`, `jwks_uri`, and `user_info_endpoint`, allowing DNS
    rebinding to reach internal hosts. Overriding both outbound methods routes every
    request through `_oidc_pinned_request` with redirects disabled.

    The two methods follow `GenericProvider` in supertokens-python 0.31, cut down to the
    fields `_get_dynamic_oidc_provider` sets: client id and secret, PKCE, the ID token
    checked against `jwks_uri`, and the userinfo call with the bearer token. Check them
    against the library when supertokens-python moves to a new minor version.
    """

    async def exchange_auth_code_for_oauth_tokens(
        redirect_uri_info: RedirectUriInfo, user_context: Dict[str, Any]
    ) -> Dict[str, Any]:
        if provider.config.token_endpoint is None:
            raise Exception("ThirdParty provider's tokenEndpoint is not configured.")

        access_token_params: Dict[str, Any] = {
            "client_id": provider.config.client_id,
            "redirect_uri": redirect_uri_info.redirect_uri_on_provider_dashboard,
            "code": redirect_uri_info.redirect_uri_query_params["code"],
            "grant_type": "authorization_code",
        }
        if provider.config.client_secret is not None:
            access_token_params["client_secret"] = provider.config.client_secret
        if redirect_uri_info.pkce_code_verifier is not None:
            access_token_params["code_verifier"] = redirect_uri_info.pkce_code_verifier

        response = await _oidc_pinned_request(
            "POST",
            provider.config.token_endpoint,
            data=access_token_params,
            headers={
                "content-type": "application/x-www-form-urlencoded",
                "accept": "application/json",
            },
        )
        try:
            return response.json()
        except Exception:
            return {"message": response.text}

    async def get_user_info(
        oauth_tokens: Dict[str, Any], user_context: Dict[str, Any]
    ) -> UserInfo:
        access_token: Union[str, None] = oauth_tokens.get("access_token")
        id_token: Union[str, None] = oauth_tokens.get("id_token")

        raw_user_info_from_provider = RawUserInfoFromProvider({}, {})
        if id_token is not None and provider.config.jwks_uri is not None:
            raw_user_info_from_provider.from_id_token_payload = (
                await _verify_oidc_id_token_pinned(
                    id_token, provider.config.jwks_uri, provider.config.client_id
                )
            )

        if access_token is not None and provider.config.user_info_endpoint is not None:
            response = await _oidc_pinned_request(
                "GET",
                provider.config.user_info_endpoint,
                headers={"Authorization": f"Bearer {access_token}"},
            )
            raw_user_info_from_provider.from_user_info_api = response.json()

        user_info_result = get_supertokens_user_info_result_from_raw_user_info(
            provider.config, raw_user_info_from_provider
        )

        return UserInfo(
            third_party_user_id=user_info_result.third_party_user_id,
            email=user_info_result.email,
            raw_user_info_from_provider=raw_user_info_from_provider,
        )

    provider.exchange_auth_code_for_oauth_tokens = exchange_auth_code_for_oauth_tokens  # type: ignore[method-assign]
    provider.get_user_info = get_user_info  # type: ignore[method-assign]
    return provider


async def _fetch_checked_oidc_endpoints(issuer_url: str) -> Optional[Dict[str, str]]:
    """Read the issuer's discovery document and check every endpoint it names.

    The issuer discovery fetch is pinned to the checked address with redirects disabled,
    and each discovered endpoint is checked here and re-validated + pinned at call time by
    `_override_dynamic_oidc_provider`.
    """
    discovery_url = f"{issuer_url.rstrip('/')}/.well-known/openid-configuration"
    response = await _oidc_pinned_request("GET", discovery_url, timeout=10.0)
    if response.status_code != 200:
        return None
    document = response.json()
    if not isinstance(document, dict):
        return None

    endpoints: Dict[str, str] = {}
    for field in _OIDC_ENDPOINT_FIELDS:
        url = document.get(field)
        if not isinstance(url, str) or not url:
            if field == "jwks_uri":
                continue
            return None
        await asyncio.to_thread(resolve_validated_webhook_ip, url)
        endpoints[field] = url
    return endpoints


async def _get_dynamic_oidc_provider(third_party_id: str) -> Optional[ProviderInput]:
    """
    Fetch dynamic OIDC provider configuration from database.

    third_party_id format: "sso:{organization_slug}:{provider_slug}"
    """
    try:
        # Parse third_party_id: "sso:{organization_slug}:{provider_slug}"
        if not third_party_id.startswith("sso:"):
            return None

        parts = third_party_id.split(":", 2)
        if len(parts) != 3:
            return None

        _, organization_slug, provider_slug = parts

        organization = await db_manager.get_organization_by_slug(organization_slug)
        if not organization:
            return None

        # Fetch provider from database by organization_id and provider_slug
        provider = await providers_dao.get_by_slug(
            slug=provider_slug, organization_id=str(organization.id)
        )
        flags = (provider.flags or {}) if provider else {}
        if not flags.get("is_active") or not flags.get("is_valid"):
            return None

        # Extract OIDC config
        vault_service = VaultService(SecretsDAO())
        secret = await vault_service.get_secret_by_id(
            secret_id=provider.secret_id,
            organization_id=organization.id,
        )
        if not secret:
            log.warning(f"Secret not found for provider id={provider.id}")
            return None

        data = secret.data
        provider_settings = None
        if hasattr(data, "provider"):
            provider_settings = data.provider.model_dump()
        elif isinstance(data, dict):
            provider_settings = data.get("provider")

        if not isinstance(provider_settings, dict):
            log.warning(f"Invalid provider secret format for provider id={provider.id}")
            return None

        issuer_url = provider_settings.get("issuer_url")
        client_id = provider_settings.get("client_id")
        client_secret = provider_settings.get("client_secret")
        scopes = provider_settings.get("scopes", ["openid", "profile", "email"])

        if not issuer_url or not client_id or not client_secret:
            return None

        endpoints = await _fetch_checked_oidc_endpoints(issuer_url)
        if endpoints is None:
            log.warning(f"OIDC discovery failed for provider id={provider.id}")
            return None

        # Build ProviderInput for SuperTokens with pinned no-redirect egress override
        return ProviderInput(
            config=ProviderConfig(
                third_party_id=third_party_id,
                clients=[
                    ProviderClientConfig(
                        client_id=client_id,
                        client_secret=client_secret,
                        scope=scopes,
                    )
                ],
                authorization_endpoint=endpoints["authorization_endpoint"],
                token_endpoint=endpoints["token_endpoint"],
                user_info_endpoint=endpoints["userinfo_endpoint"],
                jwks_uri=endpoints.get("jwks_uri"),
            ),
            override=_override_dynamic_oidc_provider,
        )
    except Exception:
        # Log error but don't crash
        log.error(
            f"Error fetching dynamic OIDC provider {third_party_id}",
            exc_info=True,
        )
        return None


def override_emailpassword_apis(
    original: EmailPasswordAPIInterface,
):
    og_sign_up_post = original.sign_up_post
    og_sign_in_post = original.sign_in_post
    og_generate_password_reset_token_post = original.generate_password_reset_token_post

    async def verify_turnstile(
        *,
        api_options: EmailPasswordAPIOptions,
        user_context: Dict[str, Any],
        auth_flow: str,
    ) -> None:
        if user_context.get("turnstile_verified"):
            return

        await verify_turnstile_or_raise(
            request=api_options.request,
            auth_flow=auth_flow,
        )
        user_context["turnstile_verified"] = True

    async def sign_in_post(
        form_fields: List[FormField],
        tenant_id: str,
        session: Union[SessionContainer, None],
        should_try_linking_with_session_user: Union[bool, None],
        api_options: EmailPasswordAPIOptions,
        user_context: Dict[str, Any],
    ):
        email = next((f.value for f in form_fields if f.id == "email"), None)
        _log_auth_attempt(
            auth_method="emailpassword",
            api_name="sign_in_post",
            api_options=api_options,
            email=email,
            tenant_id=tenant_id,
        )
        await verify_turnstile(
            api_options=api_options,
            user_context=user_context,
            auth_flow="emailpassword_sign_in",
        )

        if _is_refused_for_sso_required_domain(
            email,
            method="email:password",
            user_context=user_context,
            request=api_options.request,
        ):
            return SignInPostNotAllowedResponse(_ACCESS_DENIED_MESSAGE)

        if email is not None and is_input_email(email):
            auth_info = await ensure_auth_info_not_blocked(parse_auth_info(email))
            assert auth_info is not None
            user = await get_user_with_email(auth_info.email)
            if user is not None and user.uid:
                user_id = str(user.uid)
                supertokens_user = await get_user_from_supertokens(user_id)
                if supertokens_user is not None:
                    login_method = next(
                        (
                            lm
                            for lm in supertokens_user.login_methods
                            if lm.recipe_user_id.get_as_string() == user_id
                            and lm.recipe_id == "emailpassword"
                        ),
                        None,
                    )
                    if login_method is not None:
                        assert login_method.email is not None

        try:
            return await og_sign_in_post(
                form_fields,
                tenant_id,
                session,
                should_try_linking_with_session_user,
                api_options,
                user_context,
            )
        except SignupsPausedError:
            return SignInPostNotAllowedResponse(SIGNUPS_PAUSED_MESSAGE)

    async def sign_up_post(
        form_fields: List[FormField],
        tenant_id: str,
        session: Union[SessionContainer, None],
        should_try_linking_with_session_user: Union[bool, None],
        api_options: EmailPasswordAPIOptions,
        user_context: Dict[str, Any],
    ):
        email = next((f.value for f in form_fields if f.id == "email"), None)
        _log_auth_attempt(
            auth_method="emailpassword",
            api_name="sign_up_post",
            api_options=api_options,
            email=email,
            tenant_id=tenant_id,
        )
        await enforce_auth_code_rate_limit(
            request=api_options.request,
            api_name="sign_up_post",
        )
        await verify_turnstile(
            api_options=api_options,
            user_context=user_context,
            auth_flow="emailpassword_sign_up",
        )

        if _is_refused_for_sso_required_domain(
            email,
            method="email:password",
            user_context=user_context,
            request=api_options.request,
        ):
            return SignUpPostNotAllowedResponse(_ACCESS_DENIED_MESSAGE)

        if await _is_signup_refused(
            email, method="email:password", request=api_options.request
        ):
            return SignUpPostNotAllowedResponse(SIGNUPS_PAUSED_MESSAGE)

        # The recipe `sign_up` override refuses an email that already has a user.
        try:
            return await og_sign_up_post(
                form_fields,
                tenant_id,
                session,
                should_try_linking_with_session_user,
                api_options,
                user_context,
            )
        except SignupsPausedError:
            return SignUpPostNotAllowedResponse(SIGNUPS_PAUSED_MESSAGE)

    async def generate_password_reset_token_post(
        form_fields: List[FormField],
        tenant_id: str,
        api_options: EmailPasswordAPIOptions,
        user_context: Dict[str, Any],
    ):
        email = next((f.value for f in form_fields if f.id == "email"), None)

        # The normal answer, with no e-mail, so the answer does not tell whether the
        # account exists.
        if _is_refused_for_sso_required_domain(
            email,
            method="email:password",
            user_context=user_context,
            request=api_options.request,
        ):
            return GeneratePasswordResetTokenPostOkResult()

        return await og_generate_password_reset_token_post(
            form_fields,
            tenant_id,
            api_options,
            user_context,
        )

    original.sign_up_post = sign_up_post  # type: ignore
    original.sign_in_post = sign_in_post  # type: ignore
    original.generate_password_reset_token_post = generate_password_reset_token_post  # type: ignore
    # No client calls the "email exists" route. Turned off, it answers 404.
    original.disable_email_exists_get = True
    return original


def override_passwordless_apis(
    original_implementation: PasswordlessAPIInterface,
):
    original_create_code_post = original_implementation.create_code_post
    original_resend_code_post = original_implementation.resend_code_post
    original_consume_code_post = original_implementation.consume_code_post

    async def verify_turnstile(
        *,
        api_options: PasswordlessAPIOptions,
        user_context: Dict[str, Any],
        auth_flow: str,
    ) -> None:
        if user_context.get("turnstile_verified"):
            return

        await verify_turnstile_or_raise(
            request=api_options.request,
            auth_flow=auth_flow,
        )
        user_context["turnstile_verified"] = True

    async def create_code_post(
        email: Union[str, None],
        phone_number: Union[str, None],
        session: Optional[SessionContainer],
        should_try_linking_with_session_user: Union[bool, None],
        tenant_id: str,
        api_options: PasswordlessAPIOptions,
        user_context: Dict[str, Any],
    ):
        _log_auth_attempt(
            auth_method="passwordless",
            api_name="create_code_post",
            api_options=api_options,
            email=email,
            tenant_id=tenant_id,
        )
        await enforce_auth_code_rate_limit(
            request=api_options.request,
            api_name="create_code_post",
        )
        await verify_turnstile(
            api_options=api_options,
            user_context=user_context,
            auth_flow="passwordless_create_code",
        )
        # The per-address limit runs first, so a request it refuses does not use the
        # shared limit.
        guarded = await guard_create_code(
            email=email, api_options=api_options, user_context=user_context
        )
        if guarded is not None:
            return guarded
        await enforce_auth_route_total_limit(
            route=ROUTE_CODE_REQUEST,
            api_name="create_code_post",
            request=api_options.request,
        )

        # Decide before a code is made, so a refused new user gets no e-mail.
        _prepare_code_email(
            refused=await _is_signup_refused(
                email, method="email:otp", request=api_options.request
            ),
            api_name="create_code_post",
            tenant_id=tenant_id,
            api_options=api_options,
            user_context=user_context,
        )

        return await original_create_code_post(
            email,
            phone_number,
            session,
            should_try_linking_with_session_user,
            tenant_id,
            api_options,
            user_context,
        )

    async def resend_code_post(
        device_id: str,
        pre_auth_session_id: str,
        session: Optional[SessionContainer],
        should_try_linking_with_session_user: Union[bool, None],
        tenant_id: str,
        api_options: PasswordlessAPIOptions,
        user_context: Dict[str, Any],
    ):
        _log_auth_attempt(
            auth_method="passwordless",
            api_name="resend_code_post",
            api_options=api_options,
            tenant_id=tenant_id,
        )
        await enforce_auth_code_rate_limit(
            request=api_options.request,
            api_name="resend_code_post",
        )
        # await verify_turnstile(
        #     api_options=api_options,
        #     user_context=user_context,
        #     auth_flow="passwordless_resend_code",
        # )

        guarded = await guard_resend_code(
            device_id=device_id,
            tenant_id=tenant_id,
            api_options=api_options,
            user_context=user_context,
        )
        if guarded is not None:
            return guarded

        _prepare_code_email(
            refused=await _is_stored_code_refused(
                api_options=api_options,
                tenant_id=tenant_id,
                pre_auth_session_id=pre_auth_session_id,
                device_id=device_id,
                user_context=user_context,
            ),
            api_name="resend_code_post",
            tenant_id=tenant_id,
            api_options=api_options,
            user_context=user_context,
        )

        return await original_resend_code_post(
            device_id,
            pre_auth_session_id,
            session,
            should_try_linking_with_session_user,
            tenant_id,
            api_options,
            user_context,
        )

    async def consume_code_post(
        pre_auth_session_id: str,
        user_input_code: Union[str, None],
        device_id: Union[str, None],
        link_code: Union[str, None],
        session: Optional[SessionContainer],
        should_try_linking_with_session_user: Optional[bool],
        tenant_id: str,
        api_options: PasswordlessAPIOptions,
        user_context: Dict[str, Any],
    ):
        _log_auth_attempt(
            auth_method="passwordless",
            api_name="consume_code_post",
            api_options=api_options,
            tenant_id=tenant_id,
        )
        await enforce_auth_code_consume_rate_limit(
            request=api_options.request,
            api_name="consume_code_post",
        )
        # await verify_turnstile(
        #     api_options=api_options,
        #     user_context=user_context,
        #     auth_flow="passwordless_consume_code",
        # )

        guarded = await guard_consume_code(
            pre_auth_session_id=pre_auth_session_id,
            tenant_id=tenant_id,
            api_options=api_options,
            user_context=user_context,
        )
        if guarded is not None:
            return guarded

        # No pause check before the code check: a wrong code gets the same answer for
        # every address. The account step refuses a new user only after a correct code,
        # and the recipe override then removes the new login.
        try:
            return await original_consume_code_post(
                pre_auth_session_id,
                user_input_code,
                device_id,
                link_code,
                session,
                should_try_linking_with_session_user,
                tenant_id,
                api_options,
                user_context,
            )
        except SignupsPausedError:
            return SignInUpPostNotAllowedResponse(SIGNUPS_PAUSED_MESSAGE)

    original_implementation.create_code_post = create_code_post  # type: ignore
    original_implementation.resend_code_post = resend_code_post  # type: ignore
    original_implementation.consume_code_post = consume_code_post  # type: ignore
    # No client calls the "email exists" and "phone number exists" routes.
    # Turned off, they answer 404.
    original_implementation.disable_email_exists_get = True
    original_implementation.disable_phone_number_exists_get = True
    return original_implementation


SIGN_IN_FAILED_DETAIL = "Sign-in failed. Please try again."
_PROVIDER_STEPS = ("exchange_auth_code_for_oauth_tokens", "get_user_info")
_PROVIDER_UNREACHABLE = (
    httpx.TimeoutException,
    httpx.NetworkError,
    httpx.RemoteProtocolError,
)


def _answer_failed_provider_steps(provider: Provider) -> None:
    """Answer a failed exchange with the identity provider with a fixed text.

    The provider can refuse the code or the tokens of the request, for example because
    they expired. SuperTokens then raises a plain exception, and the answer is 400. When
    the provider cannot be reached, the answer is 502. The log gets the error type and
    the place in the code, not the message, which can hold a token of the request.
    SuperTokens builds the provider object for each request.
    """

    def _wrap(step_name: str):
        original_step = getattr(provider, step_name)

        async def step(*args, **kwargs):
            try:
                return await original_step(*args, **kwargs)
            except Exception as exc:
                failed_at = extract_tb(exc.__traceback__)[-1]
                # The address check of a provider URL wraps a DNS failure in a ValueError.
                unreachable = isinstance(exc, _PROVIDER_UNREACHABLE) or isinstance(
                    exc.__cause__, gaierror
                )
                log.warning(
                    "[AUTH] thirdparty sign-in failed at the provider",
                    provider_id=loggable_text(str(provider.id), 128),
                    step=step_name,
                    error_type=type(exc).__name__,
                    failed_at=f"{failed_at.name}:{failed_at.lineno}",
                )
                raise HTTPException(
                    status_code=502 if unreachable else 400,
                    detail=SIGN_IN_FAILED_DETAIL,
                ) from exc

        return step

    for step_name in _PROVIDER_STEPS:
        setattr(provider, step_name, _wrap(step_name))


def _app_origins() -> set:
    origins = set()
    for url in (env.agenta.web_url, *env.agenta.app_origins):
        parsed = urlparse(url)
        if parsed.scheme and parsed.netloc:
            origins.add((parsed.scheme.lower(), parsed.netloc.lower()))
    return origins


def _is_apple_redirect_to_the_app(form_post_info: Dict[str, Any]) -> bool:
    """Whether the `state` of an Apple form post names an origin of this app."""
    try:
        state = json.loads(b64decode(form_post_info["state"]).decode("utf-8"))
        address = state["frontendRedirectURI"]
        if not (address.isascii() and address.isprintable()):
            # It goes into a response header.
            return False
        parsed = urlparse(address)
        return (parsed.scheme.lower(), parsed.netloc.lower()) in _app_origins()
    except (KeyError, TypeError, ValueError, AttributeError, RecursionError):
        return False


def override_thirdparty_apis(
    original_implementation: ThirdPartyAPIInterface,
):
    original_sign_in_up = original_implementation.sign_in_up_post
    original_apple_redirect = original_implementation.apple_redirect_handler_post

    async def apple_redirect_handler_post(
        form_post_info: Dict[str, Any],
        api_options: APIOptions,
        user_context: Dict[str, Any],
    ):
        if not _is_apple_redirect_to_the_app(form_post_info):
            log.info(
                "[AUTH] sign-in request refused",
                reason="apple_state_not_for_the_app",
                client_ip=get_client_ip(api_options.request),
            )
            raise HTTPException(status_code=400, detail=INVALID_REQUEST_DETAIL)
        return await original_apple_redirect(form_post_info, api_options, user_context)

    async def thirdparty_sign_in_up_post(
        provider: Provider,
        tenant_id: str,
        api_options: APIOptions,
        user_context: Dict[str, Any],
        redirect_uri_info: Optional[RedirectUriInfo] = None,
        oauth_tokens: Optional[Dict[str, Any]] = None,
        session: Optional[SessionContainer] = None,
        should_try_linking_with_session_user: Optional[bool] = None,
    ):
        _log_auth_attempt(
            auth_method="thirdparty",
            api_name="sign_in_up_post",
            api_options=api_options,
            tenant_id=tenant_id,
            provider_id=provider.id,
        )
        await verify_turnstile_or_raise(
            request=api_options.request,
            auth_flow="thirdparty_sign_in_up",
        )

        # The browser does not ask SuperTokens to link with the signed-in user, so
        # SuperTokens passes no session to the recipe. Load it here so the recipe
        # can see that a signed-in user adds a login to their own account. It is
        # used only for that check, never for SuperTokens account linking.
        signed_in_session = session
        if signed_in_session is None:
            try:
                signed_in_session = await get_session(
                    api_options.request,
                    session_required=False,
                    override_global_claim_validators=lambda _, __, ___: [],
                    user_context=user_context,
                )
            except Exception:
                signed_in_session = None
        user_context[_SIGNED_IN_SESSION_KEY] = signed_in_session

        _answer_failed_provider_steps(provider)
        response = await original_sign_in_up(
            provider,
            redirect_uri_info,
            oauth_tokens,
            session,
            should_try_linking_with_session_user,
            tenant_id,
            api_options,
            user_context,
        )

        return response

    original_implementation.sign_in_up_post = thirdparty_sign_in_up_post  # type: ignore
    original_implementation.apple_redirect_handler_post = apple_redirect_handler_post  # type: ignore
    # Only Apple posts to this route. Without Apple sign-in it answers 404.
    original_implementation.disable_apple_redirect_handler_post = (
        not env.identity.apple.enabled
    )

    return original_implementation


def disable_oauth2provider_apis(original_implementation):
    """Turn off the routes of the SuperTokens OAuth2 provider recipe: they answer 404.

    SuperTokens adds this recipe by itself. The product is not an OAuth2 provider and no
    client calls the routes.
    """
    for name in vars(original_implementation):
        if name.startswith("disable_"):
            setattr(original_implementation, name, True)
    return original_implementation


def override_thirdparty_functions(
    original_implementation: ThirdPartyRecipeInterface,
) -> ThirdPartyRecipeInterface:
    """Override third-party recipe functions to support dynamic providers."""

    original_sign_in_up = original_implementation.sign_in_up
    original_get_provider = original_implementation.get_provider

    async def sign_in_up(
        third_party_id: str,
        third_party_user_id: str,
        email: str,
        is_verified: bool,
        oauth_tokens: Dict[str, Any],
        raw_user_info_from_provider: Dict[str, Any],
        session: Optional[Any],
        should_try_linking_with_session_user: Optional[bool],
        tenant_id: str,
        user_context: Dict[str, Any],
    ) -> SignInUpOkResult:
        """
        Override sign_in_up to:
        1. Create user_identity record after successful authentication
        2. Populate session with user_identities array
        """
        auth_info = parse_auth_info(email)
        assert auth_info is not None

        if await is_auth_info_blocked(auth_info):
            return SignInUpNotAllowed("Access Denied.")

        is_org_sso = third_party_id.startswith("sso:")
        request = _request_from_user_context(user_context)

        # Google, GitHub and every other provider that is not organization SSO.
        if not is_org_sso and _is_refused_for_sso_required_domain(
            auth_info.email,
            method=_thirdparty_method_name(third_party_id),
            user_context=user_context,
            request=request,
        ):
            return SignInUpNotAllowed(_ACCESS_DENIED_MESSAGE)

        # An org SSO provider may sign in only emails in that org's verified domains.
        if is_org_sso and not (
            await auth_service.is_sso_email_allowed(third_party_id, auth_info.email)
        ):
            log.info(
                "[AUTH] SSO sign-in refused for unverified domain",
                third_party_id=third_party_id,
                email_domain=email_domain(auth_info.email),
                email_ref=email_log_ref(auth_info.email),
            )
            return SignInUpNotAllowed("Access Denied.")

        method = _thirdparty_method_name(third_party_id)

        # An org SSO email passed the verified-domain check above, so the org
        # vouches for it even when its identity provider sends no
        # `email_verified` claim (Microsoft Entra ID, for example). For every
        # other provider only an explicit true counts.
        email_proven = is_verified is True or is_org_sso

        existing_agenta_user = await get_user_with_email(email=auth_info.email)
        existing_st_users = await list_users_by_account_info(
            tenant_id=tenant_id,
            account_info=AccountInfo(email=auth_info.email),
        )

        # Bound: an Agenta identity links this provider login to the account. The
        # lookup runs for every sign-in, so a refusal below does the same work
        # whether or not the address has an account.
        existing_identity = await identities_dao.get_by_method_subject(
            method=method,
            subject=third_party_user_id,
        )
        is_bound_to_account = (
            existing_agenta_user is not None
            and existing_identity is not None
            and str(existing_identity.user_id) == str(existing_agenta_user.id)
        )

        is_returning_same_provider = is_bound_to_account
        if not is_returning_same_provider and _is_only_matching_thirdparty_login(
            existing_st_users,
            third_party_id=third_party_id,
            third_party_user_id=third_party_user_id,
        ):
            is_returning_same_provider = True

        found_existing_account = existing_agenta_user is not None or bool(
            existing_st_users
        )

        # An address the provider has not verified proves nothing about its owner:
        # it makes no account and joins none. Only the provider login that an
        # account already has may sign in again. This runs before the sign-up
        # pause and the sign-up counters, so the answer does not depend on
        # whether the address has an account.
        if not email_proven and not (
            existing_agenta_user is not None and is_returning_same_provider
        ):
            log.warning(
                "[AUTH] Sign-in refused, the provider has not verified the address",
                reason=(
                    "unverified_address_of_existing_account"
                    if existing_agenta_user is not None
                    else "unverified_address_without_account"
                ),
                method=method,
                tenant_id=tenant_id,
                email_domain=email_domain(auth_info.email),
                email_ref=email_log_ref(auth_info.email),
                client_ip=get_client_ip(request) if request is not None else None,
            )
            return SignInUpNotAllowed(UNVERIFIED_PROVIDER_EMAIL_MESSAGE)

        if await _is_signup_refused(
            auth_info.email, method=method, request=request, via_org_sso=is_org_sso
        ):
            return SignInUpNotAllowed(SIGNUPS_PAUSED_MESSAGE)

        # Do not silently merge a verified third-party login onto an account whose
        # only login is an unverified email/password credential unless the caller
        # already holds a signed-in session for that same account.
        if email_proven and not is_returning_same_provider and found_existing_account:
            existing_identities = (
                await identities_dao.list_by_user(existing_agenta_user.id)
                if existing_agenta_user is not None
                else []
            )
            if _has_only_unverified_emailpassword(
                existing_st_users, existing_identities, auth_info.email
            ):
                same_session = await _session_has_email(
                    session or user_context.get(_SIGNED_IN_SESSION_KEY),
                    auth_info.email,
                )
                if not same_session:
                    log.warning(
                        "[AUTH] Refusing third-party sign-in link to unverified emailpassword account",
                        third_party_id=third_party_id,
                        email_domain=email_domain(auth_info.email),
                        email_ref=email_log_ref(auth_info.email),
                    )
                    return SignInUpNotAllowed(_EXISTING_ACCOUNT_MESSAGE)

        # The one existing account this sign-in may join: bound to this login,
        # or found for a proven email that passed the checks above. Without
        # one, account creation reuses only a row of this same login.
        approved_user = (
            existing_agenta_user
            if is_bound_to_account or (email_proven and existing_agenta_user)
            else None
        )

        # A sign-in that makes a new Agenta user counts on its sign-up path, before
        # SuperTokens makes a login.
        if existing_agenta_user is None:
            try:
                await _enforce_new_account_limit(
                    auth_info.email,
                    method=method,
                    request=_request_from_user_context(user_context),
                )
            except TooManyRequestsException:
                return SignInUpNotAllowed(SIGNUP_LIMIT_MESSAGE)
            except ServiceUnavailableException:
                return SignInUpNotAllowed(SIGNUP_UNAVAILABLE_MESSAGE)

        internal_user = None
        # Call original implementation
        result = await original_sign_in_up(
            third_party_id=third_party_id,
            third_party_user_id=third_party_user_id,
            email=auth_info.email,
            is_verified=is_verified,
            oauth_tokens=oauth_tokens,
            raw_user_info_from_provider=raw_user_info_from_provider,
            session=session,
            should_try_linking_with_session_user=should_try_linking_with_session_user,
            tenant_id=tenant_id,
            user_context=user_context,
        )

        if not isinstance(result, SignInUpOkResult):
            return result

        # Create internal user account first
        try:
            is_new_user = await _create_account(
                auth_info.email,
                result.user.id,
                allow_existing=approved_user is not None,
                email_verified=email_proven,
                via_org_sso=is_org_sso,
                method=method,
                request=request,
            )
            # The account must still be the one the checks approved.
            if approved_user is not None:
                current_user = await get_user_with_email(email=auth_info.email)
                if current_user is None or str(current_user.id) != str(
                    approved_user.id
                ):
                    raise AccountAlreadyExistsError("The account changed.")
        except AccountAlreadyExistsError:
            if getattr(result, "created_new_recipe_user", False):
                await _remove_refused_login(result.recipe_user_id, result.user.id)
            return SignInUpNotAllowed(_EXISTING_ACCOUNT_MESSAGE)
        except SignupsPausedError:
            if getattr(result, "created_new_recipe_user", False):
                await _remove_refused_login(result.recipe_user_id, result.user.id)
            return SignInUpNotAllowed(SIGNUPS_PAUSED_MESSAGE)
        user_context["is_new_user"] = is_new_user

        # Create or update user_identity
        try:
            internal_user = await _create_identity_if_user_exists(
                email=auth_info.email,
                method=method,
                subject=third_party_user_id,
                domain=auth_info.domain,
            )
        except Exception:
            # Log error but don't block authentication
            log.info("[AUTH] Identity not created", exc_info=True)

        # Fetch all user identities for session payload
        try:
            identities_array = await _get_identities_for_user(internal_user, method)
        except Exception:
            identities_array = [method]  # Fallback to current method only

        # Store identity context for session creation
        # user_identities = all known methods for user
        # session_identities = methods verified in this session (accumulated)
        user_context["user_identities"] = identities_array
        session_identities = _merge_session_identities(session, method)
        user_context["session_identities"] = session_identities

        # Enforce domain-based policies (auto-join) only when the email is proven
        if internal_user and email_proven:
            try:
                await auth_service.enforce_domain_policies(
                    email=auth_info.email,
                    user_id=internal_user.id,
                )
            except Exception:
                log.error("[AUTH] Error enforcing domain policies", exc_info=True)

        return result

    original_implementation.sign_in_up = sign_in_up

    async def get_provider(
        third_party_id: str,
        client_type: Optional[str],
        tenant_id: str,
        user_context: Dict[str, Any],
    ):
        provider = await original_get_provider(
            third_party_id=third_party_id,
            client_type=client_type,
            tenant_id=tenant_id,
            user_context=user_context,
        )
        if provider is not None:
            return provider

        if not third_party_id.startswith("sso:"):
            return None

        provider_input = await _get_dynamic_oidc_provider(third_party_id)
        if provider_input is None:
            return None

        return await find_and_create_provider_instance(
            [provider_input],
            third_party_id,
            client_type,
            user_context,
        )

    original_implementation.get_provider = get_provider
    return original_implementation


def override_passwordless_functions(
    original_implementation: PasswordlessRecipeInterface,
) -> PasswordlessRecipeInterface:
    """Override passwordless recipe functions to track email:otp identity."""

    original_create_code = original_implementation.create_code
    original_consume_code = original_implementation.consume_code

    async def create_code(
        email: Optional[str],
        phone_number: Optional[str],
        user_input_code: Optional[str],
        tenant_id: str,
        user_context: Dict[str, Any],
        **kwargs: Any,
    ):
        auth_info = await ensure_auth_info_not_blocked(parse_auth_info(email))

        return await original_create_code(
            email=auth_info.email if auth_info else email,
            phone_number=phone_number,
            user_input_code=user_input_code,
            tenant_id=tenant_id,
            user_context=user_context,
            **kwargs,
        )

    async def consume_code(
        pre_auth_session_id: str,
        user_input_code: Optional[str],
        device_id: Optional[str],
        link_code: Optional[str],
        session: Optional[Any],
        should_try_linking_with_session_user: Optional[bool],
        tenant_id: str,
        user_context: Dict[str, Any],
    ) -> Union[ConsumeCodeOkResult, Any]:
        """
        Override consume_code to:
        1. Create user_identity record for email:otp after successful login
        2. Populate session with user_identities array
        """
        # Call original implementation
        result = await original_consume_code(
            pre_auth_session_id=pre_auth_session_id,
            user_input_code=user_input_code,
            device_id=device_id,
            link_code=link_code,
            session=session,
            should_try_linking_with_session_user=should_try_linking_with_session_user,
            tenant_id=tenant_id,
            user_context=user_context,
        )

        # Only process if successful
        if not isinstance(result, ConsumeCodeOkResult):
            return result

        # Determine method and subject
        method = "email:otp"
        user_id_str = result.user.id
        email = result.user.emails[0] if result.user.emails else None

        if not email:
            # Can't create identity without email
            user_context["user_identities"] = [method]
            session_identities = _merge_session_identities(session, method)
            user_context["session_identities"] = session_identities
            return result

        auth_info = await ensure_auth_info_not_blocked(parse_auth_info(email))
        assert auth_info is not None

        # A code that makes a new Agenta user counts on its sign-up path. The code
        # was right, so the answer tells nothing to someone who does not hold the
        # mailbox. A refusal removes the login SuperTokens just made.
        if (
            env.agenta.auth_total_limit.enabled
            and not user_context.get("admin_managed")
            and await get_user_with_email(email=auth_info.email) is None
        ):
            try:
                await _enforce_new_account_limit(
                    auth_info.email,
                    method=method,
                    request=_request_from_user_context(user_context),
                )
            except (TooManyRequestsException, ServiceUnavailableException):
                if result.created_new_recipe_user:
                    await _remove_refused_login(result.recipe_user_id, user_id_str)
                raise

        # When invoked by an admin-managed path (e.g. /admin/simple/accounts/),
        # skip _create_account: the admin caller has already provisioned the
        # internal user, org membership, project, and api-key. Running the
        # invitation/bootstrap branch here would 401 the alias signup.
        if user_context.get("admin_managed"):
            is_new_user = False
        else:
            try:
                is_new_user = await _create_account(
                    auth_info.email,
                    user_id_str,
                    email_verified=True,
                    method=method,
                    request=_request_from_user_context(user_context),
                )
            except SignupsPausedError:
                # The API override answers the not-allowed message.
                if result.created_new_recipe_user:
                    await _remove_refused_login(result.recipe_user_id, user_id_str)
                raise
        user_context["is_new_user"] = is_new_user

        # Create or update user_identity
        internal_user = None
        try:
            internal_user = await _create_identity_if_user_exists(
                email=auth_info.email,
                method=method,
                subject=auth_info.email,
                domain=auth_info.domain,
            )
        except Exception:
            # Log error but don't block authentication
            pass

        # Fetch all user identities for session payload
        try:
            identities_array = await _get_identities_for_user(internal_user, method)
        except Exception:
            identities_array = [method]  # Fallback to current method only

        # Store identity context for session creation
        # user_identities = all known methods for user
        # session_identities = methods verified in this session (accumulated)
        user_context["user_identities"] = identities_array
        session_identities = _merge_session_identities(session, method)
        user_context["session_identities"] = session_identities

        # Enforce domain-based policies (auto-join, domains-only)
        if internal_user:
            try:
                await auth_service.enforce_domain_policies(
                    email=auth_info.email,
                    user_id=internal_user.id,
                )
            except Exception:
                log.error("[AUTH] Error enforcing domain policies", exc_info=True)

        return result

    original_implementation.create_code = create_code
    original_implementation.consume_code = consume_code
    return original_implementation


def override_emailpassword_functions(
    original_implementation: EmailPasswordRecipeInterface,
) -> EmailPasswordRecipeInterface:
    """Override email/password recipe functions to track email:password identity."""

    original_sign_in = original_implementation.sign_in
    original_sign_up = original_implementation.sign_up
    original_consume_password_reset_token = (
        original_implementation.consume_password_reset_token
    )

    async def sign_in(
        email: str,
        password: str,
        tenant_id: str,
        session: Optional[Any],
        should_try_linking_with_session_user: Optional[bool],
        user_context: Dict[str, Any],
    ) -> Union[EmailPasswordSignInOkResult, Any]:
        """
        Override sign_in to:
        1. Create user_identity record for email:password after successful login
        2. Populate session with user_identities array
        """
        auth_info = await ensure_auth_info_not_blocked(parse_auth_info(email))
        assert auth_info is not None

        # Every caller of the recipe, not only the sign-in route.
        if _is_refused_for_sso_required_domain(
            auth_info.email, method="email:password", user_context=user_context
        ):
            return WrongCredentialsError()

        # Call original implementation
        result = await original_sign_in(
            email=auth_info.email,
            password=password,
            tenant_id=tenant_id,
            session=session,
            should_try_linking_with_session_user=should_try_linking_with_session_user,
            user_context=user_context,
        )

        # Only process if successful
        if not isinstance(result, EmailPasswordSignInOkResult):
            return result

        # Method for email/password
        method = "email:password"
        email_verified = _is_supertokens_email_verified(result.user, auth_info.email)

        # Check if internal user exists (sign_in can be called for new users too)
        existing_user = await get_user_with_email(auth_info.email)

        # If no internal user, create one (this can happen when ST user exists but internal doesn't)
        if not existing_user:
            # This sign-in makes a new Agenta user, so it counts on its sign-up path.
            if not user_context.get("admin_managed"):
                await _enforce_new_account_limit(
                    auth_info.email,
                    method=method,
                    request=_request_from_user_context(user_context),
                )
            # A refusal keeps this login: it existed before this sign-in. The API
            # override answers the not-allowed message.
            is_new_user = await _create_account(
                auth_info.email,
                result.user.id,
                email_verified=email_verified,
                method=method,
                request=_request_from_user_context(user_context),
            )
            user_context["is_new_user"] = is_new_user
        else:
            user_context["is_new_user"] = False

        # Create or update user_identity
        internal_user = None
        try:
            internal_user = await _create_identity_if_user_exists(
                email=auth_info.email,
                method=method,
                subject=auth_info.email,
                domain=auth_info.domain,
            )
        except Exception:
            # Log error but don't block authentication
            pass

        # Fetch all user identities for session payload
        try:
            identities_array = await _get_identities_for_user(internal_user, method)
        except Exception:
            identities_array = [method]  # Fallback to current method only

        # Store identity context for session creation
        # user_identities = all known methods for user
        # session_identities = methods verified in this session (accumulated)
        user_context["user_identities"] = identities_array
        session_identities = _merge_session_identities(session, method)
        user_context["session_identities"] = session_identities

        # Enforce domain-based policies only when email ownership has been verified
        if internal_user and email_verified:
            try:
                await auth_service.enforce_domain_policies(
                    email=auth_info.email,
                    user_id=internal_user.id,
                )
            except Exception:
                log.error("[AUTH] Error enforcing domain policies", exc_info=True)

        return result

    async def sign_up(
        email: str,
        password: str,
        tenant_id: str,
        session: Optional[Any],
        should_try_linking_with_session_user: Optional[bool],
        user_context: Dict[str, Any],
    ) -> Union[EmailPasswordSignUpOkResult, Any]:
        """
        Override sign_up to:
        1. Refuse attaching an email/password credential to an existing user without a matching session
        2. Create user_identity record for email:password after successful signup
        3. Populate session with user_identities array
        """
        auth_info = await ensure_auth_info_not_blocked(parse_auth_info(email))
        assert auth_info is not None

        is_admin_managed = bool(user_context.get("admin_managed"))
        linking_existing_user = False

        if not is_admin_managed:
            existing_st_users = await list_users_by_account_info(
                tenant_id=tenant_id,
                account_info=AccountInfo(email=auth_info.email),
            )
            # A username login has no "@". get_user_with_email raises on it, and
            # no Agenta user is looked up by username.
            existing_agenta_user = (
                await get_user_with_email(email=auth_info.email)
                if "@" in auth_info.email
                else None
            )

            if _has_emailpassword_login_method(existing_st_users):
                return EmailAlreadyExistsError()

            if existing_st_users or existing_agenta_user is not None:
                # The browser does not send shouldTryLinkingWithSessionUser, so
                # SuperTokens passes a session here only to API callers that ask
                # for linking. No page adds a password to a signed-in account yet.
                linking_existing_user = await _session_has_email(
                    session, auth_info.email
                )
                if not linking_existing_user:
                    log.warning(
                        "[AUTH] Refusing recipe-level emailpassword sign-up for existing user",
                        email_domain=email_domain(auth_info.email),
                        email_ref=email_log_ref(auth_info.email),
                    )
                    return EmailAlreadyExistsError()

            # No login and no user has this address: the sign-up makes a new
            # account. It counts on its sign-up path before SuperTokens makes a login.
            if not linking_existing_user:
                await _enforce_new_account_limit(
                    auth_info.email,
                    method="email:password",
                    request=_request_from_user_context(user_context),
                )

        # Call original implementation
        result = await original_sign_up(
            email=auth_info.email,
            password=password,
            tenant_id=tenant_id,
            session=session,
            should_try_linking_with_session_user=should_try_linking_with_session_user,
            user_context=user_context,
        )

        # Only process if successful
        if not isinstance(result, EmailPasswordSignUpOkResult):
            return result

        # Method for email/password
        method = "email:password"

        # When invoked by an admin-managed path (e.g. /admin/simple/accounts/),
        # skip _create_account: the admin caller has already provisioned the
        # internal user, org membership, project, and api-key. Running the
        # invitation/bootstrap branch here would 401 the alias signup.
        try:
            if is_admin_managed:
                is_new_user = False
            else:
                is_new_user = await _create_account(
                    auth_info.email,
                    result.user.id,
                    allow_existing=linking_existing_user,
                    email_verified=False,
                    method=method,
                    request=_request_from_user_context(user_context),
                )
        except AccountAlreadyExistsError:
            await _remove_refused_login(result.recipe_user_id, result.user.id)
            return EmailAlreadyExistsError()
        except SignupsPausedError:
            # The API override answers the not-allowed message.
            await _remove_refused_login(result.recipe_user_id, result.user.id)
            raise

        user_context["is_new_user"] = is_new_user

        # Create or update user_identity
        internal_user = None
        try:
            internal_user = await _create_identity_if_user_exists(
                email=auth_info.email,
                method=method,
                subject=auth_info.email,
                domain=auth_info.domain,
            )
        except Exception:
            # Log error but don't block authentication
            pass

        # Fetch all user identities for session payload
        try:
            identities_array = await _get_identities_for_user(internal_user, method)
        except Exception:
            identities_array = [method]  # Fallback to current method only

        # Store identity context for session creation
        # user_identities = all known methods for user
        # session_identities = methods verified in this session (accumulated)
        user_context["user_identities"] = identities_array
        session_identities = _merge_session_identities(session, method)
        user_context["session_identities"] = session_identities

        # No domain auto-join here: a password sign-up does not prove the email.

        return result

    async def consume_password_reset_token(
        token: str,
        tenant_id: str,
        user_context: Dict[str, Any],
    ):
        """Refuse a reset link for an address that must use SSO, also a link made
        before its domain was listed."""
        result = await original_consume_password_reset_token(
            token=token,
            tenant_id=tenant_id,
            user_context=user_context,
        )
        if isinstance(
            result, ConsumePasswordResetTokenOkResult
        ) and _is_refused_for_sso_required_domain(
            result.email, method="email:password", user_context=user_context
        ):
            return PasswordResetTokenInvalidError()
        return result

    original_implementation.sign_in = sign_in
    original_implementation.sign_up = sign_up
    original_implementation.consume_password_reset_token = consume_password_reset_token
    return original_implementation


# Each session check also asks the core whether the session exists (check_database).
# A token the core confirmed is trusted for _SESSION_CHECK_TTL_SECONDS without a second
# call, so a revoked session keeps working for at most that long in a process that
# already confirmed it.
_SESSION_CHECK_TTL_SECONDS = 10
_SESSION_CHECK_MAX_ENTRIES = 50_000
_confirmed_access_tokens: Dict[str, float] = {}


def _access_token_key(access_token: str) -> str:
    return hashlib.sha256(access_token.encode()).hexdigest()


def _is_confirmed_access_token(access_token: str) -> bool:
    key = _access_token_key(access_token)
    expires_at = _confirmed_access_tokens.get(key)
    if expires_at is None:
        return False
    if expires_at <= time.monotonic():
        _confirmed_access_tokens.pop(key, None)
        return False
    return True


def _remember_confirmed_access_token(access_token: str) -> None:
    now = time.monotonic()
    if len(_confirmed_access_tokens) >= _SESSION_CHECK_MAX_ENTRIES:
        for key in [k for k, v in _confirmed_access_tokens.items() if v <= now]:
            _confirmed_access_tokens.pop(key, None)
        if len(_confirmed_access_tokens) >= _SESSION_CHECK_MAX_ENTRIES:
            _confirmed_access_tokens.clear()
    _confirmed_access_tokens[_access_token_key(access_token)] = (
        now + _SESSION_CHECK_TTL_SECONDS
    )


def override_session_functions(
    original_implementation: SessionRecipeInterface,
) -> SessionRecipeInterface:
    """Override session functions to include identities in payload and to confirm
    with the core that the session of each access token exists."""

    original_create_new_session = original_implementation.create_new_session

    async def create_new_session(
        user_id: str,
        recipe_user_id: RecipeUserId,
        access_token_payload: Optional[Dict[str, Any]],
        session_data_in_database: Optional[Dict[str, Any]],
        disable_anti_csrf: Optional[bool],
        tenant_id: str,
        user_context: Dict[str, Any],
    ):
        """
        Override create_new_session to inject user_identities array into access token payload.
        """
        # Get identity context from user_context (populated by auth overrides)
        user_identities = user_context.get("user_identities", [])
        session_identities = user_context.get("session_identities", user_identities)
        is_new_user = user_context.get("is_new_user", False)

        # Merge with existing payload
        if access_token_payload is None:
            access_token_payload = {}

        access_token_payload["user_identities"] = user_identities
        access_token_payload["session_identities"] = session_identities
        access_token_payload["is_new_user"] = is_new_user

        # Call original implementation
        result = await original_create_new_session(
            user_id=user_id,
            recipe_user_id=recipe_user_id,
            access_token_payload=access_token_payload,
            session_data_in_database=session_data_in_database,
            disable_anti_csrf=disable_anti_csrf,
            tenant_id=tenant_id,
            user_context=user_context,
        )

        return result

    original_get_session = original_implementation.get_session

    async def get_session(
        access_token: Optional[str],
        anti_csrf_token: Optional[str] = None,
        anti_csrf_check: Optional[bool] = None,
        session_required: Optional[bool] = None,
        check_database: Optional[bool] = None,
        override_global_claim_validators: Optional[Callable[..., Any]] = None,
        user_context: Optional[Dict[str, Any]] = None,
    ) -> Optional[SessionContainer]:
        """Every session check, ours and the SDK's own routes, comes through here.

        Fail closed: when the core cannot be reached the SDK call raises, and the
        callers turn that into a refusal.
        """
        confirmed = access_token is not None and _is_confirmed_access_token(
            access_token
        )

        result = await original_get_session(
            access_token=access_token,
            anti_csrf_token=anti_csrf_token,
            anti_csrf_check=anti_csrf_check,
            session_required=session_required,
            check_database=check_database is True or not confirmed,
            override_global_claim_validators=override_global_claim_validators,
            user_context=user_context,
        )

        if result is not None and access_token is not None and not confirmed:
            _remember_confirmed_access_token(access_token)

        return result

    original_implementation.create_new_session = create_new_session
    original_implementation.get_session = get_session
    return original_implementation
