"""Text of a request, prepared for a log field."""

from urllib.parse import quote

_LOGGED_TEXT_LENGTH = 256


def loggable_text(text: str, length: int = _LOGGED_TEXT_LENGTH) -> str:
    """`text` for a log field: control and non-ASCII characters escaped, then capped."""
    return quote(text[:length], safe="-._~", errors="backslashreplace")[:length]
