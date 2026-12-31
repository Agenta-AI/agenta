"""Choose between OAuth client-identity documents and dynamic registration."""

import ipaddress
import socket
from functools import partial
from typing import Callable, List
from urllib.parse import urlparse

from mcp.shared.auth import OAuthClientInformationFull

from agenta.sdk.utils.net import is_blocked_host_name, is_blocked_ip

from oss.src.core.gateways.egress import resolve_offloaded

from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

_METADATA_PATH = "/gateways/mcps/oauth/client-metadata.json"
_CALLBACK_PATH = "/gateways/mcps/connect/callback"

# Long enough for a resolver that is merely slow, short enough that one that is gone does
# not hold a consent step open.
_RESOLVE_TIMEOUT_SECONDS = 5.0

Resolver = Callable[[str], List[str]]


def _default_resolve(hostname: str) -> List[str]:
    return [info[4][0] for info in socket.getaddrinfo(hostname, None)]


def callback_redirect_uri(*, api_url: str) -> str:
    """Return the fixed OAuth callback URI."""
    return f"{api_url.rstrip('/')}{_CALLBACK_PATH}"


def client_metadata_url(*, api_url: str) -> str:
    """Return the client identity document URL."""
    return f"{api_url.rstrip('/')}{_METADATA_PATH}"


def identity_document_client_info(
    *, api_url: str, redirect_uri: str
) -> OAuthClientInformationFull:
    """Served as-is at its URL; `client_id` must equal that URL (CIMD §4.1)."""
    return OAuthClientInformationFull(
        client_id=client_metadata_url(api_url=api_url),
        redirect_uris=[redirect_uri],
        grant_types=["authorization_code", "refresh_token"],
        response_types=["code"],
        token_endpoint_auth_method="none",
        client_name="Agenta",
        application_type="web",
    )


def registration_covers(
    client_info: OAuthClientInformationFull, *, redirect_uri: str
) -> bool:
    """Whether a stored registration still names the callback we would send.

    A registration under RFC 7591 is bound to the redirect URIs it was created with, so
    one that does not list the current callback is not a registration this deployment
    can use: the authorization server refuses the `client_id` outright, and its refusal
    says nothing about redirect URIs (OR78).

    Compared as exact strings after dropping a trailing slash, which is the one
    difference an OAuth client library can introduce without changing where the browser
    lands. Nothing else is normalized on purpose: the redirect URI is matched exactly by
    the authorization server, so a comparison looser than the server's would reuse a
    registration the server will refuse, which is the defect this exists to prevent.
    """
    wanted = redirect_uri.rstrip("/")
    return any(
        str(stored).rstrip("/") == wanted for stored in client_info.redirect_uris
    )


async def is_publicly_resolvable_async(
    api_url: str,
    *,
    resolve: Resolver = _default_resolve,
    timeout: float = _RESOLVE_TIMEOUT_SECONDS,
) -> bool:
    """The same answer, without holding the event loop while the resolver thinks.

    `socket.getaddrinfo` is a blocking call with no timeout of its own, and both callers
    are coroutines, so a slow or unreachable resolver stalled every request the worker
    was serving rather than the one that asked (M18). The lookup goes to the gateway's
    own resolver pool, and the wait is bounded.

    Bounding the wait releases the coroutine, not the thread: the resolution keeps
    running until the operating system gives up on it. That is why the pool is the
    gateway's own rather than the loop's shared default one, where those threads would
    have been taken from everything else in the process.

    A timeout answers `False`, which is what an unresolvable address already answers.
    Both callers read `False` as "this deployment cannot name itself to an authorization
    server", and fall back to dynamic registration or report the connection as
    unusable — the same conservative reading a genuine resolution failure gets.
    """
    try:
        return await resolve_offloaded(
            partial(is_publicly_resolvable, api_url, resolve=resolve),
            timeout=timeout,
        )
    except TimeoutError:
        log.warning(
            "[gateways] resolving this deployment's own address timed out",
            timeout=timeout,
        )
        return False


def is_publicly_resolvable(
    api_url: str, *, resolve: Resolver = _default_resolve
) -> bool:
    """Whether an HTTPS API URL resolves exclusively to public addresses.

    Synchronous, and the judgement the async wrapper above delegates to. Call that one
    from a coroutine; this one is the logic, and what the cases that inject a resolver
    exercise directly.
    """
    parsed = urlparse(api_url)
    if (
        parsed.scheme != "https"
        or not parsed.hostname
        or is_blocked_host_name(parsed.hostname)
    ):
        return False
    try:
        addresses = resolve(parsed.hostname)
    except Exception:
        return False
    if not addresses:
        return False
    try:
        parsed_ips = [ipaddress.ip_address(a) for a in addresses]
    except ValueError:
        return False
    return all(not is_blocked_ip(ip, allow_insecure=False) for ip in parsed_ips)
