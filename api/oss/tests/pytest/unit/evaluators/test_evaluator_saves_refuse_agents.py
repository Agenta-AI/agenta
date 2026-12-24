"""The evaluator routes ask for `edit_evaluators`, so they save evaluators only: no agent
URI, and nothing on an agent's artifact, variant or revision."""

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI, Request

from oss.src.apis.fastapi.evaluators import router as evaluators_router
from oss.src.core.evaluators.service import EvaluatorsService, SimpleEvaluatorsService
from oss.src.core.workflows.dtos import (
    Workflow,
    WorkflowRevision,
    WorkflowRevisionData,
    WorkflowVariant,
)
from oss.src.core.workflows.service import WorkflowsService
from oss.src.core.workflows.types import AgentNotAnEvaluatorError

AGENT_URI_FORMS = [
    "agent",
    "builtin:agent",
    "agenta:builtin:agent",
    "agenta:builtin:agent:v0",
]
EVALUATOR_URI = "agenta:builtin:auto_exact_match:v0"
AGENT, EVALUATOR = uuid4(), uuid4()
AGENT_VARIANT, EVALUATOR_VARIANT = uuid4(), uuid4()
AGENT_REVISION, EVALUATOR_REVISION = uuid4(), uuid4()


class _Saved(Exception):
    """A write reached the storage."""


@pytest.fixture
def services():
    workflows = WorkflowsService(workflows_dao=AsyncMock())

    async def _is_agent(*, artifact_id, **_kwargs):
        return artifact_id == AGENT

    def _owner(reference):
        return AGENT if reference.id in (AGENT_VARIANT, AGENT_REVISION) else EVALUATOR

    async def _artifact(*, workflow_ref, **_kwargs):
        return Workflow(id=workflow_ref.id, slug="w")

    async def _variant(*, workflow_variant_ref, **_kwargs):
        return WorkflowVariant(
            id=workflow_variant_ref.id,
            slug="v",
            workflow_id=_owner(workflow_variant_ref),
        )

    async def _revision(*, workflow_revision_ref=None, **_kwargs):
        if workflow_revision_ref is None:
            return None
        return WorkflowRevision(
            id=workflow_revision_ref.id,
            slug="r",
            workflow_id=_owner(workflow_revision_ref),
        )

    workflows.is_agent_artifact = _is_agent
    workflows.fetch_workflow = _artifact
    workflows.fetch_workflow_variant = _variant
    workflows.fetch_workflow_revision = _revision
    for write in (
        "create_workflow",
        "edit_workflow",
        "create_workflow_variant",
        "edit_workflow_variant",
        "fork_workflow_variant",
        "create_workflow_revision",
        "edit_workflow_revision",
    ):
        setattr(workflows, write, AsyncMock(side_effect=_Saved))
    workflows._build_revision_commit = lambda **_kwargs: (_ for _ in ()).throw(_Saved())
    evaluators = EvaluatorsService(workflows_service=workflows)
    simple = SimpleEvaluatorsService(evaluators_service=evaluators)
    simple.fetch = AsyncMock(return_value=SimpleNamespace(name="e"))
    return workflows, evaluators, simple


@pytest.fixture
def client(services, monkeypatch):
    _, evaluators, simple = services
    monkeypatch.setattr(
        evaluators_router, "check_action_access", AsyncMock(return_value=True)
    )
    monkeypatch.setattr(evaluators_router, "allow_agent", AsyncMock(return_value=True))
    app = FastAPI()

    @app.middleware("http")
    async def _scope(request: Request, call_next):
        request.state.project_id = str(uuid4())
        request.state.user_id = str(uuid4())
        return await call_next(request)

    app.include_router(
        evaluators_router.EvaluatorsRouter(
            evaluators_service=evaluators, environments_service=AsyncMock()
        ).router
    )
    app.include_router(
        evaluators_router.SimpleEvaluatorsRouter(
            simple_evaluators_service=simple
        ).router,
        prefix="/simple",
    )
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    )


def _commit(**fields):
    return {
        "evaluator_revision": {
            "slug": "r",
            "evaluator_id": str(EVALUATOR),
            "evaluator_variant_id": str(EVALUATOR_VARIANT),
            **fields,
        }
    }


@pytest.mark.parametrize("uri", AGENT_URI_FORMS)
async def test_a_commit_with_the_agent_uri_is_refused(client, uri):
    response = await client.post(
        "/revisions/commit", json=_commit(data={"uri": uri, "parameters": {}})
    )
    assert response.status_code == 422, response.text
    assert AgentNotAnEvaluatorError().message in response.text


@pytest.mark.parametrize("uri", AGENT_URI_FORMS)
async def test_a_delta_that_makes_an_agent_is_refused(services, uri):
    workflows, evaluators, _ = services
    from oss.src.core.evaluators.dtos import EvaluatorRevisionCommit

    commit = EvaluatorRevisionCommit(
        **_commit(delta={"set": {"uri": uri}})["evaluator_revision"]
    )

    async def _resolve(*, workflow_revision_commit, **_kwargs):
        return SimpleNamespace(
            commit=workflow_revision_commit.model_copy(
                update={"data": WorkflowRevisionData(uri=uri), "delta": None}
            )
        )

    workflows._resolve_revision_delta = _resolve
    with pytest.raises(AgentNotAnEvaluatorError):
        await evaluators.commit_evaluator_revision(
            project_id=uuid4(), user_id=uuid4(), evaluator_revision_commit=commit
        )


# Each request names an agent, some behind the id of an evaluator.
ON_AN_AGENT = {
    "commit, artifact": (
        "post",
        "/revisions/commit",
        _commit(evaluator_id=str(AGENT), data={"uri": EVALUATOR_URI}),
    ),
    "commit, variant": (
        "post",
        "/revisions/commit",
        _commit(evaluator_variant_id=str(AGENT_VARIANT), data={"uri": EVALUATOR_URI}),
    ),
    "edit revision": (
        "put",
        f"/revisions/{AGENT_REVISION}",
        {"evaluator_revision": {"id": str(AGENT_REVISION), "name": "n"}},
    ),
    "create variant": (
        "post",
        "/variants/",
        {"evaluator_variant": {"slug": "v", "evaluator_id": str(AGENT)}},
    ),
    "edit variant": (
        "put",
        f"/variants/{AGENT_VARIANT}",
        {"evaluator_variant": {"id": str(AGENT_VARIANT), "name": "n"}},
    ),
    "edit evaluator": (
        "put",
        f"/{AGENT}",
        {"evaluator": {"id": str(AGENT), "description": "d"}},
    ),
}


@pytest.mark.parametrize("name", ON_AN_AGENT)
async def test_a_save_on_an_agent_is_refused(client, name):
    method, path, body = ON_AN_AGENT[name]
    response = await client.request(method, path, json=body)
    assert response.status_code == 422, response.text
    assert AgentNotAnEvaluatorError().message in response.text


@pytest.mark.parametrize("name", ON_AN_AGENT)
async def test_the_same_save_on_an_evaluator_reaches_the_storage(client, name):
    import json

    method, path, body = ON_AN_AGENT[name]
    text = json.dumps([path, body])
    for agent, evaluator in (
        (AGENT, EVALUATOR),
        (AGENT_VARIANT, EVALUATOR_VARIANT),
        (AGENT_REVISION, EVALUATOR_REVISION),
    ):
        text = text.replace(str(agent), str(evaluator))
    path, body = json.loads(text)
    try:
        response = await client.request(method, path, json=body)
    except _Saved:
        return
    # The route answers an unexpected error without its text.
    assert response.status_code != 422, response.text


async def test_a_fork_of_an_agent_is_refused(services):
    from oss.src.core.evaluators.dtos import EvaluatorVariantFork
    from oss.src.core.shared.dtos import Reference

    _, evaluators, _ = services
    for variant, revision in (
        (AGENT_VARIANT, None),
        (EVALUATOR_VARIANT, AGENT_REVISION),
    ):
        with pytest.raises(AgentNotAnEvaluatorError):
            await evaluators.fork_evaluator_variant(
                project_id=uuid4(),
                user_id=uuid4(),
                evaluator_variant_fork=EvaluatorVariantFork(slug="f"),
                evaluator_variant_ref=Reference(id=variant),
                evaluator_revision_ref=Reference(id=revision) if revision else None,
            )


@pytest.mark.parametrize("uri", AGENT_URI_FORMS)
async def test_the_simple_routes_refuse_the_agent_uri_before_a_write(client, uri):
    evaluator = {"slug": "e", "data": {"uri": uri, "parameters": {}}}
    created = await client.post("/simple/", json={"evaluator": evaluator})
    edited = await client.put(
        f"/simple/{EVALUATOR}",
        json={"evaluator": {"id": str(EVALUATOR), **evaluator}},
    )
    assert (created.status_code, edited.status_code) == (422, 422)
