"""Outbound rules for the requests litellm sends.

Inside `litellm_egress()` (see `acompletion`), once `install_litellm_egress_guard` ran:

- A request URL must pass the endpoint format check (`checked_url_hostname`).
- A new connection goes to an address that was resolved and checked against the blocked
  ranges (`checked_host_addresses`). The check runs in the connection backend, so the
  request keeps its hostname: the connection pool, the Host header and TLS (SNI and the
  certificate check) all use the hostname.
- A redirect to another host is returned to the caller, not followed: its `Location`
  header is removed.
- A request through a forward proxy is refused, unless insecure egress is allowed: the
  proxy, not this process, would choose the address.

The rules sit in httpx's transports and httpcore's connection backends, which every
client litellm builds uses once its aiohttp transport is switched off. Requests outside
`litellm_egress()` are not changed.
"""

import asyncio
import os
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as LookupTimeout
from contextlib import contextmanager
from contextvars import ContextVar, copy_context
from typing import Any, Iterator, Optional
from urllib.parse import urljoin, urlparse

import httpcore
import httpx

from agenta.sdk.litellm.refusals import log_refused
from agenta.sdk.utils.net import (
    checked_host_addresses,
    checked_url_hostname,
    insecure_egress_allowed,
)

_GUARDED_MARK = "_agenta_egress_guarded"

# The longest a lookup may take when the caller set no connect timeout.
_LOOKUP_TIMEOUT_SECONDS = 10.0

# Lookups for the sync connection backend, so they can end at a deadline.
_SYNC_LOOKUPS = ThreadPoolExecutor(max_workers=4, thread_name_prefix="agenta-lookup")

_in_litellm_call: ContextVar[bool] = ContextVar("agenta_litellm_egress", default=False)


class EgressRefused(httpx.ConnectError):
    """A request litellm sent does not meet the outbound rules.

    A `ConnectError`, so litellm reports it as a failed connection.
    """


@contextmanager
def litellm_egress() -> Iterator[None]:
    """Apply the outbound rules to the requests sent in this block."""
    token = _in_litellm_call.set(True)
    try:
        yield
    finally:
        _in_litellm_call.reset(token)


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


def _refused(exc: BaseException) -> bool:
    seen = set()
    while exc is not None and id(exc) not in seen:
        if isinstance(exc, EgressRefused):
            return True
        seen.add(id(exc))
        exc = exc.__cause__ or exc.__context__
    return False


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
    if _refused(exc):
        return "The provider endpoint is not allowed."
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
    require_litellm_egress_guard(litellm)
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


def _refuse(rule: str, field: str) -> EgressRefused:
    log_refused(rule=rule, field=field)
    return EgressRefused("The provider endpoint is not allowed.")


_PROXY_POOLS = (
    httpcore.AsyncHTTPProxy,
    httpcore.AsyncSOCKSProxy,
    httpcore.HTTPProxy,
    httpcore.SOCKSProxy,
)


def _check_request(transport: Any, request: httpx.Request) -> None:
    try:
        checked_url_hostname(str(request.url))
    except ValueError as exc:
        raise _refuse("endpoint_format", "litellm.request") from exc
    if isinstance(getattr(transport, "_pool", None), _PROXY_POOLS) and not (
        insecure_egress_allowed()
    ):
        raise _refuse("forward_proxy", "litellm.request")


def _checked_addresses(host: str) -> list:
    try:
        return checked_host_addresses(host)
    except ValueError as exc:
        raise _refuse("blocked_address", "litellm.connection") from exc


def _drop_redirect_to_other_host(
    request: httpx.Request, response: httpx.Response
) -> None:
    location = response.headers.get("location")
    if not (300 <= response.status_code < 400) or location is None:
        return
    target = httpx.URL(urljoin(str(request.url), location))
    if target.host.lower() == request.url.host.lower():
        return
    log_refused(rule="redirect_to_other_host", field="litellm.response")
    del response.headers["location"]


def _mark(guard, original):
    setattr(guard, _GUARDED_MARK, True)
    guard.__wrapped__ = original
    return guard


def _guarded_async_transport(original):
    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if not _in_litellm_call.get():
            return await original(self, request)
        _check_request(self, request)
        response = await original(self, request)
        _drop_redirect_to_other_host(request, response)
        return response

    return _mark(handle_async_request, original)


def _guarded_sync_transport(original):
    def handle_request(self, request: httpx.Request) -> httpx.Response:
        if not _in_litellm_call.get():
            return original(self, request)
        _check_request(self, request)
        response = original(self, request)
        _drop_redirect_to_other_host(request, response)
        return response

    return _mark(handle_request, original)


_CONNECT_ERRORS = (httpcore.ConnectError, httpcore.ConnectTimeout, OSError)


def _guarded_async_connect(original):
    async def connect_tcp(self, host, port, timeout=None, *args, **kwargs):
        if not _in_litellm_call.get():
            return await original(self, host, port, timeout, *args, **kwargs)
        try:
            addresses = await asyncio.wait_for(
                asyncio.to_thread(_checked_addresses, host),
                timeout=timeout or _LOOKUP_TIMEOUT_SECONDS,
            )
        except TimeoutError as exc:
            raise _refuse("lookup_timeout", "litellm.connection") from exc
        for address in addresses[:-1]:
            try:
                return await original(self, address, port, timeout, *args, **kwargs)
            except _CONNECT_ERRORS:
                continue
        return await original(self, addresses[-1], port, timeout, *args, **kwargs)

    return _mark(connect_tcp, original)


def _guarded_sync_connect(original):
    def connect_tcp(self, host, port, timeout=None, *args, **kwargs):
        if not _in_litellm_call.get():
            return original(self, host, port, timeout, *args, **kwargs)
        lookup = _SYNC_LOOKUPS.submit(copy_context().run, _checked_addresses, host)
        try:
            addresses = lookup.result(timeout=timeout or _LOOKUP_TIMEOUT_SECONDS)
        except LookupTimeout as exc:
            raise _refuse("lookup_timeout", "litellm.connection") from exc
        for address in addresses[:-1]:
            try:
                return original(self, address, port, timeout, *args, **kwargs)
            except _CONNECT_ERRORS:
                continue
        return original(self, addresses[-1], port, timeout, *args, **kwargs)

    return _mark(connect_tcp, original)


_GUARDS = (
    (httpx.AsyncHTTPTransport, "handle_async_request", _guarded_async_transport),
    (httpx.HTTPTransport, "handle_request", _guarded_sync_transport),
    (httpcore.AnyIOBackend, "connect_tcp", _guarded_async_connect),
    (httpcore.SyncBackend, "connect_tcp", _guarded_sync_connect),
)


def install_litellm_egress_guard(litellm: Optional[object] = None) -> None:
    """Install the outbound rules and keep litellm on httpx. Safe to call more than once."""
    if litellm is None:
        import litellm  # noqa: F811

    # The aiohttp transport resolves, connects and redirects on its own.
    litellm.disable_aiohttp_transport = True  # type: ignore[attr-defined]
    for cls, name, guard in _GUARDS:
        method = getattr(cls, name)
        if not getattr(method, _GUARDED_MARK, False):
            setattr(cls, name, guard(method))


def litellm_egress_guarded(litellm: Optional[object] = None) -> bool:
    if litellm is None:
        import litellm  # noqa: F811

    return getattr(litellm, "disable_aiohttp_transport", False) is True and all(
        getattr(getattr(cls, name), _GUARDED_MARK, False) for cls, name, _ in _GUARDS
    )


def require_litellm_egress_guard(litellm: Optional[object] = None) -> None:
    """Install the outbound rules, and stop when they are not in place."""
    install_litellm_egress_guard(litellm)
    if not litellm_egress_guarded(litellm):
        raise RuntimeError("the litellm egress guard could not be installed")
