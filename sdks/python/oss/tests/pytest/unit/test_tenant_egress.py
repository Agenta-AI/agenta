import asyncio
import socket
import ssl
import threading
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from unittest.mock import patch

import certifi
import httpcore
import httpx
import pytest

from agenta.sdk.utils import net

URL = "https://tenant.test/path"
FLAG = "AGENTA_INSECURE_EGRESS_ALLOWED"
OK = b"HTTP/1.1 200 OK\r\nSet-Cookie: id=abc\r\nContent-Length: 0\r\n\r\n"


@pytest.fixture(autouse=True)
def restore_hooks(monkeypatch):
    for cls, name, _ in net._GUARDS:
        monkeypatch.setattr(cls, name, getattr(cls, name))


@pytest.fixture
def network(monkeypatch):
    state = SimpleNamespace(
        answers=["8.8.8.8"],
        lookups=[],
        connects=[],
        writes=[],
        sni=[],
        responses=[OK, OK],
    )

    def resolve(host, port):
        state.lookups.append(host)
        answers, state.answers = state.answers, ["127.0.0.1"]
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 0)) for ip in answers]

    class Stream(httpcore.AsyncMockStream):
        async def write(self, buffer, timeout=None):
            state.writes.append(bytes(buffer))

        async def start_tls(self, ssl_context, server_hostname=None, timeout=None):
            state.sni.append(server_hostname)
            return self

    async def connect(self, host, port, timeout=None, **kwargs):
        state.connects.append(host)
        if host == "1.1.1.1":
            raise httpcore.ConnectError("unavailable")
        return Stream(state.responses)

    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    monkeypatch.setattr(httpcore.AnyIOBackend, "connect_tcp", connect)
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.test:3128")
    return state


async def test_checked_fallback_preserves_origin_and_discards_cookies(network):
    network.answers = ["1.1.1.1", "8.8.8.8"]
    async with net.tenant_client(trust_env=True) as client:
        for _ in range(2):
            assert (await client.get(URL)).status_code == 200
        assert not client.cookies
    assert network.lookups == ["tenant.test"]
    assert network.connects == ["1.1.1.1", "8.8.8.8"]
    assert network.sni == ["tenant.test"]
    headers = b"".join(network.writes).lower()
    assert headers.count(b"host: tenant.test\r\n") == 2
    assert b"cookie:" not in headers


async def test_mixed_answer_never_connects(network):
    network.answers.append("10.0.0.1")
    async with net.tenant_client() as client:
        with pytest.raises(net.EgressRefused):
            await client.get(URL)
    assert not network.connects


@pytest.mark.parametrize(
    "use_file, use_dir", [(True, False), (False, True), (True, True)]
)
async def test_custom_ca_settings_without_env_proxies(
    monkeypatch, tmp_path, use_file, use_dir
):
    cafile = certifi.where() if use_file else None
    capath = str(tmp_path) if use_dir else None
    monkeypatch.setenv("SSL_CERT_FILE", cafile or "")
    monkeypatch.setenv("SSL_CERT_DIR", capath or "")
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.test:3128")

    with patch.object(
        ssl, "create_default_context", wraps=ssl.create_default_context
    ) as create:
        async with net.tenant_client() as client:
            assert not client.trust_env
        create.assert_called_once_with(cafile=cafile, capath=capath)
        create.reset_mock()
        with net.tenant_sync_client() as client:
            assert not client.trust_env
        create.assert_called_once_with(cafile=cafile, capath=capath)


@pytest.mark.parametrize("factory", [net.tenant_sync_client, net.tenant_client])
@pytest.mark.parametrize("key", ["proxy", "transport", "mounts"])
def test_no_alternate_routes(factory, key):
    with pytest.raises(ValueError, match=key):
        factory(**{key: None})


def test_sync_refuses_private(network):
    network.answers = ["10.0.0.1"]
    with net.tenant_sync_client() as client, pytest.raises(net.EgressRefused):
        client.get(URL)
    assert network.lookups == ["tenant.test"]


async def test_redirect_hop_rechecks_name(network):
    network.responses = [
        b"HTTP/1.1 302 Found\r\nLocation: /next\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
    ]
    with net.tenant_egress():
        async with httpx.AsyncClient(trust_env=False, follow_redirects=True) as client:
            with pytest.raises(net.EgressRefused):
                await client.get(URL)
    assert network.lookups == ["tenant.test"] * 2
    assert network.connects == ["8.8.8.8"]


@pytest.mark.parametrize(
    "location", ["/next", "https://169.254.169.254/", "https://tenant.test:bad/"]
)
async def test_client_does_not_follow_redirects(network, location):
    network.responses = [
        f"HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\n\r\n".encode()
    ]
    async with net.tenant_client(follow_redirects=True) as client:
        response = await client.get(URL, follow_redirects=True)
    assert response.status_code == 302
    assert ("location" in response.headers) == location.startswith("/")
    assert network.connects == ["8.8.8.8"]


@pytest.mark.parametrize("queued", [False, True])
async def test_library_pool_rechecks_setting(network, monkeypatch, queued):
    monkeypatch.setenv(FLAG, "true")
    network.answers = ["10.0.0.1"]
    with net.tenant_egress():
        async with httpx.AsyncClient(
            trust_env=False, limits=httpx.Limits(max_connections=1)
        ) as client:
            async with client.stream("GET", URL) as first:
                assert first.status_code == 200
                if queued:
                    pending = asyncio.create_task(client.get(URL))
                    await asyncio.sleep(0)
                    assert not pending.done()
                monkeypatch.setenv(FLAG, "false")
            with pytest.raises(net.EgressRefused):
                await (pending if queued else client.get(URL))
    assert network.connects == ["10.0.0.1"]
    assert b"".join(network.writes).count(b"GET ") == 1


async def test_untagged_connection_refused(network):
    async with httpx.AsyncClient(trust_env=False) as client:
        await client.get(URL)
        with net.tenant_egress(), pytest.raises(net.EgressRefused):
            await client.get(URL)
    assert b"".join(network.writes).count(b"GET ") == 1


async def test_full_pool_cancels_queued_lookup(network):
    release = threading.Event()
    with ThreadPoolExecutor(max_workers=1) as pool:
        pool.submit(release.wait, 2)
        try:
            with pytest.raises(net.ResolverTimeout) as exc:
                await net.resolve_checked("tenant.test", 0.05, executor=pool)
            assert exc.value.saturated
        finally:
            release.set()
    assert not network.lookups


def test_missing_hook_stops_install(monkeypatch):
    monkeypatch.setattr(httpcore.SyncBackend, "connect_tcp", None)
    with pytest.raises(RuntimeError):
        with net.tenant_egress():
            pass


def test_sync_keep_alive_rechecks_setting(network, monkeypatch):
    monkeypatch.setenv(FLAG, "true")
    network.answers = ["10.0.0.1"]

    def connect(self, host, port, timeout=None, **kwargs):
        network.connects.append(host)
        return httpcore.MockStream(network.responses)

    monkeypatch.setattr(httpcore.SyncBackend, "connect_tcp", connect)
    with net.tenant_sync_client() as client:
        assert client.get(URL).status_code == 200
        monkeypatch.setenv(FLAG, "false")
        with pytest.raises(net.EgressRefused):
            client.get(URL)
    assert network.connects == ["10.0.0.1"]
    assert network.responses == [OK]


async def test_dns_deadline_caps_long_connect_timeout(network, monkeypatch):
    release = threading.Event()
    monkeypatch.setattr(net, "_LOOKUP_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(socket, "getaddrinfo", lambda *args: release.wait(2) and [])
    try:
        async with net.tenant_client(timeout=30) as client:
            with pytest.raises(net.EgressRefused) as exc:
                await client.get(URL)
        assert exc.value.rule == "lookup_timeout"
        assert exc.value.temporary
        assert str(exc.value) == "The address could not be resolved in time."
        assert not network.connects
    finally:
        release.set()


def test_startup_refuses_active_aiohttp():
    from agenta.sdk.litellm.egress import require_tenant_egress_guard

    class ActiveAiohttp:
        @property
        def disable_aiohttp_transport(self):
            return False

        @disable_aiohttp_transport.setter
        def disable_aiohttp_transport(self, value):
            pass

    with pytest.raises(RuntimeError):
        require_tenant_egress_guard(ActiveAiohttp())


async def test_library_can_tunnel_only_with_opt_out(network, monkeypatch):
    monkeypatch.setenv(FLAG, "true")
    network.responses = [b"HTTP/1.1 200 Connection established\r\n\r\n", OK]
    with net.tenant_egress():
        async with httpx.AsyncClient(proxy="http://proxy.test") as client:
            assert (await client.get(URL)).status_code == 200
            monkeypatch.setenv(FLAG, "false")
            with pytest.raises(net.EgressRefused) as exc:
                await client.get(URL)
            assert exc.value.rule == "forward_proxy"
    assert network.lookups == ["proxy.test"]
    assert network.sni == ["tenant.test"]


@pytest.mark.parametrize("asynchronous", [True, False])
async def test_fallback_shares_connect_timeout(network, monkeypatch, asynchronous):
    network.answers = ["1.1.1.1", "8.8.8.8", "8.8.4.4"]
    now = 0
    monkeypatch.setattr(net, "monotonic", lambda: now)
    attempts = []

    def connect(self, host, port, timeout, **kwargs):
        nonlocal now
        attempts.append((host, timeout))
        now += 3
        raise httpcore.ConnectTimeout()

    async def async_connect(*args, **kwargs):
        connect(*args, **kwargs)

    monkeypatch.setattr(httpcore.AnyIOBackend, "connect_tcp", async_connect)
    monkeypatch.setattr(httpcore.SyncBackend, "connect_tcp", connect)
    with pytest.raises(httpx.ConnectTimeout):
        if asynchronous:
            async with net.tenant_client(timeout=5) as client:
                await client.get(URL)
        else:
            with net.tenant_sync_client(timeout=5) as client:
                client.get(URL)
    assert attempts == [("1.1.1.1", 5 / 3), ("8.8.8.8", 1)]


@pytest.mark.parametrize("asynchronous", [True, False])
async def test_slow_ipv6_leaves_time_for_ipv4(network, monkeypatch, asynchronous):
    first = "2001:4860:4860::8888"
    network.answers = [first, "2001:4860:4860::8844", "8.8.8.8"]
    now = 0
    monkeypatch.setattr(net, "monotonic", lambda: now)
    attempts = []

    def connect(self, host, port, timeout, **kwargs):
        nonlocal now
        attempts.append((host, timeout))
        if host == first:
            now += timeout
            raise httpcore.ConnectTimeout()
        assert host == "8.8.8.8"
        return (
            httpcore.AsyncMockStream([OK])
            if asynchronous
            else httpcore.MockStream([OK])
        )

    async def async_connect(*args, **kwargs):
        return connect(*args, **kwargs)

    monkeypatch.setattr(httpcore.AnyIOBackend, "connect_tcp", async_connect)
    monkeypatch.setattr(httpcore.SyncBackend, "connect_tcp", connect)
    if asynchronous:
        async with net.tenant_client(timeout=6) as client:
            response = await client.get(URL)
    else:
        with net.tenant_sync_client(timeout=6) as client:
            response = client.get(URL)
    assert response.status_code == 200
    assert attempts == [(first, 2), ("8.8.8.8", 2)]


@pytest.mark.parametrize("asynchronous", [True, False])
async def test_redirect_error_closes_response(monkeypatch, asynchronous):
    response = httpx.Response(
        302, headers={"location": "https://other.test/"}, stream=httpx.ByteStream(b"")
    )

    def fail(**kwargs):
        raise RuntimeError("logging failed")

    async def respond(self, request):
        return response

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", respond)
    monkeypatch.setattr(
        httpx.HTTPTransport, "handle_request", lambda self, request: response
    )
    with (
        net.tenant_egress(log_refused=fail),
        pytest.raises(RuntimeError, match="logging failed"),
    ):
        if asynchronous:
            async with net.tenant_client() as client:
                await client.get(URL)
        else:
            with net.tenant_sync_client() as client:
                client.get(URL)
    assert response.is_closed


async def test_http2_setting_change_drains_active_stream(network, monkeypatch):
    pytest.importorskip("h2")
    from h2.settings import SettingCodes
    from hyperframe.frame import DataFrame, HeadersFrame, SettingsFrame

    # HPACK static table index 8 encodes :status 200.
    network.responses = [
        SettingsFrame(settings={SettingCodes.MAX_CONCURRENT_STREAMS: 2}).serialize()
        + HeadersFrame(1, data=b"\x88", flags=["END_HEADERS"]).serialize(),
        DataFrame(1, data=b"done", flags=["END_STREAM"]).serialize(),
    ]
    monkeypatch.setenv(FLAG, "true")
    async with net.tenant_client(http1=False, http2=True) as client:
        async with client.stream("GET", URL) as first:
            connection = client._transport._pool.connections[0]
            assert first.http_version == "HTTP/2"
            monkeypatch.setenv(FLAG, "false")
            with pytest.raises(net.EgressRefused):
                await asyncio.wait_for(client.get(URL), timeout=2)
            assert not connection.is_available()
            assert not connection.is_closed()
            assert await first.aread() == b"done"
        assert connection.is_closed()


@pytest.mark.parametrize("handler", ["remote", "evaluator"])
async def test_webhook_handlers_check_the_connected_address(network, handler):
    from agenta.sdk.engines.running import handlers
    from agenta.sdk.models.workflows import WorkflowRevisionData
    from agenta.sdk.contexts.running import RunningContext, running_context_manager

    revision = WorkflowRevisionData(uri="agenta:custom:hook:v0", url=URL)
    with (
        running_context_manager(
            RunningContext(revision=revision.model_dump(exclude_none=True))
        ),
        pytest.raises(handlers.WebhookClientV0Error) as error,
    ):
        if handler == "remote":
            await handlers.remote_forward_v0(inputs={})
        else:
            await handlers.auto_webhook_test_v0.__wrapped__(
                parameters={"webhook_url": URL}, inputs={}, outputs="test"
            )
    assert isinstance(error.value.__cause__, net.EgressRefused)
    assert network.lookups == ["tenant.test"] * 2
    assert not network.connects


@pytest.mark.parametrize("handler", ["remote", "evaluator"])
async def test_webhook_handlers_report_a_slow_lookup_as_a_call_error(
    monkeypatch, handler
):
    from agenta.sdk.engines.running import handlers

    async def slow(*args, **kwargs):
        raise net.ResolverTimeout(saturated=False, waited=10.0)

    monkeypatch.setattr(net, "resolve_checked", slow)
    with pytest.raises(handlers.WebhookClientV0Error) as error:
        if handler == "remote":
            await handlers.remote_forward_v0(revision={"data": {"url": URL}}, inputs={})
        else:
            await handlers.auto_webhook_test_v0.__wrapped__(
                parameters={"webhook_url": URL}, inputs={}, outputs="test"
            )
    assert "could not be resolved in time" in str(error.value.message)
