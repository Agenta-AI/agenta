"""Organization writes refuse every API key that is not personal, and every run
credential (CONTRACT section 6). These tests use the real check_organization_write."""

from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

import oss.src.routers.organization_router as organization_router
import oss.src.routers.projects_router as projects_router
from oss.src.core.access.context import reset_request_access, set_request_access
from oss.tests.pytest.utils.principals import make_envelope, make_request_access

REFUSED = [
    ("service_account", "api_key"),
    ("api_key", "api_key"),
    ("human", "run_credential"),
]


@contextmanager
def as_principal(kind, credential):
    token = set_request_access(
        make_request_access(
            envelope=make_envelope(kind=kind, principal_id=uuid4()),
            credential_kind=credential,
        )
    )
    try:
        yield
    finally:
        reset_request_access(token)


def _request():
    return SimpleNamespace(
        state=SimpleNamespace(
            user_id=str(uuid4()),
            user_email="person@example.test",
            organization_id=str(uuid4()),
            workspace_id=str(uuid4()),
            project_id=str(uuid4()),
        )
    )


@pytest.mark.parametrize("kind,credential", REFUSED)
async def test_create_organization_is_person_only(monkeypatch, kind, credential):
    get_user = AsyncMock()
    monkeypatch.setattr(organization_router.db_manager, "get_user", get_user)
    with as_principal(kind, credential):
        response = await organization_router.create_organization(
            request=_request(),
            payload=organization_router.CreateOrganizationPayload(name="Other"),
        )

    assert response.status_code == 403
    get_user.assert_not_awaited()


@pytest.mark.parametrize("kind,credential", REFUSED)
async def test_accept_invitation_is_person_only(monkeypatch, kind, credential):
    accept = AsyncMock()
    monkeypatch.setattr(
        organization_router.organization_service,
        "accept_organization_invitation",
        accept,
    )
    with as_principal(kind, credential):
        response = await organization_router.accept_organization_invitation(
            organization_id=str(uuid4()),
            workspace_id=str(uuid4()),
            project_id=str(uuid4()),
            payload=organization_router.InviteToken(
                token="t", email="person@example.test"
            ),
            request=_request(),
        )

    assert response.status_code == 403
    accept.assert_not_awaited()


@pytest.mark.parametrize("route", ["update", "delete"])
@pytest.mark.parametrize("kind,credential", REFUSED)
async def test_project_rename_and_delete_are_person_only(
    monkeypatch, route, kind, credential
):
    from fastapi import HTTPException

    request = _request()
    project = SimpleNamespace(organization_id=request.state.organization_id)
    monkeypatch.setattr(
        projects_router.db_manager,
        "fetch_project_by_id",
        AsyncMock(return_value=project),
    )
    monkeypatch.setattr(
        projects_router, "_fetch_listing", AsyncMock(return_value=object())
    )
    monkeypatch.setattr(
        projects_router, "check_action_access", AsyncMock(return_value=True)
    )
    rename = AsyncMock()
    delete = AsyncMock()
    monkeypatch.setattr(projects_router.db_manager, "update_project_name", rename)
    monkeypatch.setattr(projects_router.db_manager, "delete_project", delete)
    with as_principal(kind, credential), pytest.raises(HTTPException) as error:
        if route == "update":
            await projects_router.update_project(
                project_id=uuid4(),
                payload=projects_router.UpdateProjectRequest(name="Renamed"),
                request=request,
            )
        else:
            await projects_router.delete_project(project_id=uuid4(), request=request)

    assert error.value.status_code == 403
    rename.assert_not_awaited()
    delete.assert_not_awaited()
