from typing import Any, Callable, Optional, Dict
from os import getenv
from json import dumps
from uuid import UUID

import httpx

from starlette.types import ASGIApp
from starlette.middleware.base import BaseHTTPMiddleware
from fastapi import Request
from fastapi.responses import JSONResponse

from agenta.sdk.utils.logging import get_module_logger
from agenta.sdk.utils.exceptions import display_exception
from agenta.sdk.utils.cache import TTLLRUCache
from agenta.sdk.utils.constants import TRUTHY
from agenta.sdk.agents.accounts import read_user_items
from agenta.sdk.contexts.routing import RoutingContext, routing_context_manager
from agenta.sdk.middlewares.routing.otel import header_session_id

import agenta as ag


log = get_module_logger(__name__)

AGENTA_RUNTIME_PREFIX = getenv("AGENTA_RUNTIME_PREFIX", "")

# The platform runtime's proof of what it is, for the credential exchange below.
_RUNTIME_KEY_HEADER = "X-Agenta-Runtime-Key"


def _runtime_key_from_environment() -> str:
    runtime_key = (getenv("AGENTA_SERVICES_INTERNAL_KEY") or "").strip()

    # The placeholder is public repository content, so it counts as no key at all.
    return "" if runtime_key == "replace-me" else runtime_key


_RUNTIME_KEY = _runtime_key_from_environment()

# Said once, at the point of use, because the failure it causes names something else
# entirely: a run whose connection holds a write-only secret gets the redacted shape and
# reports "provide the provider key in this run's environment", which is true for a
# standalone run and misleading here. An operator reading that has no way to reach this
# cause without being told.
_RUNTIME_KEY_WARNED = False


def _warn_once_about_the_missing_runtime_key() -> None:
    global _RUNTIME_KEY_WARNED

    if _RUNTIME_KEY_WARNED:
        return

    _RUNTIME_KEY_WARNED = True
    log.warning(
        "agenta: no platform runtime key configured "
        "(AGENTA_SERVICES_INTERNAL_KEY is unset or uses the placeholder). "
        "Runs against connections whose secret is write-only will fail to read it. "
        "Set AGENTA_SERVICES_INTERNAL_KEY to the same value on the API and this service."
    )


_AUTH_ENABLED = (
    getenv("AGENTA_SERVICES_MIDDLEWARE_AUTH_ENABLED")
    or getenv("AGENTA_SERVICE_MIDDLEWARE_AUTH_ENABLED")
    or "true"
).lower() in TRUTHY

_CACHE_ENABLED = (
    getenv("AGENTA_SERVICES_MIDDLEWARE_CACHING_ENABLED")
    or getenv("AGENTA_SERVICE_MIDDLEWARE_CACHE_ENABLED")
    or "true"
).lower() in TRUTHY

# The exchange answer is cached as in M1 (the middleware TTL, 60 s by default): it saves
# one API call per services request. A run started with a cached credential after its
# principal lost access is refused at its first checked call with a clear 403
# `access_denied` (the agent connection resolution maps the API's refusal).

_ALWAYS_ALLOW_LIST = [
    "/health",
    f"{AGENTA_RUNTIME_PREFIX}/health",
]

_cache = TTLLRUCache()

# True once `AuthMiddleware` handles a request, so this process serves HTTP. Then every
# code run must come through `AuthMiddleware` and carry its permission checker. A
# process that only runs workflows locally (the SDK in a user's script) never sets it.
# `import agenta` builds a default app, so building an app is not the signal.
_SERVES_REQUESTS = False


_INVALID_CREDENTIALS = (
    "Invalid credentials. Please check your credentials or login again."
)
_INVALID_REQUEST = "This request is not valid."
_CHECK_FAILED = "Could not verify credentials. Please try again later."

# The API answers these when it refuses a value the caller sent with the check (for
# example a project id that is not an id).
_REFUSED_VALUE_STATUSES = (400, 422)


def _is_sendable(value: Optional[str]) -> bool:
    """Whether a credential can go into a request header: printable ASCII with no
    space at either end. Every credential the API issues is. Any other text is not
    one of them."""
    return value is None or (
        value.isascii() and value.isprintable() and value == value.strip()
    )


def _access_token_cookie(
    request: Request, authorization: Optional[str]
) -> Optional[str]:
    """The session cookie to forward. The API reads it only when there is no
    authorization header, so one that cannot be sent does not block a valid header."""
    access_token = request.cookies.get("sAccessToken", None)
    if authorization and not _is_sendable(access_token):
        return None
    return access_token


class DenyResponse(JSONResponse):
    def __init__(
        self,
        status_code: int = 401,
        detail: str = "Unauthorized",
        headers: Optional[Dict[str, str]] = None,
    ) -> None:
        super().__init__(
            status_code=status_code,
            content={"detail": detail},
            headers=headers,
        )


class DenyException(Exception):
    def __init__(
        self,
        status_code: int = 401,
        content: str = "Unauthorized",
        headers: Optional[Dict[str, str]] = None,
    ) -> None:
        super().__init__()

        self.status_code = status_code
        self.content = content
        self.headers = headers


def _structured_denial(response) -> Optional[Dict[str, Any]]:
    """The API's agent-visible refusal (`{"code": "access_denied", ...}`), when the
    exchange answered with one, so the caller learns why (for example `not_member`)."""

    try:
        body = response.json()
    except ValueError:
        return None
    detail = body.get("detail") if isinstance(body, dict) else None
    if isinstance(detail, dict) and detail.get("code"):
        return detail
    return None


def _is_turn(request: Request) -> bool:
    """Whether the request is a turn (`POST .../invoke`)."""
    url = getattr(request, "url", None)
    return getattr(request, "method", None) == "POST" and str(
        getattr(url, "path", "")
    ).endswith("/invoke")


async def _turn_body(request: Request) -> Optional[Dict[str, Any]]:
    """The JSON object body of a turn, or None. Parsed whatever the content type says,
    as the invoke route accepts it: a body that is not JSON fails the turn anyway."""
    if not _is_turn(request):
        return None
    try:
        body = await request.json()
    except Exception:  # pylint: disable=broad-except
        return None
    return body if isinstance(body, dict) else None


async def _run_accounts_params(request: Request) -> Dict[str, Any]:
    """The agent and the "user" item keys of the configuration a turn runs, read from the
    request body (`data.parameters`, and the agent from `references`). Empty when the
    body is not a turn, or names no agent and has no "user" items."""
    body = await _turn_body(request)
    if body is None:
        return {}
    data = body.get("data")
    parameters = data.get("parameters") if isinstance(data, dict) else None
    items = read_user_items(parameters if isinstance(parameters, dict) else None)
    references = body.get("references")
    workflow_id = None
    if isinstance(references, dict):
        # The artifact keys the API reads for a run's agent, in its order.
        for family in ("workflow", "application"):
            reference = references.get(family)
            raw = reference.get("id") if isinstance(reference, dict) else None
            try:
                workflow_id = str(UUID(str(raw))) if raw else None
            except ValueError:
                workflow_id = None
            if workflow_id:
                break
    # The agent goes on every turn: the API resolves it for the credential's
    # `run_agent_id` claim (the home drive) and its account choices. Without a saved
    # agent there are no account choices; defaults and sign-ins still resolve, so the
    # keys go either way.
    params: Dict[str, Any] = {}
    if items:
        params["item_keys"] = [item.item_key for item in items]
    if workflow_id:
        params["workflow_id"] = workflow_id
    return params


async def _run_session_params(request: Request) -> Dict[str, Any]:
    """The session of a turn (`.../invoke`), for the credential's `run_session_id`
    claim, chosen as the invoke prelude chooses it (`apply_invoke_prelude`): the body's
    `session_id` when it is set, else `header_session_id`. Empty when the request is
    not a turn or names no session: the credential then names no session, also when
    the running normalizer mints one for the turn later."""
    if not _is_turn(request):
        return {}
    body = await _turn_body(request)
    body_session_id = body.get("session_id") if body is not None else None
    if body_session_id is not None:
        session_id = body_session_id if isinstance(body_session_id, str) else None
    else:
        session_id = header_session_id(request)
    return {"session_id": session_id} if session_id else {}


async def get_credentials(
    request: Request,
    host: str,
    scope_type: Optional[str] = None,
    scope_id: Optional[str] = None,
) -> Optional[str]:
    """
    Shared credential verification logic.

    Args:
        request: The HTTP request
        host: The agenta host URL
        scope_type: Optional scope type for permission check
        scope_id: Optional scope ID for permission check

    Returns:
        The credentials string if verified, None otherwise

    Raises:
        DenyException: If authentication/authorization fails
    """
    try:
        if not _AUTH_ENABLED:
            return request.headers.get("authorization", None)

        # HEADERS
        authorization = request.headers.get("authorization", None)
        headers = {"Authorization": authorization} if authorization else None

        # This service exchanges the END USER's credential on their behalf, so the token
        # it sends says nothing about who is asking. The platform's own secret is what
        # says "this is the runtime starting a run", and it is what lets the returned
        # credential read write-only secret values. Sent only on this internal hop, never
        # logged, never handed to the runner or into a sandbox. A deployment that does not
        # set it simply gets a credential without that ability.
        runtime_key = _RUNTIME_KEY
        if runtime_key:
            headers = {**(headers or {}), _RUNTIME_KEY_HEADER: runtime_key}
        else:
            _warn_once_about_the_missing_runtime_key()

        # COOKIES
        access_token = _access_token_cookie(request, authorization)
        cookies = {"sAccessToken": access_token} if access_token else None

        if not _is_sendable(authorization) or not _is_sendable(access_token):
            log.info(
                "Credential check: credential refused",
                reason="credential_not_sendable",
            )
            raise DenyException(status_code=401, content=_INVALID_CREDENTIALS)

        # PARAMS
        params = {}
        ## PROJECT_ID
        project_id = (
            # CLEANEST
            request.state.otel["baggage"].get("project_id")
            # ALTERNATIVE
            or request.query_params.get("project_id")
        )

        if project_id:
            params["project_id"] = project_id
        ## SCOPE
        if scope_type and scope_id:
            params["scope_type"] = scope_type
            params["scope_id"] = scope_id
        ## ACCOUNTS: the "user" items of the configuration this turn runs, so the
        ## credential carries the run person's accounts for them (no keys, no read).
        params.update(await _run_accounts_params(request))
        ## SESSION: the turn's session, which the credential names when the API
        ## allows it (its `run_session_id` claim).
        params.update(await _run_session_params(request))
        ## ACTION
        params["action"] = "run_service"
        ## RESOURCE
        params["resource_type"] = "service"

        _hash = dumps(
            {
                "headers": headers,
                "cookies": cookies,
                "params": params,
            },
            sort_keys=True,
        )

        # A turn with "user" items is never answered from the cache: its credential
        # carries the person's accounts as they are now, so an account set up a moment
        # ago is in the next turn.
        cacheable = _CACHE_ENABLED and "item_keys" not in params

        if cacheable:
            credentials = _cache.get(_hash)

            if credentials:
                return credentials

        try:
            async with httpx.AsyncClient() as client:
                try:
                    response = await client.get(
                        f"{host}/api/access/permissions/check",
                        headers=headers,
                        cookies=cookies,
                        params=params,
                        timeout=30.0,
                    )
                except httpx.InvalidURL as exc:
                    # The values of this request do not fit into a request to the
                    # API (for example a session id of many kilobytes).
                    raise DenyException(
                        status_code=400, content=_INVALID_REQUEST
                    ) from exc
                except httpx.TimeoutException as exc:
                    raise DenyException(status_code=504, content=_CHECK_FAILED) from exc
                except httpx.NetworkError as exc:
                    raise DenyException(status_code=503, content=_CHECK_FAILED) from exc
                except httpx.HTTPError as exc:
                    raise DenyException(status_code=502, content=_CHECK_FAILED) from exc

                if response.status_code == 401:
                    raise DenyException(status_code=401, content=_INVALID_CREDENTIALS)
                elif response.status_code in _REFUSED_VALUE_STATUSES:
                    log.warning(
                        "Credential check: the API refused the request values",
                        status_code=response.status_code,
                    )
                    raise DenyException(status_code=400, content=_INVALID_REQUEST)
                elif response.status_code == 403:
                    raise DenyException(
                        status_code=403,
                        content=_structured_denial(response)
                        or "Permission denied. Please check your permissions or contact your administrator.",
                    )
                elif response.status_code == 429:
                    resp_headers = {
                        key: value
                        for key, value in {
                            "Retry-After": response.headers.get("retry-after"),
                            "X-RateLimit-Limit": response.headers.get(
                                "x-ratelimit-limit"
                            ),
                            "X-RateLimit-Remaining": response.headers.get(
                                "x-ratelimit-remaining"
                            ),
                        }.items()
                        if value is not None
                    }
                    raise DenyException(
                        status_code=429,
                        content="API Rate limit exceeded. Please try again later or upgrade your plan.",
                        headers=resp_headers or None,
                    )
                elif response.status_code != 200:
                    log.error(
                        "Credential check: unexpected answer from the API",
                        status_code=response.status_code,
                    )
                    raise DenyException(
                        status_code=500,
                        content=_CHECK_FAILED,
                    )

                try:
                    auth = response.json()
                except ValueError as exc:
                    raise DenyException(
                        status_code=500,
                        content=_CHECK_FAILED,
                    ) from exc

                if not isinstance(auth, dict):
                    raise DenyException(
                        status_code=500,
                        content=_CHECK_FAILED,
                    )

                effect = auth.get("effect")
                if effect != "allow":
                    raise DenyException(
                        status_code=403,
                        content="Permission denied. Please check your permissions or contact your administrator.",
                    )

                credentials = auth.get("credentials")

                if cacheable:
                    _cache.put(_hash, credentials)

                return credentials

        except DenyException as deny:
            raise deny
        except Exception as exc:
            raise DenyException(
                status_code=500,
                content=_CHECK_FAILED,
            ) from exc

    except DenyException as deny:
        raise deny
    except Exception as exc:
        raise DenyException(
            status_code=500,
            content=_CHECK_FAILED,
        ) from exc


async def check_permission(
    request: Request,
    host: str,
    *,
    action: str,
    scope_type: Optional[str] = None,
    scope_id: Optional[str] = None,
    resource_type: str = "service",
) -> bool:
    """Check whether the caller holds *action* against the API permission endpoint.

    Fails closed (returns False) on any denial, unexpected status, malformed body,
    or network error whenever auth is enabled.
    """
    if not _AUTH_ENABLED:
        return True

    try:
        authorization = request.headers.get("authorization", None)
        headers = {"Authorization": authorization} if authorization else None

        access_token = _access_token_cookie(request, authorization)
        cookies = {"sAccessToken": access_token} if access_token else None

        params: Dict[str, Any] = {}
        otel_state = getattr(request.state, "otel", None)
        baggage = otel_state.get("baggage") if isinstance(otel_state, dict) else None
        project_id = (
            baggage.get("project_id") if isinstance(baggage, dict) else None
        ) or request.query_params.get("project_id")

        if project_id:
            params["project_id"] = project_id
        if scope_type and scope_id:
            params["scope_type"] = scope_type
            params["scope_id"] = scope_id
        params["action"] = action
        params["resource_type"] = resource_type
        params["without_grants"] = "true"

        # No cache: a role change must take effect on the next code run.
        async with httpx.AsyncClient() as client:
            response = await client.get(
                f"{host}/api/access/permissions/check",
                headers=headers,
                cookies=cookies,
                params=params,
                timeout=30.0,
            )

        if response.status_code != 200:
            return False

        auth = response.json()
        return isinstance(auth, dict) and auth.get("effect") == "allow"
    except Exception as exc:  # pylint: disable=broad-except
        log.warning(
            "Permission check failed closed",
            action=action,
            error_type=type(exc).__name__,
        )
        return False


def _strip_service_prefix(path: str) -> str:
    """Strip /services/<name>/ prefix from path for URL matching."""
    if not path.startswith("/services/"):
        return path

    parts = path.split("/", 3)
    if len(parts) < 4:
        return "/"

    service_name = parts[2]
    remainder = parts[3]

    if not service_name or not remainder or remainder.startswith("/"):
        return path

    return f"/{remainder}"


class AuthMiddleware(BaseHTTPMiddleware):
    """Auth middleware for routing context (workflow services)."""

    def __init__(self, app: ASGIApp, **options):
        super().__init__(app)

        self.host = ag.DEFAULT_AGENTA_SINGLETON_INSTANCE.host
        self.scope_type = ag.DEFAULT_AGENTA_SINGLETON_INSTANCE.scope_type
        self.scope_id = ag.DEFAULT_AGENTA_SINGLETON_INSTANCE.scope_id

    async def dispatch(self, request: Request, call_next: Callable):
        global _SERVES_REQUESTS
        _SERVES_REQUESTS = True

        try:
            if _strip_service_prefix(request.url.path) in _ALWAYS_ALLOW_LIST:
                request.state.auth = {}
                return await call_next(request)

            credentials = await get_credentials(
                request,
                self.host,
                self.scope_type,
                self.scope_id,
            )

            async def _check_permission(action: str) -> bool:
                return await check_permission(
                    request,
                    self.host,
                    action=action,
                    scope_type=self.scope_type,
                    scope_id=self.scope_id,
                )

            request.state.auth = {"credentials": credentials}

            routing_ctx = RoutingContext.get().model_copy(
                update={"check_permission": _check_permission}
            )
            with routing_context_manager(routing_ctx):
                return await call_next(request)

        except DenyException as deny:
            log.warning(
                "Auth request denied",
                status_code=deny.status_code,
                error_type=type(deny.__cause__ or deny).__name__,
            )

            return DenyResponse(
                status_code=deny.status_code,
                detail=deny.content,
                headers=deny.headers,
            )

        except Exception:  # pylint: disable=bare-except
            display_exception("Auth Middleware Exception")

            return DenyResponse(
                status_code=500,
                detail="Auth: Unexpected Error.",
            )
