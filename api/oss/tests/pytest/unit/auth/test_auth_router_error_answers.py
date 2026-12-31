"""The sign-in routes answer an unexpected failure with a fixed text, and the SSO
callback gives one answer for every pair of slugs that cannot sign in."""

from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from entrypoints.routers import app
from oss.src.apis.fastapi.auth import router as auth_router

# These tests send requests through the real app.
pytestmark = pytest.mark.usefixtures("supertokens_initialized")

_SECRET_TEXT = "connection to db-internal-host:5432 refused"


class _Providers:
    """Stands in for the providers DAO: one provider row, or none, per test."""

    provider = None
    error = None
    lookups: list = []

    async def get_by_slug(self, *, slug, organization_id):
        type(self).lookups.append((slug, organization_id))
        if type(self).error:
            raise type(self).error
        return type(self).provider


@pytest.fixture
def sso(monkeypatch):
    """Patches the two lookups of the SSO callback. Returns a setter for their rows."""
    state = SimpleNamespace(organization=None, organization_error=None)

    async def get_organization_by_slug(slug):
        if state.organization_error:
            raise state.organization_error
        return state.organization

    monkeypatch.setattr(
        auth_router.db_manager, "get_organization_by_slug", get_organization_by_slug
    )
    monkeypatch.setattr(_Providers, "provider", None)
    monkeypatch.setattr(_Providers, "error", None)
    monkeypatch.setattr(_Providers, "lookups", [])
    monkeypatch.setattr(auth_router, "OrganizationProvidersDAO", _Providers)
    return state


@pytest.fixture
def events(monkeypatch):
    seen = []
    for level in ("info", "error"):
        monkeypatch.setattr(
            auth_router.log,
            level,
            lambda event, _level=level, **fields: seen.append((_level, event, fields)),
        )
    return seen


@pytest.fixture
def client():
    return TestClient(app, raise_server_exceptions=False, follow_redirects=False)


def _organization():
    return SimpleNamespace(id=uuid4(), slug="acme")


def _provider(**flags):
    return SimpleNamespace(slug="okta", flags=flags)


_CALLBACK = "/api/auth/sso/callback/acme/okta?code=c1&state=s1"


def _refusal_cases():
    return {
        "organization_unknown": (None, None),
        "provider_unknown": (_organization(), None),
        "provider_inactive": (_organization(), _provider(is_active=False)),
        "provider_without_flags": (_organization(), _provider()),
    }


def test_sso_callback_gives_one_answer_for_every_pair_that_cannot_sign_in(client, sso):
    answers = {}
    for name, (organization, provider) in _refusal_cases().items():
        sso.organization = organization
        _Providers.provider = provider
        response = client.get(_CALLBACK)
        answers[name] = (
            response.status_code,
            response.content,
            response.headers.get("content-type"),
            tuple(sorted(response.headers.keys())),
        )

    assert set(answers.values()) == {answers["organization_unknown"]}
    status_code, content, _, _ = answers["organization_unknown"]
    assert status_code == 404
    assert content == b'{"detail":"This sign-in link is not valid."}'
    assert b"acme" not in content and b"okta" not in content


def test_sso_callback_looks_up_the_provider_for_an_unknown_organization(client, sso):
    client.get(_CALLBACK)

    assert _Providers.lookups == [("okta", "00000000-0000-0000-0000-000000000000")]


def test_sso_callback_looks_up_the_provider_in_the_organization_of_the_slug(
    client, sso
):
    sso.organization = _organization()
    _Providers.provider = _provider(is_active=True)

    client.get(_CALLBACK)

    assert _Providers.lookups == [("okta", str(sso.organization.id))]


def test_sso_callback_log_fields_are_encoded_and_capped(client, sso, events):
    long_slug = "a" * 500

    client.get(f"/api/auth/sso/callback/{long_slug}/okta%C2%85%20reason=none")

    [(_, _, fields)] = events
    assert fields["organization_slug"] == "a" * 128
    assert fields["provider_slug"] == "okta%C2%85%20reason%3Dnone"


def test_sso_callback_with_a_control_character_stops_before_the_route(
    client, sso, events
):
    response = client.get("/api/auth/sso/callback/acme/okta%1B%0A%20reason=none")

    assert response.status_code == 400
    assert response.json() == {"detail": "This request is not valid."}
    assert events == []


def test_sso_callback_logs_why_it_refused(client, sso, events):
    reasons = []
    for organization, provider in _refusal_cases().values():
        sso.organization = organization
        _Providers.provider = provider
        events.clear()
        client.get(_CALLBACK)
        [(level, event, fields)] = events
        assert (level, event) == ("info", "[AUTH] sso callback refused")
        reasons.append(fields["reason"])

    assert reasons == [
        "organization_unknown",
        "provider_unknown",
        "provider_inactive",
        "provider_inactive",
    ]


def test_sso_callback_redirects_an_active_provider(client, sso):
    sso.organization = _organization()
    _Providers.provider = _provider(is_active=True)

    response = client.get(_CALLBACK)

    assert response.status_code == 302
    assert response.headers["location"] == (
        "/auth/callback/sso:acme:okta?code=c1&state=s1"
    )


@pytest.mark.parametrize("failing", ["organization", "provider"])
def test_sso_callback_failure_returns_no_exception_text(client, sso, events, failing):
    if failing == "organization":
        sso.organization_error = RuntimeError(_SECRET_TEXT)
    else:
        sso.organization = _organization()
        _Providers.error = RuntimeError(_SECRET_TEXT)

    response = client.get(_CALLBACK)

    assert response.status_code == 500
    assert response.json() == {"detail": "Something went wrong. Please try again."}
    assert _SECRET_TEXT not in response.text
    assert [(level, event) for level, event, _ in events] == [
        ("error", "[AUTH] sso callback failed")
    ]
    assert events[0][2].get("exc_info") is True


def test_discover_failure_returns_no_exception_text(client, monkeypatch, events):
    async def discover(email):
        raise RuntimeError(_SECRET_TEXT)

    async def allow(**_):
        return None

    monkeypatch.setattr(auth_router.auth_service, "discover", discover)
    # The limit per client IP counts in Redis, which the unit env does not have.
    monkeypatch.setattr(auth_router, "enforce_auth_discover_rate_limit", allow)

    response = client.post("/api/auth/discover", json={"email": "user@example.com"})

    assert response.status_code == 500
    assert response.json() == {"detail": "Something went wrong. Please try again."}
    assert _SECRET_TEXT not in response.text
    assert [(level, event) for level, event, _ in events] == [
        ("error", "[AUTH] discover failed")
    ]
    assert events[0][2].get("exc_info") is True
