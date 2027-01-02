from urllib.parse import unquote
from typing import Any, Dict, List, Optional
from re import compile as re_compile
from uuid import UUID
from datetime import datetime, timezone
import asyncio
import hmac
import re
import traceback

from pydantic import ValidationError
from sqlalchemy.exc import NoResultFound
from fastapi import Request, HTTPException
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from supertokens_python.recipe.session.asyncio import get_session
from jwt import (
    encode,
    decode,
    get_unverified_header,
    DecodeError,
    ExpiredSignatureError,
    InvalidAlgorithmError,
    InvalidSignatureError,
    InvalidTokenError,
)
from supertokens_python.recipe.session.exceptions import TryRefreshTokenError
from supertokens_python.asyncio import get_user as get_supertokens_user_by_id

from oss.src.utils.env import env, is_unconfigured_key
from oss.src.middlewares.access_log import client_text
from oss.src.middlewares.prefix import AMBIGUOUS_RAW_PATH
from oss.src.utils.logging import get_module_logger
from oss.src.utils.caching import delete_cache_many_if_equal, get_cache, set_cache
from oss.src.utils.context import (
    AuthContext,
    AuthScope,
    parse_credentials,
    set_auth_context,
    reset_auth_context,
)

from oss.src.services import db_manager
from oss.src.services import api_key_service
from oss.src.utils.exceptions import (
    UnauthorizedException,
    InternalServerErrorException,
    GatewayTimeoutException,
)

from oss.src.core.auth.service import AuthService
from oss.src.core.auth.api_key_refusals import refuse_api_key
from oss.src.core.access.api_keys import (
    API_KEY_STATE_NAMESPACE,
    api_key_state_cache_key,
    hashed_key_of_token,
)
from oss.src.core.access.context import (
    get_request_memo,
    reset_request_access,
    set_request_access,
)
from oss.src.core.access.dtos import (
    PrincipalKind,
    PrincipalRecord,
    PrincipalRef,
    RefusalReason,
    RequestAccess,
    RequestCredentialKind,
    RunAuthority,
    RunContext,
    RunDeadline,
    RunEnvelope,
    RunOrigin,
    RunSender,
)
from oss.src.core.access.principals import (
    ENVELOPE_CLAIM_KEYS,
    envelope_from_claims,
    envelope_to_claims,
    missing_principal_error,
)
from oss.src.core.account_choices.claims import run_accounts_from_claim
from oss.src.core.access.types import InvalidRunClaims
from oss.src.core.memberships.service import get_memberships_service
from oss.src.middlewares.private_port import log_refused_admin_call

log = get_module_logger(__name__)


_BEARER_TOKEN_PREFIX = "Bearer "
_APIKEY_TOKEN_PREFIX = "ApiKey "
_SECRET_TOKEN_PREFIX = "Secret "
_ACCESS_TOKEN_PREFIX = "Access "

_ALLOWED_TOKENS = (
    _BEARER_TOKEN_PREFIX,
    _APIKEY_TOKEN_PREFIX,
    _SECRET_TOKEN_PREFIX,
)

# Gateway credentials use this header. Gateway data-plane Authorization belongs upstream.
_CREDENTIALS_HEADER = "X-AG-Credentials"

# `/gateways/{plane}/{namespace}/...` is the data plane; `/gateways/{plane}/endpoints/...`
# is ordinary CRUD. No namespace can spell `endpoints`, which is what keeps the two apart
# under one mount prefix. Only the LLM plane has the `organization` namespace (M5).
_GATEWAY_DATA_PLANE = re_compile(
    r"^(?:/api)?/gateways/"
    r"(?:llms/(?:builtin|standard|custom|organization)|mcps/(?:builtin|standard|custom))"
    r"(?:/|$)"
)


def _credentials_header(request: Request) -> Optional[str]:
    ours = request.headers.get(_CREDENTIALS_HEADER) or request.headers.get(
        _CREDENTIALS_HEADER.lower()
    )
    if ours or _GATEWAY_DATA_PLANE.match(request.url.path):
        return ours
    return (
        request.headers.get("Authorization")
        or request.headers.get("authorization")
        or None
    )


_PUBLIC_ENDPOINTS = (
    # AGENTA
    "/health",
    "/docs",
    "/openapi.json",
    "/.well-known/jwks.json",
    # API
    "/api/health",
    "/api/docs",
    "/api/openapi.json",
    "/api/.well-known/jwks.json",
    # SUPERTOKENS
    "/auth",
    "/api/auth",
    # STRIPE
    "/billing/stripe/events/",
    "/api/billing/stripe/events/",
    # TOOLS — OAuth callback arrives from provider with no auth token
    "/tools/connections/callback",
    "/api/tools/connections/callback",
    "/preview/tools/connections/callback",
    "/api/preview/tools/connections/callback",
    # SESSIONS CONTROL — the runner reports a command's outcome with the shared runner token,
    # not a project credential: it holds none for a command it was handed. The route checks the
    # token itself and resolves the project from the command id, so this exemption widens no
    # tenant boundary.
    "/sessions/control/commands/",
    "/api/sessions/control/commands/",
    # SECRETS — the runner pod that ran a device login reports its outcome with the shared
    # runner token, not a project credential: it holds none for a device login. The route
    # checks the token itself and applies the outcome only to the row that still waits on
    # that attempt id. No other secrets route lives under this prefix.
    "/secrets/subscription-login/attempts/",
    "/api/secrets/subscription-login/attempts/",
    # TRIGGERS — inbound provider events arrive from Composio with no auth token
    "/triggers/composio/events/",
    "/api/triggers/composio/events/",
    "/preview/triggers/composio/events/",
    "/api/preview/triggers/composio/events/",
    # CHANNELS — inbound platform events arrive with no Agenta auth token
    "/channels/slack/events/",
    "/api/channels/slack/events/",
    "/preview/channels/slack/events/",
    "/api/preview/channels/slack/events/",
    # Telegram carries the bot in the path, so these are prefixes matched by
    # startswith: the per-bot token segment follows. The stored webhook secret,
    # checked in the adapter, is what actually authorises the update.
    "/channels/telegram/events/",
    "/api/channels/telegram/events/",
    "/preview/channels/telegram/events/",
    "/api/preview/channels/telegram/events/",
    # WhatsApp: Meta's GET verify handshake and its signed POSTs share this
    # path. The verify token and X-Hub-Signature-256, checked in the ingress,
    # are what authorise them.
    "/channels/whatsapp/events/",
    "/api/channels/whatsapp/events/",
    "/preview/channels/whatsapp/events/",
    "/api/preview/channels/whatsapp/events/",
    # Teams: the Bot Framework JWT, checked in the adapter, authorises each
    # activity.
    "/channels/teams/events/",
    "/api/channels/teams/events/",
    "/preview/channels/teams/events/",
    "/api/preview/channels/teams/events/",
    # Linear: the Linear-Signature header, checked in the adapter, authorises
    # each event.
    "/channels/linear/events/",
    "/api/channels/linear/events/",
    "/preview/channels/linear/events/",
    "/api/preview/channels/linear/events/",
    "/channels/bridge/events/",
    "/api/channels/bridge/events/",
    "/preview/channels/bridge/events/",
    "/api/preview/channels/bridge/events/",
    "/channels/agenta/events/",
    "/api/channels/agenta/events/",
    "/preview/channels/agenta/events/",
    "/api/preview/channels/agenta/events/",
    # The embed widget: no Agenta login. The ingress and the read routes under
    # this prefix check the visitor key themselves; `config` is public data.
    "/channels/embed/",
    "/api/channels/embed/",
    "/preview/channels/embed/",
    "/api/preview/channels/embed/",
    # CHANNELS — Slack redirects the browser here with no Agenta session; the
    # signed OAuth state is the whole of the authorisation on this route
    "/channels/catalog/channels/slack/callback/",
    "/api/channels/catalog/channels/slack/callback/",
    "/preview/channels/catalog/channels/slack/callback/",
    "/api/preview/channels/catalog/channels/slack/callback/",
    # MCP OAuth client identity document, fetched without an Agenta auth token.
    "/gateways/mcps/oauth/client-metadata.json",
    "/api/gateways/mcps/oauth/client-metadata.json",
    # MCP OAuth callback — the browser arrives straight from the authorization server,
    # a top-level navigation that carries no `Authorization` header and no project or
    # workspace query parameter, so the middleware could only ever resolve the user's
    # default scope, which has nothing to do with the attempt. The handler resolves the
    # session itself (`resolve_session_user_id`) and refuses when there is none, so the
    # exemption widens no tenant boundary; what it buys is that the refusal reaches the
    # user as the connect card the opener listens for, instead of a bare JSON 401 in a
    # popup. Everything the handler acts on comes from the server-side authorization
    # attempt record the opaque `state` names.
    "/gateways/mcps/connect/callback",
    "/api/gateways/mcps/connect/callback",
)

_ADMIN_ENDPOINT_IDENTIFIER = "/admin/"
# The reads a signed-in person without an organization may make: their profile,
# their (empty) project list, their (empty) organization list and the instance's
# telemetry setting and public operation list. Sign-up skips the personal organization
# when the instance is at its organization limit; with these the app can tell that
# the person has no organization, show the invitation screen and accept an invitation.
_ORGANIZATIONLESS_READ_PATHS = frozenset(
    {
        "/profile",
        "/profile/",
        "/api/profile",
        "/projects",
        "/projects/",
        "/api/projects",
        "/api/projects/",
        "/organizations",
        "/organizations/",
        "/api/organizations",
        "/api/organizations/",
        "/instance/telemetry",
        "/api/instance/telemetry",
        "/instance/operations",
        "/api/instance/operations",
    }
)
# The invitation routes of organization_router, matched as whole paths, so a path
# parameter that only contains the text does not get their treatment.
_INVITE_ROUTE_PREFIX = r"^(?:/api)?/organizations/[^/]+/workspaces/[^/]+/invite"
_INVITE_ACCEPT_ROUTE_RE = re.compile(_INVITE_ROUTE_PREFIX + r"/accept/?$")
_INVITATION_POLICY_ROUTE_RE = re.compile(
    _INVITE_ROUTE_PREFIX + r"(?:/accept|/resend)?/?$"
)

_SECRET_KEY = env.agenta.auth_key
_SECRET_TOKEN_KEY = env.agenta.secret_token_key
# The key id (`kid`) in the header of a token signed with AGENTA_SECRET_TOKEN_KEY. A token
# without a key id is signed with AGENTA_AUTH_KEY.
_SECRET_TOKEN_KEY_ID = "secret-token-1"
_SECRET_EXP = 15 * 60  # 15 minutes
# Signer and verifier can be different replicas with drifting clocks, and `iat` makes PyJWT
# reject a token minted a moment "in the future". Tolerate that much drift on `iat` and `exp`.
_SECRET_LEEWAY = 30  # seconds
_RUN_CONFIGURATION_DIGEST_RE = re.compile(r"[0-9a-f]{64}")


def _configured_secret_key() -> Optional[str]:
    """Return the configured auth key, or None when unset or still the placeholder."""
    if is_unconfigured_key(_SECRET_KEY):
        return None
    return _SECRET_KEY


def _secret_token_keys() -> Dict[Optional[str], str]:
    """The key of each key id. `None` is a token without a key id."""
    return {None: _SECRET_KEY, _SECRET_TOKEN_KEY_ID: _SECRET_TOKEN_KEY}


class _SigningKeyUnavailable(DecodeError):
    """The key id of a token selects no usable key. `reason` is a fixed literal for the
    log: the caller chooses the key id, so the log never shows it."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def _verification_key(secret_token: str) -> str:
    """The one key that may verify this token, chosen by the key id in its header.

    The header is not verified here: it only selects the key, and the signature must then
    match that key. Raises `_SigningKeyUnavailable`, a `DecodeError`, for a key id that is
    not in the table and for a key that is not configured.
    """
    # PyJWT refuses a `kid` that is not a string, so `None` means that there is none.
    key_id = get_unverified_header(secret_token).get("kid")
    keys = _secret_token_keys()
    if key_id not in keys:
        raise _SigningKeyUnavailable("signing_key_id_unknown")
    if is_unconfigured_key(keys[key_id]):
        raise _SigningKeyUnavailable("signing_key_not_configured")
    return keys[key_id]


# A grant ADDS one capability to an otherwise general-purpose token, instead of
# confining that token to a narrower use. The runtime's credential must stay
# general-purpose (it authenticates workflows, tools, and vault reads alike), so the
# vault's plaintext-read capability rides a grant.
SECRET_RESOLVE_GRANT = "secret-resolve"
ALLOWED_SECRET_TOKEN_GRANTS = frozenset({SECRET_RESOLVE_GRANT})


def _validate_secret_token_grants(grants: object) -> tuple[str, ...]:
    """Return known grants and reject every unrecognized claim shape or value."""
    if grants is None:
        return ()

    if not isinstance(grants, list):
        raise ValueError("Secret token grants must be a list.")

    if any(
        not isinstance(grant, str) or grant not in ALLOWED_SECRET_TOKEN_GRANTS
        for grant in grants
    ):
        raise ValueError("Secret token contains an unsupported grant.")

    return tuple(grants)


def request_has_grant(request: Request, grant: str) -> bool:
    """Whether the request's verified credential carries ``grant``.

    Only `verify_secret_token` populates grants; session and ApiKey principals never
    carry any, so this is False for them by construction.
    """
    return grant in getattr(request.state, "token_grants", ())


def request_is_platform_runtime(request: Request) -> bool:
    """Whether the caller is the platform's own agent runtime.

    The secret-resolve grant reaches a credential only through the runtime-key check or a
    platform services URL, so it is the one proof a user principal cannot present.
    """
    return request_has_grant(request, SECRET_RESOLVE_GRANT)


# Routes a non-platform workflow service may call back with the invocation credential:
# permission verification/refresh and OTLP trace export.
_SERVICE_CALLBACK_PATHS = re_compile(
    r"^(?:/api)?(?:/access/permissions/check|/otlp/v1/traces)/?$"
)


# An audience CONFINES a token to one set of routes, which is the opposite axis from a
# grant: a grant widens a general-purpose credential, an audience narrows a purpose-built
# one.
#
# "gateway": the agent sandbox's credential. It reaches the gateway data plane and nothing
# else, so code running inside the sandbox cannot spend it on the vault. That is why the
# gateway holds the provider key instead of the sandbox.
#
# "service-callback": the credential the API sends with an invoke to a workflow or
# evaluator URL outside AGENTA_SERVICES_URL. That URL is tenant data, so whoever runs it
# holds the token. It may only check its run permission and export traces, never act as
# the run's user anywhere else.
GATEWAY_TOKEN_AUDIENCE = "gateway"
SERVICE_CALLBACK_TOKEN_AUDIENCE = "service-callback"
ALLOWED_SECRET_TOKEN_AUDIENCES = frozenset(
    {
        GATEWAY_TOKEN_AUDIENCE,
        SERVICE_CALLBACK_TOKEN_AUDIENCE,
    }
)

# Where each audience may be spent. A general-purpose token (no audience) is unaffected;
# an audience-bound one is refused everywhere its entry is silent about.
_AUDIENCE_PATHS = {
    GATEWAY_TOKEN_AUDIENCE: _GATEWAY_DATA_PLANE,
    SERVICE_CALLBACK_TOKEN_AUDIENCE: _SERVICE_CALLBACK_PATHS,
}


def _validate_secret_token_audience(audience: object) -> Optional[str]:
    """Return the token's audience and reject every unrecognized claim shape or value."""
    if audience is None:
        return None

    if not isinstance(audience, str) or audience not in ALLOWED_SECRET_TOKEN_AUDIENCES:
        raise ValueError("Secret token contains an unsupported audience.")

    return audience


def request_audience(request: Request) -> Optional[str]:
    """The audience the request's verified credential is confined to, if any.

    ``None`` for every general-purpose principal: session, ApiKey, and an unconfined
    Secret token alike.
    """
    return getattr(request.state, "token_audience", None)


_ZERO_UUID = "00000000-0000-0000-0000-000000000000"
_NULL_UUID = "null"

_SUPERTOKENS_TIMEOUT = 15  # 15 seconds or whatever you need


def _auth_id_tail(value: Optional[str]) -> Optional[str]:
    if not value:
        return None

    return value[-12:]


def _unauthorized_reason(exc: HTTPException) -> Optional[str]:
    """The `reason` a 401 was raised with, when its raiser named one (see `verify_secret_token`).

    `reason` also reaches the caller in the response body, which is the point: it is how a
    client tells "refresh your credential" from "your credential is wrong". Keep it a closed
    vocabulary of stable literals — never free text, never an exception string.
    """
    return exc.detail.get("reason") if isinstance(exc.detail, dict) else None


def _log_bearer_auth_denied(
    *,
    request: Request,
    query_project_id: Optional[str],
    query_workspace_id: Optional[str],
    session_user_id: Optional[str],
    user_id: Optional[str],
    cache_key: dict,
    stage: str,
    reason: str,
    is_invite_accept_route: bool,
    exc: Optional[Exception] = None,
) -> None:
    log.debug(
        "[auth] bearer token unauthorized",
        path=request.url.path,
        method=request.method,
        query_project_id=query_project_id,
        query_workspace_id=query_workspace_id,
        session_user_id_tail=_auth_id_tail(session_user_id),
        user_id_tail=_auth_id_tail(user_id),
        stage=stage,
        reason=reason,
        cache_key=cache_key,
        is_invite_accept_route=is_invite_accept_route,
        exception_type=type(exc).__name__ if exc else None,
    )


def _refuse(request: Request, reason: RefusalReason) -> None:
    """Names why the request is refused, for the access log. The first reason stays.
    Once every auth check passed, a later route error is not an auth refusal."""

    if getattr(request.state, "auth_passed", False):
        return
    if getattr(request.state, "refusal_reason", None) is None:
        request.state.refusal_reason = reason


# verify_bearer_token's deny stages, as refusal reasons.
_BEARER_DENY_REASONS = {
    "session": RefusalReason.SESSION_UNREADABLE,
    "user_cache": RefusalReason.UNKNOWN_USER,
    "supertokens": RefusalReason.UNKNOWN_USER,
    "db_user": RefusalReason.UNKNOWN_USER,
    "state_cache": RefusalReason.NO_ACCESS,
    "resolve": RefusalReason.UNKNOWN_PROJECT,
    "membership": RefusalReason.NO_MEMBERSHIP,
    "catch_unauthorized": RefusalReason.INVALID_CREDENTIAL,
}


async def auth_middleware(request: Request, call_next):
    """
    Middleware function for authentication.

    This function checks for an API key in the request headers, validates it using the `use_api_key`,
    and sets the user ID in the request state if the API key is valid. If no API key is found, it checks for a session token by supertokens in request cookies
    and proceeds accordingly. If neither an API key nor a user ID is found, it raises an error.

    Args:
        request (Request): The incoming request object.
        call_next: The next middleware or route handler.

    Returns:
        The response from the next middleware or route handler.

    Raises:
        HTTPException: If the API key is invalid or not provided.
        Exception: If any other error occurs.
    """

    auth_token = None
    access_token = None
    try:
        await _check_authentication_token(request)

        await _check_organization_policy(request)
        request.state.auth_passed = True
        # The access log may name the organization and project, unless this route
        # skipped the membership check for them.
        request.state.access_granted = not getattr(
            request.state, "membership_unverified", False
        )

        auth_ctx = _build_auth_context_from_state(request)
        if auth_ctx is not None:
            auth_token = set_auth_context(auth_ctx)
            access = _build_request_access_from_state(request)
            if access is not None:
                access_token = set_request_access(access)
                record = getattr(request.state, "principal_record", None)
                memo = get_request_memo()
                if record is not None and memo is not None:
                    memo[("principal", record.principal)] = record

        response = await call_next(request)

        return response

    except TryRefreshTokenError:
        _refuse(request, RefusalReason.SESSION_EXPIRED)
        log.warn("Unauthorized: Refresh Token")

        return JSONResponse(status_code=401, content={"detail": "Unauthorized"})

    except RequestValidationError as exc:
        _refuse(request, RefusalReason.BAD_REQUEST)
        log.error("Unprocessable Content: %s", exc)

        return JSONResponse(status_code=422, content={"detail": exc.errors()})

    except ValidationError as exc:
        _refuse(request, RefusalReason.BAD_REQUEST)
        log.error("Bad Request: %s", exc)

        return JSONResponse(status_code=400, content={"detail": exc.errors()})

    except HTTPException as exc:
        # A 429 raised before the auth checks pass is the limit on refused API keys: the
        # key is not valid, and the status of the access line shows the limit.
        if exc.status_code in (401, 429):
            _refuse(request, RefusalReason.INVALID_CREDENTIAL)
        elif exc.status_code == 403:
            _refuse(request, RefusalReason.FORBIDDEN)
        elif exc.status_code >= 500:
            _refuse(request, RefusalReason.AUTH_UNAVAILABLE)
        else:
            _refuse(request, RefusalReason.BAD_REQUEST)
        # Only log server errors (5xx), not client errors like 401/403
        if exc.status_code >= 500:
            log.error("%s: %s", exc.status_code, exc.detail)
        elif 400 <= exc.status_code < 500:
            # A 429 here is the refused-key limit, logged once per refusal already.
            if exc.status_code in [401, 429]:
                log.debug(
                    "[auth] unauthorized",
                    status_code=exc.status_code,
                    path=request.url.path,
                    method=request.method,
                    reason=_unauthorized_reason(exc),
                    detail=exc.detail,
                )
            elif not (
                exc.status_code == 404
                and _ADMIN_ENDPOINT_IDENTIFIER in request.url.path
            ):
                # An admin refusal is logged where it is raised (`_refuse_admin`).
                log.warn("%s: %s", exc.status_code, exc.detail)

        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": exc.detail},
            headers=exc.headers,
        )

    except ValueError as exc:
        _refuse(request, RefusalReason.BAD_REQUEST)
        log.error("Bad Request: %s", exc)

        return JSONResponse(status_code=400, content={"detail": str(exc)})

    except Exception as e:  # pylint: disable=bare-except
        _refuse(request, RefusalReason.INTERNAL_ERROR)
        log.error("Internal Server Error: %s", traceback.format_exc())
        status_code = e.status_code if hasattr(e, "status_code") else 500

        return JSONResponse(
            status_code=status_code,
            content={"detail": "An internal error has occurred."},
        )

    finally:
        if access_token is not None:
            reset_request_access(access_token)
        if auth_token is not None:
            reset_auth_context(auth_token)


def _build_auth_context_from_state(request: Request) -> Optional[AuthContext]:
    """Assemble an `AuthContext` from `request.state.*` after the verify_*
    helpers populated it.

    Returns `None` for paths that did not authenticate (public endpoints,
    early auth failures, admin/Access endpoints).

    Admin/Access requests intentionally do NOT produce an `AuthContext` —
    they have no tenant scope and don't call into entitlements. They're
    gated by `request.state.admin` checks at the endpoint instead.

    For ApiKey / Secret / Bearer paths, the three scope fields (organization, project,
    user) plus `request.state.credentials` (`"<Scheme> <token>"`) are populated.
    Partial state is treated as "not authenticated" — we return `None`
    rather than half-populate the context.
    """
    state = request.state

    if getattr(state, "admin", False):
        return None

    organization_id = getattr(state, "organization_id", None)
    project_id = getattr(state, "project_id", None)
    user_id = getattr(state, "user_id", None)
    credentials_str = getattr(state, "credentials", None)
    if not (organization_id and project_id and user_id and credentials_str):
        return None

    try:
        return AuthContext(
            credentials=parse_credentials(credentials_str),
            scope=AuthScope(
                organization_id=UUID(organization_id),
                project_id=UUID(project_id),
                user_id=UUID(user_id),
            ),
        )
    except Exception:  # pylint: disable=broad-exception-caught
        log.warning("Failed to build AuthContext from request.state", exc_info=True)
        return None


# -- the request principal (M2) ------------------------------------------------------


def _set_principal_state(
    request: Request,
    *,
    principal: Optional[PrincipalRef],
    credential_kind: Optional[RequestCredentialKind],
    envelope: Optional[RunEnvelope] = None,
) -> None:
    """`request.state.principal`, `.authority`, `.credential_kind`, `.run_envelope`.

    Bearer and ApiKey: the authority is the principal in the request's organization and
    project. Secret: the authority of the token's claims."""

    request.state.principal = principal
    request.state.credential_kind = credential_kind
    request.state.run_envelope = envelope
    request.state.authority = None

    if principal is None:
        return
    if envelope is not None:
        request.state.authority = envelope.authority
        return
    try:
        request.state.authority = RunAuthority(
            principal=principal,
            organization_id=UUID(str(request.state.organization_id)),
            project_id=UUID(str(request.state.project_id)),
        )
    except (TypeError, ValueError):
        request.state.authority = None


def _principal_from_state(value: object) -> Optional[PrincipalRef]:
    """A principal stored in a cached middleware state, or `None` (a state cached by an
    older pod, which the caller then rebuilds)."""

    if not isinstance(value, dict):
        return None
    try:
        return PrincipalRef.model_validate(value)
    except ValidationError:
        return None


def _build_request_access_from_state(request: Request) -> Optional[RequestAccess]:
    state = request.state
    principal = getattr(state, "principal", None)
    authority = getattr(state, "authority", None)
    credential_kind = getattr(state, "credential_kind", None)
    user_id = getattr(state, "user_id", None)
    if principal is None or authority is None or credential_kind is None:
        return None
    try:
        return RequestAccess(
            principal=principal,
            authority=authority,
            credential_kind=credential_kind,
            acting_user_id=UUID(str(user_id)),
            envelope=getattr(state, "run_envelope", None),
            run_accounts=getattr(state, "run_accounts", None) or (),
            run_agent_id=run_agent_id_of_request(request),
            run_session_id=run_session_id_of_request(request),
        )
    except (TypeError, ValueError, ValidationError):
        log.warning("[auth] request access could not be built", exc_info=True)
        return None


def _run_agent_id_from_claim(value: Any) -> Optional[UUID]:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("run_agent_id must be a string")
    return UUID(value)


def run_agent_id_of_request(request: Request) -> Optional[UUID]:
    """The agent the presenting run credential executes (its `run_agent_id` claim). None
    for every caller that is not an agent run, and for a credential minted before the
    claim existed."""

    value = getattr(request.state, "run_agent_id", None)
    return value if isinstance(value, UUID) else None


def _run_deadline_at_from_claim(value: Any) -> Optional[int]:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError("run_deadline_at must be a positive integer")
    return value


def run_deadline_of_request(request: Request) -> Optional[RunDeadline]:
    """The deadline and the key id of the presenting run credential. None only for a
    caller that is not a run credential. Every route that signs a token from the caller's
    run credential passes this value on unchanged."""

    value = getattr(request.state, "run_deadline", None)
    return value if isinstance(value, RunDeadline) else None


def _run_session_id_from_claim(value: Any) -> Optional[str]:
    if value is None:
        return None
    if not isinstance(value, str) or not value:
        raise ValueError("run_session_id must be a non-empty string")
    return value


def _run_configuration_digest_from_claim(value: Any) -> Optional[str]:
    if value is None:
        return None
    if not isinstance(value, str) or not _RUN_CONFIGURATION_DIGEST_RE.fullmatch(value):
        raise ValueError("run_configuration_digest must be a SHA-256 in lowercase hex")
    return value


def runs_signed_configuration(request: Request, *, digest: Optional[str]) -> bool:
    """Whether `digest` is the one the presenting run credential carries (its
    `run_configuration_digest` claim). False for every other caller, and for a credential
    without the claim."""

    signed = getattr(request.state, "run_configuration_digest", None)
    if not isinstance(signed, str) or not signed or not digest:
        return False
    return hmac.compare_digest(signed.encode(), digest.encode())


def run_session_id_of_request(request: Request) -> Optional[str]:
    """The session the presenting run credential runs in (its `run_session_id` claim).
    None for every caller that is not an agent run, for a run the mint could not bind
    to a session (`bind_run_session`), and for a credential minted before the claim
    existed."""

    value = getattr(request.state, "run_session_id", None)
    return value if isinstance(value, str) and value else None


def request_run_envelope(request: Request) -> Optional[RunEnvelope]:
    """The envelope a router stores or mints for work this request starts.

    Secret: the token's envelope, copied. Bearer: origin `web`, the user as sender.
    ApiKey: origin `api`, the key id as origin id; a personal key has its user as
    sender, a service key none. `None` outside an authenticated request. It is the only
    producer-side envelope source in routers."""

    state = request.state
    envelope = getattr(state, "run_envelope", None)
    if envelope is not None:
        return envelope

    authority = getattr(state, "authority", None)
    credential_kind = getattr(state, "credential_kind", None)
    if authority is None or credential_kind is None:
        return None

    if credential_kind == RequestCredentialKind.BEARER_SESSION:
        return RunEnvelope(
            authority=authority,
            context=RunContext(origin=RunOrigin.WEB),
            sender=RunSender(user_id=UUID(str(state.user_id))),
        )
    if credential_kind == RequestCredentialKind.API_KEY:
        api_key_id = getattr(state, "api_key_id", None)
        sender = (
            RunSender(user_id=authority.principal.id)
            if authority.principal.kind == PrincipalKind.HUMAN
            else None
        )
        return RunEnvelope(
            authority=authority,
            context=RunContext(
                origin=RunOrigin.API,
                origin_id=str(api_key_id) if api_key_id else None,
            ),
            sender=sender,
        )
    return None


def _web_envelope(*, user_id, organization_id, project_id) -> RunEnvelope:
    """The envelope of the credential a browser session carries: the user, origin
    `web`, the user as sender."""

    principal = PrincipalRef(kind=PrincipalKind.HUMAN, id=UUID(str(user_id)))
    return RunEnvelope(
        authority=RunAuthority(
            principal=principal,
            organization_id=UUID(str(organization_id)),
            project_id=UUID(str(project_id)),
        ),
        context=RunContext(origin=RunOrigin.WEB),
        sender=RunSender(user_id=principal.id),
    )


def _envelope_from_secret_claims(auth_context: dict) -> Optional[RunEnvelope]:
    """The envelope of a Secret token. `None` when the token carries no `principal`
    claim. Raises `DecodeError` (401 `invalid_token`) for claims that are not valid or
    whose authority differs from the token's scope claims."""

    claims = {
        key: auth_context[key] for key in ENVELOPE_CLAIM_KEYS if key in auth_context
    }
    try:
        envelope = envelope_from_claims(claims=claims)
    except InvalidRunClaims as exc:
        raise DecodeError("Secret token carries invalid run claims.") from exc

    if envelope is None:
        return None

    authority = envelope.authority
    if str(authority.organization_id) != str(auth_context.get("organization_id")) or (
        str(authority.project_id) != str(auth_context.get("project_id"))
    ):
        raise DecodeError("Secret token run authority differs from its scope.")

    return envelope


_MAX_PATH_DECODE_PASSES = 8


def _path_is_ambiguous(request: Request) -> bool:
    if AMBIGUOUS_RAW_PATH.search(request.scope.get("raw_path") or b""):
        return True

    path = request.scope.get("path") or ""
    for _ in range(_MAX_PATH_DECODE_PASSES):
        if any(segment in (".", "..") for segment in path.split("/")):
            return True
        if AMBIGUOUS_RAW_PATH.search(path.encode("utf-8", "surrogateescape")):
            return True
        decoded = unquote(path)
        if decoded == path:
            return False
        path = decoded
    return True


async def _check_authentication_token(request: Request):
    try:
        if _path_is_ambiguous(request):
            log.warning(
                "[auth] ambiguous path refused",
                path=client_text(request.scope.get("path") or "", 256),
                method=request.method,
            )
            raise HTTPException(status_code=400, detail="This address is not valid.")

        if request.url.path.startswith(_PUBLIC_ENDPOINTS):
            return

        if _ADMIN_ENDPOINT_IDENTIFIER in request.url.path:
            # An admin authentication failure answers the standard 404 of a path no
            # route claims.
            try:
                auth_header = _credentials_header(request)

                if not auth_header:
                    raise UnauthorizedException()

                if not auth_header.startswith(_ACCESS_TOKEN_PREFIX):
                    raise UnauthorizedException()

                access_token = auth_header[len(_ACCESS_TOKEN_PREFIX) :]

                return await verify_access_token(
                    request=request,
                    access_token=access_token,
                )
            except Exception as exc:
                raise _refuse_admin(request, "admin_credential_invalid") from exc

        auth_header = _credentials_header(request)
        supertokens_access_token = request.cookies.get("sAccessToken")

        query_project_id = request.query_params.get("project_id")
        if query_project_id in [_ZERO_UUID, _NULL_UUID]:
            raise UnauthorizedException()

        query_workspace_id = request.query_params.get("workspace_id")
        if query_workspace_id in [_ZERO_UUID, _NULL_UUID]:
            raise UnauthorizedException()

        if not auth_header and not supertokens_access_token:
            raise UnauthorizedException()

        if auth_header:
            if not auth_header.startswith(_ALLOWED_TOKENS):
                # LEGACY / APIKEY TOKEN
                return await verify_apikey_token(
                    request=request,
                    apikey_token=auth_header,
                )

            elif auth_header.startswith(_ALLOWED_TOKENS):
                if auth_header.startswith(_BEARER_TOKEN_PREFIX):
                    # NEW / BEARER TOKEN
                    return await verify_bearer_token(
                        request=request,
                        bearer_token=auth_header[len(_BEARER_TOKEN_PREFIX) :],
                        query_project_id=query_project_id,
                        query_workspace_id=query_workspace_id,
                    )

                elif auth_header.startswith(_APIKEY_TOKEN_PREFIX):
                    # NEW / APIKEY TOKEN
                    return await verify_apikey_token(
                        request=request,
                        apikey_token=auth_header[len(_APIKEY_TOKEN_PREFIX) :],
                    )

                elif auth_header.startswith(_SECRET_TOKEN_PREFIX):
                    # NEW / SECRET TOKEN
                    return await verify_secret_token(
                        request=request,
                        secret_token=auth_header[len(_SECRET_TOKEN_PREFIX) :],
                    )

            else:
                # NEITHER LEGACY NOR NEW TOKEN
                raise UnauthorizedException()

        elif supertokens_access_token:
            # LEGACY / BEARER TOKEN
            await verify_bearer_token(
                request=request,
                bearer_token=supertokens_access_token,
                query_project_id=query_project_id,
                query_workspace_id=query_workspace_id,
            )

        else:
            # NEITHER LEGACY NOR NEW TOKEN
            raise UnauthorizedException()

    except HTTPException as exc:
        raise exc

    except Exception as exc:  # pylint: disable=bare-except
        raise UnauthorizedException() from exc


async def verify_access_token(
    request: Request,
    access_token: str,
):
    try:
        expected = _configured_secret_key()
        if not expected:
            raise UnauthorizedException()

        if not isinstance(access_token, str) or not hmac.compare_digest(
            access_token.encode("utf-8"),
            expected.encode("utf-8"),
        ):
            raise UnauthorizedException()

        request.state.admin = True

        return

    except UnauthorizedException as exc:
        raise exc

    except Exception as exc:  # pylint: disable=bare-except
        raise UnauthorizedException() from exc


def _refuse_admin(request: Request, reason: str) -> HTTPException:
    """Log a refused admin call and return the standard 404 of a path no route claims."""

    log_refused_admin_call(
        path=request.url.path,
        method=request.method,
        reason=reason,
    )
    # The access line names the refusal by its cause, not by the 404 it answers. Set
    # here and not through `_refuse`: the check of the route itself (`require_admin`)
    # runs after the middleware passed the request, and it is still a refusal.
    if getattr(request.state, "refusal_reason", None) is None:
        request.state.refusal_reason = RefusalReason.INVALID_CREDENTIAL
    return HTTPException(status_code=404, detail="Not Found")


async def require_admin(request: Request) -> None:
    """Route dependency of every admin router: the request must carry the admin key.

    `auth_middleware` already checks the key for `/admin/` paths. This check stays with
    the routes, so an admin handler refuses even when its path and the middleware's path
    test disagree. It answers the same 404 as the middleware.
    """
    if getattr(request.state, "admin", False) is not True:
        raise _refuse_admin(request, "admin_state_missing")


async def resolve_session_user_id(request: Request) -> Optional[UUID]:
    """The Agenta user behind this request's SuperTokens session cookie, or `None`.

    For routes exempt from `auth_middleware` that still have to name their caller. An
    exempt route builds no `AuthContext`, so `get_auth_scope()` is empty there, and a
    browser arriving from a third party carries no `Authorization` header either — the
    session cookie is all there is. SuperTokens runs in cookie mode here and its
    SameSite resolves to `lax` (api and web on one site) or `none` (split domains),
    never `strict`, so a top-level GET navigation back from a third party does present
    `sAccessToken`.

    Every failure — no cookie, an access token that expired during the round trip, a
    user the database does not know — returns `None`. The caller decides what to say;
    none of them may treat `None` as permission.
    """
    try:
        session = await get_session(request, session_required=False)  # type: ignore
    except Exception:  # pylint: disable=broad-except
        # TryRefreshTokenError and friends: no principal, and this route cannot
        # refresh one (the refresh cookie is scoped to /auth/session/refresh).
        return None

    if session is None:
        return None

    session_user_id = session.get_user_id()
    if not session_user_id:
        return None

    try:
        user_info = await asyncio.wait_for(
            get_supertokens_user_by_id(user_id=session_user_id),
            timeout=_SUPERTOKENS_TIMEOUT,
        )
    except Exception:  # pylint: disable=broad-except
        return None

    user_email = user_info.emails[0] if user_info and user_info.emails else None
    if not user_email:
        return None

    user = await db_manager.get_user_with_email(email=user_email)
    if not user:
        return None

    try:
        return UUID(str(user.id))
    except ValueError:
        return None


async def is_interactive_session(request: Request) -> bool:
    """True when the request is backed by a real session, not an API key."""
    credentials = getattr(request.state, "credentials", "") or ""
    session = await get_session(request, session_required=False)  # type: ignore
    return session is not None and not credentials.startswith(_APIKEY_TOKEN_PREFIX)


async def _member_fallback_project(*, user_id, default) -> Optional[UUID]:
    """A project of the default project's organization that the user may open.

    After workspace removal step 2 an organization has one default project. A user who is
    not a member of it (EE: no project row on it) lands on a project they may open, chosen
    as `db_manager.pick_fallback_project` orders them. Runs only after the default project
    was refused, so the usual path reads nothing more.
    """

    listings = await get_memberships_service().list_for_user(user_id=UUID(str(user_id)))
    project_ids = [
        listing.summary.project_id
        for listing in listings
        if str(listing.summary.organization_id) == str(default.project_organization_id)
    ]
    return await db_manager.pick_fallback_project(project_ids=project_ids)


async def verify_bearer_token(
    request: Request,
    bearer_token: str,  # pylint: disable=unused-argument / NOT IMPLEMENTED YET
    query_project_id: Optional[str] = None,
    query_workspace_id: Optional[str] = None,
):
    user_id = None
    user_email = None
    organization_name = None
    cache_key = {}
    session_user_id = None
    is_invite_accept_route = bool(_INVITE_ACCEPT_ROUTE_RE.match(request.url.path))
    if is_invite_accept_route and (query_project_id or query_workspace_id):
        # This route skips the membership check for the requested project or workspace
        # (cached or not), so the access log must not name it as granted.
        request.state.membership_unverified = True

    def _deny(stage: str, reason: str, exc: Optional[Exception] = None):
        if stage == "catch_all":
            # An exception before the session was read, or a failure after it.
            _refuse(
                request,
                RefusalReason.SESSION_UNREADABLE
                if session_user_id is None
                else RefusalReason.INTERNAL_ERROR,
            )
        elif stage in _BEARER_DENY_REASONS:
            _refuse(request, _BEARER_DENY_REASONS[stage])
        _log_bearer_auth_denied(
            request=request,
            query_project_id=query_project_id,
            query_workspace_id=query_workspace_id,
            session_user_id=session_user_id,
            user_id=user_id,
            cache_key=cache_key,
            stage=stage,
            reason=reason,
            is_invite_accept_route=is_invite_accept_route,
            exc=exc,
        )

    try:
        session = await get_session(request)  # type: ignore

        session_user_id = session.get_user_id()  # type: ignore
        # An identifier, not a credential: the access log names the session with it.
        request.state.session_handle = session.get_handle()  # type: ignore

        cache_key = {}

        if not session_user_id:
            _deny("session", "no session_user_id")
            raise UnauthorizedException()

        user: dict = await get_cache(
            project_id=query_project_id,
            user_id=session_user_id,
            namespace="get_supertokens_user_by_id",
            key=cache_key,
        )
        # user = None

        user_id = user.get("user_id") if user else None
        user_email = user.get("user_email") if user else None

        if user is not None:
            if user.get("deny"):
                _deny("user_cache", "cached deny for session_user_id")
                raise UnauthorizedException()

        else:
            try:
                user_info = await asyncio.wait_for(
                    get_supertokens_user_by_id(user_id=session_user_id),
                    timeout=_SUPERTOKENS_TIMEOUT,
                )
            except Exception as e:
                log.error("Timeout: get_user_from_supertokens()")

                raise GatewayTimeoutException(
                    message="Failed to reach auth provider. Please try again later.",
                ) from e

            if not user_info:
                await set_cache(
                    project_id=query_project_id,
                    user_id=session_user_id,
                    namespace="get_supertokens_user_by_id",
                    key=cache_key,
                    value={"deny": True},
                )

                _deny("supertokens", "user not found in supertokens")
                raise UnauthorizedException()

            user_email = user_info.emails[0] if user_info.emails else None

            if not user_email:
                await set_cache(
                    project_id=query_project_id,
                    user_id=session_user_id,
                    namespace="get_supertokens_user_by_id",
                    key=cache_key,
                    value={"deny": True},
                )

                _deny("supertokens", "no email in supertokens user")
                raise UnauthorizedException()

            user = await db_manager.get_user_with_email(
                email=user_email,
            )

            if not user:
                await set_cache(
                    project_id=query_project_id,
                    user_id=session_user_id,
                    namespace="get_supertokens_user_by_id",
                    key=cache_key,
                    value={"deny": True},
                )

                _deny("db_user", "no user in db for email")
                raise UnauthorizedException()

            user_id = str(user.id)

            await set_cache(
                project_id=query_project_id,
                user_id=session_user_id,
                namespace="get_supertokens_user_by_id",
                key=cache_key,
                value={
                    "user_id": user_id,
                    "user_email": user_email,
                },
            )

        # The verified user, for the access log when a later check refuses the request.
        # Not an access grant: request.state.user_id is set only when access is granted.
        request.state.verified_user_id = user_id

        project_id = None
        cache_scope = "invite_accept" if is_invite_accept_route else "default"

        cache_key = {
            "u_id": user_id[-12:],  # Use last 12 characters of user_id for cache key
            "p_id": query_project_id[-12:] if query_project_id else "",
            "w_id": query_workspace_id[-12:] if query_workspace_id else "",
            "scope": cache_scope,
        }
        # Older pods cached these branches' successes after a workspace-row check only
        # (workspace only), with no membership check at all (no parameters), with the
        # workspace's organization, or with no organization check for the project's own
        # workspace (project + workspace); step-2 pods also accepted a legacy workspace
        # id here. Step 2b reads none of those entries. The project-only key is
        # unchanged: its organization always came from the project.
        if query_workspace_id or not query_project_id:
            cache_key["v"] = "m4b2b"

        state = await get_cache(
            project_id=query_project_id,
            user_id=user_id,
            namespace="verify_bearer_token",
            key=cache_key,
        )
        # state = None

        # A state cached by an older pod has no principal: a miss, rebuilt below.
        if (
            state is not None
            and not state.get("deny")
            and _principal_from_state(state.get("principal")) is None
        ):
            state = None

        if state is not None:
            if state.get("deny"):
                _deny("state_cache", "cached deny for user+project")
                raise UnauthorizedException()

            request.state.user_id = state.get("user_id")
            request.state.user_email = state.get("user_email")
            request.state.project_id = state.get("project_id")
            request.state.workspace_id = state.get("organization_id")
            request.state.organization_id = state.get("organization_id")
            request.state.organization_name = state.get("organization_name")
            request.state.credentials = state.get("credentials")
            _set_principal_state(
                request,
                principal=_principal_from_state(state.get("principal")),
                credential_kind=RequestCredentialKind.BEARER_SESSION,
            )

            return

        if query_project_id and query_workspace_id:
            project = await db_manager.get_project_by_id(
                project_id=query_project_id,
            )

            if not project:
                await set_cache(
                    project_id=query_project_id,
                    user_id=session_user_id,
                    namespace="verify_bearer_token",
                    key=cache_key,
                    value={"deny": True},
                )

                _deny("resolve", "project not found")
                raise UnauthorizedException()

            # `workspace_id` is the organization id (design D6); any other id, a legacy
            # workspace id included, does not name the project's organization.
            if str(query_workspace_id) != str(project.organization_id):
                await set_cache(
                    project_id=query_project_id,
                    user_id=user_id,
                    namespace="verify_bearer_token",
                    key=cache_key,
                    value={"deny": True},
                )

                _deny("resolve", "project/workspace mismatch")
                raise UnauthorizedException()

            project_id = query_project_id
            organization_id = project.organization_id

        elif query_project_id and not query_workspace_id:
            project = await db_manager.get_project_by_id(
                project_id=query_project_id,
            )

            if not project:
                await set_cache(
                    project_id=query_project_id,
                    user_id=user_id,
                    namespace="verify_bearer_token",
                    key=cache_key,
                    value={"deny": True},
                )

                _deny("resolve", "project not found (no workspace_id)")
                raise UnauthorizedException()

            project_id = query_project_id
            organization_id = project.organization_id

        elif not query_project_id and query_workspace_id:
            # An organization id: its default project, in one read.
            default = await db_manager.fetch_default_project(
                organization_id=query_workspace_id,
            )

            if not default:
                await set_cache(
                    project_id=query_project_id,
                    user_id=user_id,
                    namespace="verify_bearer_token",
                    key=cache_key,
                    value={"deny": True},
                )

                _deny("resolve", "workspace not found (no project_id)")
                raise UnauthorizedException()

            # The default project of the organization the id names, and that
            # project's organization.
            project_id = default.project_id
            organization_id = default.project_organization_id

        else:
            # The user's oldest organization membership.
            default_ref = await db_manager.fetch_oldest_organization_id(
                user_id=user_id,
            )
            if default_ref is None:
                if (
                    request.method == "GET"
                    and request.url.path in _ORGANIZATIONLESS_READ_PATHS
                ):
                    request.state.user_id = user_id
                    request.state.user_email = user_email
                    request.state.project_id = None
                    request.state.workspace_id = None
                    request.state.organization_id = None
                    request.state.organization_name = None
                    # A person, but with no authority: that needs an organization.
                    _set_principal_state(
                        request,
                        principal=PrincipalRef(
                            kind=PrincipalKind.HUMAN, id=UUID(str(user_id))
                        ),
                        credential_kind=RequestCredentialKind.BEARER_SESSION,
                    )
                    return
                # Not cached: a cached denial would also refuse the two reads above.
                _deny("membership", "no organization membership")
                raise HTTPException(status_code=401, detail="Unauthorized")

            default = await db_manager.fetch_default_project(
                organization_id=default_ref,
            )
            if not default:
                raise NoResultFound(f"No default project for {default_ref}")

            project_id = default.project_id
            organization_id = default.project_organization_id

            # The resolver decides, as `?project_id=` would (CONTRACT section 2). A
            # user who may not open the
            # organization's default project lands on a project they may open. Not
            # cached on a denial.
            if (
                await get_memberships_service().read_membership(
                    user_id=UUID(str(user_id)),
                    project_id=UUID(str(project_id)),
                )
                is None
            ):
                project_id = await _member_fallback_project(
                    user_id=user_id, default=default
                )
                if project_id is None:
                    _deny("membership", "default_project_member")
                    raise HTTPException(status_code=401, detail="Unauthorized")

        project_id = str(project_id)
        organization_id = str(organization_id)

        if not (project_id and organization_id):
            await set_cache(
                project_id=query_project_id,
                user_id=user_id,
                namespace="verify_bearer_token",
                key=cache_key,
                value={"deny": True},
            )

            _deny("resolve", "missing project_id or organization_id after resolve")
            raise UnauthorizedException()

        # Verify the authenticated user is a member of the requested project
        # or workspace.  This is required whenever the caller supplied an
        # explicit project_id or workspace_id (in the latter case we check
        # workspace membership since the default project was resolved from it).
        #
        # NOTE: Membership is mutable (invites, auto-join) so we intentionally
        # do NOT cache {"deny": True} here.  Caching a membership denial would
        # lock the user out for the full cache TTL even after they accept an
        # invite.  The deny is raised directly to the middleware, bypassing the
        # outer except-handler that caches.
        if (query_project_id or query_workspace_id) and not is_invite_accept_route:
            if query_project_id:
                is_member = await get_memberships_service().is_member(
                    user_id=UUID(str(user_id)),
                    project_id=UUID(project_id),
                )
            else:
                # The request acts in the default project: the resolver answers, read
                # without its cache (this state is cached itself).
                is_member = (
                    await get_memberships_service().read_membership(
                        user_id=UUID(str(user_id)),
                        project_id=UUID(project_id),
                    )
                    is not None
                )
                if not is_member:
                    # Not a member of the organization's default project: a project
                    # of that organization the user may open, as without parameters.
                    fallback = await _member_fallback_project(
                        user_id=user_id, default=default
                    )
                    if fallback is not None:
                        project_id = str(fallback)
                        is_member = True

            if not is_member:
                _deny(
                    "membership",
                    "project_member" if query_project_id else "workspace_member",
                )
                # Raise HTTPException directly so the outer except-handlers
                # (which cache deny) are NOT triggered.
                raise HTTPException(status_code=401, detail="Unauthorized")

        # ----------------------------------------------------------------------
        try:
            _cache_key = {}

            organization_name = await get_cache(
                project_id=project_id,
                namespace="get_organization_name",
                key=_cache_key,
            )

            if not organization_name:
                project = await db_manager.get_project_by_id(
                    project_id=project_id,
                )

                if not project:
                    raise UnauthorizedException()

                organization_name = project.organization.name

                await set_cache(
                    project_id=project_id,
                    namespace="get_organization_name",
                    key=_cache_key,
                    value=organization_name,
                )
        except Exception as exc:  # pylint: disable=bare-except
            log.error("Failed to get organization name: %s", exc)
        # ----------------------------------------------------------------------

        secret_token = await sign_secret_token(
            user_id=user_id,
            user_email=user_email,
            project_id=project_id,
            organization_id=organization_id,
            organization_name=organization_name,
            envelope=_web_envelope(
                user_id=user_id,
                organization_id=organization_id,
                project_id=project_id,
            ),
            # A first mint: the caller is a browser session, not a run credential.
            run_deadline=None,
        )

        state = {
            "user_id": user_id,
            "user_email": user_email,
            "project_id": project_id,
            # Kept for step-1 pods, which build their auth scope from it.
            "workspace_id": organization_id,
            "organization_id": organization_id,
            "organization_name": organization_name,
            "credentials": f"{_SECRET_TOKEN_PREFIX}{secret_token}",
            "principal": {"kind": PrincipalKind.HUMAN.value, "id": str(user_id)},
        }

        if not is_invite_accept_route:
            await set_cache(
                project_id=query_project_id,
                user_id=user_id,
                namespace="verify_bearer_token",
                key=cache_key,
                value=state,
            )

        request.state.user_id = state.get("user_id")
        request.state.user_email = state.get("user_email")
        request.state.project_id = state.get("project_id")
        request.state.workspace_id = state.get("organization_id")
        request.state.organization_id = state.get("organization_id")
        request.state.organization_name = state.get("organization_name")
        request.state.credentials = state.get("credentials")
        _set_principal_state(
            request,
            principal=PrincipalRef(kind=PrincipalKind.HUMAN, id=UUID(str(user_id))),
            credential_kind=RequestCredentialKind.BEARER_SESSION,
        )

    except GatewayTimeoutException as exc:
        raise exc

    except UnauthorizedException as exc:
        _deny("catch_unauthorized", "UnauthorizedException propagated", exc)
        await set_cache(
            project_id=query_project_id,
            user_id=user_id,
            namespace="verify_bearer_token",
            key=cache_key,
            value={"deny": True},
        )

        raise exc

    except HTTPException as exc:
        # Membership failures raise bare HTTPException(401) intentionally
        # to skip deny-caching.  Re-raise without touching the cache.
        raise exc

    except Exception as exc:  # pylint: disable=bare-except
        _deny("catch_all", "unexpected exception", exc)
        await set_cache(
            project_id=query_project_id,
            user_id=user_id,
            namespace="verify_bearer_token",
            key=cache_key,
            value={"deny": True},
        )

        raise UnauthorizedException() from exc


def _api_key_expired(expires_at: Optional[str]) -> bool:
    if not expires_at:
        return False
    try:
        moment = datetime.fromisoformat(expires_at)
    except (TypeError, ValueError):
        return True
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment < datetime.now(timezone.utc)


def _set_api_key_request_state(request: Request, state: dict) -> None:
    request.state.user_id = state.get("user_id")
    request.state.user_email = state.get("user_email")
    request.state.project_id = state.get("project_id")
    request.state.workspace_id = state.get("organization_id")
    request.state.organization_id = state.get("organization_id")
    request.state.organization_name = state.get("organization_name")
    request.state.credentials = state.get("credentials")
    request.state.api_key_id = state.get("api_key_id")
    _set_principal_state(
        request,
        principal=_principal_from_state(state.get("principal")),
        credential_kind=RequestCredentialKind.API_KEY,
    )


async def verify_apikey_token(
    request: Request,
    apikey_token: str,
):
    """A personal key acts as its user: principal `(human, created_by_id)`. A service
    key acts as its account: principal `(service_account, S)`, `user_id = S`, no email.
    A legacy key (neither) acts as before: principal `(api_key, K)`, `user_id` its
    creator.

    The state is cached under the key's stored hash (`core.access.api_keys`), so a key
    delete replaces it with a refusal: neither principal record goes away with the key.
    A refused key is counted and logged by `refuse_api_key`."""

    try:
        hashed_key = hashed_key_of_token(apikey_token)
        if hashed_key is None:
            await refuse_api_key(request, token=apikey_token)
        cache_key = api_key_state_cache_key(hashed_key)

        state = await get_cache(
            namespace=API_KEY_STATE_NAMESPACE,
            key=cache_key,
        )

        if (
            state is not None
            and not state.get("deny")
            and _principal_from_state(state.get("principal")) is None
        ):
            # An entry of an older pod. Remove it, or the write below, which only fills
            # an empty entry, never replaces it.
            await delete_cache_many_if_equal(
                namespace=API_KEY_STATE_NAMESPACE, keys=[cache_key], value=state
            )
            state = None

        if state is not None and state.get("deny") and state.get("attempt"):
            # A delete that has not reported its commit. The database says whether the
            # key still exists. The entry stays, so a valid state is not cached here.
            state = None

        if state is not None:
            if state.get("deny") or _api_key_expired(state.get("expires_at")):
                await refuse_api_key(
                    request,
                    token=apikey_token,
                    project_id=state.get("project_id"),
                )

            _set_api_key_request_state(request, state)
            return

        api_key_obj = await api_key_service.use_api_key(
            key=apikey_token,
        )

        if not api_key_obj:
            await set_cache(
                namespace=API_KEY_STATE_NAMESPACE,
                key=cache_key,
                value={"deny": True},
            )

            await refuse_api_key(request, token=apikey_token)

        apikey_project_db = await db_manager.get_project_by_id(
            project_id=str(api_key_obj.project_id),
        )

        principal = api_key_service.principal_of_api_key(api_key_obj)
        if principal.kind == PrincipalKind.SERVICE_ACCOUNT:
            user_id = str(principal.id)
            user_email = None
        else:
            user_id = str(api_key_obj.created_by_id)
            # A personal or legacy key whose creator is not a user keeps failing
            # here, with nothing cached, as before.
            user_email = api_key_obj.user.email
        project_id = str(api_key_obj.project_id)
        organization_id = str(apikey_project_db.organization_id)
        organization_name = apikey_project_db.organization.name
        expires_at = getattr(api_key_obj, "expiration_date", None)

        state = {
            "user_id": user_id,
            "user_email": user_email,
            "project_id": project_id,
            # Kept for step-1 pods, which build their auth scope from it.
            "workspace_id": organization_id,
            "organization_id": organization_id,
            "organization_name": organization_name,
            "credentials": f"{_APIKEY_TOKEN_PREFIX}{apikey_token}",
            "api_key_id": str(api_key_obj.id),
            "principal": {"kind": principal.kind.value, "id": str(principal.id)},
            "expires_at": expires_at.isoformat() if expires_at else None,
        }

        # Only where no entry exists: a key delete that committed after the read above
        # wrote a refusal there, and this state must not replace it.
        await set_cache(
            namespace=API_KEY_STATE_NAMESPACE,
            key=cache_key,
            value=state,
            nx=True,
        )

        _set_api_key_request_state(request, state)
        if principal.kind == PrincipalKind.HUMAN:
            # The creator's row was just read: its principal record goes into the
            # request memo, so a cold decision of this request does not read `users`
            # again. The same fields as `PrincipalsDAO` maps.
            request.state.principal_record = PrincipalRecord(
                principal=principal,
                project_id=None,
                acting_user_id=principal.id,
                is_active=True,
            )
        elif principal.kind == PrincipalKind.API_KEY:
            request.state.principal_record = PrincipalRecord(
                principal=principal,
                project_id=api_key_obj.project_id,
                acting_user_id=api_key_obj.created_by_id,
                is_active=api_key_obj.created_by_id is not None,
                expires_at=expires_at,
            )

    except HTTPException:
        # A refusal (`refuse_api_key` logs its own), not an error.
        raise

    except Exception as exc:
        log.error(exc)
        import traceback

        traceback.print_exc()
        raise exc


async def verify_secret_token(
    request: Request,
    secret_token: str,
):
    try:
        auth_context = decode(
            jwt=secret_token,
            key=_verification_key(secret_token),
            algorithms=["HS256"],
            leeway=_SECRET_LEEWAY,
            # The audience decides which routes accept the token, so this middleware
            # checks it against the request path below. PyJWT's own check only knows one
            # expected value per call and would reject every audience-bound token here.
            options={"verify_aud": False},
        )

        try:
            request.state.token_grants = _validate_secret_token_grants(
                auth_context.get("grants")
            )
        except ValueError as exc:
            raise DecodeError("Secret token contains invalid grants.") from exc

        try:
            audience = _validate_secret_token_audience(auth_context.get("aud"))
        except ValueError as exc:
            raise DecodeError("Secret token contains an invalid audience.") from exc

        # Reject rather than downgrade. A token that claims an audience AND a grant was
        # not minted by `sign_secret_token`, so it is forged or corrupt either way.
        if audience and request.state.token_grants:
            raise DecodeError("Secret token carries both an audience and grants.")

        request.state.token_audience = audience

        # The run envelope: parsed after the grant and audience checks. A Secret without
        # a `principal` claim (minted by a pod before M2) is refused; the run is started
        # again.
        envelope = _envelope_from_secret_claims(auth_context)
        if envelope is None:
            log.debug(
                "[auth] secret token unauthorized",
                path=request.url.path,
                method=request.method,
                reason="missing_principal",
            )
            raise HTTPException(
                status_code=401,
                detail=missing_principal_error().model_dump(exclude_none=True),
            )

        if audience:
            allowed_paths = _AUDIENCE_PATHS[audience]

            if not allowed_paths.match(request.url.path):
                log.debug(
                    "[auth] secret token unauthorized",
                    path=request.url.path,
                    method=request.method,
                    reason="audience_mismatch",
                    audience=audience,
                )

                # Raised, never returned as "no principal": an audience-bound credential
                # presented off its routes is a caller doing something it must be told
                # about, not an anonymous request that some later check might wave through.
                raise UnauthorizedException(reason="audience_mismatch")

        request.state.user_id = auth_context.get("user_id")
        request.state.user_email = auth_context.get("user_email")
        request.state.project_id = auth_context.get("project_id")
        # The organization claim, also for a token a step-1 pod signed (its workspace
        # claim may hold a legacy workspace id).
        request.state.workspace_id = auth_context.get("organization_id")
        request.state.organization_id = auth_context.get("organization_id")
        request.state.organization_name = auth_context.get("organization_name")
        request.state.credentials = f"{_SECRET_TOKEN_PREFIX}{secret_token}"
        # A workflow invocation receives a nonce before it is forwarded to the
        # agent service.  A derived gateway credential is restricted to that
        # nonce and to the callback tools resolved for the invocation.  Keep
        # these claims separate from the ordinary tenant scope: they are not
        # general-purpose authorization attributes.
        request.state.gateway_run_id = auth_context.get("gateway_run_id")
        request.state.gateway_run_labels = auth_context.get("gateway_run_labels")
        request.state.gateway_tools = auth_context.get("gateway_tools")
        # The run's "user" accounts, by id. A malformed claim refuses the credential.
        try:
            request.state.run_accounts = run_accounts_from_claim(
                auth_context.get("run_accounts")
            )
        except InvalidRunClaims as exc:
            raise DecodeError("Secret token carries invalid run accounts.") from exc
        try:
            request.state.run_agent_id = _run_agent_id_from_claim(
                auth_context.get("run_agent_id")
            )
        except ValueError as exc:
            raise DecodeError("Secret token carries an invalid run agent.") from exc
        try:
            request.state.run_session_id = _run_session_id_from_claim(
                auth_context.get("run_session_id")
            )
        except ValueError as exc:
            raise DecodeError("Secret token carries an invalid run session.") from exc
        try:
            request.state.run_configuration_digest = (
                _run_configuration_digest_from_claim(
                    auth_context.get("run_configuration_digest")
                )
            )
        except ValueError as exc:
            raise DecodeError(
                "Secret token carries an invalid run configuration digest."
            ) from exc
        try:
            run_deadline_at = _run_deadline_at_from_claim(
                auth_context.get("run_deadline_at")
            )
        except ValueError as exc:
            raise DecodeError(
                "Secret token carries an invalid run credential deadline."
            ) from exc
        # The expiry check above allows `_SECRET_LEEWAY` for clock drift. The run
        # credential deadline allows none: at the deadline the run's next call is refused.
        if (
            run_deadline_at is not None
            and datetime.now(timezone.utc).timestamp() >= run_deadline_at
        ):
            log.warn(
                "[auth] secret token unauthorized",
                path=request.url.path,
                method=request.method,
                reason="run_credential_deadline_reached",
                **_verified_holder_fields(auth_context),
            )
            raise UnauthorizedException(reason="expired_signature")
        # A credential from before the deadline claim gets its deadline now, and keeps its
        # key like every other run credential.
        request.state.run_deadline = RunDeadline(
            at=run_deadline_at
            or int(datetime.now(timezone.utc).timestamp())
            + env.run_credential.deadline_seconds,
            signing_key_id=get_unverified_header(secret_token).get("kid"),
        )
        request.state.gateway_platform_run = (
            audience == GATEWAY_TOKEN_AUDIENCE
            and auth_context.get("gateway_platform_run") is True
        )
        _set_principal_state(
            request,
            principal=envelope.authority.principal,
            credential_kind=RequestCredentialKind.RUN_CREDENTIAL,
            envelope=envelope,
        )

    except ExpiredSignatureError as exc:
        # The signature verified, so this is our own token presented past `_SECRET_EXP` — a
        # caller that never re-acquired, which is a live client bug, hence warning over debug.
        # The line names the holder, read from the claims after their signature verified
        # again without the expiry check. Past the run credential deadline, the reason
        # says so: renewing cannot help that caller.
        claims = _signature_verified_claims(secret_token)
        log.warn(
            "[auth] secret token unauthorized",
            path=request.url.path,
            method=request.method,
            reason=(
                "run_credential_deadline_reached"
                if _run_deadline_passed(claims)
                else "expired_signature"
            ),
            expired_seconds_ago=_expired_seconds_ago(secret_token),
            **_verified_holder_fields(claims),
        )

        raise UnauthorizedException(reason="expired_signature") from exc

    except (
        _SigningKeyUnavailable,
        InvalidSignatureError,
        InvalidAlgorithmError,
    ) as exc:
        # A caller can cause each of these. They can also mean that the containers of this
        # install hold different signing keys, hence warning.
        if isinstance(exc, _SigningKeyUnavailable):
            reason = exc.reason
        elif isinstance(exc, InvalidSignatureError):
            reason = "invalid_signature"
        else:
            reason = "invalid_algorithm"
        log.warn(
            "[auth] secret token unauthorized",
            path=client_text(request.scope.get("path") or "", 256),
            method=request.method,
            reason=reason,
        )

        raise UnauthorizedException(reason="invalid_token") from exc

    except DecodeError as exc:
        log.debug(
            "[auth] secret token unauthorized",
            path=request.url.path,
            method=request.method,
            reason="invalid_token",
        )

        raise UnauthorizedException(reason="invalid_token") from exc

    except InvalidTokenError as exc:
        # Every other claim rejection PyJWT can raise (a clock-skewed `iat` past the leeway
        # raises `ImmatureSignatureError`, which is neither a `DecodeError` nor an
        # `ExpiredSignatureError`). The token is unusable, not the server broken, so it is a 401.
        log.debug(
            "[auth] secret token unauthorized",
            path=request.url.path,
            method=request.method,
            reason="invalid_token",
            error=type(exc).__name__,
        )

        raise UnauthorizedException(reason="invalid_token") from exc

    except HTTPException:
        raise

    except Exception as exc:  # pylint: disable=bare-except
        raise InternalServerErrorException() from exc


def _signature_verified_claims(secret_token: str) -> dict:
    """The claims of an expired token whose signature verifies, for a refusal log line.

    Empty when the signature does not verify. Never feeds a decision.
    """
    try:
        return decode(
            jwt=secret_token,
            key=_verification_key(secret_token),
            algorithms=["HS256"],
            options={"verify_exp": False, "verify_iat": False, "verify_aud": False},
        )
    except Exception:  # pylint: disable=broad-exception-caught
        return {}


def _run_deadline_passed(claims: dict) -> bool:
    try:
        run_deadline_at = _run_deadline_at_from_claim(claims.get("run_deadline_at"))
    except ValueError:
        return False
    return (
        run_deadline_at is not None
        and datetime.now(timezone.utc).timestamp() >= run_deadline_at
    )


def _verified_holder_fields(claims: dict) -> dict:
    """Who holds a refused token, for its log line. Pass only claims whose signature
    verified. Never the token, and no claim that is not an identifier."""
    if not claims:
        return {}
    fields: dict = {
        "organization_id": str(claims.get("organization_id")),
        "project_id": str(claims.get("project_id")),
        "user_id": str(claims.get("user_id")),
    }
    try:
        envelope = _envelope_from_secret_claims(claims)
    except DecodeError:
        envelope = None
    if envelope is not None:
        fields["principal_kind"] = envelope.authority.principal.kind.value
        fields["principal_id"] = str(envelope.authority.principal.id)
    if isinstance(claims.get("run_deadline_at"), int):
        fields["run_deadline_at"] = claims["run_deadline_at"]
    return fields


def _expired_seconds_ago(secret_token: str) -> Optional[int]:
    """Seconds since the token's `exp` passed — the age an aged-out credential reports.

    Verification is off: the caller only reaches this after `decode` already verified the
    signature, and the claim feeds a log field, never a decision.
    """
    try:
        claims = decode(
            jwt=secret_token,
            algorithms=["HS256"],
            options={"verify_signature": False, "verify_exp": False},
        )

        expiry = claims.get("exp")

        if not isinstance(expiry, (int, float)):
            return None

        return int(datetime.now(timezone.utc).timestamp() - expiry)

    except Exception:  # pylint: disable=broad-exception-caught
        return None


class RunCredentialDeadlineReached(UnauthorizedException):
    """The signer refused to issue a credential past the run deadline."""


async def sign_secret_token(
    user_id: Optional[str] = None,
    user_email: Optional[str] = None,
    project_id: Optional[str] = None,
    organization_id: Optional[str] = None,
    organization_name: Optional[str] = None,
    gateway_run_id: Optional[str] = None,
    gateway_tools: Optional[list[dict]] = None,
    gateway_run_labels: Optional[Dict[str, str]] = None,
    gateway_platform_run: bool = False,
    grants: Optional[List[str]] = None,
    audience: Optional[str] = None,
    expires_in: Optional[int] = None,
    *,
    envelope: RunEnvelope,
    run_deadline: Optional[RunDeadline],
    run_accounts: Optional[List[dict]] = None,
    run_agent_id: Optional[UUID] = None,
    run_session_id: Optional[str] = None,
    run_configuration_digest: Optional[str] = None,
):
    """Mint a secret token. `expires_in` overrides the default lifetime, in seconds.

    `run_deadline` is the run credential deadline and the key of the run, and every caller
    must state it. `None` is a first mint: the token starts a run, its deadline is now
    plus `AGENTA_RUN_CREDENTIAL_DEADLINE_SECONDS`, and AGENTA_SECRET_TOKEN_KEY signs it. A
    caller that signs from a run credential (a renewal, a gateway credential, a child run)
    passes `run_deadline_of_request(request)`, so the deadline never moves and the run
    keeps its key. A run that AGENTA_AUTH_KEY signed stays on that key. The token never
    expires after its deadline, and a token whose deadline has passed is not signed: the
    caller gets 401 `expired_signature`.

    `run_accounts` is the run's `run_accounts` claim (the ready accounts of its "user"
    items, by id), written only when set. It is not an envelope claim.

    `run_agent_id` is the run's `run_agent_id` claim: the agent the run executes, as
    the invoke resolved it. Written only when set; `run_agent_id_of_request` reads it.

    `run_session_id` is the run's `run_session_id` claim: the session the run belongs
    to. Pass only the value `bind_run_session` returned, or the claim of the run
    credential being renewed. Written only when set; `run_session_id_of_request` reads
    it.

    `run_configuration_digest` is the digest of the saved agent revision the run
    executes. Pass it only from the invoke that read the revision from the database. A
    renewal never copies it: the service checks it once, with the credential the invoke
    signed, before the run starts. Written only when set; `runs_signed_configuration`
    compares it.

    `envelope` is required: every run credential carries its principal, authority and
    run context as claims (`principal`, `restrictions`, `authority`, `run`, `sender`,
    `approved_by`). Its authority must name the token's organization and project.

    Only the gateway credentials routes pass `expires_in`. Every other caller mints a
    token for a browser or a short server-to-server hop, where 15 minutes is the point;
    the gateway credential is held inside a sandbox for the length of a turn, and nothing
    re-mints it there, so its lifetime is a ceiling on how long that turn may reach a
    gateway. The run credential deadline caps that lifetime too.
    """
    validated_grants = _validate_secret_token_grants(grants)
    validated_audience = _validate_secret_token_audience(audience)

    # Grants and audiences pull in opposite directions, so a token never carries both.
    # Without this, "mint a gateway credential" could quietly hand the sandbox the
    # plaintext-vault capability again the day someone copies a grant-bearing mint call.
    if validated_audience and validated_grants:
        raise ValueError("An audience-bound secret token cannot carry grants.")

    if gateway_platform_run and validated_audience != GATEWAY_TOKEN_AUDIENCE:
        raise ValueError("Only a gateway-audience token can mark a platform run.")

    if not isinstance(envelope, RunEnvelope):
        raise ValueError("A secret token needs a run envelope.")
    if str(envelope.authority.project_id) != str(project_id) or str(
        envelope.authority.organization_id
    ) != str(organization_id):
        # The verifier refuses such a token (invalid_token); refuse to mint it.
        raise ValueError("The run envelope names another organization or project.")

    _issued_at = int(datetime.now(timezone.utc).timestamp())
    if run_deadline is None:
        run_deadline = RunDeadline(
            at=_issued_at + env.run_credential.deadline_seconds,
            signing_key_id=_SECRET_TOKEN_KEY_ID,
        )
    elif not isinstance(run_deadline, RunDeadline):
        raise ValueError(
            "A secret token needs a RunDeadline, or None for a first mint."
        )
    _run_deadline_at = run_deadline.at
    if _run_deadline_at <= _issued_at:
        # The verifier already refuses a run credential at its deadline. The signer does
        # not rely on it: whoever reaches it with a deadline that has passed gets no token.
        log.warn(
            "[auth] secret token not signed",
            reason="run_credential_deadline_reached",
            organization_id=str(organization_id),
            project_id=str(project_id),
            user_id=str(user_id),
            principal_kind=envelope.authority.principal.kind.value,
            principal_id=str(envelope.authority.principal.id),
            run_deadline_at=_run_deadline_at,
        )
        raise RunCredentialDeadlineReached(reason="expired_signature")

    try:
        secret_key = _secret_token_keys()[run_deadline.signing_key_id]
        if is_unconfigured_key(secret_key):
            raise InternalServerErrorException()

        # A non-positive override is not a shorter life, it is an already-dead token; fall
        # back rather than mint one nothing can use.
        _lifetime = expires_in if expires_in and expires_in > 0 else _SECRET_EXP
        _exp = min(_issued_at + _lifetime, _run_deadline_at)

        auth_context = {
            "user_id": user_id,
            "user_email": user_email,
            "project_id": project_id,
            # The organization id: step-1 pods read this claim; nothing authorizes on it.
            "workspace_id": organization_id,
            "organization_id": organization_id,
            "organization_name": organization_name,
            "gateway_run_id": gateway_run_id,
            "gateway_tools": gateway_tools,
            "iat": _issued_at,
            "exp": _exp,
            "run_deadline_at": _run_deadline_at,
        }

        # Labels only, never authorization: they name the session and agent a gateway
        # call's usage record belongs to. Absent unless set, like `grants` below.
        if gateway_run_labels:
            auth_context["gateway_run_labels"] = dict(gateway_run_labels)

        # A token with no grants carries no `grants` key at all, rather than a null or
        # empty one, so its payload stays the shape every existing holder was issued.
        if validated_grants:
            auth_context["grants"] = list(validated_grants)

        # Same reasoning for `aud`, and it is also what keeps PyJWT's own audience check
        # out of the way for every token minted before this claim existed.
        if validated_audience:
            auth_context["aud"] = validated_audience

        # Built-in (platform-funded) models accept only a token that carries this mark.
        if gateway_platform_run:
            auth_context["gateway_platform_run"] = True

        if run_accounts:
            auth_context["run_accounts"] = list(run_accounts)

        if run_agent_id is not None:
            auth_context["run_agent_id"] = str(run_agent_id)

        if run_session_id is not None:
            auth_context["run_session_id"] = run_session_id

        if run_configuration_digest is not None:
            auth_context["run_configuration_digest"] = (
                _run_configuration_digest_from_claim(run_configuration_digest)
            )

        auth_context.update(envelope_to_claims(envelope=envelope))

        secret_token = encode(
            payload=auth_context,
            key=secret_key,
            algorithm="HS256",
            headers={"kid": run_deadline.signing_key_id}
            if run_deadline.signing_key_id
            else None,
        )

        return secret_token

    except Exception as exc:  # pylint: disable=bare-except
        raise InternalServerErrorException() from exc


async def _check_organization_policy(request: Request):
    """
    Check organization authentication policy for EE mode.

    This is called after authentication to ensure the user's authentication method
    is allowed by the organization's policy flags.

    Skips policy checks for:
    - Admin endpoints (using ACCESS_TOKEN)
    - Invitation-related routes to allow users to accept invitations
    """
    if hasattr(request.state, "admin") and request.state.admin:
        return

    # Skip policy check for invitation routes
    # Users must be able to accept invitations regardless of org auth policies
    if _INVITATION_POLICY_ROUTE_RE.match(request.url.path):
        return

    # Skip policy checks for org-agnostic endpoints (no explicit org context).
    # This prevents SSO logins from being blocked by the default org policy
    # before the frontend can redirect to the intended SSO org.
    if (
        request.url.path
        in {
            "/api/profile",
            "/api/organizations",
            "/api/instance/telemetry",
            "/api/instance/operations",
            "/instance/operations",
        }
        or request.url.path.startswith("/api/projects")
        or request.url.path.startswith("/api/organizations/")
    ):
        # NOTE: These endpoints are hit during initial login bootstrap before the FE
        # redirects to the intended org (e.g., SSO org). Enforcing org policy here
        # can incorrectly fail against the default org and log the user out.
        return

    organization_id = (
        request.state.organization_id
        if hasattr(request.state, "organization_id")
        else None
    )
    user_id = request.state.user_id if hasattr(request.state, "user_id") else None

    if not organization_id or not user_id:
        return

    # Get identities from session
    try:
        session = await get_session(request)  # type: ignore
        payload = session.get_access_token_payload() if session else {}  # type: ignore
        session_identities = payload.get("session_identities") or []
        user_identities = payload.get("user_identities", [])
    except Exception as exc:
        # A request that signed in with a session must pass the policy, so a session
        # error refuses it. Other credentials carry no session to check.
        if (
            getattr(request.state, "credential_kind", None)
            == RequestCredentialKind.BEARER_SESSION
        ):
            log.warning(
                "[AUTH] Organization policy refused the request, the session could not be read",
                cause=type(exc).__name__,
                user_id=user_id,
                organization_id=organization_id,
                path=request.url.path,
            )
            _refuse(request, RefusalReason.SESSION_UNREADABLE)
            raise UnauthorizedException() from exc
        return

    auth_service = AuthService()
    policy_error = await auth_service.check_organization_access(
        UUID(user_id), UUID(organization_id), session_identities
    )

    if policy_error:
        # Only enforce auth policy errors; skip membership errors (route handlers handle those)
        error_code = policy_error.get("error")
        if error_code in {
            "AUTH_UPGRADE_REQUIRED",
            "AUTH_SSO_DENIED",
            "AUTH_DOMAIN_DENIED",
        }:
            detail = {
                "error": policy_error.get("error"),
                "message": policy_error.get(
                    "message",
                    "Authentication method not allowed for this organization",
                ),
                "required_methods": policy_error.get("required_methods", []),
                "session_identities": session_identities,
                "user_identities": user_identities,
                "sso_providers": policy_error.get("sso_providers", []),
                "current_domain": policy_error.get("current_domain"),
                "allowed_domains": policy_error.get("allowed_domains", []),
            }
            _refuse(request, RefusalReason.POLICY_DENIED)
            raise HTTPException(status_code=403, detail=detail)
        # If NOT_A_MEMBER, skip - let route handlers deal with it
