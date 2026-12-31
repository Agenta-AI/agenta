"""The Linear events route over HTTP, with the real LinearAdapter. The channels
service is faked to its ingress-facing surface; connections resolve through the
real external-key composition, as in production."""

import json

import pytest
from fastapi import FastAPI, HTTPException, Request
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


def _router(service, **adapters):
    return ChannelsIngressRouter(
        channels_service=service,
        adapter_registry=ChannelAdapterRegistry(adapters=adapters),
    )


def _request(receive, **headers):
    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/channels/linear/events/",
            "headers": [(k.encode(), v.encode()) for k, v in headers.items()],
        },
        receive,
    )


async def _never_read():
    raise AssertionError("the body was read")


async def test_the_body_is_not_read_while_linear_is_off(service):
    with pytest.raises(HTTPException) as refused:
        await _router(service).ingest_linear_event(_request(_never_read))

    assert refused.value.status_code == 404


async def test_a_body_that_says_it_is_too_large_is_not_read(service, adapter):
    request = _request(_never_read, **{"content-length": str(5 * 1024 * 1024 + 1)})

    response = await _router(service, linear=adapter).ingest_linear_event(request)

    assert response.status_code == 413


async def test_a_streamed_body_is_read_only_up_to_the_limit(service, adapter):
    chunks = []

    async def receive():
        chunks.append(1)
        return {"type": "http.request", "body": b"x" * 1024 * 1024, "more_body": True}

    response = await _router(service, linear=adapter).ingest_linear_event(
        _request(receive)
    )

    assert response.status_code == 413
    assert len(chunks) == 6
    assert service.recorded == []


def test_the_stored_event_keeps_no_email_of_the_sender(client, service):
    service.connect()

    _post(client, f.payload("mention"))

    processed = service.recorded[0].data.processed.model_dump(mode="json")
    assert "sam@example.com" not in json.dumps(processed)
