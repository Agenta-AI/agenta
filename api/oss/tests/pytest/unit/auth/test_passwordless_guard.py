"""Sign-in by e-mail code: SSO-only domains, per-address request limits, per-device guess
limits, the per-IP limit on consume, no Turnstile on resend, and one outcome log line per
call."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from supertokens_python.recipe.passwordless.interfaces import (
    ConsumeCodePostRestartFlowError,
    CreateCodePostOkResult,
    ResendCodePostRestartFlowError,
)

from oss.src.core.auth import passwordless_guard, rate_limit
from oss.src.core.auth.helper import email_log_ref
from oss.src.core.auth.passwordless_guard import log_passwordless_outcomes
from oss.src.core.auth.rate_limit import (
    AUTH_CODE_RATE_LIMIT_MESSAGE,
    AUTH_CODE_UNAVAILABLE_MESSAGE,
)
from oss.src.core.auth.supertokens import overrides
from oss.src.utils.env import env
from oss.src.utils.exceptions import (
    ServiceUnavailableException,
    TooManyRequestsException,
    UnauthorizedException,
)

TEAM_EMAIL = "founder@agenta.ai"
CUSTOMER_EMAIL = "someone@customer.com"


class _Request:
    def __init__(self, headers: dict[str, str]):
        self._headers = {key.lower(): value for key, value in headers.items()}

    def get_header(self, key: str):
        return self._headers.get(key.lower())


class _FakeRedis:
    """INCR with a first-call EXPIRE, on a clock the test moves by hand."""

    def __init__(self):
        self.now = 0
        self._counts: dict[str, int] = {}
        self._expires_at: dict[str, int] = {}

    async def eval(self, script, numkeys, key, window_seconds):
        if key in self._expires_at and self._expires_at[key] <= self.now:
            del self._counts[key]
            del self._expires_at[key]
        self._counts[key] = self._counts.get(key, 0) + 1
        if self._counts[key] == 1:
            self._expires_at[key] = self.now + int(window_seconds)
        return self._counts[key]

    def keys(self):
        return list(self._counts)


class _DownRedis:
    async def eval(self, *args):
        raise ConnectionError("redis is down")


class _Log:
    def __init__(self):
        self.infos: list[str] = []

    def info(self, message, *args, **kwargs):
        self.infos.append(message % args)

    def warning(self, message, *args, **kwargs):
        pass

    def error(self, message, *args, **kwargs):
        pass


def _device(email):
    return SimpleNamespace(
        email=email,
        pre_auth_session_id="pre",
        failed_code_input_attempt_count=0,
        codes=[],
    )


@pytest.fixture
def redis(monkeypatch):
    fake = _FakeRedis()
    monkeypatch.setattr(rate_limit, "get_cache_engine", lambda: fake)
    return fake


@pytest.fixture
def turnstile(monkeypatch):
    verify = AsyncMock(return_value=None)
    monkeypatch.setattr(overrides, "verify_turnstile_or_raise", verify)
    return verify


@pytest.fixture
def log(monkeypatch):
    fake = _Log()
    monkeypatch.setattr(passwordless_guard, "log", fake)
    return fake


@pytest.fixture(autouse=True)
def _config(monkeypatch):
    monkeypatch.setattr(env.agenta.access, "sso_required_domains", {"agenta.ai"})
    monkeypatch.setattr(env.agenta.access, "signups_paused", False)
    monkeypatch.setattr(env.agenta.access, "trusted_proxy_hops", 2)
    monkeypatch.setattr(env.agenta.access, "trust_cloudflare_ip", False)
    config = env.agenta.auth_code_rate_limit
    monkeypatch.setattr(config, "enabled", True)
    monkeypatch.setattr(config, "window_seconds", 600)
    monkeypatch.setattr(config, "email_requests_per_window", 5)
    monkeypatch.setattr(config, "email_requests_per_day", 20)
    monkeypatch.setattr(config, "device_guesses_per_window", 5)
    monkeypatch.setattr(config, "device_resends_per_window", 3)
    monkeypatch.setattr(config, "email_resends_per_day", 10)
    monkeypatch.setattr(env.agenta, "crypt_key", "test-crypt-key")
    # The per-IP limits have their own tests; keep them out of the way here.
    monkeypatch.setattr(
        overrides, "enforce_auth_code_rate_limit", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        overrides, "enforce_auth_code_consume_rate_limit", AsyncMock(return_value=None)
    )


def _api_options(
    *,
    ip: str = "203.0.113.10",
    device_email: str | None = CUSTOMER_EMAIL,
):
    # The Google load balancer appends the client and its own address at the end.
    headers = {"x-forwarded-for": f"198.51.100.99, {ip}, 34.0.0.1"}
    device = _device(device_email) if device_email else None
    return SimpleNamespace(
        request=_Request(headers),
        recipe_implementation=SimpleNamespace(
            list_codes_by_device_id=AsyncMock(return_value=device),
            list_codes_by_pre_auth_session_id=AsyncMock(return_value=device),
        ),
    )


def _api():
    create_ok = CreateCodePostOkResult(
        device_id="DEVICEid1234567890",
        pre_auth_session_id="pre",
        flow_type="USER_INPUT_CODE",
    )
    implementation = SimpleNamespace(
        create_code_post=AsyncMock(return_value=create_ok),
        resend_code_post=AsyncMock(return_value=SimpleNamespace(status="OK")),
        consume_code_post=AsyncMock(
            return_value=SimpleNamespace(
                status="INCORRECT_USER_INPUT_CODE_ERROR",
                failed_code_input_attempt_count=1,
            )
        ),
    )
    originals = SimpleNamespace(**vars(implementation))
    log_passwordless_outcomes(overrides.override_passwordless_apis(implementation))
    return implementation, originals


async def _create(api, email, **options):
    # The SDK calls create with keyword arguments.
    return await api.create_code_post(
        email=email,
        phone_number=None,
        session=None,
        tenant_id="public",
        api_options=_api_options(**options),
        user_context={},
        should_try_linking_with_session_user=None,
    )


async def _resend(api, device_id="DEVICEid1234567890", **options):
    # The SDK calls resend and consume with positional arguments.
    return await api.resend_code_post(
        device_id, "pre", None, None, "public", _api_options(**options), {}
    )


async def _consume(api, pre_auth_session_id="pre", **options):
    return await api.consume_code_post(
        pre_auth_session_id,
        "123456",
        "DEVICEid1234567890",
        None,
        None,
        None,
        "public",
        _api_options(**options),
        {},
    )


# ---------------------------------------------------------------------------
# Domains that must use single sign-on
# ---------------------------------------------------------------------------


async def test_sso_domain_gets_a_normal_answer_and_no_code(redis, turnstile):
    api, originals = _api()

    result = await _create(api, "  Founder@Agenta.AI ")

    assert isinstance(result, CreateCodePostOkResult)
    assert set(result.to_json()) == {
        "status",
        "deviceId",
        "preAuthSessionId",
        "flowType",
    }
    assert result.to_json()["status"] == "OK"
    assert result.flow_type == "USER_INPUT_CODE"
    assert len(result.device_id) == 44
    assert len(result.pre_auth_session_id) == 43
    # No code is created, so no e-mail is sent.
    originals.create_code_post.assert_not_awaited()
    # The Turnstile check still runs first, as for every address.
    turnstile.assert_awaited_once()


async def test_sso_domain_with_quoted_local_part_gets_no_code(redis, turnstile):
    api, originals = _api()

    result = await _create(api, '"x@customer.com"@Agenta.AI')

    assert isinstance(result, CreateCodePostOkResult)
    originals.create_code_post.assert_not_awaited()


async def test_sso_domain_answers_differ_per_request(redis, turnstile):
    api, _ = _api()

    first = await _create(api, TEAM_EMAIL)
    second = await _create(api, TEAM_EMAIL)

    assert first.device_id != second.device_id
    assert first.pre_auth_session_id != second.pre_auth_session_id


async def test_other_domains_get_a_code(redis, turnstile):
    api, originals = _api()

    await _create(api, CUSTOMER_EMAIL)
    # A subdomain is a different domain.
    await _create(api, "a@mail.agenta.ai")

    assert originals.create_code_post.await_count == 2


async def test_empty_domain_list_refuses_nobody(redis, turnstile, monkeypatch):
    monkeypatch.setattr(env.agenta.access, "sso_required_domains", set())
    api, originals = _api()

    await _create(api, TEAM_EMAIL)

    originals.create_code_post.assert_awaited_once()


async def test_resend_for_sso_domain_device_restarts_the_flow(redis, turnstile):
    api, originals = _api()

    result = await _resend(api, device_email=TEAM_EMAIL)

    assert isinstance(result, ResendCodePostRestartFlowError)
    originals.resend_code_post.assert_not_awaited()


async def test_consume_for_sso_domain_device_restarts_the_flow(redis, turnstile):
    api, originals = _api()

    result = await _consume(api, device_email=TEAM_EMAIL)

    assert isinstance(result, ConsumeCodePostRestartFlowError)
    originals.consume_code_post.assert_not_awaited()


# ---------------------------------------------------------------------------
# Limits per target e-mail and per device
# ---------------------------------------------------------------------------


async def test_code_requests_per_email_ignore_the_client_ip(redis, turnstile):
    api, originals = _api()

    for index in range(5):
        await _create(api, CUSTOMER_EMAIL, ip=f"203.0.113.{index + 1}")

    with pytest.raises(TooManyRequestsException) as excinfo:
        await _create(api, CUSTOMER_EMAIL, ip="203.0.113.99")

    assert excinfo.value.detail == {"message": AUTH_CODE_RATE_LIMIT_MESSAGE}
    assert originals.create_code_post.await_count == 5
    # Another address keeps its own counter.
    await _create(api, "other@customer.com", ip="203.0.113.99")


async def test_resends_are_limited_per_device(redis, turnstile):
    api, originals = _api()

    for _ in range(3):
        await _resend(api)

    with pytest.raises(TooManyRequestsException) as excinfo:
        await _resend(api)

    assert excinfo.value.detail == {"message": AUTH_CODE_RATE_LIMIT_MESSAGE}
    assert originals.resend_code_post.await_count == 3
    # Another device keeps its own counter.
    await _resend(api, device_id="OTHERdevice1234567")


async def test_resends_do_not_use_up_the_code_requests_of_an_address(redis, turnstile):
    api, originals = _api()

    # The most resends a day allows for one address, on several devices.
    for index in range(10):
        await _resend(api, device_id=f"device-{index}")

    # Up to the create window limit. With the 10 resends counted as creates, the first
    # create would refuse.
    for _ in range(5):
        await _create(api, CUSTOMER_EMAIL)

    assert originals.resend_code_post.await_count == 10
    assert originals.create_code_post.await_count == 5


async def test_gmail_forms_share_the_resend_daily_budget(redis, turnstile):
    api, originals = _api()

    # Devices made for different forms of one Gmail mailbox.
    for index in range(10):
        await _resend(
            api,
            device_id=f"device-{index}",
            device_email=GMAIL_FORMS[index % len(GMAIL_FORMS)],
        )

    with pytest.raises(TooManyRequestsException):
        await _resend(api, device_id="device-new", device_email="FirstLast@gmail.com")

    assert originals.resend_code_post.await_count == 10


async def test_resends_per_address_are_limited_per_day(redis, turnstile):
    api, originals = _api()

    # Three per device in each window: the window limit alone allows more.
    for window in range(3):
        for _ in range(3):
            await _resend(api, device_id=f"device-{window}")
        redis.now += 600
    await _resend(api, device_id="device-new")

    with pytest.raises(TooManyRequestsException) as excinfo:
        await _resend(api, device_id="device-newer")

    assert excinfo.value.detail == {"message": AUTH_CODE_RATE_LIMIT_MESSAGE}
    assert originals.resend_code_post.await_count == 10


GMAIL_FORMS = [
    "first.last@gmail.com",
    "firstlast+a@gmail.com",
    "First.Last+b@googlemail.com",
    "f.irstlast@gmail.com",
    "firstlast@googlemail.com",
]


async def test_gmail_forms_share_the_code_request_window_budget(
    redis, turnstile, monkeypatch
):
    warnings = []
    monkeypatch.setattr(
        rate_limit,
        "log",
        SimpleNamespace(
            warning=lambda message, *args, **kwargs: warnings.append(message % args),
            error=lambda *args, **kwargs: None,
        ),
    )
    api, originals = _api()

    for email in GMAIL_FORMS:
        await _create(api, email)

    with pytest.raises(TooManyRequestsException):
        await _create(api, "First.Last+z@googlemail.com")

    assert originals.create_code_post.await_count == 5
    # The limit line names the mailbox the counter counted, not the form typed.
    [warning] = warnings
    assert f"email_ref={email_log_ref('firstlast@gmail.com')} " in warning


async def test_gmail_forms_share_the_code_request_daily_budget(redis, turnstile):
    api, _ = _api()

    for _ in range(4):
        for email in GMAIL_FORMS:
            await _create(api, email)
        redis.now += 600

    with pytest.raises(TooManyRequestsException):
        await _create(api, "first.last+c@googlemail.com")


async def test_plus_forms_on_any_domain_share_the_code_request_budget(redis, turnstile):
    api, originals = _api()

    for index in range(5):
        await _create(api, f"someone+{index}@customer.com")

    with pytest.raises(TooManyRequestsException):
        await _create(api, CUSTOMER_EMAIL)

    assert originals.create_code_post.await_count == 5


async def test_resend_for_an_unknown_device_writes_no_counter(redis, turnstile):
    api, originals = _api()

    response = await _resend(api, device_email=None)

    assert redis.keys() == []
    # The guard answers RESTART_FLOW_ERROR for the unknown device, as SuperTokens does.
    assert isinstance(response, ResendCodePostRestartFlowError)
    originals.resend_code_post.assert_not_awaited()


async def test_code_requests_per_email_per_day(redis, turnstile):
    api, _ = _api()

    for _ in range(4):
        for _ in range(5):
            await _create(api, CUSTOMER_EMAIL)
        redis.now += 600

    with pytest.raises(TooManyRequestsException):
        await _create(api, CUSTOMER_EMAIL)


async def test_guesses_per_device_are_limited(redis, turnstile):
    api, originals = _api()

    for _ in range(5):
        await _consume(api)

    with pytest.raises(TooManyRequestsException):
        await _consume(api)

    assert originals.consume_code_post.await_count == 5


async def test_guesses_on_other_devices_leave_a_device_its_own_guesses(
    redis, turnstile
):
    api, originals = _api()

    # Wrong codes on many devices of one address, more than a day of the old limits.
    for index in range(40):
        await _consume(api, pre_auth_session_id=f"other-device-{index}")

    await _consume(api, pre_auth_session_id="device-with-the-code")

    assert originals.consume_code_post.await_count == 41


async def test_guess_on_unknown_device_restarts_and_writes_no_counter(redis, turnstile):
    api, originals = _api()

    for index in range(20):
        response = await _consume(
            api, pre_auth_session_id=f"unknown-{index}", device_email=None
        )
        assert isinstance(response, ConsumeCodePostRestartFlowError)

    assert redis.keys() == []
    assert originals.consume_code_post.await_count == 0


async def test_code_requests_do_not_use_up_the_ip_budget_for_entering_codes(
    redis, turnstile, monkeypatch
):
    # The real per-IP limiters for this test, for every call from one client IP.
    monkeypatch.setattr(
        overrides,
        "enforce_auth_code_rate_limit",
        rate_limit.enforce_auth_code_rate_limit,
    )
    monkeypatch.setattr(
        overrides,
        "enforce_auth_code_consume_rate_limit",
        rate_limit.enforce_auth_code_consume_rate_limit,
    )
    config = env.agenta.auth_code_rate_limit
    monkeypatch.setattr(config, "requests_per_window", 5)
    monkeypatch.setattr(config, "consume_requests_per_window", 8)
    api, originals = _api()

    # Several people behind one IP use up the request budget.
    for index in range(5):
        await _create(api, f"person-{index}@customer.com")
    with pytest.raises(TooManyRequestsException):
        await _create(api, "person-5@customer.com")

    # Their codes can still be entered, up to the consume budget of the IP.
    for index in range(8):
        await _consume(api, pre_auth_session_id=f"device-{index}")
    with pytest.raises(TooManyRequestsException):
        await _consume(api, pre_auth_session_id="device-8")

    assert originals.consume_code_post.await_count == 8


async def test_consume_checks_the_ip_limit_before_the_device_lookup(
    redis, turnstile, monkeypatch
):
    ip_limit = AsyncMock(
        side_effect=TooManyRequestsException(message=AUTH_CODE_RATE_LIMIT_MESSAGE)
    )
    monkeypatch.setattr(overrides, "enforce_auth_code_consume_rate_limit", ip_limit)
    api, originals = _api()
    api_options = _api_options()

    with pytest.raises(TooManyRequestsException):
        await api.consume_code_post(
            "pre",
            "123456",
            "DEVICEid1234567890",
            None,
            None,
            None,
            "public",
            api_options,
            {},
        )

    assert ip_limit.await_args.kwargs["api_name"] == "consume_code_post"
    api_options.recipe_implementation.list_codes_by_pre_auth_session_id.assert_not_awaited()
    originals.consume_code_post.assert_not_awaited()


async def test_redis_keys_hold_no_address(redis, turnstile):
    api, _ = _api()

    await _create(api, CUSTOMER_EMAIL)
    await _consume(api)

    assert redis.keys()
    assert not [key for key in redis.keys() if "customer" in key]


async def test_redis_down_refuses_code_requests_and_guesses(monkeypatch, turnstile):
    monkeypatch.setattr(rate_limit, "get_cache_engine", lambda: _DownRedis())
    api, originals = _api()

    with pytest.raises(ServiceUnavailableException) as create_error:
        await _create(api, CUSTOMER_EMAIL)
    with pytest.raises(ServiceUnavailableException):
        await _resend(api)
    with pytest.raises(ServiceUnavailableException):
        await _consume(api)

    assert create_error.value.status_code == 503
    assert create_error.value.detail == {"message": AUTH_CODE_UNAVAILABLE_MESSAGE}
    originals.create_code_post.assert_not_awaited()
    originals.resend_code_post.assert_not_awaited()
    originals.consume_code_post.assert_not_awaited()


async def test_disabled_limits_never_touch_redis(monkeypatch, turnstile):
    monkeypatch.setattr(env.agenta.auth_code_rate_limit, "enabled", False)
    monkeypatch.setattr(rate_limit, "get_cache_engine", lambda: _DownRedis())
    api, originals = _api()

    await _create(api, CUSTOMER_EMAIL)
    await _consume(api)

    originals.create_code_post.assert_awaited_once()
    originals.consume_code_post.assert_awaited_once()


# ---------------------------------------------------------------------------
# No Turnstile on resend
# ---------------------------------------------------------------------------


async def test_resend_does_not_need_a_turnstile_token(redis, monkeypatch):
    # The code step of the web app has no Turnstile widget, so a resend has no token.
    monkeypatch.setattr(
        overrides,
        "verify_turnstile_or_raise",
        AsyncMock(side_effect=UnauthorizedException(message="no token")),
    )
    api, originals = _api()

    await _resend(api)

    originals.resend_code_post.assert_awaited_once()


# ---------------------------------------------------------------------------
# One outcome line per call
# ---------------------------------------------------------------------------


async def test_each_call_logs_one_outcome_line(redis, turnstile, log):
    api, _ = _api()

    await _create(api, CUSTOMER_EMAIL)
    await _create(api, TEAM_EMAIL)
    await _resend(api)
    await _consume(api)

    customer_ref = email_log_ref(CUSTOMER_EMAIL)
    team_ref = email_log_ref(TEAM_EMAIL)
    assert log.infos == [
        "[AUTH] Passwordless create_code_post outcome=OK email_domain=customer.com device_id_prefix=DEVICEid failed_attempts=None client_ip=203.0.113.10 email_ref="
        + customer_ref,
        "[AUTH] Passwordless create_code_post outcome=SSO_REQUIRED email_domain=agenta.ai device_id_prefix="
        + log.infos[1].split("device_id_prefix=")[1].split(" ")[0]
        + " failed_attempts=None client_ip=203.0.113.10 email_ref="
        + team_ref,
        "[AUTH] Passwordless resend_code_post outcome=OK email_domain=customer.com device_id_prefix=DEVICEid failed_attempts=None client_ip=203.0.113.10 email_ref="
        + customer_ref,
        "[AUTH] Passwordless consume_code_post outcome=INCORRECT_USER_INPUT_CODE_ERROR email_domain=customer.com device_id_prefix=DEVICEid failed_attempts=1 client_ip=203.0.113.10 email_ref="
        + customer_ref,
    ]
    assert not [line for line in log.infos if "someone" in line or "founder" in line]


async def test_limit_line_names_the_address_by_its_keyed_hash(
    redis, turnstile, monkeypatch
):
    warnings = []
    monkeypatch.setattr(
        rate_limit,
        "log",
        SimpleNamespace(
            warning=lambda message, *args, **kwargs: warnings.append(message % args),
            error=lambda *args, **kwargs: None,
        ),
    )
    api, _ = _api()

    for _ in range(5):
        await _create(api, CUSTOMER_EMAIL)
    with pytest.raises(TooManyRequestsException):
        await _create(api, CUSTOMER_EMAIL)
    for _ in range(5):
        await _consume(api)
    with pytest.raises(TooManyRequestsException):
        await _consume(api)

    assert len(warnings) == 2
    assert all(
        f"email_ref={email_log_ref(CUSTOMER_EMAIL)} client_ip=203.0.113.10 " in w
        for w in warnings
    )
    assert not [w for w in warnings if "someone" in w]


async def test_refused_call_logs_its_status(redis, turnstile, log):
    api, _ = _api()

    for _ in range(5):
        await _consume(api)
    with pytest.raises(TooManyRequestsException):
        await _consume(api)

    assert log.infos[-1].startswith(
        "[AUTH] Passwordless consume_code_post outcome=HTTP_429 email_domain=customer.com"
    )
