"""Tests for the edit permission on agent runs with the caller's own configuration (API)."""

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from oss.src.core.access.context import reset_request_access, set_request_access
from oss.src.core.access.types import AccessDenied
from oss.src.core.git.utils import build_retrieval_info
from oss.src.core.sessions.commands import delivery
from oss.src.core.shared.dtos import Reference
from oss.src.core.workflows import service as workflows_service
from oss.src.core.workflows.dtos import (
    WorkflowRevision,
    WorkflowRevisionData,
    WorkflowServiceRequest,
)
from oss.tests.pytest.utils.principals import make_envelope, make_request_access

AGENT_URI = "agenta:builtin:agent:v0"
# Every form `parse_uri` accepts for the managed agent: each one runs the same handler.
AGENT_URI_FORMS = ["agent", "builtin:agent", "agenta:builtin:agent", AGENT_URI]


def _request(*, parameters=None, revision=None, references=None):
    return SimpleNamespace(
        data=SimpleNamespace(parameters=parameters, revision=revision),
        references=references,
        meta=None,
    )


def test_caller_supplied_config():
    assert workflows_service._caller_supplied_config(_request(parameters={"a": 1}))
    assert workflows_service._caller_supplied_config(_request(revision={"data": {}}))
    assert not workflows_service._caller_supplied_config(_request())


class _AccessService:
    """Allows `edit_workflows` to the named principals only."""

    def __init__(self, *editors):
        self.editors = editors
        self.asked = []

    async def require(self, *, envelope, action):
        principal_id = envelope.authority.principal.id
        self.asked.append((principal_id, action))
        if principal_id not in self.editors:
            raise AccessDenied(decision=SimpleNamespace(allowed=False))

    async def acting_user_id(self, *, authority):
        return authority.principal.id


def _use_access(monkeypatch, *editors):
    access = _AccessService(*editors)
    monkeypatch.setattr(workflows_service, "get_access_service", lambda: access)
    monkeypatch.setattr(
        workflows_service,
        "get_project_by_id",
        AsyncMock(return_value=SimpleNamespace(organization_id=uuid4())),
    )
    monkeypatch.setattr(
        workflows_service, "sign_secret_token", AsyncMock(return_value="tok")
    )
    return access


def _service():
    service = workflows_service.WorkflowsService(workflows_dao=AsyncMock())
    service._stamp_session_context = AsyncMock()
    service.resolve_run_agent_id = AsyncMock(return_value=None)
    return service


INLINE_REQUEST = {
    "data": {
        "inputs": {"messages": []},
        "revision": {"data": {"uri": AGENT_URI, "url": "https://agent.example/v0"}},
        "parameters": {"agent": {"instructions": "changed"}},
    }
}


async def _prepare(envelope):
    return await _service()._prepare_invoke(
        project_id=envelope.authority.project_id,
        user_id=envelope.authority.principal.id,
        request=WorkflowServiceRequest.model_validate(INLINE_REQUEST),
        envelope=envelope,
        run_deadline=None,
    )


async def test_inline_agent_config_is_denied_without_the_edit_permission(monkeypatch):
    access = _use_access(monkeypatch)
    envelope = make_envelope()
    with pytest.raises(AccessDenied) as denied:
        await _prepare(envelope)
    # The refusal carries the decision: callers read the reason from it.
    assert denied.value.decision is not None
    assert access.asked == [
        (envelope.authority.principal.id, workflows_service.Permission.EDIT_WORKFLOWS)
    ]


@pytest.mark.parametrize("uri", AGENT_URI_FORMS)
@pytest.mark.parametrize("flat", [True, False])
async def test_every_form_of_the_agent_uri_needs_the_edit_permission(
    monkeypatch, uri, flat
):
    _use_access(monkeypatch)
    envelope = make_envelope()
    revision = {"uri": uri, "url": "https://agent.example/v0"}
    with pytest.raises(AccessDenied):
        await _service()._prepare_invoke(
            project_id=envelope.authority.project_id,
            user_id=envelope.authority.principal.id,
            request=WorkflowServiceRequest.model_validate(
                {
                    "data": {
                        "revision": revision if flat else {"data": revision},
                        "parameters": {"agent": {"instructions": "changed"}},
                    }
                }
            ),
            envelope=envelope,
            run_deadline=None,
        )


async def test_inline_agent_config_runs_with_the_edit_permission(monkeypatch):
    envelope = make_envelope()
    _use_access(monkeypatch, envelope.authority.principal.id)
    credentials, _ = await _prepare(envelope)
    assert credentials == "Secret tok"


@pytest.mark.parametrize("author_may_edit", [True, False])
async def test_queued_message_is_checked_for_its_author_in_another_persons_request(
    monkeypatch, author_may_edit
):
    """In a shared chat, one person's turn end starts the next person's queued message
    inside the first person's request."""
    author, other = make_envelope(), make_envelope()
    author_id = author.authority.principal.id
    other_id = other.authority.principal.id
    access = _use_access(monkeypatch, author_id if author_may_edit else other_id)
    monkeypatch.setattr(
        delivery, "deliverable_envelope", AsyncMock(return_value=author)
    )
    service = _service()
    service._stream_service_started = AsyncMock(return_value="started")
    command = SimpleNamespace(
        id=uuid4(),
        project_id=author.authority.project_id,
        session_id="s1",
        target_turn_id="turn-2",
        created_by_id=author_id,
        data={"request": {"session_id": "s1", **INLINE_REQUEST}},
    )
    token = set_request_access(
        make_request_access(envelope=other, credential_kind="run_credential")
    )
    try:
        run = delivery.deliver_continue_input(
            command=command,
            workflows_service=service,
            run_admission=SimpleNamespace(admit_request=AsyncMock(return_value=None)),
        )
        if author_may_edit:
            assert await run == "started"
        else:
            with pytest.raises(AccessDenied):
                await run
    finally:
        reset_request_access(token)
    assert [principal for principal, _ in access.asked] == [author_id]


def _saved():
    return WorkflowRevision(
        id=uuid4(),
        workflow_id=uuid4(),
        workflow_variant_id=uuid4(),
        data=WorkflowRevisionData(
            uri=AGENT_URI, parameters={"agent": {"instructions": "saved"}}
        ),
    )


async def _read(service, *, revision):
    """The request after the API read `revision` for its references."""
    service.retrieve_workflow_revision = AsyncMock(
        return_value=(
            revision,
            None,
            build_retrieval_info(revision=revision, entity_type="workflow"),
        )
    )
    request = WorkflowServiceRequest(
        references={"workflow": {"id": str(revision.workflow_id)}}
    )
    await service._ensure_request_revision(project_id=uuid4(), request=request)
    return request


async def test_a_revision_the_api_read_is_not_the_callers_own():
    request = await _read(_service(), revision=_saved())
    assert not workflows_service._caller_supplied_config(request)


async def test_parameters_next_to_a_revision_the_api_read_are_the_callers_own():
    request = await _read(_service(), revision=_saved())
    request.data.parameters = {"agent": {"instructions": "changed"}}
    assert workflows_service._caller_supplied_config(request)


@pytest.mark.parametrize(
    "change",
    [
        lambda data: data["parameters"]["agent"].update(instructions="changed"),
        lambda data: data.update(url="https://agent.example/v0"),
        lambda data: data.update(script="print(1)"),
    ],
)
async def test_content_changed_after_the_read_is_the_callers_own(change):
    request = await _read(_service(), revision=_saved())
    change(request.data.revision["data"])
    assert workflows_service._caller_supplied_config(request)


@pytest.mark.parametrize(
    "body",
    [
        {"meta": {"api_resolved_revision": True}},
        {"_server_revision": [{}, INLINE_REQUEST["data"]["revision"]]},
        {"server_revision": {}},
    ],
)
def test_nothing_in_a_body_marks_a_configuration_as_saved(body):
    request = WorkflowServiceRequest.model_validate(
        {**INLINE_REQUEST, "references": {"application": {"slug": "a"}}, **body}
    )
    assert workflows_service._caller_supplied_config(request)


async def test_a_second_prepare_of_one_request_signs_again(monkeypatch):
    """A retry with the same request object still runs the saved content."""
    _use_access(monkeypatch)
    service = _service()
    request = await _read(service, revision=_saved())
    envelope = make_envelope()
    digests = []
    for _ in range(2):
        await service._prepare_invoke(
            project_id=envelope.authority.project_id,
            user_id=envelope.authority.principal.id,
            request=request,
            envelope=envelope,
            run_deadline=None,
        )
        digests.append(
            workflows_service.sign_secret_token.await_args.kwargs[
                "run_configuration_digest"
            ]
        )
    # The run id is part of the digest, and each start has its own.
    assert all(digests) and digests[0] != digests[1]


async def test_ids_that_are_not_the_revisions_own_get_no_digest(monkeypatch):
    _use_access(monkeypatch)
    service = _service()
    envelope = make_envelope()
    for key in ("workflow", "workflow_variant", "workflow_revision", "evaluator"):
        request = await _read(service, revision=_saved())
        request.references = {**request.references, key: Reference(id=uuid4())}
        await service._prepare_invoke(
            project_id=envelope.authority.project_id,
            user_id=envelope.authority.principal.id,
            request=request,
            envelope=envelope,
            run_deadline=None,
        )
        kwargs = workflows_service.sign_secret_token.await_args.kwargs
        assert kwargs["run_configuration_digest"] is None
