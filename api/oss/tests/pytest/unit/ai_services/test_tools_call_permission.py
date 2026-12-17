"""`POST /ai/services/tools/call` lets only roles that edit workflows call a tool.

The check runs through the real `AccessService` over an in-memory membership store, so
each role is decided by its default permissions. The real `AIServicesService` runs behind
the route with a recording upstream client, so a test sees whether the upstream was called.
"""

from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI, HTTPException, Request

import oss.src.core.access.service as access_module
from oss.src.apis.fastapi.ai_services.models import ToolCallRequestModel
from oss.src.apis.fastapi.ai_services.router import AIServicesRouter
from oss.src.apis.fastapi.shared.exceptions import FORBIDDEN_EXCEPTION
from oss.src.core.access.context import reset_request_access, set_request_access
from oss.src.core.access.service import AccessService, register_access_service
from oss.src.core.ai_services.dtos import TOOL_REFINE_PROMPT, InvokeResponse
from oss.src.core.ai_services.service import AIServicesService
from oss.src.core.memberships.dtos import MembershipPolicy
from oss.src.core.memberships.service import MembershipsService
from oss.src.utils.env import AIServicesConfig
from oss.tests.pytest.utils.memberships import (
    InMemoryMembershipsDAO,
    RecordingRbac,
    make_summary,
)
from oss.tests.pytest.utils.principals import (
    HumanPrincipalsDAO,
    make_envelope,
    make_request_access,
)
from oss.tests.pytest.utils.sharing import AllowAllResourcePolicy

_ENABLED = AIServicesConfig(
    api_key="test-key",
    api_url="http://upstream.test",
    environment_slug="production",
    refine_prompt_key="refine",
)
_DISABLED = AIServicesConfig(
    api_key=None, api_url=None, environment_slug=None, refine_prompt_key=None
)


class _RecordingClient:
    def __init__(self):
        self.calls = 0

    async def invoke_deployed_prompt(self, **kwargs):
        self.calls += 1
        return InvokeResponse(data=None)


@pytest.fixture
def world(monkeypatch):
    dao = InMemoryMembershipsDAO()
    project = dao.add_project(make_summary())
    monkeypatch.setattr(access_module, "_access_service", None)
    register_access_service(
        access_service=AccessService(
            memberships=MembershipsService(
                memberships_dao=dao, policy=MembershipPolicy.PROJECT_ROWS
            ),
            rbac_entitlement=RecordingRbac(),
            principals=HumanPrincipalsDAO(),
            resource_policy=AllowAllResourcePolicy(),
        )
    )
    return dao, project


def _add_member(dao, project, user, role):
    dao.add_organization_member(
        organization_id=project.organization_id, user_id=user, role=role
    )
    dao.add_project_member(project_id=project.project_id, user_id=user, role=role)


async def _call(
    world, role, *, name=TOOL_REFINE_PROMPT, config=_ENABLED, in_project=True
):
    """Posts a tool call to the world's project as a new user with `role`.

    With `in_project=False` the user holds `role` only in another project of the same
    organization.
    Returns the status code and the number of upstream calls.
    """

    dao, project = world
    user = uuid4()
    if role is not None:
        target = project
        if not in_project:
            target = dao.add_project(
                make_summary(organization_id=project.organization_id)
            )
        _add_member(dao, target, user, role)

    client = _RecordingClient()
    service = AIServicesService(config=config, client=client)
    app = FastAPI()

    @app.middleware("http")
    async def _state(request: Request, call_next):
        request.state.user_id = str(user)
        request.state.project_id = str(project.project_id)
        return await call_next(request)

    app.include_router(
        AIServicesRouter(ai_services_service=service).router, prefix="/ai/services"
    )
    token = set_request_access(
        make_request_access(
            envelope=make_envelope(
                principal_id=user,
                project_id=project.project_id,
                organization_id=project.organization_id,
            ),
            credential_kind="bearer_session",
        )
    )
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as http:
            response = await http.post(
                "/ai/services/tools/call",
                json={"name": name, "arguments": {"prompt_template_json": "{}"}},
            )
    finally:
        reset_request_access(token)
    return response.status_code, client.calls


@pytest.mark.parametrize("role", ["owner", "admin", "member", "developer", "editor"])
async def test_role_that_edits_workflows_may_call_a_tool(world, role):
    assert await _call(world, role) == (200, 1)


@pytest.mark.parametrize("role", ["annotator", "viewer"])
async def test_role_that_cannot_edit_workflows_gets_403(world, role):
    assert await _call(world, role) == (403, 0)


async def test_each_denial_raises_a_fresh_exception(monkeypatch):
    monkeypatch.setattr(
        "oss.src.apis.fastapi.ai_services.router.check_action_access",
        AsyncMock(return_value=False),
    )
    router = AIServicesRouter(
        ai_services_service=AIServicesService(
            config=_ENABLED, client=_RecordingClient()
        )
    )
    tool_call = ToolCallRequestModel(name=TOOL_REFINE_PROMPT, arguments={})

    async def deny():
        request = Request({"type": "http"})
        request.state.user_id = str(uuid4())
        request.state.project_id = str(uuid4())
        with pytest.raises(HTTPException) as exc:
            await router.call_tool(request, tool_call=tool_call)
        assert exc.value.status_code == 403
        assert exc.value.detail == FORBIDDEN_EXCEPTION.detail
        return exc.value

    assert await deny() is not await deny()


async def test_user_who_is_not_a_member_gets_403(world):
    assert await _call(world, None) == (403, 0)


async def test_editor_of_another_project_gets_403(world):
    assert await _call(world, "editor", in_project=False) == (403, 0)


async def test_unknown_tool_reaches_no_upstream(world):
    assert await _call(world, "editor", name="tools.unknown") == (400, 0)


async def test_disabled_services_reach_no_upstream(world):
    assert await _call(world, "editor", config=_DISABLED) == (503, 0)
