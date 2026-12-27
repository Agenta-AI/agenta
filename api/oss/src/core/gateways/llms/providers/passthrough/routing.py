"""Compose provider URLs from resolved routes without inspecting request bodies."""

import re
from typing import Callable, Dict, Optional

from oss.src.core.gateways.llms.dtos import (
    LLMDeploymentKind,
    LLMProtocol,
    LLMResolvedRoute,
)
from oss.src.core.gateways.llms.providers.passthrough.validation import (
    is_path_safe_model_identifier,
)
from oss.src.core.gateways.llms.types import (
    LLMModelIdentifierInvalidError,
    LLMUpstreamError,
)

# Provider base URLs include any required version prefix.
_PROTOCOL_PATHS: Dict[LLMProtocol, str] = {
    LLMProtocol.CHAT_COMPLETIONS: "/chat/completions",
    LLMProtocol.RESPONSES: "/responses",
    LLMProtocol.MESSAGES: "/messages",
}

# Fixed URLs for direct providers; custom deployments supply their own base URL.
DIRECT_BASE_URLS: Dict[str, str] = {
    "openai": "https://api.openai.com/v1",
    "groq": "https://api.groq.com/openai/v1",
    "together_ai": "https://api.together.xyz/v1",
    "openrouter": "https://openrouter.ai/api/v1",
    "mistral": "https://api.mistral.ai/v1",
    "mistralai": "https://api.mistral.ai/v1",
    "deepinfra": "https://api.deepinfra.com/v1/openai",
    "perplexityai": "https://api.perplexity.ai",
    "minimax": "https://api.minimax.io/v1",
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai",
    "cohere": "https://api.cohere.ai/compatibility/v1",
    "anthropic": "https://api.anthropic.com/v1",
    "xai": "https://api.x.ai/v1",
}

# Direct providers whose Messages endpoint does not sit under their base URL.
_DIRECT_MESSAGES_URLS: Dict[str, str] = {
    "minimax": "https://api.minimax.io/anthropic/v1/messages",
}


def _no_route(*, provider_key: str, detail: str) -> LLMUpstreamError:
    return LLMUpstreamError(provider_key=provider_key, status_code=None, detail=detail)


def _path_segment_model(route: LLMResolvedRoute) -> str:
    """The route's model, admitted only where it is safe to interpolate into a path (OR60).

    Azure and Vertex are the two deployments that put the caller's own string inside the
    request URL. Anything outside the model-id grammar — a dot segment, a space, a percent
    escape, a backslash — is refused here rather than escaped, because the qualified
    `<provider>/<kind>/<model>` spelling makes `/` a legitimate separator that escaping
    would destroy.
    """
    if not is_path_safe_model_identifier(route.model):
        raise LLMModelIdentifierInvalidError(
            model=route.model, provider_key=route.provider_key
        )
    return route.model


def _direct_url(route: LLMResolvedRoute, protocol: LLMProtocol) -> str:
    base_url = route.base_url or DIRECT_BASE_URLS.get(route.provider_key)
    if (
        protocol == LLMProtocol.MESSAGES
        and route.provider_key in _DIRECT_MESSAGES_URLS
        and base_url == DIRECT_BASE_URLS.get(route.provider_key)
    ):
        return _DIRECT_MESSAGES_URLS[route.provider_key]
    if not base_url:
        raise _no_route(
            provider_key=route.provider_key,
            detail=f"provider {route.provider_key!r} has no known route",
        )
    return base_url.rstrip("/") + _PROTOCOL_PATHS[protocol]


def _custom_url(route: LLMResolvedRoute, protocol: LLMProtocol) -> str:
    if not route.base_url:
        raise _no_route(
            provider_key=route.provider_key,
            detail="custom endpoint has no base_url",
        )
    return route.base_url.rstrip("/") + _PROTOCOL_PATHS[protocol]


def _azure_url(route: LLMResolvedRoute, protocol: LLMProtocol) -> str:
    if not route.base_url:
        raise _no_route(
            provider_key=route.provider_key, detail="azure endpoint has no base_url"
        )
    # Azure uses the configured model as its deployment name.
    url = (
        f"{route.base_url.rstrip('/')}/openai/deployments/{_path_segment_model(route)}"
        f"{_PROTOCOL_PATHS[protocol]}"
    )
    if route.api_version:
        url += f"?api-version={route.api_version}"
    return url


# Bedrock has protocol-specific paths beneath a common host.
_BEDROCK_PROTOCOL_PATHS: Dict[LLMProtocol, str] = {
    LLMProtocol.CHAT_COMPLETIONS: "/openai/v1/chat/completions",
    LLMProtocol.RESPONSES: "/openai/v1/responses",
    LLMProtocol.MESSAGES: "/anthropic/v1/messages",
}


# A region becomes part of the host, so it may hold nothing that ends the host name.
_REGION = re.compile(r"[a-z0-9-]{1,32}")


def bedrock_route_known(*, base_url: Optional[str], region: Optional[str]) -> bool:
    """Whether a Bedrock endpoint names a host the gateway can call."""
    return bool(base_url or (region and _REGION.fullmatch(region)))


def _bedrock_url(route: LLMResolvedRoute, protocol: LLMProtocol) -> str:
    base_url = route.base_url or (
        f"https://bedrock-runtime.{route.region}.amazonaws.com"
        if bedrock_route_known(base_url=None, region=route.region)
        else None
    )
    if not base_url:
        raise _no_route(
            provider_key=route.provider_key,
            detail="bedrock endpoint has no region or base_url",
        )
    return base_url.rstrip("/") + _BEDROCK_PROTOCOL_PATHS[protocol]


# Vertex routes share a project and location prefix.
def _vertex_base_prefix(route: LLMResolvedRoute) -> str:
    if route.base_url:
        return route.base_url.rstrip("/")
    project = (route.extras or {}).get("vertex_project")
    if not (route.region and _REGION.fullmatch(route.region) and project):
        raise _no_route(
            provider_key=route.provider_key,
            detail="vertex endpoint needs region and extras.vertex_project (or a base_url)",
        )
    # The `global` location has no regional host.
    host = (
        "aiplatform.googleapis.com"
        if route.region == "global"
        else f"{route.region}-aiplatform.googleapis.com"
    )
    return f"https://{host}/v1/projects/{project}/locations/{route.region}"


def _vertex_url(route: LLMResolvedRoute, protocol: LLMProtocol) -> str:
    prefix = _vertex_base_prefix(route)
    return f"{prefix}/endpoints/openapi{_PROTOCOL_PATHS[protocol]}"


def _sagemaker_url(route: LLMResolvedRoute, protocol: LLMProtocol) -> str:  # noqa: ARG001
    # SageMaker has no fixed platform request schema.
    raise _no_route(
        provider_key=route.provider_key,
        detail="sagemaker has no fixed request protocol and is not reachable through the gateway",
    )


_ROUTING: Dict[LLMDeploymentKind, Callable[[LLMResolvedRoute, LLMProtocol], str]] = {
    LLMDeploymentKind.DIRECT: _direct_url,
    LLMDeploymentKind.CUSTOM: _custom_url,
    LLMDeploymentKind.AZURE: _azure_url,
    LLMDeploymentKind.BEDROCK: _bedrock_url,
    LLMDeploymentKind.VERTEX: _vertex_url,
    LLMDeploymentKind.SAGEMAKER: _sagemaker_url,
}


# Vertex Messages uses its Anthropic raw-predict operation.
def _vertex_messages_url(route: LLMResolvedRoute, *, stream: bool) -> str:
    if not route.model:
        raise _no_route(
            provider_key=route.provider_key,
            detail="vertex messages endpoint has no model",
        )
    model = _path_segment_model(route)
    prefix = _vertex_base_prefix(route)
    action = "streamRawPredict" if stream else "rawPredict"
    return f"{prefix}/publishers/anthropic/models/{model}:{action}"


def vertex_gemini_native_url(route: LLMResolvedRoute) -> str:
    """Vertex's native streaming operation for a built-in model named `google/<model>`."""
    model = _path_segment_model(route).removeprefix("google/")
    return (
        f"{_vertex_base_prefix(route)}/publishers/google/models/{model}"
        ":streamGenerateContent?alt=sse"
    )


# Google AI Studio's native API. `DIRECT_BASE_URLS["gemini"]` is its OpenAI-compatible one.
_AI_STUDIO_NATIVE_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"


def ai_studio_gemini_native_url(route: LLMResolvedRoute) -> str:
    """AI Studio's native streaming operation for a Gemini provider key's model, named
    `google/<model>`."""
    if (
        route.deployment_kind != LLMDeploymentKind.DIRECT
        or route.provider_key != "gemini"
    ):
        raise _no_route(
            provider_key=route.provider_key,
            detail="this endpoint does not serve Gemini's native protocol",
        )
    model = _path_segment_model(route).removeprefix("google/")
    return f"{_AI_STUDIO_NATIVE_BASE_URL}/models/{model}:streamGenerateContent?alt=sse"


_MESSAGES_ROUTING: Dict[LLMDeploymentKind, Callable[[LLMResolvedRoute, bool], str]] = {
    LLMDeploymentKind.VERTEX: _vertex_messages_url,
}


def build_url(
    route: LLMResolvedRoute, protocol: LLMProtocol, *, stream: bool = False
) -> str:
    if protocol == LLMProtocol.MESSAGES:
        messages_strategy = _MESSAGES_ROUTING.get(route.deployment_kind)
        if messages_strategy is not None:
            return messages_strategy(route, stream=stream)
    strategy = _ROUTING.get(route.deployment_kind)
    if strategy is None:
        raise _no_route(
            provider_key=route.provider_key,
            detail=f"no routing strategy for deployment_kind {route.deployment_kind!r}",
        )
    return strategy(route, protocol)
