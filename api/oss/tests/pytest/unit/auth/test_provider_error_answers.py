"""A failed exchange with the identity provider gets a fixed text: 400 when the
provider refuses it, 502 when the provider cannot be reached."""

from types import SimpleNamespace

from socket import gaierror

import httpx
import pytest
from agenta.sdk.utils.net import ResolverTimeout
from fastapi import HTTPException

import oss.src.core.auth.supertokens.overrides as overrides


def _dns_failure():
    error = ValueError("could not resolve")
    error.__cause__ = gaierror("no such host")
    return error


class _Provider:
    id = "google"

    def __init__(self, error=None):
        self.error = error
        self.calls = []

    async def exchange_auth_code_for_oauth_tokens(
        self, redirect_uri_info, user_context
    ):
        self.calls.append("exchange")
        if self.error:
            raise self.error
        return {"access_token": "t"}

    async def get_user_info(self, oauth_tokens, user_context):
        self.calls.append("user_info")
        if self.error:
            raise self.error
        return "user-info"


@pytest.mark.parametrize(
    "error, status_code",
    [
        (Exception("third party user id is missing"), 400),
        (httpx.ConnectError("no route"), 502),
        (httpx.ReadTimeout("timed out"), 502),
        (httpx.LocalProtocolError("Illegal header value b'Bearer the-token '"), 400),
        (_dns_failure(), 502),
        (ResolverTimeout(saturated=False, waited=5.0), 502),
        (ValueError("the address is not allowed"), 400),
        (HTTPException(status_code=401, detail="provider text"), 400),
    ],
)
@pytest.mark.parametrize(
    "step, arguments",
    [
        ("exchange_auth_code_for_oauth_tokens", {"redirect_uri_info": {}}),
        ("get_user_info", {"oauth_tokens": {}}),
    ],
)
async def test_a_failed_provider_step_returns_a_fixed_text(
    monkeypatch, step, arguments, error, status_code
):
    events = []
    monkeypatch.setattr(
        overrides.log, "warning", lambda *args, **kwargs: events.append(kwargs)
    )
    # The cases share the exception objects, and each raise adds to the traceback.
    provider = _Provider(error=error.with_traceback(None))
    overrides._answer_failed_provider_steps(provider)

    with pytest.raises(HTTPException) as refused:
        await getattr(provider, step)(user_context={}, **arguments)

    assert refused.value.status_code == status_code
    assert refused.value.detail == "Sign-in failed. Please try again."
    (event,) = events
    failed_at = event.pop("failed_at")
    # The method that failed and its line, and no text of the exception.
    assert failed_at.split(":")[0] == step
    assert event == {
        "provider_id": "google",
        "step": step,
        "error_type": type(error).__name__,
    }


async def test_a_provider_step_that_works_is_unchanged():
    provider = _Provider()
    overrides._answer_failed_provider_steps(provider)

    assert await provider.exchange_auth_code_for_oauth_tokens(
        redirect_uri_info={}, user_context={}
    ) == {"access_token": "t"}
    assert await provider.get_user_info(oauth_tokens={}, user_context={}) == "user-info"
    assert provider.calls == ["exchange", "user_info"]


@pytest.mark.parametrize(
    "step", ["exchange_auth_code_for_oauth_tokens", "get_user_info"]
)
async def test_sign_in_up_answers_400_when_a_provider_step_fails(monkeypatch, step):
    """Through the sign-in override itself: it must install the answer on the provider
    it hands to SuperTokens."""
    monkeypatch.setattr(overrides, "_log_auth_attempt", lambda **kwargs: None)

    async def no_check(**kwargs):
        return None

    monkeypatch.setattr(overrides, "verify_turnstile_or_raise", no_check)

    async def original_sign_in_up(provider, *args):
        # What SuperTokens does with the provider it is given.
        tokens = await provider.exchange_auth_code_for_oauth_tokens(
            redirect_uri_info={}, user_context={}
        )
        return await provider.get_user_info(oauth_tokens=tokens, user_context={})

    implementation = overrides.override_thirdparty_apis(
        SimpleNamespace(
            sign_in_up_post=original_sign_in_up, apple_redirect_handler_post=None
        )
    )
    provider = _Provider()
    failing = Exception("the provider answered with a secret detail")

    async def fail(**kwargs):
        raise failing

    setattr(provider, step, fail)

    with pytest.raises(HTTPException) as refused:
        await implementation.sign_in_up_post(
            provider=provider,
            tenant_id="public",
            api_options=SimpleNamespace(request=None),
            user_context={},
            session=SimpleNamespace(),
        )

    assert refused.value.status_code == 400
    assert refused.value.detail == "Sign-in failed. Please try again."
    assert refused.value.__cause__ is failing
