"""Which key verifies a secret token.

A token with the key id `secret-token-1` verifies only with AGENTA_SECRET_TOKEN_KEY. A
token without a key id verifies only with AGENTA_AUTH_KEY. Everything else is refused.
Every token here is a real JWT.
"""

import base64
import hashlib
import hmac
import json
from datetime import datetime, timezone

import pytest
from jwt import encode, get_unverified_header
from starlette.requests import Request

from oss.src.core.access.principals import envelope_to_claims
from oss.src.middlewares import auth
from oss.src.utils.exceptions import UnauthorizedException
from oss.tests.pytest.utils.principals import envelope_for_claims

AUTH_KEY = "unit-test-auth-key-with-32-bytes-00"  # gitleaks:allow
TOKEN_KEY = "unit-test-token-key-with-32-bytes-0"  # gitleaks:allow
KEY_ID = "secret-token-1"

USER_ID = "00000000-0000-4000-8000-0000000000a1"
PROJECT_ID = "00000000-0000-4000-8000-0000000000b2"
ORGANIZATION_ID = "00000000-0000-4000-8000-0000000000c3"
SCOPE = {
    "user_id": USER_ID,
    "project_id": PROJECT_ID,
    "organization_id": ORGANIZATION_ID,
}


@pytest.fixture(autouse=True)
def _keys(monkeypatch):
    monkeypatch.setattr(auth, "_SECRET_KEY", AUTH_KEY)
    monkeypatch.setattr(auth, "_SECRET_TOKEN_KEY", TOKEN_KEY)


def _claims(expires_in: int = 600) -> dict:
    now = int(datetime.now(timezone.utc).timestamp())
    return {
        **SCOPE,
        **envelope_to_claims(envelope=envelope_for_claims(**SCOPE)),
        "iat": now - 3600,
        "exp": now + expires_in,
        "run_deadline_at": now + 3600,
    }


def _token(key: str, *, kid=None, algorithm: str = "HS256", **claims) -> str:
    return encode(
        payload=_claims(**claims),
        key=key,
        algorithm=algorithm,
        headers={"kid": kid} if kid is not None else None,
    )


def _token_with_header(key: str, header: dict) -> str:
    """A correctly signed token with a header that PyJWT refuses to write."""

    def _part(value: dict) -> bytes:
        return base64.urlsafe_b64encode(json.dumps(value).encode()).rstrip(b"=")

    signed = _part(header) + b"." + _part(_claims())
    signature = hmac.new(key.encode(), signed, hashlib.sha256).digest()
    return (signed + b"." + base64.urlsafe_b64encode(signature).rstrip(b"=")).decode()


def _request(path: str = "/otlp/v1/traces") -> Request:
    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": path,
            "headers": [],
            "query_string": b"",
            "scheme": "http",
            "server": ("testserver", 80),
            "root_path": "",
        }
    )


async def _refused(token: str, path: str = "/otlp/v1/traces") -> None:
    request = _request(path)
    with pytest.raises(UnauthorizedException) as raised:
        await auth.verify_secret_token(request=request, secret_token=token)
    assert raised.value.detail["reason"] == "invalid_token"
    assert not hasattr(request.state, "user_id")


@pytest.mark.parametrize(("key", "kid"), [(AUTH_KEY, None), (TOKEN_KEY, KEY_ID)])
async def test_a_token_verifies_with_the_key_that_its_key_id_names(key, kid):
    request = _request()

    await auth.verify_secret_token(request=request, secret_token=_token(key, kid=kid))

    assert request.state.user_id == USER_ID


@pytest.mark.parametrize(
    ("key", "kid"),
    [
        (AUTH_KEY, KEY_ID),
        (TOKEN_KEY, None),
        (AUTH_KEY, "secret-token-2"),
        (TOKEN_KEY, "secret-token-2"),
        (AUTH_KEY, ""),
        (TOKEN_KEY, KEY_ID.upper()),
    ],
)
async def test_a_wrong_key_or_an_unknown_key_id_is_refused(key, kid):
    await _refused(_token(key, kid=kid))


@pytest.mark.parametrize("key", [AUTH_KEY, TOKEN_KEY])
@pytest.mark.parametrize("kid", [None, 1, True, [KEY_ID], {"id": KEY_ID}])
async def test_a_key_id_that_is_not_a_string_is_refused(key, kid):
    await _refused(_token_with_header(key, {"alg": "HS256", "typ": "JWT", "kid": kid}))


@pytest.mark.parametrize("unset", ["", "   ", "replace-me"])
async def test_a_key_id_token_is_refused_while_the_key_is_not_set(monkeypatch, unset):
    monkeypatch.setattr(auth, "_SECRET_TOKEN_KEY", unset)

    await _refused(_token(TOKEN_KEY, kid=KEY_ID))
    await _refused(_token(AUTH_KEY, kid=KEY_ID))
    await _refused(_token_with_header(unset, {"alg": "HS256", "kid": KEY_ID}))


@pytest.mark.parametrize(
    ("token_key", "kid", "reason"),
    [
        (TOKEN_KEY, "caller-chosen-key-id", "signing_key_id_unknown"),
        ("", KEY_ID, "signing_key_not_configured"),
    ],
)
async def test_the_log_says_why_no_key_was_selected(
    monkeypatch, token_key, kid, reason
):
    events = []
    monkeypatch.setattr(auth, "_SECRET_TOKEN_KEY", token_key)
    monkeypatch.setattr(
        auth.log, "warn", lambda message, **fields: events.append((message, fields))
    )

    await _refused(_token(TOKEN_KEY, kid=kid))

    fields = {"path": "/otlp/v1/traces", "method": "POST", "reason": reason}
    assert events == [("[auth] secret token unauthorized", fields)]


@pytest.mark.parametrize(
    ("key", "kid", "algorithm", "reason"),
    [
        (AUTH_KEY, KEY_ID, "HS256", "invalid_signature"),
        (TOKEN_KEY, None, "HS256", "invalid_signature"),
        (TOKEN_KEY, KEY_ID, "HS512", "invalid_algorithm"),
        ("", KEY_ID, "none", "invalid_algorithm"),
    ],
)
async def test_the_log_warns_about_a_wrong_signature_or_algorithm(
    monkeypatch, key, kid, algorithm, reason
):
    warnings = []
    monkeypatch.setattr(
        auth.log, "warn", lambda message, **fields: warnings.append((message, fields))
    )

    await _refused("not-a-token")
    assert warnings == []
    await _refused(_token(key, kid=kid, algorithm=algorithm))

    fields = {"path": "/otlp/v1/traces", "method": "POST", "reason": reason}
    assert warnings == [("[auth] secret token unauthorized", fields)]


@pytest.mark.parametrize(
    ("key", "kid", "algorithm"),
    [
        (TOKEN_KEY, "caller-chosen-key-id", "HS256"),
        (AUTH_KEY, KEY_ID, "HS256"),
        (TOKEN_KEY, KEY_ID, "HS512"),
    ],
)
async def test_the_path_cannot_add_a_field_to_the_warning(
    monkeypatch, key, kid, algorithm
):
    paths = []
    monkeypatch.setattr(
        auth.log, "warn", lambda message, **fields: paths.append(fields["path"])
    )

    await _refused(
        _token(key, kid=kid, algorithm=algorithm),
        path="/x reason=ok " + "a" * 5000,
    )

    [path] = paths
    assert path.startswith('"/x reason\\x3dok a')
    assert path.endswith('a"')
    assert len(path) < 300


async def test_a_token_without_a_key_id_still_works_while_the_key_is_not_set(
    monkeypatch,
):
    monkeypatch.setattr(auth, "_SECRET_TOKEN_KEY", "")
    request = _request()

    await auth.verify_secret_token(request=request, secret_token=_token(AUTH_KEY))

    assert request.state.user_id == USER_ID


@pytest.mark.parametrize(("key", "kid"), [(AUTH_KEY, None), (TOKEN_KEY, KEY_ID)])
@pytest.mark.parametrize("algorithm", ["HS384", "HS512", "none"])
async def test_another_algorithm_is_refused(key, kid, algorithm):
    await _refused(
        _token("" if algorithm == "none" else key, kid=kid, algorithm=algorithm)
    )


@pytest.mark.parametrize(("key", "kid"), [(AUTH_KEY, None), (TOKEN_KEY, KEY_ID)])
def test_the_claims_of_an_expired_token_follow_the_same_table(key, kid):
    other = TOKEN_KEY if key == AUTH_KEY else AUTH_KEY
    expired = _token(key, kid=kid, expires_in=-100)
    forged = _token(other, kid=kid, expires_in=-100)

    assert auth._signature_verified_claims(expired)["user_id"] == USER_ID
    assert auth._signature_verified_claims(forged) == {}
    assert 95 <= auth._expired_seconds_ago(expired) <= 110


async def test_an_expired_key_id_token_reports_expired_signature():
    with pytest.raises(UnauthorizedException) as raised:
        await auth.verify_secret_token(
            request=_request(),
            secret_token=_token(TOKEN_KEY, kid=KEY_ID, expires_in=-100),
        )

    assert raised.value.detail["reason"] == "expired_signature"


async def test_the_secret_token_key_does_not_open_an_admin_route():
    request = _request("/admin/simple/accounts/")

    with pytest.raises(UnauthorizedException):
        await auth.verify_access_token(request=request, access_token=TOKEN_KEY)
    assert not getattr(request.state, "admin", False)

    await auth.verify_access_token(request=request, access_token=AUTH_KEY)
    assert request.state.admin is True


async def test_the_api_still_signs_with_the_auth_key_and_no_key_id():
    token = await auth.sign_secret_token(
        **SCOPE, envelope=envelope_for_claims(**SCOPE), run_deadline_at=None
    )

    assert "kid" not in get_unverified_header(token)
    await auth.verify_secret_token(request=_request(), secret_token=token)
