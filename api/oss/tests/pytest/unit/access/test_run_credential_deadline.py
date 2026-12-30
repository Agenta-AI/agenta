"""A run credential has a deadline that no renewal moves.

`GET /access/permissions/check` returns a fresh 15-minute token for a still-valid one.
Each token of a run carries `run_deadline_at`. The first mint sets it, every renewal and
every credential made from the run credential copies it, and no token expires after it.

Drives the real exchange handler, the real signer and the real verifier. Only the clock,
the permission verdict and the resource check are faked.
"""

import json
from datetime import datetime, timezone
from uuid import uuid4

import pytest
from jwt import decode, encode, get_unverified_header
from pydantic import ValidationError
from starlette.requests import Request

import oss.src.middlewares.auth as auth
from oss.src.apis.fastapi.access import router as access_router_module
from oss.src.apis.fastapi.access.router import AccessRouter
from oss.src.apis.fastapi.gateways import credentials_router as credentials_module
from oss.src.apis.fastapi.gateways.credentials_router import GatewayCredentialsRouter
from oss.src.apis.fastapi.gateways.mcps import router as mcps_module
from oss.src.apis.fastapi.gateways.mcps.models import MCPAgentaCredentialRequest
from oss.src.apis.fastapi.gateways.mcps.router import MCPGatewayRouter
from oss.src.core.access.context import reset_request_access, set_request_access
from oss.src.core.access.dtos import Decision, DecisionReason, RunDeadline
from oss.src.core.access.principals import envelope_to_claims
from oss.src.middlewares.auth import (
    GATEWAY_TOKEN_AUDIENCE,
    SECRET_RESOLVE_GRANT,
    _build_request_access_from_state,
)
from oss.src.utils.context import (
    AuthContext,
    AuthScope,
    SecretCredentials,
    reset_auth_context,
    set_auth_context,
)
from oss.src.utils.env import env
from oss.src.utils.exceptions import InternalServerErrorException, UnauthorizedException
from oss.tests.pytest.utils.principals import (
    envelope_for_claims,
    make_request_access,
)

SECRET_TOKEN_KEY = "unit-test-secret-token-key-32-bytes"  # gitleaks:allow
KEY_ID = "secret-token-1"

ORGANIZATION_ID = uuid4()
PROJECT_ID = uuid4()
USER_ID = uuid4()

DEADLINE_SECONDS = 43200
TOKEN_SECONDS = 15 * 60
START = 1_800_000_000
DEADLINE = START + DEADLINE_SECONDS


class _Clock:
    """One clock for the signer (`auth.datetime`) and the verifier (PyJWT)."""

    def __init__(self) -> None:
        self.now = START

    def advance(self, seconds: int) -> None:
        self.now += seconds


@pytest.fixture(name="clock")
def _clock(monkeypatch):
    clock = _Clock()

    class _Datetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.fromtimestamp(clock.now, tz=tz or timezone.utc)

    monkeypatch.setattr(auth, "datetime", _Datetime)
    monkeypatch.setattr("jwt.api_jwt.datetime", _Datetime)
    monkeypatch.setattr(auth, "_SECRET_TOKEN_KEY", SECRET_TOKEN_KEY)
    monkeypatch.setattr(env.run_credential, "deadline_seconds", DEADLINE_SECONDS)
    return clock


@pytest.fixture(name="allow_all")
def _allow_all(monkeypatch):
    class _Access:
        async def check_request(self, **_kwargs):
            return Decision(allowed=True, reason=DecisionReason.ROLE)

        async def check_eligibility(self, **_kwargs):
            return Decision(allowed=True, reason=DecisionReason.ROLE)

    async def _check_resource_access(**_kwargs):
        return True

    async def _allowed(**_kwargs):
        return True

    def _scope():
        return AuthScope(
            organization_id=ORGANIZATION_ID,
            workspace_id=ORGANIZATION_ID,
            project_id=PROJECT_ID,
            user_id=USER_ID,
        )

    monkeypatch.setattr(access_router_module, "get_access_service", lambda: _Access())
    monkeypatch.setattr(
        access_router_module, "_check_resource_access", _check_resource_access
    )
    monkeypatch.setattr(credentials_module, "get_access_service", lambda: _Access())
    monkeypatch.setattr(credentials_module, "get_auth_scope", _scope)
    monkeypatch.setattr(mcps_module, "check_action_access", _allowed)
    monkeypatch.setattr(mcps_module, "get_auth_scope", _scope)


def _envelope():
    return envelope_for_claims(
        user_id=USER_ID, project_id=PROJECT_ID, organization_id=ORGANIZATION_ID
    )


def _key_id(credentials: str):
    return get_unverified_header(credentials.removeprefix("Secret ")).get("kid")


def _claims(credentials: str) -> dict:
    return decode(
        jwt=credentials.removeprefix("Secret "),
        key=SECRET_TOKEN_KEY,
        algorithms=["HS256"],
        options={"verify_exp": False, "verify_aud": False, "verify_iat": False},
    )


def _request(path: str = "/access/permissions/check") -> Request:
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": path,
            "headers": [],
            "query_string": b"",
            "scheme": "http",
            "server": ("testserver", 80),
            "root_path": "",
        }
    )


async def _first_mint(*, grants=(SECRET_RESOLVE_GRANT,), gateway_run_id=None) -> str:
    """What the API signs when a run starts: a first mint, with the grant."""
    token = await auth.sign_secret_token(
        user_id=str(USER_ID),
        project_id=str(PROJECT_ID),
        organization_id=str(ORGANIZATION_ID),
        gateway_run_id=gateway_run_id,
        grants=list(grants) or None,
        envelope=_envelope(),
        run_deadline=None,
    )
    return f"Secret {token}"


async def _verified_request(credentials: str, path: str = "/access/permissions/check"):
    """A request authenticated with `credentials` by the real verifier."""
    request = _request(path)
    await auth.verify_secret_token(
        request=request, secret_token=credentials.removeprefix("Secret ")
    )
    return request


async def _exchange(request: Request, access) -> str:
    """Run the real exchange handler for `request` and return the new credentials."""
    access_token = set_request_access(access)
    context_token = set_auth_context(
        AuthContext(
            credentials=SecretCredentials(value="caller-token"),
            scope=AuthScope(
                organization_id=ORGANIZATION_ID,
                workspace_id=ORGANIZATION_ID,
                project_id=PROJECT_ID,
                user_id=USER_ID,
            ),
        )
    )
    try:
        response = await AccessRouter().check_permissions(
            request,
            action="run_service",
            scope_type=None,
            scope_id=None,
            resource_type="service",
            resource_id=None,
            without_grants=False,
            workflow_id=None,
            item_keys=None,
            session_id=None,
        )
    finally:
        reset_auth_context(context_token)
        reset_request_access(access_token)
    return json.loads(response.body)["credentials"]


async def _renew(credentials: str) -> str:
    """Present `credentials` to the exchange the way the runner renews."""
    request = await _verified_request(credentials)
    return await _exchange(request, _build_request_access_from_state(request))


async def _exchange_as_user() -> str:
    """The exchange for a browser session: the caller is not a run credential."""
    request = _request()
    request.state.run_envelope = _envelope()
    return await _exchange(
        request,
        make_request_access(
            envelope=request.state.run_envelope,
            credential_kind="bearer_session",
            acting_user_id=USER_ID,
        ),
    )


async def _renew_until(clock, credentials: str, last_renewal_at: int) -> str:
    """Renew every 10 minutes, the last time at `last_renewal_at`."""
    while clock.now + 600 < last_renewal_at:
        clock.advance(600)
        credentials = await _renew(credentials)
    clock.now = last_renewal_at
    return await _renew(credentials)


def _hand_written_token(**claims) -> str:
    """A token signed with the right key and hand-written claims."""
    return "Secret " + encode(
        payload={
            "user_id": str(USER_ID),
            "project_id": str(PROJECT_ID),
            "organization_id": str(ORGANIZATION_ID),
            **envelope_to_claims(envelope=_envelope()),
            "iat": START,
            "exp": START + TOKEN_SECONDS,
            **claims,
        },
        key=SECRET_TOKEN_KEY,
        algorithm="HS256",
        headers={"kid": "secret-token-1"},
    )


# --- the first mint ---------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_first_mint_sets_the_deadline_from_the_setting(clock):
    claims = _claims(await _first_mint())

    assert claims["run_deadline_at"] == DEADLINE
    assert claims["exp"] == START + TOKEN_SECONDS


@pytest.mark.asyncio
async def test_a_first_mint_is_signed_with_the_secret_token_key(clock, allow_all):
    for credentials in (await _first_mint(), await _exchange_as_user()):
        assert _key_id(credentials) == KEY_ID
        assert _claims(credentials)["run_deadline_at"] == DEADLINE
        await _verified_request(credentials)


@pytest.mark.asyncio
async def test_the_signer_signs_nothing_without_the_secret_token_key(
    clock, monkeypatch
):
    monkeypatch.setattr(auth, "_SECRET_TOKEN_KEY", "")
    with pytest.raises(InternalServerErrorException):
        await _first_mint()


@pytest.mark.asyncio
async def test_the_setting_decides_the_deadline(clock, monkeypatch):
    monkeypatch.setattr(env.run_credential, "deadline_seconds", 3600)

    claims = _claims(await _first_mint())

    assert claims["run_deadline_at"] == START + 3600


@pytest.mark.asyncio
async def test_every_caller_of_the_signer_must_state_the_deadline(clock):
    # No default: a new route that signs from a run credential cannot forget the copy
    # and start a new deadline by accident.
    with pytest.raises(TypeError, match="run_deadline"):
        await auth.sign_secret_token(
            user_id=str(USER_ID),
            project_id=str(PROJECT_ID),
            organization_id=str(ORGANIZATION_ID),
            envelope=_envelope(),
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("bad", [True, 0, -5, 1.5, "1800043200", DEADLINE])
async def test_the_signer_refuses_a_malformed_deadline(clock, bad):
    with pytest.raises(ValueError, match="RunDeadline"):
        await auth.sign_secret_token(
            user_id=str(USER_ID),
            project_id=str(PROJECT_ID),
            organization_id=str(ORGANIZATION_ID),
            envelope=_envelope(),
            run_deadline=bad,
        )


@pytest.mark.parametrize("at", [0, -5, "1800043200", True, 1.5])
def test_a_run_deadline_refuses_a_malformed_moment(at):
    with pytest.raises(ValidationError):
        RunDeadline(at=at, signing_key_id=KEY_ID)


# --- renewal ----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_renewed_token_keeps_the_same_deadline(clock, allow_all):
    first = await _first_mint()

    clock.advance(600)
    renewed = await _renew(first)

    assert _claims(renewed)["run_deadline_at"] == DEADLINE
    assert _claims(renewed)["grants"] == [SECRET_RESOLVE_GRANT]
    assert _claims(renewed)["exp"] == START + 600 + TOKEN_SECONDS


@pytest.mark.asyncio
async def test_a_chain_of_renewals_never_moves_the_deadline(clock, allow_all):
    """Renew every 10 minutes for as long as the exchange allows it."""
    credentials = await _first_mint()
    renewals = 0

    with pytest.raises(UnauthorizedException) as refused:
        for _ in range(200):
            clock.advance(600)
            credentials = await _renew(credentials)
            renewals += 1
            claims = _claims(credentials)
            assert claims["run_deadline_at"] == DEADLINE
            assert claims["exp"] <= DEADLINE

    # 12 hours of 10-minute steps: the last renewal is the one just before the deadline.
    assert renewals == DEADLINE_SECONDS // 600 - 1
    assert refused.value.detail["reason"] == "expired_signature"
    assert clock.now == DEADLINE


@pytest.mark.asyncio
async def test_the_last_token_expires_at_the_deadline_not_after(clock, allow_all):
    last = await _renew_until(clock, await _first_mint(), DEADLINE - 300)

    assert _claims(last)["exp"] == DEADLINE


@pytest.mark.asyncio
@pytest.mark.parametrize("seconds_past", [0, 5, 31, 3600])
async def test_a_token_at_or_past_its_deadline_is_refused(
    clock, allow_all, seconds_past
):
    """The token expiry allows 30 seconds of clock drift. The deadline allows none: the
    run's next call at the deadline is refused as expired, on any route."""
    last = await _renew_until(clock, await _first_mint(), DEADLINE - 300)

    clock.now = DEADLINE - 1
    await _verified_request(last, path="/vault/v1/secrets")

    clock.now = DEADLINE + seconds_past
    with pytest.raises(UnauthorizedException) as refused:
        await _verified_request(last, path="/vault/v1/secrets")
    assert refused.value.detail["reason"] == "expired_signature"


@pytest.mark.asyncio
@pytest.mark.parametrize("seconds_past", [0, 5])
async def test_a_run_at_its_deadline_cannot_renew(clock, allow_all, seconds_past):
    last = await _renew_until(clock, await _first_mint(), DEADLINE - 300)

    clock.now = DEADLINE + seconds_past
    with pytest.raises(UnauthorizedException) as refused:
        await _renew(last)
    assert refused.value.detail["reason"] == "expired_signature"


@pytest.mark.asyncio
@pytest.mark.parametrize("seconds_past", [0, 5])
async def test_the_signer_signs_nothing_at_or_past_the_deadline(clock, seconds_past):
    # The signer does not rely on the verifier: a caller that reaches it with a deadline
    # that has passed gets 401, never a token.
    with pytest.raises(UnauthorizedException) as refused:
        await auth.sign_secret_token(
            user_id=str(USER_ID),
            project_id=str(PROJECT_ID),
            organization_id=str(ORGANIZATION_ID),
            envelope=_envelope(),
            run_deadline=RunDeadline(
                at=clock.now - seconds_past, signing_key_id=KEY_ID
            ),
        )
    assert refused.value.detail["reason"] == "expired_signature"


@pytest.mark.asyncio
async def test_a_token_whose_expiry_is_after_its_deadline_is_refused_at_the_deadline(
    clock,
):
    # The signer never makes such a token. The verifier still does not trust `exp` alone.
    token = _hand_written_token(exp=START + 7200, run_deadline_at=START + 600)

    clock.now = START + 599
    await _verified_request(token)

    clock.now = START + 600
    with pytest.raises(UnauthorizedException) as refused:
        await _verified_request(token)
    assert refused.value.detail["reason"] == "expired_signature"


@pytest.mark.asyncio
async def test_a_user_credential_starts_a_new_deadline(clock, allow_all):
    """A browser session or an API key is not a run credential: each of its exchanges
    starts a run, with its own deadline. Only a run credential carries one in."""
    first = await _exchange_as_user()
    clock.advance(600)
    second = await _exchange_as_user()

    assert _claims(first)["run_deadline_at"] == DEADLINE
    assert _claims(second)["run_deadline_at"] == DEADLINE + 600


@pytest.mark.asyncio
async def test_repeated_renewal_keeps_the_key_and_the_deadline(clock, allow_all):
    credentials = await _first_mint()
    while clock.now + 600 < DEADLINE:
        clock.advance(600)
        credentials = await _renew(credentials)
        assert _key_id(credentials) == KEY_ID
        claims = _claims(credentials)
        assert claims["run_deadline_at"] == DEADLINE
        assert claims["exp"] <= DEADLINE

    clock.now = DEADLINE
    with pytest.raises(UnauthorizedException):
        await _renew(credentials)


@pytest.mark.asyncio
async def test_a_token_from_before_the_claim_gets_a_deadline_at_its_renewal(
    clock, allow_all
):
    old = _hand_written_token(grants=[SECRET_RESOLVE_GRANT])

    clock.advance(60)
    renewed = await _renew(old)
    clock.advance(600)
    again = await _renew(renewed)

    assert _key_id(renewed) == KEY_ID and _key_id(again) == KEY_ID
    assert _claims(renewed)["run_deadline_at"] == DEADLINE + 60
    assert _claims(again)["run_deadline_at"] == DEADLINE + 60


@pytest.mark.asyncio
@pytest.mark.parametrize("bad", [True, "soon", 0, -1, 12.5])
async def test_the_verifier_refuses_a_malformed_deadline_claim(clock, bad):
    with pytest.raises(UnauthorizedException) as refused:
        await _verified_request(_hand_written_token(run_deadline_at=bad))
    assert refused.value.detail["reason"] == "invalid_token"


# --- credentials made from a run credential ---------------------------------------------


@pytest.mark.asyncio
async def test_a_gateway_credential_ends_with_its_run(clock, allow_all, monkeypatch):
    """The gateway credential asks for 12 hours. Made one hour into the run, it still
    ends at the run's deadline."""
    monkeypatch.setattr(env.gateway_credentials, "ttl_seconds", 43200)
    credentials = await _first_mint(gateway_run_id="run-1")
    for _ in range(6):
        clock.advance(600)
        credentials = await _renew(credentials)

    request = await _verified_request(credentials, path="/gateways/credentials")
    access_token = set_request_access(_build_request_access_from_state(request))
    try:
        issued = await GatewayCredentialsRouter().issue_gateway_credentials(
            request=request, body=None
        )
    finally:
        reset_request_access(access_token)

    assert _key_id(issued.credentials) == KEY_ID
    claims = _claims(issued.credentials)
    assert claims["aud"] == GATEWAY_TOKEN_AUDIENCE
    assert claims["run_deadline_at"] == DEADLINE
    assert claims["exp"] == DEADLINE


@pytest.mark.asyncio
async def test_an_agenta_mcp_credential_ends_with_its_run(
    clock, allow_all, monkeypatch
):
    monkeypatch.setattr(env.gateway_credentials, "ttl_seconds", 43200)
    credentials = await _first_mint(gateway_run_id="run-1")
    clock.advance(600)
    request = await _verified_request(
        credentials, path="/gateways/mcps/credentials/agenta"
    )
    router = MCPGatewayRouter(
        mcp_gateway_service=None, oauth_connect_service=None, server_probe=None
    )

    issued = await router.issue_agenta_credential(
        request=request, body=MCPAgentaCredentialRequest(tools=[])
    )

    assert _key_id(issued.credentials) == KEY_ID
    claims = _claims(issued.credentials)
    assert claims["run_deadline_at"] == DEADLINE
    assert claims["exp"] == DEADLINE


@pytest.mark.asyncio
async def test_a_gateway_credential_shorter_than_the_run_keeps_its_own_life(
    clock, allow_all, monkeypatch
):
    monkeypatch.setattr(env.gateway_credentials, "ttl_seconds", 1800)
    request = await _verified_request(
        await _first_mint(gateway_run_id="run-1"), path="/gateways/credentials"
    )
    access_token = set_request_access(_build_request_access_from_state(request))
    try:
        issued = await GatewayCredentialsRouter().issue_gateway_credentials(
            request=request, body=None
        )
    finally:
        reset_request_access(access_token)

    assert _claims(issued.credentials)["exp"] == START + 1800


# --- what a refusal records ---------------------------------------------------------------


class _RecordingLog:
    def __init__(self) -> None:
        self.lines = []

    def __getattr__(self, level):
        return lambda event, **fields: self.lines.append((level, event, fields))


@pytest.fixture(name="log")
def _log(monkeypatch):
    recorder = _RecordingLog()
    monkeypatch.setattr(auth, "log", recorder)
    return recorder


_HOLDER = {
    "organization_id": str(ORGANIZATION_ID),
    "project_id": str(PROJECT_ID),
    "user_id": str(USER_ID),
    "principal_kind": "human",
    "principal_id": str(USER_ID),
    "run_deadline_at": DEADLINE,
}


async def _last_token_of_the_run(clock) -> str:
    return await _renew_until(clock, await _first_mint(), DEADLINE - 300)


@pytest.mark.asyncio
@pytest.mark.parametrize("seconds_past", [0, 5, 31, 3600])
async def test_a_refusal_at_or_past_the_deadline_names_the_holder_and_never_the_token(
    clock, allow_all, monkeypatch, seconds_past
):
    """Inside the expiry leeway the deadline check refuses; after it the expiry check
    does. Both lines name the verified holder and give the same reason."""
    last = await _last_token_of_the_run(clock)
    recorder = _RecordingLog()
    monkeypatch.setattr(auth, "log", recorder)
    clock.now = DEADLINE + seconds_past

    with pytest.raises(UnauthorizedException):
        await _verified_request(last, path="/vault/v1/secrets")

    assert len(recorder.lines) == 1
    level, event, fields = recorder.lines[0]
    fields.pop("expired_seconds_ago", None)
    assert (level, event) == ("warn", "[auth] secret token unauthorized")
    assert fields == {
        "path": "/vault/v1/secrets",
        "method": "GET",
        "reason": "run_credential_deadline_reached",
        **_HOLDER,
    }
    assert last.removeprefix("Secret ") not in repr(recorder.lines)


@pytest.mark.asyncio
async def test_an_expired_token_before_its_deadline_names_the_holder(clock, log):
    first = await _first_mint()
    clock.advance(3600)

    with pytest.raises(UnauthorizedException):
        await _verified_request(first, path="/vault/v1/secrets")

    (level, _event, fields) = log.lines[0]
    assert level == "warn"
    assert fields["reason"] == "expired_signature"
    assert {key: fields[key] for key in _HOLDER} == _HOLDER


@pytest.mark.asyncio
async def test_an_expired_token_with_a_wrong_signature_names_nobody(clock, log):
    """Holder fields come only from claims whose signature verified."""
    token = "Secret " + encode(
        payload={
            "user_id": str(USER_ID),
            "project_id": str(PROJECT_ID),
            "organization_id": str(ORGANIZATION_ID),
            **envelope_to_claims(envelope=_envelope()),
            "iat": START - 7200,
            "exp": START - 3600,
            "run_deadline_at": START - 3600,
        },
        key="another-key-with-at-least-32-bytes!",
        algorithm="HS256",
        headers={"kid": "secret-token-1"},
    )

    with pytest.raises(UnauthorizedException) as refused:
        await _verified_request(token)

    assert refused.value.detail["reason"] == "invalid_token"
    for _level, _event, fields in log.lines:
        assert not set(fields) & set(_HOLDER)
    assert auth._signature_verified_claims(token.removeprefix("Secret ")) == {}


@pytest.mark.asyncio
async def test_the_signer_records_a_refusal_at_the_deadline(clock, log):
    with pytest.raises(UnauthorizedException):
        await auth.sign_secret_token(
            user_id=str(USER_ID),
            project_id=str(PROJECT_ID),
            organization_id=str(ORGANIZATION_ID),
            envelope=_envelope(),
            run_deadline=RunDeadline(at=clock.now, signing_key_id=KEY_ID),
        )

    assert log.lines == [
        (
            "warn",
            "[auth] secret token not signed",
            {
                "reason": "run_credential_deadline_reached",
                **{**_HOLDER, "run_deadline_at": clock.now},
            },
        )
    ]


@pytest.mark.asyncio
async def test_the_signer_refuses_a_run_without_a_key_id_as_an_ended_run(clock, log):
    """A stored envelope of a run that started before key ids. The new key never signs
    for it, also before its deadline."""
    with pytest.raises(auth.RunCredentialDeadlineReached) as refused:
        await auth.sign_secret_token(
            user_id=str(USER_ID),
            project_id=str(PROJECT_ID),
            organization_id=str(ORGANIZATION_ID),
            envelope=_envelope(),
            run_deadline=RunDeadline(at=DEADLINE, signing_key_id=None),
        )

    assert refused.value.detail["reason"] == "expired_signature"
    [(_level, _event, fields)] = log.lines
    assert fields == {"reason": "signing_key_id_missing", **_HOLDER}
