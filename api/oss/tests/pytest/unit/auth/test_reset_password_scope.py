"""A password reset link is made only for a member of the caller's project."""

from types import SimpleNamespace

from oss.src.core.access.dtos import (
    PrincipalKind,
    PrincipalRef,
    RequestCredentialKind,
)
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest

from oss.src.core.auth.helper import email_log_ref
from oss.src.routers import user_profile
from oss.src.services import user_service
from oss.src.utils.env import env

# The service itself, kept before the `wiring` fixture replaces it on the module.
_generate_user_password_reset_link = user_service.generate_user_password_reset_link


def _request():
    return SimpleNamespace(
        headers={"x-forwarded-for": "203.0.113.10"},
        state=SimpleNamespace(
            user_id=str(uuid4()),
            project_id=str(uuid4()),
            principal=PrincipalRef(kind=PrincipalKind.HUMAN, id=uuid4()),
            credential_kind=RequestCredentialKind.BEARER_SESSION,
        ),
    )


@pytest.fixture
def wiring(monkeypatch):
    monkeypatch.setattr(
        user_profile, "check_action_access", AsyncMock(return_value=True)
    )
    link = AsyncMock(return_value="https://example.test/reset")
    monkeypatch.setattr(
        user_profile.user_service, "generate_user_password_reset_link", link
    )
    project = SimpleNamespace(organization_id=uuid4())
    monkeypatch.setattr(
        user_profile.db_manager, "get_project_by_id", AsyncMock(return_value=project)
    )
    monkeypatch.setattr(
        user_profile.db_manager,
        "get_organization_owner",
        AsyncMock(return_value=SimpleNamespace(id=uuid4())),
    )
    monkeypatch.setattr(env.agenta.access, "sso_required_domains", {"agenta.ai"})
    return link


def _members(monkeypatch, is_member):
    """The membership resolver's answer for the target user in the caller's project."""
    service = SimpleNamespace(is_member=is_member)
    monkeypatch.setattr(user_profile, "get_memberships_service", lambda: service)
    return service


@pytest.mark.asyncio
async def test_reset_is_refused_for_a_user_outside_the_project(monkeypatch, wiring):
    # The resolver answers no for a user without a row and for a removed member.
    _members(monkeypatch, AsyncMock(return_value=False))

    response = await user_profile.reset_user_password(_request(), user_id=str(uuid4()))

    assert response.status_code == 404
    wiring.assert_not_awaited()


@pytest.mark.asyncio
async def test_reset_is_refused_for_a_malformed_user_id(monkeypatch, wiring):
    service = _members(monkeypatch, AsyncMock(return_value=True))

    response = await user_profile.reset_user_password(_request(), user_id="nope")

    assert response.status_code == 404
    service.is_member.assert_not_awaited()
    wiring.assert_not_awaited()


@pytest.mark.asyncio
async def test_reset_link_is_made_for_a_project_member(monkeypatch, wiring):
    service = _members(monkeypatch, AsyncMock(return_value=True))
    request = _request()
    user_id = str(uuid4())

    result = await user_profile.reset_user_password(request, user_id=user_id)

    assert result == "https://example.test/reset"
    assert wiring.await_args.kwargs["user_id"] == user_id
    assert service.is_member.await_args.kwargs == {
        "user_id": UUID(user_id),
        "project_id": UUID(request.state.project_id),
    }


class _Log:
    def __init__(self):
        self.lines = []

    def info(self, message, *args, **kwargs):
        self.lines.append((message, kwargs))


@pytest.fixture
def service(monkeypatch):
    """The real link service, with the SDK and the user lookup replaced."""
    monkeypatch.setattr(env.agenta.access, "sso_required_domains", {"agenta.ai"})
    monkeypatch.setattr(env.agenta, "crypt_key", "test-crypt-key")
    sdk = AsyncMock(return_value="https://example.test/reset")
    monkeypatch.setattr(user_service, "create_reset_password_link", sdk)
    log = _Log()
    monkeypatch.setattr(user_service, "log", log)
    return SimpleNamespace(sdk=sdk, log=log)


TARGET_USER_ID = str(uuid4())


def _users(monkeypatch, target_email: str):
    async def _get_user_with_id(user_id):
        email = target_email if user_id == TARGET_USER_ID else "admin@customer.com"
        return SimpleNamespace(uid=f"uid-{user_id}", email=email, username="admin")

    monkeypatch.setattr(user_service.db_manager, "get_user_with_id", _get_user_with_id)


@pytest.mark.asyncio
async def test_service_refuses_a_link_for_an_sso_required_domain(monkeypatch, service):
    _users(monkeypatch, "Member@Agenta.AI")

    with pytest.raises(user_service.PasswordResetNotAllowedError):
        await user_service.generate_user_password_reset_link(
            user_id=TARGET_USER_ID,
            admin_user_id="admin",
            project_id="project-1",
            organization_id="organization-1",
            client_ip="203.0.113.10",
        )

    service.sdk.assert_not_awaited()
    assert service.log.lines == [
        (
            "[AUTH] Password reset link refused, the domain requires SSO",
            {
                "actor_user_id": "admin",
                "target_user_id": TARGET_USER_ID,
                "project_id": "project-1",
                "organization_id": "organization-1",
                "client_ip": "203.0.113.10",
                "email_ref": email_log_ref("member@agenta.ai"),
            },
        )
    ]


@pytest.mark.asyncio
async def test_service_makes_a_link_for_other_domains(monkeypatch, service):
    _users(monkeypatch, "member@customer.com")
    # No mail service, so the service returns the link.
    monkeypatch.setattr(type(env.smtp), "enabled", property(lambda self: False))
    monkeypatch.setattr(type(env.sendgrid), "enabled", property(lambda self: False))

    link = await user_service.generate_user_password_reset_link(
        user_id=TARGET_USER_ID, admin_user_id="admin"
    )

    assert link == "https://example.test/reset"
    service.sdk.assert_awaited_once()


@pytest.mark.asyncio
async def test_route_answers_403_for_a_member_of_an_sso_required_domain(
    monkeypatch, wiring, service
):
    _members(monkeypatch, AsyncMock(return_value=True))
    monkeypatch.setattr(
        user_profile.user_service,
        "generate_user_password_reset_link",
        _generate_user_password_reset_link,
    )
    _users(monkeypatch, "Member@Agenta.AI")
    request = _request()

    response = await user_profile.reset_user_password(request, user_id=TARGET_USER_ID)

    assert response.status_code == 403
    assert response.body == b'{"detail":"Access Denied."}'
    service.sdk.assert_not_awaited()
    [(_, fields)] = service.log.lines
    assert fields["actor_user_id"] == request.state.user_id
    assert fields["project_id"] == request.state.project_id
    assert fields["client_ip"] == "203.0.113.10"
