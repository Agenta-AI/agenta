"""Outbound address checks for the bridge channel adapter.

Covers both layers:
- Save time: bridge connection create and edit validate `data.delivery_url` via
  `validate_egress_url_format` (no DNS lookup), returning 400 on refusal.
- Send time: `BridgeAdapter._deliver` routes through `open_egress` (resolve,
  range-check, connect-time pinning) on a hardened client (no
  redirects, no cookies), turning `EgressRefusedError` into
  `BridgeDeliveryBlocked` without sending any request.
"""

import asyncio
from typing import Any, List, Optional
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI, HTTPException, Request

from oss.src.apis.fastapi.channels.models import (
    ChannelConnectionCreateRequest,
    ChannelConnectionEditRequest,
)
from oss.src.apis.fastapi.channels.router import ChannelsRouter
from oss.src.core.access.dtos import PrincipalKind, PrincipalRef
from oss.src.core.channels.adapters.bridge.adapter import (
    BridgeAdapter,
    BridgeDeliveryBlocked,
)
from oss.src.core.channels.adapters.bridge.receipt import BridgeDeliveryFailed
from oss.src.core.channels.adapters.bridge.signature import (
    SIGNATURE_HEADER,
    TIMESTAMP_HEADER,
    verify_bridge_signature,
)
from oss.src.core.channels.adapters.registry import ChannelAdapterRegistry
from oss.src.core.channels.dtos import (
    ChannelConnection,
    ChannelConnectionCreate,
    ChannelConnectionEdit,
    ChannelConnectionFlags,
)
from oss.src.core.channels.service import ChannelsService
from oss.src.core.channels.utils import delivery_outcome_unknown, delivery_refused
from oss.src.core.gateways.dtos import NoCookieJar
from oss.src.core.gateways.egress import EgressRefusedError
from oss.tests.pytest.unit.channels.bridge.conftest import (
    LINK_LOCAL_ADDRESS,
    LOOPBACK_ADDRESS,
    PRIVATE_ADDRESS,
    PUBLIC_ADDRESS,
)

pytestmark = pytest.mark.asyncio

SECRET = "test-fixture-bridge-secret-egress"

_BLOCKED_URLS = [
    "http://127.0.0.1:8080/deliver",
    "https://127.0.0.1/deliver",
    "https://[::1]/deliver",
    "https://localhost/deliver",
    "https://10.0.0.1/deliver",
    "https://172.16.0.1/deliver",
    "https://192.168.1.10/deliver",
    "http://169.254.169.254/latest/meta-data/",
    "https://169.254.169.254/latest/meta-data/",
    "http://bridge.example/deliver",
]


@pytest.fixture(autouse=True)
def _strict_egress_and_no_exemptions(monkeypatch):
    monkeypatch.setattr(
        "oss.src.core.gateways.egress.env.gateway_egress.insecure_allowed", False
    )
    monkeypatch.setattr(
        "oss.src.core.gateways.egress.env.mcp_gateway.host_allowlist", []
    )
    monkeypatch.setattr("oss.src.core.gateways.egress.env.mock_gateways.enabled", False)


def _connection(
    *,
    delivery_url: str = "https://bridge.example/deliver",
    integration_key: str = "acme-wecom",
) -> ChannelConnection:
    return ChannelConnection(
        id=uuid4(),
        slug="bridge-connection",
        channel="bridge",
        external_key=uuid4(),
        data={
            "signing_secret": SECRET,
            "delivery_url": delivery_url,
            "connection_locator": {"source": integration_key},
        },
        flags=ChannelConnectionFlags(is_active=True, is_verified=True),
    )


class _RecordingTransport(httpx.AsyncBaseTransport):
    def __init__(self, handler=None):
        self.requests: List[httpx.Request] = []
        self._handler = handler

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self._handler is not None:
            return self._handler(request)
        return httpx.Response(
            200,
            json={
                "type": "bridge.receipt",
                "idempotency_key": "k1",
                "external_locator": {"chat_id": "grp_1", "message_id": "m1"},
            },
        )


def _adapter_with_recorder(handler=None):
    transport = _RecordingTransport(handler=handler)
    client = httpx.AsyncClient(transport=transport)
    return BridgeAdapter(http_client=client), transport


class _FakeSecret:
    def __init__(self, *, id: UUID, data: Any):
        self.id = id
        self.data = data


class _FakeVaultService:
    def __init__(self):
        self.create_calls = []

    async def create_secret(self, *, project_id, create_secret_dto):
        secret_id = uuid4()
        self.create_calls.append(create_secret_dto)
        return _FakeSecret(id=secret_id, data=create_secret_dto.secret.data)


def _service_with_mocks(*, existing: Optional[ChannelConnection] = None):
    dao = MagicMock()
    dao.get_project_and_connection_by_external_key = AsyncMock(return_value=None)
    dao.create_connection = AsyncMock(
        side_effect=lambda **kw: ChannelConnection(
            id=uuid4(),
            channel=kw["connection"].channel,
            external_key=kw["connection"].external_key,
            slug=kw["connection"].slug,
            data=kw["connection"].data,
            flags=kw["connection"].flags,
        )
    )
    dao.fetch_connection = AsyncMock(return_value=existing)
    dao.edit_connection = AsyncMock(
        side_effect=lambda **kw: ChannelConnection(
            id=kw["connection"].id,
            channel=existing.channel if existing else "bridge",
            external_key=existing.external_key if existing else uuid4(),
            slug=kw["connection"].slug or "bridge-connection",
            data=kw["connection"].data,
            flags=kw["connection"].flags
            or ChannelConnectionFlags(is_active=True, is_verified=True),
        )
    )
    vault = _FakeVaultService()
    service = ChannelsService(
        channels_dao=dao,
        adapter_registry=ChannelAdapterRegistry(adapters={"bridge": BridgeAdapter()}),
        vault_service=vault,
    )
    return service, dao, vault


def _make_request(project_id: UUID, user_id: UUID, method: str = "POST") -> Request:
    app = FastAPI()
    scope = {
        "type": "http",
        "method": method,
        "path": "/channels/connections/",
        "headers": [],
        "app": app,
    }
    request = Request(scope)
    request.state.project_id = str(project_id)
    request.state.user_id = str(user_id)
    request.state.principal = PrincipalRef(kind=PrincipalKind.HUMAN, id=user_id)
    return request


# ---------------------------------------------------------------------------
# Send-time egress guard: blocked targets must fail cleanly, nothing sent
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("url", _BLOCKED_URLS)
async def test_post_message_refuses_blocked_delivery_urls_without_sending(url):
    adapter, transport = _adapter_with_recorder()
    connection = _connection(delivery_url=url)

    with pytest.raises(BridgeDeliveryBlocked) as caught:
        await adapter.post_message(
            connection=connection,
            locator={"chat_id": "grp_1"},
            content=[{"type": "text", "text": "hi"}],
            idempotency_key=uuid4(),
        )

    assert transport.requests == []
    assert not delivery_outcome_unknown(caught.value)
    assert delivery_refused(caught.value)


@pytest.mark.parametrize("url", _BLOCKED_URLS)
async def test_edit_message_refuses_blocked_delivery_urls_without_sending(url):
    adapter, transport = _adapter_with_recorder()
    connection = _connection(delivery_url=url)

    with pytest.raises(BridgeDeliveryBlocked) as caught:
        await adapter.edit_message(
            connection=connection,
            external_locator={"chat_id": "grp_1", "message_id": "m1"},
            content=[{"type": "text", "text": "updated"}],
            idempotency_key=uuid4(),
        )

    assert transport.requests == []
    assert not delivery_outcome_unknown(caught.value)
    assert delivery_refused(caught.value)


@pytest.mark.parametrize(
    "resolved_addresses",
    [
        (LOOPBACK_ADDRESS,),
        (PRIVATE_ADDRESS,),
        (LINK_LOCAL_ADDRESS,),
        (PUBLIC_ADDRESS, PRIVATE_ADDRESS),
    ],
)
async def test_post_message_refuses_hostname_resolving_to_blocked_ip(
    resolves_to, resolved_addresses
):
    resolves_to(*resolved_addresses)
    adapter, transport = _adapter_with_recorder()
    connection = _connection(delivery_url="https://rebind.example/deliver")

    with pytest.raises(BridgeDeliveryBlocked) as caught:
        await adapter.post_message(
            connection=connection,
            locator={"chat_id": "grp_1"},
            content=[{"type": "text", "text": "hi"}],
            idempotency_key=uuid4(),
        )

    assert transport.requests == []
    assert "blocked target" in str(caught.value)
    assert not delivery_outcome_unknown(caught.value)
    assert delivery_refused(caught.value)


# ---------------------------------------------------------------------------
# Send-time pinning, HMAC headers, no redirects, no cookies
# ---------------------------------------------------------------------------


async def test_post_message_pins_public_target_and_preserves_hmac_and_sni(resolves_to):
    calls = resolves_to(PUBLIC_ADDRESS)
    adapter, transport = _adapter_with_recorder()
    connection = _connection(delivery_url="https://bridge.example:8443/deliver")

    receipt = await adapter.post_message(
        connection=connection,
        locator={"chat_id": "grp_1"},
        content=[{"type": "text", "text": "hello"}],
        idempotency_key=uuid4(),
    )

    assert receipt == {"chat_id": "grp_1", "message_id": "m1"}
    assert calls == ["bridge.example"]
    assert len(transport.requests) == 1

    sent = transport.requests[0]
    assert str(sent.url) == "https://bridge.example:8443/deliver"
    assert sent.headers["host"] == "bridge.example:8443"
    assert "sni_hostname" not in sent.extensions
    assert sent.headers["content-type"] == "application/json"

    lowered = {k.lower(): v for k, v in sent.headers.items()}
    assert SIGNATURE_HEADER in lowered
    assert TIMESTAMP_HEADER in lowered
    verify_bridge_signature(headers=lowered, body=sent.content, secret=SECRET)


async def test_post_message_does_not_follow_redirects():
    def _redirect(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            302,
            headers={"location": "http://169.254.169.254/latest/meta-data/"},
        )

    transport = _RecordingTransport(handler=_redirect)
    # The adapter adopts only the transport of an injected client.
    adapter = BridgeAdapter(
        http_client=httpx.AsyncClient(transport=transport, follow_redirects=True)
    )
    connection = _connection(delivery_url="https://bridge.example/deliver")

    with pytest.raises(httpx.HTTPStatusError):
        await adapter.post_message(
            connection=connection,
            locator={"chat_id": "grp_1"},
            content=[{"type": "text", "text": "hi"}],
            idempotency_key=uuid4(),
        )

    assert len(transport.requests) == 1


async def test_post_message_never_contacts_loopback_listener_with_default_client():
    """End-to-end repro guard against a real local TCP socket (no mock transport)."""
    received: List[bytes] = []

    async def _handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        received.append(await reader.read(4096))
        writer.close()
        await writer.wait_closed()

    server = await asyncio.start_server(_handle, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    try:
        adapter = BridgeAdapter()
        connection = _connection(delivery_url=f"http://127.0.0.1:{port}/deliver")
        with pytest.raises(BridgeDeliveryBlocked) as caught:
            await adapter.post_message(
                connection=connection,
                locator={"chat_id": "grp_1"},
                content=[{"type": "text", "text": "hi"}],
                idempotency_key=uuid4(),
            )
        assert not delivery_outcome_unknown(caught.value)
        assert delivery_refused(caught.value)
    finally:
        server.close()
        await server.wait_closed()

    assert received == []


async def test_post_message_does_not_store_or_replay_cookies():
    def _set_cookie(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"set-cookie": "session=secret-tenant-cookie; Path=/"},
            json={
                "type": "bridge.receipt",
                "idempotency_key": "k1",
                "external_locator": {"chat_id": "grp_1", "message_id": "m1"},
            },
        )

    adapter, transport = _adapter_with_recorder(handler=_set_cookie)
    connection = _connection(delivery_url="https://bridge.example/deliver")

    for _ in range(2):
        await adapter.post_message(
            connection=connection,
            locator={"chat_id": "grp_1"},
            content=[{"type": "text", "text": "hi"}],
            idempotency_key=uuid4(),
        )

    assert len(transport.requests) == 2
    assert "cookie" not in {k.lower() for k in transport.requests[1].headers.keys()}


async def test_each_delivery_opens_its_own_hardened_client(monkeypatch):
    """Pinned URLs name the checked address, so a shared pool would reuse one
    host's TLS connection for another host on the same address."""
    from oss.src.core.channels.adapters.bridge import adapter as bridge_adapter

    opened: List[httpx.AsyncClient] = []
    real_egress_client = bridge_adapter.egress_client

    def _recording_egress_client(**kwargs):
        client = real_egress_client(**kwargs)
        opened.append(client)
        return client

    monkeypatch.setattr(bridge_adapter, "egress_client", _recording_egress_client)
    adapter, transport = _adapter_with_recorder()

    for host in ("one.example", "two.example"):
        await adapter.post_message(
            connection=_connection(delivery_url=f"https://{host}/deliver"),
            locator={"chat_id": "grp_1"},
            content=[{"type": "text", "text": "hi"}],
            idempotency_key=uuid4(),
        )

    assert len(transport.requests) == 2
    assert len(opened) == 2 and opened[0] is not opened[1]
    for client in opened:
        assert client.follow_redirects is False
        assert isinstance(client.cookies.jar, NoCookieJar)
        assert client.is_closed


@pytest.mark.parametrize(
    ("unresolvable", "saturated", "expected_refused"),
    [
        (False, False, True),
        (True, False, False),
        (False, True, False),
    ],
)
async def test_egress_refusal_kinds_map_to_bridge_delivery_blocked(
    monkeypatch, unresolvable, saturated, expected_refused
):
    async def _refuse(*_args, **_kwargs):
        raise EgressRefusedError(
            url="https://bridge.example/deliver",
            detail="egress failure",
            unresolvable=unresolvable,
            saturated=saturated,
        )

    monkeypatch.setattr(
        "oss.src.core.channels.adapters.bridge.adapter.open_egress", _refuse
    )
    adapter, transport = _adapter_with_recorder()

    with pytest.raises(BridgeDeliveryBlocked) as caught:
        await adapter.post_message(
            connection=_connection(),
            locator={"chat_id": "grp_1"},
            content=[{"type": "text", "text": "hi"}],
            idempotency_key=uuid4(),
        )

    assert transport.requests == []
    assert not delivery_outcome_unknown(caught.value)
    assert delivery_refused(caught.value) is expected_refused


# ---------------------------------------------------------------------------
# Exemptions & insecure egress opt-out keep working
# ---------------------------------------------------------------------------


async def test_exempt_host_is_allowed_at_save_and_send_time(monkeypatch):
    monkeypatch.setattr(
        "oss.src.core.gateways.egress.env.mcp_gateway.host_allowlist",
        ["internal-bridge"],
    )

    service, dao, _vault = _service_with_mocks()
    created = await service.create_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        guard_user_id=None,
        connection=ChannelConnectionCreate(
            channel="bridge",
            slug="internal-bridge",
            data={
                "source": "internal-bridge",
                "delivery_url": "http://internal-bridge:9000/deliver",
            },
        ),
    )
    assert created.data["delivery_url"] == "http://internal-bridge:9000/deliver"
    dao.create_connection.assert_awaited_once()

    adapter, transport = _adapter_with_recorder()
    receipt = await adapter.post_message(
        connection=_connection(delivery_url="http://internal-bridge:9000/deliver"),
        locator={"chat_id": "grp_1"},
        content=[{"type": "text", "text": "hi"}],
        idempotency_key=uuid4(),
    )
    assert receipt == {"chat_id": "grp_1", "message_id": "m1"}
    assert str(transport.requests[0].url) == "http://internal-bridge:9000/deliver"


async def test_insecure_egress_opt_out_allows_loopback_at_save_and_send_time(
    monkeypatch,
):
    monkeypatch.setattr(
        "oss.src.core.gateways.egress.env.gateway_egress.insecure_allowed", True
    )

    service, dao, _vault = _service_with_mocks()
    created = await service.create_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        guard_user_id=None,
        connection=ChannelConnectionCreate(
            channel="bridge",
            slug="local-bridge",
            data={
                "source": "local-bridge",
                "delivery_url": "http://127.0.0.1:9000/deliver",
            },
        ),
    )
    assert created.data["delivery_url"] == "http://127.0.0.1:9000/deliver"
    dao.create_connection.assert_awaited_once()

    adapter, transport = _adapter_with_recorder()
    receipt = await adapter.post_message(
        connection=_connection(delivery_url="http://127.0.0.1:9000/deliver"),
        locator={"chat_id": "grp_1"},
        content=[{"type": "text", "text": "hi"}],
        idempotency_key=uuid4(),
    )
    assert receipt == {"chat_id": "grp_1", "message_id": "m1"}
    assert len(transport.requests) == 1


# ---------------------------------------------------------------------------
# Save-time validation: create and edit via service and router
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("url", _BLOCKED_URLS + ["", 123])
async def test_create_bridge_connection_rejects_blocked_delivery_url(url):
    service, dao, vault = _service_with_mocks()
    router = ChannelsRouter(
        channels_service=service, adapter_registry=service.adapter_registry
    )
    request = _make_request(uuid4(), uuid4(), method="POST")
    body = ChannelConnectionCreateRequest(
        connection=ChannelConnectionCreate(
            channel="bridge",
            slug="bad-bridge",
            data={"source": "bad-bridge", "delivery_url": url},
        )
    )

    with patch(
        "oss.src.apis.fastapi.channels.router.check_action_access",
        new_callable=AsyncMock,
        return_value=True,
    ):
        with pytest.raises(HTTPException) as exc_info:
            await router.create_channel_connection(request, body=body)

    assert exc_info.value.status_code == 400
    assert "delivery_url" in exc_info.value.detail
    dao.create_connection.assert_not_awaited()
    assert vault.create_calls == []


@pytest.mark.parametrize("url", _BLOCKED_URLS + ["", 123])
async def test_edit_bridge_connection_rejects_blocked_delivery_url(url):
    existing = _connection(delivery_url="https://bridge.example/deliver")
    service, dao, _vault = _service_with_mocks(existing=existing)
    router = ChannelsRouter(
        channels_service=service, adapter_registry=service.adapter_registry
    )
    request = _make_request(uuid4(), uuid4(), method="PUT")
    body = ChannelConnectionEditRequest(
        connection=ChannelConnectionEdit(
            id=existing.id,
            data={"delivery_url": url},
        )
    )

    with patch(
        "oss.src.apis.fastapi.channels.router.check_action_access",
        new_callable=AsyncMock,
        return_value=True,
    ):
        with pytest.raises(HTTPException) as exc_info:
            await router.edit_channel_connection(
                request, connection_id=existing.id, body=body
            )

    assert exc_info.value.status_code == 400
    assert "delivery_url" in exc_info.value.detail
    dao.edit_connection.assert_not_awaited()


async def test_save_time_validation_accepts_public_https_without_dns(monkeypatch):
    def _fail_if_dns(*_args, **_kwargs):
        raise AssertionError("no DNS lookup should happen on save")

    monkeypatch.setattr("oss.src.core.webhooks.utils.socket.getaddrinfo", _fail_if_dns)

    service, dao, _vault = _service_with_mocks()
    created = await service.create_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        guard_user_id=None,
        connection=ChannelConnectionCreate(
            channel="bridge",
            slug="public-bridge",
            data={
                "source": "public-bridge",
                "delivery_url": "https://bridge.public.example/deliver",
            },
        ),
    )
    assert created.data["delivery_url"] == "https://bridge.public.example/deliver"
    dao.create_connection.assert_awaited_once()

    existing = _connection(delivery_url="https://bridge.public.example/deliver")
    service_edit, dao_edit, _ = _service_with_mocks(existing=existing)
    edited = await service_edit.edit_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        connection=ChannelConnectionEdit(
            id=existing.id,
            data={"delivery_url": "https://bridge2.public.example/deliver"},
        ),
    )
    assert edited is not None
    assert edited.data["delivery_url"] == "https://bridge2.public.example/deliver"
    dao_edit.edit_connection.assert_awaited_once()


async def test_rename_or_deactivate_existing_bridge_without_changing_delivery_url():
    existing = _connection(delivery_url="http://127.0.0.1:9000/legacy")
    service, dao, _vault = _service_with_mocks(existing=existing)

    edited = await service.edit_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        connection=ChannelConnectionEdit(
            id=existing.id,
            flags=ChannelConnectionFlags(is_active=False),
        ),
    )

    assert edited is not None
    assert edited.flags.is_active is False
    dao.edit_connection.assert_awaited_once()


async def test_an_invalid_receipt_stays_an_uncertain_delivery():
    """The bridge answered, so the message may have posted: no retry."""
    adapter, _ = _adapter_with_recorder(
        handler=lambda _request: httpx.Response(200, json={})
    )

    with pytest.raises(BridgeDeliveryFailed) as caught:
        await adapter.post_message(
            connection=_connection(),
            locator={"chat_id": "grp_1"},
            content=[{"type": "text", "text": "hi"}],
            idempotency_key=uuid4(),
        )

    assert delivery_outcome_unknown(caught.value)
    assert not delivery_refused(caught.value)


async def test_rotating_credentials_while_replacing_a_legacy_delivery_url():
    """The check reads the URL in the edit, not the stored one being replaced."""
    existing = _connection(delivery_url="http://127.0.0.1:9000/legacy")
    service, dao, _vault = _service_with_mocks(existing=existing)

    edited = await service.edit_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        connection=ChannelConnectionEdit(
            id=existing.id,
            data={
                **existing.data,
                "delivery_url": "https://bridge2.public.example/deliver",
            },
            credentials={"token": "rotated"},
        ),
    )

    assert edited is not None
    assert edited.data["delivery_url"] == "https://bridge2.public.example/deliver"
    dao.edit_connection.assert_awaited_once()


async def test_resending_the_stored_delivery_url_on_rename_is_allowed():
    existing = _connection(delivery_url="http://127.0.0.1:9000/legacy")
    service, dao, _vault = _service_with_mocks(existing=existing)

    edited = await service.edit_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        connection=ChannelConnectionEdit(
            id=existing.id,
            slug="renamed-bridge",
            data=dict(existing.data),
        ),
    )

    assert edited is not None
    dao.edit_connection.assert_awaited_once()


async def test_bridge_checks_the_connected_address(monkeypatch):
    from agenta.sdk.utils.net import EgressRefused

    answers = iter([PUBLIC_ADDRESS, PRIVATE_ADDRESS])
    monkeypatch.setattr(
        "socket.getaddrinfo", lambda *_: [(None, None, None, None, (next(answers), 0))]
    )
    with pytest.raises(EgressRefused):
        await BridgeAdapter().post_message(
            connection=_connection(),
            locator={"chat_id": "grp_1"},
            content=[{"type": "text", "text": "hello"}],
            idempotency_key=uuid4(),
        )
