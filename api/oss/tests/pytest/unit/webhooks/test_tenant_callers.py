"""Exercise the actual HTTP transport between preflight and connection."""

import socket
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest

from agenta.sdk.utils.net import EgressRefused
from oss.src.core.auth.supertokens.overrides import _fetch_checked_oidc_endpoints
from oss.src.core.channels.adapters.teams.adapter import TeamsAdapter
from oss.src.core.gateways.egress import open_egress
from oss.src.core.gateways.mcps.dtos import (
    MCPCallContext,
    MCPDirectAuth,
    MCPResolvedRoute,
)
from oss.src.core.gateways.mcps.oauth.client import MCPOAuthClient
from oss.src.core.gateways.mcps.probe import MCPServerProbe
from oss.src.core.gateways.mcps.providers.http.adapter import HttpMCPAdapter
from oss.src.core.gateways.mcps.types import MCPUpstreamError
from oss.src.core.webhooks.delivery import (
    format_webhook_response_body,
    send_webhook_request,
)
from oss.src.core.webhooks.utils import resolve_validated_webhook_ip
from oss.src.core.workflows.service import WorkflowsService

URL = "https://tenant.example/path"


@pytest.fixture
def second_answer(monkeypatch):
    answers = ["93.184.216.34", "127.0.0.1"]

    def lookup(host, port, *args, **kwargs):
        assert host == "tenant.example"
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (answers.pop(0), 0))]

    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    yield
    assert not answers


@pytest.mark.asyncio
async def test_webhook_delivery(second_answer):
    resolve_validated_webhook_ip(URL)
    with pytest.raises(EgressRefused):
        await send_webhook_request(url=URL, headers={}, payload_json="{}")


def test_webhook_hides_body_when_the_connection_used_an_internal_address():
    response = httpx.Response(
        200, text="hidden", extensions={"agenta_peer": "127.0.0.1"}
    )
    body = format_webhook_response_body(
        response, resolved_ip="93.184.216.34", request_headers={}
    )
    assert body is None


@pytest.mark.asyncio
async def test_oidc_discovery(second_answer):
    with pytest.raises(EgressRefused):
        await _fetch_checked_oidc_endpoints(URL)


@pytest.mark.asyncio
async def test_organization_discovery(second_answer):
    from ee.src.core.organizations.service import OrganizationProvidersService

    resolve_validated_webhook_ip(URL)
    assert not await OrganizationProvidersService.test_oidc_connection(
        URL, "id", "secret"
    )


@pytest.mark.asyncio
async def test_workflow_and_tool_service(second_answer, monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")
    with pytest.raises(EgressRefused):
        await WorkflowsService._post_service_json(
            url=URL, credentials="test", payload={}
        )


@pytest.mark.asyncio
async def test_mcp_probe(second_answer):
    probe = MCPServerProbe(oauth_client=MCPOAuthClient(), api_url="https://api.example")
    with pytest.raises(EgressRefused):
        await probe._post(await open_egress(URL), {})


@pytest.mark.asyncio
async def test_mcp_oauth(second_answer):
    oauth = MCPOAuthClient()
    async with oauth._client() as client:
        assert await oauth._get(client, URL) is None


@pytest.mark.asyncio
async def test_mcp_relay(second_answer):
    with pytest.raises(MCPUpstreamError) as error:
        await HttpMCPAdapter().relay(
            route=MCPResolvedRoute(url=URL),
            auth=MCPDirectAuth(secret=None),
            context=MCPCallContext(method="tools/list"),
            body=b"{}",
            headers={},
        )
    assert isinstance(error.value.__cause__, EgressRefused)


@pytest.mark.asyncio
async def test_teams_reply(second_answer, monkeypatch):
    resolve_validated_webhook_ip(URL)
    adapter = TeamsAdapter()
    monkeypatch.setattr(adapter, "_access_token", AsyncMock(return_value="test"))
    async with adapter._client:
        with pytest.raises(EgressRefused):
            await adapter._send(None, "POST", URL, {})


@pytest.mark.asyncio
async def test_detached_start(second_answer):
    from oss.src.core.workflows.types import WorkflowDetachedStartNeverSent

    with pytest.raises(WorkflowDetachedStartNeverSent) as error:
        await WorkflowsService._stream_service_started(
            url=URL, credentials="test", payload={}, run_id="run"
        )
    assert isinstance(error.value.__cause__, EgressRefused)


@pytest.mark.asyncio
async def test_child_workflow(second_answer):
    from unittest.mock import Mock
    from oss.src.core.tools.platform_handlers import _invoke_child_workflow

    result = await _invoke_child_workflow(
        workflows_service=Mock(),
        project_id=uuid4(),
        service_url=URL,
        credentials="test",
        request=Mock(model_dump=Mock(return_value={})),
        timeout_ms=5000,
    )
    assert result.status.code == 502
    assert "not allowed" in result.status.message
