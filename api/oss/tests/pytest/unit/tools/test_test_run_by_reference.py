"""`test_run` of an agent, from the tool handler to the signed credential and the body the
services container gets."""

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from agenta.sdk.engines.running.digest import run_configuration_digest

from oss.src.core.access.types import AccessDenied
from oss.src.core.tools import platform_handlers
from oss.src.core.workflows import service as workflows_service
from oss.src.core.git.utils import build_retrieval_info
from oss.src.core.workflows.dtos import WorkflowRevision, WorkflowRevisionData
from oss.src.utils.env import env
from oss.tests.pytest.unit.tools.test_platform_handlers import (
    FakeTracingService,
    HttpxController,
)
from oss.tests.pytest.utils.principals import make_envelope
from oss.tests.pytest.utils.sharing import NoopRunAdmission

SAVED = {"agent": {"instructions": "saved"}}
CHANGED = {"agent": {"instructions": "changed"}}


def _data(parameters, uri):
    return WorkflowRevisionData(uri=uri, parameters=parameters)


async def _test_run(
    monkeypatch, *, may_edit, delta=None, uri="agenta:builtin:agent:v0"
):
    async def _require(*, envelope, action):
        if not may_edit:
            raise AccessDenied(decision=SimpleNamespace(allowed=False))

    async def _acting_user_id(*, authority):
        return authority.principal.id

    monkeypatch.setattr(
        workflows_service,
        "get_access_service",
        lambda: SimpleNamespace(require=_require, acting_user_id=_acting_user_id),
    )
    monkeypatch.setattr(
        workflows_service,
        "get_project_by_id",
        AsyncMock(return_value=SimpleNamespace(organization_id=uuid4())),
    )
    sign = AsyncMock(return_value="tok")
    monkeypatch.setattr(workflows_service, "sign_secret_token", sign)
    monkeypatch.setattr(env.agenta, "services_url", "http://services.test")

    service = workflows_service.WorkflowsService(workflows_dao=AsyncMock())
    service._stamp_session_context = AsyncMock()
    service.resolve_run_agent_id = AsyncMock(return_value=None)
    revision = WorkflowRevision(
        id=uuid4(),
        version="3",
        workflow_id=uuid4(),
        workflow_variant_id=uuid4(),
        data=_data(SAVED, uri),
    )
    service.retrieve_workflow_revision = AsyncMock(
        return_value=(
            revision,
            None,
            build_retrieval_info(revision=revision, entity_type="workflow"),
        )
    )
    service._resolve_revision_delta = AsyncMock(
        return_value=SimpleNamespace(commit=SimpleNamespace(data=_data(CHANGED, uri)))
    )
    http = HttpxController(monkeypatch)
    await platform_handlers.handle_test_run(
        run_admission=NoopRunAdmission(),
        arguments={
            "target": {"workflow_variant_id": str(revision.workflow_variant_id)},
            "inputs": {"messages": [{"role": "user", "content": "Say hi"}]},
            **({"delta": delta} if delta else {}),
        },
        headers={},
        project_id=uuid4(),
        user_id=uuid4(),
        workflows_service=service,
        tracing_service=FakeTracingService(),
        envelope=make_envelope(),
        run_deadline=None,
    )
    (call,) = http.calls
    return call["json"], sign.await_args.kwargs["run_configuration_digest"]


@pytest.mark.parametrize("may_edit", [True, False])
@pytest.mark.parametrize("uri", ["agenta:builtin:agent:v0", "agent"])
async def test_saved_agent_is_tested_with_its_digest(monkeypatch, may_edit, uri):
    body, digest = await _test_run(monkeypatch, may_edit=may_edit, uri=uri)
    assert body["data"]["revision"]["data"]["parameters"] == SAVED
    assert body["references"]["workflow_revision"]["version"] == "3"
    assert digest == run_configuration_digest(
        revision=body["data"]["revision"]["data"],
        parameters=SAVED,
        references=body["references"],
        run_id=body["meta"]["gateway_run_id"],
    )


DELTA = {"set": {"parameters": CHANGED}}


async def test_changed_agent_is_tested_inline_for_an_editor(monkeypatch):
    body, digest = await _test_run(monkeypatch, may_edit=True, delta=DELTA)
    assert body["data"]["revision"]["data"]["parameters"] == CHANGED
    assert digest is None


async def test_changed_agent_is_refused_without_the_edit_permission(monkeypatch):
    with pytest.raises(AccessDenied):
        await _test_run(monkeypatch, may_edit=False, delta=DELTA)
