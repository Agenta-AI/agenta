"""SSRF guard on OrganizationProvidersService.test_oidc_connection's issuer_url."""

import httpcore
import pytest

from ee.src.core.organizations.service import OrganizationProvidersService


class _FakeResponse:
    def __init__(self, status_code=200, payload=None):
        self.status_code = status_code
        self._payload = payload or {
            "authorization_endpoint": "https://idp.example/auth",
            "token_endpoint": "https://idp.example/token",
            "userinfo_endpoint": "https://idp.example/userinfo",
        }

    def json(self):
        return self._payload


class _FakeAsyncClient:
    calls = []

    def __init__(self, *_args, **_kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return False

    async def get(self, url, **kwargs):
        _FakeAsyncClient.calls.append((url, kwargs))
        return _FakeResponse()


def _record_connections(monkeypatch):
    connected = []

    async def connect(self, address, *args, **kwargs):
        connected.append(address)
        raise OSError("test network is closed")

    monkeypatch.setattr(httpcore.AnyIOBackend, "connect_tcp", connect)
    return connected


@pytest.fixture(autouse=True)
def _reset_calls():
    _FakeAsyncClient.calls = []
    yield
    _FakeAsyncClient.calls = []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "issuer_url",
    [
        "http://169.254.169.254",
        "https://127.0.0.1",
        "https://10.0.0.5",
        "https://localhost",
        "https://192.168.1.1",
    ],
)
async def test_oidc_connection_blocks_internal_issuer_url(issuer_url, monkeypatch):
    connected = _record_connections(monkeypatch)

    result = await OrganizationProvidersService.test_oidc_connection(
        issuer_url=issuer_url,
        client_id="client",
        client_secret="secret",
    )

    assert result is False
    # Fails closed before a socket opens to the blocked target.
    assert connected == []


@pytest.mark.asyncio
async def test_oidc_connection_allows_public_issuer_url(monkeypatch):
    monkeypatch.setattr(
        "ee.src.core.organizations.service.tenant_client", _FakeAsyncClient
    )

    result = await OrganizationProvidersService.test_oidc_connection(
        issuer_url="https://idp.example",
        client_id="client",
        client_secret="secret",
    )

    assert result is True
    assert len(_FakeAsyncClient.calls) == 1
    called_url, _ = _FakeAsyncClient.calls[0]
    assert called_url == "https://idp.example/.well-known/openid-configuration"


@pytest.mark.asyncio
async def test_oidc_connection_blocks_private_ip_by_default(monkeypatch):
    connected = _record_connections(monkeypatch)

    result = await OrganizationProvidersService.test_oidc_connection(
        issuer_url="https://10.0.0.9",
        client_id="client",
        client_secret="secret",
    )

    assert result is False
    assert connected == []
