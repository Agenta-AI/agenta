from typing import Optional

import httpx


# Answers about the caller's own request, whose text helps the caller fix it.
_CALLER_STATUSES = frozenset({400, 404, 409, 422})


def composio_error_detail(e: httpx.HTTPError) -> str:
    """Best-effort human-readable detail from a Composio HTTP error.

    Composio returns ``{"error": {"message": ...}}`` on 4xx; surface that so the
    real cause (e.g. mutually-exclusive fields) reaches the client instead of a
    bare ``400 Bad Request``.
    """
    response = getattr(e, "response", None)
    if response is not None and response.status_code not in _CALLER_STATUSES:
        # Not about the caller's request (credentials, plan, rate limits, outages): the
        # text is about the deployment's provider account, so the caller gets a fixed one.
        return "The integration provider could not serve this request."
    if response is not None:
        try:
            body = response.json()
            err = body.get("error") if isinstance(body, dict) else None
            if isinstance(err, dict) and err.get("message"):
                return str(err["message"])
            if response.text:
                return response.text
        except Exception:
            if response.text:
                return response.text
    return str(e)


def composio_log_reason(e: BaseException) -> str:
    """What a log line says about a failed Composio call: the HTTP status or the kind
    of failure. The answer's text is the provider's, so it stays out of our logs."""
    seen = set()
    current: Optional[BaseException] = e
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, httpx.HTTPStatusError):
            return f"HTTP {current.response.status_code}"
        if isinstance(current, httpx.HTTPError):
            return type(current).__name__
        current = current.__cause__
    return type(e).__name__
