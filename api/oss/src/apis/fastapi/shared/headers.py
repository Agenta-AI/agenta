"""A route class that masks stored header values in every JSON response of a router."""

import orjson
from fastapi import Request
from fastapi.routing import APIRoute
from starlette.responses import Response

from oss.src.core.secrets.headers import mask_header_values
from oss.src.middlewares.auth import SECRET_RESOLVE_GRANT, request_has_grant


_HEADERS_KEY = b'"headers"'


def mask_response_headers(request: Request, response: Response) -> Response:
    """The response with every stored header value masked, unless the caller is the
    platform runtime (the ``secret-resolve`` grant), which needs the values to run."""
    if request_has_grant(request, SECRET_RESOLVE_GRANT):
        return response
    if not (response.media_type or "").startswith("application/json"):
        return response
    body = getattr(response, "body", None)
    if not isinstance(body, (bytes, bytearray)) or _HEADERS_KEY not in body:
        return response
    try:
        content = orjson.loads(body)
    except orjson.JSONDecodeError:
        return response
    masked = mask_header_values(content)
    if masked is content:
        return response
    response.body = orjson.dumps(masked)
    response.headers["content-length"] = str(len(response.body))
    return response


class HeaderMaskingRoute(APIRoute):
    """Every route of the router returns stored header values masked.

    Scoped by the router rather than by each handler, so a route added later cannot
    forget it. The service layer is not changed: in-process readers (the gateway relay,
    the webhook worker, the invoke path) still read the stored values.
    """

    def get_route_handler(self):
        original = super().get_route_handler()

        async def handler(request: Request) -> Response:
            return mask_response_headers(request, await original(request))

        return handler
