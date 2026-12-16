"""AGENTA_ACCESS_SIGNUPS_PAUSED refuses new accounts and lets existing users sign in."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from supertokens_python.recipe.emailpassword.interfaces import (
    SignUpPostNotAllowedResponse,
)
from supertokens_python.recipe.emailpassword.types import FormField
from supertokens_python.recipe.thirdparty.interfaces import (
    SignInUpNotAllowed,
    SignInUpOkResult,
)
from supertokens_python.types import RecipeUserId

from oss.src.core.auth.supertokens import overrides
from oss.src.services.commoners import create_accounts
from oss.src.utils.exceptions import UnauthorizedException

NEW_EMAIL = "new@example.com"
EXISTING_EMAIL = "existing@example.com"


@pytest.fixture
def paused(monkeypatch):
    monkeypatch.setattr(overrides.env.agenta.access, "signups_paused", True)
    monkeypatch.setattr(
        overrides, "enforce_auth_code_rate_limit", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        overrides, "verify_turnstile_or_raise", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(overrides, "guard_create_code", AsyncMock(return_value=None))
    monkeypatch.setattr(overrides, "guard_resend_code", AsyncMock(return_value=None))
    monkeypatch.setattr(
        overrides, "is_auth_info_blocked", AsyncMock(return_value=False)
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
    invited = AsyncMock(return_value=False)
    monkeypatch.setattr(overrides.db_manager, "has_pending_invitation", invited)
    return SimpleNamespace(existing_user=existing_user, invited=invited)


def _api_options():
    return SimpleNamespace(request=SimpleNamespace(get_header=lambda _name: None))


def _passwordless_api():
    original = AsyncMock(return_value=SimpleNamespace(status="OK"))
    resend = AsyncMock(return_value=SimpleNamespace(status="OK"))
    impl = SimpleNamespace(
        create_code_post=original,
        resend_code_post=resend,
        consume_code_post=AsyncMock(),
        _original_resend=resend,
    )
    overrides.override_passwordless_apis(impl)
    return impl, original


async def _create_code(impl, email):
    user_context = {}
    await impl.create_code_post(
        email, None, None, None, "public", _api_options(), user_context
    )
    return user_context


# ---------------------------------------------------------------------------
# E-mail code
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_email_code_answers_new_user_like_others_and_sends_no_email(paused):
    impl, original = _passwordless_api()
    user_context = {}

    result = await impl.create_code_post(
        NEW_EMAIL, None, None, None, "public", _api_options(), user_context
    )

    original.assert_awaited_once()
    assert result.status == "OK"
    assert user_context.get(overrides._SKIP_CODE_EMAIL_KEY) is True


@pytest.mark.asyncio
async def test_email_code_resend_sends_no_email_to_new_user(paused):
    impl, _original = _passwordless_api()
    options = _api_options()
    options.recipe_implementation = SimpleNamespace(
        list_codes_by_device_id=AsyncMock(return_value=SimpleNamespace(email=NEW_EMAIL))
    )
    user_context = {}

    await impl.resend_code_post(
        "device", "pre-auth", None, None, "public", options, user_context
    )

    impl_resend = impl._original_resend
    impl_resend.assert_awaited_once()
    assert user_context.get(overrides._SKIP_CODE_EMAIL_KEY) is True


@pytest.mark.asyncio
async def test_email_code_resend_sends_email_to_existing_user(paused):
    impl, _original = _passwordless_api()
    options = _api_options()
    options.recipe_implementation = SimpleNamespace(
        list_codes_by_device_id=AsyncMock(
            return_value=SimpleNamespace(email=EXISTING_EMAIL)
        )
    )
    user_context = {}

    await impl.resend_code_post(
        "device", "pre-auth", None, None, "public", options, user_context
    )

    assert overrides._SKIP_CODE_EMAIL_KEY not in user_context


async def _sent_code_emails():
    await asyncio.gather(*list(overrides._code_email_tasks))


@pytest.mark.asyncio
async def test_code_email_is_skipped_only_when_marked():
    send_email = AsyncMock()
    delivery = overrides.override_passwordless_email_delivery(
        SimpleNamespace(send_email=send_email)
    )

    await delivery.send_email("vars", {overrides._SKIP_CODE_EMAIL_KEY: True})
    await _sent_code_emails()
    send_email.assert_not_awaited()

    await delivery.send_email("vars", {})
    await _sent_code_emails()
    send_email.assert_awaited_once_with("vars", {})


@pytest.mark.asyncio
async def test_failed_code_email_does_not_change_the_answer():
    delivery = overrides.override_passwordless_email_delivery(
        SimpleNamespace(send_email=AsyncMock(side_effect=RuntimeError("down")))
    )

    await delivery.send_email("vars", {})
    await _sent_code_emails()


def _real_passwordless_api(monkeypatch, sent, send_email=None):
    """The SDK's own create and resend handlers, with our overrides, the core replaced."""
    from supertokens_python.recipe.passwordless.api import (
        implementation as st_implementation,
    )
    from supertokens_python.recipe.passwordless.api.implementation import (
        APIImplementation,
    )
    from supertokens_python.recipe.passwordless.utils import ContactEmailOnlyConfig

    async def get_passwordless_user(_tenant_id, _user_context, account_info):
        if account_info.email != EXISTING_EMAIL:
            return None
        return SimpleNamespace(
            user=SimpleNamespace(id="existing"),
            login_method=SimpleNamespace(verified=True),
        )

    pre_auth_checks = AsyncMock(
        return_value=st_implementation.OkResponse(
            valid_factor_ids=["otp-email"], is_first_factor=True
        )
    )
    monkeypatch.setattr(
        st_implementation,
        "get_passwordless_user_by_account_info",
        get_passwordless_user,
    )
    monkeypatch.setattr(st_implementation, "pre_auth_checks", pre_auth_checks)

    async def create_code(**_kwargs):
        return SimpleNamespace(
            device_id="device",
            pre_auth_session_id="pre-auth",
            user_input_code="123456",
            link_code="link",
            code_life_time=900000,
        )

    async def record(template_vars, _user_context):
        sent.append(template_vars.email)

    delivery = overrides.override_passwordless_email_delivery(
        SimpleNamespace(send_email=send_email or record)
    )
    options = SimpleNamespace(
        request=SimpleNamespace(get_header=lambda _name: None),
        config=SimpleNamespace(
            flow_type="USER_INPUT_CODE",
            contact_config=ContactEmailOnlyConfig(),
            get_custom_user_input_code=None,
        ),
        recipe_implementation=SimpleNamespace(create_code=create_code),
        email_delivery=SimpleNamespace(ingredient_interface_impl=delivery),
    )
    options.pre_auth_checks = pre_auth_checks
    return overrides.override_passwordless_apis(APIImplementation()), options


@pytest.mark.asyncio
async def test_code_request_answer_is_the_same_for_new_and_existing_addresses(
    paused, monkeypatch
):
    sent = []
    api, options = _real_passwordless_api(monkeypatch, sent)

    answers = []
    for email in (NEW_EMAIL, EXISTING_EMAIL):
        result = await api.create_code_post(
            email, None, None, None, "public", options, {}
        )
        answers.append(result.to_json())
    await _sent_code_emails()

    assert answers[0] == answers[1]
    assert answers[0]["status"] == "OK"
    assert sent == [EXISTING_EMAIL]
    sign_up_flags = [
        call.kwargs["is_sign_up"] for call in options.pre_auth_checks.await_args_list
    ]
    assert sign_up_flags == [True, False]


@pytest.mark.asyncio
async def test_code_request_answers_before_the_email_is_sent(paused, monkeypatch):
    release = asyncio.Event()
    sent = []

    async def held_send(template_vars, _user_context):
        await release.wait()
        sent.append(template_vars.email)

    api, options = _real_passwordless_api(monkeypatch, sent, send_email=held_send)

    result = await asyncio.wait_for(
        api.create_code_post(EXISTING_EMAIL, None, None, None, "public", options, {}),
        timeout=1,
    )

    assert result.status == "OK"
    assert sent == []
    release.set()
    await _sent_code_emails()
    assert sent == [EXISTING_EMAIL]


@pytest.mark.asyncio
async def test_pending_code_emails_are_drained():
    release = asyncio.Event()
    sent = []

    async def held_send(template_vars, _user_context):
        await release.wait()
        sent.append(template_vars)

    delivery = overrides.override_passwordless_email_delivery(
        SimpleNamespace(send_email=held_send)
    )
    await delivery.send_email("vars", {})
    asyncio.get_running_loop().call_later(0.05, release.set)

    await overrides.drain_code_emails(timeout=2)

    assert sent == ["vars"]


@pytest.mark.asyncio
async def test_email_code_lets_existing_user_sign_in(paused):
    impl, original = _passwordless_api()

    user_context = await _create_code(impl, "  Existing@Example.com ")

    original.assert_awaited_once()
    assert overrides._SKIP_CODE_EMAIL_KEY not in user_context


@pytest.mark.asyncio
async def test_email_code_lets_invited_new_user_in(paused):
    paused.invited.return_value = True
    impl, original = _passwordless_api()

    user_context = await _create_code(impl, NEW_EMAIL)

    original.assert_awaited_once()
    assert overrides._SKIP_CODE_EMAIL_KEY not in user_context


@pytest.mark.asyncio
async def test_email_code_lets_new_user_in_when_not_paused(paused, monkeypatch):
    monkeypatch.setattr(overrides.env.agenta.access, "signups_paused", False)
    impl, original = _passwordless_api()

    user_context = await _create_code(impl, NEW_EMAIL)

    original.assert_awaited_once()
    assert overrides._SKIP_CODE_EMAIL_KEY not in user_context


# ---------------------------------------------------------------------------
# E-mail and password
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_password_sign_up_refuses_new_user(paused):
    original = AsyncMock()
    impl = SimpleNamespace(
        sign_up_post=original,
        sign_in_post=AsyncMock(),
        generate_password_reset_token_post=AsyncMock(),
    )
    overrides.override_emailpassword_apis(impl)

    result = await impl.sign_up_post(
        [FormField("email", NEW_EMAIL), FormField("password", "Pass12345!")],
        "public",
        None,
        None,
        _api_options(),
        {},
    )

    assert isinstance(result, SignUpPostNotAllowedResponse)
    assert result.reason == overrides.SIGNUPS_PAUSED_MESSAGE
    original.assert_not_awaited()


# ---------------------------------------------------------------------------
# Google, GitHub and organization SSO
# ---------------------------------------------------------------------------


def _thirdparty(email: str, third_party_id: str):
    st_user = SimpleNamespace(id="st-uid", emails=[email], login_methods=[])
    original = AsyncMock(
        return_value=SignInUpOkResult(
            user=st_user,
            recipe_user_id=RecipeUserId("st-uid"),
            created_new_recipe_user=True,
            oauth_tokens={},
            raw_user_info_from_provider={},
        )
    )
    impl = SimpleNamespace(sign_in_up=original, get_provider=AsyncMock())
    overrides.override_thirdparty_functions(impl)
    return impl, original


async def _sign_in_up(impl, email: str, third_party_id: str):
    return await impl.sign_in_up(
        third_party_id=third_party_id,
        third_party_user_id="sub-1",
        email=email,
        is_verified=True,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context={},
    )


@pytest.fixture
def thirdparty_mocks(monkeypatch):
    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[])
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
    monkeypatch.setattr(overrides.auth_service, "enforce_domain_policies", AsyncMock())
    monkeypatch.setattr(
        overrides.auth_service, "is_sso_email_allowed", AsyncMock(return_value=True)
    )
    create_account = AsyncMock(return_value=False)
    monkeypatch.setattr(overrides, "_create_account", create_account)
    return create_account


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["google", "github"])
async def test_social_refuses_new_user(paused, thirdparty_mocks, provider):
    impl, original = _thirdparty(NEW_EMAIL, provider)

    result = await _sign_in_up(impl, NEW_EMAIL, provider)

    assert isinstance(result, SignInUpNotAllowed)
    assert result.reason == overrides.SIGNUPS_PAUSED_MESSAGE
    original.assert_not_awaited()


@pytest.mark.asyncio
async def test_social_first_sign_in_of_existing_email_is_allowed(
    paused, thirdparty_mocks
):
    impl, original = _thirdparty(EXISTING_EMAIL, "google")

    result = await _sign_in_up(impl, EXISTING_EMAIL, "google")

    assert isinstance(result, SignInUpOkResult)
    original.assert_awaited_once()


@pytest.mark.asyncio
async def test_org_sso_lets_new_user_in(paused, thirdparty_mocks):
    impl, original = _thirdparty(NEW_EMAIL, "sso:acme:okta")

    result = await _sign_in_up(impl, NEW_EMAIL, "sso:acme:okta")

    assert isinstance(result, SignInUpOkResult)
    original.assert_awaited_once()
    assert thirdparty_mocks.await_args.kwargs["via_org_sso"] is True


# ---------------------------------------------------------------------------
# Account creation (the last check every sign-in method goes through)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_create_account_refuses_new_user(paused, monkeypatch):
    create = AsyncMock()
    monkeypatch.setattr(overrides, "create_accounts", create)

    with pytest.raises(UnauthorizedException) as raised:
        await overrides._create_account(NEW_EMAIL, "st-uid")

    assert raised.value.detail["message"] == overrides.SIGNUPS_PAUSED_MESSAGE
    create.assert_not_awaited()


@pytest.mark.asyncio
async def test_create_account_skips_existing_user(paused, monkeypatch):
    create = AsyncMock()
    monkeypatch.setattr(overrides, "create_accounts", create)

    assert await overrides._create_account(EXISTING_EMAIL, "st-uid") is False
    create.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("invited,via_org_sso", [(True, False), (False, True)])
async def test_create_account_admits_invited_or_sso_user_without_personal_org(
    paused, monkeypatch, invited, via_org_sso
):
    paused.invited.return_value = invited
    create = AsyncMock(return_value=SimpleNamespace(id=uuid4()))
    monkeypatch.setattr(overrides, "create_accounts", create)
    monkeypatch.setattr(overrides, "_load_posthog", AsyncMock(return_value=None))

    assert (
        await overrides._create_account(NEW_EMAIL, "st-uid", via_org_sso=via_org_sso)
        is True
    )
    assert create.await_args.kwargs["create_personal_organization"] is False


@pytest.mark.asyncio
async def test_create_accounts_skips_personal_org_when_asked():
    user = SimpleNamespace(id=uuid4(), uid="st-uid")
    with (
        patch(
            "oss.src.services.commoners.acquire_lock",
            new_callable=AsyncMock,
            return_value="lock",
        ),
        patch(
            "oss.src.services.commoners.release_lock",
            new_callable=AsyncMock,
            return_value=True,
        ),
        patch(
            "oss.src.services.commoners.db_manager.get_user_with_email",
            new_callable=AsyncMock,
            return_value=None,
        ),
        patch(
            "oss.src.services.commoners.create_new_user",
            new_callable=AsyncMock,
            return_value=user,
        ),
        patch(
            "oss.src.services.commoners.db_manager.get_user_organizations",
            new_callable=AsyncMock,
            return_value=[],
        ),
        patch(
            "oss.src.services.commoners.create_organization_for_signup",
            new_callable=AsyncMock,
        ) as create_org,
        patch("oss.src.utils.emailing.add_contact", new_callable=AsyncMock),
    ):
        await create_accounts(
            {"uid": "st-uid", "email": NEW_EMAIL},
            create_personal_organization=False,
        )

    create_org.assert_not_awaited()


def test_passwordless_recipe_uses_the_code_email_override(monkeypatch):
    from oss.src.core.auth.supertokens import config

    captured = {}

    def passwordless_init(**kwargs):
        captured.update(kwargs)
        return "passwordless"

    monkeypatch.setattr(type(config.env.auth), "validate_config", lambda _self: None)
    monkeypatch.setattr(type(config.env.auth), "email_method", "otp")
    monkeypatch.setattr(config.passwordless, "init", passwordless_init)
    monkeypatch.setattr(config.thirdparty, "init", lambda **_kwargs: "thirdparty")
    monkeypatch.setattr(config, "init", lambda **_kwargs: None)

    config.init_supertokens()

    assert (
        captured["email_delivery"].override
        is overrides.override_passwordless_email_delivery
    )


@pytest.fixture
def small_code_email_limits(monkeypatch):
    monkeypatch.setattr(overrides, "_CODE_EMAIL_MAX_PENDING", 3)
    monkeypatch.setattr(overrides, "_CODE_EMAIL_SEND_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(overrides, "_code_email_slots", asyncio.Semaphore(2))
    yield
    for task in list(overrides._code_email_tasks):
        task.cancel()


def _held_delivery(release, started, sent):
    async def held_send(template_vars, _user_context):
        started.append(template_vars)
        await release.wait()
        sent.append(template_vars)

    return overrides.override_passwordless_email_delivery(
        SimpleNamespace(send_email=held_send)
    )


@pytest.mark.asyncio
async def test_code_emails_are_sent_two_at_a_time(small_code_email_limits):
    release, started, sent = asyncio.Event(), [], []
    delivery = _held_delivery(release, started, sent)

    for index in range(3):
        await delivery.send_email(index, {})
    await asyncio.sleep(0.01)

    assert started == [0, 1]
    release.set()
    await _sent_code_emails()
    assert sorted(sent) == [0, 1, 2]


@pytest.mark.asyncio
async def test_code_email_above_the_pending_limit_is_dropped(small_code_email_limits):
    release, started, sent = asyncio.Event(), [], []
    delivery = _held_delivery(release, started, sent)

    for index in range(4):
        await delivery.send_email(index, {})

    assert len(overrides._code_email_tasks) == 3
    release.set()
    await _sent_code_emails()
    assert sorted(sent) == [0, 1, 2]


@pytest.mark.asyncio
async def test_slow_code_email_times_out_and_frees_its_slot(small_code_email_limits):
    release, started, sent = asyncio.Event(), [], []
    delivery = _held_delivery(release, started, sent)

    for index in range(2):
        await delivery.send_email(index, {})
    await asyncio.wait_for(_sent_code_emails(), timeout=1)

    assert sent == []
    assert not overrides._code_email_tasks
    release.set()
    await delivery.send_email(2, {})
    await _sent_code_emails()
    assert sent == [2]


@pytest.mark.asyncio
async def test_drain_returns_after_its_timeout(small_code_email_limits, monkeypatch):
    monkeypatch.setattr(overrides, "_CODE_EMAIL_SEND_TIMEOUT_SECONDS", 60)
    release, started, sent = asyncio.Event(), [], []
    delivery = _held_delivery(release, started, sent)
    await delivery.send_email("held", {})

    await asyncio.wait_for(overrides.drain_code_emails(timeout=0.05), timeout=1)

    assert sent == []


def test_api_shutdown_drains_code_emails():
    import ast
    from pathlib import Path

    routers = Path(__file__).resolve().parents[5] / "entrypoints" / "routers.py"
    lifespan = next(
        node
        for node in ast.walk(ast.parse(routers.read_text()))
        if isinstance(node, ast.AsyncFunctionDef) and node.name == "lifespan"
    )

    yield_line = next(
        node.lineno for node in ast.walk(lifespan) if isinstance(node, ast.Yield)
    )
    drain_lines = [
        node.lineno
        for node in ast.walk(lifespan)
        if isinstance(node, ast.Await)
        and isinstance(node.value, ast.Call)
        and isinstance(node.value.func, ast.Name)
        and node.value.func.id == "drain_code_emails"
    ]
    assert drain_lines and min(drain_lines) > yield_line


class _LogRecorder:
    def __init__(self):
        self.lines = []

    def _record(self, message, *args, **fields):
        self.lines.append((message, args, fields))

    info = warning = error = _record


_CODE = "481516"
_PRE_AUTH = "preauthsessionid-full-value"


def _template_vars():
    return SimpleNamespace(
        email=EXISTING_EMAIL, user_input_code=_CODE, pre_auth_session_id=_PRE_AUTH
    )


@pytest.mark.asyncio
async def test_code_email_log_lines_name_the_caller_and_never_the_address_or_code(
    paused, small_code_email_limits, monkeypatch
):
    recorder = _LogRecorder()
    monkeypatch.setattr(overrides, "log", recorder)
    options = SimpleNamespace(request=SimpleNamespace(get_header=lambda _name: None))
    monkeypatch.setattr(overrides, "get_client_ip", lambda _request: "client-ip")

    async def failing(_template_vars, _user_context):
        raise RuntimeError(f"refused {EXISTING_EMAIL} {_CODE}")

    async def held(_template_vars, _user_context):
        await asyncio.Event().wait()

    # paused sign-up: skipped
    skip_context = {}
    await overrides._prepare_code_email(
        email=NEW_EMAIL,
        api_name="create_code_post",
        tenant_id="public",
        api_options=options,
        user_context=skip_context,
    )
    # failure, timeout and cancel
    for send in (failing, held, held):
        context = {}
        await overrides._prepare_code_email(
            email=EXISTING_EMAIL,
            api_name="create_code_post",
            tenant_id="public",
            api_options=options,
            user_context=context,
        )
        delivery = overrides.override_passwordless_email_delivery(
            SimpleNamespace(send_email=send)
        )
        await delivery.send_email(_template_vars(), context)
    # the two held sends end at the short send timeout
    await asyncio.wait_for(_sent_code_emails(), timeout=1)
    monkeypatch.setattr(overrides, "_CODE_EMAIL_SEND_TIMEOUT_SECONDS", 60)
    await delivery.send_email(_template_vars(), context)
    await asyncio.sleep(0.1)
    for task in list(overrides._code_email_tasks):
        task.cancel()
    await asyncio.gather(*list(overrides._code_email_tasks), return_exceptions=True)
    # drop
    monkeypatch.setattr(overrides, "_CODE_EMAIL_MAX_PENDING", 0)
    await delivery.send_email(_template_vars(), context)

    messages = [message for message, _args, _fields in recorder.lines]
    for expected in ("skipped", "failed", "cancelled", "dropped"):
        assert any(expected in message for message in messages), expected
    error_types = [fields.get("error_type") for _m, _a, fields in recorder.lines]
    assert "TimeoutError" in error_types
    assert "RuntimeError" in error_types
    for message, args, fields in recorder.lines:
        assert fields["client_ip"] == "client-ip"
        assert fields["tenant_id"] == "public"
        assert fields["api_name"] == "create_code_post"
        text = " ".join([message, *map(str, args), *map(str, fields.values())])
        for secret in (EXISTING_EMAIL, NEW_EMAIL, _CODE, _PRE_AUTH):
            assert secret not in text
