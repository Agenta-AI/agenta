"""Shared SSRF guard for outbound URLs configured by tenants."""

import asyncio
import ipaddress
import json
import os
import re
import socket
import ssl
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from contextvars import ContextVar, copy_context
from functools import partial
from http.cookiejar import CookieJar
from itertools import zip_longest
from pathlib import Path
from time import monotonic
from typing import Any, Callable, Iterator, List, Optional
from urllib.parse import urlparse

import httpcore
import httpx

from agenta.sdk.utils.constants import TRUTHY
from agenta.sdk.utils.logging import get_module_logger

log = get_module_logger(__name__)


def _load_networks():
    table = json.loads(
        Path(__file__).with_name("outbound_blocked_ranges.json").read_text()
    )
    networks = {4: [], 6: []}
    for cidr in table["blocked"] + table["metadata"]:
        network = ipaddress.ip_network(cidr)
        networks[network.version].append(network)
    return networks


_NETWORKS = _load_networks()
_DOTS = str.maketrans("。．｡", "...")


_policy = ContextVar("agenta_egress_policy", default=None)


def insecure_egress_allowed() -> bool:
    policy = _policy.get()
    if policy is not None:
        return policy()
    return default_egress_allowed()


def custom_provider_egress_allowed(_url=None) -> bool:
    return default_egress_allowed(custom_provider=True)


def default_egress_allowed(_url=None, *, custom_provider: bool = False) -> bool:
    return (
        os.environ.get("AGENTA_INSECURE_EGRESS_ALLOWED")
        or (custom_provider and os.environ.get("AGENTA_CUSTOM_PROVIDER_ALLOW_INSECURE"))
        or os.environ.get("AGENTA_WEBHOOKS_ALLOW_INSECURE")
        or os.environ.get("AGENTA_WEBHOOK_ALLOW_INSECURE")
        or "false"
    ).lower() in TRUTHY


def log_egress_mode() -> None:
    if insecure_egress_allowed():
        return
    log.info(
        "Outbound egress is in restricted mode: http and private/loopback/link-local/"
        "cloud-metadata targets are blocked. Set AGENTA_INSECURE_EGRESS_ALLOWED=true to "
        "permit them (trusted/single-tenant deployments only)."
    )


def is_blocked_ip(
    ip: ipaddress._BaseAddress, *, allow_insecure: Optional[bool] = None
) -> bool:
    if insecure_egress_allowed() if allow_insecure is None else allow_insecure:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return any(ip in network for network in _NETWORKS[ip.version])


def _host_spelling(host: str) -> str:
    return host.translate(_DOTS).lower().strip("[]")


def normalize_host(host: str) -> str:
    name = _host_spelling(host)
    if ":" in name:
        return name
    try:
        name = name.encode("idna").decode("ascii").lower().removesuffix(".")
    except UnicodeError as exc:
        raise ValueError("URL hostname is not allowed.") from exc
    # DNS names of real services can contain underscores.
    if not all(
        re.fullmatch(r"[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?", label)
        for label in name.split(".")
    ):
        raise ValueError("URL hostname is not allowed.")
    return name


def is_blocked_host_name(host: str) -> bool:
    try:
        name = normalize_host(host)
    except ValueError:
        return True
    if name in {
        "localhost",
        "localhost.localdomain",
        "metadata.google.internal",
    } or name.endswith(".localhost"):
        return True
    if ":" in name:
        try:
            ipaddress.IPv6Address(name)
        except ValueError:
            return True
        return False
    if not all(re.fullmatch(r"[0-9]+|0x[0-9a-f]*", part) for part in name.split(".")):
        return False
    try:
        ipaddress.IPv4Address(_host_spelling(host).removesuffix("."))
    except ValueError:
        return True
    return False


def is_blocked_host(host: str, *, allow_insecure: Optional[bool] = None) -> bool:
    if insecure_egress_allowed() if allow_insecure is None else allow_insecure:
        return False
    if is_blocked_host_name(host):
        return True
    try:
        ip = ipaddress.ip_address(normalize_host(host))
    except ValueError:
        return False
    return is_blocked_ip(ip, allow_insecure=False)


def assert_endpoint_url_allowed(
    url: str, *, allow_insecure: Optional[bool] = None
) -> None:
    """Validate `url` as a config-time gate, discarding the resolved IP.

    Use tenant_client or tenant_egress for the actual request.
    """
    validate_endpoint_url(url, allow_insecure=allow_insecure)


def validate_endpoint_url(url: str, *, allow_insecure: Optional[bool] = None) -> str:
    """Validate `url` and resolve it to a blocked-range-checked literal IP.

    This preflight cannot replace the connect-time check in tenant_client.

    `allow_insecure` defaults to this module's own env-resolved flag; pass it explicitly to
    reuse this guard under a caller's own policy (e.g. a different env-var precedence).
    """
    insecure = insecure_egress_allowed() if allow_insecure is None else allow_insecure
    hostname = checked_url_hostname(url, allow_insecure=insecure)
    return checked_host_addresses(hostname, allow_insecure=insecure)[0]


def checked_url_hostname(url: str, *, allow_insecure: Optional[bool] = None) -> str:
    """Check the scheme, host and user info of `url`, without a lookup. Returns the host."""
    insecure = insecure_egress_allowed() if allow_insecure is None else allow_insecure

    if not url:
        raise ValueError("URL is required.")

    parsed = urlparse(url)
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"}:
        raise ValueError("URL must use http or https.")
    if scheme == "http" and not insecure:
        raise ValueError("URL must use https.")
    if not parsed.netloc:
        raise ValueError("URL must include a host.")
    if parsed.username or parsed.password:
        raise ValueError("URL must not include credentials.")

    hostname = (parsed.hostname or "").lower()
    if not hostname:
        raise ValueError("URL must include a valid hostname.")
    return hostname


def checked_host_addresses(
    host: str, *, allow_insecure: Optional[bool] = None
) -> List[str]:
    """Resolve `host` and return its addresses, when no address it has is blocked."""
    insecure = insecure_egress_allowed() if allow_insecure is None else allow_insecure
    hostname = host.strip("[]").lower()

    if not insecure and is_blocked_host_name(hostname):
        raise ValueError("URL hostname is not allowed.")

    try:
        ip = ipaddress.ip_address(normalize_host(hostname))
    except ValueError:
        ip = None

    if ip is not None:
        if is_blocked_ip(ip, allow_insecure=insecure):
            raise ValueError("URL resolves to a blocked IP range.")
        return [str(ip)]

    try:
        addresses = [
            ipaddress.ip_address(info[4][0])
            for info in socket.getaddrinfo(hostname, None)
        ]
    except socket.gaierror as exc:
        raise ValueError("URL hostname could not be resolved.") from exc

    if not addresses or any(
        is_blocked_ip(addr, allow_insecure=insecure) for addr in addresses
    ):
        raise ValueError("URL resolves to a blocked IP range.")

    return list(dict.fromkeys(str(address) for address in addresses))


# Above the 5 seconds after which a resolver usually asks again.
_LOOKUP_TIMEOUT_SECONDS = 10.0
_LOOKUPS = ThreadPoolExecutor(max_workers=32, thread_name_prefix="agenta-lookup")


def _bound(timeout: Optional[float]) -> float:
    return (
        min(timeout, _LOOKUP_TIMEOUT_SECONDS)
        if timeout is not None
        else _LOOKUP_TIMEOUT_SECONDS
    )


class ResolverTimeout(TimeoutError):
    """A resolution that did not finish, and which of the two waits ran out.

    A `TimeoutError` because every caller already handles one; `saturated` is what they
    read to tell "no thread was free" from "the resolver did not answer".
    """

    def __init__(self, *, saturated: bool, waited: float) -> None:
        self.saturated = saturated
        self.waited = waited
        super().__init__(
            "no resolver thread became free in time"
            if saturated
            else "the resolution did not finish in time"
        )


async def resolve_checked(
    host: str | Callable[[], Any],
    timeout: Optional[float] = None,
    *,
    allow_insecure: Optional[bool] = None,
    queue_timeout: Optional[float] = None,
    executor: Optional[ThreadPoolExecutor] = None,
):
    """Bound DNS work, including a caller's existing validation when given a callback."""
    resolve = (
        host
        if callable(host)
        else partial(checked_host_addresses, host, allow_insecure=allow_insecure)
    )
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        # httpcore also selects TrioBackend in applications running on Trio.
        import trio

        ready = trio.Event()
        token = trio.lowlevel.current_trio_token()
        lookup = (executor or _LOOKUPS).submit(copy_context().run, resolve)

        def done(_):
            try:
                token.run_sync_soon(ready.set)
            except trio.RunFinishedError:
                pass

        lookup.add_done_callback(done)
        with trio.move_on_after(_bound(timeout)):
            await ready.wait()
            return lookup.result()
        raise ResolverTimeout(saturated=lookup.cancel(), waited=_bound(timeout))
    queued_at = monotonic()
    began = loop.create_future()

    def run():
        started = monotonic()
        loop.call_soon_threadsafe(lambda: began.done() or began.set_result(started))
        return resolve()

    running = loop.run_in_executor(executor or _LOOKUPS, copy_context().run, run)
    try:
        # The gateway distinguishes pool saturation from a slow resolver.
        async with asyncio.timeout(_LOOKUP_TIMEOUT_SECONDS):
            if queue_timeout is not None:
                async with asyncio.timeout(queue_timeout):
                    await asyncio.shield(began)
            async with asyncio.timeout(_bound(timeout)):
                return await running
    except TimeoutError:
        saturated = not began.done()
        raise ResolverTimeout(
            saturated=saturated,
            waited=monotonic() - (queued_at if saturated else began.result()),
        ) from None
    finally:
        running.cancel()


_GUARDED_MARK = "_agenta_egress_guarded"
_guarded = ContextVar("agenta_tenant_egress", default=False)
_connection = ContextVar("agenta_connection", default=None)
_refusal_logger = ContextVar("agenta_refusal_logger", default=None)


_LOOKUP_FAILURES = {
    "lookup_timeout": "The address could not be resolved in time.",
    "lookup_failed": "The address could not be resolved.",
}


class EgressRefused(httpx.ConnectError):
    """A tenant request that was not sent. `temporary` says that a later try can work."""

    def __init__(self, rule: str):
        self.rule = rule
        self.temporary = rule in _LOOKUP_FAILURES
        super().__init__(
            _LOOKUP_FAILURES.get(rule, "The address is not allowed."),
        )


@contextmanager
def tenant_egress(*, log_refused=None, policy=None) -> Iterator[None]:
    """Guard httpx requests in the current context, including library-owned clients."""
    install_tenant_egress_guard()
    previous = _policy.set(policy or _policy.get())
    token = _guarded.set(True)
    logger = _refusal_logger.set(log_refused or _refusal_logger.get())
    try:
        yield
    finally:
        _refusal_logger.reset(logger)
        _guarded.reset(token)
        _policy.reset(previous)


def _log(rule, field):
    callback = _refusal_logger.get()
    if callback:
        callback(rule=rule, field=field)


def _refuse_address(exc: ValueError) -> EgressRefused:
    lookup_failed = isinstance(exc.__cause__, socket.gaierror)
    return _refuse("lookup_failed" if lookup_failed else "blocked_address")


def _refuse(rule: str, field: str = "litellm.connection") -> EgressRefused:
    _log(rule, field)
    return EgressRefused(rule)


_PROXY_POOLS = (
    httpcore.AsyncHTTPProxy,
    httpcore.AsyncSOCKSProxy,
    httpcore.HTTPProxy,
    httpcore.SOCKSProxy,
)


_PROXY_TUNNEL = object()


@contextmanager
def _checked_request(transport: Any, request: httpx.Request) -> Iterator[None]:
    try:
        checked_url_hostname(str(request.url))
    except ValueError as exc:
        raise _refuse("endpoint_format", "litellm.request") from exc
    proxy = isinstance(getattr(transport, "_pool", None), _PROXY_POOLS)
    if proxy and not insecure_egress_allowed():
        raise _refuse("forward_proxy", "litellm.request")
    # After CONNECT, httpcore sends directly on the tunnel's HTTP/1.1 or HTTP/2 stream.
    token = _connection.set(_PROXY_TUNNEL if proxy else None)
    try:
        yield
    finally:
        _connection.reset(token)


def _drop_cross_origin_redirect(
    request: httpx.Request, response: httpx.Response
) -> None:
    location = response.headers.get("location")
    if not (300 <= response.status_code < 400) or location is None:
        return
    try:
        target = httpx.URL(location)
        if target.scheme and not target.host:
            target = target.copy_with(host=request.url.host)
        if target.is_relative_url:
            target = request.url.join(target)
    except httpx.InvalidURL:
        del response.headers["location"]
        return
    if (target.scheme, target.raw_host, target.port) == (
        request.url.scheme,
        request.url.raw_host,
        request.url.port,
    ):
        return
    _log(rule="redirect_to_other_host", field="litellm.response")
    del response.headers["location"]


def _mark(guard, original):
    setattr(guard, _GUARDED_MARK, True)
    guard.__wrapped__ = original
    return guard


def _guarded_async_transport(original):
    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if not _guarded.get():
            return await original(self, request)
        with _checked_request(self, request):
            response = await original(self, request)
        try:
            _drop_cross_origin_redirect(request, response)
        except BaseException:
            await response.aclose()
            raise
        return response

    return _mark(handle_async_request, original)


def _guarded_sync_transport(original):
    def handle_request(self, request: httpx.Request) -> httpx.Response:
        if not _guarded.get():
            return original(self, request)
        with _checked_request(self, request):
            response = original(self, request)
        try:
            _drop_cross_origin_redirect(request, response)
        except BaseException:
            response.close()
            raise
        return response

    return _mark(handle_request, original)


_CONNECT_ERRORS = (httpcore.ConnectError, httpcore.ConnectTimeout, OSError)


def _tag_connection(insecure, address):
    connection = _connection.get()
    if connection is not None and connection is not _PROXY_TUNNEL:
        connection._agenta_insecure = insecure
        connection._agenta_peer = address


def _connect_attempts(addresses, timeout):
    deadline = None if timeout is None else monotonic() + timeout
    first_ipv6 = ":" in addresses[0]
    primary = [ip for ip in addresses if (":" in ip) == first_ipv6]
    alternate = [ip for ip in addresses if (":" in ip) != first_ipv6]
    ordered = (
        ip for pair in zip_longest(primary, alternate) for ip in pair if ip is not None
    )
    for index, address in enumerate(ordered):
        left = len(addresses) - index
        remaining = None if deadline is None else deadline - monotonic()
        if remaining is not None and remaining <= 0:
            raise httpcore.ConnectTimeout("Connection deadline expired")
        yield address, None if remaining is None else remaining / left, left == 1


def _guarded_async_connect(original):
    async def connect_tcp(self, host, port, timeout=None, *args, **kwargs):
        if not _guarded.get():
            return await original(self, host, port, timeout, *args, **kwargs)
        insecure = insecure_egress_allowed()
        try:
            addresses = await resolve_checked(host, timeout, allow_insecure=insecure)
        except TimeoutError as exc:
            raise _refuse("lookup_timeout") from exc
        except ValueError as exc:
            raise _refuse_address(exc) from exc
        for address, attempt_timeout, last in _connect_attempts(addresses, timeout):
            try:
                stream = await original(
                    self, address, port, attempt_timeout, *args, **kwargs
                )
            except _CONNECT_ERRORS:
                if last:
                    raise
            else:
                _tag_connection(insecure, address)
                return stream

    return _mark(connect_tcp, original)


def _guarded_sync_connect(original):
    def connect_tcp(self, host, port, timeout=None, *args, **kwargs):
        if not _guarded.get():
            return original(self, host, port, timeout, *args, **kwargs)
        insecure = insecure_egress_allowed()
        lookup = _LOOKUPS.submit(
            copy_context().run, checked_host_addresses, host, allow_insecure=insecure
        )
        try:
            addresses = lookup.result(timeout=_bound(timeout))
        except TimeoutError as exc:
            lookup.cancel()
            raise _refuse("lookup_timeout") from exc
        except ValueError as exc:
            raise _refuse_address(exc) from exc
        for address, attempt_timeout, last in _connect_attempts(addresses, timeout):
            try:
                stream = original(self, address, port, attempt_timeout, *args, **kwargs)
            except _CONNECT_ERRORS:
                if last:
                    raise
            else:
                _tag_connection(insecure, address)
                return stream

    return _mark(connect_tcp, original)


def _async_connection(original):
    async def handle_async_request(self, request):
        if not _guarded.get():
            return await original(self, request)
        token = _connection.set(self)
        try:
            response = await original(self, request)
            response.extensions["agenta_peer"] = getattr(self, "_agenta_peer", None)
            return response
        finally:
            _connection.reset(token)

    return _mark(handle_async_request, original)


def _sync_connection(original):
    def handle_request(self, request):
        if not _guarded.get():
            return original(self, request)
        token = _connection.set(self)
        try:
            response = original(self, request)
            response.extensions["agenta_peer"] = getattr(self, "_agenta_peer", None)
            return response
        finally:
            _connection.reset(token)

    return _mark(handle_request, original)


# Check after the connection lock and HTTP/2 stream queue, even on a reused socket.
def _stale():
    if not _guarded.get():
        return False
    connection = _connection.get()
    insecure = insecure_egress_allowed()
    if connection is _PROXY_TUNNEL:
        return not insecure
    return getattr(connection, "_agenta_insecure", None) is not insecure


def _async_headers(original):
    async def send(self, *args, **kwargs):
        if _stale():
            if isinstance(self, httpcore.AsyncHTTP2Connection):
                # httpcore stops assigning requests and closes after the last stream.
                self._used_all_stream_ids = True
            else:
                await self.aclose()
            raise _refuse("blocked_address")
        return await original(self, *args, **kwargs)

    return _mark(send, original)


def _sync_headers(original):
    def send(self, *args, **kwargs):
        if _stale():
            if isinstance(self, httpcore.HTTP2Connection):
                # httpcore stops assigning requests and closes after the last stream.
                self._used_all_stream_ids = True
            else:
                self.close()
            raise _refuse("blocked_address")
        return original(self, *args, **kwargs)

    return _mark(send, original)


_GUARDS = (
    (httpx.AsyncHTTPTransport, "handle_async_request", _guarded_async_transport),
    (httpx.HTTPTransport, "handle_request", _guarded_sync_transport),
    (httpcore.AnyIOBackend, "connect_tcp", _guarded_async_connect),
    (httpcore.SyncBackend, "connect_tcp", _guarded_sync_connect),
    (httpcore.AsyncHTTPConnection, "handle_async_request", _async_connection),
    (httpcore.HTTPConnection, "handle_request", _sync_connection),
    (httpcore.AsyncHTTP11Connection, "_send_request_headers", _async_headers),
    (httpcore.HTTP11Connection, "_send_request_headers", _sync_headers),
)
if hasattr(httpcore.TrioBackend, "connect_tcp"):
    _GUARDS += ((httpcore.TrioBackend, "connect_tcp", _guarded_async_connect),)
if hasattr(httpcore.HTTP2Connection, "handle_request"):
    _GUARDS += (
        (httpcore.AsyncHTTP2Connection, "_send_request_headers", _async_headers),
        (httpcore.HTTP2Connection, "_send_request_headers", _sync_headers),
    )


def tenant_egress_guarded() -> bool:
    return all(
        getattr(getattr(cls, name, None), _GUARDED_MARK, False)
        for cls, name, _ in _GUARDS
    )


def install_tenant_egress_guard():
    for cls, name, guard in _GUARDS:
        method = getattr(cls, name, None)
        if not callable(method):
            raise RuntimeError(f"Missing tenant egress hook {cls.__name__}.{name}")
        if not getattr(method, _GUARDED_MARK, False):
            setattr(cls, name, guard(method))


class _NoCookies(CookieJar):
    def set_cookie(self, cookie, *args, **kwargs):
        pass


class _TenantClient(httpx.AsyncClient):
    def __init__(self, *, policy=None, **kwargs):
        super().__init__(**kwargs)
        self._policy = policy

    async def send(self, request, **kwargs):
        kwargs["follow_redirects"] = False
        policy = partial(self._policy, request.url) if self._policy else None
        with tenant_egress(policy=policy):
            return await super().send(request, **kwargs)


class _TenantSyncClient(httpx.Client):
    def send(self, request, **kwargs):
        kwargs["follow_redirects"] = False
        with tenant_egress():
            return super().send(request, **kwargs)


def _client_options(kwargs):
    for key in ("proxy", "mounts", "transport"):
        if key in kwargs:
            raise ValueError(f"Tenant clients do not accept {key}")
    # Load CA settings separately so environment proxies stay disabled.
    cafile = os.environ.get("SSL_CERT_FILE") or None
    capath = os.environ.get("SSL_CERT_DIR") or None
    if kwargs.get("verify", True) is True and (cafile or capath):
        kwargs["verify"] = ssl.create_default_context(cafile=cafile, capath=capath)
    return dict(kwargs, trust_env=False, follow_redirects=False, cookies=_NoCookies())


def tenant_client(**kwargs) -> httpx.AsyncClient:
    return _TenantClient(**_client_options(kwargs))


def tenant_sync_client(**kwargs) -> httpx.Client:
    return _TenantSyncClient(**_client_options(kwargs))
