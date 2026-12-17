"""The private port: where the API serves its admin and maintenance routes.

The API process listens on two ports. The public port serves the public app. The
private port serves the private app, which holds two classes of routes:

- admin routes, which a platform operator calls (accounts, billing);
- maintenance routes, which only the scheduled jobs call.

Each class has its own key and its own route table. The key of a request picks the
route table before any route is matched, so a key only reaches the routes of its own
class. A request without a valid key gets the 404 of a path that no route claims.

Every request to the private app gets an access line, served or refused.
`AGENTA_LOGGING_ACCESS_ENABLED` does not turn that line off.
"""

import hmac
from typing import Any, Optional

from fastapi import Depends, FastAPI, HTTPException, Request
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from oss.src.core.access.dtos import RefusalReason, RequestCredentialKind
from oss.src.middlewares.access_log import AccessLogMiddleware, client_text
from oss.src.middlewares.prefix import API_PREFIX, ApiPrefixStripMiddleware
from oss.src.utils.env import env, is_unconfigured_key
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

LISTENER_PUBLIC = "public"
LISTENER_PRIVATE = "private"

_ACCESS_SCHEME = b"Access "
_PRIVATE_PATH = "/admin/"


def _without_api_prefix(path: str) -> str:
    # Hops disagree about the `/api` prefix, and a dev server with `--root-path /api`
    # behind a proxy sends it twice. `ApiPrefixStripMiddleware` strips it the same way.
    while path.startswith(API_PREFIX + "/"):
        path = path[len(API_PREFIX) :]
    return path


def log_refused_admin_call(*, path: str, method: str, reason: str) -> None:
    """Log a refused admin or maintenance call. `reason` is a fixed literal; the event
    never carries the credential."""

    # The path comes from the request: `client_text` reads at most 256 characters of
    # it and writes them so that they cannot add a field or a line.
    log.info(
        "[auth] admin call refused",
        path=client_text(path, 256),
        method=client_text(method, 16),
        reason=reason,
    )


def private_port_key_kind(scope: Scope) -> Optional[RequestCredentialKind]:
    """Which key of the private port the request carries, or `None`.

    The request must carry exactly one `Authorization: Access <key>` header."""

    values = [
        value for name, value in scope.get("headers", ()) if name == b"authorization"
    ]
    if len(values) != 1 or not values[0].startswith(_ACCESS_SCHEME):
        return None
    presented = values[0][len(_ACCESS_SCHEME) :]

    # Every configured key is compared, so the time does not show which one matched.
    kind = None
    for candidate, key in (
        (RequestCredentialKind.ADMIN, env.agenta.admin_key),
        (RequestCredentialKind.MAINTENANCE, env.agenta.maintenance_key),
    ):
        if is_unconfigured_key(key):
            continue
        if hmac.compare_digest(presented, key.encode("utf-8")):
            kind = candidate
    return kind


def _require_key(request: Request, kind: RequestCredentialKind) -> None:
    if getattr(request.state, "credential_kind", None) is not kind:
        log_refused_admin_call(
            path=request.url.path,
            method=request.method,
            reason="private_port_key_class_mismatch",
        )
        request.state.refusal_reason = RefusalReason.INVALID_CREDENTIAL
        raise HTTPException(status_code=404, detail="Not Found")


async def require_admin_key(request: Request) -> None:
    """Class dependency of every admin route: only the admin key opens it."""
    _require_key(request, RequestCredentialKind.ADMIN)


async def require_maintenance_key(request: Request) -> None:
    """Class dependency of every maintenance route: only the maintenance key opens it."""
    _require_key(request, RequestCredentialKind.MAINTENANCE)


def _route_table() -> FastAPI:
    """The routes of one class. It has no API description, no CORS and no session
    handling; its only callers are an operator's HTTP client and the scheduled jobs."""

    table = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
    table.router.redirect_slashes = False
    not_found = table.router.default

    async def log_and_answer_not_found(scope: Scope, receive: Receive, send: Send):
        # A valid key asked for a path that its class does not have: a route of the
        # other class, or no route at all.
        if scope["type"] == "http":
            log_refused_admin_call(
                path=scope.get("path", ""),
                method=scope.get("method", ""),
                reason="private_port_route_unknown",
            )
        await not_found(scope, receive, send)

    table.router.default = log_and_answer_not_found
    # Inside the prefix strip, which copies the scope: the router writes the matched
    # route into the scope that the access line reads.
    table.add_middleware(AccessLogMiddleware, skipped_paths=frozenset())
    # Normalizes the path as the public app does. A caller on the public port of a
    # test stack sends the `/api` prefix.
    table.add_middleware(ApiPrefixStripMiddleware, routes=lambda: table.routes)
    return table


async def _answer_not_found(scope: Scope, receive: Receive, send: Send) -> None:
    # The same bytes as the 404 of a path that no route claims.
    response = JSONResponse(status_code=404, content={"detail": "Not Found"})
    await response(scope, receive, send)


class PrivateApp:
    """The app behind the private port: the key check, then the route table of the
    key's class.

    The key is checked before a route is matched and before the body is read. An
    invalid key gets the standard 404.
    """

    def __init__(self) -> None:
        self.admin_routes = _route_table()
        self.maintenance_routes = _route_table()
        self._refuse = AccessLogMiddleware(_answer_not_found, skipped_paths=frozenset())

    def mount_admin_routes(self, domain_router: Any, prefix: str) -> None:
        """Mount `domain_router.admin_router`, so the router name and the class agree."""
        self.admin_routes.include_router(
            domain_router.admin_router,
            prefix=prefix,
            dependencies=[Depends(require_admin_key)],
        )

    def mount_maintenance_routes(self, domain_router: Any, prefix: str) -> None:
        """Mount `domain_router.maintenance_router`, so the router name and the class
        agree."""
        self.maintenance_routes.include_router(
            domain_router.maintenance_router,
            prefix=prefix,
            dependencies=[Depends(require_maintenance_key)],
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            # No WebSocket route and no lifespan of its own.
            if scope["type"] == "websocket":
                log_refused_admin_call(
                    path=scope.get("path", ""),
                    method="WEBSOCKET",
                    reason="private_port_websocket",
                )
                await send({"type": "websocket.close", "code": 1008})
            return

        state = scope.setdefault("state", {})
        kind = private_port_key_kind(scope)
        if kind is None:
            log_refused_admin_call(
                path=scope.get("path", ""),
                method=scope.get("method", ""),
                reason="private_port_key_invalid",
            )
            state["refusal_reason"] = RefusalReason.INVALID_CREDENTIAL
            await self._refuse(scope, receive, send)
            return

        state["credential_kind"] = kind
        table = (
            self.admin_routes
            if kind is RequestCredentialKind.ADMIN
            else self.maintenance_routes
        )
        await table(scope, receive, send)


class ListenerDispatchMiddleware:
    """The outermost layer of the API process: it picks the app by the local port.

    A connection on the private port goes to the private app. Everything else goes to
    the public app: the public port, a scope without a server address (the lifespan
    scope) and any other port.

    With `AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED` (test stacks only), a
    request on the public port for an admin path that carries a key of the private
    port also goes to the private app. Any other request there stays with the public
    app, so callers that still send `AGENTA_AUTH_KEY` keep working.
    """

    def __init__(self, app: ASGIApp, private_app: ASGIApp):
        self.app = app
        self.private_app = private_app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return

        server = scope.get("server")
        private = bool(server) and server[1] == env.agenta.api.private_port
        scope.setdefault("state", {})["listener_kind"] = (
            LISTENER_PRIVATE if private else LISTENER_PUBLIC
        )

        if private or self._private_route_on_public_port(scope):
            await self.private_app(scope, receive, send)
        else:
            await self.app(scope, receive, send)

    @staticmethod
    def _private_route_on_public_port(scope: Scope) -> bool:
        return (
            env.agenta.api.private_routes_on_public_port_enabled
            and scope["type"] == "http"
            and _without_api_prefix(scope.get("path", "")).startswith(_PRIVATE_PATH)
            and private_port_key_kind(scope) is not None
        )
