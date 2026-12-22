"""A social provider address that the provider has not verified makes no account and
joins none. The answer is the same whether or not the address has an account."""

import inspect
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from supertokens_python.recipe.thirdparty.interfaces import (
    SignInUpNotAllowed,
    SignInUpOkResult,
)
from supertokens_python.recipe.thirdparty.provider import (
    ProviderClientConfig,
    ProviderConfig,
    ProviderConfigForClient,
    ProviderInput,
    UserFields,
    UserInfoMap,
)
from supertokens_python.recipe.thirdparty.providers import github as github_provider
from supertokens_python.recipe.thirdparty.providers.custom import (
    get_supertokens_user_info_result_from_raw_user_info,
)
from supertokens_python.recipe.thirdparty.types import RawUserInfoFromProvider
from supertokens_python.types import RecipeUserId

from oss.src.core.auth.supertokens import config as supertokens_config
from oss.src.core.auth.supertokens import overrides

EMAIL = "person@example.com"
SUBJECT = "provider-sub-1"


def _login(recipe_id: str, third_party_id=None, third_party_user_id=None):
    third_party = (
        SimpleNamespace(id=third_party_id, user_id=third_party_user_id)
        if third_party_id is not None
        else None
    )
    return SimpleNamespace(recipe_id=recipe_id, email=EMAIL, third_party=third_party)


def _st_user(*logins):
    return SimpleNamespace(id="st-uid", emails=[EMAIL], login_methods=list(logins))


@pytest.fixture
def auth(monkeypatch):
    """The recipe with every outside call replaced. The defaults describe an address
    with no account at all; a test changes what its case needs."""
    original = AsyncMock(
        return_value=SignInUpOkResult(
            user=_st_user(),
            recipe_user_id=RecipeUserId("st-uid"),
            created_new_recipe_user=True,
            oauth_tokens={},
            raw_user_info_from_provider={},
        )
    )
    impl = SimpleNamespace(sign_in_up=original, get_provider=AsyncMock())
    overrides.override_thirdparty_functions(impl)

    mocks = SimpleNamespace(
        impl=impl,
        original=original,
        get_user=AsyncMock(return_value=None),
        st_users=AsyncMock(return_value=[]),
        identity=AsyncMock(side_effect=lambda *, method, subject: None),
        create_account=AsyncMock(return_value=False),
        count_signup=AsyncMock(),
        is_signup_refused=AsyncMock(return_value=False),
        log=MagicMock(),
    )
    monkeypatch.setattr(
        overrides, "is_auth_info_blocked", AsyncMock(return_value=False)
    )
    monkeypatch.setattr(overrides, "get_user_with_email", mocks.get_user)
    monkeypatch.setattr(overrides, "list_users_by_account_info", mocks.st_users)
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        SimpleNamespace(
            get_by_method_subject=mocks.identity,
            create=AsyncMock(),
            list_by_user=AsyncMock(return_value=[]),
        ),
    )
    monkeypatch.setattr(overrides, "_create_account", mocks.create_account)
    monkeypatch.setattr(overrides, "_enforce_new_account_limit", mocks.count_signup)
    monkeypatch.setattr(overrides, "_is_signup_refused", mocks.is_signup_refused)
    monkeypatch.setattr(
        overrides, "_create_identity_if_user_exists", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(overrides.auth_service, "enforce_domain_policies", AsyncMock())
    monkeypatch.setattr(
        overrides.auth_service, "is_sso_email_allowed", AsyncMock(return_value=True)
    )
    monkeypatch.setattr(overrides, "log", mocks.log)
    return mocks


async def _sign_in_up(auth, *, provider="github", is_verified=False, subject=SUBJECT):
    return await auth.impl.sign_in_up(
        third_party_id=provider,
        third_party_user_id=subject,
        email=EMAIL,
        is_verified=is_verified,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context={},
    )


def _assert_refused_before_anything_is_made(auth, result):
    assert isinstance(result, SignInUpNotAllowed)
    assert result.reason == overrides.UNVERIFIED_PROVIDER_EMAIL_MESSAGE
    auth.original.assert_not_awaited()
    auth.create_account.assert_not_awaited()
    auth.count_signup.assert_not_awaited()
    auth.is_signup_refused.assert_not_awaited()
    # The same lookups run with and without an account.
    auth.get_user.assert_awaited_once()
    auth.st_users.assert_awaited_once()
    auth.identity.assert_awaited_once()


def _account_with_github_identity(auth):
    """An account whose identity row binds the GitHub login SUBJECT, and no other."""
    user = SimpleNamespace(id=uuid4(), email=EMAIL)
    auth.get_user.return_value = user
    auth.identity.side_effect = lambda *, method, subject: (
        SimpleNamespace(user_id=user.id)
        if (method, subject) == ("social:github", SUBJECT)
        else None
    )
    return user


def _account_under_another_method(auth):
    auth.get_user.return_value = SimpleNamespace(id=uuid4(), email=EMAIL)
    auth.st_users.return_value = [_st_user(_login("passwordless"))]


@pytest.mark.asyncio
@pytest.mark.parametrize("is_verified", [False, None, "true", 1])
async def test_new_address_is_refused_unless_the_flag_is_true(auth, is_verified):
    result = await _sign_in_up(auth, is_verified=is_verified)

    _assert_refused_before_anything_is_made(auth, result)


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["google", "gitlab", "azure-ad"])
async def test_every_provider_that_is_not_org_sso_is_refused(auth, provider):
    result = await _sign_in_up(auth, provider=provider)

    _assert_refused_before_anything_is_made(auth, result)


@pytest.mark.asyncio
async def test_address_of_an_account_under_another_method_is_refused(auth):
    _account_under_another_method(auth)

    result = await _sign_in_up(auth)

    _assert_refused_before_anything_is_made(auth, result)


@pytest.mark.asyncio
@pytest.mark.parametrize("paused", [False, True])
async def test_answer_does_not_tell_whether_the_address_has_an_account(auth, paused):
    # While sign-ups are paused, the pause would refuse only the address with no
    # account, so the answers would differ if the pause ran first.
    auth.is_signup_refused.side_effect = lambda email, **_: (
        paused and auth.get_user.return_value is None
    )

    without_account = await _sign_in_up(auth)
    _account_under_another_method(auth)
    with_account = await _sign_in_up(auth)

    assert type(without_account) is type(with_account) is SignInUpNotAllowed
    assert without_account.status == with_account.status
    assert without_account.reason == with_account.reason
    assert without_account.reason == overrides.UNVERIFIED_PROVIDER_EMAIL_MESSAGE


@pytest.mark.asyncio
async def test_login_that_the_account_already_has_still_signs_in(auth):
    _account_with_github_identity(auth)

    result = await _sign_in_up(auth)

    assert isinstance(result, SignInUpOkResult)
    auth.identity.assert_awaited_once_with(method="social:github", subject=SUBJECT)
    auth.original.assert_awaited_once()
    auth.count_signup.assert_not_awaited()
    assert auth.create_account.await_args.kwargs["email_verified"] is False


@pytest.mark.asyncio
async def test_only_login_of_the_account_signs_in_without_an_identity_row(auth):
    auth.get_user.return_value = SimpleNamespace(id=uuid4(), email=EMAIL)
    auth.st_users.return_value = [_st_user(_login("thirdparty", "github", SUBJECT))]

    result = await _sign_in_up(auth)

    assert isinstance(result, SignInUpOkResult)
    auth.original.assert_awaited_once()
    # Without an identity row the account step takes only a row of this same login.
    assert auth.create_account.await_args.kwargs["allow_existing"] is False
    assert auth.create_account.await_args.kwargs["email_verified"] is False


@pytest.mark.asyncio
async def test_login_without_an_agenta_account_is_refused(auth):
    # SuperTokens knows this provider login, but no Agenta account exists, so the
    # sign-in would make one.
    auth.st_users.return_value = [_st_user(_login("thirdparty", "github", SUBJECT))]

    result = await _sign_in_up(auth)

    _assert_refused_before_anything_is_made(auth, result)
    reason = auth.log.warning.call_args.kwargs["reason"]
    assert reason == "unverified_address_without_account"


@pytest.mark.asyncio
async def test_login_bound_to_another_account_is_refused(auth):
    # The provider login belongs to one account and now reports the address of
    # another account.
    auth.get_user.return_value = SimpleNamespace(id=uuid4(), email=EMAIL)
    auth.identity.side_effect = lambda *, method, subject: SimpleNamespace(
        user_id=uuid4()
    )

    result = await _sign_in_up(auth)

    _assert_refused_before_anything_is_made(auth, result)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "provider, subject",
    [("github", "other-sub"), ("google", SUBJECT), ("gitlab", SUBJECT)],
)
async def test_identity_of_another_subject_or_provider_does_not_count(
    auth, provider, subject
):
    _account_with_github_identity(auth)

    result = await _sign_in_up(auth, provider=provider, subject=subject)

    _assert_refused_before_anything_is_made(auth, result)
    auth.identity.assert_awaited_once_with(method=f"social:{provider}", subject=subject)


@pytest.mark.asyncio
async def test_another_login_of_the_same_provider_is_refused(auth):
    auth.get_user.return_value = SimpleNamespace(id=uuid4(), email=EMAIL)
    auth.st_users.return_value = [_st_user(_login("thirdparty", "github", "owner-sub"))]

    result = await _sign_in_up(auth, subject="other-sub")

    _assert_refused_before_anything_is_made(auth, result)


@pytest.mark.asyncio
@pytest.mark.parametrize("is_verified", [False, None])
async def test_org_sso_new_member_signs_up_without_the_flag(auth, is_verified):
    result = await _sign_in_up(auth, provider="sso:acme:okta", is_verified=is_verified)

    assert isinstance(result, SignInUpOkResult)
    auth.original.assert_awaited_once()
    assert auth.create_account.await_args.kwargs["email_verified"] is True


@pytest.mark.asyncio
async def test_verified_new_address_still_signs_up(auth):
    result = await _sign_in_up(auth, is_verified=True)

    assert isinstance(result, SignInUpOkResult)
    auth.count_signup.assert_awaited_once()
    auth.original.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "has_account, reason",
    [
        (False, "unverified_address_without_account"),
        (True, "unverified_address_of_existing_account"),
    ],
)
async def test_refusal_is_logged_with_a_reason_and_without_the_address(
    auth, has_account, reason
):
    if has_account:
        _account_under_another_method(auth)

    await _sign_in_up(auth)

    auth.log.warning.assert_called_once()
    call = auth.log.warning.call_args
    assert call.kwargs["reason"] == reason
    assert call.kwargs["method"] == "social:github"
    assert call.kwargs["tenant_id"] == "public"
    assert call.kwargs["email_domain"] == "example.com"
    assert call.kwargs["email_ref"] == overrides.email_log_ref(EMAIL)
    assert EMAIL not in repr(call)


# ---------------------------------------------------------------------------
# Where the flag comes from. The recipe above trusts `is_verified`, so these
# tests hold the provider side: a missing or false claim never reads as true.
# ---------------------------------------------------------------------------


def _user_info_from_claims(claims: dict):
    config = ProviderConfigForClient(
        client_id="client",
        user_info_map=UserInfoMap(
            from_id_token_payload=UserFields(
                user_id="sub", email="email", email_verified="email_verified"
            ),
            from_user_info_api=UserFields(
                user_id="sub", email="email", email_verified="email_verified"
            ),
        ),
    )
    return get_supertokens_user_info_result_from_raw_user_info(
        config, RawUserInfoFromProvider(claims, {})
    )


@pytest.mark.parametrize(
    "claims, expected",
    [
        ({}, False),
        ({"email_verified": False}, False),
        ({"email_verified": "false"}, False),
        ({"email_verified": None}, False),
        ({"email_verified": True}, True),
    ],
)
def test_id_token_claim_gives_the_flag(claims, expected):
    info = _user_info_from_claims({"sub": SUBJECT, "email": EMAIL, **claims})

    assert info.email is not None
    assert info.email.is_verified is expected


@pytest.mark.asyncio
@pytest.mark.parametrize("verified", [False, True])
async def test_github_flag_is_the_one_of_the_primary_address(monkeypatch, verified):
    async def fake_get(url, headers=None, query_params=None):
        if url.endswith("/user/emails"):
            return [
                {"email": "other@example.com", "primary": False, "verified": True},
                {"email": EMAIL, "primary": True, "verified": verified},
            ]
        return {"id": 7}

    monkeypatch.setattr(github_provider, "do_get_request", fake_get)
    provider = github_provider.Github(
        ProviderInput(
            config=ProviderConfig(
                third_party_id="github",
                clients=[ProviderClientConfig(client_id="id", client_secret="secret")],
            )
        )
    )

    info = await provider.get_user_info({"access_token": "token"}, {})

    assert info.email is not None
    assert info.email.id == EMAIL
    assert info.email.is_verified is verified


def test_setup_asks_for_no_account_linking_and_no_email_verification():
    # A check of the setup text only. The SDK links no accounts by default and has no
    # verified state of its own without the e-mail verification recipe. If the setup
    # asked for either, the SDK could answer, or raise the flag, before the recipe
    # function runs, and the answer could then depend on the account.
    source = inspect.getsource(supertokens_config)

    assert "accountlinking" not in source
    assert "emailverification" not in source
