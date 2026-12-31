"""The worker tries again when the address of a webhook is not resolved, inside one task."""

import socket
import time
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpcore
import pytest

from agenta.sdk.utils import net
from oss.src.core.webhooks.types import WEBHOOK_LOOKUP_RETRIES
from oss.src.tasks.taskiq.webhooks.tasks import deliver_webhook
from oss.src.utils import crypting
from oss.src.utils.crypting import encrypt
from oss.src.utils.env import env

TRIES = WEBHOOK_LOOKUP_RETRIES + 1
PUBLIC = "93.184.216.34"
SLOW = object()
OK = b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"


@pytest.fixture
def network(monkeypatch):
    """`answers` are the results of the lookups in order. The last one repeats."""
    state = MagicMock(answers=[], lookups=0, connects=[])

    def lookup(host, *args, **kwargs):
        assert host == "tenant.example"
        state.lookups += 1
        answer = state.answers.pop(0) if len(state.answers) > 1 else state.answers[0]
        if answer is SLOW:
            time.sleep(0.15)
            answer = PUBLIC
        if isinstance(answer, Exception):
            raise answer
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (answer, 0))]

    async def connect(self, host, *args, **kwargs):
        state.connects.append(host)
        return httpcore.AsyncMockStream([OK])

    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    monkeypatch.setattr(env.agenta, "crypt_key", "unit-test-crypt-key-32-bytes-000")
    monkeypatch.setattr(net, "_LOOKUP_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    monkeypatch.setattr(httpcore.AnyIOBackend, "connect_tcp", connect)
    crypting._get_fernet.cache_clear()
    yield state
    crypting._get_fernet.cache_clear()


async def _deliver():
    """One run of the task, on its first attempt. Returns the one record it writes. No
    outcome of a lookup plans a new try of the delivery."""
    dao = MagicMock(create_delivery=AsyncMock())
    schedule_retry = AsyncMock()
    await deliver_webhook(
        project_id=uuid4(),
        delivery_id=uuid4(),
        subscription_id=uuid4(),
        event_id=uuid4(),
        event_type="environments.revisions.committed",
        url="https://tenant.example/hook",
        headers={},
        payload_fields=None,
        auth_mode="authorization",
        event={},
        subscription={},
        encrypted_secret=encrypt("value"),
        schedule_retry=schedule_retry,
        dao=dao,
    )
    dao.create_delivery.assert_awaited_once()
    schedule_retry.assert_not_awaited()
    return dao.create_delivery.await_args.kwargs["delivery"]


# The first lookup checks the address, the second one belongs to the connection.
@pytest.mark.parametrize(
    "answers",
    [
        [SLOW, PUBLIC],
        [PUBLIC, SLOW, PUBLIC],
        [PUBLIC, socket.gaierror("try again"), PUBLIC],
    ],
)
async def test_a_lookup_that_works_later_delivers_once(network, answers):
    network.answers = answers
    record = await _deliver()
    assert (record.status.code, record.status.message) == ("200", "success")
    assert network.connects == [PUBLIC]


@pytest.mark.parametrize("before", [[], [PUBLIC]])
async def test_a_lookup_that_stays_slow_fails_after_the_last_try(network, before):
    network.answers = [*before, SLOW]
    record = await _deliver()
    assert (record.status.code, record.status.message) == ("400", "failed")
    assert record.data.error == "The address could not be resolved in time."
    assert network.lookups == len(before) + TRIES
    assert not network.connects


@pytest.mark.parametrize("before", [[], [PUBLIC]])
async def test_a_refused_address_ends_without_another_try(network, before):
    network.answers = [*before, "10.0.0.1"]
    record = await _deliver()
    assert (record.status.code, record.status.message) == ("400", "failed")
    assert record.data.error in (
        "Webhook URL resolves to a blocked IP range.",
        "The address is not allowed.",
    )
    assert network.lookups == len(before) + 1
    assert not network.connects
