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


PERSONAL, SSO_ORG, OTHER = (str(uuid4()) for _ in range(3))


@pytest.fixture
def memberships(monkeypatch):
    """A user in a personal organization (oldest), an SSO organization and one more."""
    world = SimpleNamespace(
        accepting=set(),
        with_projects={PERSONAL, SSO_ORG, OTHER},
        checked=[],
        listed=0,
    )

    async def _oldest(*, user_id):
        return PERSONAL

    async def _all(*, user_id):
        world.listed += 1
        return [PERSONAL, SSO_ORG, OTHER]

    class _AuthService:
        async def check_organization_access(self, user_id, organization_id, _):
            world.checked.append(str(organization_id))
            return None if str(organization_id) in world.accepting else UPGRADE_REQUIRED

    monkeypatch.setattr(auth.db_manager, "fetch_oldest_organization_id", _oldest)
    monkeypatch.setattr(auth.db_manager, "fetch_organization_ids", _all)

    class _Memberships:
        async def list_for_user(self, *, user_id):
            return [
                SimpleNamespace(summary=SimpleNamespace(organization_id=organization))
                for organization in world.with_projects
            ]

    monkeypatch.setattr(auth, "AuthService", _AuthService)
    monkeypatch.setattr(auth, "get_memberships_service", lambda: _Memberships())
    return world


async def _choose(identities=("sso:acme:okta",)):
    return await auth._default_organization_id(
        user_id=str(uuid4()), session_identities=list(identities)
    )


@pytest.mark.asyncio
async def test_the_oldest_organization_when_it_accepts_the_session(memberships):
    memberships.accepting = {PERSONAL, SSO_ORG}

    assert await _choose() == PERSONAL
    assert memberships.checked == [PERSONAL]
    assert memberships.listed == 0


@pytest.mark.asyncio
async def test_the_oldest_organization_that_accepts_the_session(memberships):
    memberships.accepting = {SSO_ORG, OTHER}

    assert await _choose() == SSO_ORG
    assert memberships.checked == [PERSONAL, SSO_ORG]


@pytest.mark.asyncio
async def test_the_oldest_organization_when_none_accepts_the_session(memberships):
    # The policy check then refuses the request, as before.
    assert await _choose() == PERSONAL


@pytest.mark.asyncio
async def test_the_oldest_organization_without_session_identities(memberships):
    assert await _choose(identities=()) == PERSONAL
    assert memberships.checked == []


@pytest.mark.asyncio
async def test_an_organization_without_a_project_the_user_may_open_is_skipped(
    memberships,
):
    # Removed from every project of the SSO organization, still a member of it.
    memberships.accepting = {SSO_ORG, OTHER}
    memberships.with_projects = {PERSONAL, OTHER}

    assert await _choose() == OTHER
