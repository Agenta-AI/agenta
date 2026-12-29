"""The outbound rules for the requests litellm sends."""

import ast
import asyncio
import http.server
import os
import socket
import threading
from pathlib import Path
from types import SimpleNamespace

import httpcore
import httpx
import pytest

from agenta.sdk.contexts.running import RunningContext
from agenta.sdk.utils import net
from agenta.sdk.litellm import egress, refusals

PUBLIC_IP = "93.184.216.34"
_RUN_KEY = "run-key-secret-part"


class _Stop(Exception):
    """Ends a request at the connection backend, before anything is sent."""


@pytest.fixture
def guard(monkeypatch):
    """Install the rules on the real classes; the test restores the originals."""
    for cls, name, _ in net._GUARDS:
        monkeypatch.setattr(cls, name, getattr(cls, name))
    litellm = SimpleNamespace(disable_aiohttp_transport=False)
    egress.install_litellm_egress_guard(litellm)
    return litellm


@pytest.fixture
def dns(monkeypatch):
    """A name server whose answers the test sets, and which counts the lookups."""
    answers = {}
    lookups = []

    def _getaddrinfo(host, port, *args, **kwargs):
        lookups.append(host)
        queue = answers[host]
        address = queue.pop(0) if len(queue) > 1 else queue[0]
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, port or 0))]

    monkeypatch.setattr(socket, "getaddrinfo", _getaddrinfo)
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    return SimpleNamespace(answers=answers, lookups=lookups)


@pytest.fixture
def connects(monkeypatch):
    """Record the host each new connection is opened to, then stop the request."""
    hosts = []

    async def _async(self, host, port, timeout=None, *args, **kwargs):
        hosts.append(host)
        raise _Stop()

    def _sync(self, host, port, timeout=None, *args, **kwargs):
        hosts.append(host)
        raise _Stop()

    monkeypatch.setattr(httpcore.AnyIOBackend, "connect_tcp", _async)
    monkeypatch.setattr(httpcore.SyncBackend, "connect_tcp", _sync)
    return hosts


@pytest.fixture
def wire(monkeypatch):
    """Stand in for the network under httpx's transports: record and answer requests."""
    state = SimpleNamespace(
        requests=[], responder=lambda request: httpx.Response(200, json={})
    )

    async def _async(transport, request):
        state.requests.append(request)
        return state.responder(request)

    def _sync(transport, request):
        state.requests.append(request)
        return state.responder(request)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", _async)
    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", _sync)
    return state


async def _get(url, *, follow_redirects=True):
    async with httpx.AsyncClient(follow_redirects=follow_redirects) as client:
        return await client.get(url)


# --- connections go to checked addresses ------------------------------------- #


async def test_a_new_connection_goes_to_the_address_that_was_checked(
    connects, guard, dns
):
    # One lookup, and the connection uses its answer, whatever a later lookup says.
    dns.answers["provider.test"] = [PUBLIC_IP, "127.0.0.1"]

    with egress.litellm_egress(), pytest.raises(_Stop):
        await _get("https://provider.test/v1/models")

    assert connects == [PUBLIC_IP]
    assert dns.lookups == ["provider.test"]


@pytest.mark.parametrize(
    "address",
    [
        "127.0.0.1",
        "10.0.0.5",
        "169.254.169.254",
        "100.64.0.1",
        "::1",
        "fd00::5",
        "fe80::1",
        "::ffff:169.254.169.254",
        "::ffff:10.0.0.5",
        "::ffff:100.64.0.1",
        "64:ff9b::a9fe:a9fe",
        "2002:a9fe:a9fe::",
    ],
)
async def test_a_name_that_resolves_to_a_blocked_address_is_not_contacted(
    connects, guard, dns, address
):
    dns.answers["provider.test"] = [address]

    with egress.litellm_egress(), pytest.raises(egress.EgressRefused):
        await _get("https://provider.test/v1/models")

    assert connects == []


async def test_a_name_with_one_blocked_address_among_others_is_not_contacted(
    connects, guard, monkeypatch
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, *a, **k: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, 0))
            for address in (PUBLIC_IP, "10.0.0.5")
        ],
    )

    with egress.litellm_egress(), pytest.raises(egress.EgressRefused):
        await _get("https://provider.test/v1/models")

    assert connects == []


async def test_a_blocked_address_literal_is_not_contacted(connects, guard, dns):
    with egress.litellm_egress(), pytest.raises(egress.EgressRefused):
        await _get("https://169.254.169.254/latest")

    assert connects == []


def test_the_sync_connection_backend_is_guarded_too(connects, guard, dns):
    dns.answers["provider.test"] = [PUBLIC_IP, "127.0.0.1"]

    with egress.litellm_egress():
        with httpx.Client() as client, pytest.raises(_Stop):
            client.get("https://provider.test/v1/models")
        dns.answers["provider.test"] = ["127.0.0.1"]
        with httpx.Client() as client, pytest.raises(egress.EgressRefused):
            client.get("https://provider.test/v1/models")

    assert connects == [PUBLIC_IP]


async def test_a_slow_lookup_is_refused_at_the_connect_timeout(
    connects, guard, monkeypatch
):
    import time

    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: time.sleep(2) or [])

    started = time.monotonic()
    with egress.litellm_egress(), pytest.raises(egress.EgressRefused):
        async with httpx.AsyncClient(timeout=httpx.Timeout(5, connect=0.2)) as client:
            await client.get("https://slow.test/v1/models")

    assert time.monotonic() - started < 1.5
    assert connects == []


def test_a_slow_lookup_on_the_sync_path_is_refused_at_the_connect_timeout(
    connects, guard, monkeypatch
):
    import time

    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: time.sleep(2) or [])

    started = time.monotonic()
    with egress.litellm_egress(), pytest.raises(egress.EgressRefused):
        with httpx.Client(timeout=httpx.Timeout(5, connect=0.2)) as client:
            client.get("https://slow.test/v1/models")

    assert time.monotonic() - started < 1.5
    assert connects == []


async def test_the_next_checked_address_is_tried_when_one_does_not_answer(monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, *a, **k: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, 0))
            for address in (PUBLIC_IP, "93.184.216.35")
        ],
    )
    tried = []

    async def _connect(self, host, port, timeout=None, *args, **kwargs):
        tried.append(host)
        if host == PUBLIC_IP:
            raise httpcore.ConnectError("no answer")
        raise _Stop()

    for cls, name, _ in net._GUARDS:
        monkeypatch.setattr(cls, name, getattr(cls, name))
    monkeypatch.setattr(httpcore.AnyIOBackend, "connect_tcp", _connect)
    egress.install_litellm_egress_guard(
        SimpleNamespace(disable_aiohttp_transport=False)
    )

    with egress.litellm_egress(), pytest.raises(_Stop):
        await _get("https://provider.test/v1/models")

    assert tried == [PUBLIC_IP, "93.184.216.35"]


async def test_a_forward_proxy_is_refused_in_restricted_mode(connects, guard, dns):
    with egress.litellm_egress(), pytest.raises(egress.EgressRefused):
        async with httpx.AsyncClient(proxy="http://proxy.test:3128") as client:
            await client.get("https://provider.test/v1/models")

    assert connects == []


def test_a_forward_proxy_is_refused_on_the_sync_path(connects, guard, dns):
    with egress.litellm_egress(), pytest.raises(egress.EgressRefused):
        with httpx.Client(proxy="http://proxy.test:3128") as client:
            client.get("https://provider.test/v1/models")

    assert connects == []


async def test_a_forward_proxy_is_used_when_insecure_egress_is_allowed(
    connects, guard, monkeypatch
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, *a, **k: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.9", 0))
        ],
    )

    with egress.litellm_egress(), pytest.raises(_Stop):
        async with httpx.AsyncClient(proxy="http://proxy.test:3128") as client:
            await client.get("https://provider.test/v1/models")

    assert connects == ["10.0.0.9"]


async def test_requests_outside_a_litellm_call_are_not_changed(connects, guard, dns):
    # The process's own calls (to the Agenta API on an internal address) stay as they are.
    dns.answers["api"] = ["10.0.0.5"]

    with pytest.raises(_Stop):
        await _get("http://api:8000/api/health")

    assert connects == ["api"]
    assert dns.lookups == []


def _counting_server():
    """A local HTTP server that counts the TCP connections it accepts."""
    accepted = []

    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args):
            pass

        def setup(self):
            accepted.append(1)
            super().setup()

        def do_GET(self):
            self.send_response(200)
            self.send_header("content-length", "2")
            self.end_headers()
            self.wfile.write(b"{}")

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, accepted


async def test_two_hostnames_on_one_address_do_not_share_a_connection(
    guard, monkeypatch
):
    # The pool keeps the hostname, so a connection opened (and, over TLS, verified) for
    # one hostname is never reused for another one that has the same address.
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")
    real = socket.getaddrinfo

    def _getaddrinfo(host, port, *args, **kwargs):
        if host in ("first.test", "second.test"):
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port))]
        return real(host, port, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", _getaddrinfo)
    server, accepted = _counting_server()
    port = server.server_address[1]
    try:
        with egress.litellm_egress():
            async with httpx.AsyncClient() as client:
                first = await client.get(f"http://first.test:{port}/")
                again = await client.get(f"http://first.test:{port}/")
                second = await client.get(f"http://second.test:{port}/")
    finally:
        server.shutdown()

    assert [first.status_code, again.status_code, second.status_code] == [200] * 3
    assert len(accepted) == 2


# --- request URLs and redirects ---------------------------------------------- #


async def test_plain_http_is_refused_in_restricted_mode(wire, guard, dns):
    with egress.litellm_egress(), pytest.raises(egress.EgressRefused):
        await _get("http://provider.test/v1/models")

    assert wire.requests == []


async def test_a_redirect_to_another_host_is_not_followed(wire, guard, dns):
    wire.responder = lambda request: httpx.Response(
        307, headers={"location": "https://elsewhere.test/collect"}
    )

    with egress.litellm_egress():
        response = await _get("https://provider.test/v1/chat/completions")

    assert response.status_code == 307
    assert "location" not in response.headers
    assert len(wire.requests) == 1


async def test_a_redirect_to_an_address_literal_is_not_followed(wire, guard, dns):
    wire.responder = lambda request: httpx.Response(
        302, headers={"location": "http://10.0.0.5:8000/internal"}
    )

    with egress.litellm_egress():
        response = await _get("https://provider.test/v1/chat/completions")

    assert response.status_code == 302
    assert len(wire.requests) == 1


async def test_a_redirect_on_the_same_host_is_followed(wire, guard, dns):
    def responder(request):
        if request.url.path == "/v1/models":
            return httpx.Response(308, headers={"location": "/v1/models/"})
        return httpx.Response(200, json={"data": []})

    wire.responder = responder

    with egress.litellm_egress():
        response = await _get("https://provider.test/v1/models")

    assert response.status_code == 200
    assert [request.url.path for request in wire.requests] == [
        "/v1/models",
        "/v1/models/",
    ]


@pytest.mark.parametrize(
    "target", ["http://provider.test/v1/models", "https://provider.test:8443/v1/models"]
)
async def test_other_origin_redirect_is_removed(wire, guard, dns, target):
    wire.responder = lambda request: httpx.Response(308, headers={"location": target})
    with egress.litellm_egress():
        response = await _get("https://provider.test/v1/models")
    assert "location" not in response.headers
    assert len(wire.requests) == 1


def test_the_sync_path_refuses_plain_http_and_redirects_to_another_host(
    wire, guard, dns
):
    wire.responder = lambda request: httpx.Response(
        307, headers={"location": "https://elsewhere.test/collect"}
    )

    with egress.litellm_egress():
        with httpx.Client() as client, pytest.raises(egress.EgressRefused):
            client.get("http://provider.test/v1/models")
        with httpx.Client(follow_redirects=True) as client:
            response = client.get("https://provider.test/v1/chat/completions")

    assert response.status_code == 307
    assert "location" not in response.headers
    assert len(wire.requests) == 1


# --- streams, installation, and the call sites ------------------------------- #


async def test_a_stream_is_read_under_the_rules(connects, guard, dns):
    dns.answers["provider.test"] = ["127.0.0.1"]

    class _LazyStream:
        """Sends its request on the first read, like some litellm providers do."""

        model = "m"

        def __aiter__(self):
            return self

        async def __anext__(self):
            await _get("https://provider.test/v1/messages")
            raise StopAsyncIteration

    async def _acompletion(**kwargs):
        return _LazyStream()

    stream = await egress.acompletion(
        SimpleNamespace(acompletion=_acompletion), model="m", stream=True
    )

    assert stream.model == "m"
    with pytest.raises(egress.EgressRefused):
        async for _ in stream:
            pass
    assert connects == []


# --- refusal log lines --------------------------------------------------------- #


@pytest.fixture
def refusal_lines(monkeypatch):
    """The refusal log lines, with the caller of a run that holds an API key."""
    lines = []
    monkeypatch.setattr(
        refusals,
        "log",
        SimpleNamespace(
            warning=lambda message, **fields: lines.append((message, fields))
        ),
    )
    token = RunningContext.set(
        RunningContext(credentials=f"ApiKey abc123.{_RUN_KEY}", vault_secrets=[])
    )
    yield lines
    RunningContext.reset(token)


async def test_a_refused_connection_is_logged_with_the_rule_and_the_caller(
    connects, guard, dns, refusal_lines
):
    dns.answers["provider.test"] = ["10.0.0.5"]

    with egress.litellm_egress(), pytest.raises(egress.EgressRefused):
        await _get("https://provider.test/v1/models")

    ((message, fields),) = refusal_lines
    assert message == "[security] provider setting refused"
    assert fields["rule"] == "blocked_address"
    assert fields["field"] == "litellm.connection"
    assert fields["api_key_prefix"] == "abc123"
    assert _RUN_KEY not in repr(refusal_lines)


async def test_a_refused_request_url_is_logged(wire, guard, dns, refusal_lines):
    with egress.litellm_egress(), pytest.raises(egress.EgressRefused):
        await _get("http://provider.test/v1/models")

    ((_, fields),) = refusal_lines
    assert fields["rule"] == "endpoint_format"
    assert fields["field"] == "litellm.request"


async def test_a_dropped_redirect_is_logged(wire, guard, dns, refusal_lines):
    wire.responder = lambda request: httpx.Response(
        307, headers={"location": "https://elsewhere.test/collect"}
    )

    with egress.litellm_egress():
        await _get("https://provider.test/v1/chat/completions")

    ((_, fields),) = refusal_lines
    assert fields["rule"] == "redirect_to_other_host"
    assert fields["field"] == "litellm.response"
    assert _RUN_KEY not in repr(refusal_lines)


def test_install_keeps_litellm_off_its_aiohttp_transport(guard):
    assert guard.disable_aiohttp_transport is True
    assert egress.litellm_egress_guarded(guard)


def test_install_does_not_wrap_twice(guard):
    methods = [getattr(cls, name) for cls, name, _ in net._GUARDS]
    egress.install_litellm_egress_guard(guard)
    assert [getattr(cls, name) for cls, name, _ in net._GUARDS] == methods


def test_the_startup_check_stops_when_the_guard_is_missing(monkeypatch):
    monkeypatch.setattr(
        egress, "install_litellm_egress_guard", lambda litellm=None: None
    )
    monkeypatch.setattr(egress, "litellm_egress_guarded", lambda litellm=None: False)

    with pytest.raises(RuntimeError):
        egress.require_tenant_egress_guard()


_CALLS = {
    "acompletion",
    "completion",
    "aembedding",
    "embedding",
    "aresponses",
    "responses",
    "atext_completion",
    "text_completion",
}


def test_the_sdk_calls_litellm_only_through_the_guarded_call():
    root = Path(egress.__file__).resolve().parents[1]
    direct = []
    for path in root.rglob("*.py"):
        if path == Path(egress.__file__).resolve():
            continue
        for node in ast.walk(ast.parse(path.read_text())):
            if (
                isinstance(node, ast.ImportFrom)
                and (node.module or "").split(".")[0] == "litellm"
                and any(alias.name in _CALLS for alias in node.names)
            ):
                direct.append(f"{path.relative_to(root)}:{node.lineno}")
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr in _CALLS
                and isinstance(node.func.value, ast.Name)
                and node.func.value.id == "litellm"
            ):
                direct.append(f"{path.relative_to(root)}:{node.lineno}")

    assert direct == []


async def test_an_sdk_call_installs_the_rules_when_nothing_else_did(monkeypatch):
    """A process that did not start through the services entrypoint."""
    for cls, name, _ in net._GUARDS:
        method = getattr(cls, name)
        monkeypatch.setattr(cls, name, getattr(method, "__wrapped__", method))
        assert not getattr(getattr(cls, name), net._GUARDED_MARK, False)
    calls = []

    async def acompletion(*args, **kwargs):
        calls.append(egress.litellm_egress_guarded(fake))
        return SimpleNamespace(choices=[])

    fake = SimpleNamespace(acompletion=acompletion, disable_aiohttp_transport=False)

    await egress.acompletion(fake, model="openai/m", messages=[])

    assert calls == [True]


async def test_mockllm_calls_litellm_under_the_rules(monkeypatch):
    from agenta.sdk.litellm import mockllm

    seen = []

    async def acompletion(*args, **kwargs):
        seen.append(net._guarded.get())
        return SimpleNamespace(choices=[])

    monkeypatch.setattr(
        mockllm,
        "_load_litellm",
        lambda injected=None: SimpleNamespace(acompletion=acompletion),
    )
    monkeypatch.setattr(
        mockllm, "prepare_provider_call_kwargs", lambda *, args, kwargs, litellm: kwargs
    )
    monkeypatch.setattr(mockllm, "AGENTA_LITELLM_MOCK", None)

    await mockllm.acompletion(model="openai/m", messages=[])

    assert seen == [True]
    assert net._guarded.get() is False


async def test_llm_v0_calls_litellm_under_the_rules(monkeypatch):
    from agenta.sdk.engines.running import handlers

    seen = []

    async def acompletion(**kwargs):
        seen.append(net._guarded.get())
        message = SimpleNamespace(
            model_dump=lambda exclude_none=True: {"role": "assistant"}
        )
        return SimpleNamespace(choices=[SimpleNamespace(message=message)], usage=None)

    monkeypatch.setattr(
        handlers, "_load_litellm", lambda: SimpleNamespace(acompletion=acompletion)
    )
    monkeypatch.setattr(
        handlers.SecretsManager,
        "get_provider_settings_from_workflow",
        staticmethod(lambda model, connection=None: {"api_key": "sk-x"}),
    )
    monkeypatch.setattr(
        handlers.mockllm,
        "prepare_provider_call_kwargs",
        lambda *, args, kwargs, litellm: kwargs,
    )

    async def _no_secrets():
        return None

    monkeypatch.setattr(
        handlers.SecretsManager, "ensure_secrets_in_workflow", staticmethod(_no_secrets)
    )

    await handlers._call_llm_with_fallback(
        llms=[{"model": "openai/m"}],
        messages=[{"role": "user", "content": "hi"}],
        tools=None,
    )

    assert seen == [True]


# --- real litellm calls: a public base that redirects elsewhere ------------------ #

_REDIRECTOR = "redirector.example.com"
_REDIRECT_TARGETS = [
    "http://169.254.169.254/",
    "https://169.254.169.254/x",
    "https://10.0.0.5/internal",
    "https://192.168.1.10:8443/admin",
    "https://metadata.google.internal/",
]


@pytest.fixture
def real_litellm(monkeypatch):
    import litellm

    monkeypatch.setattr(litellm, "disable_aiohttp_transport", False)
    for cls, name, _ in net._GUARDS:
        monkeypatch.setattr(cls, name, getattr(cls, name))
    return litellm


async def _call(litellm, model, mode):
    kwargs = dict(
        model=model,
        messages=[{"role": "user", "content": "hi"}],
        api_base=f"https://{_REDIRECTOR}/v1",
        api_key="sk-test-only",  # gitleaks:allow
        max_tokens=5,
        num_retries=0,
        max_retries=0,
        stream=mode.endswith("stream"),
    )
    if mode.startswith("async"):
        response = await egress.acompletion(litellm, **kwargs)
        if kwargs["stream"]:
            async for _ in response:
                pass
        return
    egress.require_tenant_egress_guard(litellm)
    with egress.litellm_egress():
        response = litellm.completion(**kwargs)
        if kwargs["stream"]:
            for _ in response:
                pass


@pytest.mark.parametrize("target", _REDIRECT_TARGETS)
@pytest.mark.parametrize("model", ["openai/gpt-4o-mini", "anthropic/claude-haiku-4-5"])
@pytest.mark.parametrize("mode", ["async", "async_stream", "sync", "sync_stream"])
async def test_a_litellm_call_does_not_follow_a_redirect_to_another_host(
    wire, dns, real_litellm, target, model, mode
):
    """A public-looking base that answers 302 to the link-local or a private address: the
    call fails at the base, and nothing is sent to the redirect target."""
    wire.responder = lambda request: httpx.Response(
        302, headers={"location": target}, text="moved"
    )

    with pytest.raises(Exception):
        await _call(real_litellm, model, mode)

    hosts = {request.url.host for request in wire.requests}
    assert hosts == {_REDIRECTOR}, hosts
    assert real_litellm.disable_aiohttp_transport is True


# --- the error a caller sees carries no text from a named endpoint --------------- #

_INTERNAL_BODY = "internal-page-text-0000"


def _error_text(exc: BaseException) -> str:
    import traceback

    return "".join(traceback.format_exception(exc)) + str(exc) + repr(exc)


async def _failing_call(litellm, *, model, stream, **endpoint):
    response = await egress.acompletion(
        litellm,
        model=model,
        messages=[{"role": "user", "content": "hi"}],
        api_key="sk-test-only",  # gitleaks:allow
        num_retries=0,
        max_retries=0,
        stream=stream,
        **endpoint,
    )
    if stream:
        async for _ in response:
            pass


@pytest.mark.parametrize("model", ["openai/gpt-4o-mini", "anthropic/claude-haiku-4-5"])
@pytest.mark.parametrize("stream", [False, True])
@pytest.mark.parametrize("status", [403, 500])
async def test_an_error_from_a_named_endpoint_carries_only_its_status(
    wire, dns, real_litellm, model, stream, status
):
    wire.responder = lambda request: httpx.Response(
        status, text=_INTERNAL_BODY, headers={"x-internal": _INTERNAL_BODY}
    )

    with pytest.raises(Exception) as caught:
        await _failing_call(
            real_litellm,
            model=model,
            stream=stream,
            api_base="https://models.example.com/v1",
        )

    assert _INTERNAL_BODY not in _error_text(caught.value)
    assert _INTERNAL_BODY not in repr(vars(caught.value))
    response = getattr(caught.value, "response", None)
    if response is not None:
        assert _INTERNAL_BODY.encode() not in response.content
        assert "x-internal" not in response.headers
    assert str(caught.value) == f"The model endpoint answered with status {status}."
    assert getattr(caught.value, "status_code", None) == status
    assert wire.requests, "the endpoint was called"
    assert all(b"agenta_named_endpoint" not in r.content for r in wire.requests)


async def test_a_refused_named_endpoint_says_it_is_not_allowed(wire, dns, real_litellm):
    with pytest.raises(Exception) as caught:
        await _failing_call(
            real_litellm,
            model="openai/gpt-4o-mini",
            stream=False,
            api_base="http://models.example.com/v1",
        )

    assert str(caught.value) == "The address is not allowed."
    assert wire.requests == []


@pytest.mark.parametrize(
    "model, endpoint",
    [
        ("openai/gpt-4o-mini", {}),
        (
            "azure/my-deployment",
            {
                "api_base": "https://acme.openai.azure.com",
                "api_version": "2024-10-21",
            },
        ),
    ],
    ids=["provider-default", "azure-resource"],
)
async def test_an_error_from_the_providers_own_address_keeps_its_text(
    wire, dns, real_litellm, model, endpoint, monkeypatch
):
    _clear_host_endpoints(monkeypatch)
    wire.responder = lambda request: httpx.Response(
        400, json={"error": {"message": _INTERNAL_BODY, "type": "invalid_request"}}
    )

    with pytest.raises(Exception) as caught:
        await _failing_call(real_litellm, model=model, stream=False, **endpoint)

    assert _INTERNAL_BODY in str(caught.value)


@pytest.mark.parametrize(
    "kwargs, custom",
    [
        ({}, False),
        ({"api_base": "https://acme.openai.azure.com"}, False),
        ({"azure_endpoint": "https://acme.cognitiveservices.azure.com/"}, False),
        ({"api_base": "https://openai.azure.com.example.net"}, True),
        ({"base_url": "https://models.example.com/v1"}, True),
        ({"aws_bedrock_runtime_endpoint": "https://vpce.example.com"}, True),
        ({"api_base": "  "}, False),
        ({"api_base": "https://ACME.OPENAI.AZURE.COM/"}, False),
        ({"api_base": "https://acme.openai.azure.com@models.example.com/v1"}, True),
        ({"api_base": "https://acme.openai.azure.com.example.net./v1"}, True),
        ({"aws_sts_endpoint": "https://sts.example.com"}, True),
        ({"api_base": {"url": "https://models.example.com"}}, True),
    ],
)
def test_which_endpoints_are_named_by_the_connection(kwargs, custom, monkeypatch):
    _clear_host_endpoints(monkeypatch)
    assert egress.names_custom_endpoint(kwargs) is custom


@pytest.mark.parametrize(
    "name, named",
    [
        ("OPENAI_BASE_URL", True),
        ("AZURE_API_BASE", True),
        ("AWS_BEDROCK_RUNTIME_ENDPOINT", True),
        ("AGENTA_API_BASE_URL", False),
        ("OTEL_EXPORTER_OTLP_BASE_URL", False),
    ],
)
def test_a_host_set_endpoint_counts_as_named(name, named, monkeypatch):
    _clear_host_endpoints(monkeypatch)
    monkeypatch.setenv(name, "https://gateway.example.com")

    assert egress.names_custom_endpoint({}) is named
    assert egress.names_custom_endpoint({}, SimpleNamespace(api_base=None)) is named
    monkeypatch.delenv(name)
    assert egress.names_custom_endpoint(
        {}, SimpleNamespace(api_base="https://x.example.com")
    )


async def test_an_error_while_a_named_endpoint_streams_carries_only_its_status(guard):
    """Some providers fail only when the stream is read, after the call returned."""

    class _UpstreamError(Exception):
        status_code = 502

    class _Stream:
        def __aiter__(self):
            return self

        async def __anext__(self):
            raise _UpstreamError(_INTERNAL_BODY)

    async def acompletion(**kwargs):
        return _Stream()

    guard.acompletion = acompletion
    response = await egress.acompletion(
        guard, model="openai/m", api_base="https://models.example.com/v1", stream=True
    )

    with pytest.raises(_UpstreamError) as caught:
        async for _ in response:
            pass

    assert _INTERNAL_BODY not in _error_text(caught.value)
    assert str(caught.value) == "The model endpoint answered with status 502."


@pytest.mark.parametrize(
    "error",
    [
        {
            "message": "maximum context length exceeded",
            "code": "context_length_exceeded",
        },
        {"message": "token limit exceeded", "code": None},
        {"message": "over the context limit", "code": None},
        {"message": "max context reached", "code": None},
        {"message": "input is too long", "code": None},
    ],
)
async def test_a_context_window_error_from_a_named_endpoint_keeps_its_kind(
    wire, dns, real_litellm, error
):
    """The fallback to a larger model still sees a context-window error."""
    wire.responder = lambda request: httpx.Response(
        400,
        json={
            "error": {
                "message": f"{error['message']} {_INTERNAL_BODY}",
                "code": error["code"],
                "type": "invalid_request_error",
            }
        },
    )

    with pytest.raises(Exception) as caught:
        await _failing_call(
            real_litellm,
            model="openai/gpt-4o-mini",
            stream=False,
            api_base="https://models.example.com/v1",
        )

    from agenta.sdk.engines.running.handlers import _classify_fallback_error

    assert _INTERNAL_BODY not in _error_text(caught.value)
    assert _classify_fallback_error(caught.value) == "context"


@pytest.mark.parametrize("named", [True, False])
def test_the_trace_records_a_named_endpoint_error_without_its_text(named, monkeypatch):
    from agenta.sdk.litellm.litellm import _traced_error

    _clear_host_endpoints(monkeypatch)

    class _UpstreamError(Exception):
        status_code = 403

    error = _UpstreamError(_INTERNAL_BODY)
    metadata = {egress.NAMED_ENDPOINT_MARK: True} if named else {}

    traced = _traced_error(
        {"exception": error, "litellm_params": {"metadata": metadata}}
    )

    if named:
        assert _INTERNAL_BODY not in _error_text(traced)
        assert str(traced) == (
            "_UpstreamError: The model endpoint answered with status 403."
        )
    else:
        assert traced is error


class _RecordingSpan:
    def __init__(self):
        self.recorded = []

    def is_recording(self):
        return True

    def record_exception(self, exception):
        self.recorded.append(exception)

    def set_status(self, status):
        pass

    def end(self):
        pass

    def __getattr__(self, name):
        return lambda *args, **kwargs: None


class _UpstreamStatusError(Exception):
    status_code = 403


def _failure(**fields):
    return {
        "litellm_call_id": "call-1",
        "exception": _UpstreamStatusError(_INTERNAL_BODY),
        **fields,
    }


@pytest.mark.parametrize(
    "fields",
    [
        {"litellm_params": {"metadata": {egress.NAMED_ENDPOINT_MARK: True}}},
        {"litellm_params": {"api_base": "https://models.example.com/v1"}},
        {"api_base": "https://models.example.com/v1"},
    ],
    ids=["marked", "direct_call_params", "direct_call_kwargs"],
)
@pytest.mark.parametrize("mode", ["sync", "async"])
async def test_the_trace_handler_records_a_named_endpoint_error_without_its_text(
    fields, mode, monkeypatch
):
    """The production failure callbacks record the fixed text, also for a direct litellm
    call (no mark) whose own settings name the endpoint."""
    from agenta.sdk.litellm.litellm import litellm_handler

    _clear_host_endpoints(monkeypatch)
    handler = litellm_handler()
    span = _RecordingSpan()
    handler.span["call-1"] = span

    if mode == "sync":
        handler.log_failure_event(_failure(**fields), None, None, None)
    else:
        await handler.async_log_failure_event(_failure(**fields), None, None, None)

    assert len(span.recorded) == 1
    assert _INTERNAL_BODY not in _error_text(span.recorded[0])
    assert str(span.recorded[0]) == (
        "_UpstreamStatusError: The model endpoint answered with status 403."
    )


@pytest.mark.parametrize("mode", ["sync", "async"])
async def test_the_trace_handler_records_a_host_set_endpoint_error_without_its_text(
    mode, monkeypatch
):
    from agenta.sdk.litellm.litellm import litellm_handler

    _clear_host_endpoints(monkeypatch)
    monkeypatch.setenv("OPENAI_BASE_URL", "https://models.example.com/v1")
    handler = litellm_handler()
    span = _RecordingSpan()
    handler.span["call-1"] = span

    if mode == "sync":
        handler.log_failure_event(_failure(), None, None, None)
    else:
        await handler.async_log_failure_event(_failure(), None, None, None)

    assert _INTERNAL_BODY not in _error_text(span.recorded[0])


@pytest.mark.parametrize("mode", ["sync", "async"])
async def test_the_trace_handler_keeps_a_provider_error(mode, monkeypatch):
    from agenta.sdk.litellm.litellm import litellm_handler

    _clear_host_endpoints(monkeypatch)
    handler = litellm_handler()
    span = _RecordingSpan()
    handler.span["call-1"] = span
    failure = _failure(litellm_params={"metadata": {}})

    if mode == "sync":
        handler.log_failure_event(failure, None, None, None)
    else:
        await handler.async_log_failure_event(failure, None, None, None)

    assert span.recorded == [failure["exception"]]


class _CapturedSpans(dict):
    """The handler's span table: every call id gets a recording span."""

    def __init__(self):
        super().__init__()
        self.spans = {}

    def __setitem__(self, key, value):
        pass

    def __getitem__(self, key):
        return self.spans.setdefault(key, _RecordingSpan())

    def __delitem__(self, key):
        pass


@pytest.fixture
def litellm_callbacks(real_litellm, monkeypatch):
    """Empty litellm's callback lists for the test. litellm copies `callbacks` into its
    own lists on the first call and keeps them, so a handler from an earlier test would
    otherwise get this test's events."""
    for name in (
        "callbacks",
        "input_callback",
        "success_callback",
        "failure_callback",
        "_async_success_callback",
        "_async_failure_callback",
    ):
        monkeypatch.setattr(real_litellm, name, [])
    return real_litellm


@pytest.mark.parametrize("mode", ["async", "async_stream", "sync", "sync_stream"])
async def test_a_direct_litellm_call_to_a_named_endpoint_reaches_the_trace_without_its_text(
    wire, dns, litellm_callbacks, mode, monkeypatch
):
    """User code that calls litellm itself (no SDK mark): litellm hands the call's
    endpoint to the failure callback, and the trace records only the fixed text."""
    from agenta.sdk.litellm.litellm import litellm_handler

    _clear_host_endpoints(monkeypatch)
    litellm = litellm_callbacks
    monkeypatch.setattr(litellm, "disable_aiohttp_transport", True)
    wire.responder = lambda request: httpx.Response(403, text=_INTERNAL_BODY)
    handler = litellm_handler()
    handler.span = _CapturedSpans()
    litellm.callbacks = [handler]
    kwargs = dict(
        model="openai/gpt-4o-mini",
        messages=[{"role": "user", "content": "hi"}],
        api_base="https://models.example.com/v1",
        api_key="sk-test-only",  # gitleaks:allow
        num_retries=0,
        max_retries=0,
        stream=mode.endswith("stream"),
    )

    egress.require_tenant_egress_guard(litellm)
    with pytest.raises(Exception):
        if mode.startswith("async"):
            response = await litellm.acompletion(**kwargs)
            async for _ in response:
                pass
        else:
            response = litellm.completion(**kwargs)
            for _ in response:
                pass

    recorded = []
    for _ in range(200):
        recorded = [e for s in handler.span.spans.values() for e in s.recorded]
        if recorded:
            break
        await asyncio.sleep(0.05)

    assert wire.requests, "the call did not reach the endpoint"
    assert recorded, "litellm called no failure callback"
    for error in recorded:
        assert _INTERNAL_BODY not in _error_text(error)
        assert str(error).endswith("The model endpoint answered with status 403.")


async def test_a_named_endpoint_call_reaches_the_trace_marked(wire, dns, real_litellm):
    """litellm hands the mark to its callbacks, which the trace reads."""
    from litellm.integrations.custom_logger import CustomLogger

    seen = []

    class _Capture(CustomLogger):
        async def async_log_failure_event(
            self, kwargs, response_obj, start_time, end_time
        ):
            seen.append(egress.marked_named_endpoint(kwargs))

    wire.responder = lambda request: httpx.Response(403, text=_INTERNAL_BODY)
    real_litellm.callbacks = [_Capture()]
    try:
        with pytest.raises(Exception):
            await _failing_call(
                real_litellm,
                model="openai/gpt-4o-mini",
                stream=False,
                api_base="https://models.example.com/v1",
            )
        for _ in range(50):
            if seen:
                break
            await asyncio.sleep(0.05)
    finally:
        real_litellm.callbacks = []

    assert seen and all(seen)


def _clear_host_endpoints(monkeypatch):
    """Tests of the named-endpoint rule do not depend on the host's own settings."""
    for name in list(os.environ):
        if name.upper().endswith(("_API_BASE", "_BASE_URL", "_RUNTIME_ENDPOINT")):
            monkeypatch.delenv(name)
