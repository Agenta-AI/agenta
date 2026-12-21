"""Effective model routes and credential-role classification."""

from __future__ import annotations

import re
from typing import Dict, Iterable, List, Optional, Tuple
from urllib.parse import urlparse

from .errors import (
    GatewayInsecureEndpointError,
    InvalidConnectionConfigurationError,
)
from .models import (
    Endpoint,
    GatewayCredentials,
    ResolvedConnection,
    ResolvedCredential,
    ResolvedSubscription,
    is_effective_https_endpoint,
)

# Each value is the provider's API base: the prefix a client puts before an operation path. For
# Gemini that prefix carries the API version (`{base}/models/...`), the way Pi and LiteLLM read it.
_DIRECT_ENDPOINTS: Dict[str, str] = {
    "openai": "https://api.openai.com/v1",
    "anthropic": "https://api.anthropic.com",
    "gemini": "https://generativelanguage.googleapis.com/v1beta",
    "mistral": "https://api.mistral.ai/v1",
    "mistralai": "https://api.mistral.ai/v1",
    "minimax": "https://api.minimax.io/v1",
    "groq": "https://api.groq.com/openai/v1",
    "together_ai": "https://api.together.xyz/v1",
    "openrouter": "https://openrouter.ai/api/v1",
    "xai": "https://api.x.ai/v1",
}
_NON_SECRET_ENV = {
    "AWS_REGION",
    "AWS_DEFAULT_REGION",
    "GOOGLE_CLOUD_PROJECT",
    "GOOGLE_CLOUD_LOCATION",
}
# Endpoint-region environment fields; Google project remains environment-provided.
_REGION_ENV = {"AWS_REGION", "AWS_DEFAULT_REGION", "GOOGLE_CLOUD_LOCATION"}
# A region becomes part of the host, so it may hold nothing that ends the host name.
_REGION = re.compile(r"[a-z0-9-]{1,32}")
_LOCAL_USE_ENV = {
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_PROFILE",
    "GOOGLE_APPLICATION_CREDENTIALS",
}


def direct_endpoint(provider: str) -> Optional[str]:
    """The registered direct base URL for a provider, or None when it has none."""
    return _DIRECT_ENDPOINTS.get(provider.lower())


def effective_endpoint(
    *,
    provider: str,
    deployment: str,
    endpoint: Optional[Endpoint],
    environment: Dict[str, str],
) -> Endpoint:
    """Return the exact HTTPS route used by this resolved provider deployment."""
    if endpoint and endpoint.base_url:
        resolved = endpoint
    elif deployment == "direct" or deployment.lower() == provider.lower():
        base_url = _DIRECT_ENDPOINTS.get(provider.lower())
        if not base_url:
            raise ValueError(
                f"no effective endpoint is registered for provider '{provider}'"
            )
        resolved = Endpoint(base_url=base_url)
    elif deployment == "bedrock":
        # Prefer endpoint configuration, with environment fallback for legacy connections.
        region = (
            (endpoint.region if endpoint else None)
            or environment.get("AWS_REGION")
            or environment.get("AWS_DEFAULT_REGION")
        )
        if not region:
            raise ValueError("bedrock model connection requires an AWS region")
        if not _REGION.fullmatch(region):
            raise ValueError("bedrock model connection region is not an AWS region")
        resolved = Endpoint(
            base_url=f"https://bedrock-runtime.{region}.amazonaws.com", region=region
        )
    elif deployment in {"vertex", "vertex_ai"}:
        location = (endpoint.region if endpoint else None) or environment.get(
            "GOOGLE_CLOUD_LOCATION"
        )
        if not location:
            raise ValueError("vertex model connection requires GOOGLE_CLOUD_LOCATION")
        if not _REGION.fullmatch(location):
            raise ValueError("vertex model connection location is not a location")
        resolved = Endpoint(
            base_url=f"https://{location}-aiplatform.googleapis.com", region=location
        )
    else:
        raise ValueError(f"deployment '{deployment}' requires an explicit endpoint")

    parsed = urlparse(resolved.base_url or "")
    if parsed.scheme.lower() != "https" or not parsed.hostname:
        raise ValueError("model connection endpoint must be an absolute HTTPS URL")
    return resolved


def classify_environment(
    values: Iterable[Tuple[str, str]],
) -> Tuple[List[ResolvedCredential], Dict[str, str]]:
    """Split provider environment into secret bindings and non-secret configuration."""
    credentials: List[ResolvedCredential] = []
    environment: Dict[str, str] = {}
    for name, value in values:
        if not name or not value:
            raise ValueError(
                "model connection bindings require non-empty names and values"
            )
        if name in _NON_SECRET_ENV:
            environment[name] = value
            continue
        usage = "local_use" if name in _LOCAL_USE_ENV else "opaque_http"
        credentials.append(
            ResolvedCredential(
                binding={"kind": "environment", "name": name},
                value=value,
                usage=usage,
            )
        )
    return credentials, environment


def build_resolved_connection(
    *,
    provider: str,
    model: str,
    deployment: str = "direct",
    credential_mode: str,
    values: Dict[str, str],
    endpoint: Optional[Endpoint] = None,
    input_modalities: Optional[List[str]] = None,
    subscription: Optional[ResolvedSubscription] = None,
    custom_connection: Optional[bool] = None,
) -> ResolvedConnection:
    """Build a classified connection and attach the resolver-owned effective route.

    ``subscription`` rides a ``runtime_provided`` connection that resolved to a hosted
    subscription login. It is not credential material the classifier splits, so it passes
    through untouched.
    """
    if deployment in {"vertex", "vertex_ai"} and values.get("GOOGLE_CLOUD_API_KEY"):
        raise InvalidConnectionConfigurationError(
            "Vertex API-key authentication is not supported by the agent connection contract"
        )
    try:
        credentials, environment = classify_environment(values.items())
    except ValueError as exc:
        # Same contract as the endpoint-resolution failure below: a malformed binding is a
        # caller configuration problem (422), never an unhandled 500.
        raise InvalidConnectionConfigurationError(str(exc)) from exc
    if credential_mode == "env" and not credentials:
        raise InvalidConnectionConfigurationError(
            "credential_mode 'env' requires at least one usable credential"
        )
    try:
        route = effective_endpoint(
            provider=provider,
            deployment=deployment,
            endpoint=endpoint,
            environment=environment,
        )
    except ValueError as exc:
        # A runtime-owned login with no resolved credential does not need a credential host.
        # Once Agenta supplies any credential, an indeterminate route is unsafe and fails loud.
        if any(credential.usage == "opaque_http" for credential in credentials):
            raise InvalidConnectionConfigurationError(str(exc)) from exc
        route = None
    return ResolvedConnection(
        provider=provider,
        model=model,
        deployment=deployment,
        credential_mode=credential_mode,
        credentials=credentials,
        environment=environment,
        endpoint=route,
        input_modalities=input_modalities,
        subscription=subscription,
        custom_connection=custom_connection,
    )


def gateway_target(*, kind: str, provider: str, slug: str) -> Tuple[str, str]:
    """The D30 ``(namespace, name)`` pair for a chosen vault candidate.

    ``provider_key`` records carry no endpoint row of their own — the gateway already knows
    the shape (D30's "generated provider set") — so they route through ``standard/{provider}``.
    ``custom_provider`` records are a stored row (their own base URL), so they route through
    ``custom/{slug}``.
    """
    if kind == "provider_key":
        return "standard", provider.lower()
    return "custom", slug


# Providers whose harness SDK adds the `/v1` segment to the base URL itself.
_SDK_VERSIONED_PROVIDERS = frozenset({"anthropic", "mistral"})


def gateway_route(
    *, namespace: str, name: str, provider: str, gateway_base_url: str
) -> str:
    """Return the provider-correct base for a gateway LLM route.

    OpenAI-compatible harnesses append operations such as ``/responses`` to a ``/v1`` base.
    The Anthropic and Mistral SDKs, like their direct endpoints, own the version segment
    themselves and append ``/v1/messages`` and ``/v1/chat/completions``. Giving them an
    already-versioned base produces ``/v1/v1/...``, which the gateway does not route.
    Google's SDK appends ``/models/...`` to a base that carries its version, as the direct
    Gemini base does, so a Gemini route ends in ``/v1beta``.
    """
    route = f"{gateway_base_url.rstrip('/')}/gateways/llms/{namespace}/{name}"
    provider = provider.lower()
    if provider in _SDK_VERSIONED_PROVIDERS:
        return route
    return f"{route}/v1beta" if provider == "gemini" else f"{route}/v1"


def build_gateway_resolved_connection(
    *,
    provider: str,
    model: str,
    deployment: str,
    namespace: str,
    name: str,
    gateway_base_url: str,
    gateway_credentials_value: str,
    input_modalities: Optional[List[str]] = None,
    custom_connection: Optional[bool] = None,
    protocol: Optional[str] = None,
) -> ResolvedConnection:
    """Build a resolved connection that routes through the gateway (D36/D30/D31).

    No provider secret ever lands here: ``credentials`` stays empty and ``credential_mode``
    is ``none`` — the gateway holds the provider's secret, not the harness. Our own
    credentials into the gateway ride ``gateway_credentials`` (``X-AG-Credentials``), never
    ``credentials``, which stays reserved for a provider's own secret (D36).

    The transport check runs HERE as well as in ``ResolvedConnection``'s validator, and the
    duplication is the point: the validator is the invariant no construction path can dodge,
    but it can only raise a ``ValueError`` that reaches a caller as an unhandled 500. This
    seam is the one every gateway connection passes through, so it is where the same refusal
    becomes a typed, actionable error.
    """
    route = gateway_route(
        namespace=namespace,
        name=name,
        provider=provider,
        gateway_base_url=gateway_base_url,
    )
    if not is_effective_https_endpoint(route, allow_own_api_http=True):
        raise GatewayInsecureEndpointError(base_url=route)

    return ResolvedConnection(
        provider=provider,
        model=model,
        deployment=deployment,
        credential_mode="none",
        credentials=[],
        endpoint=Endpoint(base_url=route),
        gateway_credentials=GatewayCredentials(value=gateway_credentials_value),
        input_modalities=input_modalities,
        custom_connection=custom_connection,
        protocol=protocol,
    )
