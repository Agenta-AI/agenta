"""The Vertex token exchange connects only to the checked address of `token_uri` and
never follows a redirect, while a normal token exchange still works and is cached."""

import asyncio
import datetime
import ipaddress
import json
import socket
import ssl
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Dict, List, Tuple
from urllib.parse import parse_qs
from uuid import uuid4

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from google.auth import jwt as google_jwt

from oss.src.core.gateways.egress import EgressTarget
from oss.src.core.gateways.llms.dtos import (
    LLMDeploymentKind,
    LLMEndpointSettings,
    LLMResolvedRoute,
)
from oss.src.core.gateways.llms.providers.passthrough import auth as auth_module
from oss.src.core.gateways.llms.providers.passthrough.auth import build_auth_headers
from oss.src.core.gateways.llms.types import LLMUpstreamError
from oss.src.core.gateways.policy.dtos import (
    ResolvedSecret,
    SecretOrigin,
    SecretOwner,
    SecretOwnerKind,
)
from oss.src.core.secrets.dtos import (
    CustomProviderDTO,
    CustomProviderSettingsDTO,
    SecretResponseDTO,
)
from oss.src.core.secrets.enums import CustomProviderKind, SecretKind
from oss.src.core.shared.dtos import Header
from oss.src.utils.env import env
from oss.tests.pytest.unit.gateways.conftest import LOOPBACK_ADDRESS, PUBLIC_ADDRESS

# Captured before conftest's autouse `_public_dns_by_default` replaces `socket.getaddrinfo`
# with a tuple whose family/type/proto are None (which real sockets cannot dial).
_REAL_GETADDRINFO = socket.getaddrinfo


def _generate_rsa_keypair() -> Tuple[str, str]:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private_pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode("ascii")
    public_pem = (
        key.public_key()
        .public_bytes(
            serialization.Encoding.PEM,
            serialization.PublicFormat.SubjectPublicKeyInfo,
        )
        .decode("ascii")
    )
    return private_pem, public_pem


def _generate_tls_material(tmp_path, hostnames: List[str]):
    """Create an ephemeral test CA and leaf certificate covering `hostnames`."""
    now = datetime.datetime.now(datetime.timezone.utc)

    ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Agenta Test CA")])
    ca_cert = (
        x509.CertificateBuilder()
        .subject_name(ca_name)
        .issuer_name(ca_name)
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(
            x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()),
            critical=False,
        )
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=True,
                crl_sign=True,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .sign(ca_key, hashes.SHA256())
    )

    leaf_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    leaf_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, hostnames[0])])
    san = x509.SubjectAlternativeName(
        [x509.DNSName(name) for name in hostnames]
        + [x509.IPAddress(ipaddress.ip_address(LOOPBACK_ADDRESS))]
    )
    leaf_cert = (
        x509.CertificateBuilder()
        .subject_name(leaf_name)
        .issuer_name(ca_name)
        .public_key(leaf_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()),
            critical=False,
        )
        .add_extension(
            x509.SubjectKeyIdentifier.from_public_key(leaf_key.public_key()),
            critical=False,
        )
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=True,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(san, critical=False)
        .sign(ca_key, hashes.SHA256())
    )

    ca_path = tmp_path / "ca.pem"
    cert_path = tmp_path / "server.pem"
    key_path = tmp_path / "server.key"

    ca_path.write_bytes(ca_cert.public_bytes(serialization.Encoding.PEM))
    cert_path.write_bytes(leaf_cert.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(
        leaf_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    return ca_path, cert_path, key_path


def _start_server(handler_cls, *, ssl_context: ssl.SSLContext = None):
    server = HTTPServer((LOOPBACK_ADDRESS, 0), handler_cls)
    if ssl_context is not None:
        server.socket = ssl_context.wrap_socket(server.socket, server_side=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, server.server_address[1]


def _vertex_route() -> LLMResolvedRoute:
    return LLMResolvedRoute(
        provider_key="vertex_ai",
        deployment_kind=LLMDeploymentKind.VERTEX,
        model="gemini-2.0-flash",
        extras={"vertex_project": "acme"},
        settings=LLMEndpointSettings(),
    )


def _vertex_secret(document: Dict) -> ResolvedSecret:
    data = CustomProviderDTO(
        kind=CustomProviderKind.CUSTOM,
        provider=CustomProviderSettingsDTO(
            key=None, extras={"vertex_ai_credentials": json.dumps(document)}
        ),
        models=[],
    ).model_dump()
    return ResolvedSecret(
        secret=SecretResponseDTO(
            kind=SecretKind.CUSTOM_PROVIDER, data=data, header=Header(name="vertex")
        ),
        owner=SecretOwner(kind=SecretOwnerKind.PROJECT, id=uuid4()),
        origin=SecretOrigin.VAULT,
    )


@pytest.fixture(autouse=True)
def _clean_vertex_minter_and_policy(monkeypatch):
    monkeypatch.setattr(auth_module, "_vertex_minter", None)
    monkeypatch.setattr(env.gateway_egress, "insecure_allowed", False)
    monkeypatch.setattr(env.mcp_gateway, "host_allowlist", [])
    monkeypatch.setattr(env.mock_gateways, "enabled", False)
    yield
    auth_module._vertex_minter = None


@pytest.fixture(scope="module")
def sa_keypair() -> Tuple[str, str]:
    return _generate_rsa_keypair()


def _trust_test_ca(monkeypatch, ca_path):
    from agenta.sdk.utils.net import tenant_client

    monkeypatch.setattr(
        "oss.src.core.gateways.egress.tenant_client",
        lambda **kwargs: tenant_client(
            verify=ssl.create_default_context(cafile=str(ca_path)), **kwargs
        ),
    )


def _service_account(private_key: str, *, token_uri: str) -> Dict:
    return {
        "type": "service_account",
        "project_id": "acme",
        "private_key_id": "test-key-id",
        "private_key": private_key,
        "client_email": "vertex-test@acme.iam.gserviceaccount.com",
        "token_uri": token_uri,
    }


def _patch_public_ip_to_loopback(monkeypatch, *, public_ip: str, target_port: int):
    """Route asyncio connects aimed at `(public_ip, target_port)` to the local test server,
    so the egress client reaches it through the fake public IP that DNS returns."""
    loop = asyncio.get_running_loop()
    real_create_connection = loop.create_connection

    async def _patched_create_connection(
        protocol_factory, host=None, port=None, *args, **kwargs
    ):
        if host == public_ip and port == target_port:
            host = LOOPBACK_ADDRESS
        return await real_create_connection(
            protocol_factory, host=host, port=port, *args, **kwargs
        )

    monkeypatch.setattr(loop, "create_connection", _patched_create_connection)


@pytest.mark.asyncio
async def test_vertex_token_uri_redirect_to_private_address_is_refused(
    tmp_path, monkeypatch, sa_keypair
):
    """A public token_uri answering 307 to an internal address must never be followed."""
    private_pem, _ = sa_keypair
    host = "public-redirect.example"
    ca_path, cert_path, key_path = _generate_tls_material(tmp_path, [host])

    private_hits: List[str] = []
    redirector_hits: List[str] = []

    class _PrivateHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            _ = self.rfile.read(length)
            private_hits.append(self.path)
            payload = json.dumps(
                {"access_token": "internal-token", "expires_in": 3600}
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_args):
            pass

    private_server, private_port = _start_server(_PrivateHandler)

    class _RedirectHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            _ = self.rfile.read(length)
            redirector_hits.append(self.headers.get("Host", ""))
            self.send_response(307)
            self.send_header(
                "Location", f"http://{LOOPBACK_ADDRESS}:{private_port}/internal-token"
            )
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, *_args):
            pass

    server_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server_ctx.load_cert_chain(certfile=str(cert_path), keyfile=str(key_path))
    redirector_server, redirector_port = _start_server(
        _RedirectHandler, ssl_context=server_ctx
    )

    try:
        _trust_test_ca(monkeypatch, ca_path)

        def _redirect_dns(name, port, *args, **kwargs):
            if name == host:
                return [
                    (
                        socket.AF_INET,
                        socket.SOCK_STREAM,
                        socket.IPPROTO_TCP,
                        "",
                        (PUBLIC_ADDRESS, port or 0),
                    )
                ]
            return _REAL_GETADDRINFO(name, port, *args, **kwargs)

        monkeypatch.setattr(socket, "getaddrinfo", _redirect_dns)
        _patch_public_ip_to_loopback(
            monkeypatch, public_ip=PUBLIC_ADDRESS, target_port=redirector_port
        )

        document = _service_account(
            private_pem, token_uri=f"https://{host}:{redirector_port}/token"
        )

        with pytest.raises(LLMUpstreamError):
            await build_auth_headers(_vertex_route(), _vertex_secret(document))

        assert redirector_hits == [f"{host}:{redirector_port}"]
        assert private_hits == []
        # A failed mint leaves no lock entry behind.
        assert auth_module._vertex_token_minter()._locks == {}
    finally:
        redirector_server.shutdown()
        redirector_server.server_close()
        private_server.shutdown()
        private_server.server_close()


@pytest.mark.asyncio
async def test_vertex_token_uri_dns_rebinding_never_reaches_private_address(
    tmp_path, monkeypatch, sa_keypair
):
    """A hostname resolving public at check time and private at connect time must never
    connect to the private address."""
    private_pem, _ = sa_keypair
    host = "rebind.example"
    ca_path, cert_path, key_path = _generate_tls_material(tmp_path, [host])

    private_hits: List[str] = []

    class _PrivateTLSHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            _ = self.rfile.read(length)
            private_hits.append(self.path)
            payload = json.dumps(
                {"access_token": "rebound-private-token", "expires_in": 3600}
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_args):
            pass

    server_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server_ctx.load_cert_chain(certfile=str(cert_path), keyfile=str(key_path))
    private_server, private_port = _start_server(
        _PrivateTLSHandler, ssl_context=server_ctx
    )

    try:
        _trust_test_ca(monkeypatch, ca_path)

        # 1st lookup (check time): public IP. 2nd+ lookup (connect time): loopback IP.
        lookup_count = 0

        def _rebinding_dns(name, port, *args, **kwargs):
            nonlocal lookup_count
            if name == host:
                lookup_count += 1
                ip = PUBLIC_ADDRESS if lookup_count == 1 else LOOPBACK_ADDRESS
                return [
                    (
                        socket.AF_INET,
                        socket.SOCK_STREAM,
                        socket.IPPROTO_TCP,
                        "",
                        (ip, port or 0),
                    )
                ]
            return _REAL_GETADDRINFO(name, port, *args, **kwargs)

        monkeypatch.setattr(socket, "getaddrinfo", _rebinding_dns)

        document = _service_account(
            private_pem, token_uri=f"https://{host}:{private_port}/token"
        )

        with pytest.raises(LLMUpstreamError):
            await build_auth_headers(_vertex_route(), _vertex_secret(document))

        assert private_hits == []
        # The document check and the token exchange each resolve and check the name once.
        # The second answer is loopback, so the exchange is refused before any connect.
        assert lookup_count == 2
    finally:
        private_server.shutdown()
        private_server.server_close()


@pytest.mark.asyncio
async def test_vertex_normal_token_exchange_succeeds_and_caches(
    tmp_path, monkeypatch, sa_keypair
):
    """Positive control: standard https://oauth2.googleapis.com/token mints a verified
    JWT-bearer token over the pinned TLS connection and caches it."""
    private_pem, public_pem = sa_keypair
    host = "oauth2.googleapis.com"
    ca_path, cert_path, key_path = _generate_tls_material(tmp_path, [host])

    received: List[Dict] = []

    class _TokenHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length).decode("utf-8")
            received.append(
                {
                    "path": self.path,
                    "host": self.headers.get("Host"),
                    "form": parse_qs(raw),
                }
            )
            payload = json.dumps(
                {
                    "access_token": "ya29.valid-vertex-token",
                    "expires_in": 3600,
                    "token_type": "Bearer",
                }
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_args):
            pass

    server_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server_ctx.load_cert_chain(certfile=str(cert_path), keyfile=str(key_path))
    token_server, token_port = _start_server(_TokenHandler, ssl_context=server_ctx)

    try:
        _trust_test_ca(monkeypatch, ca_path)

        token_lookups: List[str] = []

        def _token_dns(name, port, *args, **kwargs):
            if name == host:
                token_lookups.append(name)
                return [
                    (
                        socket.AF_INET,
                        socket.SOCK_STREAM,
                        socket.IPPROTO_TCP,
                        "",
                        (PUBLIC_ADDRESS, port or 0),
                    )
                ]
            return _REAL_GETADDRINFO(name, port, *args, **kwargs)

        monkeypatch.setattr(socket, "getaddrinfo", _token_dns)
        _patch_public_ip_to_loopback(
            monkeypatch, public_ip=PUBLIC_ADDRESS, target_port=token_port
        )

        document = _service_account(
            private_pem, token_uri=f"https://{host}:{token_port}/token"
        )

        first = await build_auth_headers(_vertex_route(), _vertex_secret(document))
        second = await build_auth_headers(_vertex_route(), _vertex_secret(document))

        assert first == {"Authorization": "Bearer ya29.valid-vertex-token"}
        assert second == {"Authorization": "Bearer ya29.valid-vertex-token"}
        assert len(received) == 1
        # Two document checks, one exchange preflight and one connection.
        assert len(token_lookups) == 4
        assert received[0]["path"] == "/token"
        assert received[0]["host"] == f"{host}:{token_port}"
        assert received[0]["form"]["grant_type"] == [
            "urn:ietf:params:oauth:grant-type:jwt-bearer"
        ]
        assertion = received[0]["form"]["assertion"][0]
        claims = google_jwt.decode(assertion, certs=public_pem, verify=True)
        assert claims["iss"] == "vertex-test@acme.iam.gserviceaccount.com"
        assert claims["aud"] == "https://oauth2.googleapis.com/token"
        assert claims["scope"] == "https://www.googleapis.com/auth/cloud-platform"
        # The lock entry goes away once the mint is done, and the cache holds no
        # credential text.
        minter = auth_module._vertex_token_minter()
        assert minter._locks == {}
        assert all(private_pem not in key[0] for key in minter._tokens)
    finally:
        token_server.shutdown()
        token_server.server_close()


@pytest.mark.asyncio
async def test_vertex_exempt_host_and_insecure_opt_in_still_work(
    monkeypatch, sa_keypair
):
    """Both `AGENTA_MCP_GATEWAY_HOST_ALLOWLIST` and
    `AGENTA_GATEWAYS_INSECURE_EGRESS_ALLOWED=true` must continue to work."""
    private_pem, _ = sa_keypair

    hits: List[str] = []

    class _PlainTokenHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            _ = self.rfile.read(length)
            hits.append(self.headers.get("Host", ""))
            payload = json.dumps(
                {"access_token": "ya29.opt-in-token", "expires_in": 3600}
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_args):
            pass

    server, port = _start_server(_PlainTokenHandler)
    try:
        monkeypatch.setattr(socket, "getaddrinfo", _REAL_GETADDRINFO)
        # 1. Opt-in via AGENTA_GATEWAYS_INSECURE_EGRESS_ALLOWED=true (plain http loopback)
        monkeypatch.setattr(env.gateway_egress, "insecure_allowed", True)
        doc_insecure = _service_account(
            private_pem, token_uri=f"http://{LOOPBACK_ADDRESS}:{port}/token"
        )
        headers = await build_auth_headers(
            _vertex_route(), _vertex_secret(doc_insecure)
        )
        assert headers == {"Authorization": "Bearer ya29.opt-in-token"}

        # 2. Opt-in via exempt host (AGENTA_MCP_GATEWAY_HOST_ALLOWLIST)
        auth_module._vertex_minter = None
        monkeypatch.setattr(env.gateway_egress, "insecure_allowed", False)
        monkeypatch.setattr(env.mcp_gateway, "host_allowlist", ["localhost"])
        doc_exempt = _service_account(
            private_pem, token_uri=f"http://localhost:{port}/token"
        )
        headers = await build_auth_headers(_vertex_route(), _vertex_secret(doc_exempt))
        assert headers == {"Authorization": "Bearer ya29.opt-in-token"}
        assert len(hits) == 2
    finally:
        server.shutdown()
        server.server_close()


# ---------------------------------------------------------------------------
# Token exchange answers: retries, lifetimes and refresh failures
# ---------------------------------------------------------------------------


def _answer(status: int, body: bytes = b"", headers=None) -> httpx.Response:
    # A streamed body, as a real connection gives; the minter reads raw bytes.
    return httpx.Response(status, headers=headers, stream=httpx.ByteStream(body))


def _token_answer(**fields) -> httpx.Response:
    return _answer(200, json.dumps(fields).encode())


def _mock_minter(monkeypatch, handler) -> "auth_module._VertexTokenMinter":
    async def _checked(url):
        return EgressTarget(
            url="https://203.0.113.10/token",
            headers=httpx.Headers({"Host": "oauth2.googleapis.com"}),
            original_url=url,
            pinned_address="203.0.113.10",
        )

    monkeypatch.setattr(auth_module, "open_egress", _checked)
    monkeypatch.setattr(auth_module, "_VERTEX_TOKEN_RETRY_DELAY_SECONDS", 0)
    return auth_module._VertexTokenMinter(transport=httpx.MockTransport(handler))


async def _mint(minter, private_pem):
    document = _service_account(
        private_pem, token_uri="https://oauth2.googleapis.com/token"
    )
    token, _ = await minter.get_access_token_async(
        credentials=document, project_id="acme"
    )
    return token


@pytest.mark.asyncio
async def test_vertex_token_exchange_retries_a_brief_server_error(
    monkeypatch, sa_keypair
):
    answers = [_answer(503), _token_answer(access_token="t1")]
    minter = _mock_minter(monkeypatch, lambda request: answers.pop(0))

    assert await _mint(minter, sa_keypair[0]) == "t1"
    assert answers == []


@pytest.mark.asyncio
async def test_vertex_token_exchange_does_not_retry_a_client_error(
    monkeypatch, sa_keypair
):
    calls: List[int] = []

    def _handler(request):
        calls.append(1)
        return _answer(400, b'{"error": "invalid_grant"}')

    minter = _mock_minter(monkeypatch, _handler)
    with pytest.raises(LLMUpstreamError):
        await _mint(minter, sa_keypair[0])
    assert len(calls) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("expires_in", ["1e309", -5, 0, "soon", True])
async def test_vertex_token_exchange_refuses_an_invalid_lifetime(
    monkeypatch, sa_keypair, expires_in
):
    raw = (
        b'{"access_token": "t1", "expires_in": '
        + (
            expires_in.encode()
            if isinstance(expires_in, str) and expires_in != "soon"
            else json.dumps(expires_in).encode()
        )
        + b"}"
    )
    minter = _mock_minter(monkeypatch, lambda request: _answer(200, raw))

    with pytest.raises(LLMUpstreamError):
        await _mint(minter, sa_keypair[0])
    assert minter._tokens == {}


@pytest.mark.asyncio
async def test_vertex_token_exchange_refuses_a_compressed_answer(
    monkeypatch, sa_keypair
):
    minter = _mock_minter(
        monkeypatch,
        lambda request: _answer(200, b"...", headers={"Content-Encoding": "gzip"}),
    )
    with pytest.raises(LLMUpstreamError):
        await _mint(minter, sa_keypair[0])


@pytest.mark.asyncio
async def test_vertex_short_lived_token_is_reused_by_the_next_caller(
    monkeypatch, sa_keypair
):
    calls: List[int] = []

    def _handler(request):
        calls.append(1)
        return _token_answer(access_token="short", expires_in=180)

    minter = _mock_minter(monkeypatch, _handler)
    assert await _mint(minter, sa_keypair[0]) == "short"
    assert await _mint(minter, sa_keypair[0]) == "short"
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_vertex_failed_refresh_keeps_a_still_valid_token(monkeypatch, sa_keypair):
    answers = [_token_answer(access_token="old", expires_in=3600)]
    minter = _mock_minter(monkeypatch, lambda request: answers.pop(0))
    assert await _mint(minter, sa_keypair[0]) == "old"

    # The token is now due for refresh but not expired, and the endpoint is down.
    key = next(iter(minter._tokens))
    token, _, expires_at = minter._tokens[key]
    minter._tokens[key] = (token, 0.0, expires_at)
    answers.extend([_answer(503)] * auth_module._VERTEX_TOKEN_ATTEMPTS)

    assert await _mint(minter, sa_keypair[0]) == "old"
    assert answers == []
    # The next caller uses the old token at once instead of repeating the failed refresh.
    assert await _mint(minter, sa_keypair[0]) == "old"


@pytest.mark.asyncio
async def test_vertex_slow_answer_does_not_stretch_the_cached_expiry(
    monkeypatch, sa_keypair
):
    clock = [1000.0]
    monkeypatch.setattr(auth_module.time, "monotonic", lambda: clock[0])

    def _slow_answer(request):
        clock[0] += 20  # the answer arrives 20 seconds after the request
        return _token_answer(access_token="old", expires_in=3600)

    answers = [_slow_answer]
    minter = _mock_minter(monkeypatch, lambda request: answers.pop(0)(request))
    assert await _mint(minter, sa_keypair[0]) == "old"

    # 3605 seconds after the request the token has expired, so a failed refresh must not
    # hand it out.
    clock[0] = 1000.0 + 3605
    answers.extend([lambda request: _answer(503)] * auth_module._VERTEX_TOKEN_ATTEMPTS)
    with pytest.raises(LLMUpstreamError):
        await _mint(minter, sa_keypair[0])
