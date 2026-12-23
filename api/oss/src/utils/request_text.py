"""Checks and texts for request values that cannot be real: shared by the request
guards and the sign-in overrides."""

from urllib.parse import quote

INVALID_REQUEST_DETAIL = "This request is not valid."

_LOGGED_TEXT_LENGTH = 256


def has_control_character(text: str) -> bool:
    """Whether `text` holds a C0 control character (the null character included) or DEL."""
    return any(ord(character) < 0x20 or ord(character) == 0x7F for character in text)


def has_unpaired_surrogate(text: str) -> bool:
    """Whether `text` holds a code point that cannot be written as UTF-8."""
    return any(0xD800 <= ord(character) <= 0xDFFF for character in text)


def loggable_text(text: str, length: int = _LOGGED_TEXT_LENGTH) -> str:
    """`text` for a log field: control and non-ASCII characters escaped, then capped."""
    return quote(text[:length], safe="-._~", errors="backslashreplace")[:length]
