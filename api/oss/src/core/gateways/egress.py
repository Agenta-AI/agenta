"""Gateway preflight and connect-time checks use the gateway's own egress policy."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import partial
from typing import Any, Callable, Mapping, Optional, Set
from urllib.parse import urlparse

import httpx
from agenta.sdk.utils.net import (
    ResolverTimeout as ResolverTimeout,
    resolve_checked,
    tenant_client,
)

from oss.src.core.gateways.dtos import (
    forwardable_request_headers,
    no_cookie_jar,
    outbound_headers,
)
from oss.src.core.webhooks.utils import (
    resolve_validated_ip,
    validate_url_format_and_literal_ip,
)
from oss.src.utils.env import env
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)


class EgressRefusedError(ValueError):
    """The egress boundary refused a target.

    A `ValueError` so a caller that already handles the resolver's own refusals keeps
    working. `unresolvable` separates a DNS typo from a security rejection without anyone
    matching on the message text, and `saturated` separates both from the gateway having
    had no resolver thread free, which says nothing about the address at all (D83).
    """

    def __init__(
        self,
        *,
        url: str,
        detail: str,
        unresolvable: bool = False,
        saturated: bool = False,
    ) -> None:
        self.url = url
        self.detail = detail
        self.unresolvable = unresolvable
        self.saturated = saturated
        super().__init__(detail)

    @property
    def relay_detail(self) -> str:
        """The wording an adapter surfaces, keeping a typo distinct from a refusal.

        Mirrors the runner (`services/runner/src/engines/sandbox_agent/mcp.ts`).
        """
        if self.unresolvable or self.saturated:
            return self.detail
        return f"blocked target: {self.detail}"


@dataclass(frozen=True)
class EgressTarget:
    """A checked, pinned target and the headers that may travel with it."""

    url: str
    headers: httpx.Headers
    original_url: str = ""
    # Preflight only. The client checks every new connection.
    pinned_address: Optional[str] = None

    @property
    def pinned(self) -> bool:
        return self.pinned_address is not None


def exempt_hosts() -> Set[str]:
    """Hostnames an operator has taken responsibility for, which skip the guard.

    Two sources, both operator environment and neither reachable from tenant data:

    * `AGENTA_MCP_GATEWAY_HOST_ALLOWLIST` (`env.mcp_gateway.host_allowlist`) is the existing
      escape hatch so a self-hoster can reach one known internal server without disabling the
      guard globally. It mirrors the runner's `AGENTA_AGENT_MCPS_HOST_ALLOWLIST`. The name is
      MCP-specific for historical reasons; both planes honour it now that the boundary is one
      module.
    * The development mock upstreams, and only while `AGENTA_GATEWAYS_MOCKS_ENABLED` is on.
      They are compose services on the private Docker network, so the acceptance suites that
      dial them would otherwise be refused by exactly the check they are meant to leave
      intact. A tenant cannot reach this branch: the flag is operator environment, off by
      default, and the host must equal the one the operator configured in
      `AGENTA_MOCK_LLM_GATEWAY_URL` / `AGENTA_MOCK_MCP_GATEWAY_URL`. A tenant registering
      that same hostname reaches the operator's own mock container and nothing else.
    """
    hosts = {host.strip().lower() for host in env.mcp_gateway.host_allowlist}
    hosts.discard("")

    if env.mock_gateways.enabled:
        for url in (env.mock_gateways.llm_url, env.mock_gateways.mcp_url):
            host = (urlparse(url).hostname or "").lower()
            if host:
                hosts.add(host)

    return hosts


# Name resolution runs on a pool of this module's own, not the loop's default one.
#
# `asyncio.to_thread` hands work to the executor the event loop shares with every other
# offloaded call in the process. `getaddrinfo` blocks with no timeout of its own, so a
# resolver that stops answering parks a worker there for as long as the operating system
# takes to give up, and enough of them starve work that has nothing to do with the
# gateway. Bounding the wait releases the coroutine and does not release the worker, which
# is the part the first attempt at this overstated (M18).
#
# A pool of our own contains that for the check before a call. The check at the connection
# runs on the lookup threads of `agenta.sdk.utils.net`, which every outbound client shares.
#
# But the wait is then two waits, and they are two different failures. One bound covering
# both charged the queue to the resolution: with every thread busy, a request whose address
# resolves in a millisecond was told "the address could not be resolved in time", which is
# a sentence about the address and an answer nobody can act on. The operator's problem is
# that the gateway is saturated, and nothing said so (D83).
#
# So there are two bounds. The first is how long a resolution may wait for a thread, and
# running out of it frees the queue slot and refuses as a busy gateway. The second is how
# long the resolution itself may take once it starts, and it starts counting then, so a
# slow resolver is judged on its own time rather than on somebody else's.
_RESOLVER_THREADS = 8
_RESOLVE_QUEUE_TIMEOUT_SECONDS = 1.0
_RESOLVE_TIMEOUT_SECONDS = 5.0

_resolver_pool: Optional[ThreadPoolExecutor] = None


def _resolver_executor() -> ThreadPoolExecutor:
    global _resolver_pool
    if _resolver_pool is None:
        _resolver_pool = ThreadPoolExecutor(
            max_workers=_RESOLVER_THREADS, thread_name_prefix="gateway-resolver"
        )
    return _resolver_pool


async def resolve_offloaded(
    resolve: Callable[[], Any],
    *,
    timeout: Optional[float] = None,
) -> Any:
    """Run one blocking resolution off the event loop, with a bound on each wait.

    Raises :class:`ResolverTimeout` when either bound fires. Every caller turns that into
    its own refusal, because what "could not resolve in time" means differs: a relay
    cannot proceed, and the registration check has a conservative answer it can give.
    """
    return await resolve_checked(
        resolve,
        timeout=_RESOLVE_TIMEOUT_SECONDS if timeout is None else timeout,
        queue_timeout=_RESOLVE_QUEUE_TIMEOUT_SECONDS,
        executor=_resolver_executor(),
    )


async def open_egress(
    url: str,
    *,
    caller_headers: Optional[Mapping[str, str]] = None,
    beneath_caller: Optional[Mapping[str, str]] = None,
    above_caller: Optional[Mapping[str, str]] = None,
) -> EgressTarget:
    """Check, pin and dress one outbound call. Raises :class:`EgressRefusedError`.

    `caller_headers` are the request headers of whoever called the gateway. They are always
    reduced to the allowlist in `core/gateways/dtos.py` before they travel, so no call site
    can forward them whole. `beneath_caller` and `above_caller` are the gateway's own layers;
    the planes disagree about where the caller sits (the MCP relay lets a caller override an
    endpoint header, the LLM relay does not), so the order is the call site's to state, while
    what is admitted at all is not.
    """
    headers = outbound_headers(
        beneath_caller,
        forwardable_request_headers(caller_headers or {}),
        above_caller,
    )
    headers.pop("host", None)

    hostname = (urlparse(url).hostname or "").lower()
    if hostname and hostname in exempt_hosts():
        return EgressTarget(url=url, headers=headers, original_url=url)

    try:
        # getaddrinfo blocks, and both relay planes are on the request path. The flag is
        # read per call, not captured at import, so an operator's value is the one in force
        # and a test can pin it.
        address = await resolve_offloaded(
            partial(
                resolve_validated_ip,
                url,
                allow_insecure=env.gateway_egress.insecure_allowed,
                label="Upstream URL",
            )
        )
    except TimeoutError as exc:
        # Refused rather than awaited. This runs on the relay path every gateway call
        # takes, and it had no bound at all: one address whose resolver hangs held a
        # request open for as long as the resolver did (M18).
        saturated = getattr(exc, "saturated", False)
        log.warning(
            "[gateways] resolving an upstream address timed out",
            timeout=(
                _RESOLVE_QUEUE_TIMEOUT_SECONDS
                if saturated
                else _RESOLVE_TIMEOUT_SECONDS
            ),
            # Which wait ran out, and for how long. Saturation is an operator's problem
            # with the deployment, not the caller's with the address, and the two used to
            # be reported with the same sentence (D83).
            saturated=saturated,
            waited=round(getattr(exc, "waited", 0.0), 3),
            resolver_threads=_RESOLVER_THREADS,
        )
        raise EgressRefusedError(
            url=url,
            detail=(
                "the gateway had no resolver free in time"
                if saturated
                else "the address could not be resolved in time"
            ),
            unresolvable=not saturated,
            saturated=saturated,
        ) from exc
    except ValueError as exc:
        message = str(exc)
        raise EgressRefusedError(
            url=url,
            detail=message,
            unresolvable="could not be resolved" in message,
        ) from exc

    return EgressTarget(
        url=url,
        headers=headers,
        original_url=url,
        pinned_address=address,
    )


def validate_egress_url_format(url: str, *, label: str = "URL") -> None:
    """Check a URL at save time under the policy :func:`open_egress` will enforce at call
    time. Raises `ValueError`.

    One policy, asked twice. Registration used to run this check under the webhook flag
    while the relay ran it under the gateway one, and on the defaults the two shipped with
    then (`AGENTA_INSECURE_EGRESS_ALLOWED` open, `AGENTA_GATEWAYS_INSECURE_EGRESS_ALLOWED`
    closed) they disagreed about the same address: a plain-http or private URL was accepted
    into a tenant's endpoint list and then refused by every call made to it, which is a
    saved endpoint that cannot be used. Both questions are answered here instead, from
    `env.gateway_egress.insecure_allowed` and :func:`exempt_hosts`, so a self-hoster who
    opens the gateway flag gets a save and a call that agree.

    No name resolution, deliberately, which is what keeps this separate from
    :func:`open_egress` rather than a thin wrapper over it. A save-time resolve would refuse
    a hostname that is merely unreachable for the minute the form is submitted in, and it
    would settle nothing anyway: the address a name carries at save time is not the address
    it carries at call time, which is the whole reason `open_egress` resolves and pins per
    call. A hostname that is not a literal IP is therefore deferred to the boundary, exactly
    as `validate_url_format_and_literal_ip`'s own docstring describes.
    """
    hostname = (urlparse(url).hostname or "").lower()
    if hostname and hostname in exempt_hosts():
        return

    validate_url_format_and_literal_ip(
        url,
        # Read per call, never captured at import, so an operator's value is the one in
        # force and a test can pin it — the same rule `open_egress` follows.
        allow_insecure=env.gateway_egress.insecure_allowed,
        label=label,
    )


def egress_client(
    *,
    timeout: Optional[float] = None,
    transport: Optional[httpx.BaseTransport] = None,
) -> httpx.AsyncClient:
    """Apply gateway policy even when a pooled connection is reused."""
    if isinstance(transport, httpx.AsyncHTTPTransport):
        raise ValueError("egress_client opens its own connections")
    if transport is not None:
        # In-process transports used by adapter tests.
        return httpx.AsyncClient(
            timeout=timeout,
            transport=transport,
            trust_env=False,
            cookies=no_cookie_jar(),
            follow_redirects=False,
        )
    return tenant_client(timeout=timeout, policy=_gateway_policy)


def _gateway_policy(url: httpx.URL) -> bool:
    return env.gateway_egress.insecure_allowed or url.host in exempt_hosts()


# --- reading a streamed response without lying about what was read ------------- #

# Headers that describe the body as it travelled, not the bytes a caller now holds.
# `aiter_bytes` yields DECODED bytes, so carrying these forward tells the next reader to
# decode what is already decoded: a gzip-encoded document came back as a `DecodingError`
# the moment anything touched `.content`, and every real MCP server compresses. The mock
# upstreams do not, which is why nothing here caught it.
_ENCODED_BODY_HEADERS = ("content-encoding", "content-length", "transfer-encoding")


def decoded_response(response: httpx.Response, body: bytes) -> httpx.Response:
    """Rebuild a streamed response around the bytes that were actually read.

    Callers that cap a response read it themselves and cannot hand the original object
    on, because its stream is spent. This gives them one that carries the same status and
    the same meaningful headers over the decoded bytes, with the three that would
    misdescribe them removed. `content-type` is kept: it is what tells a reader whether
    the payload is JSON or an event stream.
    """
    headers = httpx.Headers(response.headers)
    for name in _ENCODED_BODY_HEADERS:
        if name in headers:
            del headers[name]
    return httpx.Response(
        status_code=response.status_code, headers=headers, content=body
    )


# --- how an outbound call failed, without quoting the failure ------------------ #

# `str(httpx.RequestError)` is not safe to show a caller. h11 validates the request we
# built, and its refusal quotes the offending bytes: a stored credential whose value
# carries a byte h11 rejects — a trailing newline on a pasted key is the ordinary way to
# get one — comes back as `Illegal header value b'Bearer <the key>'`. Nine call sites
# across both planes copied that text onto a caller-visible `detail`, so the relay handed
# the sandbox the credential it was refusing to send (OR86).
#
# The exception is therefore never quoted. It is classified into this closed vocabulary,
# and the caller gets the sentence beside it. Each entry also says whether the exception's
# own text may be logged: an application log is not a caller, but it is not a vault either,
# and two of these classes quote bytes we built or bytes an upstream returned.
_TRANSPORT_FAILURES: tuple = (
    # (exception class, cause, caller-visible sentence, text safe to log)
    (
        httpx.TimeoutException,
        "timeout",
        "The upstream did not answer in time.",
        True,
    ),
    (
        httpx.LocalProtocolError,
        "request_rejected",
        "The request could not be sent to the upstream. Check the connection's stored "
        "credential and headers for stray characters.",
        # h11's message quotes the header or body bytes it refused, which is exactly the
        # credential. Never logged, not even server-side.
        False,
    ),
    (
        httpx.RemoteProtocolError,
        "protocol_error",
        "The upstream did not speak HTTP correctly.",
        # Quotes bytes the upstream sent, which may echo what it was sent.
        False,
    ),
    (
        httpx.ProxyError,
        "proxy_error",
        "The proxy refused the connection to the upstream.",
        True,
    ),
    (
        httpx.UnsupportedProtocol,
        "unsupported_protocol",
        "The upstream address does not name a protocol the gateway can speak.",
        True,
    ),
    (
        httpx.ConnectError,
        "connect_error",
        "The upstream could not be reached.",
        True,
    ),
    (
        httpx.TooManyRedirects,
        "too_many_redirects",
        "The upstream redirected too many times.",
        True,
    ),
    # The remaining `TransportError` leaves: ReadError, WriteError, CloseError. Their text
    # is an OS-level socket message, but they are the catch-all rather than a named case,
    # so they are not logged verbatim either.
    (
        httpx.RequestError,
        "transport_error",
        "The gateway could not complete the request to the upstream.",
        False,
    ),
)


@dataclass(frozen=True)
class UpstreamTransportFailure:
    """A transport failure, described without quoting the exception.

    `detail` is caller-visible and is one of a closed set of sentences; it never contains
    the exception's text, the request's headers or the request's body.
    """

    cause: str
    detail: str


def classify_transport_error(exc: httpx.RequestError) -> UpstreamTransportFailure:
    """Describe an `httpx.RequestError` for a caller, and log what is safe to log.

    Call this instead of `str(exc)` at every site that turns a transport failure into an
    error a caller reads. The exception itself stays available through `raise ... from exc`
    for anything that inspects the chain in-process.
    """
    for kind, cause, detail, loggable in _TRANSPORT_FAILURES:
        if isinstance(exc, kind):
            if loggable:
                log.warning(
                    "[gateways] upstream transport failure",
                    cause=cause,
                    error_class=type(exc).__name__,
                    error=str(exc),
                )
            else:
                # The class and the cause only. The text may quote the credential.
                log.warning(
                    "[gateways] upstream transport failure",
                    cause=cause,
                    error_class=type(exc).__name__,
                )
            return UpstreamTransportFailure(cause=cause, detail=detail)
    raise AssertionError(  # pragma: no cover - the table ends at `RequestError`
        f"unclassified transport error: {type(exc).__name__}"
    )
