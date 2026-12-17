"""Regression tests requiring proof of email before linking logins or auto-joining."""

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from supertokens_python.recipe.emailpassword.interfaces import (
    EmailAlreadyExistsError,
    SignInOkResult as EmailPasswordSignInOkResult,
    SignUpOkResult as EmailPasswordSignUpOkResult,
)
from supertokens_python.recipe.emailpassword.types import FormField
from supertokens_python.recipe.passwordless.interfaces import ConsumeCodeOkResult
from supertokens_python.recipe.thirdparty.interfaces import (
    SignInUpNotAllowed,
    SignInUpOkResult,
)
from supertokens_python.types import RecipeUserId

from oss.src.core.auth import service as auth_service_module
from oss.src.core.auth.supertokens import overrides
from oss.src.services import commoners


def _request():
    return SimpleNamespace(get_header=lambda _name: None)


def _api_options():
    return SimpleNamespace(request=_request())


def _record_refusal_logs(monkeypatch):
    """The fields of each warning line of the overrides, with a fixed crypt key."""
    monkeypatch.setattr(overrides.env.agenta, "crypt_key", "test-crypt-key")
    warnings = []

    class _Log:
        def warning(self, _message, *_args, **fields):
            warnings.append(fields)

        def __getattr__(self, _level):
            return lambda *_args, **_kwargs: None

    monkeypatch.setattr(overrides, "log", _Log())
    return warnings


def _assert_one_hashed_refusal(warnings, email):
    [fields] = warnings
    assert fields["email_ref"] == overrides.email_log_ref(email)
    assert email not in repr(fields)


def _st_login_method(
    *,
    recipe_id: str,
    email: str,
    verified: bool = False,
    third_party_id: str | None = None,
    third_party_user_id: str | None = None,
):
    third_party = (
        SimpleNamespace(id=third_party_id, user_id=third_party_user_id)
        if third_party_id is not None
        else None
    )
    return SimpleNamespace(
        recipe_id=recipe_id,
        email=email,
        verified=verified,
        third_party=third_party,
        recipe_user_id=RecipeUserId(f"ruid-{recipe_id}"),
    )


def _st_user(uid: str, email: str, login_methods: list):
    return SimpleNamespace(
        id=uid,
        emails=[email],
        login_methods=login_methods,
    )


def _ep_api_impl():
    og_sign_up_post = AsyncMock(return_value=SimpleNamespace(status="OK"))
    og_sign_in_post = AsyncMock(return_value=SimpleNamespace(status="OK"))
    impl = SimpleNamespace(
        sign_up_post=og_sign_up_post,
        sign_in_post=og_sign_in_post,
        generate_password_reset_token_post=AsyncMock(),
    )
    overrides.override_emailpassword_apis(impl)
    return impl, og_sign_up_post, og_sign_in_post


def _ep_recipe_impl(*, st_uid: str = "st-new-uid", email: str = "user@example.com"):
    st_user = _st_user(
        st_uid,
        email,
        [_st_login_method(recipe_id="emailpassword", email=email, verified=False)],
    )
    ok_signup = EmailPasswordSignUpOkResult(
        user=st_user,
        recipe_user_id=RecipeUserId(st_uid),
    )
    ok_signin = EmailPasswordSignInOkResult(
        user=st_user,
        recipe_user_id=RecipeUserId(st_uid),
    )
    og_sign_up = AsyncMock(return_value=ok_signup)
    og_sign_in = AsyncMock(return_value=ok_signin)
    impl = SimpleNamespace(
        sign_up=og_sign_up,
        sign_in=og_sign_in,
        consume_password_reset_token=AsyncMock(),
    )
    overrides.override_emailpassword_functions(impl)
    return impl, og_sign_up, og_sign_in


def _tp_recipe_impl(
    *,
    st_uid: str = "st-tp-uid",
    email: str = "user@example.com",
    third_party_id: str = "google",
    third_party_user_id: str = "tp-sub-1",
    is_verified: bool = True,
):
    st_user = _st_user(
        st_uid,
        email,
        [
            _st_login_method(
                recipe_id="thirdparty",
                email=email,
                verified=is_verified,
                third_party_id=third_party_id,
                third_party_user_id=third_party_user_id,
            )
        ],
    )
    ok_result = SignInUpOkResult(
        user=st_user,
        recipe_user_id=RecipeUserId(st_uid),
        created_new_recipe_user=True,
        oauth_tokens={},
        raw_user_info_from_provider={},
    )
    og_sign_in_up = AsyncMock(return_value=ok_result)
    impl = SimpleNamespace(
        sign_in_up=og_sign_in_up,
        get_provider=AsyncMock(return_value=None),
    )
    overrides.override_thirdparty_functions(impl)
    return impl, og_sign_in_up


def _patch_common_auth_guards(monkeypatch):
    monkeypatch.setattr(
        overrides, "enforce_auth_code_rate_limit", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        overrides, "verify_turnstile_or_raise", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        overrides,
        "ensure_auth_info_not_blocked",
        AsyncMock(side_effect=lambda info: info),
    )
    monkeypatch.setattr(
        overrides, "is_auth_info_blocked", AsyncMock(return_value=False)
    )


# ---------------------------------------------------------------------------
# (a) Password sign-up onto existing user without password login is refused
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_recipe_signup_refuses_existing_oauth_user_without_session(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    warnings = _record_refusal_logs(monkeypatch)
    owner_email = "owner@example.com"
    impl, og_sign_up, _ = _ep_recipe_impl(email=owner_email)
    existing_st_user = _st_user(
        "st-oauth-1",
        owner_email,
        [
            _st_login_method(
                recipe_id="thirdparty",
                email=owner_email,
                verified=True,
                third_party_id="google",
                third_party_user_id="g-1",
            )
        ],
    )
    existing_agenta_user = SimpleNamespace(id=uuid4(), email=owner_email)

    monkeypatch.setattr(
        overrides,
        "list_users_by_account_info",
        AsyncMock(return_value=[existing_st_user]),
    )
    monkeypatch.setattr(
        overrides,
        "get_user_with_email",
        AsyncMock(return_value=existing_agenta_user),
    )

    result = await impl.sign_up(
        email=owner_email,
        password="OtherPass123!",
        tenant_id="public",
        session=None,
        should_try_linking_with_session_user=None,
        user_context={},
    )

    assert isinstance(result, EmailAlreadyExistsError)
    og_sign_up.assert_not_awaited()
    _assert_one_hashed_refusal(warnings, owner_email)


@pytest.mark.asyncio
async def test_recipe_signup_refuses_existing_user_with_other_users_session(
    monkeypatch,
):
    _patch_common_auth_guards(monkeypatch)
    owner_email = "owner@example.com"
    impl, og_sign_up, _ = _ep_recipe_impl(email=owner_email)
    other_email = "other@example.com"
    existing_agenta_user = SimpleNamespace(id=uuid4(), email=owner_email)
    other_st_user = _st_user(
        "st-other",
        other_email,
        [_st_login_method(recipe_id="thirdparty", email=other_email, verified=True)],
    )
    other_session = SimpleNamespace(get_user_id=lambda: "st-other")

    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        overrides,
        "get_user_with_email",
        AsyncMock(
            side_effect=lambda email: (
                existing_agenta_user if email == owner_email else None
            )
        ),
    )
    monkeypatch.setattr(
        overrides,
        "get_user_from_supertokens",
        AsyncMock(return_value=other_st_user),
    )

    result = await impl.sign_up(
        email=owner_email,
        password="OtherPass123!",
        tenant_id="public",
        session=other_session,
        should_try_linking_with_session_user=None,
        user_context={},
    )

    assert isinstance(result, EmailAlreadyExistsError)
    og_sign_up.assert_not_awaited()


@pytest.mark.asyncio
async def test_recipe_signup_refuses_existing_user_and_attaches_no_identity(
    monkeypatch,
):
    _patch_common_auth_guards(monkeypatch)
    owner_email = "owner@example.com"
    impl, og_sign_up, _ = _ep_recipe_impl(email=owner_email)
    existing_agenta_user = SimpleNamespace(id=uuid4(), email=owner_email)

    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        overrides,
        "get_user_with_email",
        AsyncMock(return_value=existing_agenta_user),
    )
    create_identity = AsyncMock()
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        SimpleNamespace(
            get_by_method_subject=AsyncMock(return_value=None),
            create=create_identity,
            list_by_user=AsyncMock(return_value=[]),
        ),
    )
    enforce_policies = AsyncMock()
    monkeypatch.setattr(
        overrides.auth_service, "enforce_domain_policies", enforce_policies
    )

    result = await impl.sign_up(
        email=owner_email,
        password="OtherPass123!",
        tenant_id="public",
        session=None,
        should_try_linking_with_session_user=None,
        user_context={},
    )

    assert isinstance(result, EmailAlreadyExistsError)
    og_sign_up.assert_not_awaited()
    create_identity.assert_not_awaited()
    enforce_policies.assert_not_awaited()


@pytest.mark.asyncio
async def test_recipe_signup_allows_admin_managed_existing_user(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    email = "admin-user@example.com"
    impl, og_sign_up, _ = _ep_recipe_impl(email=email)
    existing_agenta_user = SimpleNamespace(id=uuid4(), email=email)

    monkeypatch.setattr(
        overrides,
        "get_user_with_email",
        AsyncMock(return_value=existing_agenta_user),
    )
    create_identity = AsyncMock()
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        SimpleNamespace(
            get_by_method_subject=AsyncMock(return_value=None),
            create=create_identity,
            list_by_user=AsyncMock(
                return_value=[SimpleNamespace(method="email:password")]
            ),
        ),
    )
    enforce_policies = AsyncMock()
    monkeypatch.setattr(
        overrides.auth_service, "enforce_domain_policies", enforce_policies
    )

    result = await impl.sign_up(
        email=email,
        password="AdminSetPass123!",
        tenant_id="public",
        session=None,
        should_try_linking_with_session_user=None,
        user_context={"admin_managed": True},
    )

    assert isinstance(result, EmailPasswordSignUpOkResult)
    og_sign_up.assert_awaited_once()
    create_identity.assert_awaited_once()
    enforce_policies.assert_not_awaited()


# ---------------------------------------------------------------------------
# (b) A new email still signs up
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_signup_post_passes_new_email_to_recipe(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    impl, og_sign_up_post, _ = _ep_api_impl()

    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(overrides, "get_user_with_email", AsyncMock(return_value=None))

    result = await impl.sign_up_post(
        form_fields=[
            FormField(id="email", value="newuser@example.com"),
            FormField(id="password", value="StrongPass123!"),
        ],
        tenant_id="public",
        session=None,
        should_try_linking_with_session_user=None,
        api_options=_api_options(),
        user_context={},
    )

    assert not isinstance(result, EmailAlreadyExistsError)
    og_sign_up_post.assert_awaited_once()


@pytest.mark.asyncio
async def test_recipe_signup_allows_new_email_and_skips_auto_join(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    email = "brandnew@companycorp.com"
    impl, og_sign_up, _ = _ep_recipe_impl(email=email)
    created_user = SimpleNamespace(id=uuid4(), email=email)

    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[])
    )
    # None before account creation, created_user afterwards.
    monkeypatch.setattr(
        overrides,
        "get_user_with_email",
        AsyncMock(side_effect=[None, None, created_user]),
    )
    create_accounts_mock = AsyncMock(return_value=created_user)
    monkeypatch.setattr(overrides, "create_accounts", create_accounts_mock)
    monkeypatch.setattr(overrides, "_load_posthog", AsyncMock(return_value=None))
    create_identity = AsyncMock()
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        SimpleNamespace(
            get_by_method_subject=AsyncMock(return_value=None),
            create=create_identity,
            list_by_user=AsyncMock(
                return_value=[SimpleNamespace(method="email:password")]
            ),
        ),
    )
    enforce_policies = AsyncMock()
    monkeypatch.setattr(
        overrides.auth_service, "enforce_domain_policies", enforce_policies
    )

    user_context = {}
    result = await impl.sign_up(
        email=email,
        password="StrongPass123!",
        tenant_id="public",
        session=None,
        should_try_linking_with_session_user=None,
        user_context=user_context,
    )

    assert isinstance(result, EmailPasswordSignUpOkResult)
    assert user_context["is_new_user"] is True
    og_sign_up.assert_awaited_once()
    create_accounts_mock.assert_awaited_once_with(
        {"uid": "st-new-uid", "email": email},
        allow_existing=False,
        email_verified=False,
        create_personal_organization=True,
    )
    create_identity.assert_awaited_once()
    enforce_policies.assert_not_awaited()


# ---------------------------------------------------------------------------
# (c) Third-party sign-in with is_verified=False onto existing user is refused
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_thirdparty_unverified_refused_for_existing_user(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    warnings = _record_refusal_logs(monkeypatch)
    owner_email = "owner@example.com"
    impl, og_sign_in_up = _tp_recipe_impl(email=owner_email, is_verified=False)
    existing_user = SimpleNamespace(id=uuid4(), email=owner_email)

    monkeypatch.setattr(
        overrides, "get_user_with_email", AsyncMock(return_value=existing_user)
    )
    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[])
    )
    create_identity = AsyncMock()
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        SimpleNamespace(
            get_by_method_subject=AsyncMock(return_value=None),
            create=create_identity,
            list_by_user=AsyncMock(return_value=[]),
        ),
    )
    enforce_policies = AsyncMock()
    monkeypatch.setattr(
        overrides.auth_service, "enforce_domain_policies", enforce_policies
    )

    result = await impl.sign_in_up(
        third_party_id="github",
        third_party_user_id="other-gh-sub",
        email=owner_email,
        is_verified=False,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context={},
    )

    assert isinstance(result, SignInUpNotAllowed)
    og_sign_in_up.assert_not_awaited()
    create_identity.assert_not_awaited()
    enforce_policies.assert_not_awaited()
    _assert_one_hashed_refusal(warnings, owner_email)


# ---------------------------------------------------------------------------
# (d) Verified OIDC onto an unverified password-only account is refused
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_thirdparty_verified_refuses_link_onto_unverified_password_only_user(
    monkeypatch,
):
    _patch_common_auth_guards(monkeypatch)
    warnings = _record_refusal_logs(monkeypatch)
    email = "owner@company.com"
    impl, og_sign_in_up = _tp_recipe_impl(
        email=email,
        third_party_id="google",
        third_party_user_id="google-owner-sub",
        is_verified=True,
    )
    password_only_agenta_user = SimpleNamespace(id=uuid4(), email=email)
    password_only_st_user = _st_user(
        "st-password-only",
        email,
        [_st_login_method(recipe_id="emailpassword", email=email, verified=False)],
    )

    monkeypatch.setattr(
        overrides,
        "get_user_with_email",
        AsyncMock(return_value=password_only_agenta_user),
    )
    monkeypatch.setattr(
        overrides,
        "list_users_by_account_info",
        AsyncMock(return_value=[password_only_st_user]),
    )
    create_identity = AsyncMock()
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        SimpleNamespace(
            get_by_method_subject=AsyncMock(return_value=None),
            create=create_identity,
            list_by_user=AsyncMock(
                return_value=[SimpleNamespace(method="email:password")]
            ),
        ),
    )
    enforce_policies = AsyncMock()
    monkeypatch.setattr(
        overrides.auth_service, "enforce_domain_policies", enforce_policies
    )

    result = await impl.sign_in_up(
        third_party_id="google",
        third_party_user_id="google-owner-sub",
        email=email,
        is_verified=True,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context={},
    )

    assert isinstance(result, SignInUpNotAllowed)
    og_sign_in_up.assert_not_awaited()
    create_identity.assert_not_awaited()
    enforce_policies.assert_not_awaited()
    _assert_one_hashed_refusal(warnings, email)


@pytest.mark.asyncio
async def test_thirdparty_verified_allows_linking_existing_otp_user(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    email = "cloud-user@company.com"
    impl, og_sign_in_up = _tp_recipe_impl(
        email=email,
        third_party_id="google",
        third_party_user_id="google-cloud-sub",
        is_verified=True,
    )
    existing_agenta_user = SimpleNamespace(id=uuid4(), email=email)
    existing_otp_st_user = _st_user(
        "st-otp-1",
        email,
        [_st_login_method(recipe_id="passwordless", email=email, verified=True)],
    )

    monkeypatch.setattr(
        overrides,
        "get_user_with_email",
        AsyncMock(return_value=existing_agenta_user),
    )
    monkeypatch.setattr(
        overrides,
        "list_users_by_account_info",
        AsyncMock(return_value=[existing_otp_st_user]),
    )
    create_identity = AsyncMock()
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        SimpleNamespace(
            get_by_method_subject=AsyncMock(return_value=None),
            create=create_identity,
            list_by_user=AsyncMock(
                return_value=[
                    SimpleNamespace(method="email:otp"),
                    SimpleNamespace(method="social:google"),
                ]
            ),
        ),
    )
    enforce_policies = AsyncMock()
    monkeypatch.setattr(
        overrides.auth_service, "enforce_domain_policies", enforce_policies
    )

    result = await impl.sign_in_up(
        third_party_id="google",
        third_party_user_id="google-cloud-sub",
        email=email,
        is_verified=True,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context={},
    )

    assert isinstance(result, SignInUpOkResult)
    og_sign_in_up.assert_awaited_once()
    create_identity.assert_awaited_once()
    enforce_policies.assert_awaited_once_with(
        email=email,
        user_id=existing_agenta_user.id,
    )


# ---------------------------------------------------------------------------
# (e) Domain auto-join is skipped for unverified emails
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_emailpassword_sign_in_skips_domain_auto_join_when_unverified(
    monkeypatch,
):
    _patch_common_auth_guards(monkeypatch)
    email = "unverified@companycorp.com"
    impl, _, og_sign_in = _ep_recipe_impl(email=email)
    existing_user = SimpleNamespace(id=uuid4(), email=email)

    monkeypatch.setattr(
        overrides, "get_user_with_email", AsyncMock(return_value=existing_user)
    )
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        SimpleNamespace(
            get_by_method_subject=AsyncMock(
                return_value=SimpleNamespace(method="email:password")
            ),
            create=AsyncMock(),
            list_by_user=AsyncMock(
                return_value=[SimpleNamespace(method="email:password")]
            ),
        ),
    )
    enforce_policies = AsyncMock()
    monkeypatch.setattr(
        overrides.auth_service, "enforce_domain_policies", enforce_policies
    )

    result = await impl.sign_in(
        email=email,
        password="Password123!",
        tenant_id="public",
        session=None,
        should_try_linking_with_session_user=None,
        user_context={},
    )

    assert isinstance(result, EmailPasswordSignInOkResult)
    og_sign_in.assert_awaited_once()
    enforce_policies.assert_not_awaited()


@pytest.mark.asyncio
async def test_create_accounts_skips_domain_auto_join_when_unverified(monkeypatch):
    user = SimpleNamespace(id=uuid4(), email="unverified@companycorp.com")
    monkeypatch.setattr(commoners, "acquire_lock", AsyncMock(return_value="lock"))
    monkeypatch.setattr(commoners, "release_lock", AsyncMock(return_value=True))
    monkeypatch.setattr(
        commoners.db_manager, "get_user_with_email", AsyncMock(return_value=user)
    )
    monkeypatch.setattr(
        commoners.db_manager, "get_user_organizations", AsyncMock(return_value=["org1"])
    )
    enforce_policies = AsyncMock()
    monkeypatch.setattr(
        auth_service_module.AuthService, "enforce_domain_policies", enforce_policies
    )
    monkeypatch.setattr(
        "oss.src.utils.emailing.add_contact", AsyncMock(return_value=None)
    )

    await commoners.create_accounts(
        {"uid": "uid-1", "email": user.email}, email_verified=False
    )

    enforce_policies.assert_not_awaited()


@pytest.mark.asyncio
async def test_passwordless_consume_code_runs_domain_auto_join(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    email = "verified-otp@company.com"
    user = SimpleNamespace(id=uuid4(), email=email)
    st_user = _st_user(
        "st-otp-1",
        email,
        [_st_login_method(recipe_id="passwordless", email=email, verified=True)],
    )
    ok_consume = ConsumeCodeOkResult(
        created_new_recipe_user=False,
        user=st_user,
        recipe_user_id=RecipeUserId("st-otp-1"),
        consumed_device=SimpleNamespace(
            pre_auth_session_id="pre",
            failed_code_input_attempt_count=0,
            email=email,
            phone_number=None,
        ),
    )
    impl = SimpleNamespace(
        create_code=AsyncMock(),
        consume_code=AsyncMock(return_value=ok_consume),
    )
    overrides.override_passwordless_functions(impl)

    monkeypatch.setattr(overrides, "get_user_with_email", AsyncMock(return_value=user))
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        SimpleNamespace(
            get_by_method_subject=AsyncMock(
                return_value=SimpleNamespace(method="email:otp")
            ),
            create=AsyncMock(),
            list_by_user=AsyncMock(return_value=[SimpleNamespace(method="email:otp")]),
        ),
    )
    enforce_policies = AsyncMock()
    monkeypatch.setattr(
        overrides.auth_service, "enforce_domain_policies", enforce_policies
    )

    result = await impl.consume_code(
        pre_auth_session_id="pre",
        user_input_code="123456",
        device_id="dev",
        link_code=None,
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context={},
    )

    assert isinstance(result, ConsumeCodeOkResult)
    enforce_policies.assert_awaited_once_with(
        email=email,
        user_id=user.id,
    )


@pytest.mark.asyncio
async def test_recipe_signup_cleans_up_st_user_on_race_with_existing_agenta_user(
    monkeypatch,
):
    _patch_common_auth_guards(monkeypatch)
    email = "race@example.com"
    impl, og_sign_up, _ = _ep_recipe_impl(st_uid="st-race-uid", email=email)

    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[])
    )
    # The pre-checks see no user. A concurrent sign-up creates it before
    # create_accounts takes its lock, so create_accounts refuses.
    monkeypatch.setattr(overrides, "get_user_with_email", AsyncMock(return_value=None))
    monkeypatch.setattr(
        overrides,
        "create_accounts",
        AsyncMock(side_effect=commoners.AccountAlreadyExistsError()),
    )
    delete_st_user = AsyncMock()
    monkeypatch.setattr(overrides, "delete_supertokens_user", delete_st_user)
    create_identity = AsyncMock()
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        SimpleNamespace(
            get_by_method_subject=AsyncMock(return_value=None),
            create=create_identity,
            list_by_user=AsyncMock(return_value=[]),
        ),
    )

    result = await impl.sign_up(
        email=email,
        password="RacePass123!",
        tenant_id="public",
        session=None,
        should_try_linking_with_session_user=None,
        user_context={},
    )

    assert isinstance(result, EmailAlreadyExistsError)
    og_sign_up.assert_awaited_once()
    delete_st_user.assert_awaited_once_with(
        "st-race-uid", remove_all_linked_accounts=False
    )
    create_identity.assert_not_awaited()


@pytest.mark.asyncio
async def test_recipe_signup_allows_oauth_user_linking_from_same_session(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    email = "oauth-link@example.com"
    impl, og_sign_up, _ = _ep_recipe_impl(st_uid="st-ep-linked", email=email)
    existing_agenta_user = SimpleNamespace(id=uuid4(), email=email)
    oauth_st_user = _st_user(
        "st-oauth-1",
        email,
        [_st_login_method(recipe_id="thirdparty", email=email, verified=True)],
    )
    owner_session = SimpleNamespace(
        get_user_id=lambda: "st-oauth-1",
        get_access_token_payload=lambda: {"session_identities": ["social:google"]},
    )

    monkeypatch.setattr(
        overrides,
        "list_users_by_account_info",
        AsyncMock(return_value=[oauth_st_user]),
    )
    monkeypatch.setattr(
        overrides,
        "get_user_with_email",
        AsyncMock(return_value=existing_agenta_user),
    )
    monkeypatch.setattr(
        overrides,
        "get_user_from_supertokens",
        AsyncMock(return_value=oauth_st_user),
    )
    create_identity = AsyncMock()
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        SimpleNamespace(
            get_by_method_subject=AsyncMock(return_value=None),
            create=create_identity,
            list_by_user=AsyncMock(
                return_value=[
                    SimpleNamespace(method="social:google"),
                    SimpleNamespace(method="email:password"),
                ]
            ),
        ),
    )
    enforce_policies = AsyncMock()
    monkeypatch.setattr(
        overrides.auth_service, "enforce_domain_policies", enforce_policies
    )

    user_context = {}
    result = await impl.sign_up(
        email=email,
        password="NewPassword123!",
        tenant_id="public",
        session=owner_session,
        should_try_linking_with_session_user=None,
        user_context=user_context,
    )

    assert isinstance(result, EmailPasswordSignUpOkResult)
    assert user_context["is_new_user"] is False
    og_sign_up.assert_awaited_once()
    create_identity.assert_awaited_once()
    enforce_policies.assert_not_awaited()


@pytest.mark.asyncio
async def test_thirdparty_unverified_new_user_skips_domain_auto_join(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    email = "new-unverified@companycorp.com"
    impl, og_sign_in_up = _tp_recipe_impl(
        email=email,
        third_party_id="github",
        third_party_user_id="gh-new",
        is_verified=False,
    )
    created_user = SimpleNamespace(id=uuid4(), email=email)

    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        overrides,
        "get_user_with_email",
        AsyncMock(side_effect=[None, None, created_user]),
    )
    create_accounts_mock = AsyncMock(return_value=created_user)
    monkeypatch.setattr(overrides, "create_accounts", create_accounts_mock)
    monkeypatch.setattr(overrides, "_load_posthog", AsyncMock(return_value=None))
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        SimpleNamespace(
            get_by_method_subject=AsyncMock(return_value=None),
            create=AsyncMock(),
            list_by_user=AsyncMock(
                return_value=[SimpleNamespace(method="social:github")]
            ),
        ),
    )
    enforce_policies = AsyncMock()
    monkeypatch.setattr(
        overrides.auth_service, "enforce_domain_policies", enforce_policies
    )

    result = await impl.sign_in_up(
        third_party_id="github",
        third_party_user_id="gh-new",
        email=email,
        is_verified=False,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context={},
    )

    assert isinstance(result, SignInUpOkResult)
    og_sign_in_up.assert_awaited_once()
    create_accounts_mock.assert_awaited_once_with(
        {"uid": "st-tp-uid", "email": email},
        allow_existing=False,
        email_verified=False,
        create_personal_organization=True,
    )
    enforce_policies.assert_not_awaited()


@pytest.mark.asyncio
async def test_enforce_domain_policies_allows_auto_join_for_verified_email(monkeypatch):
    org_id = uuid4()
    user_id = uuid4()
    set_member_role = AsyncMock(return_value=True)
    monkeypatch.setattr(
        auth_service_module,
        "get_memberships_service",
        lambda: SimpleNamespace(set_member_role=set_member_role),
    )
    monkeypatch.setattr(
        auth_service_module,
        "get_access_service",
        lambda: SimpleNamespace(
            offered_roles=AsyncMock(return_value=SimpleNamespace(floor_role="member"))
        ),
    )
    monkeypatch.setattr(
        auth_service_module.db_manager,
        "get_user_organizations",
        AsyncMock(return_value=[]),
    )

    auth = auth_service_module.AuthService.__new__(auth_service_module.AuthService)
    auth.domains_dao = SimpleNamespace(
        get_verified_by_slug=AsyncMock(
            return_value=SimpleNamespace(slug="corp.com", organization_id=org_id)
        )
    )
    auth._get_organization_flags = AsyncMock(return_value={"auto_join": True})

    await auth.enforce_domain_policies(
        email="verified@corp.com",
        user_id=user_id,
    )

    set_member_role.assert_awaited_once_with(
        organization_id=org_id,
        user_id=user_id,
        role="member",
        join_all_projects=True,
        must_be_absent=True,
        actor_user_id=user_id,
    )


@pytest.mark.asyncio
async def test_recipe_signup_refuses_existing_emailpassword_user(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    email = "existing-pw@example.com"
    impl, og_sign_up, _ = _ep_recipe_impl(email=email)
    existing_st_user = _st_user(
        "st-pw-1",
        email,
        [_st_login_method(recipe_id="emailpassword", email=email, verified=False)],
    )
    existing_agenta_user = SimpleNamespace(id=uuid4(), email=email)

    monkeypatch.setattr(
        overrides,
        "list_users_by_account_info",
        AsyncMock(return_value=[existing_st_user]),
    )
    monkeypatch.setattr(
        overrides,
        "get_user_with_email",
        AsyncMock(return_value=existing_agenta_user),
    )

    result = await impl.sign_up(
        email=email,
        password="SomePass123!",
        tenant_id="public",
        session=None,
        should_try_linking_with_session_user=None,
        user_context={},
    )

    assert isinstance(result, EmailAlreadyExistsError)
    og_sign_up.assert_not_awaited()


@pytest.mark.asyncio
async def test_thirdparty_unverified_refused_when_other_st_login_exists(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    email = "owner@example.com"
    impl, og_sign_in_up = _tp_recipe_impl(
        email=email,
        third_party_id="github",
        third_party_user_id="other-gh",
        is_verified=False,
    )
    existing_agenta_user = SimpleNamespace(id=uuid4(), email=email)
    google_st_user = _st_user(
        "st-google",
        email,
        [
            _st_login_method(
                recipe_id="thirdparty",
                email=email,
                verified=True,
                third_party_id="google",
                third_party_user_id="owner-google",
            )
        ],
    )
    unlinked_gh_st_user = _st_user(
        "st-gh-unlinked",
        email,
        [
            _st_login_method(
                recipe_id="thirdparty",
                email=email,
                verified=False,
                third_party_id="github",
                third_party_user_id="other-gh",
            )
        ],
    )

    monkeypatch.setattr(
        overrides, "get_user_with_email", AsyncMock(return_value=existing_agenta_user)
    )
    monkeypatch.setattr(
        overrides,
        "list_users_by_account_info",
        AsyncMock(return_value=[google_st_user, unlinked_gh_st_user]),
    )
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        SimpleNamespace(
            get_by_method_subject=AsyncMock(return_value=None),
            create=AsyncMock(),
            list_by_user=AsyncMock(return_value=[]),
        ),
    )

    result = await impl.sign_in_up(
        third_party_id="github",
        third_party_user_id="other-gh",
        email=email,
        is_verified=False,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context={},
    )

    assert isinstance(result, SignInUpNotAllowed)
    og_sign_in_up.assert_not_awaited()


# ---------------------------------------------------------------------------
# (f) Normal users keep working
# ---------------------------------------------------------------------------


def _tp_identities(*, existing_identity=None, methods=("social:github",)):
    return SimpleNamespace(
        get_by_method_subject=AsyncMock(return_value=existing_identity),
        create=AsyncMock(),
        list_by_user=AsyncMock(
            return_value=[SimpleNamespace(method=m) for m in methods]
        ),
    )


@pytest.mark.asyncio
async def test_thirdparty_returning_user_with_unverified_email_signs_in(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    email = "returning@example.com"
    impl, og_sign_in_up = _tp_recipe_impl(
        email=email,
        third_party_id="github",
        third_party_user_id="gh-returning",
        is_verified=False,
    )
    user = SimpleNamespace(id=uuid4(), email=email)
    identity = SimpleNamespace(user_id=user.id, method="social:github")

    monkeypatch.setattr(overrides, "get_user_with_email", AsyncMock(return_value=user))
    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        overrides, "identities_dao", _tp_identities(existing_identity=identity)
    )
    enforce_policies = AsyncMock()
    monkeypatch.setattr(
        overrides.auth_service, "enforce_domain_policies", enforce_policies
    )

    result = await impl.sign_in_up(
        third_party_id="github",
        third_party_user_id="gh-returning",
        email=email,
        is_verified=False,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context={},
    )

    assert isinstance(result, SignInUpOkResult)
    og_sign_in_up.assert_awaited_once()
    enforce_policies.assert_not_awaited()


@pytest.mark.asyncio
async def test_org_sso_without_email_verified_claim_links_existing_member(
    monkeypatch,
):
    _patch_common_auth_guards(monkeypatch)
    email = "member@corp.com"
    third_party_id = "sso:corp:entra"
    impl, og_sign_in_up = _tp_recipe_impl(
        email=email,
        third_party_id=third_party_id,
        third_party_user_id="entra-sub",
        is_verified=False,
    )
    user = SimpleNamespace(id=uuid4(), email=email)
    otp_st_user = _st_user(
        "st-otp-member",
        email,
        [_st_login_method(recipe_id="passwordless", email=email, verified=True)],
    )

    monkeypatch.setattr(
        overrides.auth_service, "is_sso_email_allowed", AsyncMock(return_value=True)
    )
    monkeypatch.setattr(overrides, "get_user_with_email", AsyncMock(return_value=user))
    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[otp_st_user])
    )
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        _tp_identities(methods=("email:otp", third_party_id)),
    )
    enforce_policies = AsyncMock()
    monkeypatch.setattr(
        overrides.auth_service, "enforce_domain_policies", enforce_policies
    )

    result = await impl.sign_in_up(
        third_party_id=third_party_id,
        third_party_user_id="entra-sub",
        email=email,
        is_verified=False,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context={},
    )

    assert isinstance(result, SignInUpOkResult)
    og_sign_in_up.assert_awaited_once()
    enforce_policies.assert_awaited_once_with(email=email, user_id=user.id)


@pytest.mark.asyncio
async def test_thirdparty_links_password_user_signed_in_in_the_browser(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    email = "pw-owner@company.com"
    impl, og_sign_in_up = _tp_recipe_impl(
        email=email,
        third_party_id="google",
        third_party_user_id="google-pw-owner",
        is_verified=True,
    )
    user = SimpleNamespace(id=uuid4(), email=email)
    pw_st_user = _st_user(
        "st-pw-owner",
        email,
        [_st_login_method(recipe_id="emailpassword", email=email, verified=False)],
    )
    browser_session = SimpleNamespace(
        get_user_id=lambda: "st-pw-owner",
        get_access_token_payload=lambda: {"session_identities": ["email:password"]},
    )

    monkeypatch.setattr(overrides, "get_user_with_email", AsyncMock(return_value=user))
    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[pw_st_user])
    )
    monkeypatch.setattr(
        overrides, "get_user_from_supertokens", AsyncMock(return_value=pw_st_user)
    )
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        _tp_identities(methods=("email:password", "social:google")),
    )
    monkeypatch.setattr(overrides.auth_service, "enforce_domain_policies", AsyncMock())

    result = await impl.sign_in_up(
        third_party_id="google",
        third_party_user_id="google-pw-owner",
        email=email,
        is_verified=True,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=False,
        tenant_id="public",
        user_context={overrides._SIGNED_IN_SESSION_KEY: browser_session},
    )

    assert isinstance(result, SignInUpOkResult)
    og_sign_in_up.assert_awaited_once()


@pytest.mark.asyncio
async def test_thirdparty_api_loads_browser_session_for_the_recipe(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    browser_session = SimpleNamespace(get_user_id=lambda: "st-1")
    monkeypatch.setattr(
        overrides, "get_session", AsyncMock(return_value=browser_session)
    )
    og_sign_in_up_post = AsyncMock(return_value=SimpleNamespace(status="OK"))
    impl = SimpleNamespace(sign_in_up_post=og_sign_in_up_post)
    overrides.override_thirdparty_apis(impl)

    user_context = {}
    await impl.sign_in_up_post(
        provider=SimpleNamespace(id="google"),
        tenant_id="public",
        api_options=_api_options(),
        user_context=user_context,
    )

    assert user_context[overrides._SIGNED_IN_SESSION_KEY] is browser_session
    og_sign_in_up_post.assert_awaited_once()
    # The loaded session is not handed to SuperTokens account linking.
    assert og_sign_in_up_post.await_args.args[3] is None


# ---------------------------------------------------------------------------
# (g) create_accounts refuses an existing user under its lock
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_create_accounts_refuses_existing_user_under_lock(monkeypatch):
    user = SimpleNamespace(id=uuid4(), uid="st-other", email="taken@example.com")
    release = AsyncMock(return_value=True)
    monkeypatch.setattr(commoners, "acquire_lock", AsyncMock(return_value="lock"))
    monkeypatch.setattr(commoners, "release_lock", release)
    monkeypatch.setattr(
        commoners.db_manager, "get_user_with_email", AsyncMock(return_value=user)
    )
    create_user = AsyncMock()
    monkeypatch.setattr(commoners, "create_new_user", create_user)

    with pytest.raises(commoners.AccountAlreadyExistsError):
        await commoners.create_accounts(
            {"uid": "uid-new", "email": user.email}, allow_existing=False
        )

    create_user.assert_not_awaited()
    release.assert_awaited_once()


@pytest.mark.asyncio
async def test_create_accounts_refuses_while_another_creation_holds_the_lock(
    monkeypatch,
):
    monkeypatch.setattr(commoners, "acquire_lock", AsyncMock(return_value=None))
    monkeypatch.setattr(commoners.asyncio, "sleep", AsyncMock())
    monkeypatch.setattr(
        commoners.db_manager, "get_user_with_email", AsyncMock(return_value=None)
    )

    with pytest.raises(commoners.AccountAlreadyExistsError):
        await commoners.create_accounts(
            {"uid": "uid-new", "email": "busy@example.com"}, allow_existing=False
        )


@pytest.mark.asyncio
async def test_create_accounts_reuses_user_created_for_the_same_login(monkeypatch):
    # Two parallel requests of one sign-in share one SuperTokens login (uid).
    user = SimpleNamespace(id=uuid4(), uid="st-same", email="same@example.com")
    monkeypatch.setattr(commoners, "acquire_lock", AsyncMock(return_value="lock"))
    monkeypatch.setattr(commoners, "release_lock", AsyncMock(return_value=True))
    monkeypatch.setattr(
        commoners.db_manager, "get_user_with_email", AsyncMock(return_value=user)
    )
    monkeypatch.setattr(
        commoners.db_manager, "get_user_organizations", AsyncMock(return_value=["o"])
    )
    monkeypatch.setattr(
        "oss.src.utils.emailing.add_contact", AsyncMock(return_value=None)
    )

    result = await commoners.create_accounts(
        {"uid": "st-same", "email": user.email}, allow_existing=False
    )

    assert result is user


@pytest.mark.asyncio
async def test_refused_login_removal_retries_before_giving_up(monkeypatch):
    delete_st_user = AsyncMock(side_effect=[RuntimeError("core down"), None])
    monkeypatch.setattr(overrides, "delete_supertokens_user", delete_st_user)
    monkeypatch.setattr(overrides.asyncio, "sleep", AsyncMock())

    await overrides._remove_refused_login(RecipeUserId("st-refused"), "st-refused")

    assert delete_st_user.await_count == 2


@pytest.mark.asyncio
async def test_thirdparty_verified_refuses_account_created_after_the_checks(
    monkeypatch,
):
    _patch_common_auth_guards(monkeypatch)
    email = "new-verified@example.com"
    impl, og_sign_in_up = _tp_recipe_impl(
        st_uid="st-google-new", email=email, is_verified=True
    )

    monkeypatch.setattr(overrides, "get_user_with_email", AsyncMock(return_value=None))
    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[])
    )
    # A concurrent password sign-up creates the user before the lock.
    create_accounts_mock = AsyncMock(side_effect=commoners.AccountAlreadyExistsError())
    monkeypatch.setattr(overrides, "create_accounts", create_accounts_mock)
    delete_st_user = AsyncMock()
    monkeypatch.setattr(overrides, "delete_supertokens_user", delete_st_user)
    monkeypatch.setattr(overrides, "identities_dao", _tp_identities())

    result = await impl.sign_in_up(
        third_party_id="google",
        third_party_user_id="tp-sub-1",
        email=email,
        is_verified=True,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context={},
    )

    assert isinstance(result, SignInUpNotAllowed)
    assert create_accounts_mock.await_args.kwargs["allow_existing"] is False
    delete_st_user.assert_awaited_once_with(
        "st-google-new", remove_all_linked_accounts=False
    )


@pytest.mark.asyncio
async def test_thirdparty_verified_links_user_with_password_and_org_sso(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    email = "member@corp.com"
    impl, og_sign_in_up = _tp_recipe_impl(
        email=email, third_party_user_id="google-member", is_verified=True
    )
    user = SimpleNamespace(id=uuid4(), email=email)
    pw_and_sso_st_users = [
        _st_user(
            "st-pw",
            email,
            [_st_login_method(recipe_id="emailpassword", email=email)],
        ),
        _st_user(
            "st-sso",
            email,
            [
                _st_login_method(
                    recipe_id="thirdparty",
                    email=email,
                    verified=False,
                    third_party_id="sso:corp:entra",
                    third_party_user_id="entra-sub",
                )
            ],
        ),
    ]

    monkeypatch.setattr(overrides, "get_user_with_email", AsyncMock(return_value=user))
    monkeypatch.setattr(
        overrides,
        "list_users_by_account_info",
        AsyncMock(return_value=pw_and_sso_st_users),
    )
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        _tp_identities(methods=("email:password", "sso:corp:entra")),
    )
    monkeypatch.setattr(overrides.auth_service, "enforce_domain_policies", AsyncMock())

    result = await impl.sign_in_up(
        third_party_id="google",
        third_party_user_id="google-member",
        email=email,
        is_verified=True,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context={},
    )

    assert isinstance(result, SignInUpOkResult)
    og_sign_in_up.assert_awaited_once()


@pytest.mark.asyncio
async def test_create_accounts_waits_for_a_parallel_request_of_the_same_login(
    monkeypatch,
):
    # The parallel request holds the lock and has not written the row yet.
    user = SimpleNamespace(id=uuid4(), uid="st-same", email="wait@example.com")
    monkeypatch.setattr(commoners, "acquire_lock", AsyncMock(return_value=None))
    monkeypatch.setattr(commoners.asyncio, "sleep", AsyncMock())
    monkeypatch.setattr(
        commoners.db_manager,
        "get_user_with_email",
        AsyncMock(side_effect=[None, None, user]),
    )

    result = await commoners.create_accounts(
        {"uid": "st-same", "email": user.email}, allow_existing=False
    )

    assert result is user


@pytest.mark.asyncio
async def test_create_accounts_refuses_other_login_after_waiting(monkeypatch):
    other = SimpleNamespace(id=uuid4(), uid="st-owner", email="wait@example.com")
    monkeypatch.setattr(commoners, "acquire_lock", AsyncMock(return_value=None))
    monkeypatch.setattr(commoners.asyncio, "sleep", AsyncMock())
    monkeypatch.setattr(
        commoners.db_manager,
        "get_user_with_email",
        AsyncMock(side_effect=[None, other]),
    )

    with pytest.raises(commoners.AccountAlreadyExistsError):
        await commoners.create_accounts(
            {"uid": "st-new", "email": other.email}, allow_existing=False
        )


def test_unverified_password_check_ignores_logins_for_other_emails():
    email = "owner@company.com"
    st_user = SimpleNamespace(
        login_methods=[
            _st_login_method(recipe_id="emailpassword", email=email),
            _st_login_method(
                recipe_id="passwordless", email="other@company.com", verified=True
            ),
        ]
    )

    assert overrides._has_only_unverified_emailpassword([st_user], [], email)


@pytest.mark.asyncio
async def test_thirdparty_refuses_when_the_approved_account_changed(monkeypatch):
    _patch_common_auth_guards(monkeypatch)
    email = "changed@company.com"
    impl, og_sign_in_up = _tp_recipe_impl(
        st_uid="st-google-changed", email=email, is_verified=True
    )
    approved = SimpleNamespace(id=uuid4(), email=email)
    replacement = SimpleNamespace(id=uuid4(), email=email)
    otp_st_user = _st_user(
        "st-otp",
        email,
        [_st_login_method(recipe_id="passwordless", email=email, verified=True)],
    )

    # Checks see the approved account; after sign-in another row holds the email.
    monkeypatch.setattr(
        overrides,
        "get_user_with_email",
        AsyncMock(side_effect=[approved, approved, replacement]),
    )
    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[otp_st_user])
    )
    monkeypatch.setattr(
        overrides, "identities_dao", _tp_identities(methods=("email:otp",))
    )
    delete_st_user = AsyncMock()
    monkeypatch.setattr(overrides, "delete_supertokens_user", delete_st_user)

    result = await impl.sign_in_up(
        third_party_id="google",
        third_party_user_id="tp-sub-1",
        email=email,
        is_verified=True,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context={},
    )

    assert isinstance(result, SignInUpNotAllowed)
    delete_st_user.assert_awaited_once()


@pytest.mark.asyncio
async def test_create_accounts_refuses_parallel_insert_of_another_login(monkeypatch):
    other = SimpleNamespace(id=uuid4(), uid="st-other", email="insert@example.com")
    monkeypatch.setattr(commoners, "acquire_lock", AsyncMock(return_value="lock"))
    monkeypatch.setattr(commoners, "release_lock", AsyncMock(return_value=True))
    monkeypatch.setattr(
        commoners.db_manager, "get_user_with_email", AsyncMock(return_value=None)
    )
    # create_new_user returns the row a parallel insert wrote first.
    monkeypatch.setattr(commoners, "create_new_user", AsyncMock(return_value=other))
    delete = AsyncMock()
    monkeypatch.setattr(commoners, "delete_user", delete)

    with pytest.raises(commoners.AccountAlreadyExistsError):
        await commoners.create_accounts(
            {"uid": "st-new", "email": other.email}, allow_existing=False
        )

    delete.assert_not_awaited()


@pytest.mark.asyncio
async def test_create_accounts_takes_the_lock_when_the_holder_left_no_row(
    monkeypatch,
):
    created = SimpleNamespace(id=uuid4(), uid="st-new", email="free@example.com")
    monkeypatch.setattr(
        commoners, "acquire_lock", AsyncMock(side_effect=[None, "lock"])
    )
    monkeypatch.setattr(commoners, "release_lock", AsyncMock(return_value=True))
    monkeypatch.setattr(commoners.asyncio, "sleep", AsyncMock())
    monkeypatch.setattr(
        commoners.db_manager, "get_user_with_email", AsyncMock(return_value=None)
    )
    create_user = AsyncMock(return_value=created)
    monkeypatch.setattr(commoners, "create_new_user", create_user)
    monkeypatch.setattr(
        commoners.db_manager, "get_user_organizations", AsyncMock(return_value=["o"])
    )
    monkeypatch.setattr(
        "oss.src.utils.emailing.add_contact", AsyncMock(return_value=None)
    )

    result = await commoners.create_accounts(
        {"uid": "st-new", "email": created.email}, allow_existing=False
    )

    assert result is created
    create_user.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("existing", [True, False])
async def test_account_creation_logs_name_the_address_by_its_keyed_hash(
    monkeypatch, existing
):
    monkeypatch.setattr(overrides.env.agenta, "crypt_key", "test-crypt-key")
    monkeypatch.setattr(overrides.env.agenta.access, "signups_paused", False)
    email = "person@example.com"
    user = SimpleNamespace(id=uuid4(), email=email)
    lines = []

    class _Log:
        def __getattr__(self, _level):
            return lambda message, *_args, **fields: lines.append((message, fields))

    monkeypatch.setattr(overrides, "log", _Log())
    monkeypatch.setattr(
        overrides, "ensure_auth_info_not_blocked", AsyncMock(side_effect=lambda a: a)
    )
    monkeypatch.setattr(
        overrides,
        "get_user_with_email",
        AsyncMock(return_value=user if existing else None),
    )
    monkeypatch.setattr(overrides, "create_accounts", AsyncMock(return_value=user))
    monkeypatch.setattr(overrides, "_load_posthog", AsyncMock(return_value=None))

    assert await overrides._create_account(email, "uid-1", method="email:otp") is (
        not existing
    )

    # The start line, then the skip line or the done line.
    assert len(lines) == 2
    assert ("done" in lines[1][0]) is (not existing)
    for _message, fields in lines:
        assert fields["email_ref"] == overrides.email_log_ref(email)
        assert email not in repr(fields)
