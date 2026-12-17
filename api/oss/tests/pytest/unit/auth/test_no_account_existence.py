"""Public sign-in routes give one answer per email domain.

Covers the `/auth/discover` answer and the turned-off SuperTokens "exists" routes.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from supertokens_python.normalised_url_path import NormalisedURLPath
from supertokens_python.querier import Querier
from supertokens_python.recipe import emailpassword, passwordless
from supertokens_python.recipe.emailpassword.recipe import EmailPasswordRecipe
from supertokens_python.recipe.emailpassword.utils import (
    InputOverrideConfig as EmailPasswordInputOverrideConfig,
)
from supertokens_python.recipe.passwordless import (
    ContactEmailOnlyConfig,
    InputOverrideConfig as PasswordlessInputOverrideConfig,
)
from supertokens_python.recipe.passwordless.recipe import PasswordlessRecipe
from supertokens_python.recipe_module import RecipeModule
from supertokens_python.supertokens import AppInfo

from oss.src.core.auth import service as auth_service_module
from oss.src.core.auth.service import AuthService
from oss.src.core.auth.supertokens import overrides

UNKNOWN_EMAIL = "nobody@example.com"
KNOWN_EMAIL = "someone@example.com"

_IDENTITIES = (
    "google",
    "google_workspaces",
    "github",
    "facebook",
    "apple",
    "discord",
    "twitter",
    "gitlab",
    "bitbucket",
    "linkedin",
    "okta",
    "azure_ad",
    "boxy_saml",
)


# ---------------------------------------------------------------------------
# /auth/discover
# ---------------------------------------------------------------------------


class _Result:
    def __init__(self, rows):
        self._rows = rows

    def fetchall(self):
        return self._rows


class _Session:
    def __init__(self, rows):
        self._rows = rows

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    async def execute(self, _stmt):
        return _Result(self._rows)


class _Engine:
    def __init__(self, rows):
        self._rows = rows

    def session(self):
        return _Session(self._rows)


@pytest.fixture
def world(monkeypatch):
    """One known user, configurable memberships, invitations and org policies."""
    state = SimpleNamespace(
        user=SimpleNamespace(id=uuid4(), email=KNOWN_EMAIL),
        member_org_ids=[],
        invited_org_ids=[],
        verified_domain_org_id=None,
        org_flags={},
        org_providers={},
    )

    monkeypatch.setattr(
        auth_service_module,
        "env",
        SimpleNamespace(
            auth=SimpleNamespace(
                email_method="otp", email_enabled=True, oidc_enabled=True
            ),
            identity=SimpleNamespace(
                **{
                    name: SimpleNamespace(enabled=name in {"google", "github"})
                    for name in _IDENTITIES
                }
            ),
        ),
    )

    async def get_user_with_email(email):
        return state.user if email == KNOWN_EMAIL else None

    async def get_user_organizations(_user_id):
        return [SimpleNamespace(id=org_id) for org_id in state.member_org_ids]

    async def get_organization_by_id(org_id):
        return SimpleNamespace(id=org_id, slug=f"org-{str(org_id)[:8]}")

    db = auth_service_module.db_manager
    monkeypatch.setattr(db, "get_user_with_email", get_user_with_email)
    monkeypatch.setattr(db, "get_user_organizations", get_user_organizations)
    monkeypatch.setattr(db, "get_organization_by_id", get_organization_by_id)
    monkeypatch.setattr(
        auth_service_module,
        "get_transactions_engine",
        lambda: _Engine([(org_id,) for org_id in state.invited_org_ids]),
    )

    service = AuthService()

    async def get_verified_by_slug(slug):
        if state.verified_domain_org_id and slug == "example.com":
            return SimpleNamespace(organization_id=state.verified_domain_org_id)
        return None

    async def list_by_organization(organization_id):
        return state.org_providers.get(organization_id, [])

    async def get_organization_flags(org_id):
        return state.org_flags.get(org_id, {})

    service.domains_dao = SimpleNamespace(get_verified_by_slug=get_verified_by_slug)
    service.providers_dao = SimpleNamespace(list_by_organization=list_by_organization)
    service._get_organization_flags = get_organization_flags
    state.service = service
    return state


def _default_policy_org(world):
    org_id = uuid4()
    world.org_flags[org_id] = {
        "allow_email": True,
        "allow_social": True,
        "allow_sso": False,
    }
    return org_id


def _active_sso_provider():
    return SimpleNamespace(id=uuid4(), slug="okta", flags={"is_active": True})


async def _discover(world, email):
    return (await world.service.discover(email)).model_dump(mode="json")


@pytest.mark.asyncio
async def test_discover_answer_has_no_exists_field(world):
    answer = await _discover(world, KNOWN_EMAIL)

    assert set(answer) == {"methods"}


@pytest.mark.asyncio
async def test_known_email_without_orgs_gets_the_unknown_email_answer(world):
    unknown = await _discover(world, UNKNOWN_EMAIL)
    known = await _discover(world, KNOWN_EMAIL)

    assert known == unknown
    assert unknown == {
        "methods": {
            "email:otp": True,
            "social:google": True,
            "social:github": True,
        }
    }


@pytest.mark.asyncio
async def test_member_of_default_policy_org_gets_the_unknown_email_answer(world):
    unknown = await _discover(world, UNKNOWN_EMAIL)
    world.member_org_ids = [_default_policy_org(world)]

    known = await _discover(world, KNOWN_EMAIL)

    assert known == unknown


@pytest.mark.asyncio
async def test_member_of_org_without_flags_gets_the_unknown_email_answer(world):
    unknown = await _discover(world, UNKNOWN_EMAIL)
    world.member_org_ids = [uuid4()]

    known = await _discover(world, KNOWN_EMAIL)

    assert known == unknown


@pytest.mark.asyncio
async def test_invited_email_to_default_policy_org_gets_the_unknown_email_answer(
    world,
):
    uninvited = await _discover(world, UNKNOWN_EMAIL)
    world.invited_org_ids = [_default_policy_org(world)]

    invited = await _discover(world, UNKNOWN_EMAIL)

    assert invited == uninvited


@pytest.mark.asyncio
async def test_verified_domain_with_sso_gives_known_and_unknown_emails_one_answer(
    world,
):
    org_id = _default_policy_org(world)
    world.verified_domain_org_id = org_id
    world.org_providers[str(org_id)] = [_active_sso_provider()]

    unknown = await _discover(world, UNKNOWN_EMAIL)
    world.member_org_ids = [org_id]
    known = await _discover(world, KNOWN_EMAIL)

    assert known == unknown
    assert list(unknown["methods"]) == ["sso"]


def _restricted_policy_org(world):
    org_id = uuid4()
    world.org_flags[org_id] = {
        "allow_email": True,
        "allow_social": False,
        "allow_sso": True,
    }
    return org_id


@pytest.mark.asyncio
async def test_member_of_restricted_policy_org_gets_the_unknown_email_answer(world):
    unknown = await _discover(world, UNKNOWN_EMAIL)
    world.member_org_ids = [_restricted_policy_org(world)]

    known = await _discover(world, KNOWN_EMAIL)

    assert known == unknown


@pytest.mark.asyncio
async def test_member_of_sso_org_without_verified_domain_gets_the_unknown_email_answer(
    world,
):
    unknown = await _discover(world, UNKNOWN_EMAIL)
    org_id = _restricted_policy_org(world)
    world.org_providers[str(org_id)] = [_active_sso_provider()]
    world.member_org_ids = [org_id]

    known = await _discover(world, KNOWN_EMAIL)

    assert known == unknown
    assert "sso" not in known["methods"]


@pytest.mark.asyncio
async def test_invited_email_to_restricted_sso_org_gets_the_uninvited_answer(world):
    uninvited = await _discover(world, UNKNOWN_EMAIL)
    org_id = _restricted_policy_org(world)
    world.org_providers[str(org_id)] = [_active_sso_provider()]
    world.invited_org_ids = [org_id]

    invited = await _discover(world, UNKNOWN_EMAIL)

    assert invited == uninvited


@pytest.mark.asyncio
@pytest.mark.parametrize("paused", [True, False], ids=["paused", "open"])
async def test_discover_answer_is_the_same_for_every_address_with_signups_paused_or_not(
    world, monkeypatch, paused
):
    monkeypatch.setattr(
        auth_service_module.env,
        "agenta",
        SimpleNamespace(access=SimpleNamespace(signups_paused=paused)),
        raising=False,
    )
    monkeypatch.setattr(overrides.env.agenta.access, "signups_paused", paused)
    monkeypatch.setattr(overrides, "is_cloud", lambda: True)

    known = await _discover(world, KNOWN_EMAIL)
    unknown = await _discover(world, UNKNOWN_EMAIL)

    assert known == unknown
    assert unknown["methods"]["email:otp"] is True


@pytest.mark.asyncio
async def test_discover_reads_no_user_membership_or_invitation(world, monkeypatch):
    lookups = AsyncMock(side_effect=AssertionError("discover must not read it"))
    db = auth_service_module.db_manager
    monkeypatch.setattr(db, "get_user_with_email", lookups)
    monkeypatch.setattr(db, "get_user_organizations", lookups)
    monkeypatch.setattr(
        auth_service_module,
        "get_transactions_engine",
        lambda: (_ for _ in ()).throw(AssertionError("discover must not query")),
    )

    await _discover(world, KNOWN_EMAIL)


@pytest.mark.asyncio
async def test_verified_domain_org_policy_applies_to_every_email_of_the_domain(
    world,
):
    world.verified_domain_org_id = _restricted_policy_org(world)

    unknown = await _discover(world, UNKNOWN_EMAIL)
    known = await _discover(world, KNOWN_EMAIL)

    assert known == unknown
    assert "social:google" not in unknown["methods"]


# ---------------------------------------------------------------------------
# SuperTokens "email exists" routes
# ---------------------------------------------------------------------------


@pytest.fixture
def recipes(monkeypatch):
    """Build the email recipes with Agenta's API overrides, without a SuperTokens core."""
    # The recipes are singletons; the testing env lets the fixture reset them.
    monkeypatch.setenv("SUPERTOKENS_ENV", "testing")
    EmailPasswordRecipe.reset()
    PasswordlessRecipe.reset()
    monkeypatch.setattr(
        Querier, "get_instance", staticmethod(lambda _rid=None: object())
    )

    async def get_tenant_id(tenant_id, _user_context):
        return tenant_id

    monkeypatch.setattr(RecipeModule, "get_tenant_id", get_tenant_id)
    app_info = AppInfo(
        app_name="Agenta",
        api_domain="https://agenta.test",
        website_domain="https://agenta.test",
        framework="fastapi",
        api_gateway_path="/api",
        api_base_path="/auth",
        website_base_path="/auth",
        mode="asgi",
        origin=None,
    )
    password = emailpassword.init(
        override=EmailPasswordInputOverrideConfig(
            apis=overrides.override_emailpassword_apis,
        ),
    )(app_info, [])
    code = passwordless.init(
        flow_type="USER_INPUT_CODE",
        contact_config=ContactEmailOnlyConfig(),
        override=PasswordlessInputOverrideConfig(
            apis=overrides.override_passwordless_apis,
        ),
    )(app_info, [])
    yield SimpleNamespace(password=password, code=code)
    EmailPasswordRecipe.reset()
    PasswordlessRecipe.reset()


async def _handled(recipe, path, method):
    return await recipe.return_api_id_if_can_handle_request(
        NormalisedURLPath(path), method, {}
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path",
    [
        "/api/auth/signup/email/exists",
        "/api/auth/emailpassword/email/exists",
        "/api/auth/public/signup/email/exists",
        "/api/auth/public/emailpassword/email/exists",
    ],
)
async def test_password_email_exists_route_is_off(recipes, path):
    assert await _handled(recipes.password, path, "get") is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path",
    [
        "/api/auth/passwordless/email/exists",
        "/api/auth/public/passwordless/email/exists",
        "/api/auth/passwordless/phonenumber/exists",
        "/api/auth/public/passwordless/phonenumber/exists",
    ],
)
async def test_passwordless_exists_routes_are_off(recipes, path):
    assert await _handled(recipes.code, path, "get") is None


@pytest.mark.asyncio
async def test_sign_in_routes_stay_on(recipes):
    assert await _handled(recipes.password, "/api/auth/signin", "post") is not None
    assert await _handled(recipes.password, "/api/auth/signup", "post") is not None
    assert await _handled(recipes.code, "/api/auth/signinup/code", "post") is not None
    assert (
        await _handled(recipes.code, "/api/auth/signinup/code/consume", "post")
        is not None
    )
