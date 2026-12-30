"""A run with the configuration a browser read uses the stored header values.

The browser reads an agent with its header values masked and sends the configuration
inline, changed or not. Each case goes both ways the chat uses: through the API to the
agent service, and straight to the agent service.

Real here: the invoke prelude, the signed credential, the permission check route, the
retrieve route with its masking, the bytes on the wire, and the SDK's resolver as the
service. Faked: the storage and the agent handler. `WEB_BODY` is what `buildAgentRequest`
sends (`web/packages/agenta-playground/tests/unit/agentRequest.test.ts` builds the same).
"""

import copy
import json
import logging
from functools import partial
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import httpx
import pytest
from agenta.sdk.contexts.routing import RoutingContext, routing_context_manager
from agenta.sdk.contexts.running import RunningContext, running_context_manager
from agenta.sdk.contexts.tracing import TracingContext, tracing_context_manager
from agenta.sdk.decorators.tracing import _with_masked_configuration
from agenta.sdk.engines.running.errors import ErrorStatus
from agenta.sdk.middlewares.routing import auth as service_auth
from agenta.sdk.middlewares.running import resolver
from agenta.sdk.models.workflows import WorkflowInvokeRequest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

import oss.src.core.access.service as access_module
from oss.src.apis.fastapi.access import router as access_router
from oss.src.apis.fastapi.applications import router as applications_router
from oss.src.apis.fastapi.workflows import router as workflows_router
from oss.src.core.access.context import reset_request_access, set_request_access
from oss.src.core.access.dtos import Decision, DecisionReason
from oss.src.core.access.permissions.types import Permission
from oss.src.core.applications.service import ApplicationsService
from oss.src.core.embeds.service import EmbedsService
from oss.src.core.git.utils import build_retrieval_info
from oss.src.core.secrets.headers import MaskedHeaderValueError, mask_header_values
from oss.src.core.sharing import service as sharing_module
from oss.src.core.sharing.dtos import AccessPolicy, Visibility
from oss.src.core.workflows import service as workflows
from oss.src.core.workflows.dtos import (
    WorkflowRevision,
    WorkflowRevisionData,
    WorkflowServiceRequest,
)
from oss.src.core.workflows.static_catalog import StaticWorkflowCatalog
from oss.src.core.workflows.types import is_static_workflow_slug
from oss.src.middlewares import auth
from oss.src.utils.context import reset_auth_context, set_auth_context
from oss.src.utils.env import env
from oss.tests.pytest.unit.sharing.test_route_checks import world  # noqa: F401
from oss.tests.pytest.utils.principals import make_envelope

pytestmark = pytest.mark.real_resource_checks

AGENT_URI = "agenta:builtin:agent:v0"
MCP_URL = "https://mcp.example.com/mcp"
KEY = "stored value of the header, long"
WAYS = ("api", "service")


def _saved():
    return {
        "agent": {
            "instructions": {"agents_md": "saved"},
            "mcps": [
                {
                    "name": "search",
                    "connection": {
                        "type": "http",
                        "url": MCP_URL,
                        "headers": {"X-Api-Key": KEY},
                    },
                }
            ],
        }
    }


# The chat adds this tool to every configuration it sends. The service resolves it through
# the API, with the header values that are in the configuration at that point.
SECRET_SETUP = {
    "@ag.embed": {
        "@ag.references": {"workflow": {"slug": "__ag__request_secret"}},
        "@ag.selector": {"path": "parameters.tool"},
    }
}
SHOWN = mask_header_values({"data": {"parameters": _saved()}})["data"]["parameters"]


class _Access:
    """The access service. `runner` may run and may not read or edit."""

    def __init__(self, service, runner: UUID) -> None:
        self._service = service
        self._runner = runner

    async def _answer(self, principal, action, decide):
        if principal.id == self._runner and action in (
            Permission.VIEW_WORKFLOWS,
            Permission.EDIT_WORKFLOWS,
        ):
            return Decision(allowed=False, reason=DecisionReason.MISSING_CAPABILITY)
        return await decide()

    async def check_request(self, *, access, action, **kwargs):
        call = partial(
            self._service.check_request, access=access, action=action, **kwargs
        )
        return await self._answer(access.principal, action, call)

    async def decide(self, *, principal, action, **kwargs):
        call = partial(
            self._service.decide, principal=principal, action=action, **kwargs
        )
        return await self._answer(principal, action, call)

    def __getattr__(self, name):
        return getattr(self._service, name)


class _Platform:
    """The API and the agent service, joined by HTTP in one process."""

    def __init__(self, world, monkeypatch) -> None:  # noqa: F811
        self.project_id = world.project_id
        self.organization_id = world.world.organization_id
        self.stored_in = world.project_id
        self.ran = []
        self.answers = []
        self.traced = []
        self.editor = world.alice
        self.runner = world.world.add_member(uuid4())
        world.principals.human(self.runner)
        self.policy_dao = world.world.dao
        self.agent_id = self._agent(AccessPolicy(visibility=Visibility.PROJECT))
        self.variant_id, self.revision_id = uuid4(), uuid4()
        self.data = WorkflowRevisionData(uri=AGENT_URI, parameters=_saved())

        access = _Access(world.access, self.runner)
        monkeypatch.setattr(access_module, "_access_service", access)
        monkeypatch.setattr(workflows, "get_access_service", lambda: access)
        monkeypatch.setattr(access_router, "get_access_service", lambda: access)
        monkeypatch.setattr(
            sharing_module, "_sharing_service", world.world.service, raising=False
        )
        self.service = workflows.WorkflowsService(
            workflows_dao=AsyncMock(fetch_revision=AsyncMock(return_value=None)),
            static_catalog=StaticWorkflowCatalog(),
        )
        self.service.retrieve_workflow_revision = self._retrieve
        self._fetch_static = self.service.fetch_workflow_revision
        self.service.fetch_workflow_revision = self._fetch
        self.service.embeds_service = EmbedsService(workflows_service=self.service)
        self.service.ensure_static_agent_drive = AsyncMock()
        self.service.resolve_agent_artifact_id = AsyncMock(return_value=self.agent_id)

        monkeypatch.setattr(auth, "_SECRET_KEY", "unit-test-secret-key-with-32-bytes")
        monkeypatch.setattr(
            auth, "_SECRET_TOKEN_KEY", "unit-test-secret-key-with-32-bytes"
        )
        monkeypatch.setattr(env.agenta, "services_url", "http://services.test")
        monkeypatch.setattr(
            workflows,
            "get_project_by_id",
            AsyncMock(
                return_value=SimpleNamespace(organization_id=self.organization_id)
            ),
        )
        for router in (applications_router, workflows_router):
            monkeypatch.setattr(router, "publish_revision_event", AsyncMock())
        monkeypatch.setattr(service_auth, "_AUTH_ENABLED", True)
        monkeypatch.setattr(service_auth, "_SERVES_REQUESTS", True)
        monkeypatch.setattr(
            resolver.ag,
            "async_api",
            SimpleNamespace(
                _client_wrapper=SimpleNamespace(_base_url="http://api.test/api")
            ),
        )
        self.transport = httpx.ASGITransport(app=self._app())
        transport, client = self.transport, httpx.AsyncClient

        class _Client(client):
            def __init__(self, **kwargs):
                super().__init__(**{**kwargs, "transport": transport})

        monkeypatch.setattr(httpx, "AsyncClient", _Client)

    def _agent(self, policy):
        return self.policy_dao.add_agent(project_id=self.project_id, policy=policy)

    async def _retrieve(self, *, project_id, include_archived=True, **refs):
        named = {
            "workflow_ref": self.agent_id,
            "workflow_variant_ref": self.variant_id,
            "workflow_revision_ref": self.revision_id,
        }
        found = [
            ref.id == named[key]
            for key, ref in refs.items()
            if key in named and ref is not None
        ]
        if project_id != self.stored_in or not found or not all(found):
            return None, None, None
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

    async def _fetch(self, **kwargs):
        named = kwargs.get("workflow_ref")
        if named is not None and is_static_workflow_slug(named.slug):
            return await self._fetch_static(**kwargs)
        return (await self._retrieve(**kwargs))[0]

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
        app.include_router(
            applications_router.ApplicationsRouter(
                applications_service=ApplicationsService(self.service),
                environments_service=AsyncMock(),
            ).router,
            prefix="/api/applications",
        )
        app.post("/agent/v0/invoke")(self._serve)
        return app

    async def _serve(self, request: Request):
        """What the agent service does with a turn, up to its handler."""
        body = await request.json()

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
                self.traced.append(
                    _with_masked_configuration(
                        {"parameters": TracingContext.get().parameters}
                    )
                )
            except ErrorStatus as error:
                return JSONResponse(
                    status_code=error.code, content={"message": str(error)}
                )
        return JSONResponse({"ok": True})

    def body(self, parameters, *, dirty=False):
        """The request body of the web chat (see the module docstring)."""
        references = {
            "application": {"id": str(self.agent_id)},
            "application_variant": {"id": str(self.variant_id)},
        }
        if not dirty:
            references["application_revision"] = {
                "id": str(self.revision_id),
                "version": "1",
            }
        parameters = copy.deepcopy(parameters)
        parameters["agent"].setdefault("tools", []).append(SECRET_SETUP)
        return {
            "session_id": "s-1",
            "references": references,
            "data": {
                "inputs": {"messages": [{"role": "user", "content": "hi"}]},
                "parameters": parameters,
            },
        }

    async def send(self, way, body, *, user=None) -> int:
        user = user or self.editor
        envelope = make_envelope(
            principal_id=user,
            project_id=self.project_id,
            organization_id=self.organization_id,
        )
        if way == "api":
            request = WorkflowServiceRequest(**body)
            try:
                credentials, url = await self.service._prepare_invoke(
                    project_id=self.project_id,
                    user_id=user,
                    request=request,
                    envelope=envelope,
                    run_deadline=None,
                )
            except MaskedHeaderValueError as error:
                self.answers.append(str(error))
                return 400
            assert url == "http://services.test/agent/v0"
            body = request.model_dump(mode="json", exclude_none=True)
        else:
            token = await auth.sign_secret_token(
                user_id=str(user),
                project_id=str(self.project_id),
                organization_id=str(self.organization_id),
                grants=[auth.SECRET_RESOLVE_GRANT],
                envelope=envelope,
                run_deadline=None,
            )
            credentials = f"Secret {token}"
        async with httpx.AsyncClient() as client:
            response = await client.post(
                "http://services.test/agent/v0/invoke",
                json=body,
                headers={"authorization": credentials},
            )
        self.answers.append(response.text)
        return response.status_code

    def assert_refused(self, status):
        assert status == 400
        assert self.ran == []
        assert "X-Api-Key" in self.answers[-1]
        assert KEY not in str(self.answers)


@pytest.fixture
def platform(world, monkeypatch):  # noqa: F811
    return _Platform(world, monkeypatch)


def _headers(parameters, index=0):
    return parameters["agent"]["mcps"][index]["connection"]["headers"]


@pytest.mark.parametrize("way", WAYS)
async def test_an_unchanged_agent_runs_with_the_stored_value(platform, way, caplog):
    assert _headers(SHOWN) != {"X-Api-Key": KEY}

    with caplog.at_level(logging.DEBUG):
        assert await platform.send(way, platform.body(SHOWN)) == 200

    (ran,) = platform.ran
    (tool,) = ran["agent"].pop("tools")
    assert ran == _saved()
    assert "@ag.embed" not in tool
    # Only the handler gets the value.
    assert KEY not in json.dumps(platform.traced)
    assert KEY not in str(platform.answers)
    assert KEY not in caplog.text


@pytest.mark.parametrize("way", WAYS)
async def test_another_unsaved_change_runs_with_the_stored_value(platform, way):
    changed = copy.deepcopy(SHOWN)
    changed["agent"]["instructions"] = {"agents_md": "changed"}
    changed["agent"]["mcps"].insert(
        0,
        {
            "name": "new",
            "connection": {
                "type": "http",
                "url": "https://other.example.com/mcp",
                "headers": {"X-Api-Key": "typed-value"},
            },
        },
    )

    # A draft names the agent and the variant, not a revision.
    assert await platform.send(way, platform.body(changed, dirty=True)) == 200

    (ran,) = platform.ran
    assert ran["agent"]["instructions"] == {"agents_md": "changed"}
    assert _headers(ran, 0) == {"X-Api-Key": "typed-value"}
    assert _headers(ran, 1) == {"X-Api-Key": KEY}


def _with_address(parameters):
    parameters["agent"]["mcps"][0]["connection"]["url"] = (
        "https://elsewhere.example.com/mcp"
    )


def _with_name(parameters):
    headers = _headers(parameters)
    headers["X-Api-Key-2"] = headers.pop("X-Api-Key")


def _with_preview(parameters):
    _headers(parameters)["X-Api-Key"] = "sto****zzz"


def _in_another_field(parameters):
    parameters["agent"]["tools"] = parameters["agent"].pop("mcps")


@pytest.mark.parametrize("way", WAYS)
@pytest.mark.parametrize(
    "change", [_with_address, _with_name, _with_preview, _in_another_field]
)
async def test_a_mask_at_another_place_is_refused(platform, way, change):
    changed = copy.deepcopy(SHOWN)
    change(changed)

    platform.assert_refused(await platform.send(way, platform.body(changed)))


@pytest.mark.parametrize("way", WAYS)
async def test_a_person_who_may_only_run_gets_no_value(platform, way):
    platform.assert_refused(
        await platform.send(way, platform.body(SHOWN), user=platform.runner)
    )


@pytest.mark.parametrize("way", WAYS)
async def test_an_agent_of_another_project_gives_no_value(platform, way):
    platform.stored_in = uuid4()

    platform.assert_refused(await platform.send(way, platform.body(SHOWN)))


@pytest.mark.parametrize("way", WAYS)
async def test_the_private_agent_of_another_person_gives_no_value(platform, way):
    platform.agent_id = platform._agent(
        AccessPolicy(visibility=Visibility.PRIVATE, owner_user_id=platform.runner)
    )

    platform.assert_refused(await platform.send(way, platform.body(SHOWN)))


@pytest.mark.parametrize("way", WAYS)
async def test_a_mask_without_a_reference_is_refused(platform, way):
    body = platform.body(SHOWN)
    del body["references"]

    platform.assert_refused(await platform.send(way, body))


@pytest.mark.parametrize("way", WAYS)
async def test_a_revision_of_the_caller_gets_no_value(platform, way):
    """The revision in the request names the address the run goes to."""
    body = platform.body(SHOWN)
    body["data"]["revision"] = {
        "data": {"uri": AGENT_URI, "url": "https://elsewhere.example.com"}
    }

    platform.assert_refused(await platform.send(way, body))


async def test_the_stored_agent_is_unchanged_by_a_run(platform):
    before = platform.data.model_dump(mode="json")

    await platform.send("api", platform.body(SHOWN))

    assert platform.data.model_dump(mode="json") == before
