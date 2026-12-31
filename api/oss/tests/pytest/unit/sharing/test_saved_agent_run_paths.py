"""Every way the platform starts a saved agent, for a principal who may run the agent and
may not read or edit it: the run executes the saved configuration.

Real here: the sharing rules, the admission, the invoke prelude, the signed credential,
the permission check route, the retrieve route, the bytes on the wire, and the SDK's
resolver as the service. Faked: the storage and the agent handler.
"""

import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import httpx
import pytest
from agenta.sdk.contexts.routing import RoutingContext, routing_context_manager
from agenta.sdk.contexts.running import RunningContext, running_context_manager
from agenta.sdk.contexts.tracing import TracingContext, tracing_context_manager
from agenta.sdk.engines.running.errors import (
    AgentConfigurationPermissionV0Error,
    ErrorStatus,
    PermissionCheckUnavailableV0Error,
)
from agenta.sdk.middlewares.routing import auth as service_auth
from agenta.sdk.middlewares.running import resolver
from agenta.sdk.models.workflows import WorkflowInvokeRequest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

import oss.src.core.access.service as access_module
from oss.src.apis.fastapi.access import router as access_router
from oss.src.apis.fastapi.workflows import router as workflows_router
from oss.src.core.access.context import (
    get_request_access,
    reset_request_access,
    set_request_access,
)
from oss.src.core.access.dtos import (
    Decision,
    DecisionReason,
    PrincipalKind,
    PrincipalRecord,
    PrincipalRef,
)
from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.types import AccessDenied
from oss.src.core.embeds.exceptions import EmbedError
from oss.src.core.embeds.service import EmbedsService, embedded_agent_visible
from oss.src.core.evaluations.runtime.adapters import APIWorkflowRunner
from oss.src.core.git.utils import build_retrieval_info
from oss.src.core.sessions.commands import delivery
from oss.src.core.sharing import service as sharing_module
from oss.src.core.sharing.admission import CHILD_RUN_BOUNDARY, RunAdmission
from oss.src.core.sharing.dtos import AccessPolicy, Visibility
from oss.src.core.shared.dtos import Reference
from oss.src.core.tools import platform_handlers
from oss.src.core.triggers.utils import with_confirmed_revision
from oss.src.core.workflows import service as workflows
from oss.src.core.workflows.dtos import (
    WorkflowRevision,
    WorkflowRevisionData,
    WorkflowRevisionFlags,
    WorkflowServiceRequest,
)
from oss.src.core.workflows.types import WorkflowDetachedStartFailed
from oss.src.middlewares import auth
from oss.src.tasks.asyncio.channels.inbox import InboxDispatcher
from oss.src.tasks.asyncio.sessions import interactions_dispatcher as approvals
from oss.src.tasks.asyncio.triggers.dispatcher import TriggersDispatcher
from oss.src.utils.context import reset_auth_context, set_auth_context
from oss.src.utils.env import env
from oss.tests.pytest.unit.evaluations.test_code_evaluator_by_reference import (
    _evaluator_execution_request,
)
from oss.tests.pytest.unit.sessions.test_interactions_dispatcher import (
    _make_interaction,
)
from oss.tests.pytest.unit.sharing.test_route_checks import world  # noqa: F401
from oss.tests.pytest.unit.tools.test_platform_handlers import FakeTracingService
from oss.tests.pytest.unit.triggers.test_triggers_dispatcher import (
    _EVENT,
    _make_dao,
    _make_schedule,
    _make_subscription,
)
from oss.tests.pytest.utils.principals import make_envelope, make_request_access

pytestmark = pytest.mark.real_resource_checks

AGENT_URI = "agenta:builtin:agent:v0"
SAVED = {"agent": {"instructions": "saved", "note": None, "limit": 1.0, "é": "ü"}}
CHANGED = {"agent": {"instructions": "changed"}}


class _RunsOnly:
    """The access service, for one user whose role may run and may not read or edit."""

    def __init__(self, service, user_id: UUID, organization_id: UUID) -> None:
        self._service = service
        self._organization_id = organization_id
        self._user_id = user_id

    def _refuses(self, principal, action) -> bool:
        return principal.id == self._user_id and action in (
            Permission.VIEW_WORKFLOWS,
            Permission.EDIT_WORKFLOWS,
        )

    _DENIED = Decision(allowed=False, reason=DecisionReason.MISSING_CAPABILITY)

    async def check_request(self, *, access, action, **kwargs):
        if self._refuses(access.principal, action):
            return self._DENIED
        return await self._service.check_request(access=access, action=action, **kwargs)

    async def decide(self, *, principal, action, **kwargs):
        if self._refuses(principal, action):
            return self._DENIED
        return await self._service.decide(principal=principal, action=action, **kwargs)

    async def require(self, *, envelope, action, **kwargs):
        if self._refuses(envelope.authority.principal, action):
            raise AccessDenied(decision=self._DENIED)
        return await self._service.require(envelope=envelope, action=action, **kwargs)

    async def project_organization_id(self, **_kwargs):
        return self._organization_id

    def __getattr__(self, name):
        return getattr(self._service, name)


class _Platform:
    """The API and the agent service, joined by HTTP in one process."""

    def __init__(self, world, monkeypatch) -> None:  # noqa: F811
        self.world = world
        self.project_id = world.project_id
        self.ran = []
        self.answers = []
        self.bodies = []
        self.tokens = []

        self.runner = world.world.add_member(uuid4())
        world.principals.human(self.runner)
        self.binding = PrincipalRef(kind=PrincipalKind.INSTALLATION, id=uuid4())
        world.principals.add(
            PrincipalRecord(
                principal=self.binding, acting_user_id=world.alice, is_active=True
            )
        )
        access = _RunsOnly(world.access, self.runner, world.world.organization_id)
        monkeypatch.setattr(access_module, "_access_service", access)
        monkeypatch.setattr(
            sharing_module, "_sharing_service", world.world.service, raising=False
        )

        self.shared_agent = world.world.dao.add_agent(
            project_id=self.project_id,
            policy=AccessPolicy(visibility=Visibility.PROJECT, owner_user_id=None),
        )
        self.agent_id = self.shared_agent
        self.revision_id, self.variant_id = uuid4(), uuid4()
        self.data = WorkflowRevisionData(uri=AGENT_URI, parameters=SAVED)

        self.service = workflows.WorkflowsService(workflows_dao=AsyncMock())
        self.service.retrieve_workflow_revision = self._retrieve
        self.service.fetch_workflow = AsyncMock(
            return_value=SimpleNamespace(deleted_at=None, name="A", slug="a")
        )
        self.service.is_agent_artifact = AsyncMock(return_value=True)
        self.service.ensure_static_agent_drive = AsyncMock()
        self.service.resolve_agent_artifact_id = self._agent_of
        self.service._stamp_session_context = AsyncMock()
        self.service._resume_pending_session_continuation = AsyncMock(
            return_value=False
        )
        self.admission = RunAdmission(
            access_service=access, workflows_service=self.service
        )

        monkeypatch.setattr(auth, "_SECRET_KEY", "unit-test-secret-key-with-32-bytes")
        monkeypatch.setattr(
            auth, "_SECRET_TOKEN_KEY", "unit-test-secret-key-with-32-bytes"
        )
        monkeypatch.setattr(env.agenta, "services_url", "http://services.test")
        monkeypatch.setattr(
            workflows,
            "get_project_by_id",
            AsyncMock(
                return_value=SimpleNamespace(
                    organization_id=world.world.organization_id
                )
            ),
        )
        monkeypatch.setattr(workflows_router, "publish_revision_event", AsyncMock())
        monkeypatch.setattr(service_auth, "_AUTH_ENABLED", True)
        monkeypatch.setattr(service_auth, "_SERVES_REQUESTS", True)
        monkeypatch.setattr(
            resolver.ag,
            "async_api",
            SimpleNamespace(
                _client_wrapper=SimpleNamespace(_base_url="http://api.test/api")
            ),
        )
        transport = httpx.ASGITransport(app=self._app())
        client = httpx.AsyncClient

        class _Client(client):
            def __init__(self, **kwargs):
                super().__init__(**{**kwargs, "transport": transport})

        monkeypatch.setattr(httpx, "AsyncClient", _Client)

    async def _retrieve(self, **_kwargs):
        revision = WorkflowRevision(
            id=self.revision_id,
            slug="r1",
            version="1",
            workflow_id=self.agent_id,
            workflow_variant_id=self.variant_id,
            data=self.data.model_copy(deep=True),
        )
        return (
            revision,
            None,
            build_retrieval_info(revision=revision, entity_type="workflow"),
        )

    async def _agent_of(self, *, references, **_kwargs):
        return self.agent_id if references else None

    def _app(self) -> FastAPI:
        app = FastAPI()

        @app.middleware("http")
        async def _authenticate(request: Request, call_next):
            if request.url.path.startswith("/agent/"):
                return await call_next(request)
            _, _, token = request.headers["authorization"].partition(" ")
            await auth.verify_secret_token(request=request, secret_token=token)
            access = set_request_access(auth._build_request_access_from_state(request))
            context = set_auth_context(auth._build_auth_context_from_state(request))
            try:
                return await call_next(request)
            finally:
                reset_auth_context(context)
                reset_request_access(access)

        app.include_router(
            access_router.AccessRouter(workflows_service=self.service).router,
            prefix="/api/access",
        )
        app.include_router(
            workflows_router.WorkflowsRouter(
                workflows_service=self.service, environments_service=AsyncMock()
            ).router,
            prefix="/api/workflows",
        )
        app.post("/agent/v0/invoke")(self._serve)
        return app

    async def _serve(self, request: Request):
        """What the agent service does with a turn, up to its handler."""
        body = await request.json()
        self.bodies.append(body)
        self.tokens.append(request.headers["authorization"])

        async def _check(action, **kwargs):
            return await service_auth.check_permission(
                request, "http://api.test", action=action, **kwargs
            )

        async def _handler(turn):
            self.ran.append(turn.data.parameters)

        with (
            routing_context_manager(RoutingContext(check_permission=_check)),
            running_context_manager(
                RunningContext(
                    handler=_handler,
                    revision={
                        "data": {
                            "uri": AGENT_URI,
                            "parameters": {"agent": {"instructions": "default"}},
                        }
                    },
                    credentials=request.headers["authorization"],
                )
            ),
            tracing_context_manager(TracingContext()),
        ):
            try:
                await resolver.ResolverMiddleware()(
                    WorkflowInvokeRequest(**body), _handler
                )
            except ErrorStatus as error:
                self.answers.append(error)
                return JSONResponse(
                    status_code=error.code,
                    content={"status": {"code": error.code, "message": str(error)}},
                )
        return JSONResponse({"status": {"code": 200}, "data": {"outputs": "ok"}})

    def envelope(self, principal="runner", **kwargs):
        ids = {
            "project_id": self.project_id,
            "organization_id": self.world.world.organization_id,
        }
        if principal == "runner":
            return make_envelope(principal_id=self.runner, **ids, **kwargs)
        return make_envelope(
            kind="installation",
            principal_id=self.binding.id,
            origin="installation",
            origin_id=str(self.binding.id),
            **ids,
            **kwargs,
        )

    def references(self):
        return {"workflow": Reference(id=self.agent_id)}


@pytest.fixture
def platform(world, monkeypatch):  # noqa: F811
    return _Platform(world, monkeypatch)


# -- the paths ------------------------------------------------------------------------


async def _channel_turn(platform):
    """The owner's private agent answers a channel: Slack, or a chat on a website."""
    platform.agent_id = platform.world.private_agent
    dispatcher = InboxDispatcher(
        run_admission=platform.admission,
        channels_service=MagicMock(),
        workflows_service=platform.service,
    )
    await dispatcher._invoke_via_workflows_service(
        project_id=platform.project_id,
        resolution=SimpleNamespace(
            agent=SimpleNamespace(
                data=SimpleNamespace(references=platform.references()),
                created_by_id=platform.world.alice,
            ),
            thread=SimpleNamespace(session_id=None),
        ),
        turn_input=SimpleNamespace(content="hello", display_content=None),
        turn_id=str(uuid4()),
        envelope=platform.envelope("binding"),
    )


async def _queued_channel_message(platform, monkeypatch):
    platform.agent_id = platform.world.private_agent
    await _queued_message(platform, monkeypatch, principal="binding")


async def _queued_message(platform, monkeypatch, principal="runner"):
    envelope = platform.envelope(principal)
    monkeypatch.setattr(
        delivery, "deliverable_envelope", AsyncMock(return_value=envelope)
    )
    stored = WorkflowServiceRequest(
        references=platform.references(), data={"inputs": {"messages": []}}
    ).model_dump(mode="json", exclude_none=True)
    await delivery.deliver_continue_input(
        command=SimpleNamespace(
            id=uuid4(),
            project_id=platform.project_id,
            session_id=None,
            target_turn_id=str(uuid4()),
            created_by_id=platform.runner,
            data={"request": stored},
        ),
        workflows_service=platform.service,
        run_admission=platform.admission,
    )


async def _approval(platform, monkeypatch):
    """The asked turn stored its effective parameters. A principal who may not edit
    resumes the exact revision instead."""
    envelope = platform.envelope()
    interaction = _make_interaction(parameters=SAVED).model_copy(
        update={"run_envelope": envelope, "session_id": None}
    )
    interaction.data.references = {
        **platform.references(),
        "workflow_revision": Reference(id=platform.revision_id),
    }
    access = access_module._access_service
    monkeypatch.setattr(approvals, "get_access_service", lambda: access)
    await approvals.InteractionsDispatcher(
        workflows_service=platform.service,
        run_admission=platform.admission,
        interactions_service=SimpleNamespace(
            fetch_interaction=AsyncMock(return_value=interaction)
        ),
    ).respond_many(
        project_id=platform.project_id,
        user_id=platform.runner,
        interaction_answers=[(interaction.id, {"value": "yes"})],
        envelope=envelope,
    )


def _triggers(platform):
    dao = _make_dao()
    return TriggersDispatcher(
        run_admission=platform.admission,
        triggers_dao=dao,
        session_claims_dao=dao,
        workflows_service=platform.service,
        sharing_service=platform.world.world.service,
    )


def _as_runner(platform, entity):
    return entity.model_copy(
        update={
            "principal": platform.envelope().authority.principal,
            "meta": with_confirmed_revision(None, platform.revision_id),
        }
    )


async def _trigger(platform):
    dispatcher = _triggers(platform)
    await dispatcher.dispatch_subscription(
        project_id=platform.project_id,
        subscription=_as_runner(
            platform, _make_subscription(references=platform.references())
        ),
        event_id="e1",
        event=_EVENT,
    )


async def _schedule(platform):
    dispatcher = _triggers(platform)
    await dispatcher.dispatch_schedule(
        project_id=platform.project_id,
        schedule=_as_runner(platform, _make_schedule(references=platform.references())),
        event_id="e1",
        event=_EVENT,
    )


async def _child_run(platform):
    """A Subagent call and a child session: admitted once, then invoked."""
    for detached in (False, True):
        child = platform.envelope(parent_run_id="parent")
        request = WorkflowServiceRequest(
            references=platform.references(), data={"inputs": {"messages": []}}
        )
        agent_id = await platform.admission.admit_request(
            envelope=child,
            session_id=None,
            project_id=platform.project_id,
            request=request,
            boundary=CHILD_RUN_BOUNDARY,
        )
        invoke = (
            platform.service.invoke_workflow_detached
            if detached
            else platform.service.invoke_workflow
        )
        await invoke(
            project_id=platform.project_id,
            user_id=platform.runner,
            request=request,
            envelope=child,
            admitted_agent_id=agent_id,
            **({} if detached else {"run_deadline": None}),
        )


async def _test_run(platform, **arguments):
    return await platform_handlers.handle_test_run(
        run_admission=platform.admission,
        arguments={
            "target": {"workflow_variant_id": str(platform.variant_id)},
            "inputs": {"messages": [{"role": "user", "content": "Say hi"}]},
            **arguments,
        },
        headers={},
        project_id=platform.project_id,
        user_id=platform.runner,
        workflows_service=platform.service,
        tracing_service=FakeTracingService(),
        envelope=platform.envelope(),
        run_deadline=None,
    )


async def _evaluation(platform):
    await APIWorkflowRunner(workflows_service=platform.service).execute(
        project_id=platform.project_id,
        user_id=platform.runner,
        envelope=platform.envelope(),
        request=_evaluator_execution_request(
            revision={
                "id": str(platform.revision_id),
                "slug": "r1",
                "version": "1",
                "data": {"uri": AGENT_URI, "parameters": SAVED},
            },
            references={"application": {"id": str(platform.agent_id)}},
        ),
    )


PATHS = {
    "channel turn and embedded chat": _channel_turn,
    "queued channel message": _queued_channel_message,
    "queued message": _queued_message,
    "approval": _approval,
    "trigger": _trigger,
    "schedule": _schedule,
    "subagent call and child session": _child_run,
    "test_run": _test_run,
    "evaluation": _evaluation,
}


async def _start(platform, monkeypatch, path):
    run = PATHS[path]
    if "monkeypatch" in run.__code__.co_varnames[: run.__code__.co_argcount]:
        await run(platform, monkeypatch)
    else:
        await run(platform)


@pytest.mark.parametrize("path", PATHS)
async def test_the_saved_agent_runs(platform, monkeypatch, path):
    await _start(platform, monkeypatch, path)
    assert not platform.answers
    assert platform.ran
    assert all(parameters == SAVED for parameters in platform.ran)


# Without the channel paths: a binding holds `edit_workflows` through its creator's role,
# so its requests do not show the refusal.
@pytest.mark.parametrize("path", [path for path in PATHS if "channel" not in path])
async def test_another_configuration_in_the_same_request_is_refused(
    platform, monkeypatch, path
):
    """The credential of a saved run proves that content only."""
    await _start(platform, monkeypatch, path)
    platform.ran.clear()
    body, token = platform.bodies[-1], platform.tokens[-1]

    def _with(change):
        copy = json.loads(json.dumps(body))
        change(copy)
        return copy

    revision = {"data": {"uri": AGENT_URI, "parameters": CHANGED}}
    other_id = str(uuid4())
    changed = [
        lambda b: b["data"].update(parameters=CHANGED),
        lambda b: b["data"].update(revision=revision),
        lambda b: b["data"]["revision"]["data"].update(script="print(1)"),
        lambda b: b["data"]["revision"]["data"].update(url="https://other.example/v0"),
        lambda b: b["data"]["revision"]["data"].update(headers={"x": "y"}),
        lambda b: b["data"]["revision"]["data"]["parameters"]["agent"].pop("note"),
        lambda b: b["meta"].update(gateway_run_id="another-run"),
        lambda b: b["meta"].pop("gateway_run_id"),
        lambda b: [
            reference.update(id=other_id)
            for key, reference in b["references"].items()
            if key.endswith("_revision")
        ],
    ]
    async with httpx.AsyncClient() as client:
        for change in changed:
            response = await client.post(
                "http://services.test/agent/v0/invoke",
                json=_with(change),
                headers={"Authorization": token},
            )
            assert response.status_code == 403
        assert platform.ran == []
        same = await client.post(
            "http://services.test/agent/v0/invoke",
            json=body,
            headers={"Authorization": token},
        )
    assert same.status_code == 200


# -- what a caller sends never leads to a digest -----------------------------------------


@pytest.mark.parametrize(
    "extra",
    [
        {},
        {"meta": {"api_resolved_revision": True}},
        {"_server_revision": {"content": {"data": {}}}},
        {"flags": {"resolve": False}},
    ],
)
@pytest.mark.parametrize("parameters", [SAVED, CHANGED])
async def test_inline_configuration_gets_no_digest(platform, extra, parameters):
    """Not even when it equals the saved one: the API did not read it."""
    request = WorkflowServiceRequest.model_validate(
        {
            "references": {"workflow_revision": {"id": str(platform.revision_id)}},
            "data": {
                "revision": {"data": {"uri": AGENT_URI, "parameters": parameters}}
            },
            **extra,
        }
    )
    with pytest.raises(AccessDenied):
        await platform.service.invoke_workflow(
            project_id=platform.project_id,
            user_id=platform.runner,
            request=request,
            envelope=platform.envelope(),
            run_deadline=None,
        )
    assert platform.bodies == []


async def test_a_delta_in_a_test_run_is_the_callers_configuration(platform):
    platform.service._resolve_revision_delta = AsyncMock(
        return_value=SimpleNamespace(
            commit=SimpleNamespace(
                data=WorkflowRevisionData(uri=AGENT_URI, parameters=CHANGED)
            )
        )
    )
    with pytest.raises(AccessDenied):
        await _test_run(platform, delta={"set": {"parameters": CHANGED}})
    assert platform.bodies == []


async def test_content_changed_in_place_after_the_read_gets_no_digest(platform):
    request = WorkflowServiceRequest(references=platform.references())
    await platform.service._ensure_request_revision(
        project_id=platform.project_id, request=request
    )
    request.data.revision["data"]["parameters"]["agent"]["instructions"] = "changed"
    with pytest.raises(AccessDenied):
        await platform.service.invoke_workflow(
            project_id=platform.project_id,
            user_id=platform.runner,
            request=request,
            envelope=platform.envelope(),
            run_deadline=None,
        )


# -- every way a stored reference can name the agent ---------------------------------------


@pytest.mark.parametrize("family", ["workflow", "application"])
@pytest.mark.parametrize("level", ["", "_variant", "_revision", "environment"])
async def test_the_saved_agent_runs_for_every_reference(platform, family, level):
    reference = {
        "": {family: Reference(id=platform.agent_id)},
        "_variant": {f"{family}_variant": Reference(id=platform.variant_id)},
        "_revision": {f"{family}_revision": Reference(id=platform.revision_id)},
        "environment": {
            "environment": Reference(slug="production"),
            family: Reference(slug="a"),
        },
    }[level]
    platform.references = lambda: reference
    await _child_run(platform)
    assert not platform.answers
    assert platform.ran == [SAVED, SAVED]


async def test_the_answer_to_a_refused_run_holds_no_configuration(platform):
    platform.service._finalize_saved_agent = AsyncMock(return_value=None)
    with pytest.raises(Exception) as refused:
        await _child_run_detached(platform)
    assert "AgentConfiguration" not in str(refused.value)
    assert "saved" not in str(refused.value).replace("saved revision", "")
    response = await platform.service.invoke_workflow(
        project_id=platform.project_id,
        user_id=platform.runner,
        request=WorkflowServiceRequest(references=platform.references()),
        envelope=platform.envelope(),
        run_deadline=None,
    )
    assert response.status.code == 403
    assert "instructions" not in response.model_dump_json()


# -- defaults and embeds: the digest covers the final content ----------------------------


async def test_an_agent_saved_without_parameters_runs_its_default(platform):
    platform.data = WorkflowRevisionData(uri=AGENT_URI)
    await _child_run(platform)
    assert not platform.answers
    assert platform.ran[0]["agent"]


class _Embeds:
    """Resolves to `SAVED` when the embedded agent is one the principal may read."""

    def __init__(self, embedded_agent: UUID) -> None:
        self.embedded_agent = embedded_agent

    async def resolve_configuration(self, *, project_id, configuration, **_kwargs):
        if not await embedded_agent_visible(
            project_id=project_id, artifact_id=self.embedded_agent
        ):
            raise EmbedError("not found")
        return {**configuration, "parameters": SAVED}, SimpleNamespace()


def _embedding_agent(platform, embedded_agent):
    platform.data = WorkflowRevisionData(
        uri=AGENT_URI, parameters={"agent": {"skills": [{"@ag.embed": {"x": 1}}]}}
    )
    platform.service.embeds_service = _Embeds(embedded_agent)


@pytest.fixture
def owners_request(platform):
    """The run starts inside a request of the private agent's owner."""
    owner = make_envelope(
        principal_id=platform.world.alice, project_id=platform.project_id
    )
    token = set_request_access(
        make_request_access(envelope=owner, credential_kind="bearer_session")
    )
    yield owner
    reset_request_access(token)


async def test_embeds_are_resolved_before_the_digest_without_a_request(platform):
    """A worker has no request: the embeds resolve as the run's principal."""
    _embedding_agent(platform, platform.shared_agent)
    assert get_request_access() is None
    await _child_run(platform)
    assert not platform.answers
    assert platform.ran == [SAVED, SAVED]


async def test_a_malformed_embed_is_left_to_the_service(platform):
    """The invoke does not raise: the service resolves again and reports the error."""
    platform.data = WorkflowRevisionData(
        uri=AGENT_URI,
        parameters={"agent": {"skills": [{"@ag.embed": {"@ag.references": {}}}]}},
    )
    platform.service.embeds_service = EmbedsService(workflows_service=platform.service)
    request = WorkflowServiceRequest(references=platform.references())
    credentials, _ = await platform.service._prepare_invoke(
        project_id=platform.project_id,
        user_id=platform.runner,
        request=request,
        envelope=platform.envelope(),
        run_deadline=None,
    )
    assert credentials
    assert request.data.revision["data"]["parameters"] == platform.data.parameters


async def test_an_embed_the_run_may_not_read_stays_unresolved_in_anothers_request(
    platform, owners_request
):
    _embedding_agent(platform, platform.world.private_agent)
    with pytest.raises(Exception):
        await _child_run_detached(platform)
    assert platform.ran == []
    assert get_request_access().principal == owners_request.authority.principal
    # The service gets what is stored, not what the owner could read.
    assert platform.bodies[0]["data"]["revision"]["data"]["parameters"] == (
        platform.data.parameters
    )


OBJECT_EMBED = {
    "@ag.embed": {
        "@ag.references": {"workflow_revision": {"slug": "limits"}},
        "@ag.selector": {"path": "value"},
    }
}
STRING_EMBED = (
    "@ag.embed[@ag.references[workflow_revision.slug=limits], @ag.selector[path=value]]"
)
SNIPPET_EMBED = "@{{workflow_revision.slug=limits, path=value}}"
LIMITED = {
    "runner": {"permissions": {"default": "deny"}},
    "harness": {"kind": "claude", "permissions": {"deny": ["Bash"]}},
    "sandbox": {"kind": "daytona", "permissions": {"network": {"mode": "off"}}},
}
UNRESOLVED = {
    "runner": {**LIMITED, "runner": {"permissions": OBJECT_EMBED}},
    "harness": {**LIMITED, "harness": {"kind": "claude", "permissions": OBJECT_EMBED}},
    "sandbox": {**LIMITED, "sandbox": {"kind": "daytona", "permissions": OBJECT_EMBED}},
    "whole agent": OBJECT_EMBED,
    "string": {**LIMITED, "runner": {"permissions": {"default": STRING_EMBED}}},
    "snippet": {**LIMITED, "runner": {"permissions": {"default": SNIPPET_EMBED}}},
}


@pytest.fixture(params=UNRESOLVED)
def limited(platform, request):
    """An agent whose limits are embeds. The retrieve route resolves when it is asked."""
    platform.data = WorkflowRevisionData(
        uri=AGENT_URI, parameters={"agent": UNRESOLVED[request.param]}
    )

    class _Limits:
        async def resolve_configuration(self, *, configuration, **_kwargs):
            return (
                {**configuration, "parameters": {"agent": LIMITED}},
                SimpleNamespace(),
            )

    platform.service.embeds_service = _Limits()

    async def _retrieve(*, resolve=False, **_kwargs):
        revision, _, info = await platform._retrieve()
        if resolve:
            revision.data.parameters = {"agent": LIMITED}
        return revision, None, info

    platform.service.retrieve_workflow_revision = _retrieve
    # At the service address the caller reads the agent, so this role may view.
    access_module._access_service._refuses = lambda principal, action: (
        principal.id == platform.runner and action == Permission.EDIT_WORKFLOWS
    )
    return platform


def _let_the_runner_edit(platform):
    access_module._access_service._refuses = lambda *_args: False


OFF = [False, 0, "", {}]


async def _run_through_the_api(platform, flags):
    return await platform.service.invoke_workflow(
        project_id=platform.project_id,
        user_id=platform.runner,
        request=WorkflowServiceRequest(references=platform.references(), flags=flags),
        envelope=platform.envelope(),
        run_deadline=None,
    )


async def _run_at_the_service(platform, flags):
    token = await auth.sign_secret_token(
        user_id=str(platform.runner),
        project_id=str(platform.project_id),
        organization_id=str(platform.world.world.organization_id),
        envelope=platform.envelope(),
        run_deadline=None,
    )
    async with httpx.AsyncClient() as client:
        return await client.post(
            "http://services.test/agent/v0/invoke",
            json={
                "references": {"workflow_revision": {"id": str(platform.revision_id)}},
                "flags": flags,
                "data": {"inputs": {}},
            },
            headers={"Authorization": f"Secret {token}"},
        )


@pytest.mark.parametrize("run", [_run_through_the_api, _run_at_the_service])
async def test_an_agent_with_embeds_runs_with_its_limits(limited, run):
    await run(limited, {})
    assert not limited.answers
    assert limited.ran == [{"agent": LIMITED}]


@pytest.mark.parametrize("off", OFF)
async def test_the_api_signs_nothing_for_unresolved_embeds(limited, off):
    response = await _run_through_the_api(limited, {"resolve": off})
    assert response.status.code == 403
    assert isinstance(limited.answers[0], AgentConfigurationPermissionV0Error)
    assert limited.ran == []
    request = Request({"type": "http", "headers": [], "path": "/", "method": "GET"})
    await auth.verify_secret_token(request, limited.tokens[0].partition(" ")[2])
    assert request.state.run_configuration_digest is None


@pytest.mark.parametrize("off", [False, 0])
async def test_the_service_asks_before_it_runs_unresolved_embeds(limited, off):
    response = await _run_at_the_service(limited, {"resolve": off})
    assert response.status_code == 403
    assert limited.ran == []


@pytest.mark.parametrize("off", ["", {}])
async def test_another_falsy_flag_at_the_service_does_not_drop_the_limits(limited, off):
    await _run_at_the_service(limited, {"resolve": off})
    assert limited.ran == [{"agent": LIMITED}]


@pytest.mark.parametrize("run", [_run_through_the_api, _run_at_the_service])
async def test_an_editor_may_run_unresolved_embeds(limited, run):
    _let_the_runner_edit(limited)
    await run(limited, {"resolve": False})
    assert limited.ran == [limited.data.parameters]


@pytest.mark.parametrize("path", [path for path in PATHS if "channel" not in path])
async def test_the_flag_is_an_edit_on_every_path(platform, monkeypatch, path):
    platform.data = WorkflowRevisionData(
        uri=AGENT_URI, parameters={"agent": UNRESOLVED["runner"]}
    )
    prepare = platform.service._prepare_invoke

    async def _with_the_flag(*, request, **kwargs):
        request.flags = {**(request.flags or {}), "resolve": False}
        return await prepare(request=request, **kwargs)

    monkeypatch.setattr(platform.service, "_prepare_invoke", _with_the_flag)
    try:
        await _start(platform, monkeypatch, path)
    except (AccessDenied, WorkflowDetachedStartFailed):
        pass
    assert platform.ran == []


async def test_a_service_at_another_url_gets_no_digest_for_unresolved_embeds(limited):
    request = WorkflowServiceRequest(references=limited.references())
    await limited.service._ensure_request_revision(
        project_id=limited.project_id, request=request
    )
    digest = await limited.service._finalize_saved_agent(
        project_id=limited.project_id,
        request=request,
        run_id="run",
        is_platform_service=False,
        envelope=limited.envelope(),
        acting_user_id=limited.runner,
    )
    assert digest is None


# -- the evaluator mark ------------------------------------------------------------------


def _marked(platform, **flags):
    """The stored revision carries the flags of its artifact, as every read does."""
    retrieve = platform._retrieve

    async def _with_flags(**kwargs):
        revision, resolution, info = await retrieve(**kwargs)
        revision.flags = WorkflowRevisionFlags(**flags)
        return revision, resolution, info

    platform.service.retrieve_workflow_revision = _with_flags
    access_module._access_service._refuses = lambda principal, action: (
        principal.id == platform.runner and action == Permission.EDIT_WORKFLOWS
    )


def _under(platform, family):
    platform.references = lambda: {
        f"{family}_revision": Reference(id=platform.revision_id)
    }


@pytest.mark.parametrize("family", ["workflow", "evaluator"])
async def test_an_agent_saved_as_an_evaluator_is_no_saved_agent(platform, family):
    _marked(platform, is_agent=True, is_evaluator=True)
    _under(platform, family)
    response = await _run_through_the_api(platform, None)
    assert response.status.code == 403
    assert platform.ran == []
    _let_the_runner_edit(platform)
    await _run_through_the_api(platform, None)
    assert platform.ran == [SAVED]


async def test_an_agent_saved_as_an_evaluator_is_refused_at_the_service(platform):
    _marked(platform, is_agent=True, is_evaluator=True)
    response = await _run_at_the_service(platform, None)
    assert response.status_code == 403
    assert platform.ran == []


@pytest.mark.parametrize("path", [path for path in PATHS if "channel" not in path])
async def test_the_mark_counts_on_every_path(platform, monkeypatch, path):
    _marked(platform, is_agent=True, is_evaluator=True)
    try:
        await _start(platform, monkeypatch, path)
    except (AccessDenied, WorkflowDetachedStartFailed):
        pass
    assert platform.ran == []


async def test_a_real_agent_still_evaluates(platform):
    """Named as the evaluator of an evaluation, for a person who may not edit it."""
    _marked(platform, is_agent=True, is_application=True)
    await APIWorkflowRunner(workflows_service=platform.service).execute(
        project_id=platform.project_id,
        user_id=platform.runner,
        envelope=platform.envelope(),
        request=_evaluator_execution_request(
            revision={
                "id": str(platform.revision_id),
                "slug": "r1",
                "version": "1",
                "data": {"uri": AGENT_URI, "parameters": SAVED},
            },
            references={"evaluator": {"id": str(platform.agent_id)}},
        ),
    )
    assert not platform.answers
    assert platform.ran == [SAVED]


# -- long waits and renewals ------------------------------------------------------------


@pytest.mark.parametrize("path", ["queued message", "approval"])
async def test_a_start_after_a_long_wait_signs_a_new_credential(
    platform, monkeypatch, path
):
    """The first turn's credential is long expired when the wait ends. The continuation
    reads the revision again and signs again."""
    now = datetime.now(timezone.utc)

    class _Earlier(datetime):
        @classmethod
        def now(cls, tz=None):
            return now - timedelta(hours=1)

    with monkeypatch.context() as earlier:
        earlier.setattr(auth, "datetime", _Earlier)
        credentials, _ = await platform.service._prepare_invoke(
            project_id=platform.project_id,
            user_id=platform.runner,
            request=WorkflowServiceRequest(references=platform.references()),
            envelope=platform.envelope(),
            run_deadline=None,
        )
    request = Request({"type": "http", "headers": [], "path": "/", "method": "GET"})
    with pytest.raises(Exception):
        await auth.verify_secret_token(request, credentials.partition(" ")[2])

    await _start(platform, monkeypatch, path)
    assert platform.ran == [SAVED]
    assert platform.tokens[-1] != credentials


async def test_a_renewed_credential_carries_no_digest(platform):
    """The service asks once, at the start, with the credential the API signed."""
    await _child_run(platform)
    async with httpx.AsyncClient() as client:
        renewed = await client.get(
            "http://api.test/api/access/permissions/check",
            params={"action": "run_service", "resource_type": "service"},
            headers={"Authorization": platform.tokens[-1]},
        )
    claims = []
    for token in (platform.tokens[-1], renewed.json()["credentials"]):
        request = Request({"type": "http", "headers": [], "path": "/", "method": "GET"})
        await auth.verify_secret_token(request, token.partition(" ")[2])
        claims.append(request.state.run_configuration_digest)
    assert claims[0] and claims[1] is None


# -- version skew -----------------------------------------------------------------------


async def test_a_new_service_with_an_api_that_signs_nothing_refuses(
    platform, monkeypatch
):
    monkeypatch.setattr(
        platform.service, "_finalize_saved_agent", AsyncMock(return_value=None)
    )
    with pytest.raises(Exception):
        await _child_run_detached(platform)
    assert isinstance(platform.answers[0], AgentConfigurationPermissionV0Error)
    assert platform.ran == []


async def _child_run_detached(platform):
    await platform.service.invoke_workflow_detached(
        project_id=platform.project_id,
        user_id=platform.runner,
        request=WorkflowServiceRequest(references=platform.references()),
        envelope=platform.envelope(),
    )


async def test_an_api_that_does_not_answer_refuses(platform, monkeypatch):
    async def _down(*_args, **_kwargs):
        raise httpx.ConnectError("down")

    monkeypatch.setattr(service_auth.httpx.AsyncClient, "get", _down)
    with pytest.raises(Exception):
        await _child_run_detached(platform)
    assert isinstance(platform.answers[0], PermissionCheckUnavailableV0Error)
    assert platform.ran == []
