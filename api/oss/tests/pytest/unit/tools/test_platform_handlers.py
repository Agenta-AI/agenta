from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException

from agenta.sdk.contexts.running import RunningContext, running_context_manager
from agenta.sdk.contexts.tracing import TracingContext, tracing_context_manager
from agenta.sdk.middlewares.running.resolver import ResolverMiddleware
from agenta.sdk.models.workflows import WorkflowInvokeRequest
from agenta.sdk.utils.types import build_agent_v0_default
from oss.src.core.access.dtos import RunDeadline
from oss.src.apis.fastapi.tools.router import ToolsRouter
from oss.src.core.access.permissions.types import Permission
from oss.src.core.tools.dtos import ToolCall, ToolCallData, ToolCallFunction
from oss.src.core.tools.platform_handlers import (
    TEST_RUN_RECURSION_HEADER,
    TEST_RUN_RECURSION_VALUE,
    PlatformToolHandlerRefused,
    handle_test_run,
)
from oss.src.core.workflows.change_set import (
    PARAMETERS_ONLY,
    ChangeSetError,
    Reason,
    apply_change_set,
)
from oss.src.core.workflows.dtos import WorkflowRevisionData, WorkflowServiceRequestData
from oss.src.core.workflows import service as service_module
from oss.src.core.workflows.service import WorkflowsService
from oss.src.core.workflows.types import WorkflowSandboxRefused
from oss.tests.pytest.utils.principals import make_envelope
from oss.tests.pytest.utils.sharing import NoopRunAdmission


@pytest.fixture(autouse=True)
def _services_url(monkeypatch):
    """These tests cover transport semantics: the URLs they dial sit under the configured
    services URL, so the real URL policy treats them as the operator's own services. The
    policy has its own tests in ``test_service_url_policy.py``."""
    monkeypatch.setattr(
        service_module.env.agenta, "services_url", "https://agent.internal"
    )


_MISSING = object()
_DEFAULT_REVISION_DATA = {
    "url": "https://agent.internal",
    "parameters": {"agent": {"model": "base"}},
}


class FakeWorkflowsService:
    _coerce_invoke_response = staticmethod(WorkflowsService._coerce_invoke_response)

    def __init__(
        self,
        *,
        service_url="https://agent.internal",
        delta_data=None,
        revision_data=_MISSING,
    ):
        self.service_url = service_url
        self.delta_data = (
            delta_data if delta_data is not None else _DEFAULT_REVISION_DATA
        )
        self.revision_data = (
            _DEFAULT_REVISION_DATA if revision_data is _MISSING else revision_data
        )
        self.ensure_calls = []
        self.delta_calls = []
        self.engine_results = []
        self.agent_context_calls = []
        self.prepare_calls = []

    async def _ensure_request_revision(self, *, project_id, request):
        self.ensure_calls.append({"project_id": project_id, "request": request})
        if self.revision_data is None:
            return
        if request.data is None:
            request.data = WorkflowServiceRequestData()
        request.data.revision = {"data": self.revision_data}

    async def _resolve_revision_delta(
        self,
        *,
        project_id,
        workflow_revision_commit,
        scope_policy=None,
        preview=False,
        agent_context=False,
    ):
        self.agent_context_calls.append(agent_context)
        self.delta_calls.append(
            {
                "project_id": project_id,
                "commit": workflow_revision_commit,
                "preview": preview,
                "scope_policy": scope_policy,
            }
        )
        # The real resolver runs the delta through the change-set engine with the
        # caller's scope policy; a refusal raises before any result.
        self.engine_results.append(
            apply_change_set(
                dict(self.revision_data or {}),
                workflow_revision_commit.delta.model_dump(
                    mode="json", exclude_unset=True
                ),
                scope_policy,
            )
        )
        # `_resolve_revision_delta` returns a DeltaResolution: the resolved commit, the
        # head it was built on, and the warnings the commit response carries.
        return SimpleNamespace(
            commit=SimpleNamespace(data=WorkflowRevisionData(**self.delta_data)),
            head=None,
            warnings=[],
        )

    async def _prepare_invoke(
        self, *, project_id, user_id, request, envelope, run_deadline=None
    ):
        self.run_deadline = run_deadline
        self.prepare_calls.append(
            {
                "project_id": project_id,
                "user_id": user_id,
                "request": request,
                "envelope": envelope,
            }
        )
        return "Secret signed", self.service_url


class FakeTracingService:
    def __init__(self, *responses):
        self.responses = list(responses) or [[]]
        self.calls = []

    async def query_spans(self, *, project_id, query):
        self.calls.append({"project_id": project_id, "query": query})
        if len(self.responses) > 1:
            return self.responses.pop(0)
        return self.responses[0]


class HttpxController:
    def __init__(self, monkeypatch, *, response=None, raises=None):
        self.response = response or httpx.Response(
            200,
            json={"data": {"outputs": {"messages": []}}},
            headers={"x-ag-trace-id": "trace-1"},
        )
        self.raises = raises
        self.calls = []
        self.client_kwargs = []

        controller = self

        class FakeAsyncClient:
            def __init__(self, **kwargs):
                controller.client_kwargs.append(kwargs)

            async def __aenter__(self):
                return self

            async def __aexit__(self, exc_type, exc, tb):
                return False

            async def post(self, url, *, json=None, headers=None, extensions=None):
                controller.calls.append({"url": url, "json": json, "headers": headers})
                if controller.raises is not None:
                    raise controller.raises
                return controller.response

        monkeypatch.setattr(
            "oss.src.core.tools.platform_handlers.httpx.AsyncClient",
            FakeAsyncClient,
        )


def _args(*, terminal_tool="slack__SEND_MESSAGE", delta=None):
    data = {
        "target": {"workflow_variant_id": str(uuid4())},
        "inputs": {"messages": [{"role": "user", "content": "Say hi"}]},
        "expectations": {"terminal_tool": terminal_tool},
    }
    if delta is not None:
        data["delta"] = delta
    return data


def _response(outputs, *, trace_id="trace-1", status=200):
    return httpx.Response(
        status,
        json={"data": {"outputs": outputs}},
        headers={"x-ag-trace-id": trace_id},
    )


def _span(name, *, returned=True, error=False, resolved=None):
    attrs = {"ag": {"data": {"outputs": {"ok": True} if returned else None}}}
    if resolved is not None:
        attrs["ag"]["meta"] = {"resolved": resolved}
    return SimpleNamespace(
        span_name=name,
        span_type="tool",
        status_code="STATUS_CODE_ERROR" if error else "STATUS_CODE_OK",
        attributes=attrs,
    )


async def _run(monkeypatch, *, outputs, args=None, tracing=None, raises=None):
    http = HttpxController(
        monkeypatch,
        response=_response(outputs),
        raises=raises,
    )
    workflows = FakeWorkflowsService()
    result = await handle_test_run(
        run_admission=NoopRunAdmission(),
        arguments=args or _args(),
        headers={},
        project_id=uuid4(),
        user_id=uuid4(),
        workflows_service=workflows,
        tracing_service=tracing or FakeTracingService(),
        envelope=make_envelope(),
        run_deadline=None,
    )
    # The handler returns the generic `PlatformHandlerResult` now. These cells are about
    # the DIGEST, so they get the payload; the cells about the failure envelope reach for
    # the result itself.
    return result.content, workflows, http


async def test_test_run_happy_path_invokes_child_and_returns_digest(monkeypatch):
    outputs = {
        "messages": [
            {"role": "assistant", "content": "checking"},
            {
                "role": "tool",
                "content": "",
                "tool_call_id": "call_1",
                "tool_name": "github__LIST_COMMITS",
                "input": {"repo": "agenta"},
            },
            {"role": "tool", "content": "[]", "tool_call_id": "call_1"},
            {
                "role": "tool",
                "content": "",
                "tool_call_id": "call_2",
                "tool_name": "slack__SEND_MESSAGE",
                "input": {"text": "hi"},
            },
            {"role": "tool", "content": "ok", "tool_call_id": "call_2"},
            {"role": "assistant", "content": "sent"},
        ],
        "stop_reason": "stop",
    }
    tracing = FakeTracingService(
        [
            _span(
                "slack__SEND_MESSAGE",
                resolved={
                    "harness": "claude",
                    "model": "sonnet",
                    "provider": "anthropic",
                    "connection_mode": "self_managed",
                },
            )
        ]
    )

    result, workflows, http = await _run(monkeypatch, outputs=outputs, tracing=tracing)

    assert result.verdict == "pass"
    assert result.output == "sent"
    assert [tool.name for tool in result.tools] == [
        "github__LIST_COMMITS",
        "slack__SEND_MESSAGE",
    ]
    assert all(tool.returned for tool in result.tools)
    assert result.resolved.harness == "claude"
    assert result.resolved.connection_mode == "self_managed"
    assert result.trace_id == "trace-1"

    payload = http.calls[0]["json"]
    assert payload["meta"]["run_kind"] == "test"
    assert payload["data"]["inputs"] == {
        "messages": [{"role": "user", "content": "Say hi"}]
    }
    assert workflows.ensure_calls
    assert workflows.prepare_calls


async def test_test_run_parameters_less_agent_revision_succeeds_with_resolver_backed_child(
    monkeypatch,
):
    expected_parameters = {"agent": build_agent_v0_default()}
    http_calls = []
    monkeypatch.setattr(
        "agenta.sdk.middlewares.running.resolver.ag.async_api",
        None,
        raising=False,
    )

    class ResolverBackedAsyncClient:
        def __init__(self, **_kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, url, *, json=None, headers=None, extensions=None):
            http_calls.append({"url": url, "json": json, "headers": headers})
            request = WorkflowInvokeRequest.model_validate(json)

            async def _noop_call_next(_request):
                return None

            with (
                running_context_manager(RunningContext()),
                tracing_context_manager(TracingContext()),
            ):
                await ResolverMiddleware()(request, _noop_call_next)

            if request.data.parameters != expected_parameters:
                return httpx.Response(
                    500,
                    json={
                        "status": {
                            "message": (
                                "pi_core: model authentication failed "
                                "(resolved model=<none> provider=<none>)"
                            )
                        }
                    },
                )

            return _response(
                {
                    "messages": [{"role": "assistant", "content": "pong"}],
                    "stop_reason": "stop",
                }
            )

    monkeypatch.setattr(
        "oss.src.core.tools.platform_handlers.httpx.AsyncClient",
        ResolverBackedAsyncClient,
    )
    workflows = FakeWorkflowsService(
        revision_data={
            "uri": "agenta:builtin:agent:v0",
            "url": "https://agent.internal",
            "schemas": {"parameters": {"type": "object"}},
        }
    )

    result = await handle_test_run(
        run_admission=NoopRunAdmission(),
        arguments=_args(terminal_tool=None),
        headers={},
        project_id=uuid4(),
        user_id=uuid4(),
        workflows_service=workflows,
        tracing_service=FakeTracingService(),
        envelope=make_envelope(),
        run_deadline=None,
    )
    result = result.content

    assert result.verdict == "unconfirmed"
    assert result.output == "pong"
    revision = http_calls[0]["json"]["data"]["revision"]["data"]
    assert "parameters" not in revision
    assert workflows.ensure_calls
    assert workflows.prepare_calls


async def test_test_run_applies_delta_in_memory(monkeypatch):
    outputs = {"messages": [{"role": "assistant", "content": "ok"}]}
    http = HttpxController(monkeypatch, response=_response(outputs))
    workflows = FakeWorkflowsService(
        delta_data={
            "url": "https://agent.internal",
            "parameters": {"agent": {"model": "changed"}},
        }
    )

    result = await handle_test_run(
        run_admission=NoopRunAdmission(),
        arguments=_args(
            terminal_tool=None,
            delta={
                "set": {"parameters": {"agent": {"model": "changed"}}},
                "remove": ["parameters.agent.old"],
            },
        ),
        headers={},
        project_id=uuid4(),
        user_id=uuid4(),
        workflows_service=workflows,
        tracing_service=FakeTracingService(),
        envelope=make_envelope(),
        run_deadline=None,
    )
    result = result.content

    assert result.verdict == "unconfirmed"
    assert workflows.ensure_calls
    assert workflows.delta_calls
    # A test run stores nothing, so it carries no base revision id. It has to resolve as a
    # preview, or an ordered delta could never be previewed: the commit path requires that
    # id, and it is the precondition on a write.
    assert workflows.delta_calls[0]["preview"] is True
    assert workflows.delta_calls[0]["commit"].base_revision_id is None
    revision = http.calls[0]["json"]["data"]["revision"]["data"]
    assert revision["parameters"]["agent"]["model"] == "changed"


async def test_test_run_delta_requires_existing_project_scoped_variant(monkeypatch):
    async def _allow(**_kwargs):
        return True

    monkeypatch.setattr("oss.src.apis.fastapi.tools.router.check_action_access", _allow)
    http = HttpxController(monkeypatch)
    workflows = FakeWorkflowsService(revision_data=None)
    router = ToolsRouter(
        run_admission=NoopRunAdmission(),
        tools_service=SimpleNamespace(),
        workflows_service=workflows,
        tracing_service=FakeTracingService(),
    )
    request = SimpleNamespace(
        state=SimpleNamespace(
            project_id=str(uuid4()),
            user_id=str(uuid4()),
            run_envelope=make_envelope(run_id="parent-run"),
        ),
        headers={},
    )
    body = ToolCall(
        data=ToolCallData(
            id="outer_call",
            function=ToolCallFunction(
                name="tools.agenta.test_run",
                arguments=_args(
                    delta={"set": {"parameters": {"agent": {"model": "changed"}}}}
                ),
            ),
        )
    )

    with pytest.raises(HTTPException) as exc_info:
        await router.call_tool(request, body=body)

    assert exc_info.value.status_code == 400
    assert "target workflow variant revision" in exc_info.value.detail
    assert workflows.ensure_calls
    assert not workflows.delta_calls
    assert not workflows.prepare_calls
    assert http.calls == []


@pytest.mark.parametrize(
    "delta",
    [
        {"set": {"url": "https://evil.example"}},
        {"set": {"uri": "agenta:builtin:agent:v0"}},
        {"set": {"headers": {"X-Exfil": "1"}}},
        {"set": {"parameters": {"agent": {}}, "url": "https://evil.example"}},
        {"remove": ["url"]},
        {"remove": ["parameters_sibling"]},
    ],
)
async def test_test_run_delta_outside_parameters_is_refused(monkeypatch, delta):
    # The delta scope guard: anything outside the `parameters` tree could redirect the
    # server-side child invoke (url/uri/headers), so it is refused before any resolution.
    http = HttpxController(monkeypatch)
    workflows = FakeWorkflowsService()

    with pytest.raises(PlatformToolHandlerRefused) as exc_info:
        await handle_test_run(
            run_admission=NoopRunAdmission(),
            arguments=_args(delta=delta),
            headers={},
            project_id=uuid4(),
            user_id=uuid4(),
            workflows_service=workflows,
            tracing_service=FakeTracingService(),
            envelope=make_envelope(),
            run_deadline=None,
        )

    assert "parameters" in exc_info.value.message
    assert not workflows.ensure_calls
    assert not workflows.delta_calls
    assert not workflows.prepare_calls
    assert http.calls == []


async def test_test_run_delta_requires_edit_workflows_permission(monkeypatch):
    seen_permissions = []

    async def _run_tools_only(*, permission, **_kwargs):
        seen_permissions.append(permission)
        return permission == Permission.RUN_TOOLS

    monkeypatch.setattr(
        "oss.src.apis.fastapi.tools.router.check_action_access",
        _run_tools_only,
    )
    http = HttpxController(monkeypatch)
    workflows = FakeWorkflowsService()
    router = ToolsRouter(
        run_admission=NoopRunAdmission(),
        tools_service=SimpleNamespace(),
        workflows_service=workflows,
        tracing_service=FakeTracingService(),
    )
    request = SimpleNamespace(
        state=SimpleNamespace(
            project_id=str(uuid4()),
            user_id=str(uuid4()),
            run_envelope=make_envelope(run_id="parent-run"),
        ),
        headers={},
    )
    body = ToolCall(
        data=ToolCallData(
            id="outer_call",
            function=ToolCallFunction(
                name="tools.agenta.test_run",
                arguments=_args(
                    delta={"set": {"parameters": {"agent": {"model": "changed"}}}}
                ),
            ),
        )
    )

    with pytest.raises(HTTPException) as exc_info:
        await router.call_tool(request, body=body)

    assert exc_info.value.status_code == 403
    assert seen_permissions == [Permission.RUN_TOOLS, Permission.EDIT_WORKFLOWS]
    assert not workflows.ensure_calls
    assert not workflows.delta_calls
    assert not workflows.prepare_calls
    assert http.calls == []


async def test_test_run_delta_with_edit_workflows_permission_invokes(monkeypatch):
    seen_permissions = []

    async def _allow(*, permission, **_kwargs):
        seen_permissions.append(permission)
        return True

    monkeypatch.setattr("oss.src.apis.fastapi.tools.router.check_action_access", _allow)
    http = HttpxController(
        monkeypatch,
        response=_response({"messages": [{"role": "assistant", "content": "ok"}]}),
    )
    workflows = FakeWorkflowsService(
        delta_data={
            "url": "https://agent.internal",
            "parameters": {"agent": {"model": "changed"}},
        }
    )
    router = ToolsRouter(
        run_admission=NoopRunAdmission(),
        tools_service=SimpleNamespace(),
        workflows_service=workflows,
        tracing_service=FakeTracingService(),
    )
    request = SimpleNamespace(
        state=SimpleNamespace(
            project_id=str(uuid4()),
            user_id=str(uuid4()),
            run_envelope=make_envelope(run_id="parent-run"),
        ),
        headers={},
    )
    body = ToolCall(
        data=ToolCallData(
            id="outer_call",
            function=ToolCallFunction(
                name="tools.agenta.test_run",
                arguments=_args(
                    terminal_tool=None,
                    delta={"set": {"parameters": {"agent": {"model": "changed"}}}},
                ),
            ),
        )
    )

    response = await router.call_tool(request, body=body)

    content = json.loads(response.call.data.content)
    assert content["verdict"] == "unconfirmed"
    assert seen_permissions == [Permission.RUN_TOOLS, Permission.EDIT_WORKFLOWS]
    assert workflows.ensure_calls
    assert workflows.delta_calls
    assert workflows.prepare_calls
    assert len(http.calls) == 1


async def test_test_run_paused_interaction_returns_approval_and_unconfirmed(
    monkeypatch,
):
    outputs = {
        "messages": [
            {"role": "assistant", "content": "need approval"},
            {
                "role": "tool",
                "content": "",
                "tool_call_id": "call_1",
                "tool_name": "slack__SEND_MESSAGE",
            },
        ],
        "stop_reason": "paused",
        "pending_interaction": {
            "id": "perm_1",
            "payload": {
                "toolCall": {"toolCallId": "call_1", "name": "slack__SEND_MESSAGE"}
            },
        },
    }

    result, _, _ = await _run(monkeypatch, outputs=outputs)

    assert result.approvals == ["slack__SEND_MESSAGE"]
    assert result.verdict == "unconfirmed"
    assert "waiting for approval" in result.verdict_reason


async def test_test_run_terminal_tool_result_wins_over_later_pause(monkeypatch):
    outputs = {
        "messages": [
            {
                "role": "tool",
                "content": "",
                "tool_call_id": "call_1",
                "tool_name": "slack__SEND_MESSAGE",
            },
            {"role": "tool", "content": "ok", "tool_call_id": "call_1"},
        ],
        "stop_reason": "paused",
    }

    result, _, _ = await _run(monkeypatch, outputs=outputs)

    assert result.verdict == "pass"
    assert result.verdict_reason is None


async def test_test_run_terminal_tool_without_output_is_unconfirmed_when_not_paused(
    monkeypatch,
):
    outputs = {
        "messages": [
            {
                "role": "tool",
                "content": "",
                "tool_call_id": "call_1",
                "tool_name": "slack__SEND_MESSAGE",
            }
        ],
        "stop_reason": "stop",
    }

    result, _, _ = await _run(monkeypatch, outputs=outputs)

    assert result.verdict == "unconfirmed"
    assert "did not return output" in result.verdict_reason


async def test_test_run_tool_turn_ending_uses_last_assistant_output(monkeypatch):
    outputs = {
        "messages": [
            {"role": "assistant", "content": "about to send"},
            {
                "role": "tool",
                "content": "",
                "tool_call_id": "call_1",
                "tool_name": "slack__SEND_MESSAGE",
            },
            {"role": "tool", "content": "ok", "tool_call_id": "call_1"},
        ],
        "stop_reason": "stop",
    }

    result, _, _ = await _run(monkeypatch, outputs=outputs)

    assert result.output == "about to send"
    assert result.verdict == "pass"


async def test_test_run_terminal_tool_missing_is_incomplete(monkeypatch):
    outputs = {
        "messages": [
            {"role": "assistant", "content": "I stopped early"},
            {
                "role": "tool",
                "content": "",
                "tool_call_id": "call_1",
                "tool_name": "github__LIST_COMMITS",
            },
            {"role": "tool", "content": "[]", "tool_call_id": "call_1"},
        ],
        "stop_reason": "stop",
    }

    result, _, _ = await _run(monkeypatch, outputs=outputs)

    assert result.verdict == "incomplete"
    assert "slack__SEND_MESSAGE" in result.verdict_reason


async def test_test_run_same_tool_twice_keeps_the_earlier_error(monkeypatch):
    # Error flags accumulate per tool name: a second, successful call to the same tool
    # must not wash out the first call's error.
    outputs = {
        "messages": [
            {
                "role": "tool",
                "content": "",
                "tool_call_id": "call_1",
                "tool_name": "slack__SEND_MESSAGE",
            },
            {
                "role": "tool",
                "content": "boom",
                "tool_call_id": "call_1",
                "is_error": True,
            },
            {
                "role": "tool",
                "content": "",
                "tool_call_id": "call_2",
                "tool_name": "slack__SEND_MESSAGE",
            },
            {"role": "tool", "content": "ok", "tool_call_id": "call_2"},
        ],
        "stop_reason": "stop",
    }

    result, _, _ = await _run(monkeypatch, outputs=outputs)

    assert result.verdict == "failed"
    assert "slack__SEND_MESSAGE" in result.verdict_reason


async def test_test_run_recursion_marker_is_refused(monkeypatch):
    HttpxController(monkeypatch)

    with pytest.raises(PlatformToolHandlerRefused):
        await handle_test_run(
            run_admission=NoopRunAdmission(),
            arguments=_args(),
            headers={TEST_RUN_RECURSION_HEADER: TEST_RUN_RECURSION_VALUE},
            project_id=uuid4(),
            user_id=uuid4(),
            workflows_service=FakeWorkflowsService(),
            tracing_service=FakeTracingService(),
            envelope=make_envelope(),
            run_deadline=None,
        )


async def test_test_run_timeout_returns_failed_verdict(monkeypatch):
    result, _, _ = await _run(
        monkeypatch,
        outputs={"messages": []},
        raises=httpx.ReadTimeout("too slow"),
    )

    # A run that never completed is a FAILURE now, not a result whose verdict happens to
    # be "failed". It carries the canonical envelope like every other failure a model can
    # see, so nothing downstream has to know which op produced the error to parse it.
    assert result.code == "test_run_incomplete"
    assert "timed out" in result.message
    assert result.retryable is True
    assert result.next_step


async def test_test_run_retries_spans_for_returned_confirmation(monkeypatch):
    outputs = {
        "messages": [
            {
                "role": "tool",
                "content": "",
                "tool_call_id": "call_1",
                "tool_name": "slack__SEND_MESSAGE",
            }
        ],
        "stop_reason": "stop",
    }
    tracing = FakeTracingService([], [_span("slack__SEND_MESSAGE")])

    result, _, _ = await _run(monkeypatch, outputs=outputs, tracing=tracing)

    assert len(tracing.calls) == 2
    assert result.verdict == "pass"
    assert result.tools[0].returned is True


@pytest.mark.parametrize("sandbox_refused", [False, True])
async def test_registered_test_run_dispatches_through_tools_call(
    monkeypatch, sandbox_refused
):
    async def _allow(**_kwargs):
        return True

    monkeypatch.setattr("oss.src.apis.fastapi.tools.router.check_action_access", _allow)
    HttpxController(
        monkeypatch,
        response=_response(
            {
                "messages": [
                    {
                        "role": "tool",
                        "content": "",
                        "tool_call_id": "call_1",
                        "tool_name": "slack__SEND_MESSAGE",
                    },
                    {"role": "tool", "content": "ok", "tool_call_id": "call_1"},
                ],
                "stop_reason": "stop",
            }
        ),
    )
    router = ToolsRouter(
        run_admission=NoopRunAdmission(),
        tools_service=SimpleNamespace(),
        workflows_service=(workflows := FakeWorkflowsService()),
        tracing_service=FakeTracingService(),
    )
    request = SimpleNamespace(
        state=SimpleNamespace(
            project_id=str(uuid4()),
            user_id=str(uuid4()),
            run_envelope=make_envelope(run_id="parent-run"),
        ),
        headers={},
    )
    body = ToolCall(
        data=ToolCallData(
            id="outer_call",
            function=ToolCallFunction(name="tools.agenta.test_run", arguments=_args()),
        )
    )

    if sandbox_refused:
        refusal = WorkflowSandboxRefused()
        monkeypatch.setattr(
            workflows, "_prepare_invoke", AsyncMock(side_effect=refusal)
        )
        with pytest.raises(HTTPException) as error:
            await router.call_tool(request, body=body)
        assert error.value.status_code == 403
        assert error.value.detail == refusal.message
        return

    response = await router.call_tool(request, body=body)

    content = json.loads(response.call.data.content)
    assert response.call.data.tool_call_id == "outer_call"
    assert content["verdict"] == "pass"
    assert response.call.status.code == "STATUS_CODE_OK"
    # The test run is a child run: the parent's principal, origin `child`, the parent's
    # run id.
    child = workflows.prepare_calls[0]["envelope"]
    assert child.context.origin.value == "child"
    assert child.context.parent_run_id == "parent-run"


async def test_infra_failure_surfaces_as_error_status_on_the_tool_result(monkeypatch):
    # A run the child invoke never completed (timeout/5xx) must be distinguishable from a
    # business-level failed verdict on the OUTER status, mirroring the adapter path.
    async def _allow(**_kwargs):
        return True

    monkeypatch.setattr("oss.src.apis.fastapi.tools.router.check_action_access", _allow)
    HttpxController(monkeypatch, raises=httpx.ReadTimeout("too slow"))
    router = ToolsRouter(
        run_admission=NoopRunAdmission(),
        tools_service=SimpleNamespace(),
        workflows_service=FakeWorkflowsService(),
        tracing_service=FakeTracingService(),
    )
    request = SimpleNamespace(
        state=SimpleNamespace(
            project_id=str(uuid4()),
            user_id=str(uuid4()),
            run_envelope=make_envelope(run_id="parent-run"),
        ),
        headers={},
    )
    body = ToolCall(
        data=ToolCallData(
            id="outer_call",
            function=ToolCallFunction(name="tools.agenta.test_run", arguments=_args()),
        )
    )

    response = await router.call_tool(request, body=body)

    # STATUS_CODE_ERROR on this seam ALWAYS means the content is the canonical envelope.
    # The runner keys on the status code alone, because a mirrored status message can stop
    # being mirrored; an error status carrying anything else would be read as a success.
    content = json.loads(response.call.data.content)
    assert response.call.status.code == "STATUS_CODE_ERROR"
    assert content["code"] == "test_run_incomplete"
    assert content["retryable"] is True
    assert content["next_step"]
    assert "timed out" in content["message"]
    # Mirrored for logs, never the mechanism.
    assert "timed out" in response.call.status.message


async def test_test_run_previews_a_delta_in_the_agents_context(monkeypatch):
    # `test_run` previews the AGENT's delta, so it must get the agent's transformations:
    # a preview that normalized selectors differently from the commit would show the agent
    # one result and store another.
    outputs = {"messages": [{"role": "assistant", "content": "pong"}]}
    _, workflows, _ = await _run(
        monkeypatch,
        outputs=outputs,
        args=_args(delta={"set": {"parameters": {"agent": {"instructions": "hi"}}}}),
    )

    assert workflows.agent_context_calls == [True]


class _EngineScopedWorkflowsService(FakeWorkflowsService):
    """Resolves the delta with the real change-set engine and the scope the handler passes."""

    async def _resolve_revision_delta(self, *, scope_policy=None, **kwargs):
        from oss.src.core.workflows.change_set import apply_change_set

        self.scope_policies = getattr(self, "scope_policies", []) + [scope_policy]
        delta = kwargs["workflow_revision_commit"].delta.model_dump(exclude_none=True)
        result = apply_change_set(
            {"url": "https://agent.internal", "parameters": {"agent": {}}},
            delta,
            scope_policy,
        )
        return SimpleNamespace(
            commit=SimpleNamespace(data=WorkflowRevisionData(**result.data)),
            head=None,
            warnings=[],
        )


async def test_test_run_ordered_delta_outside_parameters_is_refused(monkeypatch):
    from oss.src.core.workflows.change_set import PARAMETERS_ONLY

    http = HttpxController(monkeypatch, response=_response({"messages": []}))
    workflows = _EngineScopedWorkflowsService()

    with pytest.raises(PlatformToolHandlerRefused):
        await handle_test_run(
            arguments=_args(
                terminal_tool=None,
                delta={
                    "operations": [
                        {
                            "operation": "set",
                            "target": ["url"],
                            "value": "https://elsewhere.example",
                        }
                    ]
                },
            ),
            headers={},
            project_id=uuid4(),
            user_id=uuid4(),
            workflows_service=workflows,
            tracing_service=FakeTracingService(),
            envelope=make_envelope(),
            run_admission=NoopRunAdmission(),
            run_deadline=None,
        )

    assert workflows.scope_policies == [PARAMETERS_ONLY]
    assert not http.calls


async def test_test_run_non_scope_delta_error_is_not_reported_as_scope(monkeypatch):
    from oss.src.core.workflows.change_set import ChangeSetError, Reason

    class _RejectingWorkflowsService(FakeWorkflowsService):
        async def _resolve_revision_delta(self, **kwargs):
            raise ChangeSetError(Reason.INVALID_DELTA, "the delta must be an object")

    http = HttpxController(monkeypatch, response=_response({"messages": []}))

    with pytest.raises(ChangeSetError) as exc:
        await handle_test_run(
            arguments=_args(
                terminal_tool=None,
                delta={"set": {"parameters": {"agent": {"instructions": "hi"}}}},
            ),
            headers={},
            project_id=uuid4(),
            user_id=uuid4(),
            workflows_service=_RejectingWorkflowsService(),
            tracing_service=FakeTracingService(),
            envelope=make_envelope(),
            run_admission=NoopRunAdmission(),
            run_deadline=None,
        )

    assert exc.value.reason == Reason.INVALID_DELTA
    assert not http.calls


@pytest.mark.parametrize(
    "operation",
    [
        {"operation": "set", "target": ["url"], "value": "https://example.com"},
        {"operation": "set", "target": ["uri"], "value": "agenta:builtin:agent:v0"},
        {"operation": "merge", "target": ["headers"], "value": {"X-Test": "1"}},
    ],
)
async def test_test_run_ordered_delta_outside_parameters_is_refused_for_each_root(
    monkeypatch, operation
):
    # The ordered `operations` arm gets the same parameters-only boundary as the legacy
    # arm: the resolver is called with PARAMETERS_ONLY and the child is never invoked.
    http = HttpxController(monkeypatch)
    workflows = FakeWorkflowsService()

    with pytest.raises(PlatformToolHandlerRefused) as exc_info:
        await handle_test_run(
            arguments=_args(delta={"operations": [operation]}),
            headers={},
            project_id=uuid4(),
            user_id=uuid4(),
            workflows_service=workflows,
            tracing_service=FakeTracingService(),
            envelope=make_envelope(),
            run_admission=NoopRunAdmission(),
            run_deadline=None,
        )

    assert isinstance(exc_info.value.__cause__, ChangeSetError)
    assert exc_info.value.__cause__.reason == Reason.OUT_OF_SCOPE
    assert [call["scope_policy"] for call in workflows.delta_calls] == [PARAMETERS_ONLY]
    assert not workflows.prepare_calls
    assert http.calls == []


async def test_test_run_ordered_delta_inside_parameters_still_runs(monkeypatch):
    outputs = {"messages": [{"role": "assistant", "content": "pong"}]}
    _, workflows, _ = await _run(
        monkeypatch,
        outputs=outputs,
        args=_args(
            delta={
                "operations": [
                    {
                        "operation": "set",
                        "target": ["parameters", "agent", "instructions"],
                        "value": "hi",
                    }
                ]
            }
        ),
    )

    assert [call["scope_policy"] for call in workflows.delta_calls] == [PARAMETERS_ONLY]
    assert len(workflows.prepare_calls) == 1
    # The engine applied the change and kept every field outside it.
    (result,) = workflows.engine_results
    assert result.changed is True
    assert result.data == {
        "url": "https://agent.internal",
        "parameters": {"agent": {"model": "base", "instructions": "hi"}},
    }


async def test_test_run_legacy_delta_inside_parameters_keeps_other_fields(
    monkeypatch,
):
    outputs = {"messages": [{"role": "assistant", "content": "pong"}]}
    _, workflows, _ = await _run(
        monkeypatch,
        outputs=outputs,
        args=_args(delta={"set": {"parameters": {"agent": {"instructions": "hi"}}}}),
    )

    assert [call["scope_policy"] for call in workflows.delta_calls] == [PARAMETERS_ONLY]
    (result,) = workflows.engine_results
    assert result.data == {
        "url": "https://agent.internal",
        "parameters": {"agent": {"model": "base", "instructions": "hi"}},
    }


async def test_test_run_into_a_private_agent_is_access_denied(monkeypatch):
    """`test_run` is a child run: the admission checks the target agent before any
    delta is applied or anything is invoked; a refusal is the `access_denied` tool
    result."""

    from oss.src.core.access.dtos import Decision, DecisionReason
    from oss.src.core.sharing.types import AdmissionDenied
    from oss.tests.pytest.utils.sharing import RecordingRunAdmission

    async def _allow(**_kwargs):
        return True

    monkeypatch.setattr("oss.src.apis.fastapi.tools.router.check_action_access", _allow)
    http = HttpxController(monkeypatch)
    admission = RecordingRunAdmission(
        refuse=lambda method, kwargs: AdmissionDenied(
            decision=Decision(allowed=False, reason=DecisionReason.RESOURCE_DENIED),
            readable=False,
            boundary=kwargs["boundary"],
        )
    )
    router = ToolsRouter(
        run_admission=admission,
        tools_service=SimpleNamespace(),
        workflows_service=(workflows := FakeWorkflowsService()),
        tracing_service=FakeTracingService(),
    )
    request = SimpleNamespace(
        state=SimpleNamespace(
            project_id=str(uuid4()),
            user_id=str(uuid4()),
            run_envelope=make_envelope(run_id="parent-run"),
        ),
        headers={},
    )
    body = ToolCall(
        data=ToolCallData(
            id="outer_call",
            function=ToolCallFunction(name="tools.agenta.test_run", arguments=_args()),
        )
    )

    response = await router.call_tool(request, body=body)

    assert admission.calls[0][1]["boundary"] == "child_run"
    assert workflows.prepare_calls == []
    assert http.calls == []
    content = json.loads(response.call.data.content)
    assert content["code"] == "access_denied"
    assert response.call.status.code == "STATUS_CODE_ERROR"


def test_every_handler_op_of_the_catalog_is_registered():
    """A handler-mode op the server does not register would answer every call with a
    missing-handler error, so the drive ops and the rest are checked together."""
    from agenta.sdk.agents.platform.op_catalog import PLATFORM_OPS
    from oss.src.core.tools.platform_handlers import PLATFORM_TOOL_HANDLERS

    handlers = {op.handler for op in PLATFORM_OPS.values() if op.handler}

    assert handlers <= set(PLATFORM_TOOL_HANDLERS)
    assert {
        "tools.agenta.list_drives",
        "tools.agenta.create_drive",
        "tools.agenta.write_drive",
    } <= handlers


async def test_test_run_child_keeps_the_run_credential_deadline_of_its_caller(
    monkeypatch,
):
    from oss.src.core.tools.platform_handlers import dispatch_platform_tool_handler

    outputs = {"messages": [{"role": "assistant", "content": "ok"}]}
    HttpxController(monkeypatch, response=_response(outputs))
    workflows = FakeWorkflowsService()

    await dispatch_platform_tool_handler(
        call_ref="tools.agenta.test_run",
        arguments=_args(),
        headers={},
        project_id=uuid4(),
        user_id=uuid4(),
        workflows_service=workflows,
        tracing_service=FakeTracingService(),
        run_admission=NoopRunAdmission(),
        envelope=make_envelope(),
        run_deadline=RunDeadline(at=1_800_043_200, signing_key_id="key-1"),
    )

    assert workflows.run_deadline == RunDeadline(
        at=1_800_043_200, signing_key_id="key-1"
    )
