"""A browser session (`Bearer`) for an account made through the admin API.

Organization writes refuse every API key (CONTRACT section 6, service-identity), so a
test that changes an organization signs in as the person, the way the web app does.
"""

import secrets

import pytest

_PASSWORD = f"pw-{secrets.token_urlsafe(18)}"
_SESSIONS: dict[tuple[str, str], dict] = {}
_PASSWORD_SIGN_IN: bool | None = None


def _skip_without_password_sign_in(admin_api) -> None:
    """A deployment with another email method (`email:otp`) has no `/auth/signin`."""
    global _PASSWORD_SIGN_IN
    if _PASSWORD_SIGN_IN is None:
        response = admin_api(
            "POST",
            "/auth/signin",
            headers={
                "Authorization": None,
                "rid": "emailpassword",
                "st-auth-mode": "header",
            },
            json={"formFields": []},
        )
        _PASSWORD_SIGN_IN = response.status_code != 404
    if not _PASSWORD_SIGN_IN:
        pytest.skip("this deployment has no password sign-in")


def session_headers(admin_api, *, user_id: str, email: str) -> dict:
    """`Authorization: Bearer ...` for this user. Adds a password identity once, then
    signs in through `/auth/signin`, as the web app does."""

    cache_key = (str(user_id), email)
    if cache_key in _SESSIONS:
        return _SESSIONS[cache_key]
    _skip_without_password_sign_in(admin_api)

    response = admin_api(
        "POST",
        "/admin/simple/accounts/users/identities/",
        json={
            "user_ref": {"id": str(user_id)},
            "user_identity": {
                "method": "email:password",
                "subject": email,
                "email": email,
                "password": _PASSWORD,
                "verified": True,
            },
        },
    )
    assert response.status_code == 200, response.text

    response = admin_api(
        "POST",
        "/auth/signin",
        headers={
            "Authorization": None,
            "rid": "emailpassword",
            "st-auth-mode": "header",
        },
        json={
            "formFields": [
                {"id": "email", "value": email},
                {"id": "password", "value": _PASSWORD},
            ]
        },
    )
    assert response.status_code == 200, response.text
    assert response.json().get("status") == "OK", response.text
    headers = {"Authorization": f"Bearer {response.headers['st-access-token']}"}
    _SESSIONS[cache_key] = headers
    return headers
