"""Checks on sign-in by e-mail code that sit next to the SuperTokens overrides.

- Addresses of a domain that must use single sign-on get the normal answer to a code
  request, but no code is created and no e-mail is sent (`is_sso_required_email`).
- Code requests are limited per target e-mail, and code guesses and resends per code
  device, whatever the client IP (see `rate_limit`).
- Every create, resend and consume writes one "[AUTH] Passwordless" line with its outcome.
"""

import base64
import hashlib
import secrets
from typing import Any, Dict, Optional, Union

from supertokens_python.recipe.passwordless.interfaces import (
    APIInterface as PasswordlessAPIInterface,
    APIOptions as PasswordlessAPIOptions,
    ConsumeCodePostRestartFlowError,
    CreateCodePostOkResult,
    ResendCodePostRestartFlowError,
)

from oss.src.core.auth.helper import (
    email_log_ref,
    is_sso_required_email,
    parse_auth_info,
)
from oss.src.core.auth.rate_limit import (
    ROUTE_CODE_ENTRY,
    ROUTE_CODE_REQUEST,
    enforce_auth_code_email_request_limit,
    enforce_auth_code_guess_limit,
    enforce_auth_code_resend_limit,
    enforce_auth_route_total_limit,
)
from oss.src.utils.client_ip import get_client_ip
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

# user_context keys the guards set and the outcome log reads.
_TARGET_EMAIL_KEY = "agenta_code_target_email"
_SSO_REQUIRED_KEY = "agenta_code_sso_required"

_ID_PREFIX_LENGTH = 8


def _sso_required_create_code_result() -> CreateCodePostOkResult:
    """An answer with the shape the core gives: a base64 device id of 32 random bytes and
    a pre-auth session id that is the base64url SHA-256 of those bytes. No device exists,
    so a resend or a consume of it answers RESTART_FLOW_ERROR."""
    device_bytes = secrets.token_bytes(32)
    device_id = base64.b64encode(device_bytes).decode()
    pre_auth_session_id = (
        base64.urlsafe_b64encode(hashlib.sha256(device_bytes).digest())
        .decode()
        .rstrip("=")
    )
    return CreateCodePostOkResult(
        device_id=device_id,
        pre_auth_session_id=pre_auth_session_id,
        flow_type="USER_INPUT_CODE",
    )


async def guard_create_code(
    *,
    email: Optional[str],
    api_options: PasswordlessAPIOptions,
    user_context: Dict[str, Any],
) -> Optional[CreateCodePostOkResult]:
    """Run after the Turnstile check. Return an answer to send instead of a code."""
    auth_info = parse_auth_info(email)
    if auth_info is None:
        return None

    user_context[_TARGET_EMAIL_KEY] = auth_info.email
    await enforce_auth_code_email_request_limit(
        email=auth_info.email,
        api_name="create_code_post",
        client_ip=get_client_ip(api_options.request),
    )

    if is_sso_required_email(auth_info.email):
        user_context[_SSO_REQUIRED_KEY] = True
        return _sso_required_create_code_result()

    return None


async def guard_resend_code(
    *,
    device_id: str,
    tenant_id: str,
    api_options: PasswordlessAPIOptions,
    user_context: Dict[str, Any],
) -> Optional[ResendCodePostRestartFlowError]:
    """Return an answer to send instead of a new e-mail. Resend needs the id of a device
    that a create made, and the create passed the Turnstile check."""
    device = await api_options.recipe_implementation.list_codes_by_device_id(
        device_id=device_id,
        tenant_id=tenant_id,
        user_context=user_context,
    )
    email = device.email if device is not None else None
    if not email:
        # The answer SuperTokens gives for an unknown device, given here so the
        # request counts on no limit.
        return ResendCodePostRestartFlowError()

    user_context[_TARGET_EMAIL_KEY] = email
    # The shared limit runs before the device limit, so a request it refuses does not
    # use a resend of the device.
    await enforce_auth_route_total_limit(
        route=ROUTE_CODE_REQUEST,
        api_name="resend_code_post",
        request=api_options.request,
    )
    await enforce_auth_code_resend_limit(
        device_id=device_id,
        email=email,
        api_name="resend_code_post",
        client_ip=get_client_ip(api_options.request),
    )

    if is_sso_required_email(email):
        user_context[_SSO_REQUIRED_KEY] = True
        return ResendCodePostRestartFlowError()

    return None


async def guard_consume_code(
    *,
    pre_auth_session_id: str,
    tenant_id: str,
    api_options: PasswordlessAPIOptions,
    user_context: Dict[str, Any],
) -> Optional[ConsumeCodePostRestartFlowError]:
    """Count the guess on its device before SuperTokens checks it. Return an answer to
    send instead."""
    device = await api_options.recipe_implementation.list_codes_by_pre_auth_session_id(
        pre_auth_session_id=pre_auth_session_id,
        tenant_id=tenant_id,
        user_context=user_context,
    )
    email = device.email if device is not None else None

    # No device for this id. SuperTokens answers RESTART_FLOW_ERROR too. Answer here,
    # before a counter is written, so an unknown id adds no key to Redis and no guess
    # reaches SuperTokens without the device limit.
    if not email:
        return ConsumeCodePostRestartFlowError()

    user_context[_TARGET_EMAIL_KEY] = email

    # A device for such an address can exist when it was made before the domain was
    # listed, or outside this API.
    if is_sso_required_email(email):
        user_context[_SSO_REQUIRED_KEY] = True
        return ConsumeCodePostRestartFlowError()

    # The shared limit runs before the device limit, so a request it refuses does not
    # use a guess of the device.
    await enforce_auth_route_total_limit(
        route=ROUTE_CODE_ENTRY,
        api_name="consume_code_post",
        request=api_options.request,
    )
    await enforce_auth_code_guess_limit(
        pre_auth_session_id=pre_auth_session_id,
        email=email,
        api_name="consume_code_post",
        client_ip=get_client_ip(api_options.request),
    )

    return None


def _id_prefix(value: Optional[str]) -> Optional[str]:
    return value[:_ID_PREFIX_LENGTH] if value else None


def _outcome(response: Any, user_context: Dict[str, Any]) -> str:
    if user_context.get(_SSO_REQUIRED_KEY):
        return "SSO_REQUIRED"
    return str(getattr(response, "status", None) or type(response).__name__)


def log_code_event(
    *,
    api_name: str,
    outcome: str,
    email: Optional[str],
    device_id: Optional[str],
    failed_attempts: Optional[int],
    api_options: PasswordlessAPIOptions,
) -> None:
    """One line per create, resend and consume. Never the full address: `email_ref` is
    its keyed hash."""
    auth_info = parse_auth_info(email)
    log.info(
        "[AUTH] Passwordless %s outcome=%s email_domain=%s device_id_prefix=%s failed_attempts=%s client_ip=%s email_ref=%s",
        api_name,
        outcome,
        auth_info.domain if auth_info else None,
        _id_prefix(device_id),
        failed_attempts,
        get_client_ip(api_options.request),
        email_log_ref(email),
    )


def _exception_outcome(error: Exception) -> str:
    status_code = getattr(error, "status_code", None)
    if isinstance(status_code, int):
        return f"HTTP_{status_code}"
    return type(error).__name__


def log_passwordless_outcomes(
    original_implementation: PasswordlessAPIInterface,
) -> PasswordlessAPIInterface:
    """Wrap the code APIs (already overridden) so each call logs its outcome, also when
    a check before SuperTokens refused it."""
    create_code_post = original_implementation.create_code_post
    resend_code_post = original_implementation.resend_code_post
    consume_code_post = original_implementation.consume_code_post

    async def logged_create_code_post(
        email: Union[str, None],
        phone_number: Union[str, None],
        session: Any,
        should_try_linking_with_session_user: Union[bool, None],
        tenant_id: str,
        api_options: PasswordlessAPIOptions,
        user_context: Dict[str, Any],
    ):
        try:
            response = await create_code_post(
                email,
                phone_number,
                session,
                should_try_linking_with_session_user,
                tenant_id,
                api_options,
                user_context,
            )
        except Exception as error:
            log_code_event(
                api_name="create_code_post",
                outcome=_exception_outcome(error),
                email=email,
                device_id=None,
                failed_attempts=None,
                api_options=api_options,
            )
            raise
        log_code_event(
            api_name="create_code_post",
            outcome=_outcome(response, user_context),
            email=email,
            device_id=getattr(response, "device_id", None),
            failed_attempts=None,
            api_options=api_options,
        )
        return response

    async def logged_resend_code_post(
        device_id: str,
        pre_auth_session_id: str,
        session: Any,
        should_try_linking_with_session_user: Union[bool, None],
        tenant_id: str,
        api_options: PasswordlessAPIOptions,
        user_context: Dict[str, Any],
    ):
        try:
            response = await resend_code_post(
                device_id,
                pre_auth_session_id,
                session,
                should_try_linking_with_session_user,
                tenant_id,
                api_options,
                user_context,
            )
        except Exception as error:
            log_code_event(
                api_name="resend_code_post",
                outcome=_exception_outcome(error),
                email=user_context.get(_TARGET_EMAIL_KEY),
                device_id=device_id,
                failed_attempts=None,
                api_options=api_options,
            )
            raise
        log_code_event(
            api_name="resend_code_post",
            outcome=_outcome(response, user_context),
            email=user_context.get(_TARGET_EMAIL_KEY),
            device_id=device_id,
            failed_attempts=None,
            api_options=api_options,
        )
        return response

    async def logged_consume_code_post(
        pre_auth_session_id: str,
        user_input_code: Union[str, None],
        device_id: Union[str, None],
        link_code: Union[str, None],
        session: Any,
        should_try_linking_with_session_user: Optional[bool],
        tenant_id: str,
        api_options: PasswordlessAPIOptions,
        user_context: Dict[str, Any],
    ):
        try:
            response = await consume_code_post(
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
        except Exception as error:
            log_code_event(
                api_name="consume_code_post",
                outcome=_exception_outcome(error),
                email=user_context.get(_TARGET_EMAIL_KEY),
                device_id=device_id or pre_auth_session_id,
                failed_attempts=None,
                api_options=api_options,
            )
            raise
        log_code_event(
            api_name="consume_code_post",
            outcome=_outcome(response, user_context),
            email=user_context.get(_TARGET_EMAIL_KEY),
            device_id=device_id or pre_auth_session_id,
            failed_attempts=getattr(response, "failed_code_input_attempt_count", None),
            api_options=api_options,
        )
        return response

    original_implementation.create_code_post = logged_create_code_post  # type: ignore
    original_implementation.resend_code_post = logged_resend_code_post  # type: ignore
    original_implementation.consume_code_post = logged_consume_code_post  # type: ignore
    return original_implementation
