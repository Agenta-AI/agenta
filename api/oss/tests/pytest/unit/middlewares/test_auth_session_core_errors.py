"""A session check that raises (core down, timeout) refuses the request with 401, in the
authentication step and in the organization policy step."""

import asyncio
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException
from fastapi.responses import JSONResponse
from starlette.requests import Request

from oss.src.core.access.dtos import RefusalReason, RequestCredentialKind
from oss.src.middlewares import auth

CORE_ERRORS = [
    httpx.ConnectError("core down"),
    asyncio.TimeoutError(),
]


def _request(path: str = "/api/apps", cookie: str | None = None) -> Request:
    headers = [(b"cookie", cookie.encode())] if cookie else []
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": path,
            "headers": headers,
            "query_string": b"",
            "scheme": "http",
            "server": ("testserver", 80),
            "root_path": "",
        }
    )


def _raising_get_session(error: Exception):
    async def _get_session(*args, **kwargs):
        raise error

    return _get_session


@pytest.fixture(autouse=True)
def _no_cache(monkeypatch):
    async def _get_cache(**kwargs):
        return None

    async def _set_cache(**kwargs):
        return None

    monkeypatch.setattr(auth, "get_cache", _get_cache)
    monkeypatch.setattr(auth, "set_cache", _set_cache)


@pytest.mark.parametrize("error", CORE_ERRORS, ids=["connect_error", "timeout"])
async def test_middleware_answers_401_when_the_session_check_raises(monkeypatch, error):
    monkeypatch.setattr(auth, "get_session", _raising_get_session(error))
    reached = []

    async def _next(request):
        reached.append(request)
        return JSONResponse({"ok": True})

    response = await auth.auth_middleware(_request(cookie="sAccessToken=token"), _next)

    assert response.status_code == 401
    assert reached == []


def _session_request(credential_kind: RequestCredentialKind) -> Request:
    request = _request()
    request.state.organization_id = str(uuid4())
    request.state.user_id = str(uuid4())
    request.state.credential_kind = credential_kind
    return request


@pytest.mark.parametrize("error", CORE_ERRORS, ids=["connect_error", "timeout"])
async def test_policy_check_refuses_a_session_request_when_the_session_check_raises(
    monkeypatch, error
):
    monkeypatch.setattr(auth, "get_session", _raising_get_session(error))
    request = _session_request(RequestCredentialKind.BEARER_SESSION)

    with pytest.raises(HTTPException) as refused:
        await auth._check_organization_policy(request)

    assert refused.value.status_code == 401
    assert request.state.refusal_reason == RefusalReason.SESSION_UNREADABLE


async def test_policy_check_logs_the_refusal_with_its_cause(monkeypatch):
    monkeypatch.setattr(
        auth, "get_session", _raising_get_session(httpx.ConnectError("core down"))
    )
    lines = []
    monkeypatch.setattr(
        auth,
        "log",
        SimpleNamespace(
            warning=lambda message, **kwargs: lines.append((message, kwargs))
        ),
    )
    request = _session_request(RequestCredentialKind.BEARER_SESSION)

    with pytest.raises(HTTPException):
        await auth._check_organization_policy(request)

    assert lines == [
        (
            "[AUTH] Organization policy refused the request, the session could not be read",
            {
                "cause": "ConnectError",
                "user_id": request.state.user_id,
                "organization_id": request.state.organization_id,
                "path": "/api/apps",
            },
        )
    ]


async def test_policy_check_skips_a_request_without_a_session(monkeypatch):
    # An API key request has no session, so the SDK raises and there is no policy to apply.
    monkeypatch.setattr(
        auth, "get_session", _raising_get_session(Exception("no session"))
    )

    assert (
        await auth._check_organization_policy(
            _session_request(RequestCredentialKind.API_KEY)
        )
        is None
    )


async def test_policy_check_applies_the_policy_to_a_session(monkeypatch):
    async def _get_session(*args, **kwargs):
        return SimpleNamespace(
            get_access_token_payload=lambda: {"session_identities": ["email:otp"]}
        )

    async def _check_organization_access(self, user_id, organization_id, identities):
        return {"error": "AUTH_SSO_DENIED", "message": "SSO required"}

    monkeypatch.setattr(auth, "get_session", _get_session)
    monkeypatch.setattr(
        auth.AuthService, "check_organization_access", _check_organization_access
    )

    with pytest.raises(HTTPException) as refused:
        await auth._check_organization_policy(
            _session_request(RequestCredentialKind.BEARER_SESSION)
        )

    assert refused.value.status_code == 403

    # Discovery is available before the user selects an organization.
    for path in ("/instance/operations", "/api/instance/operations"):
        request = _session_request(RequestCredentialKind.BEARER_SESSION)
        request.scope["path"] = path
        await auth._check_organization_policy(request)
