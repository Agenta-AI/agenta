"""The ``/tools/call`` server-side execute branch for workflow-reference (type:"reference") tools.

A type:"reference" agent tool resolves (SDK-side) to a ``callback`` spec whose call_ref is
``workflow.variant.{slug}[.{version}]`` or ``workflow.environment.{environment}.{slug}``. When the
model calls it the runner POSTs the OpenAI tool-call envelope back to ``/tools/call``; the router
routes the ``workflow.*`` prefix to ``_call_workflow_tool``, which invokes the selected workflow
revision with the model's arguments and returns its outputs as the tool result. These tests
exercise that handler directly with a fake WorkflowsService (no DB, no live workflow service).
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from agenta.sdk.agents.platform.workflow import REFERENCE_TOOL_TIMEOUT_MS

from oss.src.core.access.dtos import RunDeadline
from oss.tests.pytest.utils.principals import make_envelope
from fastapi import HTTPException

from oss.src.apis.fastapi.tools.router import ToolsRouter
from oss.src.core.tools.dtos import ToolCall, ToolCallData, ToolCallFunction
from oss.src.core.workflows.types import WorkflowDetachedStartNeverSent
from oss.tests.pytest.utils.sharing import NoopRunAdmission


class FakeWorkflowsService:
    """Records the invoke call and returns a canned batch response."""

    def __init__(
        self, *, outputs=None, status_code=200, status_message=None, raises=None
    ):
        self._outputs = outputs
        self._status_code = status_code
        self._status_message = status_message
        self._raises = raises
        self.calls: list[dict] = []

    async def invoke_workflow(
        self,
        *,
        project_id,
        user_id,
        request,
        envelope,
        timeout=None,
        admitted_agent_id=None,
        run_deadline=None,
    ):
        self.calls.append(
            {
                "run_deadline": run_deadline,
                "project_id": project_id,
                "user_id": user_id,
                "request": request,
                "envelope": envelope,
                "timeout": timeout,
            }
        )
        if self._raises is not None:
            raise self._raises
        return SimpleNamespace(
            data=SimpleNamespace(outputs=self._outputs),
            status=SimpleNamespace(
                code=self._status_code, message=self._status_message
            ),
        )


def _router(workflows_service, admission=None):
    # The Composio ToolsService is unused on the workflow branch; a stub is fine.
    return ToolsRouter(
        run_admission=admission or NoopRunAdmission(),
        tools_service=SimpleNamespace(),
        workflows_service=workflows_service,
    )


def _request():
    return SimpleNamespace(
        state=SimpleNamespace(
            project_id=str(uuid4()),
            user_id=str(uuid4()),
            run_envelope=make_envelope(run_id="parent-run"),
        ),
        headers={},
    )


def _call(name: str, arguments) -> ToolCall:
    return ToolCall(
        data=ToolCallData(
            id="call_1",
            function=ToolCallFunction(name=name, arguments=arguments),
        )
    )


async def test_unknown_tools_agenta_call_ref_posted_to_tools_call_fails_loud(
    monkeypatch,
):
    async def _allow(**_kwargs):
        return True

    monkeypatch.setattr("oss.src.apis.fastapi.tools.router.check_action_access", _allow)

    with pytest.raises(HTTPException) as caught:
        await _router(FakeWorkflowsService(outputs={})).call_tool(
            _request(),
            body=_call("tools.agenta.unknown", {}),
        )

    assert caught.value.status_code == 404
    assert "Unknown reserved Agenta tool handler" in caught.value.detail


async def test_invokes_workflow_by_variant_slug_and_returns_outputs():
    workflows = FakeWorkflowsService(outputs={"summary": "ok"})
    router = _router(workflows)
    request = _request()

    response = await router._call_workflow_tool(
        request=request,
        body=_call("workflow.variant.summarize", {"text": "hello"}),
    )

    # One invoke, scoped to the caller's project + user.
    assert len(workflows.calls) == 1
    call = workflows.calls[0]
    assert str(call["project_id"]) == request.state.project_id
    assert str(call["user_id"]) == request.state.user_id
    # The variant axis targets the workflow by slug; arguments ride as inputs.
    refs = call["request"].references
    assert refs["workflow"].slug == "summarize"
    assert refs["workflow"].version is None
    assert "environment" not in refs
    assert call["request"].data.inputs == {"text": "hello"}
    # The outputs come back as the tool result content (a JSON string).
    result = response.call
    assert result.status.code == "STATUS_CODE_OK"
    assert json.loads(result.data.content) == {"summary": "ok"}
    assert result.data.tool_call_id == "call_1"


async def test_versioned_variant_call_ref_pins_revision():
    workflows = FakeWorkflowsService(outputs=1)
    await _router(workflows)._call_workflow_tool(
        request=_request(),
        body=_call("workflow.variant.summarize.3", {}),
    )
    refs = workflows.calls[0]["request"].references
    assert refs["workflow"].slug == "summarize"
    assert refs["workflow"].version == "3"


async def test_environment_axis_targets_environment_and_workflow():
    workflows = FakeWorkflowsService(outputs={"ok": True})
    await _router(workflows)._call_workflow_tool(
        request=_request(),
        body=_call("workflow.environment.production.summarize", {}),
    )
    refs = workflows.calls[0]["request"].references
    # The environment selects the revision; the workflow ref supplies the selector key slug.
    assert refs["environment"].slug == "production"
    assert refs["workflow"].slug == "summarize"
    assert refs["workflow"].version is None


async def test_double_underscore_call_ref_is_normalized():
    # LLM function names forbid dots; the runner may send the __ form.
    workflows = FakeWorkflowsService(outputs={})
    await _router(workflows)._call_workflow_tool(
        request=_request(),
        body=_call("workflow__variant__summarize", {}),
    )
    assert workflows.calls[0]["request"].references["workflow"].slug == "summarize"


async def test_json_string_arguments_are_parsed():
    workflows = FakeWorkflowsService(outputs={})
    await _router(workflows)._call_workflow_tool(
        request=_request(),
        body=_call("workflow.variant.wf", '{"a": 1}'),
    )
    assert workflows.calls[0]["request"].data.inputs == {"a": 1}


async def test_workflow_error_status_maps_to_error_result():
    workflows = FakeWorkflowsService(
        outputs=None, status_code=400, status_message="no runnable service URL"
    )
    response = await _router(workflows)._call_workflow_tool(
        request=_request(),
        body=_call("workflow.variant.missing", {}),
    )
    assert response.call.status.code == "STATUS_CODE_ERROR"
    assert response.call.status.message == "no runnable service URL"


async def test_invoke_refusal_surfaces_as_403():
    workflows = FakeWorkflowsService(
        raises=WorkflowDetachedStartNeverSent("Run refused.")
    )
    with pytest.raises(HTTPException) as caught:
        await _router(workflows)._call_workflow_tool(
            request=_request(),
            body=_call("workflow.variant.wf", {}),
        )
    assert caught.value.status_code == 403
    assert caught.value.detail == "Run refused."


async def test_invoke_exception_surfaces_as_502():
    workflows = FakeWorkflowsService(raises=RuntimeError("boom"))
    with pytest.raises(HTTPException) as caught:
        await _router(workflows)._call_workflow_tool(
            request=_request(),
            body=_call("workflow.variant.wf", {}),
        )
    assert caught.value.status_code == 502


async def test_invoke_waits_as_long_as_the_tool_spec_limit():
    workflows = FakeWorkflowsService(outputs={})
    await _router(workflows)._call_workflow_tool(
        request=_request(),
        body=_call("workflow.variant.wf", {}),
    )
    assert workflows.calls[0]["timeout"] == REFERENCE_TOOL_TIMEOUT_MS / 1000


async def test_invoke_timeout_is_a_tool_error_the_model_can_read():
    # Not an HTTP error: the runner shows the model only the status code of a non-2xx answer.
    workflows = FakeWorkflowsService(raises=httpx.ReadTimeout("slow"))
    response = await _router(workflows)._call_workflow_tool(
        request=_request(),
        body=_call("workflow.variant.wf", {}),
    )
    assert response.call.status.code == "STATUS_CODE_ERROR"
    assert (
        response.call.status.message
        == "Workflow tool 'wf' did not answer within 30 minutes."
    )
    error = json.loads(response.call.data.content)
    assert error["code"] == "workflow_tool_timeout"
    assert error["retryable"] is False


async def test_invoke_has_a_wall_clock_limit(monkeypatch):
    # httpx limits each phase, not the whole call; the router caps the whole call.
    import asyncio

    import oss.src.apis.fastapi.tools.router as router_module

    monkeypatch.setattr(router_module, "REFERENCE_TOOL_TIMEOUT_MS", 50)

    class SlowWorkflows(FakeWorkflowsService):
        async def invoke_workflow(self, **kwargs):
            await asyncio.sleep(5)

    response = await _router(SlowWorkflows())._call_workflow_tool(
        request=_request(),
        body=_call("workflow.variant.wf", {}),
    )
    assert response.call.status.code == "STATUS_CODE_ERROR"


async def test_missing_workflows_service_returns_501():
    with pytest.raises(HTTPException) as caught:
        await _router(None)._call_workflow_tool(
            request=_request(),
            body=_call("workflow.variant.wf", {}),
        )
    assert caught.value.status_code == 501


@pytest.mark.parametrize(
    "name",
    [
        "workflow.",  # empty axis
        "workflow.variant",  # variant axis, no slug
        "workflow.variant.wf.1.2",  # variant axis, too many segments
        "workflow.variant.bad slug",  # invalid characters
        "workflow.environment.production",  # environment axis missing workflow slug
        "workflow.environment.prod.wf.extra",  # environment axis, too many segments
        "workflow.unknown.wf",  # unknown axis
    ],
)
async def test_malformed_call_ref_rejected(name):
    workflows = FakeWorkflowsService(outputs={})
    with pytest.raises(HTTPException) as caught:
        await _router(workflows)._call_workflow_tool(
            request=_request(),
            body=_call(name, {}),
        )
    assert caught.value.status_code == 400
    assert workflows.calls == []


async def test_child_run_inherits_parent_and_names_parent_run():
    workflows = FakeWorkflowsService(outputs={"summary": "ok"})
    request = _request()
    parent = request.state.run_envelope

    await _router(workflows)._call_workflow_tool(
        request=request,
        body=_call("workflow.variant.summarize", {"text": "hello"}),
    )

    child = workflows.calls[0]["envelope"]
    assert child.authority == parent.authority
    assert child.sender == parent.sender
    assert child.context.origin.value == "child"
    assert child.context.parent_run_id == "parent-run"
    assert child.context.run_id is None


async def test_web_direct_parent_has_no_parent_run_id():
    workflows = FakeWorkflowsService(outputs={"summary": "ok"})
    request = _request()
    request.state.run_envelope = make_envelope(run_id=None)

    await _router(workflows)._call_workflow_tool(
        request=request,
        body=_call("workflow.variant.summarize", {"text": "hello"}),
    )

    assert workflows.calls[0]["envelope"].context.parent_run_id is None


async def test_child_run_denied_returns_access_denied(monkeypatch):
    import json

    import oss.src.core.access.service as access_module
    from oss.src.core.access.dtos import DecisionReason
    from oss.tests.pytest.utils.principals import DenyingAccessService

    monkeypatch.setattr(
        access_module,
        "_access_service",
        DenyingAccessService(reason=DecisionReason.MISSING_CAPABILITY),
    )
    workflows = FakeWorkflowsService(outputs={"summary": "ok"})

    response = await _router(workflows)._call_workflow_tool(
        request=_request(),
        body=_call("workflow.variant.summarize", {"text": "hello"}),
    )

    assert workflows.calls == []  # nothing invoked
    assert response.call.status.code == "STATUS_CODE_ERROR"
    error = json.loads(response.call.data.content)
    assert error["code"] == "access_denied"
    assert error["details"]["reason"] == "missing_capability"


async def test_child_run_is_admitted_and_invokes_the_admitted_request():
    from oss.tests.pytest.utils.sharing import RecordingRunAdmission

    workflows = FakeWorkflowsService(outputs={"ok": True})
    admission = RecordingRunAdmission()
    request = _request()
    await _router(workflows, admission)._call_workflow_tool(
        request=request,
        body=_call("workflow.variant.summarize", {}),
    )

    assert admission.methods() == ["admit_request"]
    admitted = admission.calls[0][1]
    assert admitted["boundary"] == "child_run"
    assert admitted["session_id"] is None
    assert str(admitted["project_id"]) == request.state.project_id
    # The child runs as its parent: same principal and sender, origin child.
    parent = request.state.run_envelope
    assert admitted["envelope"].authority == parent.authority
    assert admitted["envelope"].sender == parent.sender
    assert admitted["envelope"].context.origin.value == "child"
    assert workflows.calls[0]["request"] is admitted["request"]


async def test_child_run_into_private_agent_is_access_denied():
    """The child's agent is private to someone else: a tool result `access_denied`
    the model can read (HTTP 200), and nothing is invoked."""

    from oss.src.core.access.dtos import Decision, DecisionReason
    from oss.src.core.sharing.types import AdmissionDenied
    from oss.tests.pytest.utils.sharing import RecordingRunAdmission

    def _refuse_the_private_agent(method, kwargs):
        # Only an admission of the private agent's request is refused.
        if "private-agent" not in repr(kwargs.get("request")):
            return None
        return AdmissionDenied(
            decision=Decision(allowed=False, reason=DecisionReason.RESOURCE_DENIED),
            readable=False,
            boundary=kwargs["boundary"],
        )

    workflows = FakeWorkflowsService(outputs={"ok": True})
    admission = RecordingRunAdmission(refuse=_refuse_the_private_agent)
    response = await _router(workflows, admission)._call_workflow_tool(
        request=_request(),
        body=_call("workflow.variant.private-agent", {}),
    )

    assert admission.methods() == ["admit_request"]
    assert workflows.calls == []
    result = response.call
    assert result.status.code == "STATUS_CODE_ERROR"
    error = json.loads(result.data.content)
    assert error["code"] == "access_denied"
    assert error["retryable"] is False
    assert error["details"]["reason"] == "resource_denied"


async def test_child_run_keeps_the_run_credential_deadline_of_its_parent():
    workflows = FakeWorkflowsService(outputs={"summary": "ok"})
    request = _request()
    request.state.run_deadline = RunDeadline(at=1_800_043_200, signing_key_id="key-1")

    await _router(workflows)._call_workflow_tool(
        request=request,
        body=_call("workflow.variant.summarize", {"text": "hello"}),
    )

    assert workflows.calls[0]["run_deadline"] == RunDeadline(
        at=1_800_043_200, signing_key_id="key-1"
    )


async def test_child_run_of_a_caller_without_a_deadline_starts_its_own():
    # A browser session or an API key carries no run credential deadline.
    workflows = FakeWorkflowsService(outputs={"summary": "ok"})

    await _router(workflows)._call_workflow_tool(
        request=_request(),
        body=_call("workflow.variant.summarize", {"text": "hello"}),
    )

    assert workflows.calls[0]["run_deadline"] is None


async def test_child_run_refused_at_the_deadline_answers_401_not_502():
    from oss.src.utils.exceptions import UnauthorizedException

    workflows = FakeWorkflowsService(
        raises=UnauthorizedException(reason="expired_signature")
    )

    with pytest.raises(HTTPException) as caught:
        await _router(workflows)._call_workflow_tool(
            request=_request(),
            body=_call("workflow.variant.summarize", {"text": "hello"}),
        )

    assert caught.value.status_code == 401
    assert caught.value.detail["reason"] == "expired_signature"


async def test_reserved_tool_route_passes_the_run_credential_deadline(monkeypatch):
    """The route of a tool that starts a child run (`test_run`) hands the caller's
    deadline to the handler."""
    import oss.src.apis.fastapi.tools.router as router_module

    seen = {}

    async def _dispatch(**kwargs):
        seen.update(kwargs)
        raise router_module.PlatformToolHandlerError("stop here")

    async def _no_refusal(**_kwargs):
        return None

    async def _arguments(_request, *, arguments, **_kwargs):
        return arguments

    class _Watch:
        def __init__(self, _request):
            pass

        def close(self):
            pass

    monkeypatch.setattr(router_module, "dispatch_platform_tool_handler", _dispatch)
    monkeypatch.setattr(router_module, "_deny_child_run", _no_refusal)
    monkeypatch.setattr(router_module, "_checked_reserved_arguments", _arguments)
    monkeypatch.setattr(router_module, "CallerDisconnectWatch", _Watch)
    monkeypatch.setattr(router_module, "get_request_access", lambda: None)
    monkeypatch.setattr(router_module, "_organization_id", lambda _request: None)
    request = _request()
    request.state.run_deadline = RunDeadline(at=1_800_043_200, signing_key_id="key-1")

    with pytest.raises(HTTPException):
        await _router(FakeWorkflowsService())._call_reserved_agenta_tool(
            request=request,
            body=_call("tools.agenta.test_run", {}),
            call_ref="tools.agenta.test_run",
        )

    assert seen["call_ref"] == "tools.agenta.test_run"
    assert seen["run_deadline"] == RunDeadline(at=1_800_043_200, signing_key_id="key-1")
