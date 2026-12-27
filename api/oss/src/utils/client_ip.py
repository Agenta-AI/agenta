"""The client address as the trusted proxies in front of the API saw it.

One rule for the sign-in rate limit, the sign-in code guard, Turnstile, the auth and
sign-up refusal logs, the profile log and the access log.
"""

import ipaddress
from typing import Callable, Optional

from starlette.datastructures import Headers
from supertokens_python.framework.request import BaseRequest

from oss.src.utils.env import env


def normalize_ip(value: str) -> Optional[str]:
    """The canonical spelling of an IP address, or None when it is not one.

    A scoped IPv6 address (`fe80::1%eth0`) is refused: the text after `%` is free text."""

    value = value.strip()
    if "%" in value:
        return None
    try:
        return str(ipaddress.ip_address(value))
    except ValueError:
        return None


def client_ip_entry(get_header: Callable[[str], Optional[str]]) -> Optional[str]:
    """The header entry that names the client, not yet checked, or None without one.

    `CF-Connecting-IP` counts only when `AGENTA_ACCESS_TRUST_CLOUDFLARE_IP` is on. With
    `AGENTA_ACCESS_TRUSTED_PROXY_HOPS` set to N, the entry is the Nth X-Forwarded-For entry
    from the right, because the trusted proxies append there and a client can only add
    entries on the left. A header shorter than N falls back to its first entry, which is
    the client when it sent no X-Forwarded-For of its own, so a hop count set too high
    does not put every client behind one proxy address. Unset, the first entry is used.
    Without X-Forwarded-For, `X-Real-IP`.
    """

    access = env.agenta.access

    if access.trust_cloudflare_ip:
        cf_ip = (get_header("cf-connecting-ip") or "").strip()
        if cf_ip:
            return cf_ip

    forwarded = [
        entry.strip()
        for entry in (get_header("x-forwarded-for") or "").split(",")
        if entry.strip()
    ]
    if forwarded:
        hops = access.trusted_proxy_hops
        if hops and len(forwarded) >= hops:
            return forwarded[-hops]
        return forwarded[0]

    real_ip = (get_header("x-real-ip") or "").strip()
    return real_ip or None


def header_reader(headers: Headers) -> Callable[[str], Optional[str]]:
    """A `get_header(name)` over the request headers. A header sent on several lines
    gives its values joined in order with ", ", as HTTP defines."""

    def get_header(name: str) -> Optional[str]:
        values = headers.getlist(name)
        return ", ".join(values) if values else None

    return get_header


def get_client_ip(request: BaseRequest) -> Optional[str]:
    """The client IP as the trusted proxies in front of the API saw it, by the rule in
    `client_ip_entry`. A value that is not an IP address gives None."""

    # SuperTokens' FastAPI request wraps the Starlette request, which keeps every
    # header line; `get_header` returns only one.
    headers = getattr(getattr(request, "request", None), "headers", None)
    get_header = (
        header_reader(headers) if isinstance(headers, Headers) else request.get_header
    )
    entry = client_ip_entry(get_header)
    return normalize_ip(entry) if entry else None
