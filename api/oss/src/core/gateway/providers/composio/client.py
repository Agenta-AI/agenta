import re
from typing import Dict, Optional

import httpx
from httpx._utils import get_environment_proxies

COMPOSIO_CONNECT_TIMEOUT_SECONDS = 5.0
# httpx retries only a failed connect (DNS lookup, refused, connect timeout). Nothing
# was sent, so a retry cannot repeat a write. Without it, one resolver blip fails the
# whole user flow with "No address associated with hostname".
COMPOSIO_CONNECT_RETRIES = 2


def composio_timeout(seconds: float = 30.0) -> httpx.Timeout:
    """A per-request timeout that keeps the short connect bound.

    A scalar ``timeout=`` on a request replaces the client's whole timeout, connect
    included, and with retries a long connect bound multiplies the wait on an outage.
    """
    return httpx.Timeout(seconds, connect=COMPOSIO_CONNECT_TIMEOUT_SECONDS)


def _environment_proxy_mounts() -> Dict[str, Optional[httpx.AsyncBaseTransport]]:
    # Passing ``transport=`` turns off httpx's own HTTP(S)_PROXY / NO_PROXY handling,
    # so rebuild the same mounts here. A None mount falls back to the default transport.
    # httpx does not pass ``retries`` to a proxy pool, so a proxied call keeps the
    # behaviour it had before: no connect retry.
    return {
        pattern: httpx.AsyncHTTPTransport(proxy=proxy) if proxy else None
        for pattern, proxy in get_environment_proxies().items()
    }


def composio_http_client() -> httpx.AsyncClient:
    """The pooled client every Composio adapter holds for its lifetime."""
    return httpx.AsyncClient(
        timeout=composio_timeout(),
        transport=httpx.AsyncHTTPTransport(retries=COMPOSIO_CONNECT_RETRIES),
        mounts=_environment_proxy_mounts(),
        # A key header goes to Composio's address only, never to where it redirects.
        follow_redirects=False,
    )


_PATH_SEGMENT = re.compile(r"[A-Za-z0-9_.-]+")


class ComposioIdentifierError(httpx.HTTPError):
    """An identifier that cannot be one segment of a Composio URL path.

    An ``httpx.HTTPError``, so each adapter reports it as a failed Composio call."""


def path_segment(value: str) -> str:
    """Return an identifier for use in a Composio URL path, or refuse it.

    The expected value is one path segment: letters, digits, ``_``, ``.`` and ``-``, and
    not ``.`` or ``..`` alone. Any other value raises ``ComposioIdentifierError``."""
    if not _PATH_SEGMENT.fullmatch(value) or value in (".", ".."):
        raise ComposioIdentifierError("The identifier is not valid.")
    return value
