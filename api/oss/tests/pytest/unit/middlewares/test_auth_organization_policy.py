from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from oss.src.middlewares import auth
from oss.src.middlewares.prefix import ApiPrefixStripMiddleware

UPGRADE_REQUIRED = {"error": "AUTH_UPGRADE_REQUIRED", "required_methods": ["email:*"]}


def _request(path: str, method: str = "GET") -> Request:
    # The auth middleware runs behind ApiPrefixStripMiddleware, so it sees the path the
    # prefix middleware leaves, never the public `/api/...` path.
    scope = ApiPrefixStripMiddleware(app=None)._normalize(
        {
            "type": "http",
            "method": method,
            "path": path,
            "headers": [],
            "query_string": b"",
            "scheme": "http",
            "server": ("testserver", 80),
            "root_path": "",
        }
    )
    request = Request(scope)
    request.state.user_id = str(uuid4())
    request.state.organization_id = str(uuid4())
    return request


@pytest.fixture
def sso_session_in_email_only_org(monkeypatch):
    """An SSO session checked against an organization that allows email only."""

    class _Session:
        def get_access_token_payload(self):
            return {"session_identities": ["sso:acme:okta"], "user_identities": []}

    async def _get_session(request, *args, **kwargs):
        return _Session()

    class _AuthService:
        async def check_organization_access(self, *args, **kwargs):
            return UPGRADE_REQUIRED

    monkeypatch.setattr(auth, "get_session", _get_session)
    monkeypatch.setattr(auth, "AuthService", _AuthService)


@pytest.mark.parametrize(
    "path",
    [
        "/api/profile",
        "/api/profile/",
        "/api/projects",
        "/api/projects/",
        "/api/organizations",
        "/api/organizations/",
        "/api/instance/telemetry",
    ],
)
@pytest.mark.asyncio
async def test_sign_in_bootstrap_reads_skip_the_policy(
    sso_session_in_email_only_org, path
):
    await auth._check_organization_policy(_request(path))


@pytest.mark.parametrize(
    ("path", "method"),
    [
        ("/api/organizations/providers/", "GET"),
        ("/api/organizations/domains/", "GET"),
        ("/api/projects/", "POST"),
        ("/api/apps/", "GET"),
    ],
)
@pytest.mark.asyncio
async def test_other_requests_keep_the_policy(
    sso_session_in_email_only_org, path, method
):
    with pytest.raises(HTTPException) as caught:
        await auth._check_organization_policy(_request(path, method))

    assert caught.value.status_code == 403
    assert caught.value.detail["error"] == "AUTH_UPGRADE_REQUIRED"


@pytest.mark.asyncio
async def test_admin_requests_skip_the_policy(sso_session_in_email_only_org):
    request = _request("/api/apps/")
    request.state.admin = SimpleNamespace()
    await auth._check_organization_policy(request)
