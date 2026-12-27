"""Every session check asks the core whether the session exists, except for a token
the core confirmed in the last _SESSION_CHECK_TTL_SECONDS.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock

from supertokens_python.recipe.session.recipe import SessionRecipe
from supertokens_python.supertokens import Supertokens

import httpx
import pytest
from supertokens_python.recipe.session.exceptions import TryRefreshTokenError

from oss.src.core.auth.supertokens import config, overrides
from oss.src.utils.env import env


@pytest.fixture(autouse=True)
def _empty_cache():
    overrides._confirmed_access_tokens.clear()
    yield
    overrides._confirmed_access_tokens.clear()


def _recipe(get_session: AsyncMock):
    original = SimpleNamespace(
        create_new_session=AsyncMock(),
        get_session=get_session,
    )
    return overrides.override_session_functions(original)


async def _check(recipe, token: str | None = "token-a", **kwargs):
    return await recipe.get_session(
        access_token=token,
        anti_csrf_token=None,
        anti_csrf_check=False,
        session_required=kwargs.pop("session_required", True),
        check_database=kwargs.pop("check_database", None),
        override_global_claim_validators=None,
        user_context={},
    )


def _sent_check_database(mock: AsyncMock) -> list:
    return [call.kwargs["check_database"] for call in mock.await_args_list]


@pytest.mark.asyncio
async def test_first_check_asks_the_core_then_trusts_it_for_the_ttl(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(overrides.time, "monotonic", lambda: now[0])
    original = AsyncMock(return_value=object())
    recipe = _recipe(original)

    await _check(recipe)
    now[0] += overrides._SESSION_CHECK_TTL_SECONDS - 1
    await _check(recipe)

    assert _sent_check_database(original) == [True, False]


@pytest.mark.asyncio
async def test_core_is_asked_again_after_the_ttl(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(overrides.time, "monotonic", lambda: now[0])
    original = AsyncMock(return_value=object())
    recipe = _recipe(original)

    await _check(recipe)
    now[0] += overrides._SESSION_CHECK_TTL_SECONDS
    await _check(recipe)

    assert _sent_check_database(original) == [True, True]


@pytest.mark.asyncio
async def test_each_token_is_confirmed_on_its_own():
    original = AsyncMock(return_value=object())
    recipe = _recipe(original)

    await _check(recipe, "token-a")
    await _check(recipe, "token-b")

    assert _sent_check_database(original) == [True, True]


@pytest.mark.asyncio
async def test_a_refused_token_is_not_remembered():
    # The core does not know this session.
    original = AsyncMock(side_effect=TryRefreshTokenError("no session"))
    recipe = _recipe(original)

    for _ in range(2):
        with pytest.raises(TryRefreshTokenError):
            await _check(recipe)

    assert _sent_check_database(original) == [True, True]
    assert overrides._confirmed_access_tokens == {}


@pytest.mark.asyncio
async def test_unreachable_core_fails_closed():
    original = AsyncMock(side_effect=httpx.ConnectError("core down"))
    recipe = _recipe(original)

    with pytest.raises(httpx.ConnectError):
        await _check(recipe)

    assert overrides._confirmed_access_tokens == {}


@pytest.mark.asyncio
async def test_no_token_is_not_remembered():
    original = AsyncMock(return_value=None)
    recipe = _recipe(original)

    assert await _check(recipe, None, session_required=False) is None
    assert overrides._confirmed_access_tokens == {}


@pytest.mark.asyncio
async def test_an_explicit_check_database_is_kept_for_a_confirmed_token():
    original = AsyncMock(return_value=object())
    recipe = _recipe(original)

    await _check(recipe)
    await _check(recipe, check_database=True)

    assert _sent_check_database(original) == [True, True]


def test_cache_does_not_store_the_raw_token():
    overrides._remember_confirmed_access_token("secret-token-value")

    assert "secret-token-value" not in overrides._confirmed_access_tokens
    assert overrides._is_confirmed_access_token("secret-token-value")


def test_cache_stays_bounded(monkeypatch):
    monkeypatch.setattr(overrides, "_SESSION_CHECK_MAX_ENTRIES", 3)

    for i in range(10):
        overrides._remember_confirmed_access_token(f"token-{i}")

    assert len(overrides._confirmed_access_tokens) <= 3
    assert overrides._is_confirmed_access_token("token-9")


@pytest.fixture
def initialized_supertokens(monkeypatch):
    """Run the real `init_supertokens`. The SDK does not call the core at init."""
    monkeypatch.setenv("SUPERTOKENS_ENV", "testing")
    monkeypatch.setattr(type(env.auth), "validate_config", lambda self: None)
    config.init_supertokens()
    yield
    for recipe in Supertokens.get_instance().recipe_modules:
        type(recipe).reset()
    Supertokens.reset()


def test_session_init_installs_the_session_check(initialized_supertokens):
    get_session = SessionRecipe.get_instance().recipe_implementation.get_session

    assert get_session.__module__ == overrides.__name__
    assert get_session.__qualname__ == "override_session_functions.<locals>.get_session"
