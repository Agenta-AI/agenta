"""A stored delivery keeps the subscription's Authorization value nowhere: its request
headers show it redacted, and when the request carried it, the delivery keeps no response
body and only the type of a transport error."""

from uuid import uuid4

from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from oss.src.core.webhooks import delivery as delivery_module
from oss.src.core.webhooks.delivery import (
    REDACTED_VALUE,
    WebhookTransportError,
    delivery_error,
    format_webhook_response_body,
    prepare_webhook_request,
)
from oss.src.core.webhooks.service import WebhooksService
from oss.src.core.webhooks.types import (
    WEBHOOK_MAX_RETRIES,
    WebhookDelivery,
    WebhookDeliveryResponseInfo,
    WebhookSubscriptionCreate,
    WebhookSubscriptionData,
)
from oss.src.tasks.taskiq.webhooks.tasks import deliver_webhook
from oss.src.utils import crypting
from oss.src.utils.crypting import encrypt
from oss.src.utils.env import env

SECRET = "authorization-value-stored-for-the-subscription"


@pytest.fixture(autouse=True)
def _public_target(monkeypatch):
    monkeypatch.setattr(env.agenta, "crypt_key", "unit-test-crypt-key-32-bytes-000")
    crypting._get_fernet.cache_clear()
    monkeypatch.setattr(
        delivery_module, "resolve_validated_webhook_ip", lambda url: "public-target"
    )
    monkeypatch.setattr(delivery_module, "is_internal_ip", lambda ip: False)
    yield
    crypting._get_fernet.cache_clear()


async def _prepare(auth_mode, headers=None):
    return await prepare_webhook_request(
        project_id=uuid4(),
        delivery_id=uuid4(),
        event_id=uuid4(),
        event_type="environments.revisions.committed",
        url="https://example.com/hook",
        headers={"X-Custom": "kept"} if headers is None else headers,
        payload_fields=None,
        auth_mode=auth_mode,
        event={},
        subscription={},
        signing_secret=SECRET,
    )


@pytest.mark.parametrize("auth_mode", ["authorization", "signature"])
async def test_stored_request_headers_never_carry_the_secret(auth_mode):
    prepared = await _prepare(auth_mode)

    stored = prepared.data.model_dump_json()

    assert SECRET not in stored
    assert prepared.data.headers["X-Custom"] == "kept"
    sent = {key.lower(): value for key, value in prepared.request_headers.items()}
    stored_headers = {
        key.lower(): value for key, value in prepared.data.headers.items()
    }
    if auth_mode == "authorization":
        assert sent["authorization"] == SECRET
        assert stored_headers["authorization"] == REDACTED_VALUE
    else:
        assert stored_headers["x-agenta-signature"] == REDACTED_VALUE


async def _echo(auth_mode, headers=None):
    prepared = await _prepare(auth_mode, headers)
    return format_webhook_response_body(
        httpx.Response(200, text=f"echo: {SECRET}"),
        resolved_ip=prepared.resolved_ip,
        request_headers=prepared.request_headers,
    )


async def test_no_response_body_is_kept_when_the_request_carried_the_secret():
    assert await _echo("authorization") is None
    # In signature mode only an HMAC leaves the API, so the body is kept as before,
    # unless the subscription sends a stored header of its own.
    assert await _echo("signature", headers={}) == f"echo: {SECRET}"
    assert await _echo("signature") is None


async def test_only_the_error_type_is_kept_when_the_request_carried_the_secret():
    error = httpx.RequestError(f"Illegal header value b'{SECRET}'")

    assert delivery_error(error, await _prepare("authorization")) == "RequestError"
    assert SECRET in delivery_error(error, await _prepare("signature", headers={}))
    assert delivery_error(error, await _prepare("signature")) == "RequestError"
    assert (
        delivery_error(error, await _prepare("authorization"), prefix="Timeout: ")
        == "Timeout: RequestError"
    )


def _subscription(**data):
    return WebhookSubscriptionCreate(
        name="notify",
        data=WebhookSubscriptionData(
            url="https://example.com/hook", auth_mode="authorization", **data
        ),
        secret=SECRET,
    )


@pytest.mark.asyncio
async def test_the_test_route_keeps_no_body_and_no_error_text_with_the_secret():
    service = WebhooksService(webhooks_dao=MagicMock(), vault_service=MagicMock())

    echoed = AsyncMock(return_value=httpx.Response(200, text=f"echo: {SECRET}"))
    with patch("oss.src.core.webhooks.service.send_webhook_request", echoed):
        answered = await service.test_subscription(
            project_id=uuid4(), user_id=uuid4(), subscription=_subscription()
        )
    failing = AsyncMock(side_effect=httpx.RequestError(f"bad header {SECRET}"))
    with patch("oss.src.core.webhooks.service.send_webhook_request", failing):
        failed = await service.test_subscription(
            project_id=uuid4(), user_id=uuid4(), subscription=_subscription()
        )

    assert SECRET not in answered.model_dump_json()
    assert answered.data.response.body is None
    assert SECRET not in failed.model_dump_json()
    assert failed.data.error == "RequestError"


def _worker_kwargs(dao):
    return {
        "project_id": uuid4(),
        "delivery_id": uuid4(),
        "subscription_id": uuid4(),
        "event_id": uuid4(),
        "event_type": "environments.revisions.committed",
        "url": "https://example.com/hook",
        "headers": {},
        "payload_fields": None,
        "auth_mode": "authorization",
        "event": {"event_id": str(uuid4())},
        "subscription": {"id": str(uuid4()), "name": "notify"},
        "encrypted_secret": encrypt(SECRET),
        "retry_count": WEBHOOK_MAX_RETRIES,
        "dao": dao,
    }


@pytest.mark.asyncio
async def test_the_worker_stores_no_body_and_no_error_text_with_the_secret():
    echo_dao = MagicMock()
    echo_dao.create_delivery = AsyncMock()
    echoed = AsyncMock(return_value=httpx.Response(200, text=f"echo: {SECRET}"))
    with patch("oss.src.tasks.taskiq.webhooks.tasks.send_webhook_request", echoed):
        await deliver_webhook(**_worker_kwargs(echo_dao))

    error_dao = MagicMock()
    error_dao.create_delivery = AsyncMock()
    failing = AsyncMock(side_effect=httpx.RequestError(f"bad header {SECRET}"))
    with patch("oss.src.tasks.taskiq.webhooks.tasks.send_webhook_request", failing):
        with pytest.raises(WebhookTransportError) as raised:
            await deliver_webhook(**_worker_kwargs(error_dao))

    stored = echo_dao.create_delivery.await_args.kwargs["delivery"]
    assert SECRET not in stored.model_dump_json()
    assert stored.data.response.body is None
    stored = error_dao.create_delivery.await_args.kwargs["delivery"]
    assert SECRET not in stored.model_dump_json()
    assert stored.data.error == "RequestError"
    # The retry raises an error that names only the type, with no chained cause.
    assert str(raised.value) == "RequestError"
    assert raised.value.__cause__ is None and raised.value.__suppress_context__


@pytest.mark.asyncio
async def test_a_timeout_keeps_only_its_type_on_the_test_route_and_the_worker():
    timeout = httpx.ReadTimeout(f"timed out sending {SECRET}")

    service = WebhooksService(webhooks_dao=MagicMock(), vault_service=MagicMock())
    with patch(
        "oss.src.core.webhooks.service.send_webhook_request",
        AsyncMock(side_effect=timeout),
    ):
        tested = await service.test_subscription(
            project_id=uuid4(), user_id=uuid4(), subscription=_subscription()
        )

    dao = MagicMock()
    dao.create_delivery = AsyncMock()
    with patch(
        "oss.src.tasks.taskiq.webhooks.tasks.send_webhook_request",
        AsyncMock(side_effect=timeout),
    ):
        with pytest.raises(WebhookTransportError) as raised:
            await deliver_webhook(**_worker_kwargs(dao))
    stored = dao.create_delivery.await_args.kwargs["delivery"]

    assert tested.data.error == "Timeout: ReadTimeout"
    assert SECRET not in tested.model_dump_json()
    assert stored.data.error == "Timeout: ReadTimeout"
    assert SECRET not in stored.model_dump_json()
    assert str(raised.value) == "ReadTimeout"
    assert raised.value.__cause__ is None and raised.value.__suppress_context__


@pytest.mark.asyncio
async def test_delivery_reads_mask_legacy_authorization_echoes_without_changing_rows():
    dao = AsyncMock()
    service = WebhooksService(webhooks_dao=dao, vault_service=MagicMock())
    data = (await _prepare("authorization")).data
    data.response = WebhookDeliveryResponseInfo(status_code=502, body=SECRET)
    data.error = f"Timeout: {SECRET}"
    row = WebhookDelivery(
        id=uuid4(), status={}, subscription_id=uuid4(), event_id=uuid4(), data=data
    )
    signature = row.model_copy(deep=True)
    signature.data.headers = (await _prepare("signature", headers={})).data.headers
    dao.fetch_delivery.return_value = row
    dao.query_deliveries.return_value = [row, signature]

    fetched = await service.fetch_delivery(project_id=uuid4(), delivery_id=row.id)
    queried, unchanged = await service.query_deliveries(project_id=uuid4())

    for result in (fetched, queried):
        assert result.data.response.status_code == 502
        assert result.data.response.body is None
        assert result.data.error is None
    for original in (row, unchanged):
        assert original.data.response.body == SECRET
        assert original.data.error == f"Timeout: {SECRET}"


@pytest.mark.asyncio
async def test_delivery_read_masks_error_without_response():
    dao = AsyncMock()
    service = WebhooksService(webhooks_dao=dao, vault_service=MagicMock())
    data = (await _prepare("authorization")).data
    data.headers = {"aUtHoRiZaTiOn": REDACTED_VALUE}
    data.error = "SecretLookingLikeAnError"
    row = WebhookDelivery(
        id=uuid4(), status={}, subscription_id=uuid4(), event_id=uuid4(), data=data
    )
    dao.fetch_delivery.return_value = row

    result = await service.fetch_delivery(project_id=uuid4(), delivery_id=row.id)

    assert result.data.response is None
    assert result.data.error is None


@pytest.mark.asyncio
async def test_delivery_read_hides_the_answer_when_a_stored_header_was_sent():
    dao = AsyncMock()
    service = WebhooksService(webhooks_dao=dao, vault_service=MagicMock())
    data = (await _prepare("signature")).data
    data.response = WebhookDeliveryResponseInfo(status_code=502, body="echo: kept")
    data.error = "Illegal header value: kept"
    row = WebhookDelivery(
        id=uuid4(), status={}, subscription_id=uuid4(), event_id=uuid4(), data=data
    )
    dao.fetch_delivery.return_value = row

    result = await service.fetch_delivery(project_id=uuid4(), delivery_id=row.id)

    assert result.data.response.status_code == 502
    assert result.data.response.body is None
    assert result.data.error is None
