"""A rejected `Secret` token must say WHY it was rejected.

Trace exports from the agent runner failed with 401 for a week and the server side logged
nothing that told an expired credential apart from a malformed one. These pin the two reasons
and the age the expired one reports.
"""

from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from jwt import decode, encode
from starlette.requests import Request

from oss.src.middlewares import auth
from oss.src.utils.exceptions import InternalServerErrorException, UnauthorizedException
from oss.tests.pytest.utils.principals import envelope_for_claims


SECRET_KEY = "unit-test-secret-key-with-32-bytes"

# Scope ids are UUIDs: a minted token carries a run envelope whose authority must
# name the same organization and project.
U = "00000000-0000-4000-8000-0000000000a1"
P = "00000000-0000-4000-8000-0000000000b2"
O = "00000000-0000-4000-8000-0000000000c3"  # noqa: E741


class _RecordingLog:
    """Stands in for the module logger and keeps every (level, event, fields) call."""

    def __init__(self):
        self.calls = []

    def _record(self, level):
        def log(event, *args, **fields):
            self.calls.append((level, event, fields))

        return log

    def __getattr__(self, level):
        return self._record(level)

    def of(self, level):
        return [call for call in self.calls if call[0] == level]


@pytest.fixture(name="log")
def _log(monkeypatch):
    recorder = _RecordingLog()
    monkeypatch.setattr(auth, "log", recorder)
    monkeypatch.setattr(auth, "_SECRET_KEY", SECRET_KEY)
    monkeypatch.setattr(auth, "_SECRET_TOKEN_KEY", SECRET_KEY)
    return recorder


def _envelope_claims() -> dict:
    from oss.src.core.access.principals import envelope_to_claims

    return envelope_to_claims(
        envelope=envelope_for_claims(user_id=U, project_id=P, organization_id=O)
    )


def _request() -> Request:
    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/otlp/v1/traces",
            "headers": [],
            "query_string": b"",
            "scheme": "http",
            "server": ("testserver", 80),
            "root_path": "",
        }
    )


def _token(expires_in_seconds: int, issued_in_seconds: int = 0) -> str:
    now = datetime.now(timezone.utc)
    expiry = now + timedelta(seconds=expires_in_seconds)
    issued_at = now + timedelta(seconds=issued_in_seconds)
    return encode(
        payload={
            "user_id": U,
            "project_id": P,
            "organization_id": O,
            **_envelope_claims(),
            "iat": int(issued_at.timestamp()),
            "exp": int(expiry.timestamp()),
        },
        key=SECRET_KEY,
        algorithm="HS256",
    )


@pytest.mark.asyncio
async def test_expired_token_reports_expired_signature_and_its_age(log):
    with pytest.raises(UnauthorizedException) as raised:
        await auth.verify_secret_token(
            request=_request(),
            secret_token=_token(expires_in_seconds=-3600),
        )

    assert raised.value.detail["reason"] == "expired_signature"

    (_, event, fields) = log.of("warn")[0]
    assert event == "[auth] secret token unauthorized"
    assert fields["reason"] == "expired_signature"
    # The age is what names the cause: the runner held the credential past its 15-minute life.
    assert 3500 < fields["expired_seconds_ago"] < 3700


@pytest.mark.asyncio
async def test_malformed_token_reports_invalid_token(log):
    with pytest.raises(UnauthorizedException) as raised:
        await auth.verify_secret_token(request=_request(), secret_token="not-a-jwt")

    assert raised.value.detail["reason"] == "invalid_token"

    (_, event, fields) = log.of("debug")[0]
    assert event == "[auth] secret token unauthorized"
    assert fields["reason"] == "invalid_token"
    assert log.of("warn") == []


@pytest.mark.asyncio
async def test_live_token_authenticates_and_logs_nothing(log):
    request = _request()

    await auth.verify_secret_token(
        request=request,
        secret_token=_token(expires_in_seconds=600),
    )

    assert request.state.user_id == U
    assert request.state.project_id == P
    assert log.calls == []


@pytest.mark.asyncio
async def test_clock_skewed_token_is_unauthorized_not_internal(log):
    # `iat` turns on PyJWT's "not issued in the future" check, which raises
    # `ImmatureSignatureError` — an `InvalidTokenError` that is neither a `DecodeError` nor an
    # `ExpiredSignatureError`. Without a handler for it a skewed signer clock would 500.
    with pytest.raises(UnauthorizedException) as raised:
        await auth.verify_secret_token(
            request=_request(),
            secret_token=_token(expires_in_seconds=600, issued_in_seconds=300),
        )

    assert raised.value.status_code == 401
    assert raised.value.detail["reason"] == "invalid_token"

    (_, event, fields) = log.of("debug")[0]
    assert event == "[auth] secret token unauthorized"
    assert fields["reason"] == "invalid_token"
    assert fields["error"] == "ImmatureSignatureError"


@pytest.mark.asyncio
async def test_small_clock_skew_still_authenticates(log):
    # Signer and verifier can be different replicas; drift under the leeway must not fail auth.
    request = _request()

    await auth.verify_secret_token(
        request=request,
        secret_token=_token(expires_in_seconds=600, issued_in_seconds=10),
    )

    assert request.state.user_id == U
    assert log.calls == []


@pytest.mark.asyncio
async def test_signed_token_records_exact_issued_at_lifetime(log):
    token = await auth.sign_secret_token(
        run_deadline=None,
        user_id=U,
        project_id=P,
        organization_id=O,
        envelope=envelope_for_claims(user_id=U, project_id=P, organization_id=O),
    )

    claims = decode(
        jwt=token,
        key=SECRET_KEY,
        algorithms=["HS256"],
    )

    assert isinstance(claims["iat"], int)
    assert isinstance(claims["exp"], int)
    assert claims["exp"] - claims["iat"] == auth._SECRET_EXP


@pytest.mark.asyncio
async def test_intentional_http_exception_survives_verification(log, monkeypatch):
    expected = HTTPException(status_code=401, detail="Intentional denial")

    def reject(*args, **kwargs):
        raise expected

    monkeypatch.setattr(auth, "decode", reject)

    with pytest.raises(HTTPException) as raised:
        await auth.verify_secret_token(
            request=_request(), secret_token=_token(expires_in_seconds=60)
        )

    assert raised.value is expected


@pytest.mark.asyncio
async def test_unexpected_verification_error_stays_internal(log, monkeypatch):
    def fail(*args, **kwargs):
        raise RuntimeError("unexpected")

    monkeypatch.setattr(auth, "decode", fail)

    with pytest.raises(InternalServerErrorException) as raised:
        await auth.verify_secret_token(
            request=_request(), secret_token=_token(expires_in_seconds=60)
        )

    assert raised.value.status_code == 500


def test_unauthorized_reason_reads_the_raiser_s_reason():
    # This is what the middleware's 401 branch logs, so a 401 is one grep either way.
    assert (
        auth._unauthorized_reason(UnauthorizedException(reason="expired_signature"))
        == "expired_signature"
    )
    assert auth._unauthorized_reason(HTTPException(401, "Unauthorized")) is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("configured_key", "presented_token"),
    [
        ("replace-me", "replace-me"),
        (" replace-me ", " replace-me "),
        (" replace-me ", "replace-me"),
        ("", ""),
        ("   ", "   "),
    ],
)
async def test_verify_access_token_rejects_unset_or_placeholder_key(
    monkeypatch, configured_key, presented_token
):
    monkeypatch.setattr(auth, "_SECRET_KEY", configured_key)
    request = _request()

    with pytest.raises(UnauthorizedException):
        await auth.verify_access_token(request=request, access_token=presented_token)

    assert not getattr(request.state, "admin", False)


@pytest.mark.asyncio
async def test_verify_access_token_accepts_matching_real_key_and_rejects_mismatch(
    monkeypatch,
):
    monkeypatch.setattr(auth, "_SECRET_KEY", SECRET_KEY)

    ok_request = _request()
    await auth.verify_access_token(request=ok_request, access_token=SECRET_KEY)
    assert ok_request.state.admin is True

    bad_request = _request()
    with pytest.raises(UnauthorizedException):
        await auth.verify_access_token(request=bad_request, access_token="wrong-key")
    assert not getattr(bad_request.state, "admin", False)

    non_ascii_request = _request()
    with pytest.raises(UnauthorizedException):
        await auth.verify_access_token(
            request=non_ascii_request, access_token="cl\u00e9"
        )
    assert not getattr(non_ascii_request.state, "admin", False)


@pytest.mark.asyncio
@pytest.mark.parametrize("bad_key", ["", "   ", "replace-me", " replace-me "])
async def test_verify_secret_token_rejects_token_signed_with_placeholder_or_empty_key(
    monkeypatch, bad_key
):
    monkeypatch.setattr(auth, "_SECRET_KEY", bad_key)
    monkeypatch.setattr(auth, "_SECRET_TOKEN_KEY", bad_key)
    now = datetime.now(timezone.utc)
    signing_key = bad_key if bad_key else SECRET_KEY
    forged = encode(
        payload={
            "user_id": U,
            "project_id": P,
            "organization_id": O,
            **_envelope_claims(),
            "iat": int(now.timestamp()),
            "exp": int((now + timedelta(seconds=600)).timestamp()),
        },
        key=signing_key,
        algorithm="HS256",
    )

    with pytest.raises(UnauthorizedException):
        await auth.verify_secret_token(request=_request(), secret_token=forged)


@pytest.mark.asyncio
@pytest.mark.parametrize("bad_key", ["", "   ", "replace-me", " replace-me "])
async def test_sign_secret_token_refuses_placeholder_or_empty_key(monkeypatch, bad_key):
    monkeypatch.setattr(auth, "_SECRET_KEY", bad_key)
    monkeypatch.setattr(auth, "_SECRET_TOKEN_KEY", bad_key)

    with pytest.raises(InternalServerErrorException):
        await auth.sign_secret_token(
            run_deadline=None,
            user_id=U,
            project_id=P,
            organization_id=O,
            envelope=envelope_for_claims(user_id=U, project_id=P, organization_id=O),
        )
