import hashlib
import hmac
from typing import Mapping

from oss.src.core.channels.types import ChannelSignatureInvalid

_SIGNATURE_HEADER = "linear-signature"


def verify_linear_signature(
    *, headers: Mapping[str, str], body: bytes, signing_secret: str
) -> None:
    """Raise ChannelSignatureInvalid unless Linear signed this body.

    There is no limit on `webhookTimestamp`: a retry carries a new one, and the
    unique event id already stops a replay from starting anything."""

    signature = {key.lower(): value for key, value in headers.items()}.get(
        _SIGNATURE_HEADER
    )
    expected = hmac.new(signing_secret.encode(), body, hashlib.sha256).hexdigest()
    # Bytes, because compare_digest raises on a header that is not ASCII.
    if not signature or not hmac.compare_digest(expected.encode(), signature.encode()):
        raise ChannelSignatureInvalid(channel="linear")
