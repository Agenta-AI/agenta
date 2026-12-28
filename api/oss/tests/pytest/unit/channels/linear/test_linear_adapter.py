"""The Linear declaration, the access token cache and the disconnect notice.
Setup, inbound events and delivery are not written yet, so these tests open the
abstract class instead of a registered adapter."""

from urllib.parse import parse_qsl
from uuid import uuid4

import httpx
import pytest

from oss.src.core.channels.adapters.linear.adapter import (
    LinearAdapter,
    LinearTokenRefused,
)
from oss.src.core.channels.adapters.linear.capabilities import (
    fetch_linear_capabilities,
)
from oss.src.core.channels.adapters.slack.capabilities import fetch_slack_capabilities
from oss.src.core.channels.dtos import (
    ChannelConnection,
    ChannelConnectionCreate,
    ChannelKeyGrain,
)
from oss.src.core.channels.service import _fill_connection_name_and_slug
from oss.src.core.channels.types import (
    ChannelConnectionIncomplete,
    ChannelCredentialRevoked,
)
from oss.src.core.channels.utils import compose_external_key
from oss.src.core.secrets.enums import ChannelSecretKind


class _FakeLinear:
    """Issues numbered tokens and accepts only the ones in `valid`."""

    def __init__(self):
        self.token_requests = []
        self.calls = []
        self.valid = {"token-1", "token-2"}
        self.expires_in = 2592000
        self.token_error = None

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/oauth/token":
            self.token_requests.append(dict(parse_qsl(request.content.decode())))
            if self.token_error:
                return httpx.Response(400, json=self.token_error)
            token = f"token-{len(self.token_requests)}"
            return httpx.Response(
                200, json={"access_token": token, "expires_in": self.expires_in}
            )
        token = request.headers["Authorization"].removeprefix("Bearer ")
        self.calls.append(token)
        if token not in self.valid:
            return httpx.Response(401)
        return httpx.Response(200, json={"data": {}})


@pytest.fixture
def linear():
    return _FakeLinear()


@pytest.fixture
def adapter(linear, monkeypatch):
    monkeypatch.setattr(LinearAdapter, "__abstractmethods__", frozenset())
    return LinearAdapter(
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(linear))
    )


def _connection(**data):
    return ChannelConnection(
        id=uuid4(),
        slug="acme",
        channel="linear",
        external_key=uuid4(),
        data={"client_id": "client", "client_secret": "secret", **data},
    )


async def _call(adapter, connection):
    return await adapter._send(connection, query="{ viewer { id } }", variables={})


def test_the_declaration():
    capabilities = fetch_linear_capabilities()
    controls = capabilities.rendering.controls

    assert (controls.update, controls.ephemeral) == (False, False)
    assert (controls.indicator, controls.steps) == ("message", True)
    assert capabilities.rendering.buttons.max == 2
    assert capabilities.rendering.text.model_dump() == {
        "format": "markdown",
        "max_chars": 40000,
    }
    assert capabilities.spaces.private is True
    assert capabilities.conversation.units == ["thread"]
    assert capabilities.addressing.sigils.command == "!"
    assert capabilities.commands == ["stop"]
    assert capabilities.identity.scope == "workspace"
    assert capabilities.identity.stable is True
    assert capabilities.people.directory is True
    assert [
        (field.name, field.label, field.secret, field.required)
        for field in capabilities.setup.fields
    ] == [
        ("client_id", "Client ID", False, True),
        ("client_secret", "Client secret", True, True),
        ("signing_secret", "Webhook signing secret", True, True),
    ]
    assert fetch_slack_capabilities().rendering.controls.steps is False


def test_each_agent_session_is_its_own_space():
    capabilities = fetch_linear_capabilities()
    keys = {
        compose_external_key(
            capabilities,
            ChannelKeyGrain.SPACE,
            {"linear_organization_id": "org", "agent_session_id": session},
        )
        for session in ("one", "two")
    }
    assert None not in keys and len(keys) == 2


def test_the_connection_is_named_after_the_workspace():
    connection = ChannelConnectionCreate(channel="linear", data={})
    _fill_connection_name_and_slug(
        connection,
        discovered={
            "linear_organization_name": "Acme",
            "application_name": "Support agent",
        },
    )
    assert connection.name == "Acme"


def test_the_vault_knows_linear():
    assert ChannelSecretKind("linear") is ChannelSecretKind.LINEAR


async def test_calls_share_one_token(adapter, linear):
    connection = _connection()

    await _call(adapter, connection)
    await _call(adapter, connection)

    assert linear.calls == ["token-1", "token-1"]
    assert linear.token_requests == [
        {
            "grant_type": "client_credentials",
            "client_id": "client",
            "client_secret": "secret",
            "scope": "read,write,app:assignable,app:mentionable",
        }
    ]


async def test_each_connection_has_its_own_token(adapter, linear):
    await _call(adapter, _connection())
    await _call(adapter, _connection())

    assert linear.calls == ["token-1", "token-2"]


async def test_a_token_near_its_expiry_is_replaced(adapter, linear):
    linear.expires_in = 60
    connection = _connection()

    await _call(adapter, connection)
    await _call(adapter, connection)

    assert linear.calls == ["token-1", "token-2"]


async def test_a_refused_token_is_replaced_and_the_call_repeated_once(adapter, linear):
    linear.valid = {"token-2"}

    response = await _call(adapter, _connection())

    assert response.status_code == 200
    assert linear.calls == ["token-1", "token-2"]


async def test_a_refused_new_token_means_the_credential_is_revoked(adapter, linear):
    linear.valid = set()

    with pytest.raises(ChannelCredentialRevoked):
        await _call(adapter, _connection())

    assert linear.calls == ["token-1", "token-2"]


async def test_a_refused_token_request_names_the_error_and_no_secret(adapter, linear):
    linear.token_error = {"error": "invalid_client"}

    with pytest.raises(LinearTokenRefused) as refused:
        await _call(adapter, _connection())

    assert refused.value.error == "invalid_client"
    assert "secret" not in str(refused.value)


async def test_a_connection_without_its_secret_makes_no_call(adapter, linear):
    with pytest.raises(ChannelConnectionIncomplete):
        await _call(adapter, _connection(client_secret=None))

    assert linear.token_requests == []


async def test_a_disconnect_says_what_is_left_and_drops_the_token(adapter, linear):
    connection = _connection()
    await _call(adapter, connection)

    notice = await adapter.revoke_installation(connection=connection)

    assert notice == (
        "Disconnected. The agent still appears in Linear until an admin deletes "
        "its app in Linear's settings."
    )
    await _call(adapter, connection)
    assert linear.calls == ["token-1", "token-2"]
