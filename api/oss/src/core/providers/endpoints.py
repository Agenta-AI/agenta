"""Validate provider endpoints before tenant_client checks the actual connection."""

from urllib.parse import urlparse

from agenta.sdk.utils.net import resolve_checked

from oss.src.core.providers.exceptions import (
    ProviderEndpointNotAllowed,
    ProviderEndpointRequired,
)
from oss.src.core.webhooks.utils import (
    resolve_validated_ip,
    validate_url_format_and_literal_ip,
)


def endpoint_host(url: str) -> str:
    """The host the user typed. The only part of a caller URL a message may repeat."""

    return (urlparse(url or "").hostname or "").lower() or "the endpoint"


async def guard_endpoint(
    base_url: str, *, path: str = "", allow_insecure: bool | None = None
) -> str:
    """Validate `base_url`, then keep the original authority for TLS and routing."""

    if not (base_url or "").strip():
        raise ProviderEndpointRequired("This provider needs a base URL to test.")

    url = base_url.strip().rstrip("/")
    if path:
        url = f"{url}/{path.lstrip('/')}"

    try:
        validate_url_format_and_literal_ip(url, allow_insecure=allow_insecure)
    except ValueError as exc:
        raise ProviderEndpointNotAllowed(str(exc)) from exc

    try:
        await resolve_checked(
            lambda: resolve_validated_ip(url, allow_insecure=allow_insecure)
        )
    except ValueError as exc:
        raise ProviderEndpointNotAllowed(
            f"{endpoint_host(url)} could not be resolved, or resolves to a blocked address range."
        ) from exc

    return url
