from urllib.parse import unquote_to_bytes

from starlette.responses import JSONResponse

from oss.src.utils.logging import get_module_logger
from oss.src.utils.request_text import (
    INVALID_REQUEST_DETAIL,
    has_control_character,
    loggable_text,
)

log = get_module_logger(__name__)


class RequestTextGuardMiddleware:
    """Refuse a request whose path or query string cannot be a real address.

    No route takes a control character in its path, and the database refuses a text
    value with a null character in it. A path or query parameter with one would reach a
    lookup and come back as a server error. The request stops here with a 400.
    It sits inside CORS, so a browser can read the answer.

    The path is checked for every control character. The query string is checked for
    the null character only: a search text may hold a tab or a line break.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        reason = _refusal_reason(scope)
        if reason is None:
            await self.app(scope, receive, send)
            return

        log.info(
            "[guard] request refused",
            reason=reason,
            method=scope.get("method"),
            path=loggable_text(scope.get("path", "")),
        )
        response = JSONResponse({"detail": INVALID_REQUEST_DETAIL}, status_code=400)
        await response(scope, receive, send)


def _refusal_reason(scope) -> str | None:
    if has_control_character(scope.get("path", "")):
        return "control_character_in_path"
    # `+` is a space in a query string, never a null byte, so plain percent-decoding
    # finds every encoded null byte.
    if b"\x00" in unquote_to_bytes(scope.get("query_string", b"")):
        return "null_character_in_query"
    return None
