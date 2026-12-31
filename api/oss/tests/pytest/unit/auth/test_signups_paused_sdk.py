"""The sign-up pause through the real supertokens-python API handlers.

SuperTokens is initialized with the repo's overrides. Only the core (the Querier),
the session creation and the e-mail sender are replaced: the core records the logins
it creates and deletes, the session stub records each session, and the sender records
each e-mail.
"""

import asyncio
import importlib
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from supertokens_python import InputAppInfo, SupertokensConfig, init
from supertokens_python import auth_utils
from supertokens_python.ingredients.emaildelivery.types import EmailDeliveryConfig
from supertokens_python.querier import Querier
from supertokens_python.recipe import emailpassword, passwordless
from supertokens_python.recipe.emailpassword.interfaces import (
    APIOptions as EmailPasswordAPIOptions,
    SignUpPostNotAllowedResponse,
)
from supertokens_python.recipe.emailpassword.recipe import EmailPasswordRecipe
from supertokens_python.recipe.emailpassword.types import FormField
from supertokens_python.recipe.passwordless.interfaces import (
    APIOptions as PasswordlessAPIOptions,
    SignInUpPostNotAllowedResponse,
)
from supertokens_python.recipe.passwordless.recipe import PasswordlessRecipe
from supertokens_python.recipe.passwordless.utils import ContactEmailOnlyConfig
from supertokens_python.supertokens import Supertokens

from oss.src.core.auth import passwordless_guard
from oss.src.core.auth.supertokens import overrides

NEW_EMAIL = "new@example.com"
EXISTING_EMAIL = "existing@example.com"
_RECIPE_MODULES = [
    "accountlinking",
    "dashboard",
    "emailpassword",
    "emailverification",
    "jwt",
    "multifactorauth",
    "multitenancy",
    "oauth2provider",
    "openid",
    "passwordless",
    "saml",
    "session",
    "thirdparty",
    "totp",
    "usermetadata",
    "userroles",
    "webauthn",
]


def _reset_supertokens():
    for name in _RECIPE_MODULES:
        module = importlib.import_module(f"supertokens_python.recipe.{name}.recipe")
        for value in vars(module).values():
            if (
                isinstance(value, type)
                and value.__module__ == module.__name__
                and value.__name__.endswith("Recipe")
                and hasattr(value, "reset")
            ):
                value.reset()
    Supertokens.reset()


def _user_json(recipe_id: str, recipe_user_id: str, email: str = NEW_EMAIL) -> dict:
    return {
        "id": recipe_user_id,
        "isPrimaryUser": False,
        "tenantIds": ["public"],
        "emails": [email],
        "phoneNumbers": [],
        "thirdParty": [],
        "timeJoined": 0,
        "loginMethods": [
            {
                "recipeId": recipe_id,
                "recipeUserId": recipe_user_id,
                "tenantIds": ["public"],
                "email": email,
                "timeJoined": 0,
                "verified": recipe_id == "passwordless",
            }
        ],
    }


_CODE_JSON = {
    "status": "OK",
    "preAuthSessionId": "pre-auth",
    "codeId": "code-id",
    "deviceId": "device",
    "userInputCode": "123456",
    "linkCode": "link",
    "codeLifetime": 900000,
    "timeCreated": 0,
}


class _FakeCore:
    """The SuperTokens core: records the logins it creates and deletes. Its stored
    code belongs to `device_email`; `logins` are the addresses with a login."""

    def __init__(self, device_email=NEW_EMAIL, logins=(), code_is_correct=True):
        self.device_email = device_email
        self.logins = set(logins)
        self.code_is_correct = code_is_correct
        self.created: list[str] = []
        self.deleted: list[str] = []
        self.unknown: list[str] = []

    async def get(self, path, params, user_context=None, *args, **kwargs):
        route = path.get_as_string_dangerous()
        if route.endswith("/recipe/signinup/codes"):
            return {
                "status": "OK",
                "devices": [
                    {
                        "preAuthSessionId": "pre-auth",
                        "failedCodeInputAttemptCount": 0,
                        "codes": [],
                        "email": self.device_email,
                    }
                ],
            }
        if route.endswith("/recipe/multitenancy/tenant/v2"):
            return {
                "status": "OK",
                "tenantId": "public",
                "thirdParty": {"providers": []},
                "coreConfig": {},
            }
        if route.endswith("/users/by-accountinfo"):
            email = params.get("email")
            if email in self.logins:
                return {
                    "status": "OK",
                    "users": [_user_json("passwordless", "st-existing", email)],
                }
            return {"status": "OK", "users": []}
        self.unknown.append(f"GET {route}")
        raise AssertionError(f"unexpected core call GET {route}")

    async def post(self, path, data, user_context=None, *args, **kwargs):
        route = path.get_as_string_dangerous()
        if route.endswith("/recipe/signinup/code"):
            return dict(_CODE_JSON)
        if route.endswith("/recipe/signinup/code/consume"):
            if not self.code_is_correct:
                return {
                    "status": "INCORRECT_USER_INPUT_CODE_ERROR",
                    "failedCodeInputAttemptCount": 1,
                    "maximumCodeInputAttempts": 5,
                }
            self.created.append("st-otp-login")
            return {
                "status": "OK",
                "createdNewUser": True,
                "recipeUserId": "st-otp-login",
                "user": _user_json("passwordless", "st-otp-login"),
                "consumedDevice": {
                    "preAuthSessionId": "pre-auth",
                    "failedCodeInputAttemptCount": 0,
                    "email": NEW_EMAIL,
                },
            }
        if route.endswith("/recipe/signup"):
            self.created.append("st-password-login")
            return {
                "status": "OK",
                "recipeUserId": "st-password-login",
                "user": _user_json("emailpassword", "st-password-login"),
            }
        if route.endswith("/user/remove"):
            self.deleted.append(data["userId"])
            return {"status": "OK"}
        self.unknown.append(f"POST {route}")
        raise AssertionError(f"unexpected core call POST {route}")


class _EmailSender:
    def __init__(self):
        self.sent: list[str] = []

    async def send_email(self, template_vars, _user_context):
        self.sent.append(template_vars.email)


def _start_sdk(monkeypatch, core: _FakeCore, *, paused: bool):
    monkeypatch.setenv("SUPERTOKENS_ENV", "testing")
    _reset_supertokens()
    sender = _EmailSender()
    init(
        app_info=InputAppInfo(
            app_name="Agenta",
            api_domain="http://localhost",
            website_domain="http://localhost",
            api_base_path="/auth",
            website_base_path="/auth",
        ),
        framework="fastapi",
        supertokens_config=SupertokensConfig(connection_uri="http://core.invalid"),
        recipe_list=[
            emailpassword.init(
                override=emailpassword.InputOverrideConfig(
                    apis=overrides.override_emailpassword_apis,
                    functions=overrides.override_emailpassword_functions,
                )
            ),
            passwordless.init(
                contact_config=ContactEmailOnlyConfig(),
                flow_type="USER_INPUT_CODE",
                email_delivery=EmailDeliveryConfig(
                    service=sender,
                    override=overrides.override_passwordless_email_delivery,
                ),
                override=passwordless.InputOverrideConfig(
                    apis=overrides.override_passwordless_apis,
                    functions=overrides.override_passwordless_functions,
                ),
            ),
        ],
        telemetry=False,
    )
    monkeypatch.setattr(Querier, "send_get_request", core.get)
    monkeypatch.setattr(Querier, "send_post_request", core.post)
    sessions: list[str] = []

    async def create_new_session(request, tenant_id, recipe_user_id, *args, **kwargs):
        sessions.append(recipe_user_id.get_as_string())
        return SimpleNamespace()

    monkeypatch.setattr(auth_utils, "create_new_session", create_new_session)

    # Agenta's side: the pause on cloud, no rate limit or bot check, a user row only
    # for EXISTING_EMAIL, and no pending invitation.
    monkeypatch.setattr(overrides.env.agenta.access, "signups_paused", paused)
    monkeypatch.setattr(overrides, "is_cloud", lambda: True)
    for limit in (
        "enforce_auth_code_rate_limit",
        "enforce_auth_code_consume_rate_limit",
    ):
        monkeypatch.setattr(overrides, limit, AsyncMock(return_value=None))
    for limit in (
        "enforce_auth_code_email_request_limit",
        "enforce_auth_code_resend_limit",
        "enforce_auth_code_guess_limit",
    ):
        monkeypatch.setattr(passwordless_guard, limit, AsyncMock(return_value=None))
    monkeypatch.setattr(
        overrides, "verify_turnstile_or_raise", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        overrides,
        "ensure_auth_info_not_blocked",
        AsyncMock(side_effect=lambda info: info),
    )
    existing_user = SimpleNamespace(id=uuid4(), email=EXISTING_EMAIL)
    monkeypatch.setattr(
        overrides,
        "get_user_with_email",
        AsyncMock(
            side_effect=lambda email: existing_user if email == EXISTING_EMAIL else None
        ),
    )
    monkeypatch.setattr(
        overrides.db_manager, "has_pending_invitation", AsyncMock(return_value=False)
    )
    rows = AsyncMock(return_value=SimpleNamespace(id=uuid4()))
    monkeypatch.setattr(overrides, "create_accounts", rows)
    return SimpleNamespace(core=core, sessions=sessions, rows=rows, sender=sender)


@pytest.fixture
def sdk(monkeypatch):
    # Sign-ups paused, and an invitation that is pending at the first check and has
    # ended at the account step.
    started = _start_sdk(monkeypatch, _FakeCore(), paused=True)
    monkeypatch.setattr(
        overrides.db_manager,
        "has_pending_invitation",
        AsyncMock(side_effect=[True, False]),
    )
    yield started
    _reset_supertokens()


def _request():
    return SimpleNamespace(get_header=lambda _name: None)


@pytest.mark.asyncio
async def test_sdk_email_code_consume_refusal_leaves_no_session_login_or_user(
    sdk, monkeypatch
):
    # Code consume has one pause check, at the account step: a correct code of an
    # address without a pending invitation there.
    monkeypatch.setattr(
        overrides.db_manager, "has_pending_invitation", AsyncMock(return_value=False)
    )
    recipe = PasswordlessRecipe.get_instance()
    options = PasswordlessAPIOptions(
        _request(),
        SimpleNamespace(),
        recipe.get_recipe_id(),
        recipe.config,
        recipe.recipe_implementation,
        recipe.get_app_info(),
        recipe.email_delivery,
        recipe.sms_delivery,
    )

    result = await recipe.api_implementation.consume_code_post(
        "pre-auth", "123456", "device", None, None, None, "public", options, {}
    )

    assert isinstance(result, SignInUpPostNotAllowedResponse)
    assert result.reason == overrides.SIGNUPS_PAUSED_MESSAGE
    assert sdk.core.unknown == []
    assert sdk.core.created == ["st-otp-login"]
    assert sdk.core.deleted == ["st-otp-login"]
    assert sdk.sessions == []
    sdk.rows.assert_not_awaited()


@pytest.mark.asyncio
async def test_sdk_password_sign_up_refusal_leaves_no_session_login_or_user(sdk):
    recipe = EmailPasswordRecipe.get_instance()
    options = EmailPasswordAPIOptions(
        _request(),
        SimpleNamespace(),
        recipe.get_recipe_id(),
        recipe.config,
        recipe.recipe_implementation,
        recipe.get_app_info(),
        recipe.email_delivery,
    )

    result = await recipe.api_implementation.sign_up_post(
        [FormField("email", NEW_EMAIL), FormField("password", "Pass12345!")],
        "public",
        None,
        None,
        options,
        {},
    )

    assert isinstance(result, SignUpPostNotAllowedResponse)
    assert result.reason == overrides.SIGNUPS_PAUSED_MESSAGE
    assert sdk.core.unknown == []
    assert sdk.core.created == ["st-password-login"]
    assert sdk.core.deleted == ["st-password-login"]
    assert sdk.sessions == []
    sdk.rows.assert_not_awaited()


@pytest.mark.asyncio
async def test_sdk_email_code_consume_of_an_invited_user_makes_a_session(
    sdk, monkeypatch
):
    # The control for the test above: with the invitation still pending, the same
    # handler creates the user row and a session, so the session stub is on the path.
    monkeypatch.setattr(
        overrides.db_manager, "has_pending_invitation", AsyncMock(return_value=True)
    )
    monkeypatch.setattr(overrides, "_load_posthog", AsyncMock(return_value=None))
    recipe = PasswordlessRecipe.get_instance()
    options = PasswordlessAPIOptions(
        _request(),
        SimpleNamespace(),
        recipe.get_recipe_id(),
        recipe.config,
        recipe.recipe_implementation,
        recipe.get_app_info(),
        recipe.email_delivery,
        recipe.sms_delivery,
    )

    result = await recipe.api_implementation.consume_code_post(
        "pre-auth", "123456", "device", None, None, None, "public", options, {}
    )

    assert result.status == "OK"
    assert sdk.core.created == ["st-otp-login"]
    assert sdk.core.deleted == []
    assert sdk.sessions == ["st-otp-login"]
    sdk.rows.assert_awaited_once()


@pytest.mark.asyncio
async def test_sdk_password_sign_up_of_an_invited_user_makes_a_session(
    sdk, monkeypatch
):
    monkeypatch.setattr(
        overrides.db_manager, "has_pending_invitation", AsyncMock(return_value=True)
    )
    monkeypatch.setattr(overrides, "_load_posthog", AsyncMock(return_value=None))
    recipe = EmailPasswordRecipe.get_instance()
    options = EmailPasswordAPIOptions(
        _request(),
        SimpleNamespace(),
        recipe.get_recipe_id(),
        recipe.config,
        recipe.recipe_implementation,
        recipe.get_app_info(),
        recipe.email_delivery,
    )

    result = await recipe.api_implementation.sign_up_post(
        [FormField("email", NEW_EMAIL), FormField("password", "Pass12345!")],
        "public",
        None,
        None,
        options,
        {},
    )

    assert result.status == "OK"
    assert sdk.core.created == ["st-password-login"]
    assert sdk.core.deleted == []
    assert sdk.sessions == ["st-password-login"]
    sdk.rows.assert_awaited_once()


# ---------------------------------------------------------------------------
# One answer for an address with an account and an address without one
# ---------------------------------------------------------------------------


@pytest.fixture
def start_sdk(monkeypatch):
    yield lambda core, paused: _start_sdk(monkeypatch, core, paused=paused)
    _reset_supertokens()


def _passwordless():
    recipe = PasswordlessRecipe.get_instance()
    options = PasswordlessAPIOptions(
        _request(),
        SimpleNamespace(),
        recipe.get_recipe_id(),
        recipe.config,
        recipe.recipe_implementation,
        recipe.get_app_info(),
        recipe.email_delivery,
        recipe.sms_delivery,
    )
    return recipe.api_implementation, options


async def _sent_code_emails():
    await asyncio.gather(*list(overrides._code_email_tasks))


_PAUSED = pytest.mark.parametrize("paused", [True, False], ids=["paused", "open"])


@pytest.mark.asyncio
@_PAUSED
async def test_sdk_code_request_answer_is_the_same_for_every_address(start_sdk, paused):
    started = start_sdk(_FakeCore(logins={EXISTING_EMAIL}), paused)
    api, options = _passwordless()

    answers = [
        (
            await api.create_code_post(email, None, None, None, "public", options, {})
        ).to_json()
        for email in (EXISTING_EMAIL, NEW_EMAIL)
    ]
    await _sent_code_emails()

    assert answers[0] == answers[1]
    assert answers[0]["status"] == "OK"
    assert started.core.unknown == []
    # While paused, the address without an account gets no e-mail.
    expected = [EXISTING_EMAIL] if paused else [EXISTING_EMAIL, NEW_EMAIL]
    assert started.sender.sent == expected


@pytest.mark.asyncio
@_PAUSED
async def test_sdk_code_resend_answer_is_the_same_for_every_address(start_sdk, paused):
    started = start_sdk(_FakeCore(logins={EXISTING_EMAIL}), paused)
    api, options = _passwordless()

    answers = []
    for email in (EXISTING_EMAIL, NEW_EMAIL):
        started.core.device_email = email
        result = await api.resend_code_post(
            "device", "pre-auth", None, None, "public", options, {}
        )
        answers.append(result.to_json())
    await _sent_code_emails()

    assert answers[0] == answers[1]
    assert answers[0]["status"] == "OK"
    assert started.core.unknown == []
    expected = [EXISTING_EMAIL] if paused else [EXISTING_EMAIL, NEW_EMAIL]
    assert started.sender.sent == expected


@pytest.mark.asyncio
@_PAUSED
async def test_sdk_wrong_code_answer_is_the_same_for_every_address(start_sdk, paused):
    started = start_sdk(
        _FakeCore(logins={EXISTING_EMAIL}, code_is_correct=False), paused
    )
    api, options = _passwordless()

    answers = []
    for email in (EXISTING_EMAIL, NEW_EMAIL):
        started.core.device_email = email
        result = await api.consume_code_post(
            "pre-auth", "000000", "device", None, None, None, "public", options, {}
        )
        answers.append(result.to_json())

    assert answers[0] == answers[1]
    assert answers[0]["status"] == "INCORRECT_USER_INPUT_CODE_ERROR"
    assert started.core.unknown == []
    # No user or invitation lookup runs before the code check.
    overrides.get_user_with_email.assert_not_awaited()
    overrides.db_manager.has_pending_invitation.assert_not_awaited()
    assert started.sessions == []
    assert started.core.created == []
