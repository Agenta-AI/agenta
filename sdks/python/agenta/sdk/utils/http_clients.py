"""HTTP clients for the addresses inside an install: the API's internal address and the runner.

An outbound proxy from the environment (``HTTP_PROXY``, ``HTTPS_PROXY``, ``ALL_PROXY``) is for
destinations outside the install, so a client from this module connects directly to the origin
(scheme, host and port) of the internal address it dials. Every other origin keeps the
operator's proxy, and ``trust_env`` stays on, so ``SSL_CERT_FILE`` still applies.
"""

import os
from typing import Any, Dict, Optional
from urllib.parse import urlsplit

import httpx

from agenta.sdk.utils.helpers import (
    api_internal_url,
    parse_url,
    strip_trailing_api_segment,
    url_origin,
)


def _is_internal_api_url(url: str) -> bool:
    """Whether ``url`` is on the origin of ``AGENTA_API_INTERNAL_URL``, as the SDK dials it.

    ``False`` for every URL when the setting is unset, and when it names the same address as
    ``AGENTA_API_URL``: the calls then use the public route, with the operator's proxy.
    """
    internal = api_internal_url()
    if not internal:
        return False
    internal = parse_url(url=internal)
    origin = url_origin(internal)
    if origin is None or origin != url_origin(url):
        return False
    public = (os.getenv("AGENTA_API_URL") or "").strip()
    return not (public and _same_api_address(parse_url(url=public), internal))


def _same_api_address(one: str, other: str) -> bool:
    """Whether two URLs name one API. The public address ends in ``/api`` and an internal one
    may leave it out, so a trailing ``/api`` does not count."""
    origins = [url_origin(url) for url in (one, other)]
    if None in origins:
        return False
    # `example.com.` with the trailing dot is the same host as `example.com`.
    first, second = [
        (scheme, host.removesuffix("."), port) for scheme, host, port in origins
    ]
    if first != second:
        return False
    paths = [urlsplit(strip_trailing_api_segment(url)).path for url in (one, other)]
    return paths[0] == paths[1]


class _DefaultPortTransport(httpx.BaseTransport):
    """Connects directly to the default port of a host. Another port of that host gets the
    route of a plain client.

    ``httpx`` drops a default port from a mount, and a mount without a port matches every port
    of the host.
    """

    def __init__(self) -> None:
        self._direct = httpx.HTTPTransport()
        self._plain: Optional[httpx.Client] = None

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        if request.url.port is None:
            return self._direct.handle_request(request)
        if self._plain is None:
            self._plain = httpx.Client()
        return self._plain.send(request, stream=True, follow_redirects=False)

    def close(self) -> None:
        self._direct.close()
        if self._plain is not None:
            self._plain.close()


class _AsyncDefaultPortTransport(httpx.AsyncBaseTransport):
    """The async form of :class:`_DefaultPortTransport`."""

    def __init__(self) -> None:
        self._direct = httpx.AsyncHTTPTransport()
        self._plain: Optional[httpx.AsyncClient] = None

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if request.url.port is None:
            return await self._direct.handle_async_request(request)
        if self._plain is None:
            self._plain = httpx.AsyncClient()
        return await self._plain.send(request, stream=True, follow_redirects=False)

    async def aclose(self) -> None:
        await self._direct.aclose()
        if self._plain is not None:
            await self._plain.aclose()


# Options of an ``httpx`` client that configure its own transport.
_CONNECTION_OPTIONS = frozenset(
    {
        "cert",
        "http1",
        "http2",
        "limits",
        "mounts",
        "proxy",
        "transport",
        "trust_env",
        "verify",
    }
)


def _refuse_connection_options(options: Dict[str, Any]) -> None:
    """These options do not reach the transport of an address on a default port, so the clients
    accept them for no address."""
    refused = sorted(_CONNECTION_OPTIONS & options.keys())
    if refused:
        raise TypeError(
            f"The clients for internal addresses do not accept {', '.join(refused)}: "
            "these connection options are the same for every address."
        )


def _direct(*urls: Optional[str], default_port_transport: Any) -> Dict[str, Any]:
    """The client options that skip the proxy for the origins of ``urls``."""
    mounts: Dict[str, Any] = {}
    for url in urls:
        origin = url_origin(url)
        if origin is None or origin[0] not in ("http", "https"):
            continue
        scheme, host, port = origin
        key = (
            f"{scheme}://[{host}]:{port}"
            if ":" in host
            else f"{scheme}://{host}:{port}"
        )
        try:
            has_default_port = httpx.URL(key).port is None
        except httpx.InvalidURL:
            # The request itself reports the bad address.
            continue
        # A mount of None is the client's own transport, which has no proxy.
        mounts[key] = default_port_transport() if has_default_port else None
    return {"mounts": mounts} if mounts else {}


def api_http_client(url: str, **options: Any) -> httpx.Client:
    """An ``httpx`` client for ``url``, an address of the Agenta API. It connects directly when
    ``url`` is on the internal API address.

    ``options`` go to ``httpx.Client``, for example ``timeout``, ``cookies``, ``headers`` and
    ``follow_redirects``. A connection option (``_CONNECTION_OPTIONS``) raises ``TypeError``.
    """
    _refuse_connection_options(options)
    direct = (
        _direct(url, default_port_transport=_DefaultPortTransport)
        if _is_internal_api_url(url)
        else {}
    )
    return httpx.Client(**direct, **options)


def async_api_http_client(url: str, **options: Any) -> httpx.AsyncClient:
    """The async form of :func:`api_http_client`, with the same ``options``."""
    _refuse_connection_options(options)
    direct = (
        _direct(url, default_port_transport=_AsyncDefaultPortTransport)
        if _is_internal_api_url(url)
        else {}
    )
    return httpx.AsyncClient(**direct, **options)


def async_runner_http_client(*urls: Optional[str], **options: Any) -> httpx.AsyncClient:
    """An ``httpx`` client that connects directly to the runner. ``urls`` are the addresses it
    may dial: the runner's configured URL, and the address of one runner pod when there is one.
    ``options`` are those of :func:`api_http_client`.
    """
    _refuse_connection_options(options)
    direct = _direct(*urls, default_port_transport=_AsyncDefaultPortTransport)
    return httpx.AsyncClient(**direct, **options)


def requests_proxies_for_api(url: str) -> Optional[Dict[str, str]]:
    """The ``proxies`` argument of a ``requests`` call to ``url``, under the same rule as
    :func:`api_http_client`. ``None`` leaves the choice to the environment.

    ``requests`` cannot limit this argument to one port, so the call must not follow redirects.
    """
    if not _is_internal_api_url(url):
        return None
    parts = urlsplit(url)
    # An empty value means "no proxy" here. `requests` drops a key whose value is None.
    return {f"{parts.scheme}://{parts.hostname}": ""}
