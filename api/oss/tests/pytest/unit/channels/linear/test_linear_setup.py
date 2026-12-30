"""The prefilled app link and the check of the values with Linear."""

import json
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from oss.src.core.channels.adapters.linear.manifest import linear_app_name
from oss.src.core.channels.dtos import (
    ChannelConnectionCreate,
    ChannelKeyGrain,
    ChannelSetupIdentity,
)
from oss.src.core.channels.types import (
    ChannelConnectionIncomplete,
    ChannelConnectionVerificationFailed,
)

from oss.src.core.channels.utils import compose_external_key

from . import fake_linear as f

_URL = "https://agenta.example.com/api/channels/linear/events/"
_CREDENTIALS = {"client_secret": "secret-value", "signing_secret": f.SIGNING_SECRET}
_REJECTED = (
    "Linear rejected this client ID or client secret. Copy both again from the "
    "app's page in Linear."
)


async def _document(adapter, *, request_url=_URL, **identity):
    return await adapter.build_setup_document(
        request_url=request_url, identity=ChannelSetupIdentity(**identity)
    )


async def test_the_link_opens_linears_form_with_the_manifest(adapter):
    document = await _document(
        adapter, name="Triage helper", description="Sorts\nnew  issues"
    )

    link = urlsplit(document.link)
    assert f"{link.scheme}://{link.netloc}{link.path}" == (
        "https://linear.app/settings/api/applications/new"
    )
    manifest = json.loads(parse_qs(link.query)["manifest"][0])
    assert manifest == json.loads(document.content)
    assert manifest == {
        "schemaVersion": "1.0.0",
        "display": {
            "iconUrl": "https://agenta.ai/android-chrome-512x512.png",
            "description": "Sorts new issues",
        },
        "developer": {"name": "Agenta"},
        "oauth": {
            "client_name": "Triage helper",
            "client_uri": "https://agenta.ai",
            "redirect_uris": ["https://agenta.ai"],
            "grant_types": ["authorization_code", "client_credentials"],
        },
        "webhook": {"url": _URL, "resourceTypes": ["AgentSessionEvent"]},
    }


async def test_an_agent_without_a_description_sends_none(adapter):
    document = await _document(adapter, name="Triage helper", description=" \n ")

    assert "description" not in json.loads(document.content)["display"]


@pytest.mark.parametrize(
    "name, expected",
    [
        ("Triage helper", "Triage helper"),
        ("Linear triage", "triage"),
        ("Linearity helper", "helper"),
        ("My nonLINEAR  bot", "My bot"),
        ("Docs https://example.com/a?b=c bot", "Docs bot"),
        ("Linear", "Agenta agent"),
        ("Linear X", "Agenta agent"),
        ("", "Agenta agent"),
        (None, "Agenta agent"),
        ("a" * 200, "a" * 80),
    ],
)
def test_the_name_fits_linears_rules(name, expected):
    assert linear_app_name(name) == expected


@pytest.mark.parametrize(
    "base_url",
    [
        "http://agenta.example.com/api",
        "http://localhost/api",
        "https://localhost/api",
        "https://agenta.localhost/api",
        "https://127.0.0.1:8080/api",
        "https://[::1]/api",
    ],
)
async def test_an_address_linear_cannot_reach_gets_no_link(adapter, base_url):
    url = f"{base_url}/channels/linear/events/"

    document = await _document(adapter, request_url=url, name="Triage helper")

    assert document.link is None
    # The screen names this address.
    assert json.loads(document.content)["webhook"]["url"] == url


async def _verify(adapter, *, credentials=_CREDENTIALS, stored=False, **locator):
    key = compose_external_key(
        await adapter.fetch_capabilities(),
        ChannelKeyGrain.CONNECTION,
        {
            "linear_organization_id": f.ORGANIZATION_ID,
            "app_user_id": f.APP_USER_ID,
            **locator,
        },
    )
    return await adapter.verify_connection(
        connection=ChannelConnectionCreate(
            channel="linear",
            data={"client_id": " client "},
            external_key=key if stored else None,
        ),
        credentials=credentials,
    )


async def test_valid_values_return_the_workspace_and_the_app_user(
    adapter, linear, monkeypatch
):
    from oss.src.core.channels.adapters.linear import adapter as module

    monkeypatch.setattr(module.env.agenta, "api_url", "https://agenta.example.com/api/")

    assert await _verify(adapter) == {
        "client_id": "client",
        "linear_organization_id": f.ORGANIZATION_ID,
        "linear_organization_name": "Acme",
        "linear_url_key": "acme",
        "app_user_id": f.APP_USER_ID,
        "application_name": "Triage helper",
        "webhook_url": _URL,
    }
    assert linear.token_requests[0]["client_id"] == "client"


@pytest.mark.parametrize(
    "error, message",
    [
        ("invalid_secret", _REJECTED),
        ("invalid_client", _REJECTED),
        (
            "unauthorized_client",
            "Turn on client credentials for this app in Linear, then try again.",
        ),
        (
            "invalid_scope",
            "Linear did not let this app act as an agent. Ask a Linear admin to "
            "approve the app, then try again.",
        ),
        ("other", "Could not check these values with Linear. Try again."),
    ],
)
async def test_each_token_error_has_its_message(adapter, linear, error, message):
    linear.token_error = {"error": error}

    with pytest.raises(ChannelConnectionVerificationFailed) as failed:
        await _verify(adapter)

    assert failed.value.message == message


async def test_a_new_secret_for_a_deleted_app_says_that_it_is_gone(adapter, linear):
    linear.token_error = {"error": "invalid_client"}

    with pytest.raises(ChannelConnectionVerificationFailed) as failed:
        await _verify(adapter, stored=True)

    assert failed.value.message == (
        "This app no longer exists in Linear. Connect a new app."
    )


@pytest.mark.parametrize("answer", ["no answer", "API error", "not JSON"])
async def test_any_other_failure_asks_to_try_again(linear, answer):
    def handler(request):
        if answer == "no answer":
            raise httpx.ConnectError("no answer", request=request)
        if answer == "not JSON":
            return httpx.Response(200, text="<html>")
        linear.api_error = (200, {"code": "INTERNAL_SERVER_ERROR"})
        return linear(request)

    with pytest.raises(ChannelConnectionVerificationFailed) as failed:
        await _verify(f.adapter_for(handler))

    assert failed.value.message == (
        "Could not check these values with Linear. Try again."
    )


@pytest.mark.parametrize("missing", ["client_secret", "signing_secret"])
async def test_a_setup_without_a_secret_makes_no_call(adapter, linear, missing):
    credentials = {k: v for k, v in _CREDENTIALS.items() if k != missing}

    with pytest.raises(ChannelConnectionIncomplete):
        await _verify(adapter, credentials=credentials)

    assert linear.token_requests == []


async def test_a_new_signing_secret_alone_makes_no_call(adapter, linear):
    discovered = await _verify(
        adapter, credentials={"signing_secret": "new"}, stored=True
    )

    assert discovered == {}
    assert linear.token_requests == []


@pytest.mark.parametrize("key", ["linear_organization_id", "app_user_id"])
async def test_a_new_secret_of_another_app_is_refused(adapter, key):
    with pytest.raises(ChannelConnectionVerificationFailed) as failed:
        await _verify(adapter, stored=True, **{key: "another"})

    assert failed.value.message == (
        "This client secret belongs to another Linear app. Connect that app as a "
        "new connection."
    )


@pytest.mark.parametrize("blank", ["", "  "])
@pytest.mark.parametrize("field", ["client_secret", "signing_secret"])
async def test_a_blank_secret_is_refused_for_a_stored_connection(
    adapter, linear, field, blank
):
    credentials = {"client_secret": "new", "signing_secret": "new", field: blank}

    with pytest.raises(ChannelConnectionIncomplete):
        await _verify(adapter, credentials=credentials, stored=True)

    assert linear.token_requests == []


async def test_a_new_client_secret_alone_is_checked(adapter, linear):
    await _verify(adapter, credentials={"client_secret": "new"}, stored=True)

    assert linear.token_requests[0]["client_secret"] == "new"
