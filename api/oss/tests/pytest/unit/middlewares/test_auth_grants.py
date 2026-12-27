"""A grant ADDS one capability to a general-purpose Secret token; a scope CONFINES one.

The secret-resolve grant is what lets the platform runtime read write-only vault secrets in
plaintext. These pin the axis separation: a granted token stays valid everywhere (unlike a
scoped one), the claim round-trips into ``request.state.token_grants``, and principals
without it — including plain unscoped tokens — read as grant-less.
"""

from datetime import datetime, timedelta, timezone

import pytest
from jwt import decode, encode
from starlette.requests import Request

from oss.src.middlewares import auth
from oss.src.utils.exceptions import UnauthorizedException
from oss.tests.pytest.utils.principals import envelope_for_claims


SECRET_KEY = "unit-test-secret-key-with-32-bytes"

# Scope ids are UUIDs: a minted token carries a run envelope whose authority must
# name the same organization and project.
U = "00000000-0000-4000-8000-0000000000a1"
P = "00000000-0000-4000-8000-0000000000b2"
O = "00000000-0000-4000-8000-0000000000c3"  # noqa: E741


class _RecordingLog:
    def __init__(self):
        self.calls = []

    def __getattr__(self, level):
        def log(event, *args, **fields):
            self.calls.append((level, event, fields))

        return log


@pytest.fixture(name="log")
def _log(monkeypatch):
    recorder = _RecordingLog()
    monkeypatch.setattr(auth, "log", recorder)
    monkeypatch.setattr(auth, "_SECRET_TOKEN_KEY", SECRET_KEY)
    return recorder


def _envelope_claims() -> dict:
    from oss.src.core.access.principals import envelope_to_claims

    return envelope_to_claims(
        envelope=envelope_for_claims(user_id=U, project_id=P, organization_id=O)
    )


def _request(path: str = "/vault/v1/secrets/") -> Request:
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


def _claims(token: str) -> dict:
    return decode(
        jwt=token,
        key=SECRET_KEY,
        algorithms=["HS256"],
        options={"verify_exp": False},
    )


@pytest.mark.asyncio
async def test_granted_token_carries_the_claim_and_stays_valid_on_any_path(log):
    token = await auth.sign_secret_token(
        run_deadline=None,
        user_id=U,
        project_id=P,
        grants=[auth.SECRET_RESOLVE_GRANT],
        organization_id=O,
        envelope=envelope_for_claims(user_id=U, project_id=P, organization_id=O),
    )

    assert _claims(token)["grants"] == [auth.SECRET_RESOLVE_GRANT]
    # A grant must never confine the token the way a scope does: the runtime uses this same
    # credential for workflows, tools, and session coordination.
    for path in (
        "/vault/v1/secrets/",
        "/workflows/123/revisions/commit",
        "/access/permissions/check",
    ):
        request = _request(path=path)
        await auth.verify_secret_token(request=request, secret_token=token)
        assert auth.request_has_grant(request, auth.SECRET_RESOLVE_GRANT)

    assert log.calls == []


@pytest.mark.asyncio
async def test_plain_token_carries_no_grants_claim_and_reads_grant_less(log):
    token = await auth.sign_secret_token(
        run_deadline=None,
        user_id=U,
        project_id=P,
        organization_id=O,
        envelope=envelope_for_claims(user_id=U, project_id=P, organization_id=O),
    )

    assert "grants" not in _claims(token)

    request = _request()
    await auth.verify_secret_token(request=request, secret_token=token)

    assert request.state.token_grants == ()
    assert not auth.request_has_grant(request, auth.SECRET_RESOLVE_GRANT)


def test_request_without_verified_token_has_no_grants():
    # Session and ApiKey principals never populate token_grants at all.
    assert not auth.request_has_grant(_request(), auth.SECRET_RESOLVE_GRANT)


@pytest.mark.asyncio
async def test_unknown_grant_is_rejected_at_issuance(log):
    with pytest.raises(ValueError, match="unsupported grant"):
        await auth.sign_secret_token(
            run_deadline=None,
            user_id=U,
            grants=["something-else"],
            project_id=P,
            organization_id=O,
            envelope=envelope_for_claims(user_id=U, project_id=P, organization_id=O),
        )


@pytest.mark.asyncio
async def test_unknown_grant_is_rejected_at_consumption(log):
    expiry = datetime.now(timezone.utc) + timedelta(seconds=600)
    token = encode(
        payload={
            "user_id": U,
            "grants": ["something-else"],
            "exp": int(expiry.timestamp()),
        },
        key=SECRET_KEY,
        algorithm="HS256",
        headers={"kid": "secret-token-1"},
    )

    with pytest.raises(UnauthorizedException) as rejected:
        await auth.verify_secret_token(request=_request(), secret_token=token)

    assert rejected.value.status_code == 401
    assert rejected.value.detail["reason"] == "invalid_token"


@pytest.mark.asyncio
async def test_grants_ride_expiry_unchanged(log):
    # The grant changes what the token may READ, never how long it lives.
    now = datetime.now(timezone.utc).timestamp()
    claims = _claims(
        await auth.sign_secret_token(
            run_deadline=None,
            user_id=U,
            grants=[auth.SECRET_RESOLVE_GRANT],
            project_id=P,
            organization_id=O,
            envelope=envelope_for_claims(user_id=U, project_id=P, organization_id=O),
        )
    )

    assert now + 15 * 60 - 5 < claims["exp"] < now + 15 * 60 + 5


@pytest.mark.asyncio
async def test_forged_grants_on_a_foreign_signed_token_are_rejected(log):
    expiry = datetime.now(timezone.utc) + timedelta(seconds=600)
    forged = encode(
        payload={
            "user_id": U,
            "grants": [auth.SECRET_RESOLVE_GRANT],
            "exp": int(expiry.timestamp()),
        },
        key="some-other-key-entirely-not-ours!",
        algorithm="HS256",
        headers={"kid": "secret-token-1"},
    )

    # The concrete rejection, not any failure: a signature check that broke into an
    # AttributeError would otherwise still read as "rejected".
    with pytest.raises(UnauthorizedException) as rejected:
        await auth.verify_secret_token(request=_request(), secret_token=forged)

    assert rejected.value.status_code == 401
    assert rejected.value.detail["reason"] == "invalid_token"
