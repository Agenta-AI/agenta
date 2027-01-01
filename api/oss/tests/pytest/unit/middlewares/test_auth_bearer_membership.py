"""The Bearer `?project_id=` membership check goes through the membership resolver."""

from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from starlette.requests import Request

import oss.src.core.memberships.service as memberships_module
from oss.src.core.memberships.dtos import MembershipPolicy
from oss.src.core.memberships.service import MembershipsService
from oss.src.middlewares import auth
from oss.tests.pytest.utils.memberships import InMemoryMembershipsDAO, make_summary


def _request() -> Request:
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/projects/",
            "headers": [],
            "query_string": b"",
            "scheme": "http",
            "server": ("testserver", 80),
            "root_path": "",
        }
    )


@pytest.fixture
def world(monkeypatch):
    user = uuid4()
    dao = InMemoryMembershipsDAO()
    project = dao.add_project(make_summary())
    service = MembershipsService(
        memberships_dao=dao, policy=MembershipPolicy.ORGANIZATION_WIDE
    )
    monkeypatch.setattr(memberships_module, "_memberships_service", service)

    sets = []

    async def _get_session(request):
        return SimpleNamespace(
            get_user_id=lambda: "supertokens-user",
            get_handle=lambda: "session-handle",
        )

    async def _get_cache(*, namespace, **kwargs):
        if namespace == "get_supertokens_user_by_id":
            return {
                "user_id": str(user),
                "session_user_id": "supertokens-user",
                "user_email": "member@test.agenta.ai",
            }
        return None

    async def _set_cache(**kwargs):
        sets.append(kwargs)

    async def _get_project_by_id(project_id):
        return SimpleNamespace(
            id=project.project_id,
            workspace_id=project.workspace_id,
            organization_id=project.organization_id,
        )

    async def _get_default_project_id_from_workspace(workspace_id):
        return str(project.project_id)

    monkeypatch.setattr(auth, "get_session", _get_session)
    monkeypatch.setattr(auth, "get_cache", _get_cache)
    monkeypatch.setattr(auth, "set_cache", _set_cache)
    monkeypatch.setattr(auth.db_manager, "get_project_by_id", _get_project_by_id)
    monkeypatch.setattr(
        auth.db_manager,
        "get_default_project_id_from_workspace",
        _get_default_project_id_from_workspace,
    )

    return SimpleNamespace(
        user=user,
        dao=dao,
        service=service,
        project=project,
        sets=sets,
    )


async def test_bearer_non_member_is_refused(world):
    with pytest.raises(HTTPException) as error:
        await auth.verify_bearer_token(
            request=_request(),
            bearer_token="token",
            query_project_id=str(world.project.project_id),
        )

    assert error.value.status_code == 401
    assert error.value.detail == "Unauthorized"
    assert world.dao.reads == ["fetch_membership_row"]
    assert not [s for s in world.sets if s.get("value") == {"deny": True}]


async def test_bearer_workspace_branch_checks_project_membership(world, monkeypatch):
    read_calls = []

    async def _read_membership(**kwargs):
        read_calls.append(kwargs)
        return None

    async def _fetch_default_project(*, organization_id):
        from oss.src.services.db_manager import DefaultProjectRef

        return DefaultProjectRef(
            project_id=world.project.project_id,
            project_organization_id=world.project.organization_id,
        )

    monkeypatch.setattr(world.service, "read_membership", _read_membership)
    monkeypatch.setattr(
        auth.db_manager, "fetch_default_project", _fetch_default_project
    )

    with pytest.raises(HTTPException) as error:
        await auth.verify_bearer_token(
            request=_request(),
            bearer_token="token",
            query_workspace_id=str(world.project.organization_id),
        )

    assert error.value.status_code == 401
    assert read_calls == [
        {"user_id": world.user, "project_id": world.project.project_id}
    ]


async def test_bearer_records_the_session_and_verified_user_for_the_access_log(world):
    request = _request()

    with pytest.raises(HTTPException):
        await auth.verify_bearer_token(
            request=request,
            bearer_token="token",
            query_project_id=str(world.project.project_id),
        )

    assert request.state.session_handle == "session-handle"
    # The refusal keeps the verified user for the access log, and grants nothing.
    assert request.state.verified_user_id == str(world.user)
    assert request.state.refusal_reason.value == "no_membership"
    assert getattr(request.state, "user_id", None) is None
    assert getattr(request.state, "project_id", None) is None
