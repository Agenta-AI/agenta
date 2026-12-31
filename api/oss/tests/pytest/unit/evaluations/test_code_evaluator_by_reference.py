"""Regression tests for invoking stored code evaluators by pinned reference.

Verifies both `APIWorkflowRunner._execute_one` (which builds evaluation requests)
and `WorkflowsService.invoke_workflow` (which posts them to the services container)
so stored code evaluators run by pinned revision reference instead of inline code.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, Dict, List
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest

from agenta.sdk.evaluations.runtime.models import (
    EvaluationStep,
    PlannedCell,
    ResolvedSourceItem,
    WorkflowExecutionRequest,
)
from agenta.sdk.models.evaluations import EvaluationStatus as SDKEvaluationStatus
from agenta.sdk.models.workflows import (
    WorkflowRequestData,
    WorkflowServiceBatchResponse,
    WorkflowServiceRequest,
    WorkflowServiceResponseData,
    WorkflowServiceStatus,
)

from oss.src.core.evaluations.runtime.adapters import APIWorkflowRunner
from oss.src.core.workflows.service import WorkflowsService
from oss.tests.pytest.utils.principals import make_envelope


class _RecordingWorkflowsService:
    def __init__(self) -> None:
        self.calls: List[Dict[str, Any]] = []

    async def invoke_workflow(self, **kwargs: Any) -> WorkflowServiceBatchResponse:
        self.calls.append(kwargs)
        return WorkflowServiceBatchResponse(
            status=WorkflowServiceStatus(code=200),
            data=WorkflowServiceResponseData(outputs={"score": 1.0, "success": True}),
            trace_id="trace-1",
            span_id="span-1",
        )


def _evaluator_execution_request(
    *,
    revision: Dict[str, Any],
    references: Dict[str, Any],
    inputs: Dict[str, Any] | None = None,
) -> WorkflowExecutionRequest:
    run_id, scenario_id = uuid4(), uuid4()
    return WorkflowExecutionRequest(
        step=EvaluationStep(
            key="evaluator-code",
            type="annotation",
            origin="auto",
            references=references,
        ),
        cell=PlannedCell(
            run_id=run_id,
            scenario_id=scenario_id,
            step_key="evaluator-code",
            repeat_idx=0,
            step_type="annotation",
            step_origin="auto",
            status="pending",
            should_execute=True,
        ),
        source=ResolvedSourceItem(
            kind="testcase",
            step_key="evaluator-code",
            inputs=inputs or {"question": "2+2", "extra": "ignored"},
        ),
        revision=revision,
        references=references,
        upstream_outputs="4",
    )


@pytest.mark.parametrize(
    "uri, rev_data",
    [
        pytest.param(
            "agenta:custom:code:v0",
            {
                "uri": "agenta:custom:code:v0",
                "script": "def evaluate(i, o, t): return 1.0",
                "runtime": "python",
                "schemas": {
                    "inputs": {
                        "properties": {"question": {"type": "string"}},
                        "additionalProperties": False,
                    }
                },
            },
            id="code-v0",
        ),
        pytest.param(
            "agenta:builtin:auto_custom_code_run:v0",
            {
                "uri": "agenta:builtin:auto_custom_code_run:v0",
                "parameters": {
                    "code": "def evaluate(i, o, t): return 1.0",
                    "version": "2",
                },
                "schemas": {
                    "inputs": {
                        "properties": {"question": {"type": "string"}},
                        "additionalProperties": False,
                    }
                },
            },
            id="auto-custom-code-run-v0",
        ),
    ],
)
async def test_stored_code_evaluator_is_sent_by_pinned_reference(uri, rev_data):
    revision_id = str(uuid4())
    evaluator_id = str(uuid4())
    references = {
        "evaluator": {"id": evaluator_id, "slug": "my-code-eval"},
        "evaluator_revision": {
            "id": revision_id,
            "slug": "rev-1",
            "version": "1",
        },
    }
    service = _RecordingWorkflowsService()
    runner = APIWorkflowRunner(workflows_service=service)

    result = await runner.execute(
        project_id=uuid4(),
        user_id=uuid4(),
        envelope=make_envelope(),
        request=_evaluator_execution_request(
            revision={
                "id": revision_id,
                "slug": "rev-1",
                "version": "1",
                "data": rev_data,
            },
            references=references,
        ),
    )

    assert result.status is SDKEvaluationStatus.SUCCESS
    sent = service.calls[0]["request"]
    assert sent.data.revision is None
    assert sent.data.parameters is None
    assert str(sent.references["evaluator_revision"].id) == revision_id
    assert sent.references["evaluator_revision"].version == "1"
    # Input projection still uses the revision's schema even when sent by reference.
    assert sent.data.inputs == {"question": "2+2"}
    assert sent.data.outputs == "4"
    assert sent.flags["stream"] is False


async def test_stored_code_evaluator_derives_pinned_reference_from_revision():
    revision_id = str(uuid4())
    service = _RecordingWorkflowsService()
    runner = APIWorkflowRunner(workflows_service=service)

    await runner.execute(
        project_id=uuid4(),
        user_id=uuid4(),
        envelope=make_envelope(),
        request=_evaluator_execution_request(
            revision={
                "id": revision_id,
                "slug": "rev-2",
                "version": "2",
                "data": {
                    "uri": "agenta:custom:code:v0",
                    "script": "def evaluate(i, o, t): return 1.0",
                },
            },
            references={"evaluator": {"slug": "my-code-eval"}},
        ),
    )

    sent = service.calls[0]["request"]
    assert sent.data.revision is None
    assert sent.data.parameters is None
    ev_rev = sent.references["evaluator_revision"]
    assert ev_rev.id == UUID(revision_id)
    assert ev_rev.slug == "rev-2"
    assert ev_rev.version == "2"


async def test_non_code_evaluator_keeps_inline_revision_and_parameters():
    revision_id = str(uuid4())
    service = _RecordingWorkflowsService()
    runner = APIWorkflowRunner(workflows_service=service)

    await runner.execute(
        project_id=uuid4(),
        user_id=uuid4(),
        envelope=make_envelope(),
        request=_evaluator_execution_request(
            revision={
                "id": revision_id,
                "version": "1",
                "data": {
                    "uri": "agenta:builtin:auto_exact_match:v0",
                    "parameters": {"correct_answer_key": "answer"},
                },
            },
            references={"evaluator_revision": {"id": revision_id, "version": "1"}},
        ),
    )

    sent = service.calls[0]["request"]
    assert sent.data.revision is not None
    assert sent.data.parameters == {"correct_answer_key": "answer"}


@pytest.mark.parametrize("platform", [True, False], ids=["platform", "external"])
async def test_invoke_workflow_preserves_by_reference_wire_payload_for_pinned_code(
    platform,
):
    """`_prepare_invoke` embeds `data.revision` locally to derive `service_url`;
    `invoke_workflow` must strip it back off the wire payload for pinned code
    evaluators so the services container hydrates the stored revision itself.
    A service at another URL cannot read revisions, so it keeps the revision inline.
    """
    svc = WorkflowsService.__new__(WorkflowsService)
    svc._resume_pending_session_continuation = AsyncMock(return_value=False)
    svc._is_platform_service_url = lambda url: platform

    async def _fake_prepare_invoke(*, request, **kwargs):
        request.data = request.data or WorkflowRequestData()
        request.data.revision = {
            "data": {
                "uri": "agenta:custom:code:v0",
                "script": "def evaluate(i, o, t): return 1.0",
            }
        }
        return "Secret tok", "http://services.test/code/v0"

    svc._prepare_invoke = _fake_prepare_invoke
    posted: List[Dict[str, Any]] = []

    async def _fake_post(*, url, credentials, payload, timeout, project_id):
        posted.append({"url": url, "payload": payload})
        return SimpleNamespace(headers={}, status_code=200), {
            "status": {"code": 200},
            "data": {"outputs": {"score": 1.0, "success": True}},
        }

    svc._post_service_json = _fake_post

    revision_id = str(uuid4())
    request = WorkflowServiceRequest(
        references={"evaluator_revision": {"id": revision_id, "version": "1"}},
        data=WorkflowRequestData(inputs={}, outputs="hello"),
    )

    result = await svc.invoke_workflow(
        project_id=uuid4(),
        user_id=uuid4(),
        request=request,
        envelope=make_envelope(),
        run_deadline=None,
    )

    assert result.status.code == 200
    assert len(posted) == 1
    assert posted[0]["url"] == "http://services.test/code/v0/invoke"
    assert posted[0]["payload"]["references"]["evaluator_revision"]["id"] == revision_id
    if platform:
        assert "revision" not in posted[0]["payload"].get("data", {})
        assert "parameters" not in posted[0]["payload"].get("data", {})
    else:
        assert "revision" in posted[0]["payload"]["data"]


async def test_invoke_workflow_does_not_strip_revision_for_unpinned_code_request():
    """An unpinned caller request must NOT be converted into a trusted by-reference
    code execution call even if `_ensure_request_revision` writes back revision refs.
    """
    svc = WorkflowsService.__new__(WorkflowsService)
    svc._resume_pending_session_continuation = AsyncMock(return_value=False)

    async def _fake_prepare_invoke(*, request, **kwargs):
        request.data = request.data or WorkflowRequestData()
        request.data.revision = {
            "data": {
                "uri": "agenta:custom:code:v0",
                "script": "def evaluate(i, o, t): return 1.0",
            }
        }
        # Simulate `_write_back_resolved_references` adding a resolved revision ref
        # after the caller sent only an unpinned evaluator ref.
        request.references = {
            **(request.references or {}),
            "evaluator_revision": {"id": str(uuid4()), "version": "1"},
        }
        return "Secret tok", "http://services.test/code/v0"

    svc._prepare_invoke = _fake_prepare_invoke
    posted: List[Dict[str, Any]] = []

    async def _fake_post(*, url, credentials, payload, timeout, project_id):
        posted.append({"url": url, "payload": payload})
        return SimpleNamespace(headers={}, status_code=403, text="Forbidden"), {
            "status": {"code": 403, "message": "Forbidden"}
        }

    svc._post_service_json = _fake_post

    request = WorkflowServiceRequest(
        references={"evaluator": {"slug": "my-code-eval"}},
        data=WorkflowRequestData(inputs={}, outputs="hello"),
    )

    await svc.invoke_workflow(
        project_id=uuid4(),
        user_id=uuid4(),
        request=request,
        envelope=make_envelope(),
        run_deadline=None,
    )

    assert len(posted) == 1
    assert "revision" in posted[0]["payload"]["data"]


@pytest.mark.parametrize(
    "uri", ["agenta:builtin:agent:v0", "agenta:builtin:agent", "builtin:agent", "agent"]
)
async def test_saved_agent_is_sent_by_its_pinned_reference(uri):
    revision_id = str(uuid4())
    service = _RecordingWorkflowsService()
    await APIWorkflowRunner(workflows_service=service).execute(
        project_id=uuid4(),
        user_id=uuid4(),
        envelope=make_envelope(),
        request=_evaluator_execution_request(
            revision={
                "id": revision_id,
                "version": "1",
                "data": {"uri": uri, "parameters": {"agent": {"instructions": "x"}}},
            },
            references={"evaluator_revision": {"id": revision_id, "version": "1"}},
        ),
    )

    sent = service.calls[0]["request"]
    assert sent.data.revision is None
    assert sent.data.parameters is None
    assert str(sent.references["evaluator_revision"].id) == revision_id
