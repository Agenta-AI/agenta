"""Which requests skip the outbound proxy of the environment, and which keep it."""

import ast
import ssl
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

import certifi
import httpx
import pytest
import requests

from agenta.sdk.utils.http_clients import (
    _AsyncDefaultPortTransport,
    _DefaultPortTransport,
    api_http_client,
    requests_proxies_for_api,
    async_api_http_client,
    async_runner_http_client,
)

PROXY = "http://proxy.test:3128"
INTERNAL = "http://api:8000"
PUBLIC = "https://agenta.example.com/api"


@pytest.fixture(autouse=True)
def _proxied_environment(monkeypatch):
    for name in ("http_proxy", "https_proxy", "all_proxy"):
        monkeypatch.setenv(name, PROXY)
        monkeypatch.setenv(name.upper(), PROXY)
    for name in ("no_proxy", "NO_PROXY", "DOCKER_NETWORK_MODE"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("AGENTA_API_INTERNAL_URL", INTERNAL)
    monkeypatch.setenv("AGENTA_API_URL", PUBLIC)


def _is_direct(client, url: str) -> bool:
    url = httpx.URL(url)
    transport = client._transport_for_url(url)
    if isinstance(transport, (_DefaultPortTransport, _AsyncDefaultPortTransport)):
        return url.port is None
    return transport is client._transport


def _requests_proxy(url: str):
    settings = requests.Session().merge_environment_settings(
        url, requests_proxies_for_api(url) or {}, None, None, None
    )
    return requests.utils.select_proxy(url, settings["proxies"])


def _assert_api_call_is(direct: bool, url: str) -> None:
    assert _is_direct(api_http_client(url), url) is direct
    assert _is_direct(async_api_http_client(url), url) is direct
    assert (not _requests_proxy(url)) is direct


@pytest.mark.parametrize(
    ("internal", "url"),
    [
        ("http://api:8000", "http://api:8000/access/permissions/check"),
        ("http://api:8000/api", "http://api:8000/api/secrets/"),
        (
            "http://agenta-api:80",
            "http://agenta-api:80/api/otlp/v1/traces",  # gitleaks:allow
        ),
        ("http://agenta-api", "http://agenta-api/api/otlp/v1/traces"),
        ("http://10.0.0.7:8000/", "http://10.0.0.7:8000/secrets/"),
        ("http://[fd00::1]:8000", "http://[fd00::1]:8000/secrets/"),
        ("https://api.internal", "https://api.internal/secrets/"),
        ("api:8000", "http://api:8000/secrets/"),
        ("http://API:8000", "http://api:8000/secrets/"),
        ("http://person@api:8000", "http://person@api:8000/secrets/"),
    ],
)
def test_a_call_to_the_internal_api_address_is_direct(monkeypatch, internal, url):
    monkeypatch.setenv("AGENTA_API_INTERNAL_URL", internal)
    _assert_api_call_is(True, url)


def test_localhost_is_compared_after_the_sdk_rewrites_it(monkeypatch):
    monkeypatch.setenv("AGENTA_API_INTERNAL_URL", "http://localhost:8000")
    monkeypatch.setenv("DOCKER_NETWORK_MODE", "bridge")
    _assert_api_call_is(True, "http://host.docker.internal:8000/secrets/")


def test_a_public_address_on_the_same_host_name_keeps_the_proxy(monkeypatch):
    monkeypatch.setenv("AGENTA_API_INTERNAL_URL", "http://agenta.local:8000")
    monkeypatch.setenv("AGENTA_API_URL", "http://agenta.local/api")
    _assert_api_call_is(True, "http://agenta.local:8000/secrets/")
    _assert_api_call_is(False, "http://agenta.local/api/secrets/")
    _assert_api_call_is(False, "https://agenta.local:8000/secrets/")


@pytest.mark.parametrize(
    "internal",
    [
        "",
        "  ",
        PUBLIC,
        f" {PUBLIC}/ ",
        # Other spellings of the public address.
        "https://agenta.example.com",
        "https://Agenta.example.com/api",
        "https://agenta.example.com:443/api",
    ],
)
def test_without_a_separate_internal_address_the_call_keeps_the_proxy(
    monkeypatch, internal
):
    monkeypatch.setenv("AGENTA_API_INTERNAL_URL", internal)
    _assert_api_call_is(False, f"{PUBLIC}/secrets/")


@pytest.mark.parametrize(
    ("internal", "public"),
    [
        ("https://agenta.example.com./api", PUBLIC),
        (PUBLIC, "https://agenta.example.com./api"),
    ],
)
def test_a_trailing_dot_does_not_make_a_separate_address(monkeypatch, internal, public):
    monkeypatch.setenv("AGENTA_API_INTERNAL_URL", internal)
    monkeypatch.setenv("AGENTA_API_URL", public)
    _assert_api_call_is(False, f"{internal}/secrets/")


def test_another_destination_keeps_the_proxy_and_the_operators_no_proxy(monkeypatch):
    monkeypatch.setenv("NO_PROXY", "mirror.test")
    monkeypatch.setenv("no_proxy", "mirror.test")
    client = api_http_client(f"{INTERNAL}/secrets/")

    # A redirect from the internal address to the public one is such a destination.
    assert not _is_direct(client, f"{PUBLIC}/secrets/")
    assert not _is_direct(client, "http://api:9000/")
    assert _is_direct(client, "http://mirror.test/")
    assert client.trust_env


class _RecordingServer:
    """A proxy or a collector that answers each request itself and records its target."""

    def __enter__(self):
        self.seen = seen = []
        self.redirects = redirects = {}

        class _Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                self.rfile.read(int(self.headers.get("content-length") or 0))
                seen.append(self.path)
                location = redirects.get(self.path)
                self.send_response(308 if location else 200)
                if location:
                    self.send_header("location", location)
                self.send_header("content-length", "2")
                self.end_headers()
                self.wfile.write(b"ok")

            do_POST = do_GET

            def log_message(self, *_args) -> None:
                return None

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self._server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self._server.server_address[1]}"
        Thread(target=self._server.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *_args) -> None:
        self._server.shutdown()
        self._server.server_close()


def _ssl_context(transport) -> ssl.SSLContext:
    return transport._pool._ssl_context


def _checks_certificates(transport) -> bool:
    context = _ssl_context(transport)
    return context.verify_mode == ssl.CERT_REQUIRED and context.check_hostname


@pytest.mark.parametrize("make_client", [api_http_client, async_api_http_client])
def test_with_a_default_port_the_client_checks_certificates(
    monkeypatch, tmp_path, make_client
):
    internal = "https://api.internal"
    monkeypatch.setenv("AGENTA_API_INTERNAL_URL", internal)
    end = "-----END CERTIFICATE-----"
    authority = tmp_path / "authority.pem"
    authority.write_text(Path(certifi.where()).read_text().split(end)[0] + end)
    monkeypatch.setenv("SSL_CERT_FILE", str(authority))

    transport = make_client(internal)._transport_for_url(httpx.URL(internal))

    assert isinstance(transport, (_DefaultPortTransport, _AsyncDefaultPortTransport))
    assert _checks_certificates(transport._direct)
    # Only the authority of the operator's file is trusted.
    assert len(_ssl_context(transport._direct).get_ca_certs()) == 1


# The options of each client, with a value that is not the default.
_OPTIONS = {
    api_http_client: {"timeout": None, "follow_redirects": True},
    async_api_http_client: {
        "timeout": None,
        "cookies": {"a": "b"},
        "follow_redirects": True,
    },
    async_runner_http_client: {"timeout": None},
}


_HTTPX_OPTIONS = (
    "cert",
    "cookies",
    "event_hooks",
    "follow_redirects",
    "headers",
    "http1",
    "http2",
    "limits",
    "mounts",
    "proxy",
    "transport",
    "trust_env",
    "verify",
)


@pytest.mark.parametrize(
    ("make_client", "option"),
    [
        (make_client, option)
        for make_client, accepted in _OPTIONS.items()
        for option in _HTTPX_OPTIONS
        if option not in accepted
    ],
)
def test_another_option_is_refused(make_client, option):
    with pytest.raises(TypeError, match=option):
        make_client(INTERNAL, **{option: None})


@pytest.mark.parametrize("make_client", _OPTIONS)
def test_an_option_reaches_the_client_and_the_others_keep_their_default(make_client):
    options = _OPTIONS[make_client]
    given, client = make_client(INTERNAL, **options), make_client(INTERNAL)
    default = httpx.Client() if make_client is api_http_client else httpx.AsyncClient()

    assert given.timeout == httpx.Timeout(None)
    assert dict(given.cookies) == options.get("cookies", {})
    assert given.follow_redirects is options.get("follow_redirects", False)

    assert client.timeout == default.timeout
    assert not client.cookies
    assert client.follow_redirects == default.follow_redirects


@pytest.mark.parametrize("internal", ["http://api", "http://api:80"])
async def test_with_a_default_port_a_redirect_to_another_port_keeps_the_proxy(
    monkeypatch, internal
):
    monkeypatch.setenv("AGENTA_API_INTERNAL_URL", internal)
    redirect = httpx.MockTransport(
        lambda _request: httpx.Response(302, headers={"location": "http://api:9000/x"})
    )
    with _RecordingServer() as proxy:
        for name in ("http_proxy", "https_proxy", "all_proxy"):
            monkeypatch.setenv(name, proxy.url)
            monkeypatch.setenv(name.upper(), proxy.url)

        with api_http_client(internal, follow_redirects=True) as client:
            transport = client._transport_for_url(httpx.URL(internal))
            transport._direct = redirect
            response = client.get(f"{internal}/secrets/")
            assert (response.text, len(response.history)) == ("ok", 1)
        assert _checks_certificates(transport._plain._transport)
        assert transport._plain.is_closed
        async with async_api_http_client(internal, follow_redirects=True) as client:
            transport = client._transport_for_url(httpx.URL(internal))
            transport._direct = redirect
            response = await client.get(f"{internal}/secrets/")
            assert (response.text, len(response.history)) == ("ok", 1)
        assert _checks_certificates(transport._plain._transport)
        assert transport._plain.is_closed

        assert proxy.seen == ["http://api:9000/x"] * 2


def test_the_trace_exporter_follows_no_redirect_from_the_internal_address(monkeypatch):
    from agenta.sdk.engines.tracing.exporters import OTLPExporter

    sent = {}
    monkeypatch.setattr(
        requests.Session, "request", lambda _self, *_args, **kwargs: sent.update(kwargs)
    )
    exporter = OTLPExporter(endpoint=f"{INTERNAL}/otlp/v1/traces")
    exporter._client._transport._session.request("POST", f"{INTERNAL}/otlp/v1/traces")

    assert sent["allow_redirects"] is False
    assert sent["proxies"] == {"http://api": ""}


def test_a_redirect_of_the_internal_collector_reaches_no_other_server(monkeypatch):
    from agenta.sdk.engines.tracing.exporters import OTLPExporter

    with _RecordingServer() as collector, _RecordingServer() as other:
        monkeypatch.setenv("AGENTA_API_INTERNAL_URL", collector.url)
        collector.redirects["/otlp/v1/traces"] = f"{other.url}/otlp/v1/traces"
        endpoint = f"{collector.url}/otlp/v1/traces"
        session = OTLPExporter(endpoint=endpoint)._client._transport._session

        response = session.request("POST", endpoint, data=b"trace")

        assert response.status_code == 308
        assert collector.seen == ["/otlp/v1/traces"]
        assert other.seen == []


def test_the_trace_exporter_changes_nothing_for_a_public_collector(monkeypatch):
    """The exporter follows a redirect or not, as the OpenTelemetry client asks."""
    from agenta.sdk.engines.tracing.exporters import OTLPExporter

    for name in ("http_proxy", "https_proxy", "all_proxy"):
        monkeypatch.delenv(name)
        monkeypatch.delenv(name.upper())

    with _RecordingServer() as collector:
        collector.redirects["/v1/traces"] = "/canonical/v1/traces"
        endpoint = f"{collector.url}/v1/traces"
        session = OTLPExporter(endpoint=endpoint)._client._transport._session

        response = session.request("POST", endpoint, data=b"trace")
        assert (response.status_code, response.text) == (200, "ok")
        response = session.request(
            "POST", endpoint, data=b"trace", allow_redirects=False
        )
        assert response.status_code == 308

    assert collector.seen == ["/v1/traces", "/canonical/v1/traces", "/v1/traces"]


def test_the_runner_and_the_address_of_one_runner_pod_are_direct():
    client = async_runner_http_client(
        "http://runner:8765", "http://10.0.0.9:8765", timeout=3.0
    )

    assert _is_direct(client, "http://runner:8765/run")
    assert _is_direct(client, "http://10.0.0.9:8765/health")
    assert not _is_direct(client, "http://10.0.0.10:8765/health")
    assert client.timeout == httpx.Timeout(3.0)


@pytest.mark.parametrize("address", [None, "", "runner:8765", "http://[bad"])
def test_an_unusable_pod_address_does_not_stop_the_client(address):
    client = async_runner_http_client("http://runner:8765", address)
    assert _is_direct(client, "http://runner:8765/run")


def test_the_generated_clients_are_direct_and_keep_their_own_settings(monkeypatch):
    from agenta.client import AgentaApi
    from agenta.sdk.utils.init import AgentaSingleton

    monkeypatch.setattr(AgentaSingleton, "_instance", None)
    monkeypatch.setattr(AgentaSingleton, "_initialized", False)
    singleton = AgentaSingleton()
    singleton.init(api_key="key")
    generated = AgentaApi(base_url=INTERNAL, api_key="key")._client_wrapper

    for api in (singleton.api, singleton.async_api):
        wrapper = api._client_wrapper
        client = wrapper.httpx_client.httpx_client
        default = generated.httpx_client.httpx_client
        assert _is_direct(client, f"{singleton.api_url}/secrets/")
        assert wrapper.get_timeout() == generated.get_timeout()
        assert client.timeout == default.timeout
        assert client.follow_redirects == default.follow_redirects


# ---------------------------------------------------------------------------
# The source files that call the API or the runner use the clients above.
#
# The check reads every module of the SDK and of services, and the two API modules that call the
# runner. It finds each import and each use by name of the packages in `_HTTP_MODULES` and of the
# classes in `_CLIENT_CLASSES`. It does not see a client that another library makes, a name or an
# import that is built at run time, a client that a caller passes in, a WebSocket package, or the
# OTLP exporters for logs and metrics. It also does not see `urllib` or `http` that comes from
# another module under a new name (`u = vault.urllib`), or a package that hangs on a call or an
# index (`f().httpx`, `modules["a"].httpx`).
# ---------------------------------------------------------------------------

REPO = Path(__file__).resolve().parents[6]
SDK = "sdks/python/agenta/sdk"
API_RUNNER_CALLERS = {
    "api/oss/src/core/sessions/streams/runner_client.py",
    "api/oss/src/core/secrets/subscription_login.py",
}
SOURCES = [
    *sorted((REPO / SDK).rglob("*.py")),
    *sorted((REPO / "services/entrypoints").rglob("*.py")),
    *sorted((REPO / "services/oss/src").rglob("*.py")),
    *sorted((REPO / "services/ee").rglob("*.py")),
    *sorted(REPO / name for name in API_RUNNER_CALLERS),
]

# The allowed exceptions: how often each (file, function or class) may use a plain client.
ALLOWED_PLAIN_CLIENTS = {
    # The clients themselves.
    (f"{SDK}/utils/http_clients.py", "__init__"): 2,
    (f"{SDK}/utils/http_clients.py", "handle_request"): 1,
    (f"{SDK}/utils/http_clients.py", "handle_async_request"): 1,
    (f"{SDK}/utils/http_clients.py", "api_http_client"): 1,
    (f"{SDK}/utils/http_clients.py", "async_api_http_client"): 1,
    (f"{SDK}/utils/http_clients.py", "async_runner_http_client"): 1,
    # The trace exporter, which passes `requests_proxies_for_api` to each request.
    (f"{SDK}/engines/tracing/exporters.py", "<module>"): 1,
    # The address checks around litellm, which name these classes and make no client.
    (f"{SDK}/litellm/egress.py", "<module>"): 11,
    # The webhook of a tenant.
    (f"{SDK}/engines/running/handlers.py", "auto_webhook_test_v0"): 1,
    (f"{SDK}/engines/running/handlers.py", "remote_forward_v0"): 1,
    # The sandbox provider.
    (f"{SDK}/engines/running/runners/daytona.py", "_resolve_snapshot_id"): 1,
    # The operator's own collector for server traces.
    (f"{SDK}/engines/tracing/server.py", "setup_server_tracing"): 1,
    # An in-process call to the app itself.
    ("services/entrypoints/legacy.py", "legacy_invoke"): 1,
}

# Modules that open connections, and the classes that make a client of their own.
_HTTP_MODULES = (
    "aiohttp",
    "http.client",
    "httpcore",
    "httpx",
    "requests",
    "urllib.request",
    "urllib3",
)
_CLIENT_CLASSES = {"AgentaApi", "AsyncAgentaApi", "OTLPSpanExporter"}
# What `httpx` and `requests` offer besides exceptions that opens no connection.
_NAMES_WITHOUT_CONNECTION = {
    "ASGITransport",
    "AsyncBaseTransport",
    "BaseTransport",
    "Headers",
    "Request",
    "Response",
    "Timeout",
    "URL",
}


def _is_http_module(name: str) -> bool:
    return any(name == http or name.startswith(f"{http}.") for http in _HTTP_MODULES)


def _opens_no_connection(module, name: str) -> bool:
    value = getattr(module, name, None)
    return name in _NAMES_WITHOUT_CONNECTION or (
        isinstance(value, type) and issubclass(value, Exception)
    )


def _dotted(node) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        prefix = _dotted(node.value)
        return f"{prefix}.{node.attr}" if prefix else ""
    return ""


def _is_plain_import(node) -> bool:
    if isinstance(node, ast.Import):
        # `import httpx` and `import requests` are fine: each use of them is read below.
        return any(
            _is_http_module(alias.name)
            and (alias.asname or alias.name not in ("httpx", "requests"))
            or (alias.name == "urllib" and alias.asname)
            for alias in node.names
        )
    module = "" if node.level else node.module or ""
    return any(
        _is_http_module(module)
        or _is_http_module(f"{module}.{alias.name}")
        # The package itself, imported from a module that has it.
        or alias.name in _HTTP_MODULES
        or (alias.name in _CLIENT_CLASSES and alias.asname)
        for alias in node.names
    )


def _plain_http_uses(tree: ast.Module):
    """Yield ``(function or class, line)`` for each use of an HTTP client that the clients above
    did not make."""
    # `requests` is also a common name for a list, so the module must import it.
    libraries = {
        alias.name: {"httpx": httpx, "requests": requests}[alias.name]
        for node in ast.walk(tree)
        if isinstance(node, ast.Import)
        for alias in node.names
        if alias.name in ("httpx", "requests")
    }

    def visit(node, scope):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            scope = node.name
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            if _is_plain_import(node):
                yield scope, node.lineno
            return
        if isinstance(node, ast.Call):
            given = {item.arg: item.value for item in node.keywords}.get("httpx_client")
            if (
                _dotted(node.func).split(".")[-1] in ("AgentaApi", "AsyncAgentaApi")
                and given is not None
                and not (isinstance(given, ast.Constant) and given.value is None)
            ):
                for child in (*node.args, *node.keywords):
                    yield from visit(child, scope)
                return
        if isinstance(node, (ast.Name, ast.Attribute)):
            name = _dotted(node)
            module, _, attribute = name.partition(".")
            if module in libraries:
                if not _opens_no_connection(libraries[module], attribute):
                    yield scope, node.lineno
                return
            if name.split(".")[-1] in _CLIENT_CLASSES or (
                module not in ("httpx", "requests") and _is_http_module(name)
            ):
                yield scope, node.lineno
                return
            # The package as an attribute of another module.
            if any(f".{http}." in f".{attribute}." for http in _HTTP_MODULES):
                yield scope, node.lineno
                return
        for field, value in ast.iter_fields(node):
            if field in ("annotation", "returns"):
                continue
            for child in value if isinstance(value, list) else [value]:
                if isinstance(child, ast.AST):
                    yield from visit(child, scope)

    yield from visit(tree, "<module>")


def test_every_http_call_uses_these_clients_or_is_a_listed_exception():
    found = Counter()
    lines = {}
    for source in SOURCES:
        name = source.relative_to(REPO).as_posix()
        if "/tests/" in name:
            continue
        for scope, line in _plain_http_uses(ast.parse(source.read_text())):
            found[(name, scope)] += 1
            lines.setdefault((name, scope), []).append(line)

    # The counts must match in both directions: a listed call that is gone leaves the list too.
    differences = {
        use: lines.get(use)
        for use in found.keys() | ALLOWED_PLAIN_CLIENTS.keys()
        if found[use] != ALLOWED_PLAIN_CLIENTS.get(use, 0)
    }
    assert not differences, (
        "Calls to the API or the runner use a client from agenta.sdk.utils.http_clients. "
        f"These uses differ from ALLOWED_PLAIN_CLIENTS: {differences}"
    )


def test_only_the_known_api_modules_read_the_runner_address():
    readers = set()
    for folder in ("api/oss/src", "api/ee/src", "api/entrypoints"):
        for source in (REPO / folder).rglob("*.py"):
            text = source.read_text()
            if "internal_url" in text and any(
                isinstance(node, ast.Attribute)
                and node.attr == "internal_url"
                and _dotted(node.value).split(".")[-1] == "runner"
                for node in ast.walk(ast.parse(text))
            ):
                readers.add(source.relative_to(REPO).as_posix())

    assert readers == API_RUNNER_CALLERS, (
        "A module that calls the runner uses `async_runner_http_client` and is listed in "
        "API_RUNNER_CALLERS."
    )


_IMPORTS = "import httpx\nimport requests\n"


@pytest.mark.parametrize(
    "source",
    [
        "httpx.Client()",
        "httpx.AsyncClient(timeout=1)",
        "httpx.get('http://api:8000')",
        "factory = httpx.AsyncClient",
        "class C(httpx.AsyncClient): pass",
        "client = httpx",
        "httpx.HTTPTransport()",
        "requests.Session()",
        "requests.post('http://api:8000')",
        "requests.sessions.Session()",
        "requests.api.post('http://api:8000')",
        "import httpx as h",
        "import urllib as u",
        "import httpcore",
        "from agenta.sdk.middlewares.running.vault import httpx",
        "from .vault import httpx as h",
        "vault.httpx.AsyncClient()",
        "agenta.sdk.middlewares.running.vault.requests.post('http://api:8000')",
        "library = vault.httpx",
        "vault.urllib.request.urlopen('http://api:8000')",
        "vault.http.client.HTTPConnection('api')",
        "import requests.sessions",
        "from httpx import AsyncClient",
        "from httpx import *",
        "from requests.sessions import Session",
        "import aiohttp",
        "import aiohttp.client",
        "from aiohttp.client import ClientSession",
        "from urllib import request",
        "from urllib.request import urlopen",
        "import urllib.request",
        "urllib.request.urlopen('http://api:8000')",
        "from urllib3.poolmanager import PoolManager",
        "from http import client",
        "import http.client",
        "AgentaApi(base_url='http://api:8000', api_key='')",
        "AgentaApi(base_url='http://api:8000', httpx_client=None)",
        "agenta.client.AsyncAgentaApi(base_url='http://api:8000')",
        "from agenta.client import AgentaApi as Api",
        "exporter = OTLPSpanExporter",
    ],
)
def test_the_source_check_sees_a_plain_client(source):
    assert list(_plain_http_uses(ast.parse(_IMPORTS + source)))


@pytest.mark.parametrize(
    "source",
    [
        "import httpx",
        "from urllib.parse import urlsplit",
        "from http.cookiejar import CookieJar",
        "from .requests import x",
        "httpx.Timeout(3.0)",
        "try: pass\nexcept (httpx.HTTPError, httpx.InvalidURL): pass",
        "def f(client: httpx.AsyncClient) -> httpx.Response: pass",
        "AgentaApi(base_url='http://api:8000', httpx_client=client)",
    ],
)
def test_the_source_check_accepts_a_value_that_opens_no_connection(source):
    assert not list(_plain_http_uses(ast.parse(_IMPORTS + source)))
