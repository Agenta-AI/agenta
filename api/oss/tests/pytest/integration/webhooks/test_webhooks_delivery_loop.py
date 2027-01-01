"""Webhook deliveries through the real dispatcher, queue, worker loop and database.

Only the HTTP call to the receiver is replaced. Every test runs with a secret in the old
format and with one in the new format. Needs a reachable Redis at
`REDIS_URI_DURABLE` (or `REDIS_URI`); skipped without one. Each test uses its own queue.
"""

import asyncio
import hashlib
import hmac
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import httpx
import pytest
from redis.asyncio import Redis
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from taskiq.receiver import Receiver

from agenta.sdk.utils.net import EgressRefused

from oss.src.core.events.dtos import Event
from oss.src.core.events.types import EventType, RequestType
from oss.src.core.secrets.dtos import SecretOwner
from oss.src.core.secrets.enums import SecretKind, SecretOwnerKind
from oss.src.core.secrets.sealing import KEY_BYTES, DataKey, close_value
from oss.src.core.secrets.services import VaultService
from oss.src.core.secrets.types import MasterKeyUnavailable, SecretDoesNotOpen
from oss.src.core.secrets.headers import (
    MaskedHeaderValueError,
    mask_header_values,
)
from oss.src.core.webhooks import delivery as delivery_module
from oss.src.core.webhooks import service as service_module
from oss.src.core.webhooks.delivery import (
    SECRET_NOT_READABLE_ERROR,
    make_delivery_id,
    subscription_context,
)
from oss.src.core.webhooks.exceptions import (
    WebhookAuthorizationSecretRequiredError,
    WebhookSecretNotReadableError,
    WebhookSubscriptionNotFoundError,
)
from oss.src.core.webhooks.service import WebhooksService
from oss.src.core.webhooks.types import (
    WebhookEventType,
    WebhookSubscriptionCreate,
    WebhookSubscriptionData,
    WebhookSubscriptionEdit,
)
from oss.src.dbs.postgres.secrets.dao import SecretsDAO
from oss.src.dbs.postgres.webhooks.dao import WebhooksDAO
from oss.src.tasks.asyncio.webhooks.dispatcher import WebhooksDispatcher
from oss.src.tasks.taskiq.shared.broker import (
    ProducerOnlyRedisStreamBroker,
)
from oss.src.tasks.taskiq.shared import retries
from oss.src.tasks.taskiq.webhooks import tasks
from oss.src.tasks.taskiq.webhooks import worker as worker_module
from oss.src.tasks.taskiq.webhooks.broker import WebhooksRedisStreamBroker
from oss.src.tasks.taskiq.webhooks.worker import WebhooksWorker
from oss.src.utils import caching
from oss.src.utils.crypting import encrypt
from oss.src.utils.env import env
from oss.tests.pytest.utils.data_keys import add_local_data_key, as_former_release

pytestmark = pytest.mark.integration

FORMER_URL = "https://former.example.com/hook"
NEW_URL = "https://new.example.com/hook"
CONSUMER_GROUP = "worker-webhooks"
RETRY_DELAYS = (0.01, 0.02, 0.03, 0.04, 0.05)


class _Pipeline:
    """The two processes of a delivery: a producer with the dispatcher, and a worker."""

    def __init__(self, *, scope, redis, queue_name, data_key):
        # None: the organization stores its secrets in the old format.
        self.data_key = data_key
        self.project_id = scope["project_id"]
        self.user_id = scope["user_id"]
        self.engine = scope["engine"]
        self.redis = redis
        self.queue_name = queue_name
        self.dao = WebhooksDAO(engine=self.engine)
        self.service = WebhooksService(
            webhooks_dao=self.dao,
            vault_service=VaultService(
                secrets_dao=as_former_release(SecretsDAO(engine=self.engine))
            ),
        )
        self.sent: list = []
        # What the receiver does with each request, in order: a status code, or an error
        # to raise. It accepts every request after the last one.
        self.answers: list = []
        self.producer = ProducerOnlyRedisStreamBroker(
            url=env.redis.uri_durable, queue_name=queue_name, maxlen=1000
        )
        self.tasks = WebhooksWorker(broker=self.producer, webhooks_dao=self.dao)
        self.dispatcher = WebhooksDispatcher(
            subscriptions_dao=self.dao, deliver_task=self.tasks.deliver_event
        )

    async def send(self, *, url, payload_json, headers, **_kwargs):
        self.sent.append(
            SimpleNamespace(url=url, payload_json=payload_json, headers=headers)
        )
        answer = self.answers.pop(0) if self.answers else 200
        if isinstance(answer, Exception):
            raise answer
        return httpx.Response(answer, text="ok")

    async def subscribe(self, *, url=FORMER_URL, secret, auth_mode="authorization"):
        created = await self.service.create_subscription(
            project_id=self.project_id,
            user_id=self.user_id,
            subscription=WebhookSubscriptionCreate(
                name="notify",
                data=WebhookSubscriptionData(
                    url=url, auth_mode=auth_mode, headers={"X-Stored": "header-value"}
                ),
                secret=secret,
            ),
        )
        async with self.engine.session() as session:
            data_key_id = await session.scalar(
                text("SELECT data_key_id FROM secrets WHERE id = :id"),
                {"id": created.secret_id},
            )
        assert data_key_id == (self.data_key.id if self.data_key else None)
        return created

    async def edit(self, subscription_id, *, url, secret=None, headers=None):
        return await self.service.edit_subscription(
            project_id=self.project_id,
            user_id=self.user_id,
            subscription=WebhookSubscriptionEdit(
                id=subscription_id,
                name="notify",
                data=WebhookSubscriptionData(
                    url=url, auth_mode="authorization", headers=headers
                ),
                secret=secret,
            ),
        )

    async def delete(self, subscription) -> bool:
        return await self.service.delete_subscription(
            project_id=self.project_id, subscription_id=subscription.id
        )

    async def execute(self, statement, **values):
        async with self.engine.session() as session:
            await session.execute(text(statement), values)

    async def stored_secrets(self) -> set:
        async with self.engine.session() as session:
            return set(
                await session.scalars(
                    text("SELECT id FROM secrets WHERE project_id = :id"),
                    {"id": self.project_id},
                )
            )

    async def store_value(self, subscription, value, *, right_key=True):
        """Replace the stored value, in the format of the organization."""
        if self.data_key is None:
            statement = "UPDATE secrets SET data = pgp_sym_encrypt(:value, :key) "
            values = {
                "value": value,
                "key": env.agenta.crypt_key if right_key else "another key",
            }
        else:
            data_key = self.data_key
            if not right_key:
                data_key = DataKey(
                    id=data_key.id,
                    organization_id=data_key.organization_id,
                    key=bytes(KEY_BYTES),
                )
            statement = "UPDATE secrets SET data = :value "
            values = {
                "value": close_value(
                    data_key=data_key,
                    secret_id=subscription.secret_id,
                    owner=SecretOwner(kind=SecretOwnerKind.PROJECT, id=self.project_id),
                    kind=SecretKind.WEBHOOK_PROVIDER,
                    value=value,
                )
            }
        async with self.engine.session() as session:
            await session.execute(
                text(statement + "WHERE id = :id"),
                {**values, "id": subscription.secret_id},
            )

    async def damage_secret(self, subscription):
        await self.store_value(subscription, "{}", right_key=False)

    async def dispatch(self, event):
        await self.dispatcher.dispatch(
            batches=[
                {
                    "project_id": self.project_id,
                    "events": [SimpleNamespace(event=event)],
                }
            ]
        )

    async def queue_event(self, subscription, event):
        """The message that names the subscription and the event."""
        await self.tasks.deliver_event.kiq(
            project_id=str(self.project_id),
            subscription_id=str(subscription.id),
            event=event.model_dump(mode="json", exclude_none=True),
        )

    async def queue_former_message(self, subscription, event, *, encrypted_secret=None):
        """The message of the former release, which carries the address and the secret."""
        await self.tasks.deliver_webhook.kiq(
            project_id=str(self.project_id),
            delivery_id=str(
                make_delivery_id(
                    event_id=event.event_id, subscription_id=subscription.id
                )
            ),
            subscription_id=str(subscription.id),
            event_id=str(event.event_id),
            url=str(subscription.data.url),
            headers=subscription.data.headers or {},
            payload_fields=subscription.data.payload_fields,
            auth_mode=subscription.data.auth_mode,
            event_type=event.event_type.value,
            subscription=subscription_context(subscription),
            event=event.model_dump(mode="json", exclude_none=True),
            encrypted_secret=encrypted_secret or encrypt(subscription.secret),
        )

    async def run_worker(self):
        """The production worker loop, until no delivery is queued or waits for a try."""
        client_name = f"worker-{uuid4().hex}"
        broker = WebhooksRedisStreamBroker(
            url=env.redis.uri_durable,
            queue_name=self.queue_name,
            consumer_group_name=CONSUMER_GROUP,
            client_name=client_name,
            maxlen=1000,
        )
        WebhooksWorker(broker=broker, webhooks_dao=self.dao)
        broker.is_worker_process = True
        await broker.startup()
        stop = asyncio.Event()
        loop = asyncio.create_task(Receiver(broker, run_startup=False).listen(stop))
        try:
            async with asyncio.timeout(15):
                # An entry leaves the queue only when its task has ended.
                while await self.unfinished():
                    await asyncio.sleep(0.02)
        finally:
            stop.set()
            loop.cancel()
            await asyncio.gather(loop, return_exceptions=True)
            await broker.shutdown()
            # Until Redis notices the closed connection, its blocked read still takes the
            # next message, and the next worker of the test never sees it.
            async with asyncio.timeout(5):
                while client_name in [
                    client["name"] for client in await self.redis.client_list()
                ]:
                    await asyncio.sleep(0.01)

    async def unfinished(self) -> int:
        async with self.redis.pipeline(transaction=True) as transaction:
            transaction.xlen(self.queue_name)
            transaction.zcard(self.tasks.retries.key)
            return sum(await transaction.execute())

    async def deliveries(self):
        rows = await self.dao.query_deliveries(project_id=self.project_id)
        return {row.subscription_id: row for row in rows}

    async def cached_subscriptions(self):
        return await self.redis_cache.get(
            caching.pack(
                namespace="webhooks",
                project_id=str(self.project_id),
                key="subscriptions_without_secrets",
            )
        )


@pytest.fixture(params=["old format", "new format"])
async def pipeline(request, secrets_scope, monkeypatch):  # noqa: F811
    if not env.redis.uri_durable or not env.redis.uri_volatile:
        pytest.skip("no Redis configured")
    redis = Redis.from_url(env.redis.uri_durable, socket_connect_timeout=0.5)
    redis_cache = Redis.from_url(env.redis.uri_volatile, socket_connect_timeout=0.5)
    try:
        await redis.ping()
        await redis_cache.ping()
    except Exception:  # pylint: disable=broad-exception-caught
        await redis.aclose()
        await redis_cache.aclose()
        pytest.skip("Redis is not reachable")

    # The module's client belongs to the event loop of the first test.
    monkeypatch.setattr(caching, "_cache_engine", redis_cache)
    monkeypatch.setattr(
        delivery_module, "resolve_validated_webhook_ip", lambda url: "93.184.216.34"
    )
    monkeypatch.setattr(worker_module, "WEBHOOK_RETRY_DELAYS", RETRY_DELAYS)
    monkeypatch.setattr(retries, "POLL_INTERVAL", 0.01)

    data_key = None
    if request.param == "new format":
        engine = secrets_scope["engine"]
        async with engine.session() as session:
            organization_id = await session.scalar(
                text("SELECT organization_id FROM projects WHERE id = :id"),
                {"id": secrets_scope["project_id"]},
            )
        data_key = await add_local_data_key(
            engine, organization_id=organization_id, crypt_key=env.agenta.crypt_key
        )

    result = _Pipeline(
        data_key=data_key,
        scope=secrets_scope,
        redis=redis,
        queue_name=f"test:webhooks:{uuid4().hex}",
    )
    result.redis_cache = redis_cache
    monkeypatch.setattr(tasks, "send_webhook_request", result.send)
    # The group exists before the first message, as on a stack whose worker ran before.
    await redis.xgroup_create(result.queue_name, CONSUMER_GROUP, id="$", mkstream=True)
    await result.producer.startup()
    yield result
    await result.producer.shutdown()
    await redis.delete(result.queue_name, result.tasks.retries.key)
    await redis.aclose()
    await redis_cache.aclose()


@pytest.fixture
async def other_project(pipeline):
    """A second project of the same organization."""
    project_id = uuid4()
    async with pipeline.engine.session() as session:
        await session.execute(
            text(
                "INSERT INTO projects (id, project_name, workspace_id, organization_id) "
                "SELECT :id, 'other', workspace_id, organization_id "
                "FROM projects WHERE id = :source"
            ),
            {"id": project_id, "source": pipeline.project_id},
        )
    yield project_id
    async with pipeline.engine.session() as session:
        for statement in (
            "DELETE FROM secrets WHERE project_id = :id",
            "DELETE FROM projects WHERE id = :id",
        ):
            await session.execute(text(statement), {"id": project_id})


def _refusals(caplog, *names) -> list:
    """The log lines that name all of `names`, after a check that no line holds a secret."""
    for hidden in (
        "former-secret",
        "new-secret",
        "broken-secret",
        "stored-secret",
        "good-secret",
        "signing-secret",
        "header-value",
    ):
        assert hidden not in caplog.text
    assert env.agenta.crypt_key not in caplog.text
    lines = [record.getMessage() for record in caplog.records]
    return [line for line in lines if all(str(name) in line for name in names)]


def _event() -> Event:
    now = datetime.now(timezone.utc)
    return Event(
        request_id=uuid4(),
        event_id=uuid4(),
        request_type=RequestType.UNKNOWN,
        event_type=EventType.ENVIRONMENTS_REVISIONS_COMMITTED,
        timestamp=now,
        created_at=now,
        attributes={"revision": "r1"},
    )


@pytest.fixture(params=["does_not_open", "unavailable"])
def break_secret(request, pipeline, monkeypatch):
    """Make the secret of one subscription unreadable, in both ways."""

    async def apply(subscription):
        counter = SimpleNamespace(tries=0, expected_tries=1 + 5)
        value = subscription.secret
        open_secret = WebhooksDAO._open_secret
        if request.param == "does_not_open":
            await pipeline.damage_secret(subscription)
            counter.expected_tries = 1

        async def _open(self, *stored, **caller):
            try:
                opened = await open_secret(self, *stored, **caller)
            except SecretDoesNotOpen:
                counter.tries += 1
                raise
            if opened != value:
                return opened
            counter.tries += 1
            raise MasterKeyUnavailable()

        monkeypatch.setattr(WebhooksDAO, "_open_secret", _open)
        return counter

    return apply


async def test_an_event_reaches_the_others_and_records_the_unreadable_one(
    pipeline, break_secret, caplog
):
    good = await pipeline.subscribe(secret="good-secret")
    broken = await pipeline.subscribe(secret="broken-secret", url=NEW_URL)
    counter = await break_secret(broken)
    event = _event()

    await pipeline.dispatch(event)
    await pipeline.run_worker()

    assert [(sent.url, sent.headers["Authorization"]) for sent in pipeline.sent] == [
        (FORMER_URL, "good-secret")
    ]
    deliveries = await pipeline.deliveries()
    assert deliveries[good.id].status.message == "success"
    assert deliveries[broken.id].status.message == "failed"
    assert deliveries[broken.id].data.error == SECRET_NOT_READABLE_ERROR
    assert counter.tries == counter.expected_tries
    assert _refusals(
        caplog, "could not be opened", pipeline.project_id, broken.id, event.event_id
    )


async def test_the_worker_sends_when_the_secret_opens_on_a_later_try(
    pipeline, recorded, monkeypatch
):
    subscription = await pipeline.subscribe(secret="slow-secret")
    open_secret = WebhooksDAO._open_secret
    tries = []

    async def _open(self, *stored, **caller):
        tries.append(1)
        if len(tries) < 3:
            raise MasterKeyUnavailable()
        return await open_secret(self, *stored, **caller)

    monkeypatch.setattr(WebhooksDAO, "_open_secret", _open)

    await pipeline.queue_event(subscription, _event())
    await pipeline.run_worker()

    assert len(tries) == 3
    assert recorded == ["retrying", "retrying", "success"]
    assert [sent.headers["Authorization"] for sent in pipeline.sent] == ["slow-secret"]
    assert (await pipeline.deliveries())[subscription.id].status.message == "success"


async def test_the_worker_sends_when_the_database_answers_on_a_later_try(
    pipeline, monkeypatch
):
    subscription = await pipeline.subscribe(secret="signing-secret")
    read = WebhooksDAO.fetch_subscription_with_secret
    failures = [ConnectionRefusedError(), TimeoutError()]

    async def fails_twice(self, **kwargs):
        if failures:
            raise failures.pop()
        return await read(self, **kwargs)

    monkeypatch.setattr(WebhooksDAO, "fetch_subscription_with_secret", fails_twice)
    await pipeline.queue_event(subscription, _event())
    await pipeline.run_worker()

    assert not failures and len(pipeline.sent) == 1
    assert (await pipeline.deliveries())[subscription.id].status.message == "success"


async def test_the_former_message_is_tried_again_when_the_database_does_not_answer(
    pipeline, monkeypatch
):
    subscription = await pipeline.subscribe(secret="signing-secret")
    monkeypatch.setattr(
        WebhooksDAO, "fetch_subscription", AsyncMock(side_effect=TimeoutError())
    )
    await pipeline.queue_former_message(subscription, _event())
    await pipeline.run_worker()

    assert len(pipeline.sent) == 1
    assert (await pipeline.deliveries())[subscription.id].status.message == "success"


async def test_both_messages_send_the_same_request(pipeline):
    subscription = await pipeline.subscribe(
        secret="signing-secret", auth_mode="signature"
    )
    event = _event()

    await pipeline.queue_former_message(subscription, event)
    await pipeline.run_worker()
    await pipeline.dispatch(event)
    await pipeline.run_worker()

    former, new = pipeline.sent
    assert former.url == new.url == FORMER_URL
    assert former.payload_json == new.payload_json
    for sent in (former, new):
        fields = dict(
            part.split("=", 1)
            for part in sent.headers.pop("X-Agenta-Signature").split(",")
        )
        expected = hmac.new(
            b"signing-secret",
            f"{fields['t']}.{sent.payload_json}".encode(),
            hashlib.sha256,
        ).hexdigest()
        assert fields["v1"] == expected
    # The delivery id included, so a receiver can drop a repeated delivery.
    assert former.headers == new.headers
    assert new.headers["X-Stored"] == "header-value"


async def test_the_parameters_of_the_new_message_hold_no_secret_and_no_header_value(
    pipeline,
):
    subscription = await pipeline.subscribe(secret="signing-secret")

    await pipeline.dispatch(_event())

    ((_, fields),) = await pipeline.redis.xrange(pipeline.queue_name)
    message = b"".join(fields.values())
    assert str(subscription.id).encode() in message
    for hidden in (b"signing-secret", b"header-value", b"secret", b"example.com"):
        assert hidden not in message


async def test_the_cache_holds_no_secret_no_header_value_and_no_address(pipeline):
    subscription = await pipeline.subscribe(secret="signing-secret")
    await pipeline.dispatch(_event())

    cached = (await pipeline.cached_subscriptions()).decode()
    assert str(subscription.id) in cached
    assert "signing-secret" not in cached and "header-value" not in cached
    assert '"secret":"' not in cached and "http" not in cached

    # An edit clears it, so the next event sees the new types and state.
    await pipeline.edit(subscription.id, url=NEW_URL, secret="new-secret")
    assert await pipeline.cached_subscriptions() is None


async def test_a_subscription_is_not_read_from_another_project(pipeline, other_project):
    subscription = await pipeline.subscribe(secret="signing-secret")

    read = await pipeline.dao.fetch_subscription_with_secret(
        project_id=other_project, subscription_id=subscription.id
    )

    assert read is None


async def test_a_subscription_is_not_edited_from_another_project(
    pipeline, other_project
):
    subscription = await pipeline.subscribe(secret="signing-secret")

    edited = await pipeline.dao.edit_subscription(
        project_id=other_project,
        user_id=pipeline.user_id,
        subscription=WebhookSubscriptionEdit(
            id=subscription.id, data=WebhookSubscriptionData(url=NEW_URL)
        ),
        resolve_edit=lambda stored, requested: requested,
    )

    assert edited is None
    stored = await pipeline.dao.fetch_subscription(
        project_id=pipeline.project_id, subscription_id=subscription.id
    )
    assert str(stored.data.url) == FORMER_URL


async def test_the_secret_of_another_project_is_not_read(
    pipeline, other_project, caplog
):
    subscription = await pipeline.subscribe(secret="signing-secret")
    async with pipeline.engine.session() as session:
        await session.execute(
            text("UPDATE secrets SET project_id = :project WHERE id = :id"),
            {"project": other_project, "id": subscription.secret_id},
        )

    read = await pipeline.dao.fetch_subscription_with_secret(
        project_id=pipeline.project_id, subscription_id=subscription.id
    )

    assert read.secret_id == subscription.secret_id
    assert read.secret is None
    assert _refusals(
        caplog, "is not in its project", pipeline.project_id, subscription.id
    )


async def test_address_and_secret_changed_while_the_new_message_waits(pipeline):
    subscription = await pipeline.subscribe(secret="former-secret")
    await pipeline.queue_event(subscription, _event())

    await pipeline.edit(subscription.id, url=NEW_URL, secret="new-secret")
    await pipeline.run_worker()

    assert [(sent.url, sent.headers["Authorization"]) for sent in pipeline.sent] == [
        (NEW_URL, "new-secret")
    ]


async def test_a_read_never_mixes_the_former_and_the_new_pair(pipeline):
    subscription = await pipeline.subscribe(secret="secret-0", url=f"{NEW_URL}/0")
    done = asyncio.Event()
    seen = set()

    async def read():
        while not done.is_set():
            read = await pipeline.dao.fetch_subscription_with_secret(
                project_id=pipeline.project_id, subscription_id=subscription.id
            )
            number = str(read.data.url).rsplit("/", 1)[1]
            assert read.secret == f"secret-{number}"
            seen.add(number)

    readers = [asyncio.create_task(read()) for _ in range(4)]
    for number in range(1, 26):
        await pipeline.edit(
            subscription.id, url=f"{NEW_URL}/{number}", secret=f"secret-{number}"
        )
    done.set()
    await asyncio.gather(*readers)

    assert len(seen) > 5


async def test_a_refused_edit_keeps_the_former_secret(pipeline):
    subscription = await pipeline.subscribe(secret="former-secret")

    # A mask stands for a stored header value, and it never moves to another address.
    with pytest.raises(MaskedHeaderValueError):
        await pipeline.edit(
            subscription.id,
            url=NEW_URL,
            secret="new-secret",
            headers=mask_header_values({"headers": {"X-Stored": "header-value"}})[
                "headers"
            ],
        )

    stored = await pipeline.dao.fetch_subscription_with_secret(
        project_id=pipeline.project_id, subscription_id=subscription.id
    )
    assert (str(stored.data.url), stored.secret) == (FORMER_URL, "former-secret")


async def test_an_edit_is_checked_against_the_stored_row(pipeline, monkeypatch, caplog):
    """The check uses the row as it is stored now, not the copy read before."""
    subscription = await pipeline.subscribe(secret="former-secret")
    snapshot = await pipeline.dao.fetch_subscription(
        project_id=pipeline.project_id, subscription_id=subscription.id
    )
    await pipeline.edit(subscription.id, url=NEW_URL, secret="new-secret")

    async def _stale(**_kwargs):
        return snapshot

    monkeypatch.setattr(pipeline.dao, "fetch_subscription", _stale)
    with pytest.raises(WebhookAuthorizationSecretRequiredError):
        await pipeline.edit(subscription.id, url=FORMER_URL)

    assert _refusals(
        caplog,
        "a new authorization destination needs a secret",
        pipeline.project_id,
        subscription.id,
        pipeline.user_id,
    )


async def test_an_edit_waits_for_an_open_edit_and_checks_its_result(
    pipeline, monkeypatch
):
    subscription = await pipeline.subscribe(secret="former-secret")
    written, commit = asyncio.Event(), asyncio.Event()
    edit_subscription = pipeline.dao.edit_subscription

    async def _hold_before_the_commit(**kwargs):
        result = await edit_subscription(**kwargs)
        # Only the first edit brings a new secret.
        if kwargs.get("secret_id") is not None:
            written.set()
            await commit.wait()
        return result

    monkeypatch.setattr(pipeline.dao, "edit_subscription", _hold_before_the_commit)
    first = asyncio.create_task(
        pipeline.edit(subscription.id, url=NEW_URL, secret="new-secret")
    )
    await asyncio.wait_for(written.wait(), timeout=10)
    second = asyncio.create_task(pipeline.edit(subscription.id, url=FORMER_URL))
    finished, _ = await asyncio.wait({second}, timeout=0.5)
    commit.set()
    await first

    assert not finished
    with pytest.raises(WebhookAuthorizationSecretRequiredError):
        await second


async def test_a_value_of_another_shape_stops_only_its_own_subscription(
    pipeline, caplog
):
    good = await pipeline.subscribe(secret="good-secret")
    changed = []
    for value in (
        '{"provider": "chatgpt"}',
        '{"provider": {"client_id": "id"}}',
        '{"provider": {"key": 123}}',
        '{"provider": {"key": "\\ud800"}}',
        '{"provider": {"key": ["a"]}}',
        '{"provider": {"key": {"a": "b"}}}',
        "[]",
        "not json",
    ):
        broken = await pipeline.subscribe(secret="broken-secret", url=NEW_URL)
        changed.append(broken.id)
        await pipeline.store_value(broken, value)

    await pipeline.dispatch(_event())
    await pipeline.run_worker()

    assert [sent.headers["Authorization"] for sent in pipeline.sent] == ["good-secret"]
    deliveries = await pipeline.deliveries()
    assert deliveries[good.id].status.message == "success"
    for subscription_id in changed:
        assert deliveries[subscription_id].data.error == SECRET_NOT_READABLE_ERROR
    assert len(_refusals(caplog, "is not a webhook secret")) >= len(changed)


async def test_an_edit_adds_a_secret_to_a_subscription_without_one(pipeline):
    subscription = await pipeline.subscribe(secret="former-secret")
    async with pipeline.engine.session() as session:
        await session.execute(
            text("DELETE FROM secrets WHERE id = :id"), {"id": subscription.secret_id}
        )

    await pipeline.edit(subscription.id, url=NEW_URL, secret="new-secret")

    stored = await pipeline.dao.fetch_subscription_with_secret(
        project_id=pipeline.project_id, subscription_id=subscription.id
    )
    assert (str(stored.data.url), stored.secret) == (NEW_URL, "new-secret")


async def test_a_subscription_whose_secret_was_deleted_gets_no_request(
    pipeline, caplog
):
    subscription = await pipeline.subscribe(secret="former-secret")
    async with pipeline.engine.session() as session:
        await session.execute(
            text("DELETE FROM secrets WHERE id = :id"), {"id": subscription.secret_id}
        )
    event = _event()
    names = (pipeline.project_id, subscription.id, event.event_id)

    await pipeline.dispatch(event)
    await pipeline.run_worker()

    assert pipeline.sent == []
    delivery = (await pipeline.deliveries())[subscription.id]
    assert delivery.status.message == "failed"
    assert delivery.data.error == "Not sent, because this webhook has no secret."
    assert _refusals(caplog, delivery.data.error, *names)


async def test_a_deleted_subscription_gets_nothing(pipeline, caplog):
    subscription = await pipeline.subscribe(secret="former-secret")
    await pipeline.queue_event(subscription, _event())
    await pipeline.service.delete_subscription(
        project_id=pipeline.project_id, subscription_id=subscription.id
    )

    await pipeline.run_worker()
    # The worker loop also survives a task that raises, so the task is called here too.
    await tasks.deliver_event(
        project_id=pipeline.project_id,
        subscription_id=subscription.id,
        event=_event().model_dump(mode="json"),
        schedule_retry=None,
        dao=pipeline.dao,
    )

    assert pipeline.sent == []
    assert await pipeline.deliveries() == {}
    assert _refusals(
        caplog, "subscription is deleted", pipeline.project_id, subscription.id
    )


async def test_a_delete_also_deletes_the_secret(pipeline):
    deleted = await pipeline.subscribe(secret="former-secret")
    kept = await pipeline.subscribe(secret="good-secret")
    vault = pipeline.service.vault_service

    async def listed():
        secrets = await vault.list_secrets(project_id=pipeline.project_id)
        return {secret.id for secret in secrets}

    # Also fills the cache of the vault list.
    assert await listed() == {deleted.secret_id, kept.secret_id}

    assert await pipeline.delete(deleted)

    assert await pipeline.stored_secrets() == {kept.secret_id}
    assert await listed() == {kept.secret_id}
    assert not await pipeline.delete(deleted)


async def test_a_delete_removes_a_secret_that_does_not_open(pipeline):
    subscription = await pipeline.subscribe(secret="broken-secret")
    await pipeline.damage_secret(subscription)

    assert await pipeline.delete(subscription)

    assert await pipeline.stored_secrets() == set()


async def test_a_delete_keeps_a_secret_until_its_last_subscription_goes(pipeline):
    first = await pipeline.subscribe(secret="stored-secret")
    second = await pipeline.subscribe(secret="former-secret")
    await pipeline.execute(
        "UPDATE webhook_subscriptions SET secret_id = :secret_id WHERE id = :id",
        secret_id=first.secret_id,
        id=second.id,
    )
    await pipeline.execute("DELETE FROM secrets WHERE id = :id", id=second.secret_id)

    await pipeline.delete(first)
    assert await pipeline.stored_secrets() == {first.secret_id}

    await pipeline.delete(second)
    assert await pipeline.stored_secrets() == set()


async def test_a_delete_keeps_a_secret_of_another_kind(pipeline):
    subscription = await pipeline.subscribe(secret="stored-secret")
    await pipeline.execute(
        "UPDATE secrets SET kind = 'CUSTOM_SECRET' WHERE id = :id",
        id=subscription.secret_id,
    )

    assert await pipeline.delete(subscription)

    assert await pipeline.stored_secrets() == {subscription.secret_id}


async def test_a_delete_from_another_project_deletes_nothing(pipeline, other_project):
    subscription = await pipeline.subscribe(secret="stored-secret")

    assert not await pipeline.service.delete_subscription(
        project_id=other_project, subscription_id=subscription.id
    )

    assert await pipeline.stored_secrets() == {subscription.secret_id}


async def test_a_delete_that_fails_keeps_the_subscription_and_the_secret(
    pipeline, monkeypatch
):
    subscription = await pipeline.subscribe(secret="stored-secret")
    execute = AsyncSession.execute

    async def _fails_on_the_secret(self, statement, *args, **kwargs):
        if str(statement).startswith("DELETE FROM secrets"):
            raise ConnectionResetError()
        return await execute(self, statement, *args, **kwargs)

    with monkeypatch.context() as patched:
        patched.setattr(AsyncSession, "execute", _fails_on_the_secret)
        with pytest.raises(ConnectionResetError):
            await pipeline.delete(subscription)

    assert await pipeline.stored_secrets() == {subscription.secret_id}
    assert await pipeline.dao.fetch_subscription(
        project_id=pipeline.project_id, subscription_id=subscription.id
    )


@pytest.mark.parametrize("has_secret", [True, False])
async def test_a_delete_waits_for_an_open_edit_and_removes_its_secret(
    pipeline, monkeypatch, has_secret
):
    subscription = await pipeline.subscribe(secret="former-secret")
    if not has_secret:
        # The open edit then stores a new secret, which the delete cannot see yet.
        await pipeline.execute(
            "DELETE FROM secrets WHERE id = :id", id=subscription.secret_id
        )
    written, commit = asyncio.Event(), asyncio.Event()
    edit_subscription = pipeline.dao.edit_subscription

    async def _hold_before_the_commit(**kwargs):
        result = await edit_subscription(**kwargs)
        written.set()
        await commit.wait()
        return result

    monkeypatch.setattr(pipeline.dao, "edit_subscription", _hold_before_the_commit)
    edit = asyncio.create_task(
        pipeline.edit(subscription.id, url=NEW_URL, secret="new-secret")
    )
    await asyncio.wait_for(written.wait(), timeout=10)
    delete = asyncio.create_task(pipeline.delete(subscription))
    finished, _ = await asyncio.wait({delete}, timeout=0.5)
    commit.set()

    assert not finished
    assert (await edit).secret == "new-secret"
    assert await delete
    assert await pipeline.stored_secrets() == set()


async def test_a_deleted_subscription_gets_nothing_from_the_former_message(
    pipeline, caplog
):
    subscription = await pipeline.subscribe(secret="former-secret")
    await pipeline.queue_former_message(subscription, _event())
    await pipeline.delete(subscription)

    await pipeline.run_worker()

    assert pipeline.sent == []
    assert _refusals(
        caplog, "subscription is deleted", pipeline.project_id, subscription.id
    )


@pytest.mark.parametrize("answer", [200, 500])
async def test_a_delete_while_a_request_is_open_stops_the_later_tries(
    pipeline, caplog, monkeypatch, answer
):
    subscription = await pipeline.subscribe(secret="former-secret")
    pipeline.answers = [answer]

    async def _send_and_delete(**kwargs):
        response = await pipeline.send(**kwargs)
        await pipeline.delete(subscription)
        return response

    monkeypatch.setattr(tasks, "send_webhook_request", _send_and_delete)
    await pipeline.queue_event(subscription, _event())

    await pipeline.run_worker()

    assert len(pipeline.sent) == 1
    assert await pipeline.deliveries() == {}
    assert "was not written" not in caplog.text


async def test_a_delete_during_a_test_delivery_is_answered_as_not_found(
    pipeline, monkeypatch
):
    subscription = await pipeline.subscribe(secret="stored-secret")

    async def _send_and_delete(**kwargs):
        response = await pipeline.send(**kwargs)
        await pipeline.delete(subscription)
        return response

    monkeypatch.setattr(service_module, "send_webhook_request", _send_and_delete)

    with pytest.raises(WebhookSubscriptionNotFoundError):
        await pipeline.service.test_subscription(
            project_id=pipeline.project_id,
            user_id=pipeline.user_id,
            subscription=WebhookSubscriptionEdit(
                id=subscription.id, name="notify", data=subscription.data
            ),
        )


async def test_an_inactive_subscription_gets_a_record_and_no_request(pipeline):
    subscription = await pipeline.subscribe(secret="former-secret")
    await pipeline.queue_event(subscription, _event())
    await pipeline.service.set_subscription_active(
        project_id=pipeline.project_id,
        user_id=pipeline.user_id,
        subscription_id=subscription.id,
        is_active=False,
    )

    await pipeline.run_worker()

    assert pipeline.sent == []
    delivery = (await pipeline.deliveries())[subscription.id]
    assert delivery.status.message == "skipped"
    assert "not active" in delivery.data.error


@pytest.mark.parametrize(
    "event_type, message",
    [
        (EventType.ENVIRONMENTS_REVISIONS_COMMITTED, "skipped"),
        (EventType.WEBHOOKS_SUBSCRIPTIONS_TESTED, "success"),
    ],
)
async def test_an_event_type_removed_while_the_new_message_waits(
    pipeline, event_type, message
):
    subscription = await pipeline.subscribe(secret="former-secret")
    event = _event().model_copy(update={"event_type": event_type})
    await pipeline.queue_event(subscription, event)
    await pipeline.service.edit_subscription(
        project_id=pipeline.project_id,
        user_id=pipeline.user_id,
        subscription=WebhookSubscriptionEdit(
            id=subscription.id,
            name="notify",
            data=WebhookSubscriptionData(
                url=NEW_URL,
                auth_mode="authorization",
                event_types=[WebhookEventType.TRACES_FETCHED],
            ),
            secret="new-secret",
        ),
    )

    await pipeline.run_worker()

    assert len(pipeline.sent) == (message == "success")
    delivery = (await pipeline.deliveries())[subscription.id]
    assert delivery.status.message == message


async def test_the_former_message_with_a_secret_that_does_not_open(pipeline, caplog):
    subscription = await pipeline.subscribe(secret="former-secret")
    event = _event()
    await pipeline.queue_former_message(
        subscription, event, encrypted_secret="not-a-ciphertext"
    )

    await pipeline.run_worker()

    assert pipeline.sent == []
    delivery = (await pipeline.deliveries())[subscription.id]
    assert delivery.status.message == "failed"
    assert delivery.data.error == SECRET_NOT_READABLE_ERROR
    assert _refusals(
        caplog, "does not open", pipeline.project_id, subscription.id, event.event_id
    )


async def test_a_test_delivery_refuses_an_unreadable_secret(
    pipeline, break_secret, caplog
):
    subscription = await pipeline.subscribe(secret="stored-secret")
    await break_secret(subscription)

    with pytest.raises(WebhookSecretNotReadableError):
        await pipeline.service.test_subscription(
            project_id=pipeline.project_id,
            user_id=pipeline.user_id,
            subscription=WebhookSubscriptionEdit(
                id=subscription.id, name="notify", data=subscription.data
            ),
        )

    assert _refusals(
        caplog,
        "Test delivery refused",
        pipeline.project_id,
        subscription.id,
        pipeline.user_id,
    )


async def test_an_error_while_opening_names_neither_the_key_nor_the_value(pipeline):
    subscription = await pipeline.subscribe(secret="stored-secret")
    await pipeline.damage_secret(subscription)

    with pytest.raises(WebhookSecretNotReadableError) as raised:
        await pipeline.dao.fetch_subscription_with_secret(
            project_id=pipeline.project_id, subscription_id=subscription.id
        )

    assert not raised.value.temporary
    assert raised.value.__suppress_context__
    assert env.agenta.crypt_key not in str(raised.value)


def test_the_delivery_id_did_not_change():
    """Pods of two releases derive the same id for the same delivery."""
    assert delivery_module.make_delivery_id(
        event_id=UUID("00000000-0000-0000-0000-000000000001"),
        subscription_id=UUID("00000000-0000-0000-0000-000000000002"),
    ) == UUID("1e928257-6506-5001-bf99-f8fa19075d5f")


@pytest.fixture
def recorded(pipeline, monkeypatch):
    """The status of every record written, in order."""
    statuses = []
    create_delivery = pipeline.dao.create_delivery

    async def _create_delivery(**kwargs):
        statuses.append(kwargs["delivery"].status.message)
        return await create_delivery(**kwargs)

    monkeypatch.setattr(pipeline.dao, "create_delivery", _create_delivery)
    return statuses


async def test_a_delivery_is_sent_again_until_the_receiver_accepts_it(
    pipeline, recorded
):
    subscription = await pipeline.subscribe(secret="stored-secret")
    pipeline.answers = [
        503,
        httpx.ReadTimeout("no answer"),
        httpx.ConnectError("refused"),
    ]

    await pipeline.dispatch(_event())
    await pipeline.run_worker()

    assert len(pipeline.sent) == 4
    assert len({sent.headers["Idempotency-Key"] for sent in pipeline.sent}) == 1
    assert len({sent.payload_json for sent in pipeline.sent}) == 1
    assert recorded == ["retrying", "retrying", "retrying", "success"]
    delivery = (await pipeline.deliveries())[subscription.id]
    assert str(delivery.id) == pipeline.sent[0].headers["Idempotency-Key"]
    assert delivery.status.message == "success"
    assert delivery.data.error is None


@pytest.mark.parametrize(
    "answer, code",
    [
        (500, "500"),
        (httpx.ReadTimeout("no answer"), "0"),
        (httpx.ConnectError("refused"), "0"),
    ],
)
async def test_the_last_try_records_one_failure(
    pipeline, recorded, monkeypatch, answer, code
):
    add = retries.TaskRetries.add
    delays = []

    async def _add(self, *, delay, **kwargs):
        delays.append(delay)
        await add(self, delay=delay, **kwargs)

    monkeypatch.setattr(retries.TaskRetries, "add", _add)
    subscription = await pipeline.subscribe(secret="stored-secret")
    pipeline.answers = [answer] * 20

    await pipeline.dispatch(_event())
    await pipeline.run_worker()

    assert len(pipeline.sent) == 6
    assert recorded == ["retrying"] * 5 + ["failed"]
    assert delays == list(RETRY_DELAYS)
    rows = await pipeline.dao.query_deliveries(project_id=pipeline.project_id)
    assert [(row.subscription_id, row.status.code) for row in rows] == [
        (subscription.id, code)
    ]


@pytest.mark.parametrize("answer", [302, 400, 404, 429])
async def test_an_answer_that_is_no_server_error_is_final(pipeline, recorded, answer):
    await pipeline.subscribe(secret="stored-secret")
    pipeline.answers = [answer]

    await pipeline.dispatch(_event())
    await pipeline.run_worker()

    assert len(pipeline.sent) == 1
    assert recorded == ["failed"]


async def test_a_refused_address_is_final(pipeline, recorded, monkeypatch):
    def _refuse(url):
        raise ValueError("Webhook URL resolves to a blocked IP range.")

    await pipeline.subscribe(secret="stored-secret")
    monkeypatch.setattr(delivery_module, "resolve_validated_webhook_ip", _refuse)

    await pipeline.dispatch(_event())
    await pipeline.run_worker()

    assert pipeline.sent == []
    assert recorded == ["failed"]


@pytest.mark.parametrize(
    "answers, records",
    [
        ([EgressRefused("blocked_address")], ["failed"]),
        ([503, EgressRefused("blocked_address")], ["retrying", "failed"]),
        # The lookups of one try. A lookup that never works is final too.
        ([EgressRefused("lookup_failed")] * 6, ["failed"]),
    ],
)
async def test_an_address_refused_by_the_connection_is_never_sent_again(
    pipeline, recorded, answers, records
):
    subscription = await pipeline.subscribe(secret="stored-secret")
    pipeline.answers = list(answers)

    await pipeline.dispatch(_event())
    await pipeline.run_worker()

    assert len(pipeline.sent) == len(answers)
    assert recorded == records
    delivery = (await pipeline.deliveries())[subscription.id]
    assert delivery.status.code == "400"
    assert delivery.data.error == str(answers[-1])


@pytest.mark.parametrize("message", ["queue_event", "queue_former_message"])
async def test_a_waiting_try_holds_no_secret_no_header_value_and_no_address(
    pipeline, recorded, monkeypatch, message
):
    subscription = await pipeline.subscribe(secret="stored-secret")
    zadd = Redis.zadd
    entries = []

    async def _zadd(self, name, mapping, **kwargs):
        entries.extend(mapping)
        return await zadd(self, name, mapping, **kwargs)

    monkeypatch.setattr(Redis, "zadd", _zadd)
    pipeline.answers = [503]

    await getattr(pipeline, message)(subscription, _event())
    await pipeline.run_worker()

    assert recorded == ["retrying", "success"]
    assert len({sent.headers["Idempotency-Key"] for sent in pipeline.sent}) == 1
    (entry,) = entries
    assert str(subscription.id).encode() in entry
    for hidden in (b"stored-secret", b"header-value", b"secret", b"example.com"):
        assert hidden not in entry


async def test_a_delivered_event_is_not_sent_again_when_its_record_fails(
    pipeline, monkeypatch
):
    async def _refuse(**_kwargs):
        raise RuntimeError("the database is gone")

    await pipeline.subscribe(secret="stored-secret")
    monkeypatch.setattr(pipeline.dao, "create_delivery", _refuse)

    await pipeline.dispatch(_event())
    await pipeline.run_worker()

    assert len(pipeline.sent) == 1


async def test_a_failed_record_loses_no_try_and_shows_no_header(
    pipeline, monkeypatch, caplog
):
    async def _refuse(**kwargs):
        raise RuntimeError(f"the database refused {kwargs['delivery']}")

    await pipeline.subscribe(secret="stored-secret")
    monkeypatch.setattr(pipeline.dao, "create_delivery", _refuse)
    pipeline.answers = [500]

    await pipeline.dispatch(_event())
    await pipeline.run_worker()

    assert len(pipeline.sent) == 2
    assert "The delivery record was not written: RuntimeError" in caplog.text
    assert "header-value" not in caplog.text


async def test_a_new_try_waits_for_the_record_of_the_try_before(pipeline, monkeypatch):
    await pipeline.subscribe(secret="stored-secret")
    create_delivery = pipeline.dao.create_delivery
    waiting = []

    async def _create_delivery(**kwargs):
        waiting.append(await pipeline.redis.zcard(pipeline.tasks.retries.key))
        return await create_delivery(**kwargs)

    monkeypatch.setattr(pipeline.dao, "create_delivery", _create_delivery)
    pipeline.answers = [500, 500]

    await pipeline.dispatch(_event())
    await pipeline.run_worker()

    assert waiting == [0, 0, 0]


async def test_a_try_that_redis_refuses_is_stored_later(pipeline, monkeypatch):
    zadd = Redis.zadd
    refusals = [RedisConnectionError("gone"), RedisConnectionError("gone")]

    async def _zadd(self, *args, **kwargs):
        if refusals:
            raise refusals.pop()
        return await zadd(self, *args, **kwargs)

    monkeypatch.setattr(Redis, "zadd", _zadd)
    subscription = await pipeline.subscribe(secret="stored-secret")
    pipeline.answers = [500]

    await pipeline.dispatch(_event())
    await pipeline.run_worker()

    assert len(pipeline.sent) == 2
    delivery = (await pipeline.deliveries())[subscription.id]
    assert delivery.status.message == "success"


@pytest.mark.parametrize("moment", ["sending", "storing the next try"])
async def test_a_delivery_that_is_cancelled_stays_in_the_queue(
    pipeline, monkeypatch, moment
):
    subscription = await pipeline.subscribe(secret="stored-secret")
    reached = asyncio.Event()

    async def _never_ends(*_args, **_kwargs):
        reached.set()
        await asyncio.Event().wait()

    if moment == "sending":
        monkeypatch.setattr(tasks, "send_webhook_request", _never_ends)
    else:
        pipeline.answers = [500]
        monkeypatch.setattr(Redis, "zadd", _never_ends)
    await pipeline.queue_event(subscription, _event())
    before = asyncio.all_tasks()

    worker = asyncio.create_task(pipeline.run_worker())
    await asyncio.wait_for(reached.wait(), timeout=10)
    # What asyncio.run does when the worker process ends after an error.
    running = asyncio.all_tasks() - before
    for task in running:
        task.cancel()
    await asyncio.gather(worker, *running, return_exceptions=True)

    pending = await pipeline.redis.xpending(pipeline.queue_name, CONSUMER_GROUP)
    assert pending["pending"] == 1
    assert await pipeline.redis.xlen(pipeline.queue_name) == 1


async def test_a_new_try_survives_a_failed_read_of_the_subscription(
    pipeline, monkeypatch
):
    subscription = await pipeline.subscribe(secret="stored-secret")
    fetch = pipeline.dao.fetch_subscription_with_secret
    reads = []

    async def _fetch(**kwargs):
        reads.append(1)
        if len(reads) == 1:
            raise RuntimeError("the database is gone")
        return await fetch(**kwargs)

    pipeline.answers = [500]
    await pipeline.dispatch(_event())
    monkeypatch.setattr(pipeline.dao, "fetch_subscription_with_secret", _fetch)
    await pipeline.run_worker()

    assert len(pipeline.sent) == 2
    delivery = (await pipeline.deliveries())[subscription.id]
    assert delivery.status.message == "success"


@pytest.mark.parametrize(
    "change, urls, status",
    [
        ("edit", [FORMER_URL, NEW_URL], "success"),
        ("stop", [FORMER_URL], "skipped"),
        ("delete", [FORMER_URL], None),
    ],
)
async def test_a_new_try_follows_the_subscription_as_it_is_then(
    pipeline, monkeypatch, change, urls, status
):
    subscription = await pipeline.subscribe(secret="former-secret")
    ids = dict(project_id=pipeline.project_id, subscription_id=subscription.id)
    send = pipeline.send

    async def _change_then_fail(**kwargs):
        if not pipeline.sent:
            pipeline.answers = [500]
            if change == "edit":
                await pipeline.edit(subscription.id, url=NEW_URL, secret="new-secret")
            elif change == "stop":
                await pipeline.service.set_subscription_active(
                    **ids, user_id=pipeline.user_id, is_active=False
                )
            else:
                await pipeline.service.delete_subscription(**ids)
        return await send(**kwargs)

    monkeypatch.setattr(tasks, "send_webhook_request", _change_then_fail)

    await pipeline.dispatch(_event())
    await pipeline.run_worker()

    assert [sent.url for sent in pipeline.sent] == urls
    delivery = (await pipeline.deliveries()).get(subscription.id)
    assert (delivery and delivery.status.message) == status


async def test_a_try_waits_until_it_is_due_and_is_queued_once(pipeline):
    waiting = pipeline.tasks.retries
    entry = dict(task_name="webhooks.deliver_event", kwargs={}, retry_count=1)
    await waiting.add(task_id="due", delay=-1, **entry)
    # The same try, planned again.
    await waiting.add(task_id="due", delay=-1, **entry)
    await waiting.add(task_id="later", delay=60, **entry)

    moved = await asyncio.gather(*(waiting.move_due() for _ in range(5)))

    assert sum(moved) == 1
    assert await pipeline.redis.xlen(pipeline.queue_name) == 1
    assert await pipeline.redis.zcard(waiting.key) == 1
