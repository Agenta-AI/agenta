"""The hosted Telegram ingress names the bound project and connection in the access
line. Only the channels service, the binding service and the adapter are faked."""

import json
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from oss.src.apis.fastapi.channels.ingress import ChannelsIngressRouter
from oss.src.core.channels.telegram_binding import BindTokenError
from oss.src.core.channels.types import ChannelNotSupported
from oss.src.middlewares import access_log
from oss.src.middlewares.access_log import AccessLogMiddleware
from oss.src.utils.env import env

BOT_ID = "123456"
SECRET = "hosted-webhook-secret"
BOUND_CHAT = 1001
UNBOUND_CHAT = 2002


class FakeAdapterRegistry:
    def __init__(self, adapters):
        self._adapters = adapters

    def get(self, channel):
        if channel not in self._adapters:
            raise ChannelNotSupported(channel=channel)
        return self._adapters[channel]


class FakeHostedAdapter:
    def __init__(self):
        self.said = []

    async def parse_event(self, *, body, connection):
        return SimpleNamespace(external_id="update-1")

    async def post_message(self, **kwargs):
        self.said.append(kwargs)


class FakeChannelsService:
    def __init__(self, project_id, connection_id):
        self.project_id = project_id
        self.connection_id = connection_id
        self.recorded = []

    async def fetch_connection(self, *, project_id, connection_id):
        if (project_id, connection_id) == (self.project_id, self.connection_id):
            return SimpleNamespace(id=connection_id)
        return None

    async def record_and_enqueue_inbox_event(self, **kwargs):
        self.recorded.append(kwargs)


class FakeBindingService:
    def __init__(self, binding):
        self.binding = binding

    async def resolve_bound_connection(self, *, bot_id, chat_id):
        return self.binding if chat_id == str(BOUND_CHAT) else None

    async def consume_bind_token(self, *, token, bot_id, chat_id, sender_id):
        if token != "good-token":
            raise BindTokenError("unknown token")
        return self.binding


@pytest.fixture
def lines(monkeypatch):
    recorded = []
    monkeypatch.setattr(
        access_log,
        "log",
        SimpleNamespace(
            info=lambda event, **fields: recorded.append(fields),
            warning=lambda *a, **k: None,
        ),
    )
    return recorded


@pytest.fixture
def hosted(monkeypatch):
    monkeypatch.setattr(env.channels.telegram, "bot_token", f"{BOT_ID}:token")
    monkeypatch.setattr(env.channels.telegram, "bot_username", "agenta_test_bot")
    monkeypatch.setattr(env.channels.telegram, "webhook_secret", SECRET)

    binding = SimpleNamespace(project_id=uuid4(), connection_id=uuid4())
    service = FakeChannelsService(binding.project_id, binding.connection_id)
    router = ChannelsIngressRouter(
        channels_service=service,
        adapter_registry=FakeAdapterRegistry({"telegram_hosted": FakeHostedAdapter()}),
        telegram_binding_service=FakeBindingService(binding),
    )
    app = FastAPI()
    app.include_router(router.router, prefix="/channels")
    return TestClient(AccessLogMiddleware(app)), service, binding


def _update(client, chat_id, text="hello", secret=SECRET):
    body = {
        "update_id": 1,
        "message": {
            "message_id": 1,
            "chat": {"id": chat_id, "type": "private"},
            "from": {"id": chat_id},
            "text": text,
        },
    }
    return client.post(
        f"/channels/telegram/events/{BOT_ID}/",
        headers={"X-Telegram-Bot-Api-Secret-Token": secret} if secret else {},
        content=json.dumps(body).encode(),
    )


def test_a_bound_chat_names_its_project_and_connection(hosted, lines):
    client, service, binding = hosted

    assert _update(client, BOUND_CHAT).status_code == 202

    [line] = lines
    assert len(service.recorded) == 1
    assert line["project_id"] == str(binding.project_id)
    assert line["channel_connection_id"] == str(binding.connection_id)


def test_an_unbound_chat_names_no_project(hosted, lines):
    client, service, _ = hosted

    assert _update(client, UNBOUND_CHAT).status_code == 202

    [line] = lines
    assert service.recorded == []
    assert line["project_id"] is None
    assert line["channel_connection_id"] is None


def test_a_completed_bind_names_its_project_and_a_refused_one_names_none(hosted, lines):
    client, _, binding = hosted

    assert _update(client, UNBOUND_CHAT, "/start good-token").status_code == 202
    assert _update(client, UNBOUND_CHAT, "/start spent-token").status_code == 202

    bound, refused = lines
    assert bound["project_id"] == str(binding.project_id)
    assert bound["channel_connection_id"] == str(binding.connection_id)
    assert refused["project_id"] is None
    assert refused["channel_connection_id"] is None


@pytest.mark.parametrize("secret", ["wrong-secret", None])
def test_a_wrong_or_missing_secret_is_refused_and_names_no_project(
    hosted, lines, secret
):
    client, service, _ = hosted

    assert _update(client, BOUND_CHAT, secret=secret).status_code == 401

    [line] = lines
    assert service.recorded == []
    assert line["project_id"] is None
    assert line["channel_connection_id"] is None
    assert line["refusal_reason"] == "invalid_credential"


def test_a_bind_to_a_missing_connection_names_no_project(hosted, lines):
    client, service, _ = hosted
    service.connection_id = uuid4()

    assert _update(client, UNBOUND_CHAT, "/start good-token").status_code == 202

    [line] = lines
    assert line["project_id"] is None
    assert line["channel_connection_id"] is None
