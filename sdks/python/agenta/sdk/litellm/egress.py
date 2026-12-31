"""Outbound rules for the requests litellm sends.

Inside `litellm_egress()` (see `acompletion`), once `install_litellm_egress_guard` ran:

- A request URL must pass the endpoint format check (`checked_url_hostname`).
- A new connection goes to an address that was resolved and checked against the blocked
  ranges (`checked_host_addresses`). The check runs in the connection backend, so the
  request keeps its hostname: the connection pool, the Host header and TLS (SNI and the
  certificate check) all use the hostname.
- A redirect to another origin is returned to the caller, not followed: its `Location`
  header is removed.
- A request through a forward proxy is refused, unless insecure egress is allowed: the
  proxy, not this process, would choose the address.

The rules sit in httpx's transports and httpcore's connection backends, which every
client litellm builds uses once its aiohttp transport is switched off. Requests outside
`litellm_egress()` are not changed.
"""

import os
from contextlib import contextmanager
from typing import Any, Iterator, Optional
from urllib.parse import urlparse

import httpx

from agenta.sdk.litellm.refusals import log_refused
from agenta.sdk.utils.net import (
    EgressRefused,
    custom_provider_egress_allowed,
    install_tenant_egress_guard,
    tenant_egress,
    tenant_egress_guarded,
)


@contextmanager
def litellm_egress() -> Iterator[None]:
    """Apply the outbound rules to the requests sent in this block."""
    with tenant_egress(
        log_refused=log_refused,
        policy=custom_provider_egress_allowed,
    ):
        yield


# Hosts a connection may name that the provider itself runs (Azure OpenAI resources). An
# error from any other named endpoint reaches the caller without its body.
_PROVIDER_HOST_SUFFIXES = (
    ".openai.azure.com",
    ".cognitiveservices.azure.com",
    ".services.ai.azure.com",
)
_ENDPOINT_KEYS = (
    "api_base",
    "base_url",
    "azure_endpoint",
    "aws_bedrock_runtime_endpoint",
    "aws_sts_endpoint",
)
# Set in litellm's `metadata` for a call to a named endpoint, so litellm's callbacks (the
# trace) see it too. litellm keeps `metadata` out of the provider request.
NAMED_ENDPOINT_MARK = "agenta_named_endpoint"


def _host_sets_an_endpoint(litellm: Any) -> bool:
    """Whether this process points litellm at an endpoint of its own (a host setting such
    as `OPENAI_BASE_URL` or `AZURE_API_BASE`, or `litellm.api_base`). Reads names only."""
    if _has_text(getattr(litellm, "api_base", None)):
        return True
    for name, value in os.environ.items():
        upper = name.upper()
        if upper.startswith(("AGENTA_", "OTEL_")) or not _has_text(value):
            continue
        if upper.endswith(("_API_BASE", "_BASE_URL")) or upper == (
            "AWS_BEDROCK_RUNTIME_ENDPOINT"
        ):
            return True
    return False


def _has_text(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def names_custom_endpoint(kwargs: dict, litellm: Any = None) -> bool:
    """Whether the call may go to an endpoint that is not one the provider runs: the
    connection names one, or the host sets one. A value that is not a URL string counts
    as named."""
    if _host_sets_an_endpoint(litellm):
        return True
    for key in _ENDPOINT_KEYS:
        value = kwargs.get(key)
        if value is None or (isinstance(value, str) and not value.strip()):
            continue
        if not isinstance(value, str):
            return True
        host = (urlparse(value.strip()).hostname or "").lower()
        if not host.endswith(_PROVIDER_HOST_SUFFIXES):
            return True
    return False


def marked_named_endpoint(callback_kwargs: dict, litellm: Any = None) -> bool:
    """Whether a litellm callback is about a call to a named endpoint: the SDK marked the
    call, or (for a direct litellm call, which has no mark) the call's own settings or the
    host name one."""
    params = callback_kwargs.get("litellm_params")
    params = params if isinstance(params, dict) else {}
    metadata = params.get("metadata")
    if isinstance(metadata, dict) and metadata.get(NAMED_ENDPOINT_MARK) is True:
        return True
    settings = {key: params.get(key) for key in _ENDPOINT_KEYS}
    for key in _ENDPOINT_KEYS:
        if callback_kwargs.get(key) is not None:
            settings[key] = callback_kwargs[key]
    return names_custom_endpoint(settings, litellm)


def _refusal(exc: BaseException) -> Optional[EgressRefused]:
    seen = set()
    while exc is not None and id(exc) not in seen:
        if isinstance(exc, EgressRefused):
            return exc
        seen.add(id(exc))
        exc = exc.__cause__ or exc.__context__
    return None


# Attributes an error keeps: its kind and our own call settings. Every other attribute
# (body, code, type, param, request id, response headers, debug text) is cleared.
_KEPT_ERROR_ATTRIBUTES = frozenset(
    {"status_code", "model", "llm_provider", "max_retries", "num_retries", "request"}
)


# The one fact read from an endpoint's text: whether the input was over the context
# window. Callers fall back to a larger model on it (`handlers._is_context_window_error`
# reads this same list); the text itself is not passed on.
CONTEXT_WINDOW_MARKERS = (
    "context length",
    "context window",
    "context limit",
    "context_length_exceeded",
    "maximum context",
    "max context",
    "token limit",
    "too many tokens",
    "input is too long",
)


def _over_context_window(exc: BaseException) -> bool:
    text = str(getattr(exc, "message", None) or exc).lower()
    return any(marker in text for marker in CONTEXT_WINDOW_MARKERS)


def public_error_text(exc: BaseException) -> str:
    """The fixed text for an error from a named endpoint: its status, never its body."""
    status = getattr(exc, "status_code", None)
    refusal = _refusal(exc)
    if refusal is not None:
        return str(refusal)
    if "ContextWindowExceeded" in type(exc).__name__ or _over_context_window(exc):
        return "The model endpoint answered that the input is over its context window."
    if isinstance(status, int):
        return f"The model endpoint answered with status {status}."
    return "The model endpoint could not be reached."


def without_upstream_body(exc: BaseException) -> BaseException:
    """`exc` with a fixed message and its status code, and no text from the endpoint.

    The class and `status_code` stay, so callers still tell the kinds apart. The chain is
    cut by the caller (`raise ... from None`), so no stack trace carries it either.
    """
    message = public_error_text(exc)
    response = getattr(exc, "response", None)
    for name in list(vars(exc)):
        if name not in _KEPT_ERROR_ATTRIBUTES:
            try:
                setattr(exc, name, None)
            except AttributeError:
                pass
    if hasattr(exc, "message") or "message" in type(exc).__dict__:
        exc.message = message
    if isinstance(response, httpx.Response):
        try:
            request = response.request
        except RuntimeError:
            request = None
        exc.response = httpx.Response(response.status_code, request=request)
    exc.args = (message,)
    return exc


class NamedEndpointError(Exception):
    """How the trace records an error from a named endpoint: its kind and fixed text."""


class _GuardedStream:
    """A streamed litellm response whose later reads keep the outbound rules.

    Some litellm providers send the request only when the stream is first read, after
    `acompletion` has returned.
    """

    def __init__(self, stream, *, custom_endpoint: bool = False):
        self._stream = stream
        self._custom_endpoint = custom_endpoint

    def __getattr__(self, name):
        return getattr(self._stream, name)

    def __aiter__(self):
        return self

    async def __anext__(self):
        with litellm_egress():
            try:
                return await self._stream.__anext__()
            except StopAsyncIteration:
                raise
            except Exception as exc:
                if not self._custom_endpoint:
                    raise
                raise without_upstream_body(exc) from None


async def acompletion(litellm: Any, *args: Any, **kwargs: Any) -> Any:
    """`litellm.acompletion` under the outbound rules, stream reads included.

    The one way this SDK calls litellm. It installs the rules first, so a process that
    did not start through the services entrypoint is covered too.
    """
    require_tenant_egress_guard(litellm)
    custom_endpoint = names_custom_endpoint(kwargs, litellm)
    if custom_endpoint:
        kwargs["metadata"] = {
            **(kwargs.get("metadata") or {}),
            NAMED_ENDPOINT_MARK: True,
        }
    with litellm_egress():
        try:
            response = await litellm.acompletion(*args, **kwargs)
        except Exception as exc:
            if not custom_endpoint:
                raise
            raise without_upstream_body(exc) from None
    if hasattr(response, "__anext__"):
        return _GuardedStream(response, custom_endpoint=custom_endpoint)
    return response


def install_litellm_egress_guard(litellm: Optional[object] = None) -> None:
    """Install the outbound rules and keep litellm on httpx. Safe to call more than once."""
    if litellm is None:
        import litellm  # noqa: F811

    # The aiohttp transport resolves, connects and redirects on its own.
    litellm.disable_aiohttp_transport = True  # type: ignore[attr-defined]
    install_tenant_egress_guard()


def litellm_egress_guarded(litellm: Optional[object] = None) -> bool:
    if litellm is None:
        import litellm  # noqa: F811

    return (
        getattr(litellm, "disable_aiohttp_transport", False) is True
        and tenant_egress_guarded()
    )


def require_tenant_egress_guard(litellm: Optional[object] = None) -> None:
    """Install the outbound rules, and stop when they are not in place."""
    install_litellm_egress_guard(litellm)
    if not litellm_egress_guarded(litellm):
        raise RuntimeError("the litellm egress guard could not be installed")
