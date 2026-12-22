import httpx
import pytest

from oss.src.core.auth import turnstile
from oss.src.core.auth.turnstile import (
    TURNSTILE_FAILURE_MESSAGE,
    TURNSTILE_TOKEN_HEADER,
    verify_turnstile_or_raise,
)
from oss.src.utils.env import env
from oss.src.utils.exceptions import UnauthorizedException


class _Request:
    def __init__(self, headers: dict[str, str]):
        self._headers = {key.lower(): value for key, value in headers.items()}

    def get_header(self, key: str):
        return self._headers.get(key.lower())


@pytest.fixture(autouse=True)
def _turnstile_enabled(monkeypatch):
    monkeypatch.setattr(env.cloudflare.turnstile, "site_key", "site")
    monkeypatch.setattr(env.cloudflare.turnstile, "secret_key", "secret")
    monkeypatch.setattr(
        env.cloudflare.turnstile, "allowed_hostnames_raw", "cloud.agenta.ai"
    )


def _mock_siteverify(monkeypatch, *, json_body=None, status_code=200):
    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == turnstile.TURNSTILE_VERIFY_URL
        return httpx.Response(status_code, json=json_body or {})

    real_client = httpx.AsyncClient

    def client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real_client(*args, **kwargs)

    monkeypatch.setattr(turnstile.httpx, "AsyncClient", client_factory)


@pytest.mark.asyncio
async def test_disabled_signin_needs_no_token(monkeypatch):
    monkeypatch.setattr(env.cloudflare.turnstile, "site_key", None)
    monkeypatch.setattr(env.cloudflare.turnstile, "secret_key", None)
    await verify_turnstile_or_raise(request=_Request({}), auth_flow="signin")


@pytest.mark.asyncio
async def test_missing_token_raises_401():
    with pytest.raises(UnauthorizedException) as exc_info:
        await verify_turnstile_or_raise(request=_Request({}), auth_flow="signin")

    assert exc_info.value.status_code == 401
    assert exc_info.value.detail == {"message": "Please complete the security check."}


@pytest.mark.asyncio
async def test_rejected_token_raises_401(monkeypatch):
    _mock_siteverify(
        monkeypatch,
        json_body={"success": False, "error-codes": ["timeout-or-duplicate"]},
    )

    with pytest.raises(UnauthorizedException) as exc_info:
        await verify_turnstile_or_raise(
            request=_Request({TURNSTILE_TOKEN_HEADER: "token"}), auth_flow="signin"
        )

    assert exc_info.value.status_code == 401
    assert exc_info.value.detail == {"message": TURNSTILE_FAILURE_MESSAGE}


@pytest.mark.asyncio
async def test_wrong_hostname_raises_401(monkeypatch):
    _mock_siteverify(
        monkeypatch, json_body={"success": True, "hostname": "evil.example.com"}
    )

    with pytest.raises(UnauthorizedException) as exc_info:
        await verify_turnstile_or_raise(
            request=_Request({TURNSTILE_TOKEN_HEADER: "token"}), auth_flow="signin"
        )

    assert exc_info.value.status_code == 401


@pytest.mark.asyncio
async def test_siteverify_unreachable_raises_401(monkeypatch):
    _mock_siteverify(monkeypatch, status_code=503)

    with pytest.raises(UnauthorizedException) as exc_info:
        await verify_turnstile_or_raise(
            request=_Request({TURNSTILE_TOKEN_HEADER: "token"}), auth_flow="signin"
        )

    assert exc_info.value.status_code == 401


@pytest.mark.asyncio
async def test_accepted_token_passes(monkeypatch):
    _mock_siteverify(
        monkeypatch, json_body={"success": True, "hostname": "cloud.agenta.ai"}
    )

    await verify_turnstile_or_raise(
        request=_Request({TURNSTILE_TOKEN_HEADER: "token"}), auth_flow="signin"
    )


@pytest.mark.asyncio
async def test_wrong_action_raises_401_when_actions_are_configured(monkeypatch):
    monkeypatch.setattr(env.cloudflare.turnstile, "allowed_actions", {"signin-code"})
    _mock_siteverify(
        monkeypatch,
        json_body={
            "success": True,
            "hostname": "cloud.agenta.ai",
            "action": "other",
        },
    )

    with pytest.raises(UnauthorizedException) as exc_info:
        await verify_turnstile_or_raise(
            request=_Request({TURNSTILE_TOKEN_HEADER: "token"}), auth_flow="signin"
        )

    assert exc_info.value.detail == {"message": TURNSTILE_FAILURE_MESSAGE}


@pytest.mark.asyncio
async def test_missing_action_raises_401_when_actions_are_configured(monkeypatch):
    monkeypatch.setattr(env.cloudflare.turnstile, "allowed_actions", {"signin-code"})
    _mock_siteverify(
        monkeypatch, json_body={"success": True, "hostname": "cloud.agenta.ai"}
    )

    with pytest.raises(UnauthorizedException):
        await verify_turnstile_or_raise(
            request=_Request({TURNSTILE_TOKEN_HEADER: "token"}), auth_flow="signin"
        )


@pytest.mark.asyncio
async def test_allowed_action_passes(monkeypatch):
    monkeypatch.setattr(env.cloudflare.turnstile, "allowed_actions", {"signin-code"})
    _mock_siteverify(
        monkeypatch,
        json_body={
            "success": True,
            "hostname": "cloud.agenta.ai",
            "action": "signin-code",
        },
    )

    await verify_turnstile_or_raise(
        request=_Request({TURNSTILE_TOKEN_HEADER: "token"}), auth_flow="signin"
    )


@pytest.mark.asyncio
async def test_no_configured_actions_accept_any_action(monkeypatch):
    monkeypatch.setattr(env.cloudflare.turnstile, "allowed_actions", set())
    _mock_siteverify(
        monkeypatch,
        json_body={"success": True, "hostname": "cloud.agenta.ai", "action": ""},
    )

    await verify_turnstile_or_raise(
        request=_Request({TURNSTILE_TOKEN_HEADER: "token"}), auth_flow="signin"
    )


def _no_network(monkeypatch):
    def client_factory(*args, **kwargs):
        raise AssertionError("the bot check must not call Cloudflare here")

    monkeypatch.setattr(turnstile.httpx, "AsyncClient", client_factory)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "site_key,secret_key",
    [("site", None), (None, "secret")],
    ids=["no-secret-key", "no-site-key"],
)
async def test_one_missing_key_refuses_instead_of_skipping(
    monkeypatch, site_key, secret_key
):
    monkeypatch.setattr(env.cloudflare.turnstile, "site_key", site_key)
    monkeypatch.setattr(env.cloudflare.turnstile, "secret_key", secret_key)
    monkeypatch.setattr(env.cloudflare.turnstile, "required", False)
    _no_network(monkeypatch)

    with pytest.raises(UnauthorizedException) as exc_info:
        await verify_turnstile_or_raise(
            request=_Request({TURNSTILE_TOKEN_HEADER: "token"}), auth_flow="signin"
        )

    assert exc_info.value.detail == {"message": TURNSTILE_FAILURE_MESSAGE}


@pytest.mark.asyncio
async def test_a_required_check_without_keys_refuses(monkeypatch):
    monkeypatch.setattr(env.cloudflare.turnstile, "site_key", None)
    monkeypatch.setattr(env.cloudflare.turnstile, "secret_key", None)
    monkeypatch.setattr(env.cloudflare.turnstile, "required", True)
    _no_network(monkeypatch)

    with pytest.raises(UnauthorizedException):
        await verify_turnstile_or_raise(
            request=_Request({TURNSTILE_TOKEN_HEADER: "token"}), auth_flow="signin"
        )


@pytest.mark.asyncio
async def test_without_any_key_the_check_is_off(monkeypatch):
    # A self-hosted install that never set up Turnstile keeps signing in.
    monkeypatch.setattr(env.cloudflare.turnstile, "site_key", None)
    monkeypatch.setattr(env.cloudflare.turnstile, "secret_key", None)
    monkeypatch.setattr(env.cloudflare.turnstile, "required", False)
    _no_network(monkeypatch)

    await verify_turnstile_or_raise(request=_Request({}), auth_flow="signin")


@pytest.mark.parametrize(
    "raw,required",
    [
        (None, False),
        ("", False),
        ("false", False),
        ("OFF", False),
        ("0", False),
        ("true", True),
        ("1", True),
        ("tru", True),  # a typo turns the requirement on, never off
    ],
)
def test_the_required_switch_is_off_only_for_a_clear_off_value(
    monkeypatch, raw, required
):
    from oss.src.utils import env as env_module

    if raw is None:
        monkeypatch.delenv("CLOUDFLARE_TURNSTILE_REQUIRED", raising=False)
    else:
        monkeypatch.setenv("CLOUDFLARE_TURNSTILE_REQUIRED", raw)

    assert (
        env_module._parse_fail_closed_bool_env("CLOUDFLARE_TURNSTILE_REQUIRED")
        is required
    )
