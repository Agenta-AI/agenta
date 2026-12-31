"""One Composio project per organization: a call for one organization never reaches
another organization's Composio user, project or connected account.

Composio is faked at the HTTP layer (`httpx.MockTransport`), so every test sees exactly
which key and which path each request would have carried. No request leaves the process.
"""

import json
from typing import Dict, List
from uuid import UUID

import httpx
import pytest

from oss.src.core.gateway.connections.dtos import ConnectionRequest
from oss.src.core.gateway.connections.providers.composio.adapter import (
    ComposioConnectionsAdapter,
)
from oss.src.core.gateway.providers.composio import projects as projects_module
from oss.src.core.gateway.providers.composio.projects import (
    ComposioOrganizationClient,
    ComposioProjectSetupError,
    project_name,
)
from oss.src.core.gateway.scope import (
    PROVIDER_PROJECT_ID_KEY,
    ProviderScope,
    ProviderReconnectRequired,
    ProviderScopeRefused,
)
from oss.src.core.tools.dtos import ToolExecutionRequest
from oss.src.core.tools.providers.composio.adapter import ComposioToolsAdapter
from oss.src.core.triggers.providers.composio.adapter import ComposioTriggersAdapter
from oss.src.tasks.taskiq.triggers import worker as triggers_worker
from oss.tests.pytest.utils.composio import FakeComposioProjectsVault, projects_for

API = "https://backend.composio.test/api/v3.1"
SHARED_KEY = "shared-project-key"
ORG_KEY = "organization-key"

ORG_A = UUID("00000000-0000-7000-8000-00000000000a")
ORG_B = UUID("00000000-0000-7000-8000-00000000000b")
PROJECT_A = UUID("00000000-0000-7000-8000-0000000000a1")
PROJECT_B = UUID("00000000-0000-7000-8000-0000000000b1")
PROJECT_ORGANIZATIONS = {PROJECT_A: ORG_A, PROJECT_B: ORG_B}


class FakeComposio:
    """Composio's HTTP surface, with one project per created name."""

    def __init__(self, *, conflict_on_create: bool = False):
        self.requests: List[httpx.Request] = []
        self.projects: Dict[str, str] = {}  # name -> id
        self.keys: Dict[str, str] = {}  # id -> key
        self.conflict_on_create = conflict_on_create

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path.removeprefix("/api/v3.1")
        if path == "/org/owner/project/new":
            body = json.loads(request.content)
            project_id = f"pr_{len(self.projects) + 1}"
            self.projects[body["name"]] = project_id
            if self.conflict_on_create:
                return httpx.Response(409, json={"error": {"message": "exists"}})
            self.keys[project_id] = f"key-of-{project_id}"
            return httpx.Response(
                200,
                json={
                    "id": project_id,
                    "name": body["name"],
                    "api_key": self.keys[project_id],
                },
            )
        if path.startswith("/toolkits/"):
            return httpx.Response(
                200,
                json={
                    "slug": path.split("/")[-1],
                    "auth_config_details": [{"mode": "OAUTH2"}],
                    "composio_managed_auth_schemes": ["OAUTH2"],
                },
            )
        if path == "/auth_configs":
            return httpx.Response(200, json={"auth_config": {"id": "ac_1"}})
        if path == "/connected_accounts/link":
            return httpx.Response(
                200,
                json={"connected_account_id": "ca_new", "redirect_url": "https://x"},
            )
        if path.startswith("/tools/execute/"):
            return httpx.Response(200, json={"successful": True, "data": {}})
        if path.startswith("/trigger_instances/"):
            return httpx.Response(200, json={"trigger_id": "ti_1"})
        return httpx.Response(404, json={})

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(self.handler))

    def tenant_requests(self) -> List[httpx.Request]:
        return [r for r in self.requests if "/org/" not in r.url.path]


@pytest.fixture
def refusals(monkeypatch):
    lines: List[dict] = []

    def _warning(message, *args, **kwargs):
        lines.append({"message": message, **kwargs})

    monkeypatch.setattr(projects_module.log, "warning", _warning)
    return lines


def _projects(fake: FakeComposio, *, per_organization: bool, vault=None):
    vault = vault if vault is not None else FakeComposioProjectsVault()
    organization_client = (
        ComposioOrganizationClient(
            org_api_key=ORG_KEY, api_url=API, client=fake.client()
        )
        if per_organization
        else None
    )
    return (
        projects_for(
            shared_api_key=SHARED_KEY,
            project_organizations=PROJECT_ORGANIZATIONS,
            vault=vault,
            organization_client=organization_client,
        ),
        vault,
    )


def _tools(fake: FakeComposio, projects) -> ComposioToolsAdapter:
    adapter = ComposioToolsAdapter(api_key=SHARED_KEY, projects=projects, api_url=API)
    adapter._client = fake.client()
    return adapter


def _connections(fake: FakeComposio, projects) -> ComposioConnectionsAdapter:
    adapter = ComposioConnectionsAdapter(projects=projects, api_url=API)
    adapter._client = fake.client()
    return adapter


def _execute_request(*, user_id: str, account: str = "ca_1") -> ToolExecutionRequest:
    return ToolExecutionRequest(
        integration_key="gmail",
        action_key="SEND_EMAIL",
        provider_action_id="GMAIL_SEND_EMAIL",
        toolkit_version="20250827_00",
        provider_connection_id=account,
        user_id=user_id,
        arguments={},
    )


# --------------------------------------------------------------------------- #
# Single shared project (self-hosted default): today's behavior plus the checks
# --------------------------------------------------------------------------- #


async def test_single_project_call_for_own_project_uses_the_shared_key(refusals):
    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=False)

    await _tools(fake, projects).execute(
        request=_execute_request(user_id=str(PROJECT_A)),
        scope=ProviderScope.for_connection(organization_id=ORG_A, data={}),
    )

    (request,) = fake.requests
    assert request.headers["x-api-key"] == SHARED_KEY
    assert refusals == []


async def test_a_call_for_organization_a_with_organization_b_project_is_refused_and_logged(
    refusals,
):
    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=False)

    with pytest.raises(ProviderScopeRefused):
        await _tools(fake, projects).execute(
            request=_execute_request(user_id=str(PROJECT_B)),
            scope=ProviderScope.for_connection(organization_id=ORG_A, data={}),
        )

    assert fake.requests == []
    (line,) = refusals
    assert line["organization_id"] == str(ORG_A)
    assert line["other_organization_id"] == str(ORG_B)
    assert "another organization" in line["reason"]


async def test_a_call_for_organization_a_with_a_person_of_organization_b_is_refused(
    refusals,
):
    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=False)
    person_of_b = f"org:{ORG_B}:user:00000000-0000-7000-8000-0000000000ff"

    with pytest.raises(ProviderScopeRefused):
        await _tools(fake, projects).execute(
            request=_execute_request(user_id=person_of_b),
            scope=ProviderScope.for_connection(organization_id=ORG_A, data={}),
        )

    assert fake.requests == []
    assert refusals[0]["other_organization_id"] == str(ORG_B)


@pytest.mark.parametrize(
    "user_id",
    [
        "not-a-project",
        f"org:{ORG_A}:user",
        f"org:{ORG_A}:member:00000000-0000-7000-8000-0000000000ff",
        f"org:{ORG_A}:user:not-a-uuid",
        "00000000-0000-7000-8000-000000000999",  # a project no organization has
    ],
)
async def test_a_user_id_that_names_no_known_project_or_person_is_refused(
    refusals, user_id
):
    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=False)

    with pytest.raises(ProviderScopeRefused):
        await _tools(fake, projects).search_capabilities(
            use_cases=["x"], user_id=user_id, scope=ProviderScope(organization_id=ORG_A)
        )

    assert fake.requests == []
    assert len(refusals) == 1


async def test_a_connect_for_organization_a_under_organization_b_project_is_refused(
    refusals,
):
    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=True)

    with pytest.raises(ProviderScopeRefused):
        await _connections(fake, projects).initiate_connection(
            request=ConnectionRequest(user_id=str(PROJECT_B), integration_key="gmail"),
            scope=ProviderScope(organization_id=ORG_A),
        )

    # Refused before anything was made at Composio, the project included.
    assert fake.requests == []
    assert refusals[0]["other_organization_id"] == str(ORG_B)


# --------------------------------------------------------------------------- #
# One project per organization
# --------------------------------------------------------------------------- #


async def test_first_connection_makes_the_project_once_and_links_with_its_key():
    fake = FakeComposio()
    projects, vault = _projects(fake, per_organization=True)
    adapter = _connections(fake, projects)

    first = await adapter.initiate_connection(
        request=ConnectionRequest(user_id=str(PROJECT_A), integration_key="gmail"),
        scope=ProviderScope(organization_id=ORG_A),
    )
    second = await adapter.initiate_connection(
        request=ConnectionRequest(user_id=str(PROJECT_A), integration_key="slack"),
        scope=ProviderScope(organization_id=ORG_A),
    )

    creations = [r for r in fake.requests if r.url.path.endswith("/project/new")]
    assert len(creations) == 1 and vault.creations == 1
    assert json.loads(creations[0].content)["name"] == project_name(ORG_A)
    assert creations[0].headers["x-org-api-key"] == ORG_KEY

    project_id = fake.projects[project_name(ORG_A)]
    assert first.connection_data[PROVIDER_PROJECT_ID_KEY] == project_id
    assert second.connection_data[PROVIDER_PROJECT_ID_KEY] == project_id
    for request in fake.tenant_requests():
        assert request.headers["x-api-key"] == fake.keys[project_id]


async def test_the_organization_key_only_reaches_the_project_endpoints():
    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=True)
    adapter = _connections(fake, projects)

    for organization_id, project_id in ((ORG_A, PROJECT_A), (ORG_B, PROJECT_B)):
        await adapter.initiate_connection(
            request=ConnectionRequest(user_id=str(project_id), integration_key="gmail"),
            scope=ProviderScope(organization_id=organization_id),
        )

    for request in fake.requests:
        if "/org/" in request.url.path:
            assert request.headers["x-org-api-key"] == ORG_KEY
            assert "x-api-key" not in request.headers
        else:
            assert "x-org-api-key" not in request.headers
            assert request.headers["x-api-key"] not in (ORG_KEY, SHARED_KEY)


async def test_each_organization_runs_tools_with_its_own_project_key(refusals):
    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=True)
    connections = _connections(fake, projects)
    tools = _tools(fake, projects)

    made = {}
    for organization_id, project_id in ((ORG_A, PROJECT_A), (ORG_B, PROJECT_B)):
        response = await connections.initiate_connection(
            request=ConnectionRequest(user_id=str(project_id), integration_key="gmail"),
            scope=ProviderScope(organization_id=organization_id),
        )
        made[organization_id] = response.connection_data
    fake.requests.clear()

    await tools.execute(
        request=_execute_request(user_id=str(PROJECT_A)),
        scope=ProviderScope.for_connection(organization_id=ORG_A, data=made[ORG_A]),
    )
    key_a = fake.keys[made[ORG_A][PROVIDER_PROJECT_ID_KEY]]
    key_b = fake.keys[made[ORG_B][PROVIDER_PROJECT_ID_KEY]]
    assert key_a != key_b
    assert fake.requests[-1].headers["x-api-key"] == key_a
    assert refusals == []


async def test_a_call_for_organization_a_on_organization_b_account_is_refused_and_logged(
    refusals,
):
    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=True)
    connections = _connections(fake, projects)

    for organization_id, project_id in ((ORG_A, PROJECT_A), (ORG_B, PROJECT_B)):
        await connections.initiate_connection(
            request=ConnectionRequest(user_id=str(project_id), integration_key="gmail"),
            scope=ProviderScope(organization_id=organization_id),
        )
    account_of_b = {
        "connected_account_id": "ca_of_b",
        PROVIDER_PROJECT_ID_KEY: fake.projects[project_name(ORG_B)],
    }
    fake.requests.clear()

    with pytest.raises(ProviderScopeRefused):
        await _tools(fake, projects).execute(
            request=_execute_request(user_id=str(PROJECT_A), account="ca_of_b"),
            scope=ProviderScope.for_connection(
                organization_id=ORG_A, data=account_of_b
            ),
        )
    with pytest.raises(ProviderScopeRefused):
        await connections.revoke_connection(
            provider_connection_id="ca_of_b",
            scope=ProviderScope.for_connection(
                organization_id=ORG_A, data=account_of_b
            ),
        )
    triggers = ComposioTriggersAdapter(
        api_key=SHARED_KEY, projects=projects, api_url=API
    )
    triggers._client = fake.client()
    with pytest.raises(ProviderScopeRefused):
        await triggers.create_subscription(
            project_id=PROJECT_A,
            event_key="GMAIL_NEW_MESSAGE",
            connected_account_id="ca_of_b",
            trigger_config={},
            scope=ProviderScope.for_connection(
                organization_id=ORG_A, data=account_of_b
            ),
        )

    assert fake.requests == []
    assert len(refusals) == 3
    for line in refusals:
        assert line["organization_id"] == str(ORG_A)
        assert line["provider_project_id"] == account_of_b[PROVIDER_PROJECT_ID_KEY]


async def test_a_shared_connection_with_an_account_is_refused_when_per_organization_is_on(
    refusals,
):
    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=True)
    await _connections(fake, projects).initiate_connection(
        request=ConnectionRequest(user_id=str(PROJECT_A), integration_key="gmail"),
        scope=ProviderScope(organization_id=ORG_A),
    )
    fake.requests.clear()

    with pytest.raises(ProviderReconnectRequired) as raised:
        await _tools(fake, projects).execute(
            request=_execute_request(user_id=str(PROJECT_A), account="ca_old"),
            scope=ProviderScope.for_connection(
                organization_id=ORG_A, data={"connected_account_id": "ca_old"}
            ),
        )

    assert (
        raised.value.reason
        == "the connection was made in the shared project; it must be connected again"
    )
    assert fake.requests == []
    assert len(refusals) == 1
    assert refusals[0]["organization_id"] == str(ORG_A)
    assert refusals[0]["reason"] == raised.value.reason


async def test_a_shared_connection_keeps_the_shared_key_when_per_organization_is_off(
    refusals,
):
    fake = FakeComposio()
    vault = FakeComposioProjectsVault()
    vault.put(organization_id=ORG_A, provider_project_id="pr_a", api_key="key-a")
    projects, _ = _projects(fake, per_organization=False, vault=vault)

    await _tools(fake, projects).execute(
        request=_execute_request(user_id=str(PROJECT_A), account="ca_old"),
        scope=ProviderScope.for_connection(
            organization_id=ORG_A, data={"connected_account_id": "ca_old"}
        ),
    )

    assert fake.requests[0].headers["x-api-key"] == SHARED_KEY
    assert refusals == []


async def test_a_refresh_moves_an_old_connection_into_the_organization_project():
    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=True)

    result = await _connections(fake, projects).refresh_connection(
        provider_connection_id="ca_old",
        integration_key="gmail",
        user_id=str(PROJECT_A),
        scope=ProviderScope.for_connection(
            organization_id=ORG_A, data={"connected_account_id": "ca_old"}
        ),
    )

    assert result.provider_project_id == fake.projects[project_name(ORG_A)]
    link = [r for r in fake.requests if r.url.path.endswith("/connected_accounts/link")]
    assert link[0].headers["x-api-key"] == fake.keys[result.provider_project_id]


async def test_without_the_organization_key_stored_projects_keep_working():
    """The way back: the organization key is removed, the stored keys are not."""
    fake = FakeComposio()
    projects, vault = _projects(fake, per_organization=True)
    made = await _connections(fake, projects).initiate_connection(
        request=ConnectionRequest(user_id=str(PROJECT_A), integration_key="gmail"),
        scope=ProviderScope(organization_id=ORG_A),
    )
    without_org_key, _ = _projects(fake, per_organization=False, vault=vault)
    fake.requests.clear()

    await _tools(fake, without_org_key).execute(
        request=_execute_request(user_id=str(PROJECT_A)),
        scope=ProviderScope.for_connection(
            organization_id=ORG_A, data=made.connection_data
        ),
    )

    project_id = made.connection_data[PROVIDER_PROJECT_ID_KEY]
    assert fake.requests[0].headers["x-api-key"] == fake.keys[project_id]


async def test_a_project_name_that_is_taken_is_never_taken_over():
    """A 409 may be another deployment's project: no key is replaced or read."""
    fake = FakeComposio(conflict_on_create=True)
    client = ComposioOrganizationClient(
        org_api_key=ORG_KEY, api_url=API, client=fake.client()
    )

    with pytest.raises(ComposioProjectSetupError):
        await client.create_project(name=project_name(ORG_A))

    assert [r.url.path.split("/")[-1] for r in fake.requests] == ["new"]


async def test_a_failed_project_creation_stores_nothing():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, json={"error": {"message": "not an admin"}})

    vault = FakeComposioProjectsVault()
    projects = projects_for(
        shared_api_key=SHARED_KEY,
        project_organizations=PROJECT_ORGANIZATIONS,
        vault=vault,
        organization_client=ComposioOrganizationClient(
            org_api_key=ORG_KEY,
            api_url=API,
            client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
        ),
    )

    with pytest.raises(ComposioProjectSetupError):
        await projects.credentials(
            scope=ProviderScope(organization_id=ORG_A),
            provider_user_id=str(PROJECT_A),
        )
    assert vault.rows == {}


def test_a_project_or_its_credentials_never_print_the_key():
    from oss.src.core.gateway.providers.composio.projects import (
        ComposioCredentials,
        ComposioProject,
    )

    project = ComposioProject(
        organization_id=ORG_A, provider_project_id="pr_1", api_key="secret-value"
    )
    credentials = ComposioCredentials(
        api_key="secret-value", provider_project_id="pr_1"
    )
    assert "secret-value" not in repr(project)
    assert "secret-value" not in repr(credentials)


# --------------------------------------------------------------------------- #
# Trigger events
# --------------------------------------------------------------------------- #


def _dispatch_task(monkeypatch, *, connection_data, project_id=PROJECT_B):
    """The registered trigger task, with its subscription in `project_id`."""
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from uuid import uuid4

    from taskiq import InMemoryBroker

    class _Access:
        async def project_organization_id(self, *, project_id):
            return PROJECT_ORGANIZATIONS.get(project_id)

    monkeypatch.setattr(
        "oss.src.core.access.service.get_access_service", lambda: _Access()
    )
    subscription = SimpleNamespace(
        id=uuid4(), connection_id=uuid4(), provider_account_id="ca_b"
    )
    dao = SimpleNamespace(
        get_project_and_subscription_by_trigger_id=AsyncMock(
            return_value=(project_id, subscription)
        ),
        fetch_connection_data=AsyncMock(return_value=connection_data),
    )
    dispatcher = SimpleNamespace(dispatch_subscription=AsyncMock())
    worker = triggers_worker.TriggersWorker(
        broker=InMemoryBroker(), dispatcher=dispatcher, triggers_dao=dao
    )
    context = SimpleNamespace(message=SimpleNamespace(labels={}))

    async def run(organization_id):
        await worker.dispatch_trigger.original_func(
            trigger_id="ti_1",
            event_id="ev_1",
            event={},
            organization_id=organization_id,
            context=context,
        )

    return run, dispatcher.dispatch_subscription


B_PROJECT_ACCOUNT = {"connected_account_id": "ca_b", PROVIDER_PROJECT_ID_KEY: "pr_b"}
SHARED_ACCOUNT = {"connected_account_id": "ca_old"}


@pytest.mark.parametrize("organization_id", [None, str(ORG_B)])
async def test_an_event_for_a_trigger_whose_connection_is_gone_is_refused(
    monkeypatch, organization_id
):
    run, dispatch = _dispatch_task(monkeypatch, connection_data=None)

    await run(organization_id)

    dispatch.assert_not_awaited()


async def test_an_event_at_organization_a_address_for_organization_b_trigger_is_refused(
    monkeypatch,
):
    run, dispatch = _dispatch_task(monkeypatch, connection_data=B_PROJECT_ACCOUNT)

    await run(str(ORG_A))

    dispatch.assert_not_awaited()


async def test_an_event_at_the_shared_address_for_an_organization_project_trigger_is_refused(
    monkeypatch,
):
    run, dispatch = _dispatch_task(monkeypatch, connection_data=B_PROJECT_ACCOUNT)

    await run(None)

    dispatch.assert_not_awaited()


async def test_an_event_at_an_organization_address_for_a_shared_account_is_refused(
    monkeypatch,
):
    run, dispatch = _dispatch_task(monkeypatch, connection_data=SHARED_ACCOUNT)

    await run(str(ORG_B))

    dispatch.assert_not_awaited()


@pytest.mark.parametrize(
    "organization_id, connection_data",
    [(str(ORG_B), B_PROJECT_ACCOUNT), (None, SHARED_ACCOUNT), (None, {})],
)
async def test_an_event_at_its_own_address_is_dispatched(
    monkeypatch, organization_id, connection_data
):
    run, dispatch = _dispatch_task(monkeypatch, connection_data=connection_data)

    await run(organization_id)

    dispatch.assert_awaited_once()


async def test_the_organization_route_hands_its_organization_to_the_worker():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from oss.src.apis.fastapi.triggers.router import TriggersRouter

    service = SimpleNamespace(verify_signature=AsyncMock(return_value=True))
    task = SimpleNamespace(kiq=AsyncMock())
    router = TriggersRouter(triggers_service=service, dispatch_task=task)
    body = json.dumps(
        {
            "type": "composio.trigger.message",
            "id": "ev_1",
            "metadata": {"trigger_id": "ti_1"},
            "data": {},
        }
    ).encode()
    request = SimpleNamespace(body=AsyncMock(return_value=body), headers={})

    await router.ingest_composio_organization_event(request, organization_id=ORG_A)

    assert service.verify_signature.await_args.kwargs["organization_id"] == ORG_A
    assert task.kiq.await_args.kwargs["organization_id"] == str(ORG_A)

    await router.ingest_composio_event(request)

    assert service.verify_signature.await_args.kwargs["organization_id"] is None
    assert "organization_id" not in task.kiq.await_args.kwargs


async def test_an_organization_without_its_own_project_has_no_event_secret():
    from oss.src.core.triggers.utils import WebhookSecretResolver

    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=True)
    resolver = WebhookSecretResolver(adapter_registry=None, projects=projects)  # type: ignore[arg-type]

    assert await resolver.resolve(organization_id=ORG_A) is None
    assert fake.requests == []


async def test_an_organization_address_accepts_only_its_own_project_signature():
    import base64
    import hashlib
    import hmac
    import time
    from unittest.mock import AsyncMock, MagicMock, patch

    from oss.src.core.triggers.service import TriggersService

    secrets = {ORG_A: "whsec_a", ORG_B: "whsec_b"}
    service = TriggersService(
        adapter_registry=MagicMock(),
        catalog_service=MagicMock(),
        triggers_dao=MagicMock(),
        connections_service=MagicMock(),
        workflows_service=MagicMock(),
    )

    async def _resolve(*, organization_id=None, force_refresh=False):
        return secrets.get(organization_id)

    service.webhook_secret_resolver.resolve = _resolve
    body = b'{"type":"composio.trigger.message"}'

    def _headers(secret: str, webhook_id: str) -> dict:
        timestamp = str(int(time.time()))
        digest = hmac.new(
            secret.encode(),
            f"{webhook_id}.{timestamp}.".encode() + body,
            hashlib.sha256,
        ).digest()
        return {
            "webhook-id": webhook_id,
            "webhook-timestamp": timestamp,
            "webhook-signature": "v1," + base64.b64encode(digest).decode(),
        }

    engine = MagicMock()
    engine.set = AsyncMock(return_value=object())
    with patch("oss.src.core.triggers.service.get_cache_engine", return_value=engine):
        assert await service.verify_signature(
            body=body, headers=_headers("whsec_a", "wh-1"), organization_id=ORG_A
        )
        assert not await service.verify_signature(
            body=body, headers=_headers("whsec_b", "wh-2"), organization_id=ORG_A
        )


@pytest.mark.parametrize("value", ["", 7, {"id": "pr_1"}])
def test_a_malformed_stored_project_is_refused_rather_than_read_as_shared(value):
    with pytest.raises(ProviderScopeRefused):
        ProviderScope.for_connection(
            organization_id=ORG_A, data={PROVIDER_PROJECT_ID_KEY: value}
        )


async def test_replay_ids_are_kept_apart_per_signing_source():
    from unittest.mock import AsyncMock, MagicMock, patch

    from oss.src.core.triggers.service import TriggersService

    service = TriggersService(
        adapter_registry=MagicMock(),
        catalog_service=MagicMock(),
        triggers_dao=MagicMock(),
        connections_service=MagicMock(),
        workflows_service=MagicMock(),
    )
    engine = MagicMock()
    engine.set = AsyncMock(return_value=object())
    with patch("oss.src.core.triggers.service.get_cache_engine", return_value=engine):
        await service._claim_webhook_id("wh-1", organization_id=ORG_A)
        await service._claim_webhook_id("wh-1", organization_id=ORG_B)
        await service._claim_webhook_id("wh-1")
        # A shared-address id shaped like an organization's must not meet its key.
        await service._claim_webhook_id(f"org:{ORG_A}:wh-1")
        await service._claim_webhook_id(f"{ORG_A}:wh-1")

    keys = [call.args[0] for call in engine.set.await_args_list]
    assert len(set(keys)) == 5


async def test_a_cached_mcp_session_is_not_served_to_another_organization(refusals):
    from uuid import uuid4

    from oss.src.core.gateway.connections.dtos import (
        Connection,
        ConnectionProviderKind,
    )
    from oss.src.core.gateways.mcps.dtos import (
        MCPBrokeredAuth,
        MCPCallContext,
        MCPResolvedRoute,
    )
    from oss.src.core.gateways.mcps.providers.composio import ComposioMCPAdapter
    from oss.src.core.gateways.mcps.types import MCPUpstreamError

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/tool_router/session"):
            return httpx.Response(
                201, json={"mcp": {"url": "https://app.composio.test/mcp/trs_1"}}
            )
        return httpx.Response(200, content=b"{}")

    projects, _ = _projects(FakeComposio(), per_organization=False)
    adapter = ComposioMCPAdapter(
        projects=projects, api_url=API, transport=httpx.MockTransport(handler)
    )
    connection = Connection(
        id=uuid4(),
        slug="gmail",
        provider_key=ConnectionProviderKind.COMPOSIO,
        integration_key="gmail",
        flags={"is_active": True, "is_valid": True},
        data={"project_id": str(PROJECT_A), "connected_account_id": "ca_a"},
    )
    route = MCPResolvedRoute(url="composio://composio/gmail/gmail")
    context = MCPCallContext(method="tools/list")

    await adapter.relay(
        route=route,
        auth=MCPBrokeredAuth(connection=connection, organization_id=ORG_A),
        context=context,
        body=b"{}",
        headers={},
    )
    with pytest.raises(MCPUpstreamError) as refused:
        await adapter.relay(
            route=route,
            auth=MCPBrokeredAuth(connection=connection, organization_id=ORG_B),
            context=context,
            body=b"{}",
            headers={},
        )

    assert refused.value.status_code == 403
    assert refusals[0]["organization_id"] == str(ORG_B)


async def test_an_mcp_call_without_a_project_logs_the_organization(monkeypatch):
    from unittest.mock import AsyncMock
    from uuid import uuid4

    from oss.src.core.gateway.connections.dtos import (
        Connection,
        ConnectionProviderKind,
    )
    from oss.src.core.gateways.mcps.dtos import (
        MCPBrokeredAuth,
        MCPCallContext,
        MCPResolvedRoute,
    )
    from oss.src.core.gateways.mcps.providers.composio import ComposioMCPAdapter
    from oss.src.core.gateways.mcps.providers.composio import adapter as adapter_module
    from oss.src.core.gateways.mcps.types import MCPUpstreamError

    lines = []
    monkeypatch.setattr(
        adapter_module.log, "error", lambda message, **fields: lines.append(fields)
    )
    projects, _ = _projects(FakeComposio(), per_organization=True)
    projects.credentials = AsyncMock(
        side_effect=ComposioProjectSetupError("the Composio project store failed")
    )
    adapter = ComposioMCPAdapter(projects=projects, api_url=API)
    connection = Connection(
        id=uuid4(),
        slug="gmail",
        provider_key=ConnectionProviderKind.COMPOSIO,
        integration_key="gmail",
        flags={"is_active": True, "is_valid": True},
        data={"project_id": str(PROJECT_A), "connected_account_id": "ca_a"},
    )
    with pytest.raises(MCPUpstreamError) as refused:
        await adapter.relay(
            route=MCPResolvedRoute(url="composio://composio/gmail/gmail"),
            auth=MCPBrokeredAuth(connection=connection, organization_id=ORG_A),
            context=MCPCallContext(method="tools/list"),
            body=b"{}",
            headers={},
        )

    assert refused.value.status_code == 503
    assert lines == [
        {
            "organization_id": str(ORG_A),
            "reason": "the Composio project store failed",
        }
    ]


async def test_a_store_error_carries_no_key():
    from oss.src.core.secrets.types import SecretStorageError

    class _FailingVault:
        async def get_platform_secret(self, *, organization_id, kind):
            raise SecretStorageError()

        async def create_platform_secret_once(self, *, organization_id, kind, create):
            await create()
            raise SecretStorageError()

    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=True, vault=_FailingVault())

    with pytest.raises(
        ComposioProjectSetupError, match="the Composio project store failed"
    ) as raised_get:
        await projects.project(organization_id=ORG_A)
    assert raised_get.value.__cause__ is None and raised_get.value.__suppress_context__

    # Read succeeds with None so `_create` runs, then the store write fails.
    class _FailingWriteVault(_FailingVault):
        async def get_platform_secret(self, *, organization_id, kind):
            return None

    projects_write, _ = _projects(
        fake, per_organization=True, vault=_FailingWriteVault()
    )
    with pytest.raises(
        ComposioProjectSetupError, match="the Composio project store failed"
    ) as raised_write:
        await projects_write.credentials(
            scope=ProviderScope(organization_id=ORG_A),
            provider_user_id=str(PROJECT_A),
        )
    assert (
        raised_write.value.__cause__ is None and raised_write.value.__suppress_context__
    )
    assert "key-of-" not in str(raised_write.value)


async def test_the_key_is_read_from_the_vault_for_each_call():
    """No process keeps the open key, so a vault that fails stops the next call too."""
    from oss.src.core.secrets.types import SecretStorageError

    projects, vault = _projects(FakeComposio(), per_organization=True)
    vault.put(organization_id=ORG_A, provider_project_id="pr_a", api_key="key-a")
    scope = ProviderScope(organization_id=ORG_A)
    assert (await projects.credentials(scope=scope)).api_key == "key-a"

    async def _fails(*, organization_id, kind):
        raise SecretStorageError()

    vault.get_platform_secret = _fails
    with pytest.raises(ComposioProjectSetupError):
        await projects.credentials(scope=scope)


async def test_a_warm_mcp_session_is_checked_again_before_it_is_used(refusals):
    """Same organization, same connection: a session in the cache is still refused once
    the connection's project no longer belongs to the organization."""
    from uuid import uuid4

    from oss.src.core.gateway.connections.dtos import (
        Connection,
        ConnectionProviderKind,
    )
    from oss.src.core.gateways.mcps.dtos import (
        MCPBrokeredAuth,
        MCPCallContext,
        MCPResolvedRoute,
    )
    from oss.src.core.gateways.mcps.providers.composio import ComposioMCPAdapter
    from oss.src.core.gateways.mcps.types import MCPUpstreamError

    sessions = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/tool_router/session"):
            sessions.append(request)
            return httpx.Response(
                201, json={"mcp": {"url": "https://app.composio.test/mcp/trs_1"}}
            )
        return httpx.Response(200, content=b"{}")

    owners = {PROJECT_A: ORG_A}
    projects = projects_for(shared_api_key=SHARED_KEY, project_organizations=owners)
    adapter = ComposioMCPAdapter(
        projects=projects, api_url=API, transport=httpx.MockTransport(handler)
    )
    connection = Connection(
        id=uuid4(),
        slug="gmail",
        provider_key=ConnectionProviderKind.COMPOSIO,
        integration_key="gmail",
        flags={"is_active": True, "is_valid": True},
        data={"project_id": str(PROJECT_A), "connected_account_id": "ca_a"},
    )
    call = dict(
        route=MCPResolvedRoute(url="composio://composio/gmail/gmail"),
        auth=MCPBrokeredAuth(connection=connection, organization_id=ORG_A),
        context=MCPCallContext(method="tools/list"),
        body=b"{}",
        headers={},
    )

    await adapter.relay(**call)
    owners[PROJECT_A] = ORG_B
    with pytest.raises(MCPUpstreamError) as refused:
        await adapter.relay(**call)

    assert refused.value.status_code == 403
    assert len(sessions) == 1  # the second call never reached the cached session
    assert refusals[0]["other_organization_id"] == str(ORG_B)


async def test_each_address_verifies_with_its_own_project_secret(monkeypatch):
    """The real resolver: one cache entry and one project key per signing source."""
    from types import SimpleNamespace

    from oss.src.core.triggers import utils as triggers_utils
    from oss.src.core.triggers.providers.composio.adapter import (
        ComposioTriggersAdapter,
    )
    from oss.src.core.triggers.utils import WebhookSecretResolver

    cache: Dict[str, str] = {}

    async def _get_cache(*, namespace, key, **_):
        return cache.get(f"{namespace}:{key}")

    async def _set_cache(*, namespace, key, value, **_):
        cache[f"{namespace}:{key}"] = value

    monkeypatch.setattr(
        triggers_utils.env.composio, "webhook_url", "https://api.example.org/events/"
    )
    monkeypatch.setattr(triggers_utils, "get_cache", _get_cache)
    monkeypatch.setattr(triggers_utils, "set_cache", _set_cache)
    # The real encryption, with a test key: the cache must never hold a plain secret.
    from oss.src.utils import crypting

    monkeypatch.setattr(crypting.env.agenta, "crypt_key", "test-only-crypt-key")
    crypting._get_fernet.cache_clear()

    seen_keys: List[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        key = request.headers["x-api-key"]
        seen_keys.append(key)
        return httpx.Response(
            200, json={"items": [{"secret": f"whsec-for-{key}", "webhook_url": "x"}]}
        )

    vault = FakeComposioProjectsVault()
    projects, _ = _projects(FakeComposio(), per_organization=False, vault=vault)
    for organization_id in (ORG_A, ORG_B):
        vault.put(
            organization_id=organization_id,
            provider_project_id=f"pr_{organization_id.hex[-1]}",
            api_key=f"key-{organization_id.hex[-1]}",
        )
    adapter = ComposioTriggersAdapter(
        api_key=SHARED_KEY, projects=projects, api_url=API
    )
    adapter._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    resolver = WebhookSecretResolver(
        adapter_registry=SimpleNamespace(get=lambda _key: adapter), projects=projects
    )

    for _ in range(2):  # cold, then warm
        secret_a = await resolver.resolve(organization_id=ORG_A)
        secret_b = await resolver.resolve(organization_id=ORG_B)
        shared = await resolver.resolve()
        assert secret_a == "whsec-for-key-a"
        assert secret_b == "whsec-for-key-b"
        assert shared == f"whsec-for-{SHARED_KEY}"

    assert sorted(seen_keys) == sorted(["key-a", "key-b", SHARED_KEY])
    assert len(cache) >= 3
    for value in cache.values():
        assert "whsec-for-" not in value
    crypting._get_fernet.cache_clear()


async def test_a_project_without_an_organization_is_refused_and_logged(monkeypatch):
    from oss.src.core.gateway import scope as scope_module

    lines: List[dict] = []
    monkeypatch.setattr(
        scope_module.log, "warning", lambda message, **kw: lines.append(kw)
    )

    class _Access:
        async def project_organization_id(self, *, project_id):
            return None

    monkeypatch.setattr(
        "oss.src.core.access.service.get_access_service", lambda: _Access()
    )

    with pytest.raises(ProviderScopeRefused):
        await scope_module.organization_of(project_id=PROJECT_A)
    with pytest.raises(ProviderScopeRefused):
        ProviderScope.for_connection(
            organization_id=ORG_A, data={PROVIDER_PROJECT_ID_KEY: ""}
        )

    assert [line["reason"] for line in lines] == [
        "the project has no organization",
        "the connection names a malformed project",
    ]
    assert lines[0]["project_id"] == str(PROJECT_A)


async def test_a_reconnected_connection_gets_a_new_mcp_session():
    """A warm session of the shared project is not reused once the same connection
    lives in the organization's project with a new account."""
    from uuid import uuid4

    from oss.src.core.gateway.connections.dtos import (
        Connection,
        ConnectionProviderKind,
    )
    from oss.src.core.gateways.mcps.dtos import (
        MCPBrokeredAuth,
        MCPCallContext,
        MCPResolvedRoute,
    )
    from oss.src.core.gateways.mcps.providers.composio import ComposioMCPAdapter

    sessions: List[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/tool_router/session"):
            sessions.append(request)
            return httpx.Response(
                201, json={"mcp": {"url": "https://app.composio.test/mcp/trs_1"}}
            )
        return httpx.Response(200, content=b"{}")

    vault = FakeComposioProjectsVault()
    vault.put(organization_id=ORG_A, provider_project_id="pr_a", api_key="key-a")
    projects, _ = _projects(FakeComposio(), per_organization=False, vault=vault)
    adapter = ComposioMCPAdapter(
        projects=projects, api_url=API, transport=httpx.MockTransport(handler)
    )
    connection = Connection(
        id=uuid4(),
        slug="gmail",
        provider_key=ConnectionProviderKind.COMPOSIO,
        integration_key="gmail",
        flags={"is_active": True, "is_valid": True},
        data={"project_id": str(PROJECT_A), "connected_account_id": "ca_old"},
    )

    def call():
        return dict(
            route=MCPResolvedRoute(url="composio://composio/gmail/gmail"),
            auth=MCPBrokeredAuth(connection=connection, organization_id=ORG_A),
            context=MCPCallContext(method="tools/list"),
            body=b"{}",
            headers={},
        )

    await adapter.relay(**call())
    connection.data = {
        "project_id": str(PROJECT_A),
        "connected_account_id": "ca_new",
        PROVIDER_PROJECT_ID_KEY: "pr_a",
    }
    await adapter.relay(**call())

    assert [r.headers["x-api-key"] for r in sessions] == [SHARED_KEY, "key-a"]
    assert json.loads(sessions[1].content)["connected_accounts"] == {
        "gmail": ["ca_new"]
    }


async def test_a_refresh_through_the_service_stores_the_new_project(monkeypatch):
    """The service write is what moves a reconnected connection off the shared key."""
    from types import SimpleNamespace
    from uuid import uuid4

    from oss.src.core.gateway.connections import service as service_module
    from oss.src.core.gateway.connections.dtos import (
        Connection,
        ConnectionProviderKind,
    )
    from oss.src.core.gateway.connections.service import ConnectionsService
    from oss.src.core.secrets.dtos import SecretOwner

    monkeypatch.setattr(service_module.env.agenta, "crypt_key", "test-only-key")
    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=True)
    adapter = _connections(fake, projects)
    user_id = UUID("00000000-0000-7000-8000-0000000000ff")
    owner = SecretOwner.for_user(organization_id=ORG_A, user_id=user_id)
    stored = Connection(
        id=uuid4(),
        slug="gmail",
        provider_key=ConnectionProviderKind.COMPOSIO,
        integration_key="gmail",
        flags={"is_active": True, "is_valid": True},
        data={"connected_account_id": "ca_old", "auth_scheme": "oauth"},
        organization_id=ORG_A,
        user_id=user_id,
    )
    updates = []

    async def _get_connection(**_):
        return stored

    async def _update_connection(**kwargs):
        updates.append(kwargs)
        return stored

    service = object.__new__(ConnectionsService)
    service.connections_dao = SimpleNamespace(
        get_connection=_get_connection, update_connection=_update_connection
    )
    service.adapter_registry = SimpleNamespace(get=lambda _key: adapter)

    await service.refresh_connection(
        project_id=PROJECT_A, connection_id=stored.id, owner=owner
    )

    (update,) = updates
    project_id = fake.projects[project_name(ORG_A)]
    assert update["data_update"][PROVIDER_PROJECT_ID_KEY] == project_id
    assert update["provider_connection_id"] == "ca_new"
    assert update["needs_reconnect"] is True  # its automations are set up again


@pytest.mark.parametrize("router_module", ["tools", "triggers"])
async def test_a_refusal_at_the_route_names_who_asked(monkeypatch, router_module):
    import importlib
    from types import SimpleNamespace

    from fastapi import HTTPException

    from oss.src.core.gateway import scope as scope_module

    tools_router = importlib.import_module(
        f"oss.src.apis.fastapi.{router_module}.router"
    )

    lines: List[dict] = []
    monkeypatch.setattr(
        scope_module.log, "warning", lambda message, **kw: lines.append(kw)
    )

    class _Router:
        @tools_router.handle_adapter_exceptions()
        async def call_tool(self, request):
            raise ProviderScopeRefused("the call leaves its organization")

    request = SimpleNamespace(
        state=SimpleNamespace(
            organization_id=str(ORG_A), project_id=str(PROJECT_A), user_id="u-1"
        )
    )
    with pytest.raises(HTTPException) as raised:
        await _Router().call_tool(request)

    assert raised.value.status_code == 403
    (line,) = lines
    assert line["operation"] == "call_tool"
    assert line["organization_id"] == str(ORG_A)
    assert line["project_id"] == str(PROJECT_A)
    assert line["user_id"] == "u-1"


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(307, headers={"location": "https://elsewhere.test/new"}),
        httpx.Response(200, content=b"not json"),
    ],
)
async def test_a_project_creation_answer_that_is_not_a_project_stores_nothing(answer):
    requests: List[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return answer

    client = ComposioOrganizationClient(
        org_api_key=ORG_KEY,
        api_url=API,
        client=httpx.AsyncClient(
            transport=httpx.MockTransport(handler), follow_redirects=True
        ),
    )

    with pytest.raises(ComposioProjectSetupError):
        await client.create_project(name=project_name(ORG_A))
    assert len(requests) == 1


@pytest.mark.parametrize("router_module", ["tools", "triggers"])
@pytest.mark.parametrize(
    "error, status, detail",
    [
        (
            ProviderScopeRefused("x"),
            403,
            "The request was refused for this organization.",
        ),
        (
            ProviderReconnectRequired("x"),
            403,
            "This app must be connected again. Open the integration and choose Reconnect.",
        ),
        (
            ComposioProjectSetupError("x"),
            503,
            "Integrations are not available right now. Try again later.",
        ),
    ],
)
async def test_routes_answer_a_refusal_and_a_setup_failure(
    router_module, error, status, detail
):
    import importlib

    from fastapi import HTTPException

    module = importlib.import_module(f"oss.src.apis.fastapi.{router_module}.router")

    @module.handle_adapter_exceptions()
    async def route():
        raise error

    with pytest.raises(HTTPException) as raised:
        await route()
    assert raised.value.status_code == status
    assert raised.value.detail == detail


@pytest.mark.parametrize(
    "name",
    [
        "create_connection",
        "delete_connection",
        "refresh_connection",
    ],
)
def test_connection_routes_map_provider_refusals(name):
    """The connection routes are where a first-use project is made."""
    import inspect

    from oss.src.apis.fastapi.tools.router import ToolsRouter
    from oss.src.apis.fastapi.triggers.router import TriggersRouter

    for router in (ToolsRouter, TriggersRouter):
        source = inspect.getsource(router)
        assert f"@handle_adapter_exceptions()\n    async def {name}(" in source


@pytest.mark.parametrize("name", ["start_subscription", "stop_subscription"])
def test_trigger_start_and_stop_map_provider_refusals(name):
    import inspect

    from oss.src.apis.fastapi.triggers.router import TriggersRouter

    source = inspect.getsource(TriggersRouter)
    assert f"@handle_adapter_exceptions()\n    async def {name}(" in source


def test_the_composio_client_never_follows_a_redirect():
    from oss.src.core.gateway.providers.composio.client import composio_http_client

    assert composio_http_client().follow_redirects is False


async def test_a_bad_event_key_is_refused_before_the_webhook_is_made(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, MagicMock

    from oss.src.core.triggers.exceptions import AdapterError
    from oss.src.core.triggers.service import TriggersService

    service = TriggersService(
        adapter_registry=MagicMock(),
        catalog_service=MagicMock(),
        triggers_dao=MagicMock(),
        connections_service=MagicMock(),
        workflows_service=MagicMock(),
    )
    service.webhook_secret_resolver.resolve = AsyncMock(return_value="whsec")

    with pytest.raises(AdapterError) as raised:
        await service._trigger_scope(
            project_id=PROJECT_A,
            connection=SimpleNamespace(
                data={PROVIDER_PROJECT_ID_KEY: "pr_a"},
                provider_key=SimpleNamespace(value="composio"),
            ),
            event_key="../other",
        )
    assert raised.value.detail == "The identifier is not valid."
    service.webhook_secret_resolver.resolve.assert_not_awaited()


async def test_a_project_key_never_follows_a_redirect():
    from oss.src.core.gateway.providers.composio.client import composio_http_client

    requests: List[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(307, headers={"location": "https://elsewhere.test/x"})

    client = composio_http_client()
    client._transport = httpx.MockTransport(handler)
    response = await client.post(
        f"{API}/tools/execute/X", headers={"x-api-key": "project-key"}, json={}
    )

    assert response.status_code == 307
    assert [r.url.host for r in requests] == ["backend.composio.test"]


async def test_the_organization_key_is_never_sent_without_https():
    requests: List[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json={"id": "pr_1", "api_key": "k"})

    client = ComposioOrganizationClient(
        org_api_key=ORG_KEY,
        api_url="http://backend.composio.test/api/v3.1",
        client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    )

    with pytest.raises(ComposioProjectSetupError):
        await client.create_project(name=project_name(ORG_A))
    assert requests == []


@pytest.mark.parametrize("per_organization", [True, False])
async def test_a_stored_project_key_is_never_sent_without_https(per_organization):
    """With or without the organization key, a stored project key needs HTTPS."""
    fake = FakeComposio()
    vault = FakeComposioProjectsVault()
    vault.put(organization_id=ORG_A, provider_project_id="pr_a", api_key="key-a")
    projects = projects_for(
        shared_api_key=SHARED_KEY,
        project_organizations=PROJECT_ORGANIZATIONS,
        vault=vault,
        organization_client=(
            ComposioOrganizationClient(
                org_api_key=ORG_KEY, api_url=API, client=fake.client()
            )
            if per_organization
            else None
        ),
        api_url="http://backend.composio.test/api/v3.1",
    )
    tools = ComposioToolsAdapter(
        api_key=SHARED_KEY,
        projects=projects,
        api_url="http://backend.composio.test/api/v3.1",
    )
    tools._client = fake.client()

    with pytest.raises(ComposioProjectSetupError):
        await tools.execute(
            request=_execute_request(user_id=str(PROJECT_A)),
            scope=ProviderScope.for_connection(
                organization_id=ORG_A, data={PROVIDER_PROJECT_ID_KEY: "pr_a"}
            ),
        )
    with pytest.raises(ComposioProjectSetupError):
        await tools.search_capabilities(
            use_cases=["x"],
            user_id=str(PROJECT_A),
            scope=ProviderScope(organization_id=ORG_A),
        )
    assert fake.requests == []


# --------------------------------------------------------------------------- #
# Vault secret validation and placement rules (rules 1, 2, 3, 4, 5, 6, 7)
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    "bad_secret",
    [
        {},
        {"provider_project_id": "pr_a"},
        {"api_key": "key-a"},
        {"provider_project_id": "", "api_key": "key-a"},
        {"provider_project_id": "pr_a", "api_key": ""},
        "not-a-dict",
    ],
)
async def test_an_incomplete_stored_project_secret_is_a_setup_error(bad_secret):
    from oss.src.core.secrets.enums import SecretKind

    vault = FakeComposioProjectsVault()
    vault.rows[(ORG_A, SecretKind.COMPOSIO_PROJECT)] = bad_secret  # type: ignore[assignment]
    projects, _ = _projects(FakeComposio(), per_organization=False, vault=vault)

    with pytest.raises(ComposioProjectSetupError):
        await projects.project(organization_id=ORG_A)


async def test_no_auth_connection_without_project_creates_organization_project_when_on():
    fake = FakeComposio()
    projects, vault = _projects(fake, per_organization=True)

    await _tools(fake, projects).execute(
        request=_execute_request(user_id=str(PROJECT_A), account=""),
        scope=ProviderScope.for_connection(
            organization_id=ORG_A, data={"no_auth": True}
        ),
    )

    assert vault.creations == 1
    project_id = fake.projects[project_name(ORG_A)]
    assert fake.tenant_requests()[-1].headers["x-api-key"] == fake.keys[project_id]


async def test_tool_search_creates_organization_project_on_first_use_when_on():
    fake = FakeComposio()
    projects, vault = _projects(fake, per_organization=True)

    await _tools(fake, projects).search_capabilities(
        use_cases=["send email"],
        user_id=str(PROJECT_A),
        scope=ProviderScope(organization_id=ORG_A),
    )

    assert vault.creations == 1
    project_id = fake.projects[project_name(ORG_A)]
    assert fake.tenant_requests()[-1].headers["x-api-key"] == fake.keys[project_id]


async def test_default_mode_never_creates_a_project_and_uses_shared_or_existing():
    fake = FakeComposio()
    projects, vault = _projects(fake, per_organization=False)

    # Without a stored project: new connection, tool search, no-auth and auth all use shared key.
    await _connections(fake, projects).initiate_connection(
        request=ConnectionRequest(user_id=str(PROJECT_A), integration_key="gmail"),
        scope=ProviderScope(organization_id=ORG_A),
    )
    await _tools(fake, projects).search_capabilities(
        use_cases=["send email"],
        user_id=str(PROJECT_A),
        scope=ProviderScope(organization_id=ORG_A),
    )
    await _tools(fake, projects).execute(
        request=_execute_request(user_id=str(PROJECT_A), account=""),
        scope=ProviderScope.for_connection(
            organization_id=ORG_A, data={"no_auth": True}
        ),
    )
    await _tools(fake, projects).execute(
        request=_execute_request(user_id=str(PROJECT_A), account="ca_old"),
        scope=ProviderScope.for_connection(
            organization_id=ORG_A, data={"connected_account_id": "ca_old"}
        ),
    )
    assert vault.creations == 0
    assert all(r.headers["x-api-key"] == SHARED_KEY for r in fake.requests)

    # Once a stored project exists: non-connection calls use it, shared connections keep shared key.
    vault.put(organization_id=ORG_A, provider_project_id="pr_a", api_key="key-a")
    fake.requests.clear()
    await _tools(fake, projects).search_capabilities(
        use_cases=["send email"],
        user_id=str(PROJECT_A),
        scope=ProviderScope(organization_id=ORG_A),
    )
    assert fake.requests[-1].headers["x-api-key"] == "key-a"

    fake.requests.clear()
    await _tools(fake, projects).execute(
        request=_execute_request(user_id=str(PROJECT_A), account=""),
        scope=ProviderScope.for_connection(
            organization_id=ORG_A, data={"no_auth": True}
        ),
    )
    assert fake.requests[-1].headers["x-api-key"] == SHARED_KEY


async def test_delete_old_connection_still_deletes_locally_when_per_organization_is_on(
    monkeypatch,
):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from uuid import uuid4

    from oss.src.core.gateway.connections.dtos import (
        Connection,
        ConnectionProviderKind,
    )
    from oss.src.core.gateway.connections.service import ConnectionsService

    class _Access:
        async def project_organization_id(self, *, project_id):
            return PROJECT_ORGANIZATIONS.get(project_id)

    monkeypatch.setattr(
        "oss.src.core.access.service.get_access_service", lambda: _Access()
    )
    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=True)
    adapter = _connections(fake, projects)
    old_conn = Connection(
        id=uuid4(),
        slug="gmail-old",
        provider_key=ConnectionProviderKind.COMPOSIO,
        integration_key="gmail",
        flags={"is_active": True, "is_valid": False, "needs_reconnect": True},
        data={"connected_account_id": "ca_old"},
    )
    dao = SimpleNamespace(
        get_connection=AsyncMock(return_value=old_conn),
        delete_connection=AsyncMock(return_value=True),
    )
    service = ConnectionsService(
        connections_dao=dao,
        adapter_registry=SimpleNamespace(get=lambda _key: adapter),
    )

    deleted = await service.delete_connection(
        project_id=PROJECT_A, connection_id=old_conn.id
    )

    assert deleted is True
    dao.delete_connection.assert_awaited_once()
    assert fake.requests == []


async def test_delete_subscription_on_old_connection_still_deletes_locally(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, MagicMock
    from uuid import uuid4

    from oss.src.core.gateway.connections.dtos import (
        Connection,
        ConnectionProviderKind,
    )
    from oss.src.core.triggers.dtos import TriggerSubscription, TriggerSubscriptionData
    from oss.src.core.triggers.service import TriggersService

    class _Access:
        async def project_organization_id(self, *, project_id):
            return PROJECT_ORGANIZATIONS.get(project_id)

    monkeypatch.setattr(
        "oss.src.core.access.service.get_access_service", lambda: _Access()
    )
    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=True)
    adapter = ComposioTriggersAdapter(
        api_key=SHARED_KEY, projects=projects, api_url=API
    )
    adapter._client = fake.client()

    conn_id = uuid4()
    sub_id = uuid4()
    old_conn = Connection(
        id=conn_id,
        slug="gmail-old",
        provider_key=ConnectionProviderKind.COMPOSIO,
        integration_key="gmail",
        flags={"is_active": True, "is_valid": False, "needs_reconnect": True},
        data={"connected_account_id": "ca_old"},
    )
    subscription = TriggerSubscription(
        id=sub_id,
        connection_id=conn_id,
        trigger_id="ti_old",
        data=TriggerSubscriptionData(event_key="GMAIL_NEW_MESSAGE"),
    )
    dao = SimpleNamespace(
        fetch_subscription=AsyncMock(return_value=subscription),
        delete_subscription=AsyncMock(return_value=True),
        mark_subscription_needs_provider_cleanup=AsyncMock(),
    )
    connections_service = SimpleNamespace(
        get_connection=AsyncMock(return_value=old_conn)
    )
    service = TriggersService(
        adapter_registry=SimpleNamespace(get=lambda _key: adapter),
        catalog_service=MagicMock(),
        triggers_dao=dao,
        connections_service=connections_service,
        workflows_service=MagicMock(),
        composio_projects=projects,
    )

    deleted = await service.delete_subscription(
        project_id=PROJECT_A, user_id=uuid4(), subscription_id=sub_id
    )

    assert deleted is True
    dao.delete_subscription.assert_awaited_once()
    dao.mark_subscription_needs_provider_cleanup.assert_awaited_once()
    assert fake.requests == []


async def test_shared_webhook_resolver_returns_none_when_per_organization_is_on(
    monkeypatch,
):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from oss.src.core.triggers import utils as triggers_utils
    from oss.src.core.triggers.utils import WebhookSecretResolver

    get_cache = AsyncMock(return_value="should-not-be-read")
    monkeypatch.setattr(triggers_utils, "get_cache", get_cache)
    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=True)
    adapter = SimpleNamespace(ensure_webhook_subscription=AsyncMock())
    resolver = WebhookSecretResolver(
        adapter_registry=SimpleNamespace(get=lambda _key: adapter),
        projects=projects,
    )

    assert await resolver.resolve() is None
    assert await resolver.resolve(force_refresh=True) is None
    get_cache.assert_not_awaited()
    adapter.ensure_webhook_subscription.assert_not_awaited()


def test_project_key_allowed_ips_env_parsing(monkeypatch):
    from oss.src.utils.env import ComposioConfig

    monkeypatch.delenv("COMPOSIO_PROJECT_KEY_ALLOWED_IPS", raising=False)
    assert ComposioConfig().project_key_allowed_ips == []

    monkeypatch.setenv("COMPOSIO_PROJECT_KEY_ALLOWED_IPS", "  , , ")
    assert ComposioConfig().project_key_allowed_ips == []

    monkeypatch.setenv(
        "COMPOSIO_PROJECT_KEY_ALLOWED_IPS", " 203.0.113.10 , , 198.51.100.0/24 , "
    )
    assert ComposioConfig().project_key_allowed_ips == [
        "203.0.113.10",
        "198.51.100.0/24",
    ]


async def test_organization_client_sends_allowed_ips_only_when_non_empty():
    fake = FakeComposio()
    without_ips = ComposioOrganizationClient(
        org_api_key=ORG_KEY, api_url=API, client=fake.client()
    )
    await without_ips.create_project(name=project_name(ORG_A))
    assert "api_key_allowed_ips" not in json.loads(fake.requests[-1].content)

    with_ips = ComposioOrganizationClient(
        org_api_key=ORG_KEY,
        api_url=API,
        project_key_allowed_ips=["203.0.113.10", " 198.51.100.0/24 ", ""],
        client=fake.client(),
    )
    await with_ips.create_project(name=project_name(ORG_B))
    assert json.loads(fake.requests[-1].content)["api_key_allowed_ips"] == [
        "203.0.113.10",
        "198.51.100.0/24",
    ]


async def test_a_project_key_gets_only_the_rights_agenta_uses():
    fake = FakeComposio()
    client = ComposioOrganizationClient(
        org_api_key=ORG_KEY, api_url=API, client=fake.client()
    )
    await client.create_project(name=project_name(ORG_A))
    assert json.loads(fake.requests[-1].content)["api_key_permissions"] == [
        {"preset": "toolkits", "access": "read"},
        {"preset": "auth_configs", "access": "write"},
        {"preset": "connected_accounts", "access": "read_write"},
        {"preset": "tool_execution", "access": "write"},
        {"preset": "session_management", "access": "write"},
        {"preset": "session_tool_execution", "access": "write"},
        {"preset": "triggers", "access": "write"},
        {"preset": "webhooks", "access": "read_write"},
    ]


def test_needs_reconnect_property_and_tools_usable_message():
    from uuid import uuid4

    from oss.src.core.gateway.connections.dtos import ConnectionProviderKind
    from oss.src.core.tools.dtos import ToolConnection
    from oss.src.core.tools.exceptions import ConnectionInvalidError
    from oss.src.core.tools.service import _usable

    reconnect_conn = ToolConnection(
        id=uuid4(),
        slug="gmail",
        provider_key=ConnectionProviderKind.COMPOSIO,
        integration_key="gmail",
        flags={"is_active": True, "is_valid": False, "needs_reconnect": True},
        data={"connected_account_id": "ca_old"},
    )
    assert reconnect_conn.needs_reconnect is True
    with pytest.raises(ConnectionInvalidError) as raised_reconnect:
        _usable(reconnect_conn, connection_slug="gmail")
    assert (
        raised_reconnect.value.detail
        == "This app must be connected again. Open the integration and choose Reconnect."
    )

    plain_invalid = ToolConnection(
        id=uuid4(),
        slug="gmail",
        provider_key=ConnectionProviderKind.COMPOSIO,
        integration_key="gmail",
        flags={"is_active": True, "is_valid": False},
        data={"connected_account_id": "ca_1"},
    )
    assert plain_invalid.needs_reconnect is False
    with pytest.raises(ConnectionInvalidError) as raised_plain:
        _usable(plain_invalid, connection_slug="gmail")
    assert raised_plain.value.detail == "Please refresh the connection."


async def test_activation_triggers_on_reconnected_hook_only_for_marked_connections():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from uuid import uuid4

    from oss.src.core.gateway.connections.dtos import (
        Connection,
        ConnectionActivation,
        ConnectionProviderKind,
    )
    from oss.src.core.gateway.connections.service import ConnectionsService

    connection = Connection(
        id=uuid4(),
        slug="gmail",
        provider_key=ConnectionProviderKind.COMPOSIO,
        integration_key="gmail",
        flags={"is_active": True, "is_valid": True},
        data={"connected_account_id": "ca_new", PROVIDER_PROJECT_ID_KEY: "pr_a"},
    )
    activate = AsyncMock(
        return_value=ConnectionActivation(connection=connection, reconnected=True)
    )
    service = ConnectionsService(
        connections_dao=SimpleNamespace(activate_connection_by_provider_id=activate),
        adapter_registry=SimpleNamespace(),
    )
    arguments = {"project_id": PROJECT_A, "provider_connection_id": "ca_new"}

    service.on_reconnected = AsyncMock()
    result = await service.activate_connection_by_provider_connection_id(**arguments)
    assert result == connection
    service.on_reconnected.assert_awaited_once_with(
        project_id=PROJECT_A, connection=connection
    )

    # A failing hook is best effort and never fails activation.
    service.on_reconnected = AsyncMock(side_effect=RuntimeError("boom"))
    result = await service.activate_connection_by_provider_connection_id(**arguments)
    assert result == connection

    # An activation that cleared no mark does not call the hook.
    activate.return_value = ConnectionActivation(connection=connection)
    service.on_reconnected = AsyncMock()
    await service.activate_connection_by_provider_connection_id(**arguments)
    service.on_reconnected.assert_not_awaited()

    activate.return_value = None
    result = await service.activate_connection_by_provider_connection_id(**arguments)
    assert result is None


async def test_restore_subscriptions_recreates_active_and_inactive_and_continues_on_error(
    monkeypatch,
):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, MagicMock
    from uuid import uuid4

    from oss.src.core.access.dtos import PrincipalKind, PrincipalRef
    from oss.src.core.gateway.connections.dtos import (
        Connection,
        ConnectionProviderKind,
    )
    from oss.src.core.triggers.dtos import (
        TriggerSubscription,
        TriggerSubscriptionData,
        TriggerSubscriptionFlags,
    )
    from oss.src.core.triggers.service import TriggersService

    class _Access:
        async def project_organization_id(self, *, project_id):
            return PROJECT_ORGANIZATIONS.get(project_id)

    monkeypatch.setattr(
        "oss.src.core.access.service.get_access_service", lambda: _Access()
    )

    conn_id = uuid4()
    creator_1 = uuid4()
    editor_2 = uuid4()
    creator_2 = uuid4()
    principal = PrincipalRef(kind=PrincipalKind.HUMAN, id=creator_1)
    connection = Connection(
        id=conn_id,
        slug="gmail",
        provider_key=ConnectionProviderKind.COMPOSIO,
        integration_key="gmail",
        flags={"is_active": True, "is_valid": True},
        data={"connected_account_id": "ca_new", PROVIDER_PROJECT_ID_KEY: "pr_a"},
    )
    sub_active = TriggerSubscription(
        id=uuid4(),
        connection_id=conn_id,
        trigger_id="ti_old_1",
        name="Active sub",
        description="desc 1",
        tags={"a": "1"},
        meta={"confirmed_revision_id": "rev-1"},
        created_by_id=creator_1,
        updated_by_id=None,
        principal=principal,
        artifact_id=uuid4(),
        data=TriggerSubscriptionData(
            event_key="GMAIL_NEW_MESSAGE", trigger_config={"label": "INBOX"}
        ),
        flags=TriggerSubscriptionFlags(is_active=True, is_valid=True),
    )
    sub_failing = TriggerSubscription(
        id=uuid4(),
        connection_id=conn_id,
        trigger_id="ti_old_fail",
        name="Failing sub",
        created_by_id=creator_1,
        data=TriggerSubscriptionData(event_key="GMAIL_FAIL"),
        flags=TriggerSubscriptionFlags(is_active=True, is_valid=True),
    )
    sub_paused = TriggerSubscription(
        id=uuid4(),
        connection_id=conn_id,
        trigger_id="ti_old_2",
        name="Paused sub",
        created_by_id=creator_2,
        updated_by_id=editor_2,
        principal=principal,
        artifact_id=uuid4(),
        data=TriggerSubscriptionData(event_key="GMAIL_NEW_LABEL"),
        flags=TriggerSubscriptionFlags(is_active=False, is_valid=True),
    )
    sub_no_trigger = TriggerSubscription(
        id=uuid4(),
        connection_id=conn_id,
        trigger_id=None,
        name="No trigger",
        created_by_id=creator_1,
        data=TriggerSubscriptionData(event_key="GMAIL_NONE"),
        flags=TriggerSubscriptionFlags(is_active=True, is_valid=True),
    )

    rows = {s.id: s for s in (sub_active, sub_failing, sub_paused, sub_no_trigger)}
    edited_data = TriggerSubscriptionData(
        event_key="GMAIL_NEW_MESSAGE", trigger_config={"label": "WORK"}
    )
    replaced = []

    async def _fetch(*, project_id, subscription_id):
        return rows[subscription_id]

    async def _replace(*, project_id, expected, trigger_id, provider_account_id):
        assert provider_account_id == "ca_new"
        # A person saves the first automation while its trigger is set up.
        if expected is sub_active:
            rows[sub_active.id] = sub_active.model_copy(update={"data": edited_data})
            return False
        replaced.append((expected, trigger_id))
        return True

    dao = SimpleNamespace(
        query_subscriptions=AsyncMock(return_value=list(rows.values())),
        fetch_subscription=_fetch,
        fetch_subscription_by_trigger_id=AsyncMock(return_value=None),
        replace_trigger_id=_replace,
    )
    status_calls = []

    async def _create_subscription(*, event_key, connected_account_id, **_):
        assert connected_account_id == "ca_new"
        if event_key == "GMAIL_FAIL":
            raise RuntimeError("provider error")
        return f"ti_new_{event_key}"

    async def _set_status(*, trigger_id, enabled, **_):
        status_calls.append((trigger_id, enabled))

    adapter = SimpleNamespace(
        create_subscription=AsyncMock(side_effect=_create_subscription),
        set_subscription_status=AsyncMock(side_effect=_set_status),
        delete_subscription=AsyncMock(),
    )
    service = TriggersService(
        adapter_registry=SimpleNamespace(get=lambda _key: adapter),
        catalog_service=MagicMock(),
        triggers_dao=dao,
        connections_service=SimpleNamespace(
            get_connection=AsyncMock(return_value=connection)
        ),
        workflows_service=MagicMock(),
        composio_projects=_projects(FakeComposio(), per_organization=False)[0],
    )
    service.webhook_secret_resolver.resolve = AsyncMock(return_value="whsec_a")

    await service.restore_subscriptions(project_id=PROJECT_A, connection=connection)

    assert status_calls == [
        ("ti_new_GMAIL_NEW_MESSAGE", True),
        ("ti_new_GMAIL_NEW_MESSAGE", True),
        ("ti_new_GMAIL_NEW_LABEL", False),
    ]
    assert [(row.id, trigger_id) for row, trigger_id in replaced] == [
        (sub_active.id, "ti_new_GMAIL_NEW_MESSAGE"),
        (sub_paused.id, "ti_new_GMAIL_NEW_LABEL"),
    ]
    # The edited automation is set up again from the edit.
    configs = [
        call.kwargs["trigger_config"]
        for call in adapter.create_subscription.await_args_list
        if call.kwargs["event_key"] == "GMAIL_NEW_MESSAGE"
    ]
    assert configs == [{"label": "INBOX"}, {"label": "WORK"}]

    # Personal connections have no subscriptions: does not query DAO.
    dao.query_subscriptions.reset_mock()
    personal_conn = connection.model_copy(
        update={"organization_id": ORG_A, "user_id": uuid4()}
    )
    await service.restore_subscriptions(project_id=PROJECT_A, connection=personal_conn)
    dao.query_subscriptions.assert_not_awaited()


@pytest.mark.parametrize("in_use", [False, True])
async def test_a_restore_that_was_overtaken_leaves_no_unused_trigger(
    automation, in_use
):
    from unittest.mock import AsyncMock

    current = automation.stored
    # Deleted while its trigger was made. A new automation may have the trigger already.
    automation.dao.fetch_subscription.side_effect = [current, None]
    automation.dao.fetch_subscription_by_trigger_id = AsyncMock(
        return_value=current if in_use else None
    )
    automation.dao.replace_trigger_id = AsyncMock(return_value=False)

    await automation.service._restore_subscription(
        project_id=PROJECT_A,
        subscription_id=current.id,
        connection_id=current.connection_id,
    )

    deleted = [
        call.kwargs["trigger_id"]
        for call in automation.adapter.delete_subscription.await_args_list
    ]
    assert deleted == ([] if in_use else ["ti_new"])


@pytest.mark.parametrize("area", ["tools", "triggers"])
async def test_a_setup_failure_logs_who_asked(monkeypatch, area):
    from importlib import import_module
    from types import SimpleNamespace

    from fastapi import HTTPException

    from oss.src.core.gateway import scope as scope_module

    router = import_module(f"oss.src.apis.fastapi.{area}.router")
    lines = []
    monkeypatch.setattr(
        scope_module.log, "error", lambda message, **fields: lines.append(fields)
    )

    @router.handle_adapter_exceptions()
    async def connect(request):
        raise ComposioProjectSetupError("project creation took too long")

    request = SimpleNamespace(
        state=SimpleNamespace(
            organization_id=ORG_A, project_id=PROJECT_A, user_id="user-1"
        )
    )
    with pytest.raises(HTTPException) as raised:
        await connect(request)

    assert raised.value.status_code == 503
    assert lines == [
        {
            "operation": "connect",
            "organization_id": str(ORG_A),
            "project_id": str(PROJECT_A),
            "user_id": "user-1",
            "reason": "project creation took too long",
        }
    ]


async def test_the_mark_runs_again_after_a_failure_and_after_a_success():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from oss.src.core.gateway.connections.service import ConnectionsService

    mark = AsyncMock(side_effect=[RuntimeError("store down"), 3, 1])
    service = ConnectionsService(
        connections_dao=SimpleNamespace(mark_shared_connections_for_reconnect=mark),
        adapter_registry=SimpleNamespace(),
    )
    await service.mark_shared_connections_for_reconnect(waits_seconds=(0, 0, 0))
    assert mark.await_count == 3


async def test_a_restore_and_an_edit_of_one_subscription_take_turns(monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from unittest.mock import MagicMock
    from uuid import uuid4

    from oss.src.core.triggers import service as service_module

    held = {}

    async def _acquire(*, namespace, key, project_id, ttl, strict):
        if key in held:
            return None
        held[key] = "owner"
        return "owner"

    async def _release(*, namespace, key, project_id, owner):
        del held[key]

    monkeypatch.setattr(service_module, "acquire_lock", _acquire)
    monkeypatch.setattr(service_module, "release_lock", _release)
    monkeypatch.setattr(service_module, "_TURN_POLL_SECONDS", 0)

    def _service(per_organization):
        projects, _ = _projects(FakeComposio(), per_organization=per_organization)
        return service_module.TriggersService(
            adapter_registry=MagicMock(),
            catalog_service=MagicMock(),
            triggers_dao=MagicMock(),
            connections_service=MagicMock(),
            workflows_service=MagicMock(),
            composio_projects=projects,
        )

    async def _run(service):
        steps = []

        @service_module._takes_turns
        async def change(self, *, project_id, subscription, name):
            steps.append(f"{name} start")
            await asyncio.sleep(0.01)
            steps.append(f"{name} end")

        subscription = SimpleNamespace(id=uuid4())
        await asyncio.gather(
            *(
                change(
                    service, project_id=PROJECT_A, subscription=subscription, name=name
                )
                for name in ("restore", "edit")
            )
        )
        return steps

    assert await _run(_service(True)) == [
        "restore start",
        "restore end",
        "edit start",
        "edit end",
    ]
    assert held == {}
    # A deployment with one shared project takes no lock.
    assert (await _run(_service(False)))[:2] == ["restore start", "edit start"]

    # A lock store that is down does not stop the change.
    async def _down(**_):
        raise ConnectionError("lock store down")

    monkeypatch.setattr(service_module, "acquire_lock", _down)
    assert len(await _run(_service(True))) == 4


def test_changes_of_a_subscription_take_turns():
    from oss.src.core.triggers.service import TriggersService

    for name in (
        "edit_subscription",
        "set_subscription_active",
        "_set_valid",
        "_restore_subscription",
    ):
        assert hasattr(getattr(TriggersService, name), "__wrapped__"), name


async def test_a_creation_that_takes_too_long_is_a_setup_error(monkeypatch):
    import asyncio

    monkeypatch.setattr(projects_module, "_CREATE_DEADLINE_SECONDS", 0.01)
    fake = FakeComposio()
    projects, vault = _projects(fake, per_organization=True)

    async def _never(**_):
        await asyncio.Event().wait()

    monkeypatch.setattr(projects._organization_client, "create_project", _never)
    with pytest.raises(ComposioProjectSetupError, match="too long"):
        await projects.credentials(scope=ProviderScope(organization_id=ORG_A))
    assert vault.rows == {}


async def test_only_a_few_projects_are_made_at_the_same_time():
    import asyncio
    from uuid import uuid4

    running = []
    most = []

    class _SlowVault(FakeComposioProjectsVault):
        async def create_platform_secret_once(self, **kwargs):
            running.append(1)
            most.append(len(running))
            await asyncio.sleep(0.01)
            running.pop()
            return await super().create_platform_secret_once(**kwargs)

    projects, _ = _projects(FakeComposio(), per_organization=True, vault=_SlowVault())
    await asyncio.gather(
        *(
            projects.credentials(scope=ProviderScope(organization_id=uuid4()))
            for _ in range(10)
        )
    )
    assert len(most) == 10
    assert max(most) == projects_module._MAX_PARALLEL_CREATIONS


def test_routers_wires_vault_allowed_ips_and_reconnect_hook():
    from pathlib import Path

    source = (
        Path(__file__).resolve().parents[5] / "entrypoints" / "routers.py"
    ).read_text()
    assert "composio_projects.dao" not in source
    assert "vault=vault_service," in source
    assert "project_key_allowed_ips=env.composio.project_key_allowed_ips," in source
    assert (
        "connections_service.on_reconnected = triggers_service.restore_subscriptions"
        in source
    )


@pytest.mark.parametrize("project_per_organization", [True, False])
async def test_lifespan_marks_connections_or_registers_shared_webhook(
    monkeypatch, project_per_organization
):
    import asyncio
    import importlib
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, patch

    with patch("alembic.script.ScriptDirectory.from_config", return_value=object()):
        routers = importlib.import_module("entrypoints.routers")

    monkeypatch.setattr(
        routers, "_transactions_engine", SimpleNamespace(close=AsyncMock())
    )
    monkeypatch.setattr(
        routers, "_analytics_engine", SimpleNamespace(close=AsyncMock())
    )
    monkeypatch.setattr(routers, "_streams_engine", SimpleNamespace(close=AsyncMock()))
    monkeypatch.setattr(routers, "_lock_engine", object())
    monkeypatch.setattr(
        routers,
        "_triggers_broker",
        SimpleNamespace(startup=AsyncMock(), shutdown=AsyncMock()),
    )
    monkeypatch.setattr(
        routers,
        "_channels_inbox_broker",
        SimpleNamespace(startup=AsyncMock(), shutdown=AsyncMock()),
    )
    monkeypatch.setattr(routers, "_composio_adapters", {})
    monkeypatch.setattr(routers, "_composio_connections_adapters", {})
    monkeypatch.setattr(routers, "_composio_triggers_adapters", {})
    monkeypatch.setattr(routers, "composio_projects", None)
    monkeypatch.setattr(routers.env.store, "bucket", None)
    monkeypatch.setattr(
        routers.env,
        "composio",
        SimpleNamespace(
            enabled=True, project_per_organization=project_per_organization
        ),
    )
    monkeypatch.setattr(routers, "check_for_new_core_migrations", AsyncMock())
    monkeypatch.setattr(routers, "check_for_new_tracing_migrations", AsyncMock())
    monkeypatch.setattr(routers, "check_data_keys", AsyncMock())
    monkeypatch.setattr(routers, "warn_deprecated_env_vars", lambda: None)
    monkeypatch.setattr(routers, "validate_required_env_vars", lambda: None)
    monkeypatch.setattr(routers, "validate_platform_runtime_key", lambda: None)
    monkeypatch.setattr(routers, "validate_private_port_keys", lambda: None)
    monkeypatch.setattr(routers, "orphan_sweep_loop", AsyncMock())
    monkeypatch.setattr(routers, "attachment_sweep_loop", AsyncMock())

    mark_mock = AsyncMock(return_value=2)
    webhook_mock = AsyncMock()
    monkeypatch.setattr(
        routers.connections_service, "mark_shared_connections_for_reconnect", mark_mock
    )
    monkeypatch.setattr(
        routers.triggers_service, "ensure_webhook_registered", webhook_mock
    )

    async with routers.lifespan():
        await asyncio.sleep(0)  # lets the background task start

    if project_per_organization:
        mark_mock.assert_awaited_once()
        webhook_mock.assert_not_awaited()
    else:
        mark_mock.assert_not_awaited()
        webhook_mock.assert_awaited_once()


async def test_parallel_first_calls_share_one_creation_and_one_store_call():
    import asyncio

    fake = FakeComposio()
    release = asyncio.Event()

    class _SlowVault(FakeComposioProjectsVault):
        store_calls = 0

        async def create_platform_secret_once(self, **kwargs):
            self.store_calls += 1
            await release.wait()
            return await super().create_platform_secret_once(**kwargs)

    vault = _SlowVault()
    projects, _ = _projects(fake, per_organization=True, vault=vault)
    scope = ProviderScope(organization_id=ORG_A)
    calls = [asyncio.create_task(projects.credentials(scope=scope)) for _ in range(20)]
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    # A caller that goes away does not stop the creation the others wait for.
    calls[0].cancel()
    release.set()
    results = await asyncio.gather(*calls, return_exceptions=True)

    assert isinstance(results[0], asyncio.CancelledError)
    assert {r.provider_project_id for r in results[1:]} == {"pr_1"}
    assert vault.store_calls == 1
    assert vault.creations == 1


async def test_a_failed_creation_is_not_repeated_at_once(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(projects_module.time, "monotonic", lambda: now[0])
    fake = FakeComposio(conflict_on_create=True)
    projects, _ = _projects(fake, per_organization=True)

    for _ in range(3):
        with pytest.raises(ComposioProjectSetupError):
            await projects.credentials(scope=ProviderScope(organization_id=ORG_A))
    assert len(fake.requests) == 1

    # Another organization is not held back, and the wait ends.
    with pytest.raises(ComposioProjectSetupError):
        await projects.credentials(scope=ProviderScope(organization_id=ORG_B))
    now[0] += projects_module._CREATE_RETRY_SECONDS + 1
    with pytest.raises(ComposioProjectSetupError):
        await projects.credentials(scope=ProviderScope(organization_id=ORG_A))
    assert len(fake.requests) == 3


@pytest.fixture
def automation(monkeypatch):
    """A service with one automation whose trigger is on another account than its
    connection, as after a restore that failed."""
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, MagicMock
    from uuid import uuid4

    from oss.src.core.gateway.connections.dtos import (
        Connection,
        ConnectionProviderKind,
    )
    from oss.src.core.triggers import service as service_module
    from oss.src.core.triggers.dtos import (
        TriggerSubscription,
        TriggerSubscriptionData,
        TriggerSubscriptionFlags,
    )

    class _Access:
        async def project_organization_id(self, *, project_id):
            return PROJECT_ORGANIZATIONS.get(project_id)

    monkeypatch.setattr(
        "oss.src.core.access.service.get_access_service", lambda: _Access()
    )
    connection = Connection(
        id=uuid4(),
        slug="gmail",
        provider_key=ConnectionProviderKind.COMPOSIO,
        integration_key="gmail",
        flags={"is_active": True, "is_valid": True},
        data={"connected_account_id": "ca_new", PROVIDER_PROJECT_ID_KEY: "pr_a"},
    )
    stored = TriggerSubscription(
        id=uuid4(),
        connection_id=connection.id,
        trigger_id="ti_old",
        provider_account_id="ca_old",
        name="Mail",
        data=TriggerSubscriptionData(event_key="GMAIL_NEW_MESSAGE"),
        flags=TriggerSubscriptionFlags(is_active=True, is_valid=True),
    )
    adapter = SimpleNamespace(
        create_subscription=AsyncMock(return_value="ti_new"),
        set_subscription_status=AsyncMock(),
        delete_subscription=AsyncMock(),
    )
    dao = SimpleNamespace(
        fetch_subscription=AsyncMock(return_value=stored),
        edit_subscription=AsyncMock(return_value=stored),
        fetch_subscription_by_trigger_id=AsyncMock(return_value=None),
    )
    service = service_module.TriggersService(
        adapter_registry=SimpleNamespace(get=lambda _key: adapter),
        catalog_service=MagicMock(),
        triggers_dao=dao,
        connections_service=SimpleNamespace(
            get_connection=AsyncMock(return_value=connection)
        ),
        workflows_service=MagicMock(),
        composio_projects=_projects(FakeComposio(), per_organization=False)[0],
    )
    service.webhook_secret_resolver.resolve = AsyncMock(return_value="whsec")
    service._validate_references = AsyncMock(return_value=None)
    service._confirmed_meta = AsyncMock(return_value=None)
    return SimpleNamespace(service=service, stored=stored, adapter=adapter, dao=dao)


async def _save_unchanged(automation):
    from uuid import uuid4

    from oss.src.core.access.dtos import PrincipalKind, PrincipalRef
    from oss.src.core.triggers.dtos import TriggerSubscriptionEdit

    stored = automation.stored
    return await automation.service.edit_subscription(
        project_id=PROJECT_A,
        user_id=uuid4(),
        subscription=TriggerSubscriptionEdit(
            id=stored.id,
            connection_id=stored.connection_id,
            name=stored.name,
            data=stored.data,
            flags=stored.flags,
        ),
        principal=PrincipalRef(kind=PrincipalKind.HUMAN, id=uuid4()),
    )


async def test_an_unchanged_save_sets_up_a_trigger_that_is_on_another_account(
    automation,
):
    await _save_unchanged(automation)

    call = automation.adapter.create_subscription.await_args.kwargs
    assert call["connected_account_id"] == "ca_new"
    written = automation.dao.edit_subscription.await_args.kwargs
    assert written["trigger_id"] == "ti_new"
    assert written["provider_account_id"] == "ca_new"
    deleted = automation.adapter.delete_subscription.await_args.kwargs
    assert deleted["trigger_id"] == "ti_old"


async def test_an_unchanged_save_of_a_trigger_on_its_account_calls_no_provider(
    automation,
):
    automation.dao.fetch_subscription.return_value = automation.stored.model_copy(
        update={"provider_account_id": "ca_new"}
    )
    await _save_unchanged(automation)

    automation.adapter.create_subscription.assert_not_awaited()
    assert "trigger_id" not in automation.dao.edit_subscription.await_args.kwargs


async def test_a_refresh_sets_up_a_trigger_that_is_on_another_account(automation):
    from uuid import uuid4

    await automation.service.refresh_subscription(
        project_id=PROJECT_A, user_id=uuid4(), subscription_id=automation.stored.id
    )

    status = automation.adapter.set_subscription_status.await_args.kwargs
    assert (status["trigger_id"], status["enabled"]) == ("ti_new", True)
    written = automation.dao.edit_subscription.await_args.kwargs
    assert written["trigger_id"] == "ti_new"
    assert written["provider_account_id"] == "ca_new"


def test_the_provider_account_is_in_no_answer(automation):
    stored = automation.stored
    assert "ca_old" not in stored.model_dump_json()
    assert "provider_account_id" not in json.dumps(type(stored).model_json_schema())


async def test_a_held_lock_refuses_a_change_but_never_a_stop(monkeypatch, automation):
    from uuid import uuid4

    from oss.src.core.triggers import service as service_module
    from oss.src.core.triggers.exceptions import SubscriptionBusyError

    async def _held(**_):
        return None

    monkeypatch.setattr(service_module, "acquire_lock", _held)
    monkeypatch.setattr(service_module, "_TURN_WAIT_SECONDS", 0)
    automation.service._changes_take_turns = True

    with pytest.raises(SubscriptionBusyError):
        await _save_unchanged(automation)
    with pytest.raises(SubscriptionBusyError):
        await automation.service._restore_subscription(
            project_id=PROJECT_A,
            subscription_id=automation.stored.id,
            connection_id=automation.stored.connection_id,
        )
    automation.adapter.create_subscription.assert_not_awaited()

    await automation.service.set_subscription_active(
        project_id=PROJECT_A,
        user_id=uuid4(),
        subscription_id=automation.stored.id,
        is_active=False,
    )
    written = automation.dao.edit_subscription.await_args.kwargs
    assert written["subscription"].flags.is_active is False


async def test_a_busy_automation_answers_409():
    from fastapi import HTTPException

    from oss.src.apis.fastapi.triggers.router import handle_adapter_exceptions
    from oss.src.core.triggers.exceptions import SubscriptionBusyError

    @handle_adapter_exceptions()
    async def route():
        raise SubscriptionBusyError()

    with pytest.raises(HTTPException) as raised:
        await route()
    assert raised.value.status_code == 409


async def test_an_organization_webhook_needs_a_public_address(monkeypatch):
    from unittest.mock import AsyncMock, MagicMock

    from oss.src.core.triggers import utils as utils_module

    projects, vault = _projects(FakeComposio(), per_organization=True)
    vault.put(organization_id=ORG_A, provider_project_id="pr_a", api_key="key-a")
    adapter = MagicMock()
    adapter.ensure_webhook_subscription = AsyncMock()
    registry = MagicMock()
    registry.get.return_value = adapter
    monkeypatch.setattr(utils_module.env.composio, "webhook_url", None)
    monkeypatch.setattr(utils_module.env.agenta, "api_url", "http://localhost/api")
    resolver = utils_module.WebhookSecretResolver(
        adapter_registry=registry, projects=projects
    )

    assert resolver.has_public_address() is False
    assert await resolver.resolve(organization_id=ORG_A) is None
    adapter.ensure_webhook_subscription.assert_not_awaited()


async def test_a_full_creation_queue_is_a_setup_error(monkeypatch):
    monkeypatch.setattr(projects_module, "_CREATION_SLOT_WAIT_SECONDS", 0.01)
    fake = FakeComposio()
    projects, _ = _projects(fake, per_organization=True)
    for _ in range(projects_module._MAX_PARALLEL_CREATIONS):
        await projects._creation_slots.acquire()

    with pytest.raises(ComposioProjectSetupError, match="too many"):
        await projects.credentials(scope=ProviderScope(organization_id=ORG_A))
    assert fake.requests == []


@pytest.mark.parametrize("new_account", ["ca_second", "ca_first"])
async def test_a_new_account_in_the_same_project_asks_for_a_restore(
    monkeypatch, new_account
):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from uuid import uuid4

    from oss.src.core.gateway.connections import service as service_module
    from oss.src.core.gateway.connections.dtos import (
        Connection,
        ConnectionProviderKind,
        ConnectionRefreshResponse,
    )

    monkeypatch.setattr(service_module.env.agenta, "crypt_key", "test-only-key")
    monkeypatch.setattr(
        service_module, "organization_of", AsyncMock(return_value=ORG_A)
    )
    stored = Connection(
        id=uuid4(),
        slug="gmail",
        provider_key=ConnectionProviderKind.COMPOSIO,
        integration_key="gmail",
        flags={"is_active": True, "is_valid": True},
        data={"connected_account_id": "ca_first", PROVIDER_PROJECT_ID_KEY: "pr_a"},
    )
    adapter = SimpleNamespace(
        refresh_connection=AsyncMock(
            return_value=ConnectionRefreshResponse(
                id=new_account, is_valid=False, provider_project_id="pr_a"
            )
        )
    )
    dao = SimpleNamespace(
        get_connection=AsyncMock(return_value=stored),
        update_connection=AsyncMock(return_value=stored),
    )
    service = service_module.ConnectionsService(
        connections_dao=dao, adapter_registry=SimpleNamespace(get=lambda _key: adapter)
    )
    await service.refresh_connection(project_id=PROJECT_A, connection_id=stored.id)

    marked = dao.update_connection.await_args.kwargs["needs_reconnect"]
    assert marked is (new_account == "ca_second")


@pytest.mark.parametrize(
    "trigger_account, matches", [("ca_now", True), ("ca_before", False), (None, False)]
)
async def test_an_event_of_another_account_of_the_connection_is_refused(
    monkeypatch, trigger_account, matches
):
    class _Access:
        async def project_organization_id(self, *, project_id):
            return PROJECT_ORGANIZATIONS.get(project_id)

    monkeypatch.setattr(
        "oss.src.core.access.service.get_access_service", lambda: _Access()
    )
    data = {"connected_account_id": "ca_now", PROVIDER_PROJECT_ID_KEY: "pr_a"}
    assert (
        await triggers_worker.event_source_matches(
            organization_id=str(ORG_A),
            project_id=PROJECT_A,
            connection_data=data,
            trigger_account_id=trigger_account,
        )
        is matches
    )
    # In the shared project no account is stored with a trigger.
    assert await triggers_worker.event_source_matches(
        organization_id=None,
        project_id=PROJECT_A,
        connection_data={"connected_account_id": "ca_now"},
    )


@pytest.mark.parametrize("change", ["save", "refresh"])
@pytest.mark.parametrize("new_trigger", ["ti_new", "ti_old"])
async def test_a_change_that_ends_after_a_stop_does_not_undo_it(
    automation, change, new_trigger
):
    from uuid import uuid4

    from oss.src.core.triggers.exceptions import SubscriptionBusyError

    automation.adapter.create_subscription.return_value = new_trigger
    automation.dao.edit_subscription.side_effect = SubscriptionBusyError()

    with pytest.raises(SubscriptionBusyError):
        if change == "save":
            await _save_unchanged(automation)
        else:
            await automation.service.refresh_subscription(
                project_id=PROJECT_A,
                user_id=uuid4(),
                subscription_id=automation.stored.id,
            )

    written = automation.dao.edit_subscription.await_args.kwargs
    assert written["unless_stopped_since"] is automation.stored
    if new_trigger == "ti_new":
        deleted = automation.adapter.delete_subscription.await_args.kwargs
        assert deleted["trigger_id"] == "ti_new"
    else:
        status = automation.adapter.set_subscription_status.await_args.kwargs
        assert (status["trigger_id"], status["enabled"]) == ("ti_old", False)


async def test_a_save_that_only_starts_does_not_undo_a_stop(automation):
    from oss.src.core.triggers.exceptions import SubscriptionBusyError

    paused = automation.stored.model_copy(deep=True)
    paused.provider_account_id = "ca_new"
    paused.flags.is_active = False
    automation.dao.fetch_subscription.return_value = paused
    automation.dao.edit_subscription.side_effect = SubscriptionBusyError()

    with pytest.raises(SubscriptionBusyError):
        await _save_unchanged(automation)

    automation.adapter.create_subscription.assert_not_awaited()
    calls = automation.adapter.set_subscription_status.await_args_list
    assert [call.kwargs["enabled"] for call in calls] == [True, False]


@pytest.mark.parametrize(
    "url, public",
    [
        ("https://api.example.org/events/", True),
        ("https://8.8.8.8/events/", True),
        ("http://api.example.org/events/", False),
        ("https://localhost:8000/events/", False),
        ("https://api.localhost/events/", False),
        ("https://127.0.0.1/events/", False),
        ("https://10.0.0.4/events/", False),
        ("https://[::1]/events/", False),
        ("https:///events/", False),
    ],
)
def test_the_webhook_address_must_be_public_https(monkeypatch, url, public):
    from oss.src.core.triggers import utils as utils_module

    monkeypatch.setattr(utils_module.env.composio, "webhook_url", url)
    resolver = utils_module.WebhookSecretResolver(adapter_registry=None)
    assert resolver.has_public_address() is public


async def test_a_webhook_at_another_address_refuses_a_setup_and_verifies_events(
    monkeypatch,
):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from oss.src.core.triggers import utils as utils_module
    from oss.src.core.triggers.dtos import TriggerWebhookRegistration
    from oss.src.core.triggers.exceptions import WebhookAddressError
    from oss.src.utils import crypting

    cache: Dict[str, str] = {}

    async def _get_cache(*, key, **_):
        return cache.get(key)

    async def _set_cache(*, key, value, **_):
        cache[key] = value

    monkeypatch.setattr(utils_module, "get_cache", _get_cache)
    monkeypatch.setattr(utils_module, "set_cache", _set_cache)
    monkeypatch.setattr(crypting.env.agenta, "crypt_key", "test-only-crypt-key")
    crypting._get_fernet.cache_clear()
    base = "https://new.example.org/events/"
    monkeypatch.setattr(utils_module.env.composio, "webhook_url", base)
    projects, vault = _projects(FakeComposio(), per_organization=True)
    vault.put(organization_id=ORG_A, provider_project_id="pr_a", api_key="key-a")

    def _at(url):
        return TriggerWebhookRegistration(secret="whsec", webhook_url=url)

    ensure = AsyncMock(return_value=_at(f"https://old.example.org/events/{ORG_A}/"))
    adapter = SimpleNamespace(ensure_webhook_subscription=ensure)
    resolver = utils_module.WebhookSecretResolver(
        adapter_registry=SimpleNamespace(get=lambda _key: adapter), projects=projects
    )

    with pytest.raises(WebhookAddressError):
        await resolver.resolve(organization_id=ORG_A, for_setup=True)
    # An event that arrives through the older address is still verified.
    assert await resolver.resolve(organization_id=ORG_A) == "whsec"

    # Composio names no address, so nobody knows where the events go.
    ensure.return_value = _at(None)
    with pytest.raises(WebhookAddressError):
        await resolver.resolve(organization_id=ORG_A, for_setup=True)

    ensure.return_value = _at(f"{base}{ORG_A}/")
    assert await resolver.resolve(organization_id=ORG_A, for_setup=True) == "whsec"
    # Changed again at Composio. A setup asks every time, so the next one is refused; an
    # event is verified from the cache.
    ensure.return_value = _at(f"https://old.example.org/events/{ORG_A}/")
    with pytest.raises(WebhookAddressError):
        await resolver.resolve(organization_id=ORG_A, for_setup=True)
    ensure.reset_mock()
    assert await resolver.resolve(organization_id=ORG_A) == "whsec"
    ensure.assert_not_awaited()
    assert not [value for value in cache.values() if "whsec" in value]
    crypting._get_fernet.cache_clear()


@pytest.mark.parametrize("value", [7, {"id": "ca"}, ["ca"], True])
def test_an_older_meta_value_of_another_type_is_not_an_account(value):
    from types import SimpleNamespace

    from oss.src.dbs.postgres.triggers.mappings import stored_provider_account_id

    row = SimpleNamespace(meta={"provider_account_id": value})
    assert stored_provider_account_id(row) is None
    row.meta = {"provider_account_id": "ca_1"}
    assert stored_provider_account_id(row) == "ca_1"
