"""Invitation e-mails count against the organization they invite to, after the access
check, so a member cannot spend another organization's allowance or spend it without
the right to invite."""

from types import SimpleNamespace
from uuid import uuid4

import pytest
from fakeredis import FakeServer
from fakeredis.aioredis import FakeRedis

from oss.src.core.cost_limits import service
from oss.src.models.api.workspace_models import InviteRequest, ResendInviteRequest
from oss.src.routers import organization_router
from oss.src.utils.env import CostLimitConfig, env


@pytest.fixture
def redis(monkeypatch):
    client = FakeRedis(server=FakeServer(), decode_responses=False)
    monkeypatch.setattr(service, "_counter_store", lambda: client)
    monkeypatch.setattr(env.agenta.api.cost_limits, "enabled", True)
    monkeypatch.setitem(
        env.agenta.api.cost_limits.limits,
        "emails",
        CostLimitConfig(user=10, organization=2, window_seconds=86400),
    )
    return client


@pytest.fixture
def invitations(monkeypatch):
    """The target organization, its project, and a switch for the caller's access."""
    target = uuid4()
    access = {"allowed": True}
    sent: list[str] = []

    async def _project(workspace_id):
        return SimpleNamespace(id=uuid4(), organization_id=target)

    async def _access(**_):
        return access["allowed"]

    async def _write():
        return True

    async def _role(payload, organization_id):
        return "editor"

    async def _owner(organization_id):
        return SimpleNamespace(email="owner@example.com")

    async def _entitled(**_):
        return True, None, None

    async def _invite(*, payload, **_):
        sent.append(payload.email)
        return {"ok": True}

    async def _resend(payload, **_):
        sent.append(payload.email)
        return {"ok": True}

    os_ = organization_router.organization_service
    monkeypatch.setattr(os_, "get_project_of_workspace_ref", _project)
    monkeypatch.setattr(os_, "resolve_workspace_invite_role", _role)
    monkeypatch.setattr(os_, "invite_user_to_organization", _invite)
    monkeypatch.setattr(os_, "resend_user_organization_invite", _resend)
    monkeypatch.setattr(organization_router, "check_action_access", _access)
    monkeypatch.setattr(organization_router, "check_organization_write", _write)
    monkeypatch.setattr(
        organization_router.db_manager, "get_organization_owner", _owner
    )
    monkeypatch.setattr(organization_router, "check_entitlements", _entitled)
    return SimpleNamespace(target=target, access=access, sent=sent)


def _request(user_id, organization_id):
    return SimpleNamespace(
        state=SimpleNamespace(
            user_id=str(user_id),
            organization_id=str(organization_id),
            project_id=str(uuid4()),
        )
    )


async def _invite(invitations, user_id, selected_organization):
    return await organization_router.invite_user_to_organization(
        organization_id=str(invitations.target),
        payload=[InviteRequest(email=f"{uuid4().hex}@example.com")],
        workspace_id=str(invitations.target),
        request=_request(user_id, selected_organization),
    )


async def _resend(invitations, user_id, selected_organization):
    return await organization_router.resend_user_invitation_to_organization(
        organization_id=str(invitations.target),
        workspace_id=str(invitations.target),
        payload=ResendInviteRequest(email="someone@example.com"),
        request=_request(user_id, selected_organization),
    )


async def test_invitations_count_against_the_organization_they_invite_to(
    redis, invitations
):
    # Two members, each with another organization selected, invite to the same target.
    await _invite(invitations, uuid4(), uuid4())
    await _resend(invitations, uuid4(), uuid4())

    refused = await _invite(invitations, uuid4(), uuid4())

    assert refused.status_code == 429
    assert len(invitations.sent) == 2
    keys = {
        key.decode() for key in await redis.keys("cost_limit:emails:organization:*")
    }
    assert {key.rsplit(":", 1)[0] for key in keys} == {
        f"cost_limit:emails:organization:{invitations.target}"
    }


async def test_a_member_without_the_right_to_invite_spends_nothing(redis, invitations):
    invitations.access["allowed"] = False
    for _ in range(5):
        refused = await _invite(invitations, uuid4(), invitations.target)
        assert refused.status_code == 403

    invitations.access["allowed"] = True
    response = await _invite(invitations, uuid4(), invitations.target)

    assert response == {"ok": True}
    assert len(invitations.sent) == 1
