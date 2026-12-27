"""The access line behind the real auth middleware: refusal reasons, and no organization
or project before the organization policy passes."""

from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from fastapi import Depends, FastAPI
from supertokens_python.recipe.session.exceptions import TryRefreshTokenError

from oss.src.middlewares import access_log, auth
from oss.src.middlewares.access_log import AccessLogMiddleware

USER_ID = str(uuid4())
ORGANIZATION_ID = str(uuid4())
PROJECT_ID = str(uuid4())


@pytest.fixture
def lines(monkeypatch):
    recorded = []
    monkeypatch.setattr(
        access_log,
        "log",
        SimpleNamespace(
            info=lambda event, **fields: recorded.append(fields),
            warning=lambda *a, **k: None,
        ),
    )
    return recorded


def _app():
    app = FastAPI()

    @app.get("/apps")
    async def apps():
        return {}

    @app.get("/relay/{rest:path}")
    async def relay(rest: str):
        return {}

    @app.get("/boom")
    async def boom():
        raise RuntimeError("route error")

    @app.get("/guarded", dependencies=[Depends(auth.require_admin)])
    async def guarded():
        return {}

    app.middleware("http")(auth.auth_middleware)
    app.add_middleware(AccessLogMiddleware)
    return app


async def _get(path="/apps"):
    transport = httpx.ASGITransport(
        app=_app(), raise_app_exceptions=False, client=("10.0.0.9", 1234)
    )
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        return await c.get(path)


def _authenticated(monkeypatch):
    async def check(request):
        request.state.user_id = USER_ID
        request.state.organization_id = ORGANIZATION_ID
        request.state.project_id = PROJECT_ID

    monkeypatch.setattr(auth, "_check_authentication_token", check)


def _policy(monkeypatch, error):
    class _AuthService:
        async def check_organization_access(self, *args):
            return {"error": error} if error else None

    async def _session(request):
        return SimpleNamespace(get_access_token_payload=lambda: {})

    monkeypatch.setattr(auth, "AuthService", _AuthService)
    monkeypatch.setattr(auth, "get_session", _session)


@pytest.mark.asyncio
async def test_policy_refusal_names_no_organization_or_project(lines, monkeypatch):
    _authenticated(monkeypatch)
    _policy(monkeypatch, "AUTH_SSO_DENIED")

    response = await _get()

    assert response.status_code == 403
    [line] = lines
    assert line["refusal_reason"] == "policy_denied"
    assert line["organization_id"] is None
    assert line["project_id"] is None
    assert line["user_id"] == USER_ID


@pytest.mark.asyncio
async def test_granted_request_names_the_organization_and_project(lines, monkeypatch):
    _authenticated(monkeypatch)
    _policy(monkeypatch, None)

    response = await _get()

    assert response.status_code == 200
    [line] = lines
    assert line["refusal_reason"] is None
    assert line["organization_id"] == ORGANIZATION_ID
    assert line["project_id"] == PROJECT_ID


@pytest.mark.asyncio
async def test_expired_session_is_named(lines, monkeypatch):
    async def check(request):
        raise TryRefreshTokenError("expired")

    monkeypatch.setattr(auth, "_check_authentication_token", check)

    response = await _get()

    assert response.status_code == 401
    [line] = lines
    assert line["refusal_reason"] == "session_expired"


@pytest.mark.asyncio
async def test_unexpected_error_is_a_code_never_the_exception_text(lines, monkeypatch):
    async def check(request):
        raise RuntimeError("database password=hunter2 in the message")

    monkeypatch.setattr(auth, "_check_authentication_token", check)

    response = await _get()

    assert response.status_code == 500
    [line] = lines
    assert line["refusal_reason"] == "internal_error"
    assert "hunter2" not in repr(line)


@pytest.mark.asyncio
async def test_unverified_membership_names_no_organization_or_project(
    lines, monkeypatch
):
    async def check(request):
        request.state.user_id = USER_ID
        request.state.organization_id = ORGANIZATION_ID
        request.state.project_id = PROJECT_ID
        request.state.membership_unverified = True

    monkeypatch.setattr(auth, "_check_authentication_token", check)
    _policy(monkeypatch, None)

    response = await _get()

    assert response.status_code == 200
    [line] = lines
    assert line["organization_id"] is None
    assert line["project_id"] is None
    assert line["refusal_reason"] is None


@pytest.mark.asyncio
async def test_a_route_error_after_access_is_not_an_auth_refusal(lines, monkeypatch):
    _authenticated(monkeypatch)
    _policy(monkeypatch, None)

    response = await _get("/boom")

    assert response.status_code == 500
    [line] = lines
    assert line["refusal_reason"] is None
    assert line["organization_id"] == ORGANIZATION_ID


@pytest.mark.asyncio
async def test_a_path_that_only_contains_the_invite_text_gets_the_policy_check(
    lines, monkeypatch
):
    _authenticated(monkeypatch)
    _policy(monkeypatch, "AUTH_SSO_DENIED")

    response = await _get("/relay/x/workspaces/y/invite/accept")

    assert response.status_code == 403
    [line] = lines
    assert line["refusal_reason"] == "policy_denied"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "headers",
    [{}, {"Authorization": "Access wrong-key"}, {"Authorization": "Bearer x"}],
)
async def test_a_refused_admin_call_is_named_an_invalid_credential(
    lines, monkeypatch, headers
):
    monkeypatch.setattr(auth, "_SECRET_KEY", "test-admin-key-for-unit-tests")
    transport = httpx.ASGITransport(app=_app(), raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        response = await c.get("/admin/simple/accounts/", headers=headers)

    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}
    [line] = lines
    assert line["refusal_reason"] == "invalid_credential"
    assert line["credential_kind"] == "none"
    assert line["organization_id"] is None


@pytest.mark.asyncio
async def test_a_valid_admin_call_on_an_unknown_path_is_not_a_refusal(
    lines, monkeypatch
):
    monkeypatch.setattr(auth, "_SECRET_KEY", "test-admin-key-for-unit-tests")
    transport = httpx.ASGITransport(app=_app(), raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        response = await c.get(
            "/admin/no-such-route",
            headers={"Authorization": "Access test-admin-key-for-unit-tests"},
        )

    assert response.status_code == 404
    [line] = lines
    assert line["refusal_reason"] is None
    assert line["credential_kind"] == "auth_key"


@pytest.mark.asyncio
async def test_a_refusal_by_the_admin_check_of_a_route_is_named(lines, monkeypatch):
    # The middleware passes the request as an ordinary caller; the route refuses it.
    _authenticated(monkeypatch)
    _policy(monkeypatch, None)

    response = await _get("/guarded")

    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}
    [line] = lines
    assert line["refusal_reason"] == "invalid_credential"
    assert line["credential_kind"] != "admin"
