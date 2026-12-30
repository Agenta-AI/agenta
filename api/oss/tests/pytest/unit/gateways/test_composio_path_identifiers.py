"""Every identifier in a Composio URL path stays one path segment."""

from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest

from oss.src.core.gateway.catalog.providers.composio.adapter import (
    ComposioCatalogAdapter,
)
from oss.src.core.gateway.connections.dtos import ConnectionRequest
from oss.src.core.gateway.connections.exceptions import (
    AdapterError as ConnectionAdapterError,
)
from oss.src.core.gateway.connections.providers.composio.adapter import (
    ComposioConnectionsAdapter,
)
from oss.src.core.gateway.providers.composio.projects import ComposioOrganizationClient
from oss.src.core.tools.dtos import ToolExecutionRequest
from oss.src.core.tools.exceptions import AdapterError as ToolAdapterError
from oss.src.core.tools.providers.composio.adapter import ComposioToolsAdapter
from oss.src.core.triggers.exceptions import AdapterError as TriggerAdapterError
from oss.src.core.triggers.providers.composio.adapter import ComposioTriggersAdapter
from oss.tests.pytest.utils.composio import (
    TEST_ORGANIZATION_ID,
    FakeComposioProjectsVault,
    organization_scope,
    projects_for,
    scope_for,
)

_API_URL = "https://provider.test/api/v3"


_PROJECT_ID = "pr_1"


def _scope():
    return scope_for(data={"provider_project_id": _PROJECT_ID})


def _connect(adapter, value):
    return adapter.initiate_connection(
        request=ConnectionRequest(user_id=str(uuid4()), integration_key=value),
        scope=organization_scope(),
    )


def _execute(adapter, value):
    return adapter.execute(
        request=ToolExecutionRequest(
            integration_key="app",
            action_key="action",
            provider_action_id=value,
            toolkit_version="1",
        ),
        scope=_scope(),
    )


def _create_subscription(adapter, value):
    return adapter.create_subscription(
        project_id=uuid4(),
        event_key=value,
        connected_account_id="ca_1",
        trigger_config={},
        scope=_scope(),
    )


# (adapter, its error, the call with the identifier, the path of a valid identifier)
_CALLS = {
    "connect": (
        ComposioConnectionsAdapter,
        ConnectionAdapterError,
        _connect,
        "/toolkits/{}",
    ),
    "connection_status": (
        ComposioConnectionsAdapter,
        ConnectionAdapterError,
        lambda a, v: a.get_connection_status(provider_connection_id=v, scope=_scope()),
        "/connected_accounts/{}",
    ),
    "refresh_connection": (
        ComposioConnectionsAdapter,
        ConnectionAdapterError,
        lambda a, v: a.refresh_connection(provider_connection_id=v, scope=_scope()),
        "/connected_accounts/{}/refresh",
    ),
    "revoke_connection": (
        ComposioConnectionsAdapter,
        ConnectionAdapterError,
        lambda a, v: a.revoke_connection(provider_connection_id=v, scope=_scope()),
        "/connected_accounts/{}",
    ),
    "catalog_integration": (
        ComposioCatalogAdapter,
        ConnectionAdapterError,
        lambda a, v: a.get_integration(integration_key=v),
        "/toolkits/{}",
    ),
    "tool_integration": (
        ComposioToolsAdapter,
        ToolAdapterError,
        lambda a, v: a.get_integration(integration_key=v),
        "/toolkits/{}",
    ),
    "toolkit_version": (
        ComposioToolsAdapter,
        ToolAdapterError,
        lambda a, v: a.resolve_toolkit_version(integration_key=v),
        "/toolkits/{}",
    ),
    "tool_action": (
        ComposioToolsAdapter,
        ToolAdapterError,
        lambda a, v: a.get_action(action_key="action", provider_action_id=v),
        "/tools/{}",
    ),
    "tool_execute": (
        ComposioToolsAdapter,
        ToolAdapterError,
        _execute,
        "/tools/execute/{}",
    ),
    "trigger_create": (
        ComposioTriggersAdapter,
        TriggerAdapterError,
        _create_subscription,
        "/trigger_instances/{}/upsert",
    ),
    "trigger_status": (
        ComposioTriggersAdapter,
        TriggerAdapterError,
        lambda a, v: a.set_subscription_status(
            trigger_id=v, enabled=True, scope=_scope()
        ),
        "/trigger_instances/manage/{}",
    ),
    "trigger_delete": (
        ComposioTriggersAdapter,
        TriggerAdapterError,
        lambda a, v: a.delete_subscription(trigger_id=v, scope=_scope()),
        "/trigger_instances/manage/{}",
    ),
    "trigger_event": (
        ComposioTriggersAdapter,
        TriggerAdapterError,
        lambda a, v: a.get_event(integration_key="app", event_key=v),
        "/triggers_types/{}",
    ),
}


# A lookup answers "not found" for text that cannot name anything.
_LOOKUPS = {"catalog_integration", "tool_integration", "trigger_event"}


async def _adapter(adapter_class, handler, vault):
    projects = projects_for(
        vault=vault,
        organization_client=ComposioOrganizationClient(
            org_api_key="org-key", api_url=_API_URL, client=AsyncMock()
        ),
    )
    arguments = {"api_url": _API_URL}
    if adapter_class is not ComposioConnectionsAdapter:
        arguments["api_key"] = "test-key"
    if adapter_class is not ComposioCatalogAdapter:
        arguments["projects"] = projects
    adapter = adapter_class(**arguments)
    await adapter.close()
    adapter._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return adapter


@pytest.mark.parametrize("call", _CALLS)
@pytest.mark.parametrize(
    "value",
    [
        "",
        ".",
        "..",
        "../other",
        "a/b",
        "a?b=c",
        "a#b",
        "a%2Fb",
        "a\\b",
        "a\n",
        "a b",
        "é",
    ],
)
async def test_other_text_is_refused_before_a_request(call, value):
    adapter_class, error, run, _ = _CALLS[call]
    requests = []

    def handler(request):
        requests.append(request)
        return httpx.Response(200, json={})

    vault = FakeComposioProjectsVault()
    adapter = await _adapter(adapter_class, handler, vault)

    if call in _LOOKUPS:
        assert await run(adapter, value) is None
    else:
        with pytest.raises(error) as exc_info:
            await run(adapter, value)
        assert exc_info.value.detail == "The identifier is not valid."
    assert requests == []
    assert vault.rows == {}  # no Composio project was made


@pytest.mark.parametrize("call", _CALLS)
@pytest.mark.parametrize(
    "value", ["googlecalendar", "GMAIL_SEND_EMAIL", "ca_aB-12", "app.event", "A" * 200]
)
async def test_a_valid_identifier_reaches_its_endpoint(call, value):
    adapter_class, error, run, path = _CALLS[call]
    paths = []

    def handler(request):
        paths.append(request.url.path)
        return httpx.Response(400, json={"error": {"message": "stop here"}})

    vault = FakeComposioProjectsVault()
    vault.put(
        organization_id=TEST_ORGANIZATION_ID,
        provider_project_id=_PROJECT_ID,
        api_key="project-key",
    )
    adapter = await _adapter(adapter_class, handler, vault)

    with pytest.raises(error):
        await run(adapter, value)

    assert paths == ["/api/v3" + path.format(value)]
