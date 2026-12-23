"""The WhatsApp verify token is shown once, in the create response, and masked after.

An edit never changes it, so a form that sends the masked value back cannot break the
webhook handshake.
"""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from oss.src.apis.fastapi.channels.models import (
    ChannelConnectionCreateRequest,
    ChannelConnectionEditRequest,
    ChannelConnectionQueryRequest,
)
from oss.src.core.channels.dtos import (
    ChannelConnection,
    ChannelConnectionCreate,
    ChannelConnectionEdit,
)
from oss.src.core.channels.redaction import public_connection
from oss.src.core.channels.service import _layer_connection_edit
from oss.tests.pytest.unit.channels.test_channels_connections_router import (
    _make_request,
    _patched_access,
    _router,
)

pytestmark = pytest.mark.asyncio

TOKEN = "1065550100." + "example-" * 4


def _whatsapp(token: str = TOKEN) -> ChannelConnection:
    return ChannelConnection(
        id=uuid4(),
        slug="support",
        channel="whatsapp",
        external_key=uuid4(),
        data={
            "phone_number_id": "1065550100",
            "webhook_url": "https://api.example.com/channels/whatsapp/events/",
            "webhook_verify_token": token,
        },
    )


async def test_the_create_response_shows_the_token():
    service = AsyncMock()
    service.create_connection.return_value = _whatsapp()
    body = ChannelConnectionCreateRequest(
        connection=ChannelConnectionCreate(channel="whatsapp", slug="support")
    )

    with _patched_access(True):
        response = await _router(service).create_channel_connection(
            _make_request(uuid4(), uuid4()), body=body
        )

    assert response.connection.data["webhook_verify_token"] == TOKEN


async def test_a_query_masks_the_token():
    service = AsyncMock()
    service.query_connections.return_value = [_whatsapp()]

    with _patched_access(True):
        response = await _router(service).query_channel_connections(
            _make_request(uuid4(), uuid4()), body=ChannelConnectionQueryRequest()
        )

    data = response.connections[0].data
    assert TOKEN not in str(data)
    assert "****" in data["webhook_verify_token"]
    assert data["phone_number_id"] == "1065550100"


async def test_an_edit_response_masks_the_token():
    connection = _whatsapp()
    service = AsyncMock()
    service.edit_connection.return_value = connection
    body = ChannelConnectionEditRequest(
        connection=ChannelConnectionEdit(id=connection.id, name="renamed")
    )

    with _patched_access(True):
        response = await _router(service).edit_channel_connection(
            _make_request(uuid4(), uuid4()), connection_id=connection.id, body=body
        )

    assert TOKEN not in str(response.connection.data)


def test_a_connection_without_the_token_is_returned_as_is():
    connection = _whatsapp().model_copy(update={"data": {"phone_number_id": "1"}})
    assert public_connection(connection) is connection
    assert public_connection(None) is None


def test_an_edit_never_changes_the_stored_token():
    existing = _whatsapp()
    edit = ChannelConnectionEdit(
        id=existing.id,
        data={"webhook_verify_token": "1065550100.****", "label": "new"},
    )

    layered = _layer_connection_edit(existing=existing, edit=edit)

    assert layered.data["webhook_verify_token"] == TOKEN
    assert layered.data["label"] == "new"


@pytest.mark.parametrize("route", ["archive", "unarchive"])
async def test_a_teardown_response_masks_the_token(route):
    connection = _whatsapp()
    service = AsyncMock()
    getattr(service, f"{route}_connection").return_value = connection
    service.describe_connection_teardown.return_value = "notice"
    service.describe_connection_restore.return_value = "notice"

    with _patched_access(True):
        response = await getattr(_router(service), f"{route}_channel_connection")(
            _make_request(uuid4(), uuid4()), connection_id=connection.id
        )

    assert TOKEN not in str(response.connection.data)
