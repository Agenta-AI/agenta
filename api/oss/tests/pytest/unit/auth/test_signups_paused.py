"""On Agenta cloud, AGENTA_ACCESS_SIGNUPS_PAUSED refuses new accounts and lets existing
users sign in. Other installs ignore it."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from datetime import datetime, timezone
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from supertokens_python.recipe.emailpassword.interfaces import (
    SignInOkResult as EmailPasswordSignInOkResult,
    SignInPostNotAllowedResponse,
    SignUpOkResult as EmailPasswordSignUpOkResult,
    SignUpPostNotAllowedResponse,
)
from supertokens_python.recipe.emailpassword.types import FormField
from supertokens_python.recipe.passwordless.interfaces import (
    ConsumeCodeOkResult,
    SignInUpPostNotAllowedResponse,
)
from supertokens_python.recipe.thirdparty.interfaces import (
    SignInUpNotAllowed,
    SignInUpOkResult,
)
from supertokens_python.types import RecipeUserId

from oss.src.core.auth.supertokens import overrides
from oss.src.services.commoners import create_accounts
from oss.src.services import db_manager
from oss.src.services.db_manager import (
    has_pending_invitation as real_has_pending_invitation,
)
from oss.src.services.db_manager import pending_invitation_query
from oss.src.utils.env import _parse_fail_closed_bool_env
from oss.src.utils.exceptions import UnauthorizedException

NEW_EMAIL = "new@example.com"
EXISTING_EMAIL = "existing@example.com"


@pytest.fixture
def paused(monkeypatch):
    monkeypatch.setattr(overrides.env.agenta.access, "signups_paused", True)
    monkeypatch.setattr(overrides, "is_cloud", lambda: True)
    monkeypatch.setattr(
        overrides, "enforce_auth_code_rate_limit", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        overrides, "verify_turnstile_or_raise", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(overrides, "guard_create_code", AsyncMock(return_value=None))
    monkeypatch.setattr(overrides, "guard_resend_code", AsyncMock(return_value=None))
    monkeypatch.setattr(
        overrides, "enforce_auth_code_consume_rate_limit", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(overrides, "guard_consume_code", AsyncMock(return_value=None))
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


def _emailpassword_api(**handlers):
    """A stand-in for the SuperTokens email-password API, with the given handlers."""
    return SimpleNamespace(
        **{
            "sign_up_post": AsyncMock(),
            "sign_in_post": AsyncMock(),
            "generate_password_reset_token_post": AsyncMock(),
            **handlers,
        }
    )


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
# Edition
# ---------------------------------------------------------------------------


def test_pause_is_off_outside_cloud_with_the_variable_set(paused, monkeypatch):
    monkeypatch.setattr(overrides, "is_cloud", lambda: False)

    assert overrides.env.agenta.access.signups_paused is True
    assert overrides._signups_paused() is False


def test_pause_is_on_in_cloud_with_the_variable_set(paused):
    assert overrides._signups_paused() is True


@pytest.mark.asyncio
async def test_email_code_lets_new_user_in_outside_cloud(paused, monkeypatch):
    monkeypatch.setattr(overrides, "is_cloud", lambda: False)
    impl, original = _passwordless_api()

    await _create_code(impl, NEW_EMAIL)

    original.assert_awaited_once()


@pytest.mark.asyncio
async def test_create_account_creates_new_user_outside_cloud(paused, monkeypatch):
    monkeypatch.setattr(overrides, "is_cloud", lambda: False)
    create = AsyncMock(return_value=SimpleNamespace(id=uuid4()))
    monkeypatch.setattr(overrides, "create_accounts", create)
    monkeypatch.setattr(overrides, "_load_posthog", AsyncMock(return_value=None))

    assert (
        await overrides._create_account(NEW_EMAIL, "st-uid", method="email:otp") is True
    )
    assert create.await_args.kwargs["create_personal_organization"] is True
    paused.invited.assert_not_awaited()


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
        list_codes_by_device_id=AsyncMock(
            return_value=SimpleNamespace(
                email=NEW_EMAIL, pre_auth_session_id="pre-auth"
            )
        )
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
            return_value=SimpleNamespace(
                email=EXISTING_EMAIL, pre_auth_session_id="pre-auth"
            )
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
        await overrides._create_account(NEW_EMAIL, "st-uid", method="email:otp")

    assert raised.value.detail["message"] == overrides.SIGNUPS_PAUSED_MESSAGE
    create.assert_not_awaited()


@pytest.mark.asyncio
async def test_create_account_skips_existing_user(paused, monkeypatch):
    create = AsyncMock()
    monkeypatch.setattr(overrides, "create_accounts", create)

    assert (
        await overrides._create_account(EXISTING_EMAIL, "st-uid", method="email:otp")
        is False
    )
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
        await overrides._create_account(
            NEW_EMAIL, "st-uid", method="email:otp", via_org_sso=via_org_sso
        )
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
    overrides._prepare_code_email(
        refused=True,
        api_name="create_code_post",
        tenant_id="public",
        api_options=options,
        user_context=skip_context,
    )
    # failure, timeout and cancel
    for send in (failing, held, held):
        context = {}
        overrides._prepare_code_email(
            refused=False,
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


# ---------------------------------------------------------------------------
# The rule: an address without one valid domain part is refused
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("email", ["alice", "a@b@example.com", "alice@", None])
async def test_rule_refuses_address_without_a_domain(paused, email):
    assert await overrides._is_signup_refused(email, method="email:otp") is True


@pytest.mark.asyncio
async def test_rule_admits_any_address_when_not_paused(paused, monkeypatch):
    monkeypatch.setattr(overrides.env.agenta.access, "signups_paused", False)

    assert await overrides._is_signup_refused("alice", method="email:otp") is False
    assert await overrides._is_signup_refused(NEW_EMAIL, method="email:otp") is False


@pytest.mark.asyncio
async def test_password_sign_up_refuses_address_without_a_domain(paused):
    original = AsyncMock()
    impl = _emailpassword_api(sign_up_post=original)
    overrides.override_emailpassword_apis(impl)

    result = await impl.sign_up_post(
        [FormField("email", "alice"), FormField("password", "Pass12345!")],
        "public",
        None,
        None,
        _api_options(),
        {},
    )

    assert isinstance(result, SignUpPostNotAllowedResponse)
    original.assert_not_awaited()


# ---------------------------------------------------------------------------
# One log line per refusal, with the domain only
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_refusal_writes_one_log_line_without_the_full_address(
    paused, monkeypatch
):
    log = MagicMock()
    monkeypatch.setattr(overrides, "log", log)
    impl, _original = _passwordless_api()
    options = SimpleNamespace(
        request=SimpleNamespace(
            get_header=lambda name: "203.0.113.7" if name == "x-forwarded-for" else None
        )
    )

    await impl.create_code_post(NEW_EMAIL, None, None, None, "public", options, {})

    refusals = [
        call
        for call in log.warning.call_args_list
        if "rule=signups_paused" in call.args[0]
    ]
    assert len(refusals) == 1
    args = refusals[0].args
    assert args[1:] == ("email:otp", "example.com", "203.0.113.7", False)
    assert all(NEW_EMAIL not in str(arg) for arg in args)


# ---------------------------------------------------------------------------
# A refused sign-up leaves no login behind
# ---------------------------------------------------------------------------


def _consume_api(device_email, device_pre_auth_session_id="pre-auth"):
    original = AsyncMock(return_value=SimpleNamespace(status="OK"))
    device = (
        SimpleNamespace(
            email=device_email, pre_auth_session_id=device_pre_auth_session_id
        )
        if device_email
        else None
    )
    list_codes = AsyncMock(return_value=device)
    list_codes_by_device = AsyncMock(return_value=device)
    impl = SimpleNamespace(
        create_code_post=AsyncMock(),
        resend_code_post=AsyncMock(return_value=SimpleNamespace(status="OK")),
        consume_code_post=original,
    )
    impl.original_resend = impl.resend_code_post
    overrides.override_passwordless_apis(impl)
    options = SimpleNamespace(
        request=SimpleNamespace(get_header=lambda _name: None),
        recipe_implementation=SimpleNamespace(
            list_codes_by_pre_auth_session_id=list_codes,
            list_codes_by_device_id=list_codes_by_device,
        ),
    )
    return impl, original, options, list_codes


async def _consume(impl, options):
    return await impl.consume_code_post(
        "pre-auth", "123456", "device", None, None, None, "public", options, {}
    )


@pytest.mark.asyncio
async def test_code_of_a_refused_address_goes_to_the_code_check(paused):
    # No pause check before the code check: a wrong code gets the answer of the
    # code check, as for every other address.
    impl, original, options, _ = _consume_api(NEW_EMAIL)
    original.return_value = SimpleNamespace(status="INCORRECT_USER_INPUT_CODE_ERROR")

    result = await _consume(impl, options)

    assert result.status == "INCORRECT_USER_INPUT_CODE_ERROR"
    original.assert_awaited_once()
    paused.invited.assert_not_awaited()


@pytest.mark.asyncio
async def test_code_of_existing_user_is_consumed(paused):
    impl, original, options, _ = _consume_api(EXISTING_EMAIL)

    await _consume(impl, options)

    original.assert_awaited_once()


@pytest.mark.asyncio
async def test_resend_reads_no_code_for_the_pause_when_not_paused(paused, monkeypatch):
    monkeypatch.setattr(overrides.env.agenta.access, "signups_paused", False)
    impl, _original, options, _ = _consume_api(NEW_EMAIL)

    _result, user_context = await _resend(impl, options)

    options.recipe_implementation.list_codes_by_device_id.assert_not_awaited()
    impl.original_resend.assert_awaited_once()
    assert overrides._SKIP_CODE_EMAIL_KEY not in user_context


@pytest.mark.asyncio
async def test_consume_answers_not_allowed_when_the_account_step_refuses(paused):
    # A correct code of an address the pause refuses: a code sent before the pause,
    # or to an invitation that ended since. The account step raises.
    impl, original, options, _ = _consume_api(NEW_EMAIL)
    original.side_effect = overrides.SignupsPausedError()

    result = await _consume(impl, options)

    assert isinstance(result, SignInUpPostNotAllowedResponse)
    assert result.reason == overrides.SIGNUPS_PAUSED_MESSAGE


def _consume_result(created_new_recipe_user: bool):
    return ConsumeCodeOkResult(
        created_new_recipe_user=created_new_recipe_user,
        user=SimpleNamespace(id="st-uid", emails=[NEW_EMAIL]),
        recipe_user_id=RecipeUserId("st-recipe-uid"),
        consumed_device=SimpleNamespace(),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("created_new_recipe_user", [True, False])
async def test_recipe_consume_removes_only_a_new_login_on_refusal(
    paused, monkeypatch, created_new_recipe_user
):
    remove = AsyncMock()
    monkeypatch.setattr(overrides, "_remove_refused_login", remove)
    impl = SimpleNamespace(
        create_code=AsyncMock(),
        consume_code=AsyncMock(return_value=_consume_result(created_new_recipe_user)),
    )
    overrides.override_passwordless_functions(impl)

    with pytest.raises(overrides.SignupsPausedError):
        await impl.consume_code(
            "pre-auth", "123456", "device", None, None, None, "public", {}
        )

    if created_new_recipe_user:
        remove.assert_awaited_once()
        assert remove.await_args.args[0].get_as_string() == "st-recipe-uid"
    else:
        remove.assert_not_awaited()


@pytest.mark.asyncio
async def test_recipe_password_sign_up_removes_the_new_login_on_refusal(
    paused, monkeypatch
):
    remove = AsyncMock()
    monkeypatch.setattr(overrides, "_remove_refused_login", remove)
    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[])
    )
    original_sign_up = AsyncMock(
        return_value=EmailPasswordSignUpOkResult(
            user=SimpleNamespace(id="st-uid"),
            recipe_user_id=RecipeUserId("st-recipe-uid"),
        )
    )
    impl = SimpleNamespace(
        sign_in=AsyncMock(),
        sign_up=original_sign_up,
        consume_password_reset_token=AsyncMock(),
    )
    overrides.override_emailpassword_functions(impl)

    with pytest.raises(overrides.SignupsPausedError):
        await impl.sign_up("alice", "Pass12345!", "public", None, None, {})

    original_sign_up.assert_awaited_once()
    remove.assert_awaited_once()


@pytest.mark.asyncio
async def test_recipe_password_sign_in_keeps_the_existing_login_on_refusal(
    paused, monkeypatch
):
    remove = AsyncMock()
    monkeypatch.setattr(overrides, "_remove_refused_login", remove)
    impl = SimpleNamespace(
        sign_in=AsyncMock(
            return_value=EmailPasswordSignInOkResult(
                user=SimpleNamespace(id="st-uid", login_methods=[]),
                recipe_user_id=RecipeUserId("st-recipe-uid"),
            )
        ),
        sign_up=AsyncMock(),
        consume_password_reset_token=AsyncMock(),
    )
    overrides.override_emailpassword_functions(impl)

    with pytest.raises(overrides.SignupsPausedError):
        await impl.sign_in(NEW_EMAIL, "Pass12345!", "public", None, None, {})

    remove.assert_not_awaited()


@pytest.mark.asyncio
async def test_password_sign_in_answers_not_allowed_on_refusal(paused):
    original = AsyncMock(side_effect=overrides.SignupsPausedError())
    impl = _emailpassword_api(sign_in_post=original)
    overrides.override_emailpassword_apis(impl)

    result = await impl.sign_in_post(
        [FormField("email", "alice"), FormField("password", "Pass12345!")],
        "public",
        None,
        None,
        _api_options(),
        {},
    )

    assert isinstance(result, SignInPostNotAllowedResponse)
    assert result.reason == overrides.SIGNUPS_PAUSED_MESSAGE


@pytest.mark.asyncio
async def test_password_sign_up_answers_not_allowed_when_the_account_step_refuses(
    paused,
):
    paused.invited.return_value = True
    original = AsyncMock(side_effect=overrides.SignupsPausedError())
    impl = _emailpassword_api(sign_up_post=original)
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


@pytest.mark.asyncio
@pytest.mark.parametrize("created_new_recipe_user", [True, False])
async def test_thirdparty_removes_only_a_new_login_on_refusal(
    paused, thirdparty_mocks, monkeypatch, created_new_recipe_user
):
    paused.invited.return_value = True
    thirdparty_mocks.side_effect = overrides.SignupsPausedError()
    remove = AsyncMock()
    monkeypatch.setattr(overrides, "_remove_refused_login", remove)
    impl, original = _thirdparty(NEW_EMAIL, "google")
    original.return_value.created_new_recipe_user = created_new_recipe_user

    result = await _sign_in_up(impl, NEW_EMAIL, "google")

    assert isinstance(result, SignInUpNotAllowed)
    assert result.reason == overrides.SIGNUPS_PAUSED_MESSAGE
    if created_new_recipe_user:
        remove.assert_awaited_once()
    else:
        remove.assert_not_awaited()


# ---------------------------------------------------------------------------
# The pending invitation query
# ---------------------------------------------------------------------------


def test_pending_invitation_query_filters_email_used_and_expiry():
    from sqlalchemy.dialects import postgresql

    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    compiled = pending_invitation_query("  New@Example.COM ", now).compile(
        dialect=postgresql.dialect()
    )
    sql = " ".join(str(compiled).split())

    assert "lower(project_invitations.email) = %(lower_1)s" in sql
    assert compiled.params["lower_1"] == "new@example.com"
    assert "project_invitations.used IS NOT true" in sql
    assert (
        "(project_invitations.expiration_date IS NULL OR "
        "project_invitations.expiration_date > %(expiration_date_1)s)"
    ) in sql
    assert compiled.params["expiration_date_1"] == now


# ---------------------------------------------------------------------------
# Resending a code
# ---------------------------------------------------------------------------


async def _resend(impl, options):
    user_context = {}
    result = await impl.resend_code_post(
        "device", "pre-auth", None, None, "public", options, user_context
    )
    return result, user_context


def _assert_normal_resend_without_email(impl, result, user_context):
    # The answer of the SuperTokens resend, as for every other address, and no e-mail.
    impl.original_resend.assert_awaited_once()
    assert result is impl.original_resend.return_value
    assert user_context.get(overrides._SKIP_CODE_EMAIL_KEY) is True


@pytest.mark.asyncio
async def test_resend_sends_no_email_for_a_code_sent_before_the_pause(paused):
    impl, _original, options, _ = _consume_api(NEW_EMAIL)

    result, user_context = await _resend(impl, options)

    _assert_normal_resend_without_email(impl, result, user_context)


@pytest.mark.asyncio
async def test_resend_sends_no_email_for_a_code_whose_invitation_ended(paused):
    # The invitation was pending when the code was sent; it has expired since.
    paused.invited.return_value = False
    impl, _original, options, _ = _consume_api("invited@example.com")

    result, user_context = await _resend(impl, options)

    _assert_normal_resend_without_email(impl, result, user_context)
    paused.invited.assert_awaited_once_with("invited@example.com")


@pytest.mark.asyncio
async def test_resend_sends_the_code_of_an_invited_user(paused):
    paused.invited.return_value = True
    impl, _original, options, _ = _consume_api(NEW_EMAIL)

    _result, user_context = await _resend(impl, options)

    impl.original_resend.assert_awaited_once()
    assert overrides._SKIP_CODE_EMAIL_KEY not in user_context


# ---------------------------------------------------------------------------
# A failed invitation check refuses
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_create_account_refuses_when_the_invitation_check_fails(
    paused, monkeypatch
):
    paused.invited.side_effect = RuntimeError("database unavailable")
    create = AsyncMock()
    monkeypatch.setattr(overrides, "create_accounts", create)

    with pytest.raises(overrides.SignupsPausedError):
        await overrides._create_account(NEW_EMAIL, "st-uid", method="email:otp")

    create.assert_not_awaited()


@pytest.mark.asyncio
async def test_recipe_consume_removes_the_new_login_when_the_check_fails(
    paused, monkeypatch
):
    paused.invited.side_effect = RuntimeError("database unavailable")
    remove = AsyncMock()
    monkeypatch.setattr(overrides, "_remove_refused_login", remove)
    impl = SimpleNamespace(
        create_code=AsyncMock(),
        consume_code=AsyncMock(return_value=_consume_result(True)),
    )
    overrides.override_passwordless_functions(impl)

    with pytest.raises(overrides.SignupsPausedError):
        await impl.consume_code(
            "pre-auth", "123456", "device", None, None, None, "public", {}
        )

    remove.assert_awaited_once()


# ---------------------------------------------------------------------------
# The real invitation reader
# ---------------------------------------------------------------------------


def _engine_returning(row):
    statements = []

    class _Result:
        def scalars(self):
            return SimpleNamespace(first=lambda: row)

    class _Session:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_exc):
            return False

        async def execute(self, statement):
            statements.append(statement)
            return _Result()

    engine = SimpleNamespace(session=lambda: _Session())
    return engine, statements


def _sql(statement):
    from sqlalchemy.dialects import postgresql

    return " ".join(str(statement.compile(dialect=postgresql.dialect())).split())


@pytest.mark.asyncio
@pytest.mark.parametrize("row,expected", [(None, False), (uuid4(), True)])
async def test_has_pending_invitation_runs_the_query_and_maps_rows(
    monkeypatch, row, expected
):
    engine, statements = _engine_returning(row)
    monkeypatch.setattr(db_manager, "get_transactions_engine", lambda: engine)

    assert await real_has_pending_invitation(" New@Example.com ") is expected

    assert len(statements) == 1
    expected_sql = _sql(
        pending_invitation_query(" New@Example.com ", datetime.now(timezone.utc))
    )
    assert _sql(statements[0]) == expected_sql
    params = statements[0].compile().params
    assert "new@example.com" in params.values()


@pytest.mark.asyncio
@pytest.mark.parametrize("row,refused", [(None, True), (uuid4(), False)])
async def test_rule_uses_the_real_invitation_reader(paused, monkeypatch, row, refused):
    engine, _statements = _engine_returning(row)
    monkeypatch.setattr(db_manager, "get_transactions_engine", lambda: engine)
    monkeypatch.setattr(
        overrides.db_manager, "has_pending_invitation", real_has_pending_invitation
    )

    assert await overrides._is_signup_refused(NEW_EMAIL, method="email:otp") is refused


# ---------------------------------------------------------------------------
# The setting fails closed
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("raw", [None, "", "  ", "false", "0", "no", "off", "FALSE"])
def test_setting_is_off_for_unset_empty_and_false_words(monkeypatch, raw, recwarn):
    if raw is None:
        monkeypatch.delenv("AGENTA_ACCESS_SIGNUPS_PAUSED", raising=False)
    else:
        monkeypatch.setenv("AGENTA_ACCESS_SIGNUPS_PAUSED", raw)

    assert _parse_fail_closed_bool_env("AGENTA_ACCESS_SIGNUPS_PAUSED") is False
    assert not [w for w in recwarn if "AGENTA_ACCESS_SIGNUPS_PAUSED" in str(w.message)]


@pytest.mark.parametrize("raw", ["true", "1", "yes", "on", "True"])
def test_setting_is_on_for_true_words(monkeypatch, raw, recwarn):
    monkeypatch.setenv("AGENTA_ACCESS_SIGNUPS_PAUSED", raw)

    assert _parse_fail_closed_bool_env("AGENTA_ACCESS_SIGNUPS_PAUSED") is True
    assert not [w for w in recwarn if "AGENTA_ACCESS_SIGNUPS_PAUSED" in str(w.message)]


def test_setting_is_on_and_warns_for_an_unknown_value(monkeypatch):
    monkeypatch.setenv("AGENTA_ACCESS_SIGNUPS_PAUSED", "ture")

    with pytest.warns(UserWarning) as warned:
        assert _parse_fail_closed_bool_env("AGENTA_ACCESS_SIGNUPS_PAUSED") is True

    messages = [str(w.message) for w in warned]
    assert len(messages) == 1
    assert "AGENTA_ACCESS_SIGNUPS_PAUSED" in messages[0]
    assert "ture" not in messages[0]


# ---------------------------------------------------------------------------
# End to end: an invitation that ends between the two checks
# ---------------------------------------------------------------------------


@pytest.fixture
def invitation_ends_between_checks(paused, monkeypatch):
    # Pending at the API check, ended at the account step.
    paused.invited.side_effect = [True, False]
    rows = AsyncMock()
    monkeypatch.setattr(overrides, "create_accounts", rows)
    deleted = []

    async def delete_login(recipe_user_id, remove_all_linked_accounts):
        deleted.append(recipe_user_id)

    monkeypatch.setattr(overrides, "delete_supertokens_user", delete_login)
    return SimpleNamespace(rows=rows, deleted=deleted)


@pytest.mark.asyncio
async def test_e2e_email_code_consume_leaves_no_user_login_or_session(
    paused, invitation_ends_between_checks
):
    # Code consume has one pause check, at the account step: a correct code of an
    # address without a pending invitation there.
    paused.invited.side_effect = [False]
    created, sessions = [], []

    async def recipe_consume_code(**_kwargs):
        created.append("st-recipe-uid")
        return _consume_result(True)

    recipe = SimpleNamespace(create_code=AsyncMock(), consume_code=recipe_consume_code)
    overrides.override_passwordless_functions(recipe)

    async def supertokens_consume_code_post(
        pre_auth_session_id,
        user_input_code,
        device_id,
        link_code,
        session,
        should_try_linking_with_session_user,
        tenant_id,
        api_options,
        user_context,
    ):
        await recipe.consume_code(
            pre_auth_session_id=pre_auth_session_id,
            user_input_code=user_input_code,
            device_id=device_id,
            link_code=link_code,
            session=session,
            should_try_linking_with_session_user=should_try_linking_with_session_user,
            tenant_id=tenant_id,
            user_context=user_context,
        )
        sessions.append("session")
        return SimpleNamespace(status="OK")

    api = SimpleNamespace(
        create_code_post=AsyncMock(),
        resend_code_post=AsyncMock(),
        consume_code_post=supertokens_consume_code_post,
    )
    overrides.override_passwordless_apis(api)
    options = SimpleNamespace(
        request=SimpleNamespace(get_header=lambda _name: None),
        recipe_implementation=SimpleNamespace(
            list_codes_by_pre_auth_session_id=AsyncMock(
                return_value=SimpleNamespace(email=NEW_EMAIL)
            )
        ),
    )

    result = await _consume(api, options)

    assert isinstance(result, SignInUpPostNotAllowedResponse)
    assert result.reason == overrides.SIGNUPS_PAUSED_MESSAGE
    assert created == ["st-recipe-uid"]
    assert invitation_ends_between_checks.deleted == ["st-recipe-uid"]
    invitation_ends_between_checks.rows.assert_not_awaited()
    assert sessions == []


@pytest.mark.asyncio
async def test_e2e_password_sign_up_leaves_no_user_login_or_session(
    invitation_ends_between_checks, monkeypatch
):
    monkeypatch.setattr(
        overrides, "list_users_by_account_info", AsyncMock(return_value=[])
    )
    created, sessions = [], []

    async def recipe_sign_up(**_kwargs):
        created.append("st-recipe-uid")
        return EmailPasswordSignUpOkResult(
            user=SimpleNamespace(id="st-uid"),
            recipe_user_id=RecipeUserId("st-recipe-uid"),
        )

    recipe = SimpleNamespace(
        sign_in=AsyncMock(),
        sign_up=recipe_sign_up,
        consume_password_reset_token=AsyncMock(),
    )
    overrides.override_emailpassword_functions(recipe)

    async def supertokens_sign_up_post(
        form_fields,
        tenant_id,
        session,
        should_try_linking_with_session_user,
        api_options,
        user_context,
    ):
        values = {field.id: field.value for field in form_fields}
        await recipe.sign_up(
            email=values["email"],
            password=values["password"],
            tenant_id=tenant_id,
            session=session,
            should_try_linking_with_session_user=should_try_linking_with_session_user,
            user_context=user_context,
        )
        sessions.append("session")
        return SimpleNamespace(status="OK")

    api = _emailpassword_api(sign_up_post=supertokens_sign_up_post)
    overrides.override_emailpassword_apis(api)

    result = await api.sign_up_post(
        [FormField("email", NEW_EMAIL), FormField("password", "Pass12345!")],
        "public",
        None,
        None,
        _api_options(),
        {},
    )

    assert isinstance(result, SignUpPostNotAllowedResponse)
    assert result.reason == overrides.SIGNUPS_PAUSED_MESSAGE
    assert created == ["st-recipe-uid"]
    assert invitation_ends_between_checks.deleted == ["st-recipe-uid"]
    invitation_ends_between_checks.rows.assert_not_awaited()
    assert sessions == []


# ---------------------------------------------------------------------------
# The stored code must match the request
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_resend_reads_the_code_by_device_id(paused):
    paused.invited.return_value = True
    impl, _original, options, _ = _consume_api(NEW_EMAIL)

    await _resend(impl, options)

    options.recipe_implementation.list_codes_by_device_id.assert_awaited_once()
    assert (
        options.recipe_implementation.list_codes_by_device_id.await_args.kwargs[
            "device_id"
        ]
        == "device"
    )
    impl.original_resend.assert_awaited_once()


@pytest.mark.asyncio
async def test_resend_sends_no_email_for_a_device_of_another_attempt(paused):
    # The device belongs to an existing user's attempt; the request names another.
    impl, _original, options, _ = _consume_api(EXISTING_EMAIL, "other-pre-auth")

    result, user_context = await _resend(impl, options)

    _assert_normal_resend_without_email(impl, result, user_context)


@pytest.mark.asyncio
async def test_resend_sends_no_email_when_no_code_is_found(paused):
    impl, _original, options, _ = _consume_api(None)

    result, user_context = await _resend(impl, options)

    _assert_normal_resend_without_email(impl, result, user_context)


@pytest.fixture
def real_consume_guard(monkeypatch):
    from oss.src.core.auth import passwordless_guard

    monkeypatch.setattr(
        passwordless_guard,
        "enforce_auth_code_guess_limit",
        AsyncMock(return_value=None),
    )
    monkeypatch.setattr(
        overrides, "guard_consume_code", passwordless_guard.guard_consume_code
    )


@pytest.mark.asyncio
async def test_consume_does_not_check_a_code_when_none_is_found(
    paused, real_consume_guard
):
    impl, original, options, _ = _consume_api(None)

    result = await _consume(impl, options)

    assert result.status == "RESTART_FLOW_ERROR"
    original.assert_not_awaited()


# ---------------------------------------------------------------------------
# A failed preliminary check sends no e-mail
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("failing", ["user", "invitation"])
async def test_code_request_sends_no_email_when_a_check_fails(
    paused, monkeypatch, failing
):
    log = MagicMock()
    monkeypatch.setattr(overrides, "log", log)
    error = AsyncMock(side_effect=RuntimeError("database unavailable"))
    if failing == "user":
        monkeypatch.setattr(overrides, "get_user_with_email", error)
    else:
        monkeypatch.setattr(overrides.db_manager, "has_pending_invitation", error)
    impl, original = _passwordless_api()

    user_context = await _create_code(impl, NEW_EMAIL)

    # The normal answer, and no e-mail.
    original.assert_awaited_once()
    assert user_context.get(overrides._SKIP_CODE_EMAIL_KEY) is True
    refusals = [
        call
        for call in log.warning.call_args_list
        if "rule=signups_paused" in call.args[0]
    ]
    assert len(refusals) == 1
    assert refusals[0].args[-1] is True


@pytest.mark.asyncio
async def test_consume_does_not_check_a_code_when_the_lookup_fails(
    paused, real_consume_guard
):
    impl, original, options, list_codes = _consume_api(NEW_EMAIL)
    list_codes.side_effect = RuntimeError("core unavailable")

    with pytest.raises(RuntimeError):
        await _consume(impl, options)

    original.assert_not_awaited()


@pytest.mark.asyncio
async def test_resend_sends_no_email_when_the_code_lookup_fails(paused, monkeypatch):
    log = MagicMock()
    monkeypatch.setattr(overrides, "log", log)
    impl, _original, options, _ = _consume_api(NEW_EMAIL)
    options.recipe_implementation.list_codes_by_device_id.side_effect = RuntimeError(
        "core unavailable"
    )

    result, user_context = await _resend(impl, options)

    _assert_normal_resend_without_email(impl, result, user_context)
    refusals = [
        call
        for call in log.warning.call_args_list
        if "rule=signups_paused" in call.args[0]
    ]
    assert len(refusals) == 1
    assert refusals[0].args[-1] is True
