"""Unit tests for email/password sign-in SuperTokens user lookup."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from oss.src.core.auth.supertokens import overrides
from supertokens_python.recipe.emailpassword.types import FormField
from supertokens_python.types import RecipeUserId


def _make_request() -> SimpleNamespace:
    return SimpleNamespace(
        get_header=lambda _name: None,
        client=SimpleNamespace(host="127.0.0.1"),
    )


def _make_api_options() -> SimpleNamespace:
    return SimpleNamespace(request=_make_request())


@pytest.mark.asyncio
async def test_sign_in_post_passes_user_uid_to_get_user_from_supertokens(monkeypatch):
    expected_result = SimpleNamespace(status="OK")
    og_sign_in_post = AsyncMock(return_value=expected_result)
    original = SimpleNamespace(
        sign_up_post=AsyncMock(),
        sign_in_post=og_sign_in_post,
        generate_password_reset_token_post=AsyncMock(),
    )
    api_interface = overrides.override_emailpassword_apis(original)

    db_user = SimpleNamespace(uid="st-user-123", email="alice@example.com")
    get_user_with_email = AsyncMock(return_value=db_user)
    login_method = SimpleNamespace(
        recipe_user_id=RecipeUserId("st-user-123"),
        recipe_id="emailpassword",
        email="alice@example.com",
    )
    get_user_from_supertokens = AsyncMock(
        return_value=SimpleNamespace(login_methods=[login_method])
    )

    monkeypatch.setattr(overrides, "get_user_with_email", get_user_with_email)
    monkeypatch.setattr(
        overrides, "get_user_from_supertokens", get_user_from_supertokens
    )
    monkeypatch.setattr(
        overrides, "ensure_auth_info_not_blocked", AsyncMock(side_effect=lambda x: x)
    )
    monkeypatch.setattr(overrides, "verify_turnstile_or_raise", AsyncMock())
    monkeypatch.setattr(
        overrides, "_is_refused_for_sso_required_domain", lambda *a, **kw: False
    )

    result = await api_interface.sign_in_post(
        form_fields=[
            FormField(id="email", value="alice@example.com"),
            FormField(id="password", value="secret"),
        ],
        tenant_id="public",
        session=None,
        should_try_linking_with_session_user=None,
        api_options=_make_api_options(),
        user_context={},
    )

    assert result is expected_result
    get_user_from_supertokens.assert_awaited_once_with("st-user-123")
    og_sign_in_post.assert_awaited_once()


@pytest.mark.asyncio
async def test_sign_in_post_skips_supertokens_lookup_when_user_missing(monkeypatch):
    expected_result = SimpleNamespace(status="WRONG_CREDENTIALS_ERROR")
    og_sign_in_post = AsyncMock(return_value=expected_result)
    original = SimpleNamespace(
        sign_up_post=AsyncMock(),
        sign_in_post=og_sign_in_post,
        generate_password_reset_token_post=AsyncMock(),
    )
    api_interface = overrides.override_emailpassword_apis(original)

    get_user_from_supertokens = AsyncMock()
    monkeypatch.setattr(overrides, "get_user_with_email", AsyncMock(return_value=None))
    monkeypatch.setattr(
        overrides, "get_user_from_supertokens", get_user_from_supertokens
    )
    monkeypatch.setattr(
        overrides, "ensure_auth_info_not_blocked", AsyncMock(side_effect=lambda x: x)
    )
    monkeypatch.setattr(overrides, "verify_turnstile_or_raise", AsyncMock())
    monkeypatch.setattr(
        overrides, "_is_refused_for_sso_required_domain", lambda *a, **kw: False
    )

    result = await api_interface.sign_in_post(
        form_fields=[
            FormField(id="email", value="missing@example.com"),
            FormField(id="password", value="secret"),
        ],
        tenant_id="public",
        session=None,
        should_try_linking_with_session_user=None,
        api_options=_make_api_options(),
        user_context={},
    )

    assert result is expected_result
    get_user_from_supertokens.assert_not_called()
    og_sign_in_post.assert_awaited_once()
