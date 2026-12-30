"""The Linear events route over HTTP, with the real LinearAdapter. The channels
service is faked to its ingress-facing surface; connections resolve through the
real external-key composition, as in production."""

import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from oss.src.apis.fastapi.channels.ingress import ChannelsIngressRouter
from oss.src.core.channels.adapters.linear.capabilities import (
    fetch_linear_capabilities,
)
from oss.src.core.channels.adapters.registry import ChannelAdapterRegistry
from oss.src.core.channels.dtos import ChannelKeyGrain
from oss.src.core.channels.utils import compose_external_key

from ..teams.test_teams_ingress import FakeChannelsService, FakeDispatch
from . import fake_linear as f


class _LinearChannelsService(FakeChannelsService):
    def connect(self, **data):
        connection = f.connection(**data)
        connection.external_key = compose_external_key(
            fetch_linear_capabilities(),
            ChannelKeyGrain.CONNECTION,
            connection.data["connection_locator"],
        )
        self.connections[connection.id] = connection
        return connection


class _FailingDispatch:
    async def kiq(self, **_):
        raise ConnectionError("the queue is down")


@pytest.fixture
def service():
    service = _LinearChannelsService()
    service.inbox_dispatch_task = FakeDispatch()
    return service


@pytest.fixture
def client(service, adapter):
    router = ChannelsIngressRouter(
        channels_service=service,
        adapter_registry=ChannelAdapterRegistry(adapters={"linear": adapter}),
    )
    app = FastAPI()
    app.include_router(router.router, prefix="/channels")
    return TestClient(app, raise_server_exceptions=False)


def _post(client, body, **signing):
    request = f.signed_request(body, **signing)
    return client.post(
        "/channels/linear/events/", content=request.body, headers=request.headers
    )


def test_a_signed_event_is_stored_and_answered_200(client, service):
    service.connect()

    response = _post(client, f.payload("mention"))

    assert response.status_code == 200
    assert response.json()["status"] == "accepted"
    assert len(service.recorded) == len(service.inbox_dispatch_task.calls) == 1


def test_a_retry_with_a_new_timestamp_and_signature_writes_one_row(client, service):
    service.connect()
    retry = f.payload("mention")
    retry["webhookTimestamp"] += 6 * 60 * 60 * 1000

    assert _post(client, f.payload("mention")).status_code == 200
    assert _post(client, retry).status_code == 200

    assert len(service.recorded) == 1


def test_linear_sends_the_event_again_when_the_queue_is_down(client, service):
    service.connect()
    service.inbox_dispatch_task = _FailingDispatch()

    assert _post(client, f.payload("mention")).status_code == 503


@pytest.mark.parametrize(
    "case", ["no connection", "wrong secret", "another workspace", "another app"]
)
def test_every_refusal_looks_the_same(client, service, case):
    body, signing = f.payload("mention"), {}
    if case != "no connection":
        service.connect()
    if case == "wrong secret":
        signing = {"secret": "wrong"}
    if case == "another workspace":
        body["organizationId"] = "another"
    if case == "another app":
        body["appUserId"] = "another"

    response = _post(client, body, **signing)

    assert (response.status_code, response.json()) == (401, {"status": "error"})
    assert service.recorded == []


def test_an_event_that_is_not_for_the_agent_is_accepted_and_not_stored(client, service):
    service.connect()

    response = _post(client, {**f.payload("mention"), "type": "Issue"})

    assert response.status_code == 200
    assert service.recorded == []


@pytest.mark.parametrize("registered, status_code", [(True, 413), (False, 404)])
def test_a_body_that_is_too_large_is_refused(service, adapter, registered, status_code):
    adapters = {"linear": adapter} if registered else {}
    app = FastAPI()
    app.include_router(
        ChannelsIngressRouter(
            channels_service=service,
            adapter_registry=ChannelAdapterRegistry(adapters=adapters),
        ).router,
        prefix="/channels",
    )
    body = b"x" * (5 * 1024 * 1024 + 1)

    response = TestClient(app).post("/channels/linear/events/", content=body)

    assert response.status_code == status_code


def test_the_stored_event_keeps_no_email_of_the_sender(client, service):
    service.connect()

    _post(client, f.payload("mention"))

    processed = service.recorded[0].data.processed.model_dump(mode="json")
    assert "sam@example.com" not in json.dumps(processed)
