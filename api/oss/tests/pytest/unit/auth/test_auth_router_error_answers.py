"""The sign-in routes answer an unexpected failure with a fixed text."""

from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from entrypoints.routers import app
from oss.src.apis.fastapi.auth import router as auth_router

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

    monkeypatch.setattr(auth_router.auth_service, "discover", discover)

    response = client.post("/api/auth/discover", json={"email": "user@example.com"})

    assert response.status_code == 500
    assert response.json() == {"detail": "Something went wrong. Please try again."}
    assert _SECRET_TEXT not in response.text
    assert [(level, event) for level, event, _ in events] == [
        ("error", "[AUTH] discover failed")
    ]
    assert events[0][2].get("exc_info") is True
