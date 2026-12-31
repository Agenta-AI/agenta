"""The Linear declaration, the access token cache and the disconnect notice."""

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
from oss.src.core.channels.dtos import ChannelConnectionCreate, ChannelKeyGrain
from oss.src.core.channels.service import _fill_connection_name_and_slug
from oss.src.core.channels.types import (
    ChannelConnectionIncomplete,
    ChannelCredentialRevoked,
    ChannelsError,
)
from oss.src.core.channels.utils import (
    compose_external_key,
    delivery_outcome_unknown,
    delivery_refused,
)

from .fake_linear import adapter_for
from .fake_linear import connection as _connection


async def _call(adapter, connection):
    return await adapter._send(connection, query="{ viewer { id } }", variables={})


def test_the_declaration():
    capabilities = fetch_linear_capabilities()
    controls = capabilities.rendering.controls

    assert (controls.update, controls.ephemeral) == (False, False)
    assert (controls.indicator, controls.steps) == ("message", True)
    assert (controls.progress_reopens, controls.stop_shown) == (True, True)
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
    others = fetch_slack_capabilities().rendering.controls
    assert (others.steps, others.progress_reopens, others.stop_shown) == (False,) * 3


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


async def test_calls_share_one_token(adapter, linear):
    connection = _connection()

    await _call(adapter, connection)
    await _call(adapter, connection)

    assert linear.calls == ["token-1", "token-1"]
    assert linear.token_requests == [
        {
            "grant_type": "client_credentials",
            "client_id": "client",
            "client_secret": "secret-value",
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

    await _call(adapter, _connection())

    assert linear.calls == ["token-1", "token-2"]


async def test_a_refused_new_token_means_the_credential_is_revoked(adapter, linear):
    linear.valid = set()

    with pytest.raises(ChannelCredentialRevoked):
        await _call(adapter, _connection())

    assert linear.calls == ["token-1", "token-2"]


@pytest.mark.parametrize(
    "error", ["invalid_secret", "invalid_client", "unauthorized_client"]
)
async def test_refused_credentials_mean_the_credential_is_revoked(
    adapter, linear, error
):
    linear.token_error = {"error": error}

    with pytest.raises(ChannelCredentialRevoked) as revoked:
        await _call(adapter, _connection())

    assert "secret-value" not in str(revoked.value)


async def test_another_token_error_does_not_revoke_the_credential(adapter, linear):
    linear.token_status, linear.token_error = 503, {"error": "unavailable"}

    with pytest.raises(LinearTokenRefused) as refused:
        await _call(adapter, _connection())

    # Nothing was posted, so the outbox may try again.
    assert not delivery_refused(refused.value)
    assert not delivery_outcome_unknown(refused.value)


async def test_a_token_request_with_no_answer_can_be_tried_again():
    def no_answer(request):
        raise httpx.ReadTimeout("no answer", request=request)

    with pytest.raises(ChannelsError) as failed:
        await _call(adapter_for(no_answer), _connection())

    assert not isinstance(failed.value, ChannelCredentialRevoked)
    assert not delivery_outcome_unknown(failed.value)


async def test_a_redirect_never_carries_the_credentials_to_another_address():
    hosts = []

    def redirect(request):
        hosts.append(request.url.host)
        return httpx.Response(307, headers={"location": "https://other.example/"})

    adapter = LinearAdapter()
    adapter._client._transport = httpx.MockTransport(redirect)

    with pytest.raises(LinearTokenRefused):
        await _call(adapter, _connection())

    assert hosts == ["api.linear.app"]


async def test_new_credentials_never_use_the_token_of_the_old_ones(adapter, linear):
    connection = _connection()
    await _call(adapter, connection)
    connection.data["client_secret"] = "secret-value-2"

    await _call(adapter, connection)

    assert linear.calls == ["token-1", "token-2"]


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
