"""Unit tests for the routing auth middleware's credential exchange.

The workflow service exchanges the END USER's credential at `GET /permissions/check`, so
the token it forwards says nothing about who is asking. These tests pin the one thing that
does: the runtime key header that tells the platform a run is starting.
"""

from __future__ import annotations

import asyncio
import gzip
import json
import zlib
from types import SimpleNamespace
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi import HTTPException, Request as FastAPIRequest
from fastapi.testclient import TestClient
from starlette.datastructures import Headers
from starlette.requests import Request as StarletteRequest

import agenta as ag
from agenta.sdk.decorators import routing as routing_module
from agenta.sdk.decorators.routing import (
    apply_invoke_prelude,
    create_app,
    forward_request_headers,
    forward_response_headers,
    forward_user_invoke,
    record_inband_approval_answers,
    route,
)
from agenta.sdk.models.workflows import WorkflowInvokeRequest
from agenta.sdk.utils.cache import TTLLRUCache

from agenta.sdk.middlewares.routing import auth as auth_module
from agenta.sdk.middlewares.routing.forwarding import ForwardStreamErrorMiddleware
from oss.tests.pytest.utils.workflow_runtime import (
    offline_workflow_runtime,
    unique_handler,
)

REAL_ASYNC_CLIENT = httpx.AsyncClient


class _FakeRequest:
    def __init__(self) -> None:
        self.headers = {"authorization": "ApiKey caller-key"}
        self.cookies: Dict[str, str] = {}
        self.state = SimpleNamespace(otel={"baggage": {"project_id": "project-1"}})
        self.query_params: Dict[str, str] = {}


class _FakeResponse:
    def __init__(self, body: Dict[str, Any]) -> None:
        self.status_code = 200
        self._body = body
        self.headers: Dict[str, str] = {}

    def json(self) -> Dict[str, Any]:
        return self._body


class _FakeAsyncClient:
    """Stands in for httpx.AsyncClient; records the headers each call carried."""

    call_count = 0
    body: Dict[str, Any] = {}
    last_headers: Optional[Dict[str, str]] = None

    async def __aenter__(self) -> "_FakeAsyncClient":
        return self

    async def __aexit__(self, *args: Any) -> None:
        return None

    async def get(self, *args: Any, **kwargs: Any) -> _FakeResponse:
        type(self).call_count += 1
        type(self).last_headers = kwargs.get("headers")
        return _FakeResponse(type(self).body)


@pytest.fixture
def platform(monkeypatch):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_module, "_CACHE_ENABLED", True)
    monkeypatch.setattr(auth_module, "_cache", TTLLRUCache())
    _FakeAsyncClient.call_count = 0
    _FakeAsyncClient.body = {}
    _FakeAsyncClient.last_headers = None
    monkeypatch.setattr(auth_module.httpx, "AsyncClient", _FakeAsyncClient)
    return _FakeAsyncClient


async def _get_credentials() -> Optional[str]:
    return await auth_module.get_credentials(
        _FakeRequest(),  # type: ignore[arg-type]
        "http://agenta.test",
    )


async def test_deny_body_raises(platform):
    platform.body = {"effect": "deny"}

    with pytest.raises(auth_module.DenyException):
        await _get_credentials()


async def test_the_runtime_key_rides_the_exchange_when_configured(
    platform, monkeypatch
):
    # What tells the platform that a run is starting, rather than a browser asking for a
    # credential: the exchange forwards the END USER's token either way, so this header
    # is the only thing that distinguishes them.
    monkeypatch.setattr(auth_module, "_RUNTIME_KEY", "runtime-key-for-tests")
    platform.body = {"effect": "allow", "credentials": "Secret general-token"}

    await _get_credentials()

    assert platform.last_headers["X-Agenta-Runtime-Key"] == "runtime-key-for-tests"
    # The caller's own credential still travels; the key identifies the runtime, it does
    # not replace the principal.
    assert platform.last_headers["Authorization"] == "ApiKey caller-key"


async def test_no_runtime_key_means_no_header(platform, monkeypatch):
    # A deployment that configures none simply gets an ungranted credential; it must not
    # send an empty header that a comparison might treat as a value.
    monkeypatch.setattr(auth_module, "_RUNTIME_KEY", "")
    platform.body = {"effect": "allow", "credentials": "Secret general-token"}

    await _get_credentials()

    assert "X-Agenta-Runtime-Key" not in (platform.last_headers or {})


async def test_a_missing_runtime_key_says_so_once(platform, monkeypatch, caplog):
    # The failure it causes reports a missing provider key, which is the wrong advice for
    # this cause. The standalone-run advice is misleading here, and an operator who never
    # set the dedicated runtime key has no other way to reach the actual cause.
    monkeypatch.setattr(auth_module, "_RUNTIME_KEY", "")
    monkeypatch.setattr(auth_module, "_RUNTIME_KEY_WARNED", False)
    platform.body = {"effect": "allow", "credentials": "Secret general-token"}

    with caplog.at_level("WARNING"):
        await _get_credentials()
        await _get_credentials()

    notices = [
        record
        for record in caplog.records
        if "no platform runtime key configured" in record.getMessage()
    ]
    assert len(notices) == 1
    assert "AGENTA_SERVICES_INTERNAL_KEY" in notices[0].getMessage()
    assert "AGENTA_AUTH_KEY" not in notices[0].getMessage()


def test_runtime_key_configuration_never_falls_back_to_the_admin_key(monkeypatch):
    configured = {"AGENTA_AUTH_KEY": "administrator-key"}
    monkeypatch.setattr(
        auth_module,
        "getenv",
        lambda name, default=None: configured.get(name, default),
    )

    assert auth_module._runtime_key_from_environment() == ""


def test_runtime_key_placeholder_is_treated_as_unconfigured(monkeypatch):
    monkeypatch.setattr(
        auth_module,
        "getenv",
        lambda name, default=None: (
            "replace-me" if name == "AGENTA_SERVICES_INTERNAL_KEY" else default
        ),
    )

    assert auth_module._runtime_key_from_environment() == ""


def test_the_exchange_cache_keeps_the_m1_ttl():
    """The services path keeps M1's exchange cache (the middleware TTL), so M2 adds no
    API call per request."""

    from agenta.sdk.utils.cache import CACHE_TTL

    assert auth_module._cache.ttl == CACHE_TTL


async def test_an_allowed_exchange_is_reused_within_the_ttl(platform):
    platform.body = {"effect": "allow", "credentials": "Secret general-token"}
    assert await _get_credentials() == "Secret general-token"
    platform.body = {"effect": "deny"}
    assert await _get_credentials() == "Secret general-token"
    assert platform.call_count == 1


async def test_after_the_ttl_the_platform_decides_again(platform, monkeypatch):
    import agenta.sdk.utils.cache as cache_module

    now = [1000.0]
    monkeypatch.setattr(cache_module, "time", lambda: now[0])
    platform.body = {"effect": "allow", "credentials": "Secret general-token"}
    await _get_credentials()
    now[0] += auth_module._cache.ttl + 1
    platform.body = {"effect": "deny"}
    with pytest.raises(auth_module.DenyException) as denied:
        await _get_credentials()
    assert denied.value.status_code == 403
    assert platform.call_count == 2


async def test_a_structured_refusal_is_passed_through(platform, monkeypatch):
    denial = {
        "code": "access_denied",
        "message": "no",
        "details": {"reason": "not_member"},
    }

    async def _get(self, *args, **kwargs):
        response = _FakeResponse({"detail": denial})
        response.status_code = 403
        return response

    monkeypatch.setattr(platform, "get", _get)
    with pytest.raises(auth_module.DenyException) as denied:
        await _get_credentials()
    assert denied.value.status_code == 403
    assert denied.value.content == denial


def _starlette_request(
    *,
    headers: Optional[List[tuple[bytes, bytes]]] = None,
    path: str = "/invoke",
    method: str = "POST",
    query_string: bytes = b"",
    forward_user_runs: Optional[bool] = None,
) -> StarletteRequest:
    request = StarletteRequest(
        {
            "type": "http",
            "method": method,
            "path": path,
            "headers": headers or [],
            "query_string": query_string,
        }
    )
    if forward_user_runs is not None:
        request.state.forward_user_runs = forward_user_runs
    return request


def test_select_request_credential_for_each_source_and_paired_orders():
    xag_only = _starlette_request(
        headers=[(b"x-ag-credentials", b"ApiKey xag-1")],
        forward_user_runs=True,
    )
    assert auth_module.select_request_credential(xag_only) == ("ApiKey xag-1", None)
    assert auth_module.credential_request_kwargs(xag_only) == (
        {"Authorization": "ApiKey xag-1"},
        None,
    )

    auth_only = _starlette_request(
        headers=[(b"authorization", b"ApiKey auth-1")],
        forward_user_runs=True,
    )
    assert auth_module.select_request_credential(auth_only) == ("ApiKey auth-1", None)
    assert auth_module.credential_request_kwargs(auth_only) == (
        {"Authorization": "ApiKey auth-1"},
        None,
    )

    cookie_only = _starlette_request(
        headers=[(b"cookie", b"sAccessToken=cookie-1")],
        forward_user_runs=True,
    )
    assert auth_module.select_request_credential(cookie_only) == (None, "cookie-1")
    assert auth_module.credential_request_kwargs(cookie_only) == (
        {},
        {"sAccessToken": "cookie-1"},
    )

    paired_xag_first = _starlette_request(
        headers=[
            (b"x-ag-credentials", b"ApiKey key-a"),
            (b"authorization", b"ApiKey key-b"),
            (b"cookie", b"sAccessToken=cookie-c"),
        ],
        forward_user_runs=True,
    )
    assert auth_module.select_request_credential(paired_xag_first) == (
        "ApiKey key-a",
        None,
    )
    assert auth_module.credential_request_kwargs(paired_xag_first) == (
        {"Authorization": "ApiKey key-a"},
        None,
    )

    paired_auth_first = _starlette_request(
        headers=[
            (b"authorization", b"ApiKey key-b"),
            (b"x-ag-credentials", b"ApiKey key-a"),
            (b"cookie", b"sAccessToken=cookie-c"),
        ],
        forward_user_runs=True,
    )
    assert auth_module.select_request_credential(paired_auth_first) == (
        "ApiKey key-a",
        None,
    )
    assert auth_module.credential_request_kwargs(paired_auth_first) == (
        {"Authorization": "ApiKey key-a"},
        None,
    )

    auth_and_cookie = _starlette_request(
        headers=[
            (b"authorization", b"ApiKey key-b"),
            (b"cookie", b"sAccessToken=cookie-c"),
        ],
        forward_user_runs=True,
    )
    assert auth_module.select_request_credential(auth_and_cookie) == (
        "ApiKey key-b",
        None,
    )
    assert auth_module.credential_request_kwargs(auth_and_cookie) == (
        {"Authorization": "ApiKey key-b"},
        None,
    )

    cookie_and_auth = _starlette_request(
        headers=[
            (b"cookie", b"sAccessToken=cookie-c"),
            (b"authorization", b"ApiKey key-b"),
        ],
        forward_user_runs=True,
    )
    assert auth_module.select_request_credential(cookie_and_auth) == (
        "ApiKey key-b",
        None,
    )
    assert auth_module.credential_request_kwargs(cookie_and_auth) == (
        {"Authorization": "ApiKey key-b"},
        None,
    )

    empty = _starlette_request(forward_user_runs=True)
    assert auth_module.select_request_credential(empty) == (None, None)
    assert auth_module.credential_request_kwargs(empty) == ({}, None)


@pytest.mark.parametrize("flag", [None, False])
def test_select_request_credential_with_forwarding_off(flag):
    xag_only = _starlette_request(
        headers=[(b"x-ag-credentials", b"ApiKey xag-1")],
        forward_user_runs=flag,
    )
    assert auth_module.select_request_credential(xag_only) == (None, None)
    assert auth_module.credential_request_kwargs(xag_only) == ({}, None)

    xag_and_auth = _starlette_request(
        headers=[
            (b"x-ag-credentials", b"ApiKey key-a"),
            (b"authorization", b"ApiKey key-b"),
            (b"cookie", b"sAccessToken=cookie-c"),
        ],
        forward_user_runs=flag,
    )
    assert auth_module.select_request_credential(xag_and_auth) == (
        "ApiKey key-b",
        "cookie-c",
    )
    assert auth_module.credential_request_kwargs(xag_and_auth) == (
        {"Authorization": "ApiKey key-b"},
        {"sAccessToken": "cookie-c"},
    )

    xag_and_cookie = _starlette_request(
        headers=[
            (b"x-ag-credentials", b"ApiKey key-a"),
            (b"cookie", b"sAccessToken=cookie-c"),
        ],
        forward_user_runs=flag,
    )
    assert auth_module.select_request_credential(xag_and_cookie) == (None, "cookie-c")
    assert auth_module.credential_request_kwargs(xag_and_cookie) == (
        {},
        {"sAccessToken": "cookie-c"},
    )

    auth_and_cookie = _starlette_request(
        headers=[
            (b"authorization", b"ApiKey key-b"),
            (b"cookie", b"sAccessToken=cookie-c"),
        ],
        forward_user_runs=flag,
    )
    assert auth_module.select_request_credential(auth_and_cookie) == (
        "ApiKey key-b",
        "cookie-c",
    )
    assert auth_module.credential_request_kwargs(auth_and_cookie) == (
        {"Authorization": "ApiKey key-b"},
        {"sAccessToken": "cookie-c"},
    )


class _RecordingExchangeClient:
    calls: List[Dict[str, Any]] = []
    responses: List[Any] = []

    async def __aenter__(self) -> "_RecordingExchangeClient":
        return self

    async def __aexit__(self, *args: Any) -> None:
        return None

    async def get(self, url: str, **kwargs: Any) -> _FakeResponse:
        type(self).calls.append({"url": url, **kwargs})
        if type(self).responses:
            nxt = type(self).responses.pop(0)
            if isinstance(nxt, _FakeResponse):
                return nxt
            status_code, body = nxt
            resp = _FakeResponse(body)
            resp.status_code = status_code
            return resp
        return _FakeResponse({"effect": "allow", "credentials": "Secret exchanged"})


@pytest.fixture
def exchange_client(monkeypatch):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_module, "_CACHE_ENABLED", True)
    monkeypatch.setattr(auth_module, "_cache", TTLLRUCache())
    monkeypatch.setattr(auth_module, "_RUNTIME_KEY", "runtime-key-for-tests")
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)
    _RecordingExchangeClient.calls = []
    _RecordingExchangeClient.responses = []
    monkeypatch.setattr(auth_module.httpx, "AsyncClient", _RecordingExchangeClient)
    return _RecordingExchangeClient


async def test_get_credentials_and_check_permission_honor_credential_precedence(
    exchange_client,
):
    for headers in (
        [(b"x-ag-credentials", b"ApiKey key-a")],
        [
            (b"x-ag-credentials", b"ApiKey key-a"),
            (b"authorization", b"ApiKey key-b"),
            (b"cookie", b"sAccessToken=cookie-c"),
        ],
        [
            (b"authorization", b"ApiKey key-b"),
            (b"x-ag-credentials", b"ApiKey key-a"),
            (b"cookie", b"sAccessToken=cookie-c"),
        ],
    ):
        exchange_client.calls.clear()
        auth_module._cache = TTLLRUCache()
        req = _starlette_request(headers=headers, forward_user_runs=True)

        creds = await auth_module.get_credentials(req, "http://agenta.test")
        allowed = await auth_module.check_permission(
            req, "http://agenta.test", action="edit_evaluators"
        )

        assert creds == "Secret exchanged"
        assert allowed is True
        assert len(exchange_client.calls) == 2
        exchange_call, perm_call = exchange_client.calls
        assert exchange_call["headers"]["Authorization"] == "ApiKey key-a"
        assert exchange_call["cookies"] is None
        assert perm_call["headers"] == {"Authorization": "ApiKey key-a"}
        assert perm_call["cookies"] is None

    exchange_client.calls.clear()
    cookie_req = _starlette_request(
        headers=[(b"cookie", b"sAccessToken=cookie-only")],
        forward_user_runs=True,
    )
    await auth_module.get_credentials(cookie_req, "http://agenta.test")
    await auth_module.check_permission(
        cookie_req, "http://agenta.test", action="edit_evaluators"
    )
    exchange_call, perm_call = exchange_client.calls
    assert "Authorization" not in (exchange_call["headers"] or {})
    assert exchange_call["cookies"] == {"sAccessToken": "cookie-only"}
    assert perm_call["headers"] is None
    assert perm_call["cookies"] == {"sAccessToken": "cookie-only"}


async def test_switch_off_ignores_x_ag_credentials_in_exchange_and_check_permission(
    exchange_client, monkeypatch
):
    from agenta.sdk.contexts.routing import RoutingContext

    app = create_app(forward_user_runs=False)

    @app.post("/invoke")
    async def invoke(req: FastAPIRequest):
        checker = RoutingContext.get().check_permission
        assert checker is not None
        allowed = await checker("edit_evaluators")
        return {
            "auth": req.state.auth,
            "allowed": allowed,
            "forward_user_runs": req.state.forward_user_runs,
        }

    client = TestClient(app)

    # X-AG-Credentials paired with Authorization: Authorization wins; X-AG-Credentials ignored.
    resp = client.post(
        "/invoke",
        headers={
            "X-AG-Credentials": "ApiKey ignored-xag",
            "Authorization": "ApiKey real-auth",
        },
        json={},
    )
    assert resp.status_code == 200
    assert resp.json()["forward_user_runs"] is False
    assert resp.json()["allowed"] is True
    assert len(exchange_client.calls) == 2
    exchange_call, perm_call = exchange_client.calls
    assert exchange_call["headers"] == {
        "Authorization": "ApiKey real-auth",
        "X-Agenta-Runtime-Key": "runtime-key-for-tests",
    }
    assert exchange_call["cookies"] is None
    assert perm_call["headers"] == {"Authorization": "ApiKey real-auth"}
    assert perm_call["cookies"] is None

    # X-AG-Credentials paired with cookie: cookie wins; X-AG-Credentials ignored.
    exchange_client.calls.clear()
    auth_module._cache = TTLLRUCache()
    resp_cookie = client.post(
        "/invoke",
        headers={
            "X-AG-Credentials": "ApiKey ignored-xag",
            "Cookie": "sAccessToken=cookie-only",
        },
        json={},
    )
    assert resp_cookie.status_code == 200
    exchange_call, perm_call = exchange_client.calls
    assert exchange_call["headers"] == {"X-Agenta-Runtime-Key": "runtime-key-for-tests"}
    assert exchange_call["cookies"] == {"sAccessToken": "cookie-only"}
    assert perm_call["headers"] is None
    assert perm_call["cookies"] == {"sAccessToken": "cookie-only"}

    # Authorization and cookie together with forwarding off: send both independently.
    exchange_client.calls.clear()
    auth_module._cache = TTLLRUCache()
    resp_both = client.post(
        "/invoke",
        headers={
            "X-AG-Credentials": "ApiKey ignored-xag",
            "Authorization": "ApiKey real-auth",
            "Cookie": "sAccessToken=cookie-also",
        },
        json={},
    )
    assert resp_both.status_code == 200
    exchange_call, perm_call = exchange_client.calls
    assert exchange_call["headers"] == {
        "Authorization": "ApiKey real-auth",
        "X-Agenta-Runtime-Key": "runtime-key-for-tests",
    }
    assert exchange_call["cookies"] == {"sAccessToken": "cookie-also"}
    assert perm_call["headers"] == {"Authorization": "ApiKey real-auth"}
    assert perm_call["cookies"] == {"sAccessToken": "cookie-also"}

    # Auth disabled with forwarding off: the permission check allows without any call.
    exchange_client.calls.clear()
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", False)
    resp_disabled = client.post(
        "/invoke", headers={"Authorization": "ApiKey real-auth"}, json={}
    )
    assert resp_disabled.status_code == 200
    assert resp_disabled.json()["allowed"] is True
    assert exchange_client.calls == []

    # Auth disabled with forwarding on: returns Authorization as-is.
    forward_app = create_app(forward_user_runs=True)

    @forward_app.post("/invoke")
    async def forward_invoke(req: FastAPIRequest):
        return req.state.auth

    forward_client = TestClient(forward_app)
    assert forward_client.post(
        "/invoke", headers={"Authorization": ""}, json={}
    ).json() == {"credentials": ""}
    assert forward_client.post(
        "/invoke", headers={"X-AG-Credentials": "ApiKey ignored-xag"}, json={}
    ).json() == {"credentials": None}
    assert exchange_client.calls == []


async def test_get_credentials_forwarding_on_omits_runtime_key_for_secret_token_or_without_grants(
    exchange_client,
):
    secret_req = _starlette_request(
        headers=[(b"authorization", b"Secret run-tok")],
        forward_user_runs=True,
    )
    await auth_module.get_credentials(secret_req, "http://agenta.test")
    assert exchange_client.calls[-1]["headers"] == {"Authorization": "Secret run-tok"}
    assert "X-Agenta-Runtime-Key" not in exchange_client.calls[-1]["headers"]

    user_req = _starlette_request(
        headers=[(b"authorization", b"ApiKey caller-key")],
        forward_user_runs=True,
    )
    await auth_module.get_credentials(
        user_req, "http://agenta.test", without_grants=True
    )
    assert exchange_client.calls[-1]["headers"] == {
        "Authorization": "ApiKey caller-key"
    }
    assert "X-Agenta-Runtime-Key" not in exchange_client.calls[-1]["headers"]
    assert exchange_client.calls[-1]["params"]["without_grants"] == "true"


async def test_get_credentials_switch_off_sends_runtime_key_for_secret_token_except_without_grants(
    exchange_client,
):
    # With forwarding off, normal exchanges send X-Agenta-Runtime-Key; without_grants omits it.
    secret_req = _starlette_request(
        headers=[(b"authorization", b"Secret run-tok")],
        forward_user_runs=False,
    )
    await auth_module.get_credentials(secret_req, "http://agenta.test")
    assert exchange_client.calls[-1]["headers"] == {
        "Authorization": "Secret run-tok",
        "X-Agenta-Runtime-Key": "runtime-key-for-tests",
    }

    secret_no_grants_req = _starlette_request(
        headers=[(b"authorization", b"Secret run-tok")],
        forward_user_runs=False,
    )
    await auth_module.get_credentials(
        secret_no_grants_req, "http://agenta.test", without_grants=True
    )
    assert exchange_client.calls[-1]["headers"] == {"Authorization": "Secret run-tok"}
    assert "X-Agenta-Runtime-Key" not in exchange_client.calls[-1]["headers"]
    assert exchange_client.calls[-1]["params"]["without_grants"] == "true"

    user_no_grants_req = _starlette_request(
        headers=[(b"authorization", b"ApiKey caller-key")],
        forward_user_runs=False,
    )
    await auth_module.get_credentials(
        user_no_grants_req, "http://agenta.test", without_grants=True
    )
    assert exchange_client.calls[-1]["headers"] == {
        "Authorization": "ApiKey caller-key"
    }
    assert "X-Agenta-Runtime-Key" not in exchange_client.calls[-1]["headers"]
    assert exchange_client.calls[-1]["params"]["without_grants"] == "true"

    # End-to-end through create_app() (default forward_user_runs=False).
    app = create_app()

    @app.post("/invoke")
    async def invoke(req: FastAPIRequest):
        return req.state.auth

    exchange_client.calls.clear()
    auth_module._cache = TTLLRUCache()
    resp = TestClient(app).post(
        "/invoke",
        headers={"Authorization": "Secret run-tok-e2e"},
        json={},
    )
    assert resp.status_code == 200
    assert resp.json() == {"credentials": "Secret exchanged"}
    assert len(exchange_client.calls) == 1
    assert exchange_client.calls[0]["headers"] == {
        "Authorization": "Secret run-tok-e2e",
        "X-Agenta-Runtime-Key": "runtime-key-for-tests",
    }


def test_secret_token_in_either_header_runs_locally_and_is_never_marked(
    exchange_client,
):
    app = create_app(forward_user_runs=True)

    @app.post("/invoke")
    async def invoke(req: FastAPIRequest):
        return req.state.auth

    client = TestClient(app)

    cases = [
        {"Authorization": "Secret tok-auth"},
        {"X-AG-Credentials": "Secret tok-xag"},
        {"X-AG-Credentials": "Secret tok-paired", "Authorization": "ApiKey ignored"},
        {"Authorization": "ApiKey ignored", "X-AG-Credentials": "Secret tok-paired-2"},
        {"Authorization": "secret tok-lower"},
    ]

    for headers in cases:
        exchange_client.calls.clear()
        auth_module._cache = TTLLRUCache()
        resp = client.post("/invoke", headers=headers, json={})
        assert resp.status_code == 200
        body = resp.json()
        assert "forward" not in body
        assert body["credentials"] == "Secret exchanged"
        assert len(exchange_client.calls) == 1
        sent_headers = exchange_client.calls[0]["headers"]
        expected = headers.get("X-AG-Credentials") or headers["Authorization"]
        assert sent_headers == {"Authorization": expected}
        assert "X-Agenta-Runtime-Key" not in sent_headers


def test_paired_x_ag_credentials_api_key_over_authorization_secret_marks_for_forwarding(
    exchange_client,
):
    app = create_app(forward_user_runs=True)

    @app.post("/invoke")
    async def invoke(req: FastAPIRequest):
        return req.state.auth

    client = TestClient(app)
    resp = client.post(
        "/invoke",
        headers={
            "Authorization": "Secret ignored-secret",
            "X-AG-Credentials": "ApiKey real-user-key",
        },
        json={},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["forward"] is True
    assert body["credentials"] is None
    assert exchange_client.calls == []


def test_default_create_app_never_marks_user_runs(exchange_client):
    app = create_app()

    @app.post("/invoke")
    async def invoke(req: FastAPIRequest):
        return req.state.auth

    client = TestClient(app)
    for headers, expected_auth, expected_cookies in (
        (
            {"Authorization": "ApiKey caller-key"},
            "ApiKey caller-key",
            None,
        ),
        (
            {"X-AG-Credentials": "ApiKey xag-key"},
            None,
            None,
        ),
        (
            {"Cookie": "sAccessToken=session-tok"},
            None,
            {"sAccessToken": "session-tok"},
        ),
    ):
        exchange_client.calls.clear()
        auth_module._cache = TTLLRUCache()
        resp = client.post("/invoke", headers=headers, json={})
        assert resp.status_code == 200
        body = resp.json()
        assert "forward" not in body
        assert body["credentials"] == "Secret exchanged"
        assert len(exchange_client.calls) == 1
        sent_headers = exchange_client.calls[0]["headers"] or {}
        assert sent_headers.get("Authorization") == expected_auth
        assert sent_headers.get("X-Agenta-Runtime-Key") == "runtime-key-for-tests"
        assert exchange_client.calls[0]["cookies"] == expected_cookies


def test_non_invoke_route_and_auth_disabled_are_never_marked(
    exchange_client, monkeypatch
):
    app = create_app(forward_user_runs=True)

    @app.post("/inspect")
    async def inspect_route(req: FastAPIRequest):
        return req.state.auth

    @app.post("/invoke")
    async def invoke_route(req: FastAPIRequest):
        return req.state.auth

    client = TestClient(app)

    inspect_resp = client.post(
        "/inspect", headers={"Authorization": "ApiKey caller-key"}, json={}
    )
    assert inspect_resp.status_code == 200
    assert "forward" not in inspect_resp.json()
    assert len(exchange_client.calls) == 1

    exchange_client.calls.clear()
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", False)
    invoke_resp = client.post(
        "/invoke", headers={"Authorization": "ApiKey caller-key"}, json={}
    )
    assert invoke_resp.status_code == 200
    assert invoke_resp.json() == {"credentials": "ApiKey caller-key"}
    assert exchange_client.calls == []


def test_forward_user_runs_marks_and_normalizes_conflicting_query_params(
    exchange_client, monkeypatch
):
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", "organization"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", "org-1")

    app = create_app(forward_user_runs=True)

    @app.post("/invoke")
    async def invoke(req: FastAPIRequest):
        return req.state.auth

    client = TestClient(app)
    workflow_id = "01900000-0000-7000-8000-000000000010"
    resp = client.post(
        "/invoke?project_id=wrong&workspace_id=wrong&scope_type=wrong&scope_id=wrong"
        "&workflow_id=wrong&item_keys=stale1&item_keys=stale2&session_id=wrong"
        "&mock=hello&custom=keep",
        headers={
            "Authorization": "ApiKey caller-key",
            "baggage": "project_id=real-proj",
        },
        json={
            "session_id": "real-session",
            "references": {"workflow": {"id": workflow_id}},
            "data": {
                "parameters": {
                    "llm": {
                        "provider": "anthropic",
                        "connection": {
                            "account_source": "user",
                            "mode": "self_managed",
                        },
                    },
                    "sandbox": {
                        "credentials": [
                            {
                                "secret": {"account_source": "user"},
                                "binding": {"name": "MY_SECRET"},
                            }
                        ]
                    },
                }
            },
        },
    )

    assert resp.status_code == 200
    assert exchange_client.calls == []
    auth_state = resp.json()
    assert auth_state["forward"] is True
    assert auth_state["credentials"] is None
    assert auth_state["api_host"] == "http://agenta.test"

    parsed = parse_qs(auth_state["forward_query"], keep_blank_values=True)
    assert "workspace_id" not in parsed
    assert parsed["project_id"] == ["real-proj"]
    assert parsed["scope_type"] == ["organization"]
    assert parsed["scope_id"] == ["org-1"]
    assert parsed["workflow_id"] == [workflow_id]
    assert parsed["item_keys"] == ["subscription:user/claude", "secret:user/MY_SECRET"]
    assert parsed["session_id"] == ["real-session"]
    assert parsed["mock"] == ["hello"]
    assert parsed["custom"] == ["keep"]


def test_forward_query_strips_stale_item_keys_and_keeps_query_project_id_without_baggage(
    exchange_client,
):
    app = create_app(forward_user_runs=True)

    @app.post("/invoke")
    async def invoke(req: FastAPIRequest):
        return req.state.auth

    client = TestClient(app)
    resp = client.post(
        "/invoke?project_id=non-default-proj&workspace_id=drop-me&item_keys=stale&mock=hello",
        headers={"Authorization": "ApiKey caller-key"},
        json={"data": {"parameters": {}}},
    )

    assert resp.status_code == 200
    assert exchange_client.calls == []
    parsed = parse_qs(resp.json()["forward_query"], keep_blank_values=True)
    assert parsed == {"mock": ["hello"], "project_id": ["non-default-proj"]}


@pytest.mark.parametrize(
    ("extra_headers", "messages"),
    [
        pytest.param(
            {},
            [
                {"role": "user", "content": "send it"},
                {
                    "role": "assistant",
                    "content": [
                        {
                            "type": "tool_result",
                            "toolCallId": "tc-1",
                            "output": {"approved": True, "interactionToken": "tok-1"},
                        }
                    ],
                },
            ],
            id="agenta-tool-result",
        ),
        pytest.param(
            {"x-ag-messages-format": "vercel"},
            [
                {
                    "id": "u1",
                    "role": "user",
                    "parts": [{"type": "text", "text": "send it"}],
                },
                {
                    "id": "a1",
                    "role": "assistant",
                    "parts": [
                        {
                            "type": "tool-approval-response",
                            "toolCallId": "tc-1",
                            "approvalId": "tok-1",
                            "approved": True,
                        }
                    ],
                },
            ],
            id="vercel-approval-response",
        ),
        pytest.param(
            {"x-ag-messages-format": "vercel"},
            [
                {
                    "id": "u1",
                    "role": "user",
                    "parts": [{"type": "text", "text": "send it"}],
                },
                {
                    "id": "a1",
                    "role": "assistant",
                    "parts": [
                        {
                            "type": "tool-send_email",
                            "toolCallId": "tc-1",
                            "state": "approval-responded",
                            "input": {"to": "sam"},
                            "approval": {"id": "tok-1", "approved": False},
                        }
                    ],
                },
            ],
            id="vercel-approval-responded-tool",
        ),
    ],
)
def test_inband_approval_precheck_refuses_without_run_service_before_storing_answer(
    exchange_client, extra_headers, messages
):
    denial = {
        "code": "access_denied",
        "message": "no run_service",
        "details": {"reason": "missing_permission"},
    }
    exchange_client.responses = [(403, {"detail": denial})]
    stored_answers: List[str] = []

    app = create_app(forward_user_runs=True)

    @app.post("/invoke")
    async def invoke(req: FastAPIRequest, body: WorkflowInvokeRequest):
        stored_answers.append("called")
        return req.state.auth

    client = TestClient(app)
    resp = client.post(
        "/invoke",
        headers={
            "X-AG-Credentials": "ApiKey caller-a",
            "Authorization": "ApiKey caller-b",
            **extra_headers,
        },
        json={"session_id": "sess-1", "data": {"inputs": {"messages": messages}}},
    )

    assert resp.status_code == 403
    assert resp.json() == {"detail": denial}
    assert stored_answers == []
    assert len(exchange_client.calls) == 1
    call = exchange_client.calls[0]
    assert call["headers"] == {"Authorization": "ApiKey caller-a"}
    assert call["cookies"] is None
    assert call["params"]["without_grants"] == "true"
    assert call["params"]["action"] == "run_service"


@pytest.mark.parametrize(
    "forged_meta",
    [
        pytest.param({"inband_answers_recorded": True}, id="inband_answers_recorded"),
        pytest.param({"control_command_id": "cmd-forged"}, id="control_command_id"),
        pytest.param({"promoted_input_id": "in-forged"}, id="promoted_input_id"),
    ],
)
def test_inband_approval_precheck_refuses_with_hand_set_meta_markers(
    exchange_client, forged_meta
):
    denial = {
        "code": "access_denied",
        "message": "no run_service",
        "details": {"reason": "missing_permission"},
    }
    exchange_client.responses = [(403, {"detail": denial})]
    handler_calls: List[str] = []

    app = create_app(forward_user_runs=True)

    @app.post("/invoke")
    async def invoke(req: FastAPIRequest, body: WorkflowInvokeRequest):
        handler_calls.append("called")
        return req.state.auth

    client = TestClient(app)
    resp = client.post(
        "/invoke",
        headers={
            "X-AG-Credentials": "ApiKey caller-a",
            "Authorization": "ApiKey caller-b",
            "x-ag-messages-format": "vercel",
        },
        json={
            "session_id": "sess-1",
            "meta": forged_meta,
            "data": {
                "inputs": {
                    "messages": [
                        {
                            "id": "u1",
                            "role": "user",
                            "parts": [{"type": "text", "text": "send it"}],
                        },
                        {
                            "id": "a1",
                            "role": "assistant",
                            "parts": [
                                {
                                    "type": "tool-approval-response",
                                    "toolCallId": "tc-1",
                                    "approvalId": "tok-1",
                                    "approved": True,
                                }
                            ],
                        },
                    ]
                }
            },
        },
    )

    assert resp.status_code == 403
    assert resp.json() == {"detail": denial}
    assert handler_calls == []
    assert len(exchange_client.calls) == 1
    call = exchange_client.calls[0]
    assert call["headers"] == {"Authorization": "ApiKey caller-a"}
    assert call["cookies"] is None
    assert call["params"]["without_grants"] == "true"
    assert call["params"]["action"] == "run_service"


def test_inband_approval_precheck_bypasses_cache_across_two_requests(
    exchange_client, monkeypatch
):
    denial = {"code": "access_denied", "message": "revoked"}
    exchange_client.responses = [
        (200, {"effect": "allow", "credentials": "Secret ungranted"}),
        (403, {"detail": denial}),
    ]

    recorded_calls: List[Dict[str, Any]] = []

    class _RecordingRespondClient:
        def __init__(self, **kwargs: Any) -> None:
            self._init_kwargs = kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args: Any):
            return None

        async def get(self, url: str, **kwargs: Any):
            async with exchange_client() as client:
                return await client.get(url, **kwargs)

        async def post(self, url: str, **kwargs: Any):
            recorded_calls.append(
                {"url": url, "client_kwargs": self._init_kwargs, **kwargs}
            )
            if url.endswith("/sessions/interactions/query"):
                return _FakeResponse(
                    {
                        "interactions": [
                            {"id": "int-1", "token": "tok-1", "turn_id": "exec-1"}
                        ]
                    }
                )
            return _FakeResponse(
                {
                    "interaction": {},
                    "command": {"id": "cmd-1", "state": "pending"},
                    "execution": {"id": "cont-1", "state": "pending_delivery"},
                }
            )

    import agenta.sdk.decorators.routing as routing_module

    class _FakeConnection:
        timeout = 3.0

        def base_url(self) -> str:
            return "http://agenta.test/api"

    monkeypatch.setattr(routing_module, "PlatformConnection", _FakeConnection)
    monkeypatch.setattr(routing_module.httpx, "AsyncClient", _RecordingRespondClient)

    app = create_app(forward_user_runs=True)

    @app.post("/invoke")
    async def invoke(req: FastAPIRequest, body: WorkflowInvokeRequest):
        apply_invoke_prelude(req, body)
        accepted = await record_inband_approval_answers(req, body)
        return {"auth": req.state.auth, "accepted": accepted}

    client = TestClient(app)
    headers = {
        "X-AG-Credentials": "ApiKey caller-a",
        "Authorization": "ApiKey caller-b",
        "x-ag-messages-format": "vercel",
    }
    payload = {
        "session_id": "sess-1",
        "data": {
            "inputs": {
                "messages": [
                    {
                        "id": "u1",
                        "role": "user",
                        "parts": [{"type": "text", "text": "approve"}],
                    },
                    {
                        "id": "a1",
                        "role": "assistant",
                        "parts": [
                            {
                                "type": "tool-approval-response",
                                "toolCallId": "tc-1",
                                "approvalId": "tok-1",
                                "approved": True,
                            }
                        ],
                    },
                ]
            }
        },
    }

    first = client.post("/invoke", headers=headers, json=payload)
    assert first.status_code == 200
    assert first.json()["accepted"] is True
    assert first.json()["auth"]["forward"] is True
    assert len(exchange_client.calls) == 1
    assert len(recorded_calls) == 2
    assert recorded_calls[0]["headers"]["Authorization"] == "ApiKey caller-a"
    assert recorded_calls[1]["headers"]["Authorization"] == "ApiKey caller-a"

    # Second identical request within cache TTL: pre-check MUST hit the API again
    # (cache bypassed), receive 403, and store no answer.
    second = client.post("/invoke", headers=headers, json=payload)
    assert second.status_code == 403
    assert second.json() == {"detail": denial}
    assert len(exchange_client.calls) == 2
    assert all(c["params"]["without_grants"] == "true" for c in exchange_client.calls)
    assert len(recorded_calls) == 2


async def test_get_credentials_without_grants_never_reads_or_writes_cache(
    exchange_client,
):
    req = _starlette_request(headers=[(b"authorization", b"ApiKey caller-key")])
    exchange_client.responses = [
        (200, {"effect": "allow", "credentials": "Secret first"}),
        (403, {"detail": "Forbidden"}),
    ]

    first = await auth_module.get_credentials(
        req, "http://agenta.test", without_grants=True, use_cache=True
    )
    assert first == "Secret first"

    with pytest.raises(auth_module.DenyException) as denied:
        await auth_module.get_credentials(
            req, "http://agenta.test", without_grants=True, use_cache=True
        )
    assert denied.value.status_code == 403
    assert len(exchange_client.calls) == 2


class _CapturingForwardClient:
    """In-memory httpx.AsyncClient double for forward_user_invoke tests."""

    def __init__(
        self,
        *,
        response_headers: Optional[List[Tuple[bytes, bytes]]] = None,
        chunks: Optional[List[bytes]] = None,
        send_error: Optional[Exception] = None,
        handler: Any = None,
    ) -> None:
        self._real = REAL_ASYNC_CLIENT()
        plain_chunks = chunks if chunks is not None else [b'{"ok":true}']
        if response_headers is None:
            compressed = gzip.compress(b"".join(plain_chunks))
            split_at = len(compressed) // 2
            self.chunks = [compressed[:split_at], compressed[split_at:]]
            self.response_headers = [
                (b"content-type", b"application/json"),
                (b"x-ag-session-id", b"sess-out"),
                (b"content-length", str(len(compressed)).encode("ascii")),
                (b"content-encoding", b"gzip"),
                (b"transfer-encoding", b"chunked"),
                (b"connection", b"keep-alive, x-drop-resp"),
                (b"x-drop-resp", b"nope"),
                (b"set-cookie", b"a=1"),
                (b"set-cookie", b"b=2"),
            ]
        else:
            self.response_headers = response_headers
            self.chunks = plain_chunks
        self.send_error = send_error
        self.handler = handler
        self.sent_requests: List[httpx.Request] = []
        self.responses: List[httpx.Response] = []
        self.closed = False
        self.response_closed = False

    def build_request(
        self,
        method: str,
        url: str,
        *,
        content: bytes = b"",
        headers: Any = None,
    ) -> httpx.Request:
        return self._real.build_request(method, url, content=content, headers=headers)

    async def send(
        self,
        request: httpx.Request,
        *,
        stream: bool = False,
    ) -> httpx.Response:
        assert stream is True
        self.sent_requests.append(request)
        if self.send_error is not None:
            raise self.send_error
        if self.handler is not None:
            return await self.handler(request)

        outer = self

        class _BodyStream(httpx.AsyncByteStream):
            async def __aiter__(self):
                for chunk in outer.chunks:
                    yield chunk

            async def aclose(self) -> None:
                outer.response_closed = True

        resp = httpx.Response(
            200,
            headers=self.response_headers,
            stream=_BodyStream(),
        )
        self.responses.append(resp)
        return resp

    async def aclose(self) -> None:
        self.closed = True
        await self._real.aclose()


@pytest.mark.parametrize(
    ("mount_path", "request_path", "root_path", "expected_services_path"),
    [
        ("/", "/invoke", "", "invoke"),
        ("/agent/v0", "/agent/v0/invoke", "", "agent/v0/invoke"),
        ("/agent/v0", "/services/agent/v0/invoke", "/services", "agent/v0/invoke"),
    ],
)
@pytest.mark.parametrize(
    ("cred_headers", "expected_auth", "expected_cookie"),
    [
        ([(b"x-ag-credentials", b"ApiKey xag-only")], b"ApiKey xag-only", None),
        ([(b"authorization", b"ApiKey auth-only")], b"ApiKey auth-only", None),
        (
            [(b"cookie", b"sAccessToken=cookie-only; other=drop-me")],
            None,
            b"sAccessToken=cookie-only",
        ),
        (
            [
                (b"x-ag-credentials", b"ApiKey xag-wins"),
                (b"authorization", b"ApiKey auth-loses"),
                (b"cookie", b"sAccessToken=cookie-loses"),
            ],
            b"ApiKey xag-wins",
            None,
        ),
        (
            [
                (b"authorization", b"ApiKey auth-loses"),
                (b"x-ag-credentials", b"ApiKey xag-wins"),
                (b"cookie", b"sAccessToken=cookie-loses"),
            ],
            b"ApiKey xag-wins",
            None,
        ),
        (
            [
                (b"authorization", b"ApiKey auth-wins"),
                (b"cookie", b"sAccessToken=cookie-loses"),
            ],
            b"ApiKey auth-wins",
            None,
        ),
        (
            [
                (b"cookie", b"sAccessToken=cookie-loses"),
                (b"authorization", b"ApiKey auth-wins"),
            ],
            b"ApiKey auth-wins",
            None,
        ),
    ],
)
async def test_forward_user_invoke_forwards_each_credential_source_and_strips_headers(
    exchange_client,
    monkeypatch,
    mount_path,
    request_path,
    root_path,
    expected_services_path,
    cred_headers,
    expected_auth,
    expected_cookie,
):
    monkeypatch.delenv("AGENTA_SERVICES_PATH_PREFIX", raising=False)
    admit_calls: List[str] = []
    workflow_calls: List[str] = []

    async def _never_admit(*_args, **_kwargs):
        admit_calls.append("called")
        return None

    monkeypatch.setattr(routing_module, "admit_session_input", _never_admit)

    forward_client = _CapturingForwardClient()
    monkeypatch.setattr(
        routing_module,
        "_default_forward_client_factory",
        lambda _url: forward_client,
    )

    app = create_app(forward_user_runs=True)

    async def _wf(inputs: Optional[Dict[str, Any]] = None):
        workflow_calls.append("called")
        return {"ran": True}

    route(mount_path, app=app)(unique_handler(_wf))

    workflow_id = "01900000-0000-7000-8000-000000000042"
    raw_payload = json.dumps(
        {
            "session_id": "sess-real",
            "on_busy": "queue",
            "references": {"workflow": {"id": workflow_id}},
            "data": {"inputs": {"x": 1}},
        }
    ).encode("utf-8")

    incoming_headers: List[Tuple[bytes, bytes]] = [
        *cred_headers,
        (b"content-type", b"application/json"),
        (b"host", b"evil.example"),
        (b"x-agenta-runtime-key", b"caller-runtime-key"),
        (b"accept-encoding", b"gzip"),
        (b"connection", b"close, x-custom-hop"),
        (b"keep-alive", b"timeout=5"),
        (b"x-custom-hop", b"drop-me"),
        (b"baggage", b"project_id=non-default-proj"),
        (b"x-ag-messages-format", b"vercel"),
    ]

    sent_body = False

    async def _receive():
        nonlocal sent_body
        if not sent_body:
            sent_body = True
            return {"type": "http.request", "body": raw_payload, "more_body": False}
        await asyncio.Future()

    messages: List[Dict[str, Any]] = []

    async def _send(message: Dict[str, Any]) -> None:
        messages.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": request_path,
        "raw_path": request_path.encode("latin-1"),
        "root_path": root_path,
        "query_string": b"project_id=wrong&workspace_id=wrong&item_keys=stale&mock=hello",
        "headers": incoming_headers,
    }
    await asyncio.wait_for(app(scope, _receive, _send), timeout=5.0)

    assert exchange_client.calls == []
    assert admit_calls == []
    assert workflow_calls == []
    assert len(forward_client.sent_requests) == 1
    assert forward_client.closed is True
    assert forward_client.response_closed is True

    outbound = forward_client.sent_requests[0]
    parts = urlsplit(str(outbound.url))
    assert f"{parts.scheme}://{parts.netloc}{parts.path}" == (
        f"http://agenta.test/api/services/invoke/{expected_services_path}"
    )
    query = parse_qs(parts.query, keep_blank_values=True)
    assert query["project_id"] == ["non-default-proj"]
    assert query["workflow_id"] == [workflow_id]
    assert query["session_id"] == ["sess-real"]
    assert query["mock"] == ["hello"]
    assert "workspace_id" not in query
    assert "item_keys" not in query
    assert outbound.content == raw_payload

    lower_headers = {k.lower(): v for k, v in outbound.headers.raw}
    assert b"x-ag-credentials" not in lower_headers
    assert b"x-agenta-runtime-key" not in lower_headers
    assert b"keep-alive" not in lower_headers
    assert b"x-custom-hop" not in lower_headers
    assert lower_headers[b"host"] == b"agenta.test"
    assert lower_headers[b"accept-encoding"] == b"identity"
    assert lower_headers[b"x-ag-messages-format"] == b"vercel"
    if expected_auth is not None:
        assert lower_headers[b"authorization"] == expected_auth
        assert b"cookie" not in lower_headers
    else:
        assert b"authorization" not in lower_headers
        assert lower_headers[b"cookie"] == expected_cookie

    start = next(m for m in messages if m["type"] == "http.response.start")
    assert start["status"] == 200
    resp_headers = start["headers"]
    resp_names = [k for k, _ in resp_headers]
    assert b"content-length" not in resp_names
    assert b"content-encoding" not in resp_names
    assert b"transfer-encoding" not in resp_names
    assert b"connection" not in resp_names
    assert b"x-drop-resp" not in resp_names
    assert [v for k, v in resp_headers if k == b"set-cookie"] == [b"a=1", b"b=2"]
    assert b'{"ok":true}' == b"".join(
        m["body"] for m in messages if m["type"] == "http.response.body"
    )


async def test_forward_request_headers_preserves_non_ascii_bytes_without_encoding_error(
    monkeypatch,
):
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    req = _starlette_request(
        path="/agent/v0/invoke",
        headers=[
            (b"authorization", b"ApiKey caller-key"),
            (b"x-custom-bytes", b"caf\xe9"),
            (b"x-agenta-runtime-key", b"strip-me"),
        ],
        forward_user_runs=True,
    )
    req.state.forward_user_runs = True
    req.state.auth = {
        "forward": True,
        "forward_query": "",
        "api_host": "http://agenta.test",
    }

    outbound_headers = forward_request_headers(req)
    assert (b"x-custom-bytes", b"caf\xe9") in outbound_headers
    assert all(k.lower() != b"x-agenta-runtime-key" for k, _ in outbound_headers)
    assert (b"Accept-Encoding", b"identity") in outbound_headers

    forward_client = _CapturingForwardClient()
    parsed = WorkflowInvokeRequest()
    req._body = b"{}"
    sent_messages: List[Dict[str, Any]] = []

    async def _send(msg: Dict[str, Any]) -> None:
        sent_messages.append(msg)

    async def _receive() -> Dict[str, Any]:
        await asyncio.Future()

    req._receive = _receive
    response = await asyncio.wait_for(
        forward_user_invoke(req, parsed, client_factory=lambda _url: forward_client),
        timeout=5.0,
    )
    await asyncio.wait_for(response(req.scope, _receive, _send), timeout=5.0)
    assert (b"x-custom-bytes", b"caf\xe9") in forward_client.sent_requests[
        0
    ].headers.raw
    start = next(m for m in sent_messages if m["type"] == "http.response.start")
    assert start["status"] == 200
    resp_names = [k for k, _ in start["headers"]]
    assert b"content-encoding" not in resp_names
    assert b"content-length" not in resp_names
    assert b'{"ok":true}' == b"".join(
        m["body"] for m in sent_messages if m["type"] == "http.response.body"
    )
    assert forward_client.response_closed is True
    assert forward_client.closed is True


def test_forward_response_headers_lowercases_and_preserves_duplicates():
    raw = Headers(
        raw=[
            (b"Content-Type", b"text/event-stream; charset=utf-8"),
            (b"Set-Cookie", b"a=1"),
            (b"Set-Cookie", b"b=2"),
            (b"Content-Length", b"10"),
            (b"Content-Encoding", b"gzip"),
            (b"Transfer-Encoding", b"chunked"),
            (b"Connection", b"keep-alive, X-Hop"),
            (b"Keep-Alive", b"timeout=5"),
            (b"X-Hop", b"drop"),
            (b"Retry-After", b"30"),
            (b"X-RateLimit-Limit", b"10"),
            (b"X-RateLimit-Remaining", b"0"),
            (b"X-Vercel-AI-UI-Message-Stream", b"v1"),
        ]
    )
    filtered = forward_response_headers(raw)
    assert filtered == [
        (b"content-type", b"text/event-stream; charset=utf-8"),
        (b"set-cookie", b"a=1"),
        (b"set-cookie", b"b=2"),
        (b"retry-after", b"30"),
        (b"x-ratelimit-limit", b"10"),
        (b"x-ratelimit-remaining", b"0"),
        (b"x-vercel-ai-ui-message-stream", b"v1"),
    ]


def test_secret_token_executes_workflow_locally_without_forwarding(
    exchange_client, monkeypatch
):
    forward_called: List[str] = []

    async def _never_forward(*_args, **_kwargs):
        forward_called.append("forwarded")
        raise AssertionError("must not forward Secret token")

    monkeypatch.setattr(routing_module, "forward_user_invoke", _never_forward)

    app = create_app(forward_user_runs=True)
    local_runs: List[str] = []

    async def _wf(inputs: Optional[Dict[str, Any]] = None):
        local_runs.append("ran")
        return {"local": True}

    route("/", app=app)(unique_handler(_wf))
    client = TestClient(app)

    with offline_workflow_runtime(monkeypatch):
        for headers in (
            {"Authorization": "Secret tok-1"},
            {"X-AG-Credentials": "Secret tok-2"},
            {"X-AG-Credentials": "Secret tok-3", "Authorization": "ApiKey ignored"},
            {"Authorization": "ApiKey ignored", "X-AG-Credentials": "Secret tok-4"},
        ):
            exchange_client.calls.clear()
            auth_module._cache = TTLLRUCache()
            resp = client.post(
                "/invoke",
                headers={"Accept": "application/json", **headers},
                json={"data": {"inputs": {}}},
            )
            assert resp.status_code == 200
            assert resp.json()["data"]["outputs"] == {"local": True}
            assert len(exchange_client.calls) == 1
            assert "X-Agenta-Runtime-Key" not in exchange_client.calls[0]["headers"]

    assert forward_called == []
    assert len(local_runs) == 4


async def test_no_double_forwarding_between_outer_and_inner_services_apps(
    exchange_client, monkeypatch
):
    local_runs: List[Dict[str, Any]] = []
    api_hops: List[httpx.Request] = []

    async def _wf(inputs: Optional[Dict[str, Any]] = None):
        local_runs.append(inputs or {})
        return {"answer": "from-inner"}

    unique_wf = unique_handler(_wf)
    inner_app = create_app(forward_user_runs=True)
    route("/agent/v0", app=inner_app)(unique_wf)

    outer_app = create_app(forward_user_runs=True)
    route("/agent/v0", app=outer_app)(unique_wf)

    async def _api_hop(request: httpx.Request) -> httpx.Response:
        api_hops.append(request)
        assert request.headers["authorization"] == "ApiKey caller-key"
        # API route mints a Secret token and calls the inner services app.
        async with REAL_ASYNC_CLIENT(
            transport=httpx.ASGITransport(app=inner_app),
            base_url="http://services.internal",
        ) as inner_client:
            inner_resp = await asyncio.wait_for(
                inner_client.post(
                    "/agent/v0/invoke",
                    content=request.content,
                    headers={
                        "Authorization": "Secret minted-by-api",
                        "Content-Type": "application/json",
                        "Accept": "application/json",
                    },
                ),
                timeout=5.0,
            )
            return httpx.Response(
                inner_resp.status_code,
                headers=inner_resp.headers.raw,
                content=inner_resp.content,
            )

    monkeypatch.setattr(
        routing_module,
        "_default_forward_client_factory",
        lambda _url: _CapturingForwardClient(handler=_api_hop),
    )

    with offline_workflow_runtime(monkeypatch):
        async with REAL_ASYNC_CLIENT(
            transport=httpx.ASGITransport(app=outer_app),
            base_url="http://services.outer",
        ) as client:
            resp = await asyncio.wait_for(
                client.post(
                    "/agent/v0/invoke",
                    headers={
                        "Authorization": "ApiKey caller-key",
                        "Accept": "application/json",
                    },
                    json={"data": {"inputs": {"hello": "world"}}},
                ),
                timeout=5.0,
            )

    assert resp.status_code == 200
    assert resp.json()["data"]["outputs"] == {"answer": "from-inner"}
    assert len(api_hops) == 1
    assert len(local_runs) == 1
    assert len(exchange_client.calls) == 1
    assert exchange_client.calls[0]["headers"] == {
        "Authorization": "Secret minted-by-api"
    }


@pytest.mark.parametrize("explicit_false", [False, True])
def test_switch_off_and_default_create_app_keep_direct_exchange_with_runtime_key(
    exchange_client, monkeypatch, explicit_false
):
    forward_called: List[str] = []

    async def _never_forward(*_args, **_kwargs):
        forward_called.append("forwarded")
        raise AssertionError("must not forward when switch is off")

    monkeypatch.setattr(routing_module, "forward_user_invoke", _never_forward)
    monkeypatch.setattr(auth_module, "_RUNTIME_KEY", "runtime-key-for-tests")

    app = create_app(forward_user_runs=False) if explicit_false else create_app()
    local_runs: List[str] = []

    async def _wf(inputs: Optional[Dict[str, Any]] = None):
        local_runs.append("ran")
        return {"mode": "direct"}

    route("/", app=app)(unique_handler(_wf))
    client = TestClient(app)

    with offline_workflow_runtime(monkeypatch):
        resp = client.post(
            "/invoke",
            headers={
                "Authorization": "ApiKey caller-key",
                "Accept": "application/json",
            },
            json={"data": {"inputs": {}}},
        )

    assert resp.status_code == 200
    assert resp.json()["data"]["outputs"] == {"mode": "direct"}
    assert forward_called == []
    assert local_runs == ["ran"]
    assert len(exchange_client.calls) == 1
    assert exchange_client.calls[0]["headers"] == {
        "Authorization": "ApiKey caller-key",
        "X-Agenta-Runtime-Key": "runtime-key-for-tests",
    }


@pytest.mark.parametrize(
    ("error", "expected_status"),
    [
        (httpx.ReadTimeout("timed out"), 504),
        (httpx.ConnectError("refused"), 503),
        (httpx.NetworkError("reset"), 503),
        (httpx.HTTPError("bad gateway"), 502),
    ],
)
async def test_forward_user_invoke_maps_pre_header_transport_errors_and_closes_client(
    monkeypatch, error, expected_status
):
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    req = _starlette_request(
        path="/agent/v0/invoke",
        headers=[(b"authorization", b"ApiKey caller-key")],
    )
    req._body = b"{}"
    req.state.forward_user_runs = True
    req.state.auth = {
        "forward": True,
        "forward_query": "",
        "api_host": "http://agenta.test",
    }

    async def _never_disconnect():
        await asyncio.Future()

    req._receive = _never_disconnect
    forward_client = _CapturingForwardClient(send_error=error)

    with pytest.raises(HTTPException) as exc_info:
        await asyncio.wait_for(
            forward_user_invoke(
                req,
                WorkflowInvokeRequest(),
                client_factory=lambda _url: forward_client,
            ),
            timeout=5.0,
        )

    assert exc_info.value.status_code == expected_status
    assert forward_client.closed is True


async def test_forward_user_invoke_closes_upstream_on_disconnect_before_headers(
    monkeypatch,
):
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    send_started = asyncio.Event()
    send_cancelled = asyncio.Event()
    allow_disconnect = asyncio.Event()

    async def _stalled_send(_request: httpx.Request) -> httpx.Response:
        send_started.set()
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            send_cancelled.set()
            raise

    forward_client = _CapturingForwardClient(handler=_stalled_send)

    async def _receive():
        await allow_disconnect.wait()
        return {"type": "http.disconnect"}

    req = StarletteRequest(
        {
            "type": "http",
            "method": "POST",
            "path": "/agent/v0/invoke",
            "headers": [(b"authorization", b"ApiKey caller-key")],
            "query_string": b"",
        },
        receive=_receive,
    )
    req._body = b"{}"
    req.state.forward_user_runs = True
    req.state.auth = {
        "forward": True,
        "forward_query": "",
        "api_host": "http://agenta.test",
    }

    task = asyncio.create_task(
        forward_user_invoke(
            req, WorkflowInvokeRequest(), client_factory=lambda _url: forward_client
        )
    )
    await asyncio.wait_for(send_started.wait(), timeout=1.0)
    allow_disconnect.set()
    response = await asyncio.wait_for(task, timeout=1.0)

    assert response.status_code == 499
    assert send_cancelled.is_set()
    assert forward_client.closed is True


async def test_forward_user_invoke_closes_upstream_on_stalled_mid_stream_disconnect_asgi_2_4(
    monkeypatch,
):
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    first_chunk_sent = asyncio.Event()
    allow_disconnect = asyncio.Event()
    response_closed = asyncio.Event()
    client_closed = asyncio.Event()

    class _StallingStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"data: first\n\n"
            await asyncio.Future()

        async def aclose(self) -> None:
            response_closed.set()

    class _Client(_CapturingForwardClient):
        async def send(self, request: httpx.Request, *, stream: bool = False):
            return httpx.Response(
                200,
                headers=[(b"content-type", b"text/event-stream")],
                stream=_StallingStream(),
            )

        async def aclose(self) -> None:
            await super().aclose()
            client_closed.set()

    forward_client = _Client()

    async def _receive():
        await allow_disconnect.wait()
        return {"type": "http.disconnect"}

    req = StarletteRequest(
        {
            "type": "http",
            "asgi": {"version": "3.0", "spec_version": "2.4"},
            "method": "POST",
            "path": "/agent/v0/invoke",
            "headers": [(b"authorization", b"ApiKey caller-key")],
            "query_string": b"",
        },
        receive=_receive,
    )
    req._body = b"{}"
    req.state.forward_user_runs = True
    req.state.auth = {
        "forward": True,
        "forward_query": "",
        "api_host": "http://agenta.test",
    }

    response = await asyncio.wait_for(
        forward_user_invoke(
            req, WorkflowInvokeRequest(), client_factory=lambda _url: forward_client
        ),
        timeout=1.0,
    )
    messages: List[Dict[str, Any]] = []

    async def _send(msg: Dict[str, Any]) -> None:
        messages.append(msg)
        if msg["type"] == "http.response.body" and msg.get("body"):
            first_chunk_sent.set()

    stream_task = asyncio.create_task(response(req.scope, _receive, _send))
    await asyncio.wait_for(first_chunk_sent.wait(), timeout=1.0)
    allow_disconnect.set()
    await asyncio.wait_for(stream_task, timeout=1.0)

    assert response_closed.is_set()
    assert client_closed.is_set()
    assert any(m.get("body") == b"data: first\n\n" for m in messages)


async def test_forward_user_invoke_propagates_stream_error_without_clean_final_frame(
    monkeypatch,
):
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    response_closed = False

    class _FailingStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"data: first\n\n"
            raise httpx.ReadError("boom")

        async def aclose(self) -> None:
            nonlocal response_closed
            response_closed = True

    class _Client(_CapturingForwardClient):
        async def send(self, request: httpx.Request, *, stream: bool = False):
            return httpx.Response(
                200,
                headers=[(b"content-type", b"text/event-stream")],
                stream=_FailingStream(),
            )

    forward_client = _Client()

    async def _receive():
        await asyncio.Future()

    req = StarletteRequest(
        {
            "type": "http",
            "method": "POST",
            "path": "/agent/v0/invoke",
            "headers": [(b"authorization", b"ApiKey caller-key")],
            "query_string": b"",
        },
        receive=_receive,
    )
    req._body = b"{}"
    req.state.forward_user_runs = True
    req.state.auth = {
        "forward": True,
        "forward_query": "",
        "api_host": "http://agenta.test",
    }

    response = await asyncio.wait_for(
        forward_user_invoke(
            req, WorkflowInvokeRequest(), client_factory=lambda _url: forward_client
        ),
        timeout=2.0,
    )
    messages: List[Dict[str, Any]] = []

    async def _send(msg: Dict[str, Any]) -> None:
        messages.append(msg)

    with pytest.raises(httpx.ReadError):
        await asyncio.wait_for(response(req.scope, _receive, _send), timeout=2.0)

    assert response_closed is True
    assert forward_client.closed is True
    body_frames = [m for m in messages if m["type"] == "http.response.body"]
    assert body_frames == [
        {"type": "http.response.body", "body": b"data: first\n\n", "more_body": True}
    ]


async def test_forward_user_invoke_propagates_broken_gzip_body_and_closes_upstream(
    monkeypatch,
):
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    compressor = zlib.compressobj(
        zlib.Z_DEFAULT_COMPRESSION,
        zlib.DEFLATED,
        zlib.MAX_WBITS | 16,
    )
    first_chunk = b'data: {"step":1}\n\n'
    valid_gzip_prefix = compressor.compress(first_chunk) + compressor.flush(
        zlib.Z_SYNC_FLUSH
    )
    corrupt_gzip_tail = b"\xff\xfe\xfd\xfcnot-valid-gzip"
    raw_length = len(valid_gzip_prefix) + len(corrupt_gzip_tail)

    forward_client = _CapturingForwardClient(
        response_headers=[
            (b"content-type", b"text/event-stream; charset=utf-8"),
            (b"content-encoding", b"gzip"),
            (b"content-length", str(raw_length).encode("ascii")),
        ],
        chunks=[valid_gzip_prefix, corrupt_gzip_tail],
    )

    async def _receive():
        await asyncio.Future()

    req = StarletteRequest(
        {
            "type": "http",
            "method": "POST",
            "path": "/agent/v0/invoke",
            "headers": [(b"authorization", b"ApiKey caller-key")],
            "query_string": b"",
        },
        receive=_receive,
    )
    req._body = b"{}"
    req.state.forward_user_runs = True
    req.state.auth = {
        "forward": True,
        "forward_query": "",
        "api_host": "http://agenta.test",
    }

    response = await asyncio.wait_for(
        forward_user_invoke(
            req, WorkflowInvokeRequest(), client_factory=lambda _url: forward_client
        ),
        timeout=2.0,
    )
    messages: List[Dict[str, Any]] = []

    async def _send(msg: Dict[str, Any]) -> None:
        messages.append(msg)

    with pytest.raises(httpx.DecodingError):
        await asyncio.wait_for(response(req.scope, _receive, _send), timeout=2.0)

    start = next(m for m in messages if m["type"] == "http.response.start")
    assert start["status"] == 200
    resp_names = [k for k, _ in start["headers"]]
    assert b"content-encoding" not in resp_names
    assert b"content-length" not in resp_names

    body_frames = [m for m in messages if m["type"] == "http.response.body"]
    assert body_frames == [
        {"type": "http.response.body", "body": first_chunk, "more_body": True}
    ]
    assert not any(not m.get("more_body", False) for m in body_frames)
    assert len(forward_client.responses) == 1
    assert forward_client.responses[0].is_closed is True
    assert forward_client.response_closed is True
    assert forward_client.closed is True


@pytest.mark.parametrize(
    "failure", [RuntimeError("send failed"), asyncio.CancelledError()]
)
async def test_forward_user_invoke_closes_upstream_when_response_start_fails_or_cancels(
    monkeypatch, failure
):
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    response_closed = asyncio.Event()
    client_closed = asyncio.Event()
    receive_cancelled = asyncio.Event()

    class _Stream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"x"

        async def aclose(self) -> None:
            response_closed.set()

    class _Client(_CapturingForwardClient):
        async def send(self, request: httpx.Request, *, stream: bool = False):
            return httpx.Response(200, stream=_Stream())

        async def aclose(self) -> None:
            await super().aclose()
            client_closed.set()

    forward_client = _Client()

    async def _receive():
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            receive_cancelled.set()
            raise

    req = StarletteRequest(
        {
            "type": "http",
            "method": "POST",
            "path": "/agent/v0/invoke",
            "headers": [(b"authorization", b"ApiKey caller-key")],
            "query_string": b"",
        },
        receive=_receive,
    )
    req._body = b"{}"
    req.state.forward_user_runs = True
    req.state.auth = {
        "forward": True,
        "forward_query": "",
        "api_host": "http://agenta.test",
    }

    response = await asyncio.wait_for(
        forward_user_invoke(
            req, WorkflowInvokeRequest(), client_factory=lambda _url: forward_client
        ),
        timeout=2.0,
    )

    async def _failing_send(_msg: Dict[str, Any]) -> None:
        raise failure

    with pytest.raises(type(failure)):
        await asyncio.wait_for(
            response(req.scope, _receive, _failing_send), timeout=2.0
        )

    await asyncio.wait_for(receive_cancelled.wait(), timeout=1.0)
    await asyncio.wait_for(response_closed.wait(), timeout=1.0)
    await asyncio.wait_for(client_closed.wait(), timeout=1.0)


async def test_forward_user_invoke_closes_upstream_on_external_cancellation_and_during_aclose(
    monkeypatch,
):
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )

    # Case 1: external cancellation before headers
    send_started = asyncio.Event()
    send_cancelled = asyncio.Event()

    async def _stalled_send(_request: httpx.Request) -> httpx.Response:
        send_started.set()
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            send_cancelled.set()
            raise

    client_before = _CapturingForwardClient(handler=_stalled_send)

    async def _receive_forever():
        await asyncio.Future()

    req1 = StarletteRequest(
        {
            "type": "http",
            "method": "POST",
            "path": "/agent/v0/invoke",
            "headers": [(b"authorization", b"ApiKey caller-key")],
            "query_string": b"",
        },
        receive=_receive_forever,
    )
    req1._body = b"{}"
    req1.state.forward_user_runs = True
    req1.state.auth = {
        "forward": True,
        "forward_query": "",
        "api_host": "http://agenta.test",
    }

    task1 = asyncio.create_task(
        forward_user_invoke(
            req1, WorkflowInvokeRequest(), client_factory=lambda _url: client_before
        )
    )
    await asyncio.wait_for(send_started.wait(), timeout=1.0)
    task1.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task1, timeout=1.0)
    await asyncio.wait_for(send_cancelled.wait(), timeout=1.0)
    assert client_before.closed is True

    # Case 2: external cancellation while upstream_response.aclose() is awaiting
    case2_first_chunk_sent = asyncio.Event()
    case2_disconnect = asyncio.Event()
    aclose_entered = asyncio.Event()
    release_aclose = asyncio.Event()
    aclose_finished = asyncio.Event()
    client_closed = asyncio.Event()

    class _SlowCloseStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"chunk"
            await asyncio.Future()

        async def aclose(self) -> None:
            aclose_entered.set()
            await release_aclose.wait()
            aclose_finished.set()

    class _SlowCloseClient(_CapturingForwardClient):
        async def send(self, request: httpx.Request, *, stream: bool = False):
            return httpx.Response(200, stream=_SlowCloseStream())

        async def aclose(self) -> None:
            await super().aclose()
            client_closed.set()

    client_during = _SlowCloseClient()

    async def _receive_case2():
        await case2_disconnect.wait()
        return {"type": "http.disconnect"}

    req2 = StarletteRequest(
        {
            "type": "http",
            "method": "POST",
            "path": "/agent/v0/invoke",
            "headers": [(b"authorization", b"ApiKey caller-key")],
            "query_string": b"",
        },
        receive=_receive_case2,
    )
    req2._body = b"{}"
    req2.state.forward_user_runs = True
    req2.state.auth = {
        "forward": True,
        "forward_query": "",
        "api_host": "http://agenta.test",
    }

    response = await asyncio.wait_for(
        forward_user_invoke(
            req2, WorkflowInvokeRequest(), client_factory=lambda _url: client_during
        ),
        timeout=1.0,
    )

    async def _send_case2(msg: Dict[str, Any]) -> None:
        if msg["type"] == "http.response.body" and msg.get("body"):
            case2_first_chunk_sent.set()

    task2 = asyncio.create_task(response(req2.scope, _receive_case2, _send_case2))
    await asyncio.wait_for(case2_first_chunk_sent.wait(), timeout=1.0)
    case2_disconnect.set()
    await asyncio.wait_for(aclose_entered.wait(), timeout=1.0)
    task2.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task2, timeout=1.0)

    assert not aclose_finished.is_set()
    assert not client_closed.is_set()
    release_aclose.set()
    await asyncio.wait_for(aclose_finished.wait(), timeout=1.0)
    await asyncio.wait_for(client_closed.wait(), timeout=1.0)

    # Case 3: external cancellation during stalled stream after first chunk
    first_chunk_sent = asyncio.Event()
    stalled_response_closed = asyncio.Event()
    stalled_client_closed = asyncio.Event()
    receive_cancelled = asyncio.Event()

    class _StallingMidStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"data: chunk-1\n\n"
            await asyncio.Future()

        async def aclose(self) -> None:
            stalled_response_closed.set()

    class _StallingMidClient(_CapturingForwardClient):
        async def send(self, request: httpx.Request, *, stream: bool = False):
            return httpx.Response(200, stream=_StallingMidStream())

        async def aclose(self) -> None:
            await super().aclose()
            stalled_client_closed.set()

    client_mid = _StallingMidClient()

    async def _receive_track_cancel():
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            receive_cancelled.set()
            raise

    req3 = StarletteRequest(
        {
            "type": "http",
            "method": "POST",
            "path": "/agent/v0/invoke",
            "headers": [(b"authorization", b"ApiKey caller-key")],
            "query_string": b"",
        },
        receive=_receive_track_cancel,
    )
    req3._body = b"{}"
    req3.state.forward_user_runs = True
    req3.state.auth = {
        "forward": True,
        "forward_query": "",
        "api_host": "http://agenta.test",
    }

    response3 = await asyncio.wait_for(
        forward_user_invoke(
            req3, WorkflowInvokeRequest(), client_factory=lambda _url: client_mid
        ),
        timeout=1.0,
    )

    async def _send_chunk(msg: Dict[str, Any]) -> None:
        if msg["type"] == "http.response.body" and msg.get("body"):
            first_chunk_sent.set()

    task3 = asyncio.create_task(
        response3(req3.scope, _receive_track_cancel, _send_chunk)
    )
    await asyncio.wait_for(first_chunk_sent.wait(), timeout=1.0)
    task3.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task3, timeout=1.0)

    await asyncio.wait_for(receive_cancelled.wait(), timeout=1.0)
    await asyncio.wait_for(stalled_response_closed.wait(), timeout=1.0)
    await asyncio.wait_for(stalled_client_closed.wait(), timeout=1.0)


async def test_forward_user_invoke_closes_streaming_response_returned_while_handler_cancelled(
    monkeypatch,
):
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    send_started = asyncio.Event()
    response_closed = asyncio.Event()
    client_closed = asyncio.Event()
    close_order: List[str] = []

    class _LateStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"data: late\n\n"

        async def aclose(self) -> None:
            close_order.append("response")
            response_closed.set()

    async def _send_returns_streaming_response_on_cancel(
        _request: httpx.Request,
    ) -> httpx.Response:
        send_started.set()
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            return httpx.Response(
                200,
                headers=[(b"content-type", b"text/event-stream")],
                stream=_LateStream(),
            )

    class _TrackingClient(_CapturingForwardClient):
        async def aclose(self) -> None:
            close_order.append("client")
            await super().aclose()
            client_closed.set()

    forward_client = _TrackingClient(handler=_send_returns_streaming_response_on_cancel)

    async def _receive_forever():
        await asyncio.Future()

    req = StarletteRequest(
        {
            "type": "http",
            "method": "POST",
            "path": "/agent/v0/invoke",
            "headers": [(b"authorization", b"ApiKey caller-key")],
            "query_string": b"",
        },
        receive=_receive_forever,
    )
    req._body = b"{}"
    req.state.forward_user_runs = True
    req.state.auth = {
        "forward": True,
        "forward_query": "",
        "api_host": "http://agenta.test",
    }

    task = asyncio.create_task(
        forward_user_invoke(
            req,
            WorkflowInvokeRequest(),
            client_factory=lambda _url: forward_client,
        )
    )
    await asyncio.wait_for(send_started.wait(), timeout=1.0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, timeout=1.0)

    await asyncio.wait_for(response_closed.wait(), timeout=1.0)
    await asyncio.wait_for(client_closed.wait(), timeout=1.0)
    assert close_order == ["response", "client"]
    assert forward_client.closed is True


@pytest.mark.parametrize(
    ("mount_path", "request_path"),
    [
        pytest.param("/", "/invoke", id="direct"),
        pytest.param("/agent/v0", "/agent/v0/invoke", id="mounted"),
    ],
)
async def test_forwarded_stream_error_drops_synthetic_final_frame_through_create_app(
    monkeypatch, mount_path, request_path
):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)

    response_closed = False
    upstream_responses: List[httpx.Response] = []

    class _FailingStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"data: chunk-1\n\n"
            raise httpx.ReadError("upstream stream reset")

        async def aclose(self) -> None:
            nonlocal response_closed
            response_closed = True

    class _FailingForwardClient(_CapturingForwardClient):
        async def send(self, request: httpx.Request, *, stream: bool = False):
            assert stream is True
            self.sent_requests.append(request)
            resp = httpx.Response(
                200,
                headers=[(b"content-type", b"text/event-stream")],
                stream=_FailingStream(),
            )
            upstream_responses.append(resp)
            return resp

    forward_client = _FailingForwardClient()
    monkeypatch.setattr(
        routing_module,
        "_default_forward_client_factory",
        lambda _url: forward_client,
    )

    app = create_app(forward_user_runs=True)

    async def _wf(inputs: Optional[Dict[str, Any]] = None):
        return {"ran": True}

    route(mount_path, app=app)(unique_handler(_wf))

    body_sent = False

    async def _receive():
        nonlocal body_sent
        if not body_sent:
            body_sent = True
            return {"type": "http.request", "body": b"{}", "more_body": False}
        await asyncio.Future()

    messages: List[Dict[str, Any]] = []

    async def _send(message: Dict[str, Any]) -> None:
        messages.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": request_path,
        "raw_path": request_path.encode("latin-1"),
        "root_path": "",
        "query_string": b"",
        "headers": [
            (b"authorization", b"ApiKey caller-key"),
            (b"content-type", b"application/json"),
            (b"accept", b"text/event-stream"),
        ],
    }

    with pytest.raises(httpx.ReadError):
        await asyncio.wait_for(app(scope, _receive, _send), timeout=5.0)

    start = next(m for m in messages if m["type"] == "http.response.start")
    assert start["status"] == 200
    body_frames = [m for m in messages if m["type"] == "http.response.body"]
    assert body_frames == [
        {"type": "http.response.body", "body": b"data: chunk-1\n\n", "more_body": True}
    ]
    assert not any(not m.get("more_body", False) for m in body_frames)
    assert len(upstream_responses) == 1
    assert upstream_responses[0].is_closed is True
    assert response_closed is True
    assert forward_client.closed is True


@pytest.mark.parametrize(
    ("mount_path", "request_path"),
    [
        pytest.param("/", "/invoke", id="direct"),
        pytest.param("/agent/v0", "/agent/v0/invoke", id="mounted"),
    ],
)
async def test_forwarded_clean_stream_ends_with_single_final_frame_and_switch_off_has_no_stream_middleware(
    monkeypatch, mount_path, request_path
):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)

    for disabled_app in (create_app(), create_app(forward_user_runs=False)):
        assert not any(
            m.cls is ForwardStreamErrorMiddleware for m in disabled_app.user_middleware
        )

    forward_client = _CapturingForwardClient(
        response_headers=[(b"content-type", b"text/event-stream")],
        chunks=[b"data: chunk-1\n\n", b"data: chunk-2\n\n"],
    )
    monkeypatch.setattr(
        routing_module,
        "_default_forward_client_factory",
        lambda _url: forward_client,
    )

    app = create_app(forward_user_runs=True)
    assert app.user_middleware[0].cls is ForwardStreamErrorMiddleware

    async def _wf(inputs: Optional[Dict[str, Any]] = None):
        return {"ran": True}

    route(mount_path, app=app)(unique_handler(_wf))

    body_sent = False

    async def _receive():
        nonlocal body_sent
        if not body_sent:
            body_sent = True
            return {"type": "http.request", "body": b"{}", "more_body": False}
        await asyncio.Future()

    messages: List[Dict[str, Any]] = []

    async def _send(message: Dict[str, Any]) -> None:
        messages.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": request_path,
        "raw_path": request_path.encode("latin-1"),
        "root_path": "",
        "query_string": b"",
        "headers": [
            (b"authorization", b"ApiKey caller-key"),
            (b"content-type", b"application/json"),
            (b"accept", b"text/event-stream"),
        ],
    }

    await asyncio.wait_for(app(scope, _receive, _send), timeout=5.0)

    body_frames = [m for m in messages if m["type"] == "http.response.body"]
    final_frames = [m for m in body_frames if not m.get("more_body", False)]
    assert len(final_frames) == 1
    assert b"".join(m.get("body", b"") for m in body_frames) == (
        b"data: chunk-1\n\ndata: chunk-2\n\n"
    )
    assert forward_client.response_closed is True
    assert forward_client.closed is True
