"""One structured access line per API request.

The line names who made the request (user, organization, project, credential kind and
credential id), which route it hit, and the client address. It reads only what the auth
middleware already put on the request state, so it costs no database or network call.
It never logs a credential value, a request body, a query string or an e-mail address.
"""

import re
from datetime import datetime, timezone
from time import perf_counter
from typing import Any, Mapping, Optional

from starlette.datastructures import Headers

from oss.src.core.access.dtos import (
    PrincipalKind,
    RefusalReason,
    RequestCredentialKind,
)
from oss.src.utils.client_ip import client_ip_entry, header_reader, normalize_ip
from oss.src.utils.env import env
from oss.src.utils.logging import get_module_logger, without_private_port_keys

log = get_module_logger(__name__)

# Kubernetes probes call this every few seconds on every pod.
_SKIPPED_PATHS = frozenset({"/health"})

_FORWARDED_FOR_MAX_LENGTH = 256
_USER_AGENT_MAX_LENGTH = 256
_PATH_MAX_LENGTH = 256
_METHOD_MAX_LENGTH = 16
_ADDRESS_MAX_LENGTH = 64
_RUN_ID_MAX_LENGTH = 128

# Any text around an "@" in client text becomes this marker: a quoted string or a word,
# the "@", then the rest of the word. Cautious on purpose: it also takes quoted local
# parts, bracketed or non-ASCII domains and partial addresses.
# The at sign also counts percent-encoded (%40) and in its fullwidth form (U+FF20).
_AT_SIGN = r"(?:@|%40|\uff20)"
_QUOTED_EMAIL_RE = re.compile(r'"[^"]*"' + _AT_SIGN + r"[^ ]*")
_AT_SIGN_RE = re.compile(_AT_SIGN)
# The redaction reads this much of a value, more than any logged length, so an address
# that the logged length cuts is still found whole.
_REDACTION_READ_LENGTH = 8192
_EMAIL_MARKER = "[email]"

_SCHEMES = frozenset({"bearer", "apikey", "secret", "access"})


def client_text(value: Optional[str], max_length: int) -> Optional[str]:
    """A value the client sent, cut to `max_length` and safe to write as `key=value`.

    A copy of a key of the private port becomes `[key]`, so a caller that puts its key
    into a path or a header by mistake does not put it into the log.
    Every space-separated word with an at sign (`@`, `%40` or U+FF20), and a quoted
    string just before one, becomes `[email]`. Characters outside printable ASCII, and
    the backslash, the double quote and `=`, become `\\xNN`, `\\uNNNN` or `\\UNNNNNNNN`
    escapes, so the value cannot add a field or a line. A value with a space is put in
    double quotes."""

    if not value:
        return None
    value = without_private_port_keys(value[:_REDACTION_READ_LENGTH])
    value = _redact_emails(value)
    escaped = "".join(_escape(char) for char in value[:max_length])
    return f'"{escaped}"' if " " in escaped else escaped


def _redact_emails(value: str) -> str:
    value = _QUOTED_EMAIL_RE.sub(_EMAIL_MARKER, value)
    return " ".join(
        _EMAIL_MARKER if _AT_SIGN_RE.search(word) else word for word in value.split(" ")
    )


def _escape(char: str) -> str:
    if " " <= char <= "~" and char not in '\\"=':
        return char
    code = ord(char)
    if code < 0x100:
        return f"\\x{code:02x}"
    return f"\\u{code:04x}" if code < 0x10000 else f"\\U{code:08x}"


def ip_or_invalid(value: Optional[str]) -> Optional[str]:
    """The address in its normal form, or "invalid" when the value is not an address
    (a scoped IPv6 address included)."""

    if value is None:
        return None
    return normalize_ip(value) or "invalid"


def auth_scheme(
    *, authorization: Optional[str], credentials: Optional[str], cookie: Optional[str]
) -> str:
    """The scheme the request presented, whether or not it was accepted."""

    presented = credentials or authorization
    if presented:
        scheme = presented.split(" ", 1)[0].lower() if " " in presented else ""
        return scheme if scheme in _SCHEMES else "legacy_apikey"
    if cookie and "sAccessToken=" in cookie:
        return "cookie"
    return "none"


def credential_fields(state: Mapping[str, Any]):
    """(credential kind, credential id) from the request state that auth and the embed
    routes write after they accept a credential."""

    # `AGENTA_AUTH_KEY` on the public port. `admin` names only the admin key.
    if state.get("admin"):
        return "auth_key", None

    kind = state.get("credential_kind")
    # The two keys of the private port.
    if kind == RequestCredentialKind.ADMIN:
        return "admin", None
    if kind == RequestCredentialKind.MAINTENANCE:
        return "maintenance", None
    if kind == RequestCredentialKind.BEARER_SESSION:
        return "session", state.get("session_handle")
    if kind == RequestCredentialKind.API_KEY:
        principal = state.get("principal")
        if getattr(principal, "kind", None) == PrincipalKind.SERVICE_ACCOUNT:
            return "service_key", state.get("api_key_id")
        return "api_key", state.get("api_key_id")
    if kind == RequestCredentialKind.RUN_CREDENTIAL:
        # The run id of the verified envelope; a renewed credential has no gateway run
        # id but keeps its envelope. The caller chose the run id, so it is client text.
        context = getattr(state.get("run_envelope"), "context", None)
        run_id = getattr(context, "run_id", None) or state.get("gateway_run_id")
        return "run_credential", client_text(
            _string_or_none(run_id), _RUN_ID_MAX_LENGTH
        )

    # A verified session whose membership or organization check did not set a kind.
    if state.get("session_handle"):
        return "session", state.get("session_handle")
    # Written by the embed routes once they accept the visitor key: a hash prefix.
    if state.get("embed_visitor_id"):
        return "embed_visitor", state.get("embed_visitor_id")

    return "none", None


def _route_template(scope: Mapping[str, Any]) -> Optional[str]:
    route = scope.get("route")
    if route is None:
        return None
    # A route of an included router holds its path without the router's prefix. FastAPI
    # keeps the full template in its own scope entry.
    context = (scope.get("fastapi") or {}).get("effective_route_context")
    full_path = getattr(context, "path_format", None) or getattr(context, "path", None)
    if isinstance(full_path, str) and full_path:
        return full_path
    return getattr(route, "path_format", None) or getattr(route, "path", None)


def _string_or_none(value: Any) -> Optional[str]:
    return None if value is None else str(value)


def access_fields(
    *,
    scope: Mapping[str, Any],
    status: Optional[int],
    started_at: datetime,
    duration_ms: float,
) -> dict:
    get_header = header_reader(Headers(scope=scope))
    state = scope.get("state") or {}
    path = scope.get("path", "")
    peer = (scope.get("client") or (None,))[0]
    forwarded_for = get_header("x-forwarded-for")
    # Without AGENTA_ACCESS_TRUSTED_PROXY_HOPS no forwarding header is trusted here, so
    # the client address is the socket peer.
    entry = (
        client_ip_entry(get_header) if env.agenta.access.trusted_proxy_hops else None
    )
    # Set by the auth middleware once every check, the organization policy included,
    # passed. Before that, the organization and project are only what was asked for.
    granted = bool(state.get("access_granted"))
    refusal_reason = state.get("refusal_reason")

    credential_kind, credential_id = credential_fields(state)
    principal = state.get("principal")

    route = _route_template(scope)

    return {
        "started_at": started_at.isoformat(),
        "method": client_text(scope.get("method"), _METHOD_MAX_LENGTH),
        "route": route,
        # Only when no route matched (the SuperTokens /auth routes, unknown paths). The
        # ASGI path never holds the query string.
        "path": None if route else client_text(path, _PATH_MAX_LENGTH),
        "status": status,
        "duration_ms": round(duration_ms, 1),
        # On a refusal after the session check, the verified user, and no organization
        # or project: those are set only once access is granted.
        "user_id": _string_or_none(
            state.get("user_id") or state.get("verified_user_id")
        ),
        "organization_id": _string_or_none(state.get("organization_id"))
        if granted
        else None,
        # A channel route has no auth middleware grant; it names the project its
        # connection was verified in.
        "project_id": _string_or_none(state.get("project_id"))
        if granted and state.get("project_id")
        else _string_or_none(state.get("channel_project_id")),
        "channel_connection_id": _string_or_none(state.get("channel_connection_id")),
        # A code from a fixed list; anything else is dropped.
        "refusal_reason": refusal_reason.value
        if isinstance(refusal_reason, RefusalReason)
        else None,
        # The port the request arrived on: "public" or "private". Set by the listener
        # dispatch from the local port of the connection.
        "listener_kind": state.get("listener_kind"),
        "credential_kind": credential_kind,
        "credential_id": _string_or_none(credential_id),
        "principal_kind": _string_or_none(
            getattr(getattr(principal, "kind", None), "value", None)
        ),
        "principal_id": _string_or_none(getattr(principal, "id", None)),
        "auth_scheme": auth_scheme(
            authorization=get_header("authorization"),
            credentials=get_header("x-ag-credentials"),
            cookie=get_header("cookie"),
        ),
        # The sign-in rule when AGENTA_ACCESS_TRUSTED_PROXY_HOPS is set; else, or when the
        # request names no client, the socket peer.
        "client_ip": client_text(
            ip_or_invalid(entry if entry is not None else peer), _ADDRESS_MAX_LENGTH
        ),
        # The socket peer. A caller that reaches the API without a proxy chooses
        # client_ip through X-Forwarded-For, but not this.
        "peer_ip": client_text(ip_or_invalid(peer), _ADDRESS_MAX_LENGTH),
        "forwarded_for": client_text(forwarded_for, _FORWARDED_FOR_MAX_LENGTH),
        "user_agent": client_text(get_header("user-agent"), _USER_AGENT_MAX_LENGTH),
    }


class AccessLogMiddleware:
    """Writes the access line when the response is complete.

    It must run inside `ApiPrefixStripMiddleware`, which copies the scope: the router
    writes the matched route into the scope this middleware holds, and the auth
    middleware writes the request state into it.

    `skipped_paths` get no line. The private port passes an empty set: every request
    there gets a line."""

    def __init__(self, app, skipped_paths: frozenset = _SKIPPED_PATHS):
        self.app = app
        self.skipped_paths = skipped_paths

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("path") in self.skipped_paths:
            await self.app(scope, receive, send)
            return

        started_at = datetime.now(timezone.utc)
        started = perf_counter()
        status: Optional[int] = None

        async def send_and_record(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, send_and_record)
        except Exception:
            status = status or 500
            raise
        finally:
            try:
                log.info(
                    "[access]",
                    **access_fields(
                        scope=scope,
                        status=status,
                        started_at=started_at,
                        duration_ms=(perf_counter() - started) * 1000,
                    ),
                )
            except Exception:  # pylint: disable=broad-exception-caught
                log.warning("[access] could not write the access line", exc_info=True)
