"""A URI decides who may save a revision and which handler runs it, so it holds no embed:
a save refuses one, and a resolve leaves a stored one as it is."""

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from oss.src.apis.fastapi.workflows.exceptions import handle_workflow_exceptions
from oss.src.core.applications.dtos import (
    ApplicationRevision,
    ApplicationRevisionCommit,
    SimpleApplicationCreate,
    SimpleApplicationEdit,
)
from oss.src.core.applications.service import (
    ApplicationsService,
    SimpleApplicationsService,
)
from oss.src.core.embeds import service as embeds_module
from oss.src.core.embeds.service import EmbedsService
from oss.src.core.evaluators.dtos import (
    EvaluatorRevision,
    EvaluatorRevisionCommit,
    SimpleEvaluatorCreate,
    SimpleEvaluatorEdit,
)
from oss.src.core.evaluators.service import EvaluatorsService, SimpleEvaluatorsService
from oss.src.core.shared.dtos import Reference
from oss.src.core.workflows.dtos import (
    SimpleWorkflowCreate,
    SimpleWorkflowEdit,
    WorkflowRevision,
    WorkflowRevisionCommit,
    WorkflowRevisionData,
)
from oss.src.core.workflows.service import SimpleWorkflowsService, WorkflowsService
from oss.src.core.workflows.types import EmbedInWorkflowUriError

SNIPPETS = "@{{workflow.slug=src, path=u}}:builtin:@{{workflow.slug=src, path=k}}:v0"
STRING = (
    "agenta:builtin:@ag.embed[@ag.references[workflow.slug=src], "
    "@ag.selector[path=k]]:v0"
)
URIS = [SNIPPETS, STRING, "agenta:builtin:@ag.references[workflow.slug=src]:v0"]
OWN = {"agent": {"instructions": {"agents_md": "OWN"}}}


class _Stored(Exception):
    """A write reached the storage."""


@pytest.fixture
def services():
    dao = AsyncMock()
    for write in ("commit_revision", "create_artifact", "edit_artifact"):
        setattr(dao, write, AsyncMock(side_effect=_Stored))
    dao.is_agent_artifact = AsyncMock(return_value=False)
    workflows = WorkflowsService(workflows_dao=dao)
    workflows.fetch_workflow_variant = AsyncMock(
        return_value=SimpleNamespace(workflow_id=uuid4(), flags=None)
    )
    workflows._reject_static_variant_write = AsyncMock()
    workflows._reject_static_artifact_write = AsyncMock()
    return SimpleNamespace(
        workflows=workflows,
        evaluators=EvaluatorsService(workflows_service=workflows),
        applications=ApplicationsService(workflows_service=workflows),
    )


def _commit(services, kind, data):
    ids = {"slug": "r", "data": data}
    scope = {"project_id": uuid4(), "user_id": uuid4()}
    if kind == "evaluator":
        return services.evaluators.commit_evaluator_revision(
            **scope,
            evaluator_revision_commit=EvaluatorRevisionCommit(
                evaluator_id=uuid4(), evaluator_variant_id=uuid4(), **ids
            ),
        )
    if kind == "application":
        return services.applications.commit_application_revision(
            **scope,
            application_revision_commit=ApplicationRevisionCommit(
                application_id=uuid4(), application_variant_id=uuid4(), **ids
            ),
        )
    return services.workflows.commit_workflow_revision(
        **scope,
        workflow_revision_commit=WorkflowRevisionCommit(
            workflow_id=uuid4(), workflow_variant_id=uuid4(), **ids
        ),
    )


KINDS = ["workflow", "application", "evaluator"]


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("uri", URIS)
async def test_a_commit_with_an_embed_in_the_uri_is_refused(services, kind, uri):
    with pytest.raises(EmbedInWorkflowUriError):
        await _commit(services, kind, {"uri": uri, "parameters": OWN})


@pytest.mark.parametrize("kind", KINDS)
async def test_a_commit_with_a_plain_uri_is_stored(services, kind):
    with pytest.raises(_Stored):
        await _commit(services, kind, {"uri": "agenta:builtin:match:v0"})


@pytest.mark.parametrize("change", ["create", "edit"])
@pytest.mark.parametrize("kind", KINDS)
async def test_the_simple_routes_refuse_it_before_a_write(services, kind, change):
    simple = {
        "workflow": lambda: SimpleWorkflowsService(
            workflows_service=services.workflows
        ),
        "application": lambda: SimpleApplicationsService(
            applications_service=services.applications
        ),
        "evaluator": lambda: SimpleEvaluatorsService(
            evaluators_service=services.evaluators
        ),
    }[kind]()
    model = {
        ("workflow", "create"): SimpleWorkflowCreate,
        ("workflow", "edit"): SimpleWorkflowEdit,
        ("application", "create"): SimpleApplicationCreate,
        ("application", "edit"): SimpleApplicationEdit,
        ("evaluator", "create"): SimpleEvaluatorCreate,
        ("evaluator", "edit"): SimpleEvaluatorEdit,
    }[(kind, change)]
    own = {"slug": "s"} if change == "create" else {"id": uuid4()}
    with pytest.raises(EmbedInWorkflowUriError):
        await getattr(simple, change)(
            project_id=uuid4(),
            user_id=uuid4(),
            **{f"simple_{kind}_{change}": model(**own, data={"uri": SNIPPETS})},
        )


async def test_the_refusal_is_a_422():
    @handle_workflow_exceptions()
    async def _save():
        raise EmbedInWorkflowUriError()

    with pytest.raises(HTTPException) as refused:
        await _save()
    assert refused.value.status_code == 422
    assert refused.value.detail["code"] == "embed_in_workflow_uri"


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("uri", URIS)
async def test_a_stored_embed_in_the_uri_is_never_resolved(
    services, monkeypatch, kind, uri
):
    """A revision from before the refusal can hold one. Its parameters still resolve."""
    monkeypatch.setattr(
        embeds_module, "embedded_agent_visible", AsyncMock(return_value=True)
    )
    source = WorkflowRevision(
        id=uuid4(),
        slug="src",
        workflow_id=uuid4(),
        data=WorkflowRevisionData(
            uri="agenta:builtin:match:v0", parameters={"u": "agenta", "k": "agent"}
        ),
    )
    embeds = EmbedsService(
        workflows_service=SimpleNamespace(
            static_catalog=None, fetch_workflow_revision=AsyncMock(return_value=source)
        )
    )
    data = {
        "uri": uri,
        "parameters": {"value": "@{{workflow.slug=src, path=k}}"},
    }
    service = getattr(services, f"{kind}s")
    service.embeds_service = embeds
    model = {
        "workflow": WorkflowRevision,
        "application": ApplicationRevision,
        "evaluator": EvaluatorRevision,
    }[kind]
    setattr(
        service,
        f"fetch_{kind}_revision",
        AsyncMock(return_value=model(id=uuid4(), slug="e", version="1", data=data)),
    )
    revision, _ = await getattr(service, f"resolve_{kind}_revision")(
        project_id=uuid4(), **{f"{kind}_revision_ref": Reference(id=uuid4())}
    )
    assert revision.data.uri == uri
    assert revision.data.parameters == {"value": "agent"}
