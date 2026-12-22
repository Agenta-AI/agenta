"""Deployment-wide counters on the sign-in routes and on each sign-up path.

The tests check the shared totals across distinct client IPs and addresses.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from starlette.requests import Request as StarletteRequest
from supertokens_python.recipe.emailpassword.interfaces import (
    SignInOkResult as EmailPasswordSignInOkResult,
    SignUpOkResult as EmailPasswordSignUpOkResult,
)
from supertokens_python.recipe.passwordless.interfaces import ConsumeCodeOkResult
from supertokens_python.recipe.thirdparty.interfaces import (
    SignInUpNotAllowed,
    SignInUpOkResult,
)
from supertokens_python.types import RecipeUserId

from oss.src.apis.fastapi.auth import router as auth_router
from oss.src.apis.fastapi.auth.models import DiscoverRequest
from oss.src.core.accounts import service as accounts_service
from oss.src.core.accounts.dtos import (
    AdminAccountCreateOptions,
    AdminAccountsCreate,
    AdminAccountsResponse,
    AdminSimpleAccountCreate,
    AdminSimpleAccountsCreate,
    AdminSimpleAccountsUsersIdentitiesCreate,
    AdminUserCreate,
    AdminUserIdentityCreate,
    EntityRef,
)
from oss.src.core.accounts.errors import AdminUserAlreadyExistsError
from oss.src.core.auth import passwordless_guard, rate_limit
from oss.src.core.auth.supertokens import overrides
from oss.src.utils.env import env
from oss.src.utils.exceptions import (
    ServiceUnavailableException,
    TooManyRequestsException,
)

LIMIT = 3

real_prepare_code_email = overrides._prepare_code_email


class _FakeRedis:
    """INCR with a first-call EXPIRE, on a clock the test moves by hand."""

    def __init__(self):
        self.now = 0
        self.counts: dict[str, int] = {}
        self._expires_at: dict[str, int] = {}

    async def eval(self, script, numkeys, key, window_seconds):
        if key in self._expires_at and self._expires_at[key] <= self.now:
            del self.counts[key]
            del self._expires_at[key]
        self.counts[key] = self.counts.get(key, 0) + 1
        if self.counts[key] == 1:
            self._expires_at[key] = self.now + int(window_seconds)
        return self.counts[key]


class _DownRedis:
    async def eval(self, *args):
        raise ConnectionError("redis is down")


class _Log:
    def __init__(self):
        self.warnings: list[str] = []
        self.errors: list[str] = []
        self.infos: list[str] = []

    def warning(self, message, *args, **kwargs):
        self.warnings.append(message % args)

    def info(self, message, *args, **kwargs):
        self.infos.append(message % args)

    def error(self, message, *args, **kwargs):
        self.errors.append(message % args)


@pytest.fixture(autouse=True)
def limits(monkeypatch):
    config = env.agenta.auth_total_limit
    monkeypatch.setattr(config, "enabled", True)
    monkeypatch.setattr(config, "route_window_seconds", 60)
    monkeypatch.setattr(config, "signup_window_seconds", 3600)
    for name in (
        "discover_per_window",
        "code_requests_per_window",
        "code_entries_per_window",
        "signups_email_otp_per_window",
        "signups_email_password_per_window",
        "signups_social_per_window",
        "signups_sso_per_window",
        "signups_invitation_per_window",
        "signups_admin_per_window",
    ):
        monkeypatch.setattr(config, name, LIMIT)
    monkeypatch.setattr(config, "signups_open_per_day", 100)
    return config


@pytest.fixture
def redis(monkeypatch):
    fake = _FakeRedis()
    monkeypatch.setattr(rate_limit, "get_cache_engine", lambda: fake)
    return fake


@pytest.fixture
def logs(monkeypatch):
    fake = _Log()
    monkeypatch.setattr(rate_limit, "log", fake)
    return fake


# Addresses from the three IPv4 ranges that are reserved for documentation.
_DOCUMENTATION_NETS = ("192.0.2", "198.51.100", "203.0.113")


def _ip(n: int) -> str:
    n %= 750
    return f"{_DOCUMENTATION_NETS[n // 250]}.{n % 250 + 1}"


def _st_request(n: int):
    headers = {"x-forwarded-for": _ip(n)}
    return SimpleNamespace(get_header=lambda name: headers.get(name.lower()))


def _email(n: int) -> str:
    return f"person{n}@example.com"


# ---------------------------------------------------------------------------
# The limiter
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "route",
    [
        rate_limit.ROUTE_DISCOVER,
        rate_limit.ROUTE_CODE_REQUEST,
        rate_limit.ROUTE_CODE_ENTRY,
    ],
)
async def test_route_limit_holds_against_many_ips(redis, logs, route):
    for n in range(LIMIT):
        await rate_limit.enforce_auth_route_total_limit(
            route=route, api_name="api", request=_st_request(n)
        )

    with pytest.raises(TooManyRequestsException) as raised:
        await rate_limit.enforce_auth_route_total_limit(
            route=route, api_name="api", request=_st_request(LIMIT)
        )

    assert raised.value.status_code == 429
    assert len(logs.warnings) == 1
    line = logs.warnings[0]
    assert "kind=route" in line
    assert f"name={route}" in line
    assert "reason=over_limit" in line
    assert f"count={LIMIT + 1} max={LIMIT}" in line
    assert f"client_ip='{_ip(LIMIT)}'" in line


async def test_route_limits_count_apart(redis):
    for n in range(LIMIT):
        await rate_limit.enforce_auth_route_total_limit(
            route=rate_limit.ROUTE_DISCOVER, api_name="discover", request=_st_request(n)
        )

    await rate_limit.enforce_auth_route_total_limit(
        route=rate_limit.ROUTE_CODE_REQUEST,
        api_name="create_code_post",
        request=_st_request(0),
    )


async def test_route_limit_opens_again_after_the_window(redis):
    for n in range(LIMIT):
        await rate_limit.enforce_auth_route_total_limit(
            route=rate_limit.ROUTE_DISCOVER, api_name="discover", request=_st_request(n)
        )
    redis.now = 60

    await rate_limit.enforce_auth_route_total_limit(
        route=rate_limit.ROUTE_DISCOVER, api_name="discover", request=_st_request(99)
    )


async def test_route_limit_of_zero_refuses_every_request(redis, limits, monkeypatch):
    monkeypatch.setattr(limits, "discover_per_window", 0)

    with pytest.raises(TooManyRequestsException):
        await rate_limit.enforce_auth_route_total_limit(
            route=rate_limit.ROUTE_DISCOVER, api_name="discover", request=None
        )


async def test_route_limit_refuses_when_redis_is_down(monkeypatch, logs):
    monkeypatch.setattr(rate_limit, "get_cache_engine", lambda: _DownRedis())

    with pytest.raises(ServiceUnavailableException):
        await rate_limit.enforce_auth_route_total_limit(
            route=rate_limit.ROUTE_DISCOVER, api_name="discover", request=_st_request(0)
        )

    # A refusal because the counter cannot be read is an error, not a warning.
    assert logs.warnings == []
    assert "reason=redis_unavailable" in logs.errors[-1]
    assert "name=discover" in logs.errors[-1]


async def test_disabled_limits_never_touch_redis(monkeypatch, limits):
    monkeypatch.setattr(limits, "enabled", False)
    monkeypatch.setattr(rate_limit, "get_cache_engine", lambda: _DownRedis())

    await rate_limit.enforce_auth_route_total_limit(
        route=rate_limit.ROUTE_DISCOVER, api_name="discover", request=None
    )
    await rate_limit.enforce_signup_total_limit(
        path="email:otp", email=_email(0), request=None
    )


@pytest.mark.parametrize(
    "method,invited,path",
    [
        ("email:otp", False, "email:otp"),
        ("email:password", False, "email:password"),
        ("social:google", False, "social:google"),
        ("social:github", False, "social:github"),
        ("sso:acme:okta", False, "sso"),
        ("email:otp", True, "invitation"),
        ("social:google", True, "invitation"),
        ("sso:acme:okta", True, "invitation"),
    ],
)
def test_signup_path(method, invited, path):
    assert rate_limit.signup_path(method, invited=invited) == path


@pytest.mark.parametrize(
    "path",
    [
        "email:otp",
        "email:password",
        "social:google",
        "social:github",
        "sso",
        "invitation",
        "admin",
    ],
)
async def test_signup_limit_holds_on_each_path(redis, logs, path):
    for n in range(LIMIT):
        await rate_limit.enforce_signup_total_limit(
            path=path, email=_email(n), request=_st_request(n)
        )

    with pytest.raises(TooManyRequestsException) as raised:
        await rate_limit.enforce_signup_total_limit(
            path=path, email=_email(LIMIT), request=_st_request(LIMIT)
        )

    assert raised.value.detail["message"] == rate_limit.SIGNUP_LIMIT_MESSAGE
    line = logs.warnings[-1]
    assert "kind=signup" in line
    assert f"name={path} " in line
    assert f"source={path} " in line
    assert "reason=over_limit" in line
    assert "email_domain='example.com'" in line
    assert _email(LIMIT) not in line


async def test_each_social_provider_has_its_own_counter(redis):
    for n in range(LIMIT):
        await rate_limit.enforce_signup_total_limit(
            path="social:google", email=_email(n), request=None
        )

    await rate_limit.enforce_signup_total_limit(
        path="social:github", email=_email(99), request=None
    )


async def test_open_paths_share_a_day_total(redis, limits, logs, monkeypatch):
    monkeypatch.setattr(limits, "signups_open_per_day", 4)
    open_paths = ["email:otp", "email:password", "social:google", "social:github"]
    for n, path in enumerate(open_paths):
        await rate_limit.enforce_signup_total_limit(
            path=path, email=_email(n), request=None
        )

    with pytest.raises(TooManyRequestsException):
        await rate_limit.enforce_signup_total_limit(
            path="email:otp", email=_email(9), request=None
        )
    assert "name=open_per_day " in logs.warnings[-1]
    assert "source=email:otp " in logs.warnings[-1]

    # The day total does not count invitations, organization SSO or the admin route.
    for path in ("invitation", "sso", "admin"):
        await rate_limit.enforce_signup_total_limit(
            path=path, email=_email(10), request=None
        )


async def test_day_total_holds_after_the_path_window_ends(redis, limits, monkeypatch):
    monkeypatch.setattr(limits, "signups_open_per_day", LIMIT + 1)
    for n in range(LIMIT):
        await rate_limit.enforce_signup_total_limit(
            path="email:otp", email=_email(n), request=None
        )
    redis.now = 3600

    await rate_limit.enforce_signup_total_limit(
        path="email:otp", email=_email(50), request=None
    )
    with pytest.raises(TooManyRequestsException):
        await rate_limit.enforce_signup_total_limit(
            path="email:otp", email=_email(51), request=None
        )


async def test_signup_limit_refuses_when_redis_is_down(monkeypatch, logs):
    monkeypatch.setattr(rate_limit, "get_cache_engine", lambda: _DownRedis())

    with pytest.raises(ServiceUnavailableException) as raised:
        await rate_limit.enforce_signup_total_limit(
            path="social:google", email=_email(0), request=_st_request(0)
        )

    assert raised.value.detail["message"] == rate_limit.SIGNUP_UNAVAILABLE_MESSAGE
    assert logs.warnings == []
    assert "reason=redis_unavailable" in logs.errors[-1]
    assert "source=social:google" in logs.errors[-1]


async def test_unknown_signup_path_is_an_error(redis):
    with pytest.raises(ValueError):
        await rate_limit.enforce_signup_total_limit(
            path="carrier-pigeon", email=None, request=None
        )


# ---------------------------------------------------------------------------
# The routes: discover and the code routes
# ---------------------------------------------------------------------------


def _http_request(n: int) -> StarletteRequest:
    return StarletteRequest(
        {
            "type": "http",
            "method": "POST",
            "path": "/auth/discover",
            "headers": [(b"x-forwarded-for", _ip(n).encode())],
            "query_string": b"",
        }
    )


async def test_discover_meets_the_limit_from_many_ips(redis, logs, monkeypatch):
    discover = AsyncMock(return_value={"methods": {}})
    monkeypatch.setattr(auth_router.auth_service, "discover", discover)

    for n in range(LIMIT):
        await auth_router.discover(DiscoverRequest(email=_email(n)), _http_request(n))

    with pytest.raises(TooManyRequestsException):
        await auth_router.discover(
            DiscoverRequest(email=_email(LIMIT)), _http_request(LIMIT)
        )

    assert discover.await_count == LIMIT
    assert f"client_ip='{_ip(LIMIT)}'" in logs.warnings[-1]
    assert "name=discover" in logs.warnings[-1]


@pytest.fixture
def code_routes(monkeypatch):
    for name in (
        "enforce_auth_code_rate_limit",
        "enforce_auth_code_consume_rate_limit",
        "verify_turnstile_or_raise",
        "_prepare_code_email",
    ):
        monkeypatch.setattr(overrides, name, AsyncMock(return_value=None))
    # The real guards run; their per-address and per-device counters are mocked.
    for name in (
        "enforce_auth_code_email_request_limit",
        "enforce_auth_code_resend_limit",
        "enforce_auth_code_guess_limit",
    ):
        monkeypatch.setattr(passwordless_guard, name, AsyncMock(return_value=None))
    impl = SimpleNamespace(
        create_code_post=AsyncMock(return_value="created"),
        resend_code_post=AsyncMock(return_value="resent"),
        consume_code_post=AsyncMock(return_value="consumed"),
    )
    overrides.override_passwordless_apis(impl)
    return impl


def _api_options(n: int):
    return SimpleNamespace(
        request=_st_request(n),
        recipe_implementation=SimpleNamespace(
            list_codes_by_device_id=AsyncMock(
                return_value=SimpleNamespace(email=_email(n))
            ),
            list_codes_by_pre_auth_session_id=AsyncMock(
                return_value=SimpleNamespace(email=_email(n))
            ),
        ),
    )


async def test_code_requests_and_resends_share_one_limit(redis, code_routes):
    await code_routes.create_code_post(
        _email(0), None, None, None, "public", _api_options(0), {}
    )
    await code_routes.resend_code_post(
        "device-1", "pre-1", None, None, "public", _api_options(1), {}
    )
    await code_routes.create_code_post(
        _email(2), None, None, None, "public", _api_options(2), {}
    )

    with pytest.raises(TooManyRequestsException):
        await code_routes.resend_code_post(
            "device-3", "pre-3", None, None, "public", _api_options(3), {}
        )
    with pytest.raises(TooManyRequestsException):
        await code_routes.create_code_post(
            _email(4), None, None, None, "public", _api_options(4), {}
        )


async def test_code_entries_meet_their_own_limit(redis, code_routes):
    # Code requests do not use up the code entries.
    for n in range(LIMIT):
        await code_routes.create_code_post(
            _email(n), None, None, None, "public", _api_options(n), {}
        )

    for n in range(LIMIT):
        assert (
            await code_routes.consume_code_post(
                f"pre-{n}",
                "123456",
                f"device-{n}",
                None,
                None,
                None,
                "public",
                _api_options(n),
                {},
            )
            == "consumed"
        )

    with pytest.raises(TooManyRequestsException):
        await code_routes.consume_code_post(
            "pre-x",
            "123456",
            "device-x",
            None,
            None,
            None,
            "public",
            _api_options(LIMIT),
            {},
        )


async def test_refused_code_entry_does_not_use_a_device_guess(
    redis, code_routes, monkeypatch, limits
):
    monkeypatch.setattr(limits, "code_entries_per_window", 0)
    guess = passwordless_guard.enforce_auth_code_guess_limit

    with pytest.raises(TooManyRequestsException):
        await code_routes.consume_code_post(
            "pre-0",
            "123456",
            "device-0",
            None,
            None,
            None,
            "public",
            _api_options(0),
            {},
        )
    assert guess.await_count == 0


async def test_refused_resend_does_not_use_a_device_resend(
    redis, code_routes, monkeypatch, limits
):
    monkeypatch.setattr(limits, "code_requests_per_window", 0)
    resend = passwordless_guard.enforce_auth_code_resend_limit

    with pytest.raises(TooManyRequestsException):
        await code_routes.resend_code_post(
            "device-0", "pre-0", None, None, "public", _api_options(0), {}
        )
    assert resend.await_count == 0


async def test_address_refusal_does_not_use_the_shared_limit(
    redis, code_routes, monkeypatch
):
    monkeypatch.setattr(
        passwordless_guard,
        "enforce_auth_code_email_request_limit",
        AsyncMock(side_effect=TooManyRequestsException(message="limit")),
    )
    for n in range(LIMIT + 1):
        with pytest.raises(TooManyRequestsException):
            await code_routes.create_code_post(
                _email(0), None, None, None, "public", _api_options(n), {}
            )
    assert not any(key.endswith("route:code_request") for key in redis.counts)


# ---------------------------------------------------------------------------
# The sign-up paths
# ---------------------------------------------------------------------------


@pytest.fixture
def known_users(monkeypatch):
    """Addresses with an Agenta user, and the pending invitations. Both start empty."""
    users: dict[str, SimpleNamespace] = {}
    invited: set[str] = set()

    async def get_user_with_email(email):
        return users.get(email)

    async def has_pending_invitation(email):
        return email in invited

    monkeypatch.setattr(overrides, "get_user_with_email", get_user_with_email)
    monkeypatch.setattr(
        overrides.db_manager, "has_pending_invitation", has_pending_invitation
    )
    monkeypatch.setattr(
        overrides, "is_auth_info_blocked", AsyncMock(return_value=False)
    )
    monkeypatch.setattr(
        overrides,
        "ensure_auth_info_not_blocked",
        AsyncMock(side_effect=lambda info: info),
    )
    monkeypatch.setattr(overrides, "_load_posthog", AsyncMock(return_value=None))
    monkeypatch.setattr(
        overrides,
        "identities_dao",
        SimpleNamespace(
            get_by_method_subject=AsyncMock(return_value=None),
            create=AsyncMock(),
            list_by_user=AsyncMock(return_value=[]),
        ),
    )
    monkeypatch.setattr(overrides.auth_service, "enforce_domain_policies", AsyncMock())
    monkeypatch.setattr(
        overrides.auth_service, "is_sso_email_allowed", AsyncMock(return_value=True)
    )
    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[])
    )
    create_account = AsyncMock(return_value=True)
    monkeypatch.setattr(overrides, "_create_account", create_account)
    remove_login = AsyncMock()
    monkeypatch.setattr(overrides, "_remove_refused_login", remove_login)
    return SimpleNamespace(
        users=users,
        invited=invited,
        create_account=create_account,
        remove_login=remove_login,
    )


def _user_context(n: int) -> dict:
    return {"_default": {"request": _st_request(n)}}


def _thirdparty_impl():
    async def sign_in_up(**kwargs):
        st_user = SimpleNamespace(
            id=f"st-{kwargs['email']}", emails=[kwargs["email"]], login_methods=[]
        )
        return SignInUpOkResult(
            user=st_user,
            recipe_user_id=RecipeUserId(st_user.id),
            created_new_recipe_user=True,
            oauth_tokens={},
            raw_user_info_from_provider={},
        )

    original = AsyncMock(side_effect=sign_in_up)
    impl = SimpleNamespace(sign_in_up=original, get_provider=AsyncMock())
    overrides.override_thirdparty_functions(impl)
    return impl, original


async def _social_sign_in(impl, n: int, third_party_id: str, email=None):
    return await impl.sign_in_up(
        third_party_id=third_party_id,
        third_party_user_id=f"sub-{n}",
        email=email or _email(n),
        is_verified=True,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context=_user_context(n),
    )


@pytest.mark.parametrize("provider", ["google", "github", "sso:acme:okta"])
async def test_social_sign_up_meets_the_limit_from_many_addresses(
    redis, logs, known_users, provider
):
    impl, original = _thirdparty_impl()

    for n in range(LIMIT):
        result = await _social_sign_in(impl, n, provider)
        assert isinstance(result, SignInUpOkResult)

    result = await _social_sign_in(impl, LIMIT, provider)

    assert isinstance(result, SignInUpNotAllowed)
    assert result.reason == rate_limit.SIGNUP_LIMIT_MESSAGE
    # Refused before SuperTokens makes a login.
    assert original.await_count == LIMIT
    assert f"client_ip='{_ip(LIMIT)}'" in logs.warnings[-1]


async def test_social_sign_in_of_existing_user_does_not_count(redis, known_users):
    impl, original = _thirdparty_impl()
    known_users.users[_email(0)] = SimpleNamespace(id=uuid4(), email=_email(0))

    for n in range(LIMIT + 2):
        result = await _social_sign_in(impl, n, "google", email=_email(0))
        assert isinstance(result, SignInUpOkResult)

    assert redis.counts == {}


async def test_social_sign_up_refused_when_redis_is_down(
    monkeypatch, logs, known_users
):
    monkeypatch.setattr(rate_limit, "get_cache_engine", lambda: _DownRedis())
    impl, original = _thirdparty_impl()

    result = await _social_sign_in(impl, 0, "google")

    assert isinstance(result, SignInUpNotAllowed)
    assert result.reason == rate_limit.SIGNUP_UNAVAILABLE_MESSAGE
    original.assert_not_awaited()


async def test_invited_users_count_on_the_invitation_path(redis, known_users):
    impl, _original = _thirdparty_impl()
    # The open Google path is full.
    for n in range(LIMIT):
        await _social_sign_in(impl, n, "google")

    for n in range(10, 10 + LIMIT):
        known_users.invited.add(_email(n))
        result = await _social_sign_in(impl, n, "google")
        assert isinstance(result, SignInUpOkResult)

    known_users.invited.add(_email(20))
    result = await _social_sign_in(impl, 20, "google")
    assert isinstance(result, SignInUpNotAllowed)
    assert redis.counts["auth:total:signup:invitation"] == LIMIT + 1


def _consume_impl(email: str, created_new_recipe_user: bool = True):
    st_user = SimpleNamespace(id=f"st-{email}", emails=[email], login_methods=[])
    result = ConsumeCodeOkResult(
        created_new_recipe_user=created_new_recipe_user,
        user=st_user,
        recipe_user_id=RecipeUserId(st_user.id),
        consumed_device=SimpleNamespace(
            pre_auth_session_id="pre",
            failed_code_input_attempt_count=0,
            email=email,
            phone_number=None,
        ),
    )
    impl = SimpleNamespace(
        create_code=AsyncMock(), consume_code=AsyncMock(return_value=result)
    )
    overrides.override_passwordless_functions(impl)
    return impl


async def _consume(impl, n: int):
    return await impl.consume_code(
        pre_auth_session_id="pre",
        user_input_code="123456",
        device_id=f"device-{n}",
        link_code=None,
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context=_user_context(n),
    )


async def test_email_code_sign_up_meets_the_limit_from_many_addresses(
    redis, logs, known_users
):
    for n in range(LIMIT):
        result = await _consume(_consume_impl(_email(n)), n)
        assert isinstance(result, ConsumeCodeOkResult)

    with pytest.raises(TooManyRequestsException):
        await _consume(_consume_impl(_email(LIMIT)), LIMIT)

    # The refused sign-up makes no account and keeps no login.
    assert known_users.create_account.await_count == LIMIT
    known_users.remove_login.assert_awaited_once()
    assert "source=email:otp" in logs.warnings[-1]


async def test_email_code_sign_in_of_existing_user_does_not_count(redis, known_users):
    known_users.users[_email(0)] = SimpleNamespace(id=uuid4(), email=_email(0))

    for n in range(LIMIT + 2):
        result = await _consume(_consume_impl(_email(0), False), n)
        assert isinstance(result, ConsumeCodeOkResult)

    assert redis.counts == {}


async def test_email_code_admin_managed_sign_up_does_not_count(redis, known_users):
    impl = _consume_impl(_email(0))
    for n in range(LIMIT + 2):
        await impl.consume_code(
            pre_auth_session_id="pre",
            user_input_code="123456",
            device_id="device",
            link_code=None,
            session=None,
            should_try_linking_with_session_user=None,
            tenant_id="public",
            user_context={"admin_managed": True},
        )

    assert redis.counts == {}


def _password_impl():
    async def sign_up(**kwargs):
        st_user = SimpleNamespace(
            id=f"st-{kwargs['email']}", emails=[kwargs["email"]], login_methods=[]
        )
        return EmailPasswordSignUpOkResult(
            user=st_user, recipe_user_id=RecipeUserId(st_user.id)
        )

    original = AsyncMock(side_effect=sign_up)
    impl = SimpleNamespace(
        sign_up=original,
        sign_in=AsyncMock(),
        consume_password_reset_token=AsyncMock(),
    )
    overrides.override_emailpassword_functions(impl)
    return impl, original


async def test_password_sign_up_meets_the_limit_from_many_addresses(
    redis, logs, known_users
):
    impl, original = _password_impl()

    for n in range(LIMIT):
        result = await impl.sign_up(
            email=_email(n),
            password="Pass12345!",
            tenant_id="public",
            session=None,
            should_try_linking_with_session_user=None,
            user_context=_user_context(n),
        )
        assert isinstance(result, EmailPasswordSignUpOkResult)

    with pytest.raises(TooManyRequestsException):
        await impl.sign_up(
            email=_email(LIMIT),
            password="Pass12345!",
            tenant_id="public",
            session=None,
            should_try_linking_with_session_user=None,
            user_context=_user_context(LIMIT),
        )

    # Refused before SuperTokens makes a login.
    assert original.await_count == LIMIT
    assert "source=email:password" in logs.warnings[-1]


async def test_password_sign_in_without_an_account_counts(redis, known_users):
    # A login without an Agenta user makes the user at sign-in.
    async def sign_in(**kwargs):
        st_user = SimpleNamespace(
            id=f"st-{kwargs['email']}", emails=[kwargs["email"]], login_methods=[]
        )
        return EmailPasswordSignInOkResult(
            user=st_user, recipe_user_id=RecipeUserId(st_user.id)
        )

    impl = SimpleNamespace(
        sign_up=AsyncMock(),
        sign_in=AsyncMock(side_effect=sign_in),
        consume_password_reset_token=AsyncMock(),
    )
    overrides.override_emailpassword_functions(impl)

    async def call(n):
        return await impl.sign_in(
            email=_email(n),
            password="Pass12345!",
            tenant_id="public",
            session=None,
            should_try_linking_with_session_user=None,
            user_context=_user_context(n),
        )

    for n in range(LIMIT):
        await call(n)
    with pytest.raises(TooManyRequestsException):
        await call(LIMIT)
    assert known_users.create_account.await_count == LIMIT


@pytest.fixture
def admin_service(monkeypatch):
    users: dict[str, SimpleNamespace] = {}

    async def get_user_by_email(email):
        return users.get(email)

    async def get_or_create_user(email, _username):
        users[email] = SimpleNamespace(id=uuid4(), email=email)
        return users[email]

    monkeypatch.setattr(accounts_service, "_db_get_user_by_email", get_user_by_email)
    monkeypatch.setattr(accounts_service, "_db_get_or_create_user", get_or_create_user)
    monkeypatch.setattr(
        accounts_service, "_user_db_to_read_dto", lambda user: _AdminUserRead()
    )
    return SimpleNamespace(
        service=accounts_service.PlatformAdminAccountsService(), users=users
    )


def _admin_payload(*ns):
    return AdminAccountsCreate(
        users={f"u{n}": AdminUserCreate(email=_email(n)) for n in ns}
    )


async def test_admin_route_meets_the_limit_from_many_addresses(redis, admin_service):
    service, users = admin_service.service, admin_service.users

    await service.create_accounts(dto=_admin_payload(*range(LIMIT)))
    # Users that exist already do not count.
    await service.create_accounts(dto=_admin_payload(0, 1))

    with pytest.raises(TooManyRequestsException):
        await service.create_accounts(dto=_admin_payload(LIMIT))

    assert _email(LIMIT) not in users
    assert redis.counts["auth:total:signup:admin"] == LIMIT + 1


async def test_admin_batch_over_the_limit_makes_no_user(redis, admin_service):
    with pytest.raises(TooManyRequestsException):
        await admin_service.service.create_accounts(
            dto=_admin_payload(*range(LIMIT + 1))
        )

    assert admin_service.users == {}


def _simple_payload(*emails, **entry):
    return AdminSimpleAccountsCreate(
        accounts={
            f"a{i}": AdminSimpleAccountCreate(
                user=AdminUserCreate(email=email), **entry
            )
            for i, email in enumerate(emails)
        }
    )


@pytest.fixture
def simple_accounts_made(admin_service, monkeypatch):
    """The addresses that a keyed batch made, without the organization setup."""
    made = []

    async def create_counted_accounts(*, dto):
        email = dto.users["user"].email
        made.append(email)
        admin_service.users[email] = SimpleNamespace(id=uuid4(), email=email)
        return AdminAccountsResponse()

    monkeypatch.setattr(
        admin_service.service, "_create_counted_accounts", create_counted_accounts
    )
    return made


async def test_admin_keyed_batch_counts_each_account_once(
    redis, admin_service, simple_accounts_made
):
    emails = [_email(n) for n in range(LIMIT)]

    await admin_service.service.create_simple_accounts(dto=_simple_payload(*emails))

    assert simple_accounts_made == emails
    assert redis.counts["auth:total:signup:admin"] == LIMIT


async def test_admin_keyed_batch_over_the_limit_makes_no_account(
    redis, admin_service, simple_accounts_made
):
    emails = [_email(n) for n in range(LIMIT + 1)]

    with pytest.raises(TooManyRequestsException):
        await admin_service.service.create_simple_accounts(dto=_simple_payload(*emails))

    assert simple_accounts_made == []


async def test_admin_keyed_batch_counts_the_identities_first(
    redis, admin_service, simple_accounts_made
):
    payload = _simple_payload(
        _email(0),
        user_identities=[_admin_identity(n) for n in range(1, LIMIT + 1)],
    )

    with pytest.raises(TooManyRequestsException):
        await admin_service.service.create_simple_accounts(dto=payload)

    assert simple_accounts_made == []


async def test_admin_keyed_batch_counts_an_address_of_two_accounts_once(
    redis, admin_service, simple_accounts_made
):
    # Each account names the address of the second account as an identity.
    payload = _simple_payload(
        _email(0), _email(1), user_identities=[_admin_identity(1)]
    )

    await admin_service.service.create_simple_accounts(dto=payload)

    assert simple_accounts_made == [_email(0), _email(1)]
    assert redis.counts["auth:total:signup:admin"] == 2


@pytest.mark.parametrize("last", [0, 1], ids=["repeated", "existing"])
async def test_admin_keyed_batch_with_a_known_address_makes_no_account(
    redis, admin_service, simple_accounts_made, last
):
    admin_service.users[_email(1)] = SimpleNamespace(id=uuid4(), email=_email(1))

    with pytest.raises(AdminUserAlreadyExistsError):
        await admin_service.service.create_simple_accounts(
            dto=_simple_payload(_email(0), _email(last))
        )

    assert simple_accounts_made == []
    assert "auth:total:signup:admin" not in redis.counts


class _AdminUserRead:
    pass


# ---------------------------------------------------------------------------
# Failure cases and answers
# ---------------------------------------------------------------------------


async def test_discover_has_a_limit_per_client_ip(redis, limits, monkeypatch):
    monkeypatch.setattr(limits, "discover_per_window", 100)
    per_ip = env.agenta.auth_code_rate_limit
    monkeypatch.setattr(per_ip, "enabled", True)
    monkeypatch.setattr(per_ip, "discover_requests_per_window", 2)
    discover = AsyncMock(return_value={"methods": {}})
    monkeypatch.setattr(auth_router.auth_service, "discover", discover)

    for _ in range(2):
        await auth_router.discover(DiscoverRequest(email=_email(0)), _http_request(7))
    with pytest.raises(TooManyRequestsException):
        await auth_router.discover(DiscoverRequest(email=_email(0)), _http_request(7))

    # Another client IP still passes, and the refused requests did not reach the
    # shared counter.
    await auth_router.discover(DiscoverRequest(email=_email(0)), _http_request(8))
    assert redis.counts["auth:total:route:discover"] == 3


async def test_failed_invitation_check_refuses_the_sign_up(
    redis, known_users, monkeypatch, logs
):
    async def broken(_email):
        raise ConnectionError("database is down")

    monkeypatch.setattr(overrides.db_manager, "has_pending_invitation", broken)
    impl, original = _thirdparty_impl()

    result = await _social_sign_in(impl, 0, "google")

    assert isinstance(result, SignInUpNotAllowed)
    assert result.reason == rate_limit.SIGNUP_UNAVAILABLE_MESSAGE
    original.assert_not_awaited()
    assert redis.counts == {}
    assert len(logs.errors) == 1
    assert "reason=invitation_check_failed" in logs.errors[0]
    assert "source=social:google" in logs.errors[0]
    assert f"client_ip='{_ip(0)}'" in logs.errors[0]


async def test_full_code_request_limit_answers_known_and_unknown_alike(
    redis, code_routes, monkeypatch
):
    # The real code e-mail step, with sign-ups paused, so a known and an unknown
    # address take different branches after the limit.
    monkeypatch.setattr(overrides, "_prepare_code_email", real_prepare_code_email)
    monkeypatch.setattr(overrides.env.agenta.access, "signups_paused", True)
    known = SimpleNamespace(id=uuid4(), email="known@example.com")
    monkeypatch.setattr(
        overrides,
        "get_user_with_email",
        AsyncMock(side_effect=lambda email: known if email == known.email else None),
    )
    monkeypatch.setattr(
        overrides.db_manager, "has_pending_invitation", AsyncMock(return_value=False)
    )
    for n in range(LIMIT):
        await code_routes.create_code_post(
            _email(n), None, None, None, "public", _api_options(n), {}
        )

    answers = []
    for n, email in enumerate((known.email, "unknown@example.com")):
        with pytest.raises(TooManyRequestsException) as raised:
            await code_routes.create_code_post(
                email, None, None, None, "public", _api_options(50 + n), {}
            )
        answers.append((raised.value.status_code, raised.value.detail))

    assert answers[0] == answers[1]


@pytest.fixture
def guarded_code_routes(monkeypatch):
    """The code routes with the real device guards and no stored code."""
    for name in (
        "enforce_auth_code_rate_limit",
        "enforce_auth_code_consume_rate_limit",
        "verify_turnstile_or_raise",
        "_prepare_code_email",
    ):
        monkeypatch.setattr(overrides, name, AsyncMock(return_value=None))
    originals = SimpleNamespace(
        create_code_post=AsyncMock(),
        resend_code_post=AsyncMock(),
        consume_code_post=AsyncMock(),
    )
    impl = SimpleNamespace(**vars(originals))
    overrides.override_passwordless_apis(impl)
    return SimpleNamespace(api=impl, originals=originals)


def _no_code_options(n: int):
    return SimpleNamespace(
        request=_st_request(n),
        recipe_implementation=SimpleNamespace(
            list_codes_by_device_id=AsyncMock(return_value=None),
            list_codes_by_pre_auth_session_id=AsyncMock(return_value=None),
        ),
    )


async def test_resends_and_entries_for_unknown_codes_use_no_shared_limit(
    redis, guarded_code_routes
):
    for n in range(LIMIT * 3):
        await guarded_code_routes.api.resend_code_post(
            f"device-{n}", f"pre-{n}", None, None, "public", _no_code_options(n), {}
        )
        await guarded_code_routes.api.consume_code_post(
            f"pre-{n}",
            "123456",
            f"device-{n}",
            None,
            None,
            None,
            "public",
            _no_code_options(n),
            {},
        )

    assert redis.counts == {}
    guarded_code_routes.originals.resend_code_post.assert_not_awaited()
    guarded_code_routes.originals.consume_code_post.assert_not_awaited()


async def test_discover_without_a_client_ip_shares_one_counter(
    redis, limits, monkeypatch
):
    monkeypatch.setattr(limits, "discover_per_window", 100)
    per_ip = env.agenta.auth_code_rate_limit
    monkeypatch.setattr(per_ip, "enabled", True)
    monkeypatch.setattr(per_ip, "discover_requests_per_window", 2)
    monkeypatch.setattr(
        auth_router.auth_service, "discover", AsyncMock(return_value={})
    )

    def no_ip():
        return StarletteRequest(
            {
                "type": "http",
                "method": "POST",
                "path": "/",
                "headers": [],
                "query_string": b"",
            }
        )

    for _ in range(2):
        await auth_router.discover(DiscoverRequest(email=_email(0)), no_ip())
    with pytest.raises(TooManyRequestsException):
        await auth_router.discover(DiscoverRequest(email=_email(0)), no_ip())


@pytest.mark.parametrize(
    "value,enabled",
    [(None, True), ("", True), ("true", True), ("false", False), ("off", False)],
)
def test_enabled_setting(monkeypatch, value, enabled):
    from oss.src.utils import env as env_module

    if value is None:
        monkeypatch.delenv("AGENTA_AUTH_TOTAL_LIMIT_ENABLED", raising=False)
    else:
        monkeypatch.setenv("AGENTA_AUTH_TOTAL_LIMIT_ENABLED", value)

    assert env_module._parse_auth_total_limit_enabled() is enabled


def test_unknown_enabled_value_keeps_the_limits_on(monkeypatch):
    from oss.src.utils import env as env_module

    monkeypatch.setenv("AGENTA_AUTH_TOTAL_LIMIT_ENABLED", "flase")

    with pytest.warns(UserWarning, match="AGENTA_AUTH_TOTAL_LIMIT_ENABLED"):
        assert env_module._parse_auth_total_limit_enabled() is True


def _admin_identity(n: int):
    return AdminUserIdentityCreate(
        method="email:password",
        subject=_email(n),
        email=_email(n),
        password="Pass12345!",
    )


async def test_admin_identities_for_new_addresses_count(
    redis, admin_service, monkeypatch
):
    create_identity = AsyncMock(return_value=("rid", "email:password", None, None))
    monkeypatch.setattr(accounts_service, "_create_st_email_identity", create_identity)
    monkeypatch.setattr(accounts_service, "_identity_method_supported", lambda _m: True)

    # One user and an identity for its own address count once; an identity for
    # another address with no user counts too.
    await admin_service.service.create_accounts(
        dto=AdminAccountsCreate(
            options=AdminAccountCreateOptions(create_identities=True),
            users={"u0": AdminUserCreate(email=_email(0))},
            user_identities={"i0": _admin_identity(0), "i1": _admin_identity(1)},
        )
    )
    assert redis.counts["auth:total:signup:admin"] == 2

    # The standalone identity route counts an address with no user, and a refusal
    # makes no login.
    await admin_service.service.create_user_identity(
        dto=AdminSimpleAccountsUsersIdentitiesCreate(
            user_ref=EntityRef(email=_email(0)), user_identity=_admin_identity(2)
        )
    )
    create_identity.reset_mock()
    with pytest.raises(TooManyRequestsException):
        await admin_service.service.create_user_identity(
            dto=AdminSimpleAccountsUsersIdentitiesCreate(
                user_ref=EntityRef(email=_email(0)), user_identity=_admin_identity(3)
            )
        )
    create_identity.assert_not_awaited()


async def test_refusal_line_names_the_connection_address_without_a_forwarded_one(
    redis, limits, logs, monkeypatch
):
    monkeypatch.setattr(limits, "discover_per_window", 0)
    request = SimpleNamespace(
        get_header=lambda _name: None,
        request=SimpleNamespace(client=SimpleNamespace(host="192.0.2.7")),
    )

    with pytest.raises(TooManyRequestsException):
        await rate_limit.enforce_auth_route_total_limit(
            route=rate_limit.ROUTE_DISCOVER, api_name="discover", request=request
        )

    assert "client_ip='192.0.2.7'" in logs.warnings[-1]


async def test_admin_identity_counts_the_address_it_signs_in_with(
    redis, admin_service, monkeypatch
):
    create_identity = AsyncMock(return_value=("rid", "email:password", None, None))
    monkeypatch.setattr(accounts_service, "_create_st_email_identity", create_identity)
    monkeypatch.setattr(accounts_service, "_identity_method_supported", lambda _m: True)
    # A user stored with a mixed-case address. Its identity signs in lowercased, an
    # address with no user, so it counts.
    admin_service.users["Mixed@Example.com"] = SimpleNamespace(
        id=uuid4(), email="Mixed@Example.com"
    )
    identity = AdminUserIdentityCreate(
        method="email:password",
        subject="Mixed@Example.com",
        email="Mixed@Example.com",
        password="Pass12345!",
    )

    await admin_service.service.create_user_identity(
        dto=AdminSimpleAccountsUsersIdentitiesCreate(
            user_ref=EntityRef(email="Mixed@Example.com"), user_identity=identity
        )
    )
    await admin_service.service.create_accounts(
        dto=AdminAccountsCreate(
            options=AdminAccountCreateOptions(create_identities=True),
            user_identities={"i": identity},
        )
    )

    assert redis.counts["auth:total:signup:admin"] == 2


async def test_refusal_line_quotes_the_email_domain(redis, limits, logs, monkeypatch):
    monkeypatch.setattr(limits, "signups_admin_per_window", 0)

    with pytest.raises(TooManyRequestsException):
        await rate_limit.enforce_signup_total_limit(
            path="admin",
            email="x@example.org a=b\nc\td",
            request=None,
        )

    line = logs.warnings[-1]
    assert "\n" not in line and "\t" not in line
    # The domain stays one quoted value; the real fields follow it.
    assert "email_domain='example.org a=b\\nc\\td' client_ip=None caller=None" in line


async def test_discover_refuses_when_its_ip_counter_cannot_be_read(
    limits, logs, monkeypatch
):
    calls = []

    class _FirstCallDown:
        async def eval(self, script, numkeys, key, window_seconds):
            calls.append(key)
            if len(calls) == 1:
                raise ConnectionError("redis is down")
            return 1

    monkeypatch.setattr(rate_limit, "get_cache_engine", lambda: _FirstCallDown())
    monkeypatch.setattr(env.agenta.auth_code_rate_limit, "enabled", True)
    discover = AsyncMock(return_value={})
    monkeypatch.setattr(auth_router.auth_service, "discover", discover)

    with pytest.raises(ServiceUnavailableException):
        await auth_router.discover(DiscoverRequest(email=_email(0)), _http_request(0))

    assert len(calls) == 1
    assert not calls[0].startswith("auth:total:")
    assert "discover" in calls[0]
    discover.assert_not_awaited()
    assert len(logs.errors) == 1
    assert "api_name=discover" in logs.errors[0]
    assert "reason=redis_unavailable" in logs.errors[0]


async def test_refusal_line_quotes_the_client_address(redis, limits, logs, monkeypatch):
    monkeypatch.setattr(limits, "discover_per_window", 0)
    monkeypatch.setattr(rate_limit, "get_client_ip", lambda _request: "a b=c")
    request = SimpleNamespace(get_header=lambda _name: None)

    with pytest.raises(TooManyRequestsException):
        await rate_limit.enforce_auth_route_total_limit(
            route=rate_limit.ROUTE_DISCOVER, api_name="discover", request=request
        )

    line = logs.warnings[-1]
    # The client address stays one quoted value; the real field follows it.
    assert "client_ip='a b=c' caller=None" in line
    assert line.endswith(" caller=None")
