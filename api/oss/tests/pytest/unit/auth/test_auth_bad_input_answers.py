"""Bad input on the sign-in routes gets a 4xx with a fixed text, on the real app.

SuperTokens serves these routes from its middleware. Each case is answered before any
call to its core, so the tests run without one.
"""

import json
from base64 import b64encode
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from supertokens_python.recipe.oauth2provider.api.implementation import (
    APIImplementation as OAuth2ProviderAPIImplementation,
)

import oss.src.core.auth.supertokens.overrides as overrides
from entrypoints.routers import app

_INVALID = {"detail": "This request is not valid."}
_JSON = {"content-type": "application/json"}


@pytest.fixture
def client(supertokens_initialized):
    return TestClient(app, raise_server_exceptions=False)


@pytest.mark.parametrize(
    "body",
    [
        b"[]",
        b'"x"',
        b"5",
        b'{"thirdPartyId": "google", "redirectURIInfo": "x"}',
        b'{"thirdPartyId": "google", "oAuthTokens": "x"}',
        b'{"thirdPartyId": "google", "clientType": {}, "oAuthTokens": {}}',
        b'{"thirdPartyId": "goo\\u0000gle", "oAuthTokens": {}}',
    ],
)
@pytest.mark.parametrize(
    "path",
    [
        "/api/auth/signinup",
        "/auth/signinup",
        "/api/auth/signinup/",
    ],
)
def test_sign_in_up_refuses_a_body_of_the_wrong_shape(client, path, body):
    response = client.post(path, content=body, headers=_JSON)

    assert response.status_code == 400
    assert response.json() == _INVALID


# Paths whose text is not exactly a sign-in path. Expected answer: 404.
_OTHER_SPELLINGS = [
    "/apiauth/signinup",
    "/api/apiauth/signinup",
    "/api/auth/signinup;x",
    "/api/auth/signinup%3Fx",
    "/api/auth/signinup%23x",
    "/api/auth/signinup%20",
]


@pytest.mark.parametrize("path", _OTHER_SPELLINGS)
def test_other_spellings_of_a_sign_in_path_are_not_served(client, path):
    response = client.post(path, content=b"[]", headers=_JSON)

    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}


def test_unknown_provider_gets_a_fixed_answer(client, monkeypatch):
    from supertokens_python.recipe.thirdparty.recipe import ThirdPartyRecipe

    async def unknown_provider(**kwargs):
        return None

    # The normal provider lookup reads tenant settings from the core.
    monkeypatch.setattr(
        ThirdPartyRecipe.get_instance().recipe_implementation,
        "get_provider",
        unknown_provider,
    )

    response = client.post(
        "/api/auth/signinup",
        json={"thirdPartyId": "unknown-provider", "oAuthTokens": {}},
    )
    assert response.status_code == 400
    assert response.json() == _INVALID


def test_sign_in_up_refuses_a_body_over_the_limit(client):
    body = b'{"thirdPartyId": "' + b"A" * 200_000 + b'"}'

    response = client.post("/api/auth/signinup", content=body, headers=_JSON)

    assert response.status_code == 413
    assert response.json() == {"detail": "This request is too large."}


_OAUTH2_PROVIDER_ROUTES = [
    ("GET", "/api/auth/oauth/login"),
    ("GET", "/api/auth/oauth/login?loginChallenge=abc"),
    ("GET", "/api/auth/oauth/login/info?loginChallenge=abc"),
    ("GET", "/api/auth/oauth/auth"),
    ("POST", "/api/auth/oauth/token"),
    ("GET", "/api/auth/oauth/userinfo"),
    ("POST", "/api/auth/oauth/revoke"),
    ("POST", "/api/auth/oauth/introspect"),
    ("GET", "/api/auth/oauth/end_session"),
    ("POST", "/api/auth/oauth/end_session"),
    ("POST", "/api/auth/oauth/logout"),
]


@pytest.mark.parametrize("method, path", _OAUTH2_PROVIDER_ROUTES)
def test_oauth2_provider_routes_answer_like_an_unknown_path(client, method, path):
    unknown = client.request(method, "/api/auth/no-such-route")
    assert unknown.status_code == 404

    response = client.request(method, path)

    assert response.status_code == 404
    assert response.content == unknown.content


def test_every_oauth2_provider_route_is_turned_off():
    implementation = overrides.disable_oauth2provider_apis(
        OAuth2ProviderAPIImplementation()
    )

    flags = {
        name: value
        for name, value in vars(implementation).items()
        if name.startswith("disable_")
    }
    assert "disable_token_post" in flags
    assert all(value is True for value in flags.values())


@pytest.mark.parametrize(
    "path",
    [
        "/api/auth/callback/apple",
        "/api/auth/callback/apple/",
        "/api/auth/public/callback/apple",
        "/api/apiauth/callback/apple",
        "/apiauth/callback/apple",
    ],
)
def test_apple_form_post_route_is_off_without_apple_sign_in(client, path):
    state = _apple_state({"frontendRedirectURI": "https://other.example/cb"})

    response = client.post(
        path, data={"code": "x", "state": state}, follow_redirects=False
    )

    assert response.status_code == 404
    assert "location" not in response.headers


def _apple_state(value) -> str:
    return b64encode(json.dumps(value).encode()).decode()


@pytest.fixture
def app_urls(monkeypatch):
    monkeypatch.setattr(overrides.env.agenta, "web_url", "https://app.example")
    monkeypatch.setattr(
        overrides.env.agenta, "app_origins", ["http://localhost:3000"], raising=False
    )


@pytest.mark.parametrize(
    "redirect",
    ["https://app.example/m/auth/callback/apple", "http://LOCALHOST:3000/cb?x=1"],
)
def test_apple_state_that_names_the_app_passes(app_urls, redirect):
    form = {"state": _apple_state({"frontendRedirectURI": redirect}), "code": "c"}

    assert overrides._is_apple_redirect_to_the_app(form) is True


@pytest.mark.parametrize(
    "form",
    [
        {},
        {"state": "y"},
        {"state": "not base64 !!"},
        {"state": 5},
        {"state": b64encode(b"\xff\xfe").decode()},
        {"state": b64encode(b"not json").decode()},
        {"state": _apple_state([])},
        {"state": _apple_state({})},
        {"state": _apple_state({"frontendRedirectURI": 5})},
        {"state": _apple_state({"frontendRedirectURI": "https://other.example/cb"})},
        {"state": _apple_state({"frontendRedirectURI": "https://app.example.evil/cb"})},
        {"state": _apple_state({"frontendRedirectURI": "//app.example/cb"})},
        {"state": _apple_state({"frontendRedirectURI": "javascript:alert(1)"})},
        {"state": _apple_state({"frontendRedirectURI": "/m/auth"})},
        {"state": b64encode(b"[" * 100_000).decode()},
        {"state": _apple_state({"frontendRedirectURI": "https://app.example/\ud800"})},
        {"state": _apple_state({"frontendRedirectURI": "https://app.example/\u00e9"})},
        {"state": _apple_state({"frontendRedirectURI": "https://app.example/a\nb"})},
        {"state": _apple_state({"frontendRedirectURI": "https://app.example/a\x7f"})},
    ],
)
def test_apple_state_that_does_not_name_the_app_is_refused(app_urls, form):
    assert overrides._is_apple_redirect_to_the_app(form) is False


async def test_apple_form_post_with_a_refused_state_returns_400(app_urls, monkeypatch):
    calls = []

    async def original(form_post_info, api_options, user_context):
        calls.append(form_post_info)
        return "redirected"

    implementation = overrides.override_thirdparty_apis(
        SimpleNamespace(sign_in_up_post=None, apple_redirect_handler_post=original)
    )
    handler = implementation.apple_redirect_handler_post

    events = []
    monkeypatch.setattr(
        overrides.log, "info", lambda *args, **kwargs: events.append(kwargs)
    )
    monkeypatch.setattr(overrides, "get_client_ip", lambda request: "caller")

    with pytest.raises(HTTPException) as refused:
        await handler({"state": "y"}, SimpleNamespace(request=None), {})
    assert refused.value.status_code == 400
    assert refused.value.detail == "This request is not valid."
    assert calls == []
    assert events == [{"reason": "apple_state_not_for_the_app", "client_ip": "caller"}]

    good = {"state": _apple_state({"frontendRedirectURI": "https://app.example/cb"})}
    assert await handler(good, None, {}) == "redirected"
    assert calls == [good]
