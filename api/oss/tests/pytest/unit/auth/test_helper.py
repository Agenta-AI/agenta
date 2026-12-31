from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from oss.src.core.auth import helper as auth_helper
from oss.src.core.auth.supertokens import overrides
from oss.src.utils.exceptions import UnauthorizedException
from supertokens_python.recipe.thirdparty.interfaces import SignInUpNotAllowed


@pytest.mark.asyncio
async def test_ensure_auth_info_not_blocked_rejects_explicitly_blocked_email(
    monkeypatch,
):
    monkeypatch.setattr(
        auth_helper,
        "get_blocked_emails",
        AsyncMock(return_value={"blocked@example.com"}),
    )
    monkeypatch.setattr(
        auth_helper,
        "get_allowed_domains",
        AsyncMock(return_value=set()),
    )
    monkeypatch.setattr(
        auth_helper,
        "get_blocked_domains",
        AsyncMock(return_value=set()),
    )

    auth_info = auth_helper.parse_auth_info("Blocked@example.com")

    with pytest.raises(UnauthorizedException, match="Access Denied."):
        await auth_helper.ensure_auth_info_not_blocked(auth_info)


@pytest.mark.asyncio
async def test_ensure_auth_info_not_blocked_rejects_disallowed_domain(monkeypatch):
    monkeypatch.setattr(
        auth_helper,
        "get_blocked_emails",
        AsyncMock(return_value=set()),
    )
    monkeypatch.setattr(
        auth_helper,
        "get_allowed_domains",
        AsyncMock(return_value={"allowed.example.com"}),
    )
    monkeypatch.setattr(
        auth_helper,
        "get_blocked_domains",
        AsyncMock(return_value={"blocked.example.com"}),
    )

    auth_info = auth_helper.parse_auth_info("user@other.example.com")

    with pytest.raises(UnauthorizedException, match="Access Denied."):
        await auth_helper.ensure_auth_info_not_blocked(auth_info)


@pytest.mark.asyncio
async def test_get_blocked_domains_accepts_string_posthog_payload(monkeypatch):
    monkeypatch.setattr(
        auth_helper,
        "env",
        SimpleNamespace(
            agenta=SimpleNamespace(
                access=SimpleNamespace(
                    blocked_domains=set(),
                    blocked_emails=set(),
                    allowed_domains=set(),
                    blocklist_cache_ttl=123,
                ),
            ),
            posthog=SimpleNamespace(enabled=True, api_key="posthog-key"),
        ),
    )
    monkeypatch.setattr(
        auth_helper,
        "get_cache",
        AsyncMock(return_value=None),
    )
    monkeypatch.setattr(
        auth_helper,
        "set_cache",
        AsyncMock(),
    )
    monkeypatch.setattr(
        auth_helper,
        "_load_posthog",
        AsyncMock(
            side_effect=lambda: SimpleNamespace(
                get_feature_flag_payload=lambda feature_flag, distinct_id: "agenta.dev",
            )
        ),
    )

    set_cache = AsyncMock()
    monkeypatch.setattr(auth_helper, "set_cache", set_cache)

    blocked_domains = await auth_helper.get_blocked_domains()

    assert blocked_domains == {"agenta.dev"}
    assert set_cache.await_args.kwargs["ttl"] == 123


@pytest.mark.asyncio
async def test_get_blocked_domains_splits_comma_separated_posthog_payload(monkeypatch):
    monkeypatch.setattr(
        auth_helper,
        "env",
        SimpleNamespace(
            agenta=SimpleNamespace(
                access=SimpleNamespace(
                    blocked_domains=set(),
                    blocked_emails=set(),
                    allowed_domains=set(),
                    blocklist_cache_ttl=60,
                ),
            ),
            posthog=SimpleNamespace(enabled=True, api_key="posthog-key"),
        ),
    )
    monkeypatch.setattr(
        auth_helper,
        "get_cache",
        AsyncMock(return_value=None),
    )
    monkeypatch.setattr(
        auth_helper,
        "set_cache",
        AsyncMock(),
    )
    monkeypatch.setattr(
        auth_helper,
        "_load_posthog",
        AsyncMock(
            side_effect=lambda: SimpleNamespace(
                get_feature_flag_payload=(
                    lambda feature_flag, distinct_id: (
                        "spica.asia, agenta.ai , yopmail.com"
                    )
                ),
            )
        ),
    )

    blocked_domains = await auth_helper.get_blocked_domains()

    assert blocked_domains == {"spica.asia", "agenta.ai", "yopmail.com"}


@pytest.mark.asyncio
async def test_get_blocked_emails_treats_posthog_errors_as_empty(monkeypatch):
    monkeypatch.setattr(
        auth_helper,
        "env",
        SimpleNamespace(
            agenta=SimpleNamespace(
                access=SimpleNamespace(
                    blocked_domains=set(),
                    blocked_emails=set(),
                    allowed_domains=set(),
                    blocklist_cache_ttl=60,
                ),
            ),
            posthog=SimpleNamespace(enabled=True),
        ),
    )
    monkeypatch.setattr(
        auth_helper,
        "get_cache",
        AsyncMock(return_value=None),
    )
    monkeypatch.setattr(
        auth_helper,
        "_load_posthog",
        AsyncMock(
            side_effect=lambda: SimpleNamespace(
                get_feature_flag_payload=lambda feature_flag, distinct_id: (
                    _ for _ in ()
                ).throw(ValueError("API key is required")),
            )
        ),
    )

    assert await auth_helper.get_blocked_emails() == set()


@pytest.mark.asyncio
async def test_thirdparty_sign_in_up_checks_blocking_before_auth(monkeypatch):
    called = False

    async def original_sign_in_up(**kwargs):
        nonlocal called
        called = True
        raise AssertionError("original sign_in_up should not be called")

    async def original_get_provider(**kwargs):
        return None

    implementation = SimpleNamespace(
        sign_in_up=original_sign_in_up,
        get_provider=original_get_provider,
    )
    overrides.override_thirdparty_functions(implementation)

    monkeypatch.setattr(
        overrides,
        "is_auth_info_blocked",
        AsyncMock(return_value=True),
    )

    result = await implementation.sign_in_up(
        third_party_id="google",
        third_party_user_id="provider-user",
        email="blocked@example.com",
        is_verified=True,
        oauth_tokens={},
        raw_user_info_from_provider={},
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        user_context={},
    )

    assert called is False
    assert isinstance(result, SignInUpNotAllowed)
    assert result.reason == "Access Denied."


@pytest.mark.asyncio
async def test_passwordless_create_code_checks_turnstile(monkeypatch):
    verify_turnstile_or_raise = AsyncMock()
    original_create_code_post = AsyncMock(return_value=object())
    implementation = SimpleNamespace(
        create_code_post=original_create_code_post,
        resend_code_post=AsyncMock(),
        consume_code_post=AsyncMock(),
    )
    api_options = SimpleNamespace(
        request=SimpleNamespace(get_header=lambda _name: None)
    )
    user_context = {}

    monkeypatch.setattr(
        overrides,
        "verify_turnstile_or_raise",
        verify_turnstile_or_raise,
    )

    monkeypatch.setattr(overrides, "guard_create_code", AsyncMock(return_value=None))

    overrides.override_passwordless_apis(implementation)

    await implementation.create_code_post(
        email="user@example.com",
        phone_number=None,
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        api_options=api_options,
        user_context=user_context,
    )

    verify_turnstile_or_raise.assert_awaited_once_with(
        request=api_options.request,
        auth_flow="passwordless_create_code",
    )
    original_create_code_post.assert_awaited_once()
    assert user_context["turnstile_verified"] is True


@pytest.mark.asyncio
async def test_passwordless_consume_code_does_not_check_turnstile(monkeypatch):
    verify_turnstile_or_raise = AsyncMock()
    original_consume_code_post = AsyncMock(return_value=object())
    implementation = SimpleNamespace(
        create_code_post=AsyncMock(),
        resend_code_post=AsyncMock(),
        consume_code_post=original_consume_code_post,
    )
    api_options = SimpleNamespace(
        request=SimpleNamespace(get_header=lambda _name: None)
    )

    monkeypatch.setattr(
        overrides,
        "verify_turnstile_or_raise",
        verify_turnstile_or_raise,
    )

    monkeypatch.setattr(overrides, "guard_consume_code", AsyncMock(return_value=None))
    monkeypatch.setattr(
        overrides, "enforce_auth_code_consume_rate_limit", AsyncMock(return_value=None)
    )

    overrides.override_passwordless_apis(implementation)

    await implementation.consume_code_post(
        pre_auth_session_id="pre-auth-session-id",
        user_input_code="123456",
        device_id="device-id",
        link_code=None,
        session=None,
        should_try_linking_with_session_user=None,
        tenant_id="public",
        api_options=api_options,
        user_context={},
    )

    verify_turnstile_or_raise.assert_not_awaited()
    original_consume_code_post.assert_awaited_once()


@pytest.fixture
def _blocked_domain_env(monkeypatch):
    access = auth_helper.env.agenta.access
    monkeypatch.setattr(access, "blocked_domains", {"blocked.example"})
    monkeypatch.setattr(access, "blocked_emails", set())
    monkeypatch.setattr(access, "allowed_domains", set())
    # The empty email list falls back to PostHog; keep the test off the network.
    monkeypatch.setattr(
        auth_helper, "_get_posthog_string_entries", AsyncMock(return_value=set())
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "email",
    ["user@blocked.example", "user@007.blocked.example", "User@A.B.Blocked.Example"],
)
async def test_signup_on_blocked_domain_or_subdomain_creates_no_account(
    monkeypatch, _blocked_domain_env, email
):
    create_accounts = AsyncMock()
    monkeypatch.setattr(overrides, "create_accounts", create_accounts)
    monkeypatch.setattr(overrides, "get_user_with_email", AsyncMock(return_value=None))

    with pytest.raises(UnauthorizedException, match="Access Denied."):
        await overrides._create_account(email, "uid", method="email:otp")

    create_accounts.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "email", ["user@notblocked.example", "user@blocked.example.com"]
)
async def test_signup_on_lookalike_domain_is_not_blocked(
    monkeypatch, _blocked_domain_env, email
):
    create_accounts = AsyncMock()
    monkeypatch.setattr(overrides, "create_accounts", create_accounts)
    monkeypatch.setattr(overrides, "get_user_with_email", AsyncMock(return_value=None))
    monkeypatch.setattr(overrides, "_load_posthog", AsyncMock(side_effect=lambda: None))

    assert await overrides._create_account(email, "uid", method="email:otp") is True

    create_accounts.assert_awaited_once()


def _block_only_emails(monkeypatch, blocked_emails):
    monkeypatch.setattr(
        auth_helper,
        "get_blocked_emails",
        AsyncMock(return_value=set(blocked_emails)),
    )
    monkeypatch.setattr(
        auth_helper,
        "get_allowed_domains",
        AsyncMock(return_value=set()),
    )
    monkeypatch.setattr(
        auth_helper,
        "get_blocked_domains",
        AsyncMock(return_value=set()),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "variant",
    [
        "fa.rmer.one@gmail.com",
        "farmer.o.ne@gmail.com",
        "farmerone+x@gmail.com",
        "Farmer.One+promo@googlemail.com",
    ],
)
async def test_is_auth_info_blocked_matches_gmail_variants(monkeypatch, variant):
    _block_only_emails(monkeypatch, {"f.armer.one@gmail.com"})

    assert await auth_helper.is_auth_info_blocked(auth_helper.parse_auth_info(variant))


@pytest.mark.asyncio
async def test_is_auth_info_blocked_matches_a_blocked_plus_tag_entry(monkeypatch):
    _block_only_emails(monkeypatch, {"farmerone+old@gmail.com"})

    assert await auth_helper.is_auth_info_blocked(
        auth_helper.parse_auth_info("farmer.one@gmail.com")
    )


@pytest.mark.asyncio
async def test_is_auth_info_blocked_matches_exactly_outside_gmail(monkeypatch):
    _block_only_emails(monkeypatch, {"first.last@acme.test", "sales+eu@acme.test"})

    assert await auth_helper.is_auth_info_blocked(
        auth_helper.parse_auth_info("First.Last@acme.test")
    )
    for other_mailbox in (
        "firstlast@acme.test",
        "first.last+tag@acme.test",
        "sales@acme.test",
    ):
        assert not await auth_helper.is_auth_info_blocked(
            auth_helper.parse_auth_info(other_mailbox)
        )


def _record_warnings(monkeypatch):
    warnings = []

    class _Log:
        def warning(self, message, **fields):
            warnings.append((message, fields))

        def __getattr__(self, _level):
            return lambda *_args, **_kwargs: None

    monkeypatch.setattr(auth_helper, "log", _Log())
    return warnings


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "blocked_emails, allowed_domains, blocked_domains, email, rule",
    [
        ({"blocked@example.com"}, set(), set(), "Blocked@example.com", "blocked_email"),
        (set(), {"allowed.test"}, set(), "user@other.test", "domain_not_allowed"),
        (set(), set(), {"blocked.test"}, "user@sub.blocked.test", "blocked_domain"),
    ],
)
async def test_a_refused_address_logs_the_rule_and_a_hashed_address(
    monkeypatch, blocked_emails, allowed_domains, blocked_domains, email, rule
):
    monkeypatch.setattr(auth_helper.env.agenta, "crypt_key", "test-crypt-key")
    monkeypatch.setattr(
        auth_helper, "get_blocked_emails", AsyncMock(return_value=blocked_emails)
    )
    monkeypatch.setattr(
        auth_helper, "get_allowed_domains", AsyncMock(return_value=allowed_domains)
    )
    monkeypatch.setattr(
        auth_helper, "get_blocked_domains", AsyncMock(return_value=blocked_domains)
    )
    warnings = _record_warnings(monkeypatch)

    with pytest.raises(UnauthorizedException, match="Access Denied."):
        await auth_helper.ensure_auth_info_not_blocked(
            auth_helper.parse_auth_info(email)
        )

    [(_, fields)] = warnings
    assert fields["rule"] == rule
    assert fields["email_domain"] == email.lower().rpartition("@")[2]
    assert fields["email_ref"] == auth_helper.email_log_ref(email)
    # The line names the address only by its keyed hash.
    assert email.lower() not in repr(fields).lower()


@pytest.mark.asyncio
async def test_an_allowed_address_logs_nothing(monkeypatch):
    _block_only_emails(monkeypatch, {"blocked@example.com"})
    warnings = _record_warnings(monkeypatch)

    assert not await auth_helper.is_auth_info_blocked(
        auth_helper.parse_auth_info("person@example.com")
    )
    assert warnings == []
