"""A failed Composio call is logged by its HTTP status or the kind of failure. The text
of the provider's answer stays out of log lines and setup errors."""

from types import SimpleNamespace
from typing import List

import httpx
import pytest

from oss.src.core.gateway.connections.dtos import ConnectionRequest
from oss.src.core.gateway.connections.providers.composio import adapter as connections
from oss.src.core.gateway.providers.composio import projects as projects_module
from oss.src.core.gateway.providers.composio.errors import composio_log_reason
from oss.src.core.gateway.scope import ProviderScope
from oss.src.core.tools.dtos import ToolExecutionRequest
from oss.src.core.tools.providers.composio import adapter as tools
from oss.src.core.triggers import utils as triggers_utils
from oss.src.core.triggers.providers.composio import adapter as triggers
from oss.tests.pytest.utils.composio import (
    TEST_ORGANIZATION_ID,
    projects_for,
    scope_for,
)

API = "https://backend.composio.test/api/v3.1"
FRAGMENT = "provider-answer-marker"
VENDOR_ANSWER = {"error": {"message": f"request refused ({FRAGMENT})"}}
PROJECT = "00000000-0000-7000-8000-0000000000a1"


def _refusing_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda request: httpx.Response(401, json=VENDOR_ANSWER)
        )
    )


@pytest.fixture
def lines(monkeypatch) -> List[str]:
    """Every log call of the Composio modules, rendered with all its arguments."""
    seen: List[str] = []

    def _record(message, *args, **kwargs):
        seen.append(
            " ".join([str(message), *map(str, args), *map(str, kwargs.values())])
        )

    for module in (connections, tools, triggers, triggers_utils, projects_module):
        for level in ("debug", "info", "warning", "error"):
            monkeypatch.setattr(module.log, level, _record)
    return seen


def test_the_log_reason_is_the_status_only():
    request = httpx.Request("POST", f"{API}/tools/execute/X")
    error = httpx.HTTPStatusError(
        "boom", request=request, response=httpx.Response(401, json=VENDOR_ANSWER)
    )
    wrapped = RuntimeError("adapter failed")
    wrapped.__cause__ = error

    assert composio_log_reason(error) == "HTTP 401"
    assert composio_log_reason(wrapped) == "HTTP 401"


async def test_failed_tenant_calls_log_no_vendor_text(lines):
    projects = projects_for()

    connections_adapter = connections.ComposioConnectionsAdapter(
        projects=projects, api_url=API
    )
    connections_adapter._client = _refusing_client()
    with pytest.raises(Exception):
        await connections_adapter._post("/auth_configs", api_key="k", json={})

    tools_adapter = tools.ComposioToolsAdapter(
        api_key="k", projects=projects, api_url=API
    )
    tools_adapter._client = _refusing_client()
    with pytest.raises(Exception):
        await tools_adapter.execute(
            request=ToolExecutionRequest(
                integration_key="gmail",
                action_key="SEND",
                provider_action_id="GMAIL_SEND",
                toolkit_version="latest",
                provider_connection_id="ca_1",
                user_id=PROJECT,
                arguments={},
            ),
            scope=scope_for(),
        )

    triggers_adapter = triggers.ComposioTriggersAdapter(
        api_key="k", projects=projects, api_url=API
    )
    triggers_adapter._client = _refusing_client()
    with pytest.raises(Exception):
        await triggers_adapter.set_subscription_status(
            trigger_id="ti_1", enabled=True, scope=scope_for()
        )
    with pytest.raises(Exception):
        await triggers_adapter.create_subscription(
            project_id=PROJECT,
            event_key="E",
            connected_account_id="ca_1",
            trigger_config={},
            scope=scope_for(),
        )

    assert lines, "the failures were logged"
    assert not [line for line in lines if FRAGMENT in line]


async def test_a_failed_webhook_registration_logs_no_vendor_text(lines, monkeypatch):
    async def _no_cache(**_):
        return None

    monkeypatch.setattr(triggers_utils, "get_cache", _no_cache)
    adapter = triggers.ComposioTriggersAdapter(
        api_key="k", projects=projects_for(), api_url=API
    )
    adapter._client = _refusing_client()
    resolver = triggers_utils.WebhookSecretResolver(
        adapter_registry=SimpleNamespace(get=lambda _key: adapter)
    )

    assert await resolver.resolve() is None
    assert any("HTTP 401" in line for line in lines)
    assert not [line for line in lines if FRAGMENT in line]


async def test_a_failed_project_creation_carries_no_vendor_text(lines):
    client = projects_module.ComposioOrganizationClient(
        org_api_key="org-key", api_url=API, client=_refusing_client()
    )

    with pytest.raises(projects_module.ComposioProjectSetupError) as raised:
        await client.create_project(name="agenta-x")

    assert str(raised.value) == "HTTP 401"
    assert not [line for line in lines if FRAGMENT in line]


async def test_a_failed_connect_logs_no_vendor_text(lines):
    adapter = connections.ComposioConnectionsAdapter(
        projects=projects_for(), api_url=API
    )
    adapter._client = _refusing_client()

    with pytest.raises(Exception):
        await adapter.initiate_connection(
            request=ConnectionRequest(user_id=PROJECT, integration_key="gmail"),
            scope=ProviderScope(organization_id=TEST_ORGANIZATION_ID),
        )

    assert not [line for line in lines if FRAGMENT in line]


async def test_a_tool_error_in_a_successful_answer_is_not_logged(lines):
    adapter = tools.ComposioToolsAdapter(
        api_key="k", projects=projects_for(), api_url=API
    )
    adapter._client = httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda request: httpx.Response(
                200, json={"successful": False, "error": FRAGMENT, "data": {}}
            )
        )
    )

    await adapter.execute(
        request=ToolExecutionRequest(
            integration_key="gmail",
            action_key="SEND",
            provider_action_id="GMAIL_SEND",
            toolkit_version="latest",
            provider_connection_id="ca_1",
            user_id=PROJECT,
            arguments={},
        ),
        scope=scope_for(),
    )

    assert lines
    assert not [line for line in lines if FRAGMENT in line]


@pytest.mark.parametrize(
    "error_class",
    [
        "oss.src.core.tools.exceptions.AdapterError",
        "oss.src.core.triggers.exceptions.AdapterError",
        "oss.src.core.gateway.connections.exceptions.AdapterError",
    ],
)
def test_an_adapter_error_message_names_only_the_operation(error_class):
    """A traceback prints the message; the provider's text stays on `detail`."""
    import importlib
    import traceback

    module, name = error_class.rsplit(".", 1)
    error = getattr(importlib.import_module(module), name)(
        provider_key="composio", operation="execute", detail=FRAGMENT
    )

    assert error.detail == FRAGMENT
    assert FRAGMENT not in str(error)
    assert FRAGMENT not in "".join(traceback.format_exception(error))


@pytest.mark.parametrize("status", [401, 403])
def test_a_refused_credential_answer_reaches_no_caller(status):
    from oss.src.core.gateway.providers.composio.errors import composio_error_detail

    request = httpx.Request("POST", f"{API}/tools/execute/X")
    error = httpx.HTTPStatusError(
        "refused",
        request=request,
        response=httpx.Response(status, json=VENDOR_ANSWER, request=request),
    )

    assert FRAGMENT not in composio_error_detail(error)


@pytest.mark.parametrize("status", [402, 429, 500, 503])
def test_an_answer_about_the_provider_account_reaches_no_caller(status):
    from oss.src.core.gateway.providers.composio.errors import composio_error_detail

    request = httpx.Request("POST", f"{API}/tools/execute/X")
    error = httpx.HTTPStatusError(
        "refused",
        request=request,
        response=httpx.Response(status, json=VENDOR_ANSWER, request=request),
    )

    assert FRAGMENT not in composio_error_detail(error)


@pytest.mark.parametrize("status", [400, 404, 409, 422])
def test_an_answer_about_the_callers_request_reaches_the_caller(status):
    from oss.src.core.gateway.providers.composio.errors import composio_error_detail

    request = httpx.Request("POST", f"{API}/tools/execute/X")
    error = httpx.HTTPStatusError(
        "refused",
        request=request,
        response=httpx.Response(status, json=VENDOR_ANSWER, request=request),
    )

    assert FRAGMENT in composio_error_detail(error)
