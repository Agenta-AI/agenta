"""Addresses of a domain listed in AGENTA_ACCESS_SSO_REQUIRED_DOMAINS sign in only with
their organization's SSO: Google, GitHub and e-mail/password refuse them, a password
reset request gets the normal answer with no e-mail, and a reset link is refused.
(E-mail code: test_passwordless_guard.py.)"""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from supertokens_python.recipe.emailpassword.interfaces import (
    ConsumePasswordResetTokenOkResult,
    GeneratePasswordResetTokenPostOkResult,
    PasswordResetTokenInvalidError,
    SignInPostNotAllowedResponse,
    SignUpPostNotAllowedResponse,
    WrongCredentialsError,
)
from supertokens_python.recipe.emailpassword.types import FormField
from supertokens_python.recipe.thirdparty.interfaces import SignInUpNotAllowed

from oss.src.core.auth.helper import (
    email_domain,
    email_log_ref,
    is_sso_required_email,
    parse_auth_info,
)
from oss.src.core.auth.supertokens import overrides
from oss.src.utils.env import env

SSO_DOMAIN_EMAIL = "member@agenta.ai"
OTHER_EMAIL = "someone@customer.com"
CLIENT_IP = "203.0.113.10"


class _Request:
    def __init__(self):
        # The load balancer appends the client and its own address at the end.
        self._headers = {"x-forwarded-for": f"198.51.100.99, {CLIENT_IP}, 34.0.0.1"}

    def get_header(self, key: str):
        return self._headers.get(key.lower())


class _PastTheDomainCheck(Exception):
    """Raised by the first step after the domain check, to show the check let it pass."""


class _Log:
    def __init__(self):
        self.lines: list[tuple[str, dict]] = []

    def info(self, message, *args, **kwargs):
        self.lines.append((message, kwargs))

    def warning(self, message, *args, **kwargs):
        pass

    def error(self, message, *args, **kwargs):
        pass


@pytest.fixture(autouse=True)
def _config(monkeypatch):
    monkeypatch.setattr(env.agenta.access, "sso_required_domains", {"agenta.ai"})
    monkeypatch.setattr(env.agenta.access, "trusted_proxy_hops", 2)
    monkeypatch.setattr(env.agenta.access, "trust_cloudflare_ip", False)
    monkeypatch.setattr(env.agenta, "crypt_key", "test-crypt-key")
    monkeypatch.setattr(
        overrides, "verify_turnstile_or_raise", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        overrides, "enforce_auth_code_rate_limit", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        overrides, "is_auth_info_blocked", AsyncMock(return_value=False)
    )

    async def _not_blocked(auth_info):
        return auth_info

    monkeypatch.setattr(overrides, "ensure_auth_info_not_blocked", _not_blocked)
    monkeypatch.setattr(
        overrides,
        "get_user_with_email",
        AsyncMock(side_effect=_PastTheDomainCheck()),
    )
    monkeypatch.setattr(overrides, "_is_signup_refused", AsyncMock(return_value=False))


@pytest.fixture
def log(monkeypatch):
    fake = _Log()
    monkeypatch.setattr(overrides, "log", fake)
    return fake


def _assert_one_refusal_line(log: _Log, method: str):
    refusals = [line for line in log.lines if "requires SSO" in line[0]]
    assert refusals == [
        (
            "[AUTH] Sign-in refused, the domain requires SSO",
            {
                "method": method,
                "email_domain": "agenta.ai",
                "email_ref": email_log_ref(SSO_DOMAIN_EMAIL),
                "client_ip": CLIENT_IP,
            },
        )
    ]
    assert "member" not in repr(log.lines)


def test_email_ref_is_a_keyed_hash_of_the_normalized_address(monkeypatch):
    ref = email_log_ref(SSO_DOMAIN_EMAIL)

    assert len(ref) == 16
    assert int(ref, 16) >= 0
    assert email_log_ref("  Member@Agenta.AI ") == ref
    assert email_log_ref(OTHER_EMAIL) != ref
    monkeypatch.setattr(env.agenta, "crypt_key", "another-key")
    assert email_log_ref(SSO_DOMAIN_EMAIL) != ref


def test_email_ref_has_a_fixed_value_for_a_fixed_key_and_address():
    # HMAC-SHA256 with the sub-key HMAC(key, "auth-log-email-ref"). The plain
    # HMAC(key, address) would give 0abaf3f1df085ceb.
    assert email_log_ref(SSO_DOMAIN_EMAIL) == "1632055bd6a04802"


@pytest.mark.parametrize(
    ("email", "domain"),
    [
        ("member@agenta.ai", "agenta.ai"),
        ("  Member@Agenta.AI ", "agenta.ai"),
        ('"x@customer.com"@agenta.ai', "agenta.ai"),
        ("no-at-sign", None),
        ("@agenta.ai", None),
        ("member@", None),
        ("", None),
        (None, None),
    ],
)
def test_email_domain_is_the_text_after_the_last_at(email, domain):
    assert email_domain(email) == domain
    if email:
        assert parse_auth_info(email).domain == domain
    assert is_sso_required_email(email) is (domain == "agenta.ai")


# ---------------------------------------------------------------------------
# Third-party providers
# ---------------------------------------------------------------------------


def _thirdparty():
    original = SimpleNamespace(sign_in_up=AsyncMock(), get_provider=AsyncMock())
    original_sign_in_up = original.sign_in_up
    return overrides.override_thirdparty_functions(original), original_sign_in_up


async def _sign_in_up(recipe, third_party_id: str, email: str):
    return await recipe.sign_in_up(
        third_party_id=third_party_id,
        third_party_user_id="provider-user-1",
        email=email,
        is_verified=True,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context={"_default": {"request": _Request()}},
    )


@pytest.mark.parametrize(
    ("third_party_id", "method"),
    [("google", "social:google"), ("github", "social:github")],
)
async def test_social_sign_in_is_refused_for_an_sso_required_domain(
    log, third_party_id, method
):
    recipe, original_sign_in_up = _thirdparty()

    result = await _sign_in_up(recipe, third_party_id, "  Member@Agenta.AI ")

    assert isinstance(result, SignInUpNotAllowed)
    assert result.reason == "Access Denied."
    original_sign_in_up.assert_not_awaited()
    _assert_one_refusal_line(log, method)


async def test_social_sign_in_passes_for_other_domains():
    recipe, _ = _thirdparty()

    with pytest.raises(_PastTheDomainCheck):
        await _sign_in_up(recipe, "google", OTHER_EMAIL)


async def test_organization_sso_passes_for_an_sso_required_domain(monkeypatch):
    monkeypatch.setattr(
        overrides.auth_service,
        "is_sso_email_allowed",
        AsyncMock(return_value=True),
    )
    recipe, _ = _thirdparty()

    with pytest.raises(_PastTheDomainCheck):
        await _sign_in_up(recipe, "sso:agenta:okta", SSO_DOMAIN_EMAIL)


# ---------------------------------------------------------------------------
# E-mail and password
# ---------------------------------------------------------------------------


def _emailpassword():
    original = SimpleNamespace(
        sign_in_post=AsyncMock(return_value="signed-in"),
        sign_up_post=AsyncMock(return_value="signed-up"),
        generate_password_reset_token_post=AsyncMock(return_value="e-mail-sent"),
    )
    originals = SimpleNamespace(**vars(original))
    return overrides.override_emailpassword_apis(original), originals


def _api_options():
    return SimpleNamespace(request=_Request())


def _fields(email: str):
    return [FormField("email", email), FormField("password", "a-password-1")]


async def test_password_sign_in_is_refused_for_an_sso_required_domain(log):
    api, originals = _emailpassword()

    result = await api.sign_in_post(
        _fields(SSO_DOMAIN_EMAIL), "public", None, None, _api_options(), {}
    )

    assert isinstance(result, SignInPostNotAllowedResponse)
    assert result.reason == "Access Denied."
    originals.sign_in_post.assert_not_awaited()
    _assert_one_refusal_line(log, "email:password")


async def test_password_sign_in_is_refused_with_the_password_field_first(log):
    api, originals = _emailpassword()

    result = await api.sign_in_post(
        list(reversed(_fields(SSO_DOMAIN_EMAIL))),
        "public",
        None,
        None,
        _api_options(),
        {},
    )

    assert isinstance(result, SignInPostNotAllowedResponse)
    originals.sign_in_post.assert_not_awaited()


async def test_password_sign_in_passes_for_other_domains(monkeypatch):
    monkeypatch.setattr(overrides, "get_user_with_email", AsyncMock(return_value=None))
    api, originals = _emailpassword()

    result = await api.sign_in_post(
        _fields(OTHER_EMAIL), "public", None, None, _api_options(), {}
    )

    assert result == "signed-in"


async def test_password_sign_up_is_refused_for_an_sso_required_domain(log):
    api, originals = _emailpassword()

    result = await api.sign_up_post(
        _fields(SSO_DOMAIN_EMAIL), "public", None, None, _api_options(), {}
    )

    assert isinstance(result, SignUpPostNotAllowedResponse)
    assert result.reason == "Access Denied."
    originals.sign_up_post.assert_not_awaited()
    _assert_one_refusal_line(log, "email:password")


async def test_password_sign_up_passes_for_other_domains():
    api, originals = _emailpassword()

    result = await api.sign_up_post(
        _fields(OTHER_EMAIL), "public", None, None, _api_options(), {}
    )

    assert result == "signed-up"


async def test_password_reset_answers_ok_and_sends_nothing_for_an_sso_required_domain(
    log,
):
    api, originals = _emailpassword()

    result = await api.generate_password_reset_token_post(
        [FormField("email", SSO_DOMAIN_EMAIL)], "public", _api_options(), {}
    )

    assert isinstance(result, GeneratePasswordResetTokenPostOkResult)
    assert result.to_json() == {"status": "OK"}
    originals.generate_password_reset_token_post.assert_not_awaited()
    _assert_one_refusal_line(log, "email:password")


async def test_password_reset_sends_the_e_mail_for_other_domains():
    api, originals = _emailpassword()

    result = await api.generate_password_reset_token_post(
        [FormField("email", OTHER_EMAIL)], "public", _api_options(), {}
    )

    assert result == "e-mail-sent"
    originals.generate_password_reset_token_post.assert_awaited_once()


# ---------------------------------------------------------------------------
# E-mail and password recipe functions, for every caller of the recipe
# ---------------------------------------------------------------------------


def _emailpassword_recipe(reset_email: str = SSO_DOMAIN_EMAIL):
    original = SimpleNamespace(
        sign_in=AsyncMock(return_value="signed-in"),
        sign_up=AsyncMock(),
        consume_password_reset_token=AsyncMock(
            return_value=ConsumePasswordResetTokenOkResult(
                email=reset_email, user_id="user-1"
            )
        ),
    )
    originals = SimpleNamespace(**vars(original))
    return overrides.override_emailpassword_functions(original), originals


async def test_recipe_sign_in_is_refused_for_an_sso_required_domain(log):
    recipe, originals = _emailpassword_recipe()

    result = await recipe.sign_in(
        email=SSO_DOMAIN_EMAIL,
        password="a-password-1",
        tenant_id="public",
        session=None,
        should_try_linking_with_session_user=None,
        user_context={"_default": {"request": _Request()}},
    )

    assert isinstance(result, WrongCredentialsError)
    originals.sign_in.assert_not_awaited()
    _assert_one_refusal_line(log, "email:password")


async def test_reset_link_is_refused_for_an_sso_required_domain(log):
    recipe, originals = _emailpassword_recipe()

    # The SDK calls the recipe with positional arguments from its asyncio module.
    result = await recipe.consume_password_reset_token(
        "token", "public", {"_default": {"request": _Request()}}
    )

    assert isinstance(result, PasswordResetTokenInvalidError)
    _assert_one_refusal_line(log, "email:password")


async def test_reset_link_passes_for_other_domains():
    recipe, _ = _emailpassword_recipe(reset_email=OTHER_EMAIL)

    result = await recipe.consume_password_reset_token(
        token="token", tenant_id="public", user_context={}
    )

    assert isinstance(result, ConsumePasswordResetTokenOkResult)
    assert result.email == OTHER_EMAIL
