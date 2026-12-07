"""Every endpoint an SSO issuer's discovery document names passes the egress check,
and SuperTokens' subsequent token, JWKS, and userinfo requests are pinned to the
checked IP with redirects disabled."""

import json
import socket
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import jwt as pyjwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from jwt.algorithms import RSAAlgorithm
from supertokens_python.recipe.thirdparty.provider import RedirectUriInfo
from supertokens_python.recipe.thirdparty.recipe_implementation import (
    find_and_create_provider_instance,
)

from oss.src.core.auth.supertokens import overrides

ISSUER = "https://idp.test.agenta.ai"
GOOD = {
    "authorization_endpoint": f"{ISSUER}/authorize",
    "token_endpoint": f"{ISSUER}/token",
    "userinfo_endpoint": f"{ISSUER}/userinfo",
    "jwks_uri": f"{ISSUER}/jwks",
}


@pytest.fixture
def discovery(monkeypatch):
    state = {"document": GOOD, "status": 200, "requests": []}

    def handler(request):
        state["requests"].append(request)
        return httpx.Response(state["status"], json=state["document"])

    real_client = httpx.AsyncClient

    def client(**kwargs):
        return real_client(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(overrides.httpx, "AsyncClient", client)

    def check(url):
        if "internal" in url:
            raise ValueError("blocked")
        return "203.0.113.10"

    monkeypatch.setattr(overrides, "resolve_validated_webhook_ip", check)
    return state


@pytest.mark.asyncio
async def test_checked_endpoints_are_returned(discovery):
    endpoints = await overrides._fetch_checked_oidc_endpoints(ISSUER)

    assert endpoints == GOOD
    request = discovery["requests"][0]
    assert request.url.host == "203.0.113.10"
    assert request.headers["host"] == "idp.test.agenta.ai"


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["token_endpoint", "userinfo_endpoint", "jwks_uri"])
async def test_an_endpoint_that_fails_the_check_is_refused(discovery, field):
    discovery["document"] = {**GOOD, field: "https://metadata.internal/token"}

    with pytest.raises(ValueError):
        await overrides._fetch_checked_oidc_endpoints(ISSUER)


@pytest.mark.asyncio
async def test_an_issuer_that_fails_the_check_is_never_fetched(discovery):
    with pytest.raises(ValueError):
        await overrides._fetch_checked_oidc_endpoints("https://idp.internal")
    assert discovery["requests"] == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "document"),
    [
        (404, GOOD),
        (200, {k: v for k, v in GOOD.items() if k != "token_endpoint"}),
        (200, ["not", "an", "object"]),
    ],
)
async def test_an_unusable_document_gives_no_endpoints(discovery, status, document):
    discovery["status"] = status
    discovery["document"] = document

    assert await overrides._fetch_checked_oidc_endpoints(ISSUER) is None


# ---------------------------------------------------------------------------
# Dynamic OIDC provider: token, JWKS and userinfo calls
# ---------------------------------------------------------------------------


def _wire_dynamic_provider_db(monkeypatch, *, issuer_url: str):
    org_id = uuid4()
    monkeypatch.setattr(
        overrides.db_manager,
        "get_organization_by_slug",
        AsyncMock(return_value=SimpleNamespace(id=org_id)),
    )
    provider_row = SimpleNamespace(
        id=uuid4(), flags={"is_active": True, "is_valid": True}, secret_id=uuid4()
    )
    monkeypatch.setattr(
        overrides,
        "providers_dao",
        SimpleNamespace(get_by_slug=AsyncMock(return_value=provider_row)),
    )
    secret = SimpleNamespace(
        data={
            "provider": {
                "issuer_url": issuer_url,
                "client_id": "oidc-client",
                "client_secret": "oidc-secret",
            }
        }
    )
    vault = SimpleNamespace(get_secret_by_id=AsyncMock(return_value=secret))
    monkeypatch.setattr(overrides, "VaultService", lambda *_args: vault, raising=False)
    monkeypatch.setattr(overrides, "SecretsDAO", lambda: None, raising=False)


@pytest.mark.asyncio
async def test_dynamic_oidc_endpoints_are_checked_again_when_called(monkeypatch):
    """Endpoints that passed discovery are resolved and checked again on every call. When a
    name now resolves to loopback, the token, JWKS and userinfo calls are refused before any
    connection opens."""
    host = "idp-recheck.example"
    issuer = f"https://{host}"
    endpoints = {
        "authorization_endpoint": f"{issuer}/authorize",
        "token_endpoint": f"{issuer}/token",
        "userinfo_endpoint": f"{issuer}/userinfo",
        "jwks_uri": f"{issuer}/jwks",
    }
    _wire_dynamic_provider_db(monkeypatch, issuer_url=issuer)
    monkeypatch.setattr(
        overrides,
        "_fetch_checked_oidc_endpoints",
        AsyncMock(return_value=endpoints),
    )

    real_getaddrinfo = socket.getaddrinfo

    def _loopback_dns(name, p, *args, **kwargs):
        if name in (host, host.encode()):
            return [
                (
                    socket.AF_INET,
                    socket.SOCK_STREAM,
                    socket.IPPROTO_TCP,
                    "",
                    ("127.0.0.1", p or 0),
                )
            ]
        return real_getaddrinfo(name, p, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", _loopback_dns)

    provider_input = await overrides._get_dynamic_oidc_provider("sso:acme:okta")
    assert provider_input is not None
    provider = await find_and_create_provider_instance(
        [provider_input], "sso:acme:okta", None, {}
    )
    assert provider is not None

    with pytest.raises(ValueError, match="blocked IP"):
        await provider.exchange_auth_code_for_oauth_tokens(
            RedirectUriInfo(
                redirect_uri_on_provider_dashboard="https://app.agenta.ai/cb",
                redirect_uri_query_params={"code": "auth-code"},
                pkce_code_verifier=None,
            ),
            {},
        )

    with pytest.raises(ValueError, match="blocked IP"):
        await provider.get_user_info({"access_token": "tok", "id_token": "a.b.c"}, {})

    with pytest.raises(ValueError, match="blocked IP"):
        await provider.get_user_info({"access_token": "tok"}, {})


@pytest.mark.asyncio
async def test_dynamic_oidc_endpoints_refuse_redirects(monkeypatch):
    """A 307 redirect on token, JWKS, or userinfo endpoints must be refused without following."""
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            307, headers={"Location": "http://169.254.169.254/latest/meta-data/"}
        )

    real_client = httpx.AsyncClient

    def mock_client(**kwargs):
        return real_client(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(overrides.httpx, "AsyncClient", mock_client)
    monkeypatch.setattr(
        overrides, "resolve_validated_webhook_ip", lambda _url: "203.0.113.10"
    )
    _wire_dynamic_provider_db(monkeypatch, issuer_url=ISSUER)
    monkeypatch.setattr(
        overrides, "_fetch_checked_oidc_endpoints", AsyncMock(return_value=GOOD)
    )

    provider_input = await overrides._get_dynamic_oidc_provider("sso:acme:okta")
    assert provider_input is not None
    provider = await find_and_create_provider_instance(
        [provider_input], "sso:acme:okta", None, {}
    )
    assert provider is not None

    with pytest.raises(ValueError, match="redirect"):
        await provider.exchange_auth_code_for_oauth_tokens(
            RedirectUriInfo(
                redirect_uri_on_provider_dashboard="https://app.agenta.ai/cb",
                redirect_uri_query_params={"code": "auth-code"},
                pkce_code_verifier=None,
            ),
            {},
        )

    with pytest.raises(ValueError, match="redirect"):
        await provider.get_user_info({"access_token": "tok", "id_token": "a.b.c"}, {})

    with pytest.raises(ValueError, match="redirect"):
        await provider.get_user_info({"access_token": "tok"}, {})

    assert len(seen) == 3
    assert all(req.url.host == "203.0.113.10" for req in seen)


@pytest.mark.asyncio
async def test_dynamic_oidc_normal_login_pins_every_outbound_request(monkeypatch):
    """Positive control: normal OIDC token exchange, JWKS verification, and userinfo
    lookup succeed and travel exclusively over the pinned IP with Host + SNI."""
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = json.loads(RSAAlgorithm.to_jwk(key.public_key()))
    jwk["kid"] = "k1"
    jwk["use"] = "sig"
    jwk["alg"] = "RS256"
    id_token = pyjwt.encode(
        {
            "sub": "user-42",
            "email": "alice@acme.test",
            "email_verified": True,
            "aud": "oidc-client",
        },
        key,
        algorithm="RS256",
        headers={"kid": "k1"},
    )

    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path == "/.well-known/openid-configuration":
            return httpx.Response(200, json=GOOD)
        if request.url.path == "/token":
            return httpx.Response(
                200, json={"access_token": "oidc-access-token", "id_token": id_token}
            )
        if request.url.path == "/jwks":
            return httpx.Response(200, json={"keys": [jwk]})
        if request.url.path == "/userinfo":
            assert request.headers["authorization"] == "Bearer oidc-access-token"
            return httpx.Response(
                200,
                json={
                    "sub": "user-42",
                    "email": "alice@acme.test",
                    "email_verified": True,
                },
            )
        return httpx.Response(404)

    real_client = httpx.AsyncClient

    def mock_client(**kwargs):
        return real_client(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(overrides.httpx, "AsyncClient", mock_client)
    monkeypatch.setattr(
        overrides, "resolve_validated_webhook_ip", lambda _url: "203.0.113.10"
    )
    _wire_dynamic_provider_db(monkeypatch, issuer_url=ISSUER)

    provider_input = await overrides._get_dynamic_oidc_provider("sso:acme:okta")
    assert provider_input is not None
    provider = await find_and_create_provider_instance(
        [provider_input], "sso:acme:okta", None, {}
    )
    assert provider is not None

    tokens = await provider.exchange_auth_code_for_oauth_tokens(
        RedirectUriInfo(
            redirect_uri_on_provider_dashboard="https://app.agenta.ai/cb",
            redirect_uri_query_params={"code": "auth-code"},
            pkce_code_verifier=None,
        ),
        {},
    )
    assert tokens["access_token"] == "oidc-access-token"

    user_info = await provider.get_user_info(tokens, {})
    assert user_info.third_party_user_id == "user-42"
    assert user_info.email is not None
    assert user_info.email.id == "alice@acme.test"
    assert user_info.email.is_verified is True

    assert [req.url.path for req in seen] == [
        "/.well-known/openid-configuration",
        "/token",
        "/jwks",
        "/userinfo",
    ]
    for req in seen:
        assert req.url.host == "203.0.113.10"
        assert req.headers["host"] == "idp.test.agenta.ai"
        assert req.extensions["sni_hostname"] == "idp.test.agenta.ai"
