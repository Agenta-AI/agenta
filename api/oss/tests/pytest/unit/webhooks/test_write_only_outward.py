"""Webhook signing secrets: shown once by the call that sets them, never on a read.

The vault row stays readable for the server (deliveries sign with it); the subscription
routes return the value only on create and on an edit that sets a new one."""

from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest

from oss.src.core.secrets.dtos import SecretResponseDTO
from oss.src.core.secrets.services import VaultService
from oss.src.core.webhooks.exceptions import WebhookAuthorizationSecretRequiredError
from oss.src.core.webhooks.service import WebhooksService
from oss.src.core.webhooks.types import (
    WebhookSubscription,
    WebhookSubscriptionCreate,
    WebhookSubscriptionData,
    WebhookSubscriptionEdit,
)
from oss.tests.pytest.utils.organization_secrets import (
    load_effective_from_list,
    open_plain_effective,
    owner_scope,
)


PROJECT_ID = uuid4()
USER_ID = uuid4()


class _FakeSecretsDAO:
    load_effective = load_effective_from_list
    open_effective = open_plain_effective

    def __init__(self):
        self.records: dict = {}

    async def create(
        self,
        *,
        owner,
        create_secret_dto,
        also_write=None,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        record = SecretResponseDTO(
            id=uuid4(),
            slug=create_secret_dto.slug,
            kind=create_secret_dto.secret.kind,
            data=create_secret_dto.secret.data.model_dump(exclude_none=True),
            header=create_secret_dto.header,
            write_only=bool(create_secret_dto.write_only),
        )
        self.records[record.id] = record
        if also_write is not None:
            await also_write(None, record.id)
        return record

    async def get_by_id(
        self,
        *,
        owner,
        secret_id,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        return self.records.get(secret_id)

    async def list(
        self,
        *,
        owner,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        return list(self.records.values())

    async def update(
        self,
        *,
        owner,
        secret_id,
        update_secret_dto,
        user_id=None,
        resolve_update=None,
        also_write=None,
        **_kwargs,
    ):
        project_id, organization_id = owner_scope(owner)
        stored = self.records.get(secret_id)
        if stored is None:
            return None

        # Production resolves the update against the row under the write lock; the fake
        # does the same at the same point, so keep-on-omit is exercised, not skipped.
        if resolve_update is not None:
            update_secret_dto = resolve_update(stored, update_secret_dto)
        updated = stored.model_copy()
        if update_secret_dto.secret is not None:
            updated.data = update_secret_dto.secret.data
        if also_write is not None:
            await also_write(None, secret_id)
        self.records[secret_id] = updated
        return updated


class _FakeWebhooksDAO:
    def __init__(self, secrets_dao):
        self.subscriptions: dict = {}
        self.secrets_dao = secrets_dao

    async def create_subscription(
        self, *, project_id, user_id, subscription, secret_id
    ):
        record = WebhookSubscription(
            id=uuid4(),
            name=subscription.name,
            data=subscription.data,
            secret_id=secret_id,
        )
        self.subscriptions[record.id] = record
        return record

    async def fetch_subscription(self, *, project_id, subscription_id):
        return self.subscriptions.get(subscription_id)

    async def fetch_subscription_with_secret(self, *, project_id, subscription_id):
        record = self.subscriptions.get(subscription_id)
        if record is None:
            return None
        data = self.secrets_dao.records[record.secret_id].data
        return record.model_copy(update={"secret": data.provider.key})

    async def edit_subscription(
        self,
        *,
        project_id,
        user_id,
        subscription,
        resolve_edit,
        secret_id=None,
        session=None,
    ):
        record = self.subscriptions.get(subscription.id)
        if record is None:
            return None
        subscription = resolve_edit(record, subscription)
        record = record.model_copy(
            update={
                "name": subscription.name or record.name,
                "data": subscription.data,
                "secret_id": secret_id or record.secret_id,
            }
        )
        self.subscriptions[record.id] = record
        return record

    async def set_subscription_active(
        self, *, project_id, user_id, subscription_id, is_active
    ):
        record = self.subscriptions.get(subscription_id)
        if record is None:
            return None
        record = record.model_copy(
            update={"flags": record.flags.model_copy(update={"is_active": is_active})}
        )
        self.subscriptions[record.id] = record
        return record


@pytest.fixture(name="services")
def _services():
    secrets_dao = _FakeSecretsDAO()
    vault_service = VaultService(secrets_dao)
    webhooks_service = WebhooksService(
        webhooks_dao=_FakeWebhooksDAO(secrets_dao),
        vault_service=vault_service,
    )
    return webhooks_service, vault_service


async def _signing_value(webhooks_service, subscription_id):
    read = await webhooks_service.dao.fetch_subscription_with_secret(
        project_id=PROJECT_ID, subscription_id=subscription_id
    )
    return read.secret


def _subscription_create():
    return WebhookSubscriptionCreate(
        name="notify",
        data=WebhookSubscriptionData(url="https://example.com/hook"),
        secret="whsec_provided_by_user_12345",
    )


@pytest.mark.asyncio
async def test_webhook_signing_secret_is_not_returned_on_fetch(services):
    webhooks_service, vault_service = services

    created = await webhooks_service.create_subscription(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        subscription=_subscription_create(),
    )
    assert created.secret == "whsec_provided_by_user_12345"

    stored = await webhooks_service.dao.fetch_subscription(
        project_id=PROJECT_ID,
        subscription_id=created.id,
    )
    secret_dto = await vault_service.get_secret_by_id(
        project_id=PROJECT_ID,
        secret_id=stored.secret_id,
    )
    assert secret_dto.write_only is False

    fetched = await webhooks_service.fetch_subscription(
        project_id=PROJECT_ID,
        subscription_id=created.id,
    )
    assert fetched.secret is None
    assert fetched.secret_id == stored.secret_id


@pytest.mark.asyncio
async def test_generated_secret_is_returned_on_the_create_echo(services):
    # The create echo is the ONLY place a caller can read a secret Agenta generated for
    # them. Redacting it would ship a subscription that can never be verified.
    webhooks_service, _ = services

    created = await webhooks_service.create_subscription(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        subscription=WebhookSubscriptionCreate(
            name="notify",
            data=WebhookSubscriptionData(url="https://example.com/hook"),
        ),
    )

    assert created.secret

    signing_value = await _signing_value(webhooks_service, created.id)

    # What the subscriber was handed is what we sign with.
    assert created.secret == signing_value


@pytest.mark.asyncio
async def test_rotating_the_signing_secret_through_edit_replaces_the_stored_value(
    services,
):
    # The rotation path builds an update-path payload DTO; the parent `SecretDTO` does not
    # validate there, so this pins that editing a subscription's secret still works.
    webhooks_service, _ = services

    created = await webhooks_service.create_subscription(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        subscription=_subscription_create(),
    )

    edited = await webhooks_service.edit_subscription(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        subscription=WebhookSubscriptionEdit(
            id=created.id,
            name="notify",
            data=WebhookSubscriptionData(url="https://example.com/hook"),
            secret="whsec_test_rotated",
        ),
    )

    assert edited is not None

    signing_value = await _signing_value(webhooks_service, created.id)

    assert signing_value == "whsec_test_rotated"
    assert edited.secret == "whsec_test_rotated"


@pytest.mark.asyncio
async def test_edit_without_a_new_secret_and_toggle_do_not_return_the_secret(services):
    webhooks_service, _ = services

    created = await webhooks_service.create_subscription(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        subscription=_subscription_create(),
    )

    edited = await webhooks_service.edit_subscription(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        subscription=WebhookSubscriptionEdit(
            id=created.id,
            name="renamed",
            data=WebhookSubscriptionData(url="https://example.com/hook"),
        ),
    )
    paused = await webhooks_service.set_subscription_active(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        subscription_id=created.id,
        is_active=False,
    )

    assert edited.secret is None
    assert paused.secret is None
    # The stored value is kept for signing.
    assert (
        await _signing_value(webhooks_service, created.id)
        == "whsec_provided_by_user_12345"
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["test_subscription", "edit_subscription"])
@pytest.mark.parametrize(
    "mode, path", [("signature", "hook"), ("authorization", "other")]
)
async def test_authorization_requires_a_secret_for_a_new_destination(
    services, operation, mode, path
):
    service, _ = services
    original = _subscription_create()
    original.data.auth_mode = mode
    created = await service.create_subscription(
        project_id=PROJECT_ID, user_id=USER_ID, subscription=original
    )
    edit = WebhookSubscriptionEdit(
        id=created.id,
        name=created.name,
        data=WebhookSubscriptionData(
            url=f"https://example.com/{path}", auth_mode="authorization"
        ),
    )
    send = AsyncMock()
    with patch("oss.src.core.webhooks.service.send_webhook_request", send):
        with pytest.raises(WebhookAuthorizationSecretRequiredError):
            await getattr(service, operation)(
                project_id=PROJECT_ID, user_id=uuid4(), subscription=edit
            )
    send.assert_not_awaited()
    stored = await service.dao.fetch_subscription(
        project_id=PROJECT_ID, subscription_id=created.id
    )
    assert stored.data == original.data


@pytest.mark.asyncio
async def test_toggle_changes_only_the_active_flag(services, monkeypatch):
    webhooks_service, _ = services
    created = await webhooks_service.create_subscription(
        project_id=PROJECT_ID, user_id=USER_ID, subscription=_subscription_create()
    )
    # A concurrent edit moves the subscription to a new address.
    dao = webhooks_service.dao
    moved = dao.subscriptions[created.id].model_copy(
        update={"data": WebhookSubscriptionData(url="https://example.com/other")}
    )
    dao.subscriptions[created.id] = moved

    async def _no_full_write(**_kwargs):
        raise AssertionError("a toggle must not write the whole subscription")

    monkeypatch.setattr(dao, "edit_subscription", _no_full_write)

    paused = await webhooks_service.set_subscription_active(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        subscription_id=created.id,
        is_active=False,
    )

    assert paused.flags.is_active is False
    assert str(paused.data.url) == "https://example.com/other"


@pytest.mark.asyncio
async def test_an_edit_that_was_rolled_back_does_not_count_as_stored(
    services, monkeypatch
):
    # The write of a secret can run twice, when the data key changes in between. Here the
    # first one is rolled back, and the second one finds that the secret was deleted.
    webhooks_service, vault_service = services
    created = await webhooks_service.create_subscription(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        subscription=_subscription_create(),
    )
    subscriptions = webhooks_service.dao.subscriptions
    former = subscriptions[created.id]

    async def update(*, secret_id, also_write, **_kwargs):
        await also_write(None, secret_id)
        subscriptions[created.id] = former
        return None

    monkeypatch.setattr(vault_service.secrets_dao, "update", update)

    edited = await webhooks_service.edit_subscription(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        subscription=WebhookSubscriptionEdit(
            id=created.id,
            name="notify",
            data=WebhookSubscriptionData(url="https://new.example.com/hook"),
            secret="whsec_new_value_12345",
        ),
    )

    stored = subscriptions[created.id]
    assert stored.secret_id == edited.secret_id != former.secret_id
    assert str(stored.data.url) == "https://new.example.com/hook"
    assert await _signing_value(webhooks_service, created.id) == "whsec_new_value_12345"
