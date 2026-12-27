import asyncio
import json
import math
import re

import httpx
from starlette.exceptions import HTTPException
from starlette.requests import Request
from starlette.responses import JSONResponse
from supertokens_python import Supertokens
from supertokens_python.framework.fastapi.fastapi_request import FastApiRequest
from supertokens_python.normalised_url_path import NormalisedURLPath
from supertokens_python.recipe.thirdparty.exceptions import ClientTypeNotFoundError

from oss.src.utils.request_text import (
    INVALID_REQUEST_DETAIL,
    has_control_character,
    has_unpaired_surrogate,
    loggable_text,
)
from oss.src.middlewares.prefix import API_PREFIX
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

TOO_LARGE_DETAIL = "This request is too large."
TOO_SLOW_DETAIL = "This request took too long. Please try again."
SERVER_FAULT_DETAIL = "Something went wrong. Please try again."
NOT_FOUND_DETAIL = "Not Found"

# The largest sign-in body a real client sends is a few KiB (an identity token).
MAX_BODY_BYTES = 64 * 1024
# A real client sends its few KiB at once.
BODY_READ_SECONDS = 15

_AUTH_PREFIXES = ("/auth/", "/api/auth/")
_PASSED_KEY = "agenta.supertokens_passed"
_FORM_CONTENT_TYPE = b"application/x-www-form-urlencoded"
# Deeper than any body a client sends. A deeper body is refused.
_MAX_BODY_DEPTH = 16

# The type of each field the sign-in routes read. SuperTokens reads them without a
# check, so a wrong type fails deep in its code.
_FIELD_TYPES: dict[str, type] = {
    "email": str,
    "phoneNumber": str,
    "deviceId": str,
    "preAuthSessionId": str,
    "userInputCode": str,
    "linkCode": str,
    "thirdPartyId": str,
    "clientType": str,
    "token": str,
    "method": str,
    "redirectURIInfo": dict,
    "oAuthTokens": dict,
    "formFields": list,
    "shouldTryLinkingWithSessionUser": bool,
}
_REDIRECT_FIELD_TYPES: dict[str, type] = {
    "redirectURIOnProviderDashboard": str,
    "redirectURIQueryParams": dict,
    "pkceCodeVerifier": str,
}

# The SuperTokens SDK raises a plain Exception with this text when its core answers
# an error status.
_CORE_STATUS = re.compile(
    r"^SuperTokens core threw an error for a \w+ request to path: '[^']*' "
    r"with status code: (\d{3})\b"
)
# The core answers these when it refuses the values of the request. Its other error
# statuses (a wrong core key, a missing license, a fault) are ours.
_CORE_REFUSAL_STATUSES = {"400", "404"}


class SuperTokensPassedMarker:
    """Sits right inside the SuperTokens middleware. A request that arrives here was
    not answered by SuperTokens, so a later failure belongs to the route."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        scope[_PASSED_KEY] = True
        await self.app(scope, receive, send)


class SuperTokensHTTPExceptionMiddleware:
    """SuperTokens serves /auth/* from a middleware, outside FastAPI's exception handlers
    and without request validation. This wraps it and does both jobs.

    Before SuperTokens: a path that SuperTokens would read as a sign-in path although its
    text is another one gets a 404. A body for /auth/* must be a JSON object of at most
    `MAX_BODY_BYTES` and `_MAX_BODY_DEPTH` levels, with the known fields of the right
    type and no control character in a text value (a password may hold one). It must arrive within
    `BODY_READ_SECONDS`. Anything else gets a 400 (413 for the size, 408 for the
    time). A body that is not JSON passes only as a form post.

    After SuperTokens: an HTTPException its API overrides raise (the Turnstile check)
    becomes that answer. Any other failure inside SuperTokens gets a fixed text: 400
    when the failure says the request values were refused, 500 otherwise. The log has
    the cause. A failure of a route behind SuperTokens passes through unchanged.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        served_path = _served_path(scope)
        if _is_sign_in_path(path, served_path):
            if _is_other_spelling(path, served_path):
                _log_refusal(scope, "path_spelling")
                await _answer(404, NOT_FOUND_DETAIL)(scope, receive, send)
                return
            try:
                body, refusal = await asyncio.wait_for(
                    _read_checked_body(scope, receive), BODY_READ_SECONDS
                )
            except asyncio.TimeoutError:
                body, refusal = None, (408, TOO_SLOW_DETAIL, "body_too_slow")
            if refusal is not None:
                _log_refusal(scope, refusal[2])
                await _answer(refusal[0], refusal[1])(scope, receive, send)
                return
            if body is None:
                # The client went away before the body was complete.
                return
            receive = _replay(body, receive)

        response_started = False

        replaced_bad_input = False

        async def send_wrapper(message):
            nonlocal response_started, replaced_bad_input
            if replaced_bad_input:
                return
            if message["type"] == "http.response.start":
                response_started = True
                # The SDK handles BadInputError itself and includes request values
                # in its message. Leave responses from downstream routes alone.
                if message["status"] == 400 and not scope.get(_PASSED_KEY):
                    replaced_bad_input = True
                    _log_refusal(scope, "bad_input")
                    await _answer(400, INVALID_REQUEST_DETAIL)(scope, receive, send)
                    return
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except HTTPException as exc:
            if response_started:
                raise
            response = JSONResponse(
                {"detail": exc.detail},
                status_code=exc.status_code,
                headers=exc.headers,
            )
            await response(scope, receive, send)
        except Exception as exc:
            if response_started or scope.get(_PASSED_KEY):
                raise
            status = _core_status(exc)
            if (
                isinstance(exc, (ClientTypeNotFoundError, httpx.InvalidURL))
                or status in _CORE_REFUSAL_STATUSES
            ):
                # A warning: a wrong setup of the sign-in service looks the same.
                log.warning(
                    "[AUTH] sign-in request refused",
                    reason="refused_by_sign_in_service",
                    method=scope.get("method"),
                    path=_loggable_path(scope),
                    error_type=type(exc).__name__,
                    core_status=status,
                )
                await _answer(400, INVALID_REQUEST_DETAIL)(scope, receive, send)
                return
            log.error(
                "[AUTH] sign-in route failed",
                method=scope.get("method"),
                path=_loggable_path(scope),
                error_type=type(exc).__name__,
                core_status=status,
            )
            await _answer(500, SERVER_FAULT_DETAIL)(scope, receive, send)


def _served_path(scope) -> str | None:
    """The path, without the gateway prefix, under which SuperTokens reads this request,
    or None when it cannot say.

    SuperTokens does not route on `path`: its SDK takes the URL path, cuts the root path
    from its front as plain text and normalises the rest. This runs the first lines of
    `Supertokens.middleware`, so both read the same path."""
    try:
        gateway_path = Supertokens.get_instance().app_info.api_gateway_path
        served_path = gateway_path.append(
            NormalisedURLPath(FastApiRequest(Request(scope)).get_path())
        )
    except Exception:
        # Not initialized (a unit test of this module alone), or not a readable path.
        return None
    return served_path.get_as_string_dangerous().removeprefix(
        gateway_path.get_as_string_dangerous()
    )


def _is_sign_in_path(path: str, served_path: str | None) -> bool:
    return path.startswith(_AUTH_PREFIXES) or (served_path or "").startswith("/auth")


def _is_other_spelling(path: str, served_path: str | None) -> bool:
    """Whether SuperTokens would read a sign-in path that differs from the text of
    `path` in more than slashes at the end. A rule or a log that goes by the text would
    not see a sign-in request."""
    if served_path is None:
        return False
    text = path.rstrip("/")
    return served_path.rstrip("/") not in (text, text.removeprefix(API_PREFIX))


def _answer(status_code: int, detail: str) -> JSONResponse:
    return JSONResponse({"detail": detail}, status_code=status_code)


def _loggable_path(scope) -> str:
    return loggable_text(scope.get("path", ""))


def _log_refusal(scope, reason: str) -> None:
    log.info(
        "[AUTH] sign-in request refused",
        reason=reason,
        method=scope.get("method"),
        path=_loggable_path(scope),
    )


def _core_status(exc: Exception) -> str | None:
    if type(exc) is Exception:
        match = _CORE_STATUS.match(str(exc))
        if match:
            return match.group(1)
    return None


async def _read_checked_body(scope, receive):
    """Read the whole body. Returns `(body, None)`, `(None, (status, detail, reason))`
    when the body must be refused, or `(None, None)` when the client went away."""
    chunks = []
    size = 0
    while True:
        message = await receive()
        if message["type"] != "http.request":
            return None, None
        chunk = message.get("body", b"")
        size += len(chunk)
        if size > MAX_BODY_BYTES:
            return None, (413, TOO_LARGE_DETAIL, "body_too_large")
        chunks.append(chunk)
        if not message.get("more_body", False):
            break

    body = b"".join(chunks)
    reason = _body_refusal_reason(body, is_form=_is_form(scope))
    if reason is not None:
        return None, (400, INVALID_REQUEST_DETAIL, reason)
    return body, None


def _is_form(scope) -> bool:
    for name, value in scope.get("headers", []):
        if name == b"content-type":
            return value.split(b";", 1)[0].strip().lower() == _FORM_CONTENT_TYPE
    return False


def _replay(body: bytes, receive):
    sent = False

    async def replayed_receive():
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        return await receive()

    return replayed_receive


def _body_refusal_reason(body: bytes, is_form: bool) -> str | None:
    if not body.strip():
        return None
    try:
        # The parser SuperTokens uses, so both read the same value.
        value = json.loads(body)
    except RecursionError:
        return "body_too_deep"
    except ValueError:
        if not is_form:
            return "body_not_json"
        try:
            body.decode("utf-8")
        except UnicodeDecodeError:
            return "form_not_text"
        return None

    if not isinstance(value, dict):
        return "body_not_an_object"
    text_reason = _text_refusal_reason(value)
    if text_reason is not None:
        return text_reason
    if not _has_field_types(value, _FIELD_TYPES):
        return "field_of_wrong_type"
    redirect_info = value.get("redirectURIInfo")
    if redirect_info is not None and not _has_field_types(
        redirect_info, _REDIRECT_FIELD_TYPES
    ):
        return "field_of_wrong_type"
    for form_field in value.get("formFields") or []:
        if not isinstance(form_field, dict) or type(form_field.get("id")) is not str:
            return "field_of_wrong_type"
    return None


def _has_field_types(value: dict, field_types: dict[str, type]) -> bool:
    return all(
        value.get(name) is None or type(value[name]) is expected
        for name, expected in field_types.items()
    )


def _text_refusal_reason(value) -> str | None:
    """Walk the body without recursion: every key and text value, to a fixed depth."""
    pending = [(value, 1)]
    while pending:
        item, depth = pending.pop()
        if isinstance(item, str):
            if _is_refused_text(item):
                return "control_character_in_body"
            continue
        if isinstance(item, float) and not math.isfinite(item):
            # `NaN` and `Infinity`: the parser takes them, JSON does not have them.
            return "number_not_finite"
        if not isinstance(item, (dict, list)):
            continue
        if depth > _MAX_BODY_DEPTH:
            return "body_too_deep"
        if isinstance(item, dict):
            if any(_is_refused_text(key) for key in item):
                return "control_character_in_body"
            if item.get("id") == "password" and isinstance(item.get("value"), str):
                # A password may hold a tab or another control character, except null.
                if "\x00" in item["value"] or has_unpaired_surrogate(item["value"]):
                    return "control_character_in_body"
                item = {key: child for key, child in item.items() if key != "value"}
            item = item.values()
        pending.extend((child, depth + 1) for child in item)
    return None


def _is_refused_text(text: str) -> bool:
    return has_control_character(text) or has_unpaired_surrogate(text)
