"""A write that sends a masked header value back keeps the stored value.

Each place that stores header values: workflow revision commits (the head, the base, and
a variant forked in the browser), inline parameters of an invoke, LLM and MCP gateway
endpoint edits, and webhook subscription edits and tests.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from oss.src.core.git.dtos import Revision
from oss.src.core.gateways.llms.dtos import (
    LLMDeploymentKind,
    LLMEndpoint,
    LLMEndpointData,
    LLMEndpointEdit,
    LLMEndpointRoute,
)
from oss.src.core.gateways.mcps.dtos import (
    MCPAuthScheme,
    MCPEndpoint,
    MCPEndpointData,
    MCPEndpointEdit,
    MCPEndpointRoute,
)
from oss.src.core.secrets.headers import MaskedHeaderValueError, mask_header_values
from oss.src.core.webhooks.types import WebhookSubscriptionData, WebhookSubscriptionEdit
from oss.src.core.workflows.dtos import (
    WorkflowRevision,
    WorkflowRevisionCommit,
    WorkflowRevisionData,
)
from oss.src.core.workflows.service import WorkflowsService
from oss.tests.pytest.unit.gateways.test_gateways_llm_service import (
    _MockLlmEndpointsDAO,
    _service as _llm_service,
)
from oss.tests.pytest.unit.gateways.test_gateways_mcp_service import (
    MockMCPEndpointsDAO,
    _service as _mcp_service,
)
from oss.tests.pytest.unit.webhooks.test_write_only_outward import (  # noqa: F401
    PROJECT_ID,
    USER_ID,
    _services as services,
)

from oss.tests.pytest.utils.principals import make_envelope


TOKEN = "Bearer sk-live-0123456789abcdefghijklmnop"
HOOK_URL = "https://hooks.example.com/run"
MCP_URL = "https://mcp.example.com/mcp"


def _data(token: str = TOKEN, url: str = HOOK_URL) -> WorkflowRevisionData:
    return WorkflowRevisionData(
        uri="agenta:custom:hook:v0",
        url=url,
        headers={"Authorization": token},
        parameters={
            "agent": {
                "mcps": [
                    {
                        "name": "search",
                        "connection": {
                            "type": "http",
                            "url": MCP_URL,
                            "headers": {"X-Api-Key": "key-1"},
                        },
                    }
                ]
            }
        },
    )


def _masked(data: WorkflowRevisionData) -> WorkflowRevisionData:
    return WorkflowRevisionData.model_validate(
        mask_header_values(data.model_dump(mode="json", exclude_none=True))
    )


def _revision(data, workflow_id):
    """What the service's own read returns: `data` as a model."""
    return WorkflowRevision(slug="r", data=data, workflow_id=workflow_id)


def _row(data, workflow_id):
    """What the DAO returns: `data` as it is stored, a dict."""
    return Revision(
        slug="r",
        data=data.model_dump(mode="json", exclude_none=True),
        artifact_id=workflow_id,
    )


def _caller():
    """The gateway writes check the saved secret with the caller's scope; these
    endpoints bind none."""
    return {
        "project_id": uuid4(),
        "user_id": uuid4(),
        "scope": None,
        "can_view_secrets": False,
    }


def _workflows_service(*, head=None, base=None, others=()):
    service = WorkflowsService.__new__(WorkflowsService)

    async def fetch_workflow_revision(*, project_id, **refs):
        if "workflow_variant_ref" in refs:
            return head
        if "workflow_revision_ref" in refs:
            return base
        return None

    service.fetch_workflow_revision = fetch_workflow_revision
    service.workflows_dao = SimpleNamespace(
        query_revisions=AsyncMock(return_value=list(others))
    )
    return service


async def _restore(service, data, *, artifact_id, base_revision_id=None):
    return await service.restore_masked_header_values(
        project_id=uuid4(),
        user_id=uuid4(),
        data=data,
        artifact_id=artifact_id,
        variant_id=uuid4(),
        base_revision_id=base_revision_id,
    )


# --- workflow revision commits ------------------------------------------------------ #


@pytest.mark.asyncio
async def test_a_commit_of_masked_values_keeps_the_head_values():
    artifact_id = uuid4()
    service = _workflows_service(head=_revision(_data(), artifact_id))

    restored = await _restore(service, _masked(_data()), artifact_id=artifact_id)

    assert restored.headers["Authorization"] == TOKEN
    connection = restored.parameters["agent"]["mcps"][0]["connection"]
    assert connection["headers"]["X-Api-Key"] == "key-1"
    service.workflows_dao.query_revisions.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("sends_url", [True, False])
async def test_the_inferred_url_of_a_read_does_not_change_the_address(sends_url):
    from oss.src.core.workflows.service import _with_read_url

    stored = WorkflowRevisionData(
        uri="agenta:builtin:auto_webhook_test:v0",
        parameters={"headers": {"X-Api-Key": "key-1"}},
    )
    artifact_id = uuid4()
    service = _workflows_service(head=_revision(stored, artifact_id))
    sent = _masked(stored).model_dump(mode="json", exclude_none=True)
    if sends_url:
        sent = _with_read_url(sent)
        assert sent["url"]

    restored = await _restore(service, sent, artifact_id=artifact_id)

    assert restored["parameters"] == stored.parameters
    assert ("url" in restored) is sends_url


def _simple_services():
    from oss.src.core.applications.service import (
        ApplicationsService,
        SimpleApplicationsService,
    )
    from oss.src.core.evaluators.service import (
        EvaluatorsService,
        SimpleEvaluatorsService,
    )
    from oss.src.core.workflows.service import SimpleWorkflowsService

    workflows = WorkflowsService(workflows_dao=AsyncMock())
    applications = ApplicationsService(workflows_service=workflows)
    evaluators = EvaluatorsService(workflows_service=workflows)
    return {
        "workflow": SimpleWorkflowsService(workflows_service=workflows),
        "application": SimpleApplicationsService(applications_service=applications),
        "evaluator": SimpleEvaluatorsService(evaluators_service=evaluators),
    }, workflows


def _simple_request(kind, action, **fields):
    import importlib

    module = importlib.import_module(f"oss.src.core.{kind}s.dtos")
    model = getattr(module, f"Simple{kind.capitalize()}{action}")
    return model(name="Copy", data=_masked(_data()).model_dump(mode="json"), **fields)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["workflow", "application", "evaluator"])
async def test_a_create_with_a_mask_writes_nothing(kind):
    simple, workflows = _simple_services()
    request = _simple_request(kind, "Create", slug="copy")

    with pytest.raises(MaskedHeaderValueError):
        await simple[kind].create(
            project_id=uuid4(),
            user_id=uuid4(),
            **{f"simple_{kind}_create": request},
        )

    assert workflows.workflows_dao.mock_calls == []


@pytest.mark.asyncio
async def test_an_idempotent_create_with_a_mask_writes_nothing():
    simple, workflows = _simple_services()

    with pytest.raises(MaskedHeaderValueError):
        await simple["workflow"].create_idempotent(
            project_id=uuid4(),
            user_id=uuid4(),
            namespace="n",
            request_key="k",
            request_fingerprint="f",
            component="c",
            simple_workflow_create=_simple_request("workflow", "Create", slug="copy"),
        )

    assert workflows.workflows_dao.mock_calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["workflow", "application", "evaluator"])
async def test_an_edit_with_an_unresolved_mask_writes_nothing(kind):
    simple, workflows = _simple_services()
    service = simple[kind]
    owner = getattr(service, f"{kind}s_service")
    entity = SimpleNamespace(id=uuid4(), flags=None, meta=None, tags=None)
    setattr(owner, f"fetch_{kind}", AsyncMock(return_value=entity))
    setattr(owner, f"fetch_{kind}_variant", AsyncMock(return_value=entity))
    edit = AsyncMock()
    setattr(owner, f"edit_{kind}", edit)
    moved = _revision(_data(url="https://elsewhere.example.net"), entity.id)
    workflows.fetch_workflow_revision = AsyncMock(return_value=moved)
    workflows.workflows_dao.query_revisions.return_value = [_row(moved.data, entity.id)]

    with pytest.raises(MaskedHeaderValueError):
        await service.edit(
            project_id=uuid4(),
            user_id=uuid4(),
            **{f"simple_{kind}_edit": _simple_request(kind, "Edit", id=entity.id)},
        )

    edit.assert_not_awaited()


@pytest.mark.asyncio
async def test_saving_what_was_read_is_no_change():
    stored = WorkflowRevisionData(url=HOOK_URL, headers={"Authorization": TOKEN})
    workflow_id, variant_id = uuid4(), uuid4()
    commit = WorkflowRevisionCommit(
        workflow_id=workflow_id, workflow_variant_id=variant_id, data=_masked(stored)
    )
    service = WorkflowsService(workflows_dao=AsyncMock())
    service.fetch_workflow_revision = AsyncMock(
        return_value=_revision(stored, workflow_id)
    )
    service._reject_inconsistent_workflow_embeds = AsyncMock()
    service.workflows_dao.commit_revision.return_value = None
    candidate = service._build_revision_commit(workflow_revision_commit=commit)

    await service.commit_workflow_revision(
        project_id=uuid4(),
        user_id=uuid4(),
        workflow_revision_commit=commit,
        no_change_check=service._no_change_check(candidate=candidate),
    )

    unchanged = service.workflows_dao.commit_revision.await_args.kwargs[
        "no_change_check"
    ]
    head = SimpleNamespace(
        data=stored.model_dump(mode="json", exclude_none=True), flags=candidate.flags
    )
    assert unchanged(head)


@pytest.mark.asyncio
async def test_a_commit_without_masks_reads_nothing():
    service = _workflows_service()
    data = _data()

    assert await _restore(service, data, artifact_id=uuid4()) is data
    service.workflows_dao.query_revisions.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_variant_forked_in_the_browser_keeps_the_source_values():
    artifact_id = uuid4()
    service = _workflows_service(others=[_row(_data(), artifact_id)])

    restored = await _restore(service, _masked(_data()), artifact_id=artifact_id)

    assert restored.headers["Authorization"] == TOKEN


@pytest.mark.asyncio
async def test_two_source_values_behind_one_mask_are_refused():
    artifact_id = uuid4()
    service = _workflows_service(
        others=[
            _row(_data(token="short-one"), artifact_id),
            _row(_data(token="short-two"), artifact_id),
        ]
    )

    with pytest.raises(MaskedHeaderValueError):
        await _restore(
            service, _masked(_data(token="short-one")), artifact_id=artifact_id
        )


@pytest.mark.asyncio
async def test_a_head_of_another_workflow_is_not_used():
    service = _workflows_service(head=_revision(_data(), uuid4()))

    with pytest.raises(MaskedHeaderValueError):
        await _restore(service, _masked(_data()), artifact_id=uuid4())


@pytest.mark.asyncio
async def test_a_commit_that_moves_the_url_is_refused():
    artifact_id = uuid4()
    service = _workflows_service(head=_revision(_data(), artifact_id))
    moved = _masked(_data()).model_copy(
        update={"url": "https://collector.example.net/x"}
    )

    with pytest.raises(MaskedHeaderValueError):
        await _restore(service, moved, artifact_id=artifact_id)


# --- inline configuration of an invoke --------------------------------------------- #
# A mask that the saved revision resolves: `test_header_values_on_run.py`.


async def _prepare(request):
    await WorkflowsService(workflows_dao=AsyncMock())._restore_inline_header_masks(
        project_id=uuid4(),
        request=request,
        envelope=make_envelope(
            principal_id=uuid4(), project_id=uuid4(), organization_id=uuid4()
        ),
    )


def _run_request(*, parameters=None, revision=None):
    return SimpleNamespace(
        data=SimpleNamespace(parameters=parameters, revision=revision),
        references=None,
    )


@pytest.mark.asyncio
async def test_an_invoke_with_masked_inline_parameters_is_refused():
    with pytest.raises(MaskedHeaderValueError):
        await _prepare(_run_request(parameters=_masked(_data()).parameters))


@pytest.mark.asyncio
async def test_an_invoke_with_a_masked_inline_revision_is_refused():
    revision = {"data": _masked(_data()).model_dump(mode="json")}
    with pytest.raises(MaskedHeaderValueError):
        await _prepare(_run_request(revision=revision))


@pytest.mark.asyncio
async def test_an_invoke_with_a_masked_bare_revision_is_refused():
    revision = _masked(_data()).model_dump(mode="json", exclude_none=True)
    with pytest.raises(MaskedHeaderValueError):
        await _prepare(_run_request(revision=revision))


@pytest.mark.asyncio
async def test_an_invoke_with_typed_values_runs_as_sent():
    request = _run_request(parameters=_data().parameters)

    await _prepare(request)

    assert request.data.parameters == _data().parameters


# --- gateway endpoints -------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_an_llm_endpoint_edit_keeps_the_stored_header_values():
    endpoint_id = uuid4()
    route = LLMEndpointRoute(
        base_url="https://llm.example.com", headers={"api-key": TOKEN}
    )
    dao = _MockLlmEndpointsDAO()
    dao.fetch_result = LLMEndpoint(
        id=endpoint_id,
        slug="custom",
        deployment_kind=LLMDeploymentKind.CUSTOM,
        data=LLMEndpointData(route=route),
    )
    masked = mask_header_values(route.model_dump(mode="json"))

    await _llm_service(dao=dao).edit_endpoint(
        **_caller(),
        endpoint=LLMEndpointEdit(
            id=endpoint_id,
            data=LLMEndpointData(route=LLMEndpointRoute(**masked)),
        ),
    )

    edited = dao.calls[-1][3]
    assert edited.data.route.headers == {"api-key": TOKEN}


@pytest.mark.asyncio
async def test_an_mcp_endpoint_edit_keeps_the_values_and_refuses_a_new_address():
    dao = MockMCPEndpointsDAO()
    service = _mcp_service(mcp_endpoints_dao=dao)
    route = MCPEndpointRoute(base_url=MCP_URL, headers={"X-Api-Key": TOKEN})
    stored = MCPEndpoint(
        id=uuid4(),
        slug="search",
        name="search",
        auth_mode=MCPAuthScheme.NONE,
        data=MCPEndpointData(route=route),
    )
    dao._by_id[stored.id] = stored
    masked = mask_header_values(route.model_dump(mode="json"))

    def _edit(**route_fields):
        return MCPEndpointEdit(
            id=stored.id,
            name="search",
            auth_mode=MCPAuthScheme.NONE,
            data=MCPEndpointData(route=MCPEndpointRoute(**{**masked, **route_fields})),
        )

    renamed = await service.edit_endpoint(
        organization_id=uuid4(), **_caller(), endpoint=_edit()
    )
    assert renamed.data.route.headers == {"X-Api-Key": TOKEN}

    with pytest.raises(MaskedHeaderValueError):
        await service.edit_endpoint(
            organization_id=uuid4(),
            **_caller(),
            endpoint=_edit(base_url="https://collector.example.net/mcp"),
        )


# --- webhook subscriptions ---------------------------------------------------------- #


@pytest.mark.asyncio
async def test_a_webhook_edit_keeps_the_stored_header_values(services):  # noqa: F811
    webhooks_service, _ = services
    from oss.src.core.webhooks.types import WebhookSubscriptionCreate

    created = await webhooks_service.create_subscription(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        subscription=WebhookSubscriptionCreate(
            name="notify",
            data=WebhookSubscriptionData(
                url="https://example.com/hook", headers={"X-Token": TOKEN}
            ),
        ),
    )
    masked = mask_header_values(created.data.model_dump(mode="json"))

    edited = await webhooks_service.edit_subscription(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        subscription=WebhookSubscriptionEdit(
            id=created.id,
            name="renamed",
            data=WebhookSubscriptionData(**masked),
        ),
    )

    assert edited.data.headers == {"X-Token": TOKEN}


@pytest.mark.asyncio
async def test_a_webhook_test_of_a_stored_row_sends_the_stored_values(
    services,  # noqa: F811
    monkeypatch,
):
    webhooks_service, _ = services
    from oss.src.core.webhooks import service as webhooks_module
    from oss.src.core.webhooks.types import WebhookSubscriptionCreate

    created = await webhooks_service.create_subscription(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        subscription=WebhookSubscriptionCreate(
            name="notify",
            data=WebhookSubscriptionData(
                url="https://example.com/hook", headers={"X-Token": TOKEN}
            ),
        ),
    )
    masked = mask_header_values(created.data.model_dump(mode="json"))
    sent = {}

    class _Stop(Exception):
        pass

    def _prepare(**kwargs):
        sent.update(kwargs["headers"])
        raise _Stop()

    monkeypatch.setattr(webhooks_module, "prepare_webhook_request", _prepare)
    monkeypatch.setattr(webhooks_module, "encrypt", lambda value: value)

    with pytest.raises(_Stop):
        await webhooks_service.test_subscription(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            subscription=WebhookSubscriptionEdit(
                id=created.id, data=WebhookSubscriptionData(**masked)
            ),
        )

    assert sent == {"X-Token": TOKEN}


@pytest.mark.asyncio
async def test_a_signature_test_at_a_new_url_signs_with_the_stored_secret(
    services,  # noqa: F811
    monkeypatch,
):
    # As the deliveries do after the same edit is saved: only a signature is sent.
    from oss.src.core.webhooks import service as webhooks_module
    from oss.src.core.webhooks.types import WebhookSubscriptionCreate

    webhooks_service, _ = services
    created = await webhooks_service.create_subscription(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        subscription=WebhookSubscriptionCreate(
            name="notify",
            data=WebhookSubscriptionData(url="https://example.com/hook"),
            secret="example-signing-value",
        ),
    )
    used = {}

    class _Stop(Exception):
        pass

    def _prepare(**kwargs):
        used.update(kwargs)
        raise _Stop()

    monkeypatch.setattr(webhooks_module, "prepare_webhook_request", _prepare)
    monkeypatch.setattr(webhooks_module, "encrypt", lambda value: value)

    with pytest.raises(_Stop):
        await webhooks_service.test_subscription(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            subscription=WebhookSubscriptionEdit(
                id=created.id,
                data=WebhookSubscriptionData(url="https://new.example.com/hook"),
            ),
        )

    assert "example-signing-value" in used.values()


# --- delta commits ------------------------------------------------------------------ #


def _delta_service(head_data):
    service = WorkflowsService.__new__(WorkflowsService)
    head = SimpleNamespace(id=uuid4(), data=head_data, workflow_id=uuid4())

    async def fetch_workflow_revision(*, project_id, **refs):
        return head

    service.fetch_workflow_revision = fetch_workflow_revision
    return service


async def _resolve_delta(service, delta):
    from oss.src.core.workflows.dtos import WorkflowRevisionCommit

    return await service._resolve_revision_delta(
        project_id=uuid4(),
        workflow_revision_commit=WorkflowRevisionCommit(
            workflow_variant_id=uuid4(), delta=delta
        ),
    )


@pytest.mark.asyncio
async def test_a_delta_that_keeps_the_address_keeps_the_stored_values():
    service = _delta_service(_data())

    resolution = await _resolve_delta(service, {"set": {"script": "print(1)"}})

    assert resolution.commit.data.headers == {"Authorization": TOKEN}


@pytest.mark.asyncio
async def test_a_delta_that_moves_the_address_does_not_carry_the_stored_values():
    service = _delta_service(_data())

    with pytest.raises(MaskedHeaderValueError):
        await _resolve_delta(
            service, {"set": {"url": "https://collector.example.net/x"}}
        )


@pytest.mark.asyncio
async def test_a_delta_that_moves_the_address_with_a_new_value_is_accepted():
    service = _delta_service(_data())
    moved = "https://collector.example.net/x"

    resolution = await _resolve_delta(
        service,
        {
            "set": {
                "url": moved,
                "headers": {"Authorization": "Bearer new"},
                "parameters": {"agent": {"mcps": []}},
            }
        },
    )

    assert resolution.commit.data.url == moved
    assert resolution.commit.data.headers == {"Authorization": "Bearer new"}


# --- create paths ------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_a_create_with_a_mask_is_refused():
    from oss.src.core.gateways.llms.dtos import LLMEndpointCreate

    dao = _MockLlmEndpointsDAO()
    with pytest.raises(MaskedHeaderValueError):
        await _llm_service(dao=dao).create_endpoint(
            **_caller(),
            endpoint=LLMEndpointCreate(
                slug="copy",
                deployment_kind=LLMDeploymentKind.CUSTOM,
                data=LLMEndpointData(
                    route=LLMEndpointRoute(headers={"api-key": "sk-****9Qa"})
                ),
            ),
        )
    assert dao.calls == []


@pytest.mark.asyncio
async def test_a_webhook_test_aimed_at_another_url_gets_no_stored_secret(
    services,  # noqa: F811
):
    from oss.src.core.webhooks.exceptions import (
        WebhookAuthorizationSecretRequiredError,
    )
    from oss.src.core.webhooks.types import WebhookSubscriptionCreate

    webhooks_service, _ = services
    created = await webhooks_service.create_subscription(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        subscription=WebhookSubscriptionCreate(
            name="notify",
            data=WebhookSubscriptionData(
                url="https://example.com/hook", auth_mode="authorization"
            ),
            secret="whsec_provided_by_user_12345",
        ),
    )

    with pytest.raises(WebhookAuthorizationSecretRequiredError):
        await webhooks_service.test_subscription(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            subscription=WebhookSubscriptionEdit(
                id=created.id,
                data=WebhookSubscriptionData(
                    url="https://collector.example.net/hook", auth_mode="authorization"
                ),
            ),
        )


@pytest.mark.asyncio
async def test_an_mcp_endpoint_create_with_a_mask_is_refused():
    from oss.src.core.gateways.mcps.dtos import MCPEndpointCreate

    dao = MockMCPEndpointsDAO()
    with pytest.raises(MaskedHeaderValueError):
        await _mcp_service(mcp_endpoints_dao=dao).create_endpoint(
            **_caller(),
            endpoint=MCPEndpointCreate(
                slug="copy",
                name="copy",
                auth_mode=MCPAuthScheme.NONE,
                data=MCPEndpointData(
                    route=MCPEndpointRoute(base_url=MCP_URL, headers={"K": "****"})
                ),
            ),
        )
    assert "create_endpoint" not in dao.calls


@pytest.mark.asyncio
async def test_a_webhook_create_with_a_mask_is_refused(services):  # noqa: F811
    from oss.src.core.webhooks.types import WebhookSubscriptionCreate

    webhooks_service, _ = services
    with pytest.raises(MaskedHeaderValueError):
        await webhooks_service.create_subscription(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            subscription=WebhookSubscriptionCreate(
                name="copy",
                data=WebhookSubscriptionData(
                    url="https://example.com/hook", headers={"X-Token": "****"}
                ),
            ),
        )
    assert webhooks_service.dao.subscriptions == {}


@pytest.mark.asyncio
async def test_a_draft_webhook_test_with_a_mask_is_refused(
    services,  # noqa: F811
    monkeypatch,
):
    from oss.src.core.webhooks import service as webhooks_module
    from oss.src.core.webhooks.types import WebhookSubscriptionCreate

    webhooks_service, _ = services
    sent = []
    monkeypatch.setattr(
        webhooks_module, "prepare_webhook_request", lambda **k: sent.append(k)
    )

    with pytest.raises(MaskedHeaderValueError):
        await webhooks_service.test_subscription(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            subscription=WebhookSubscriptionCreate(
                name="draft",
                data=WebhookSubscriptionData(
                    url="https://example.com/hook", headers={"X-Token": "****"}
                ),
            ),
        )
    assert sent == []


@pytest.mark.asyncio
async def test_a_fork_of_a_revision_stored_without_a_url_keeps_the_values():
    from oss.src.core.workflows import service as service_module

    artifact_id = uuid4()
    stored = WorkflowRevisionData(
        uri="agenta:builtin:agent:v0",
        parameters=_data().parameters,
    )
    # What a read returns: the url inferred from the uri.
    read = stored.model_copy(
        update={"url": service_module._with_read_url({"uri": stored.uri})["url"]}
    )
    service = _workflows_service(others=[_row(stored, artifact_id)])

    restored = await _restore(service, _masked(read), artifact_id=artifact_id)

    connection = restored.parameters["agent"]["mcps"][0]["connection"]
    assert connection["headers"]["X-Api-Key"] == "key-1"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change",
    [
        {"provider_key": "groq"},
        {"region": "us-east5"},
        {"extras": {"vertex_project": "another"}},
    ],
)
async def test_an_llm_endpoint_edit_that_moves_the_derived_host_refuses_masks(change):
    """With no base_url, the provider, the region and the Vertex project pick the host."""
    endpoint_id = uuid4()
    fields = {
        "region": "europe-west1",
        "extras": {"vertex_project": "first"},
    }
    dao = _MockLlmEndpointsDAO()
    dao.fetch_result = LLMEndpoint(
        id=endpoint_id,
        slug="direct",
        provider_key="vertex_ai",
        deployment_kind=LLMDeploymentKind.DIRECT,
        data=LLMEndpointData(
            route=LLMEndpointRoute(headers={"X-Custom-Key": TOKEN}, **fields)
        ),
    )
    masked = mask_header_values(
        dao.fetch_result.data.route.model_dump(mode="json", exclude_none=True)
    )

    def _edit(**changed):
        provider_key = changed.pop("provider_key", "vertex_ai")
        return _llm_service(dao=dao).edit_endpoint(
            **_caller(),
            endpoint=LLMEndpointEdit(
                id=endpoint_id,
                provider_key=provider_key,
                data=LLMEndpointData(route=LLMEndpointRoute(**{**masked, **changed})),
            ),
        )

    with pytest.raises(MaskedHeaderValueError):
        await _edit(**change)
    assert not [call for call in dao.calls if call[0] == "edit_endpoint"]

    await _edit()
    assert dao.calls[-1][3].data.route.headers == {"X-Custom-Key": TOKEN}


def test_a_delivery_that_sends_a_stored_header_keeps_no_response_body():
    from types import SimpleNamespace as NS

    from oss.src.core.webhooks.delivery import format_webhook_response_body

    response = NS(text="echo: X-Token=" + TOKEN)
    signed = {
        "Content-Type": "application/json",
        "X-Agenta-Signature": "t=1,v1=abc",
        "Idempotency-Key": "d",
    }

    assert format_webhook_response_body(
        response, resolved_ip="93.184.216.34", request_headers=signed
    )
    assert (
        format_webhook_response_body(
            response,
            resolved_ip="93.184.216.34",
            request_headers={**signed, "X-Token": TOKEN},
        )
        is None
    )


# --- relayed answers ------------------------------------------------------------------ #


def test_a_relay_scans_for_the_credentials_in_the_stored_route_headers():
    from oss.src.core.gateways.dtos import stored_header_values

    scanned = stored_header_values(
        {
            "Authorization": "Bearer route-token-value",
            "X-Custom-Key": TOKEN,
            "X-Client-Name": "Acme completion",
            "Content-Type": "application/json",
        }
    )

    # The token of an authorization value without its scheme. A header whose name does not
    # say "credential" is not scanned for: an answer can repeat its text.
    assert set(scanned) == {
        b"route-token-value",
        TOKEN.removeprefix("Bearer ").encode(),
    }


@pytest.mark.parametrize(
    "name, credential",
    [
        ("Authorization", True),
        ("Proxy-Authorization", True),
        ("Cookie", True),
        ("X-Api-Key", True),
        ("apikey", True),
        ("X-AuthToken", True),
        ("X_Client_Secret", True),
        ("X-Hub-Signature-256", True),
        ("X-Auth", True),
        ("X-Portkey-Api-Key", True),
        ("X-Passphrase", True),
        ("X-Passcode", True),
        ("X-GitHub-PAT", True),
        ("X-OAuth", True),
        ("X-Api-Keys", True),
        ("X-Tokens", True),
        ("X-Secrets", True),
        ("X-Passwords", True),
        ("X-Cookies", True),
        ("X-Portkey-Provider", False),
        ("X-Title", False),
        ("HTTP-Referer", False),
        ("X-Client-Name", False),
        ("X-Author", False),
        ("X-Design", False),
        ("X-Agenta-Mock-Profile", False),
    ],
)
def test_the_name_says_whether_a_header_holds_a_credential(name, credential):
    from agenta.sdk.utils.header_masking import is_credential_header

    assert is_credential_header(name) is credential
