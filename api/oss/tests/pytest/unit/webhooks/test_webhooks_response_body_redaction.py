"""Regression tests for webhook response body omission on internal-range targets.

Covers both the test endpoint (`WebhooksService.test_subscription`) and real
deliveries (`deliver_webhook`, including response logging) in permissive and
strict egress modes.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import httpx
import pytest

from oss.src.core.webhooks.service import WebhooksService
from oss.src.core.webhooks.types import (
    WebhookSubscriptionCreate,
    WebhookSubscriptionData,
    WebhookSubscriptionEdit,
)
from oss.src.tasks.taskiq.webhooks.tasks import deliver_webhook
from oss.src.utils import crypting
from oss.src.utils.crypting import encrypt
from oss.src.utils.env import env


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
def _configured_crypt_key(monkeypatch):
    monkeypatch.setattr(env.agenta, "crypt_key", "unit-test-crypt-key-32-bytes-000")
    crypting._get_fernet.cache_clear()
    try:
        yield
    finally:
        crypting._get_fernet.cache_clear()


_SECRET_BODY = "TOP-SECRET-INTERNAL-RESPONSE-PAYLOAD"

_INTERNAL_URLS = [
    # RFC-1918 private
    "http://10.0.0.5/hook",
    "http://172.16.0.10/hook",
    "http://192.168.1.20/hook",
    # Loopback
    "http://127.0.0.1/hook",
    "http://[::1]/hook",
    # Link-local / cloud metadata
    "http://169.254.169.254/latest/meta-data/",
    "http://169.254.170.2/v2/credentials",
    "http://[fe80::1]/hook",
    "http://[fd00:ec2::254]/latest/meta-data/",
    # CGNAT (100.64.0.0/10) including cloud metadata range
    "http://100.64.0.1/hook",
    "http://100.100.100.200/latest/meta-data/",
    # IPv4-mapped IPv6
    "http://[::ffff:127.0.0.1]/hook",
    "http://[::ffff:169.254.169.254]/latest/meta-data/",
    "http://[::ffff:100.64.0.1]/hook",
]


def _make_response(status_code: int, text: str, url: str = "http://target/hook"):
    return httpx.Response(
        status_code=status_code,
        text=text,
        request=httpx.Request("POST", url),
    )


# ---------------------------------------------------------------------------
# Test endpoint (WebhooksService.test_subscription) — permissive mode
# ---------------------------------------------------------------------------


@pytest.mark.anyio
@pytest.mark.parametrize("url", _INTERNAL_URLS)
async def test_test_subscription_permissive_internal_literal_ip_omits_body(
    url, monkeypatch, _configured_crypt_key
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")

    dao = MagicMock()
    dao.create_delivery = AsyncMock()
    service = WebhooksService(webhooks_dao=dao, vault_service=MagicMock())
    subscription = WebhookSubscriptionCreate(
        name="Internal test hook",
        data=WebhookSubscriptionData(url=url),
    )

    send_mock = AsyncMock(return_value=_make_response(200, _SECRET_BODY, url))
    with patch("oss.src.core.webhooks.service.send_webhook_request", send_mock):
        result = await service.test_subscription(
            project_id=uuid4(),
            user_id=uuid4(),
            subscription=subscription,
        )

    send_mock.assert_awaited_once()
    assert result.status.code == "200"
    assert result.data is not None
    assert result.data.response is not None
    assert result.data.response.status_code == 200
    assert result.data.response.body is None


@pytest.mark.anyio
@pytest.mark.parametrize(
    ("url", "resolved_ip"),
    [
        ("http://localhost/hook", "127.0.0.1"),
        ("http://internal.service.local/hook", "10.0.0.9"),
        ("http://metadata.google.internal/computeMetadata/v1/", "169.254.169.254"),
        ("http://cgnat.internal.local/hook", "100.64.10.2"),
    ],
)
async def test_test_subscription_permissive_hostname_resolving_to_internal_ip_omits_body(
    url, resolved_ip, monkeypatch, _configured_crypt_key
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")
    monkeypatch.setattr(
        "oss.src.core.webhooks.utils.socket.getaddrinfo",
        lambda *a, **kw: [(None, None, None, None, (resolved_ip, 0))],
    )

    dao = MagicMock()
    service = WebhooksService(webhooks_dao=dao, vault_service=MagicMock())
    subscription = WebhookSubscriptionCreate(
        name="Internal hostname hook",
        data=WebhookSubscriptionData(url=url),
    )

    send_mock = AsyncMock(return_value=_make_response(200, _SECRET_BODY, url))
    with patch("oss.src.core.webhooks.service.send_webhook_request", send_mock):
        result = await service.test_subscription(
            project_id=uuid4(),
            user_id=uuid4(),
            subscription=subscription,
        )

    send_mock.assert_awaited_once()
    assert result.data is not None
    assert result.data.response is not None
    assert result.data.response.status_code == 200
    assert result.data.response.body is None


@pytest.mark.anyio
async def test_test_subscription_permissive_saved_internal_persists_no_body(
    monkeypatch, _configured_crypt_key
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")

    subscription_id = uuid4()
    secret_id = uuid4()
    dao = MagicMock()
    dao.fetch_subscription_with_secret = AsyncMock(
        return_value=SimpleNamespace(
            secret_id=secret_id,
            secret="saved-secret",
            data=WebhookSubscriptionData(
                url="http://169.254.169.254/latest/meta-data/"
            ),
        )
    )
    dao.create_delivery = AsyncMock(side_effect=lambda **kw: kw["delivery"])

    service = WebhooksService(webhooks_dao=dao, vault_service=MagicMock())

    subscription = WebhookSubscriptionEdit(
        id=subscription_id,
        name="Saved internal hook",
        data=WebhookSubscriptionData(url="http://169.254.169.254/latest/meta-data/"),
    )

    send_mock = AsyncMock(return_value=_make_response(200, _SECRET_BODY))
    with patch("oss.src.core.webhooks.service.send_webhook_request", send_mock):
        await service.test_subscription(
            project_id=uuid4(),
            user_id=uuid4(),
            subscription=subscription,
        )

    dao.create_delivery.assert_awaited_once()
    persisted = dao.create_delivery.await_args.kwargs["delivery"]
    assert persisted.data.response.status_code == 200
    assert persisted.data.response.body is None


@pytest.mark.anyio
async def test_test_subscription_permissive_public_target_keeps_body_up_to_2000(
    monkeypatch, _configured_crypt_key
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")

    service = WebhooksService(webhooks_dao=MagicMock(), vault_service=MagicMock())
    subscription = WebhookSubscriptionCreate(
        name="Public hook",
        data=WebhookSubscriptionData(url="https://93.184.216.34/hook"),
    )

    long_body = "x" * 2500
    send_mock = AsyncMock(return_value=_make_response(200, long_body))
    with patch("oss.src.core.webhooks.service.send_webhook_request", send_mock):
        result = await service.test_subscription(
            project_id=uuid4(),
            user_id=uuid4(),
            subscription=subscription,
        )

    assert result.data is not None
    assert result.data.response is not None
    assert result.data.response.status_code == 200
    assert result.data.response.body == "x" * 2000


# ---------------------------------------------------------------------------
# Test endpoint (WebhooksService.test_subscription) — strict mode
# ---------------------------------------------------------------------------


@pytest.mark.anyio
@pytest.mark.parametrize(
    "url",
    [
        "https://10.0.0.5/hook",
        "https://127.0.0.1/hook",
        "https://169.254.169.254/latest/meta-data/",
        "https://100.64.0.1/hook",
    ],
)
async def test_test_subscription_strict_internal_target_blocked_no_body(
    url, monkeypatch, _configured_crypt_key
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")

    service = WebhooksService(webhooks_dao=MagicMock(), vault_service=MagicMock())
    subscription = WebhookSubscriptionCreate(
        name="Blocked internal hook",
        data=WebhookSubscriptionData(url=url),
    )

    send_mock = AsyncMock()
    with patch("oss.src.core.webhooks.service.send_webhook_request", send_mock):
        result = await service.test_subscription(
            project_id=uuid4(),
            user_id=uuid4(),
            subscription=subscription,
        )

    send_mock.assert_not_awaited()
    assert result.status.code == "400"
    assert result.data is not None
    assert result.data.response is None
    assert result.data.error is not None


@pytest.mark.anyio
async def test_test_subscription_strict_public_target_keeps_body(
    monkeypatch, _configured_crypt_key
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")

    service = WebhooksService(webhooks_dao=MagicMock(), vault_service=MagicMock())
    subscription = WebhookSubscriptionCreate(
        name="Public strict hook",
        data=WebhookSubscriptionData(url="https://93.184.216.34/hook"),
    )

    send_mock = AsyncMock(return_value=_make_response(200, "public-ok"))
    with patch("oss.src.core.webhooks.service.send_webhook_request", send_mock):
        result = await service.test_subscription(
            project_id=uuid4(),
            user_id=uuid4(),
            subscription=subscription,
        )

    assert result.data is not None
    assert result.data.response is not None
    assert result.data.response.status_code == 200
    assert result.data.response.body == "public-ok"


# ---------------------------------------------------------------------------
# Real delivery task (deliver_webhook) — permissive mode
# ---------------------------------------------------------------------------


def _delivery_kwargs(*, url: str, dao: MagicMock) -> dict:
    return {
        "project_id": uuid4(),
        "delivery_id": uuid4(),
        "subscription_id": uuid4(),
        "event_id": uuid4(),
        "event_type": "environments.revisions.committed",
        "url": url,
        "headers": {},
        "payload_fields": None,
        "auth_mode": "signature",
        "event": {
            "event_id": str(uuid4()),
            "event_type": "environments.revisions.committed",
            "timestamp": "2026-01-01T00:00:00Z",
            "created_at": "2026-01-01T00:00:00Z",
            "attributes": {},
        },
        "subscription": {
            "id": str(uuid4()),
            "name": "Delivery test hook",
        },
        "encrypted_secret": encrypt("delivery-signing-secret"),
        "schedule_retry": None,
        "dao": dao,
    }


@pytest.mark.anyio
@pytest.mark.parametrize("url", _INTERNAL_URLS)
async def test_deliver_webhook_permissive_internal_literal_ip_omits_body(
    url, monkeypatch, _configured_crypt_key
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")

    dao = MagicMock()
    dao.create_delivery = AsyncMock()
    send_mock = AsyncMock(return_value=_make_response(200, _SECRET_BODY, url))

    with patch("oss.src.tasks.taskiq.webhooks.tasks.send_webhook_request", send_mock):
        await deliver_webhook(**_delivery_kwargs(url=url, dao=dao))

    send_mock.assert_awaited_once()
    dao.create_delivery.assert_awaited_once()
    delivery = dao.create_delivery.await_args.kwargs["delivery"]
    assert delivery.status.code == "200"
    assert delivery.data.response.status_code == 200
    assert delivery.data.response.body is None


@pytest.mark.anyio
@pytest.mark.parametrize(
    ("url", "resolved_ip"),
    [
        ("http://localhost/hook", "127.0.0.1"),
        ("http://internal.service.local/hook", "10.0.0.9"),
        ("http://metadata.google.internal/computeMetadata/v1/", "169.254.169.254"),
        ("http://cgnat.internal.local/hook", "100.64.10.2"),
    ],
)
async def test_deliver_webhook_permissive_hostname_resolving_to_internal_ip_omits_body(
    url, resolved_ip, monkeypatch, _configured_crypt_key
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")
    monkeypatch.setattr(
        "oss.src.core.webhooks.utils.socket.getaddrinfo",
        lambda *a, **kw: [(None, None, None, None, (resolved_ip, 0))],
    )

    dao = MagicMock()
    dao.create_delivery = AsyncMock()
    send_mock = AsyncMock(return_value=_make_response(200, _SECRET_BODY, url))

    with patch("oss.src.tasks.taskiq.webhooks.tasks.send_webhook_request", send_mock):
        await deliver_webhook(**_delivery_kwargs(url=url, dao=dao))

    dao.create_delivery.assert_awaited_once()
    delivery = dao.create_delivery.await_args.kwargs["delivery"]
    assert delivery.data.response.status_code == 200
    assert delivery.data.response.body is None


@pytest.mark.anyio
@pytest.mark.parametrize(
    ("status_code", "log_method"),
    [
        (302, "warning"),
        (403, "error"),
        (500, "error"),
    ],
)
async def test_deliver_webhook_permissive_internal_non_2xx_omits_stored_and_logged_body(
    status_code, log_method, monkeypatch, _configured_crypt_key
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")

    url = "http://169.254.169.254/latest/meta-data/"
    dao = MagicMock()
    dao.create_delivery = AsyncMock()
    send_mock = AsyncMock(return_value=_make_response(status_code, _SECRET_BODY, url))

    with (
        patch("oss.src.tasks.taskiq.webhooks.tasks.send_webhook_request", send_mock),
        patch(f"oss.src.tasks.taskiq.webhooks.tasks.log.{log_method}") as mock_log,
    ):
        await deliver_webhook(**_delivery_kwargs(url=url, dao=dao))

    dao.create_delivery.assert_awaited_once()
    delivery = dao.create_delivery.await_args.kwargs["delivery"]
    assert delivery.data.response.status_code == status_code
    assert delivery.data.response.body is None

    mock_log.assert_called_once()
    logged_args = mock_log.call_args.args
    assert status_code in logged_args
    assert all(_SECRET_BODY not in str(arg) for arg in logged_args)


@pytest.mark.anyio
async def test_deliver_webhook_permissive_public_target_keeps_body(
    monkeypatch, _configured_crypt_key
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")

    url = "https://93.184.216.34/hook"
    dao = MagicMock()
    dao.create_delivery = AsyncMock()

    long_ok_body = "p" * 2500
    with patch(
        "oss.src.tasks.taskiq.webhooks.tasks.send_webhook_request",
        AsyncMock(return_value=_make_response(200, long_ok_body, url)),
    ):
        await deliver_webhook(**_delivery_kwargs(url=url, dao=dao))

    ok_delivery = dao.create_delivery.await_args.kwargs["delivery"]
    assert ok_delivery.data.response.status_code == 200
    assert ok_delivery.data.response.body == "p" * 2000

    dao.create_delivery.reset_mock()
    long_err_body = "e" * 700
    with patch(
        "oss.src.tasks.taskiq.webhooks.tasks.send_webhook_request",
        AsyncMock(return_value=_make_response(400, long_err_body, url)),
    ):
        await deliver_webhook(**_delivery_kwargs(url=url, dao=dao))

    err_delivery = dao.create_delivery.await_args.kwargs["delivery"]
    assert err_delivery.data.response.status_code == 400
    assert err_delivery.data.response.body == long_err_body


@pytest.mark.anyio
@pytest.mark.parametrize(
    "answer",
    [
        302,
        404,
        503,
        httpx.ConnectError("certificate is not valid for '93.184.216.34'"),
        httpx.ReadTimeout("no answer from 93.184.216.34"),
    ],
)
async def test_a_failed_delivery_logs_no_path_and_no_query_of_the_address(
    answer, _configured_crypt_key
):
    url = "https://93.184.216.34/hook/path-secret?token=query-secret"
    kwargs = _delivery_kwargs(url=url, dao=MagicMock(create_delivery=AsyncMock()))
    if isinstance(answer, int):
        # Many receivers repeat the path in the body of an error.
        send = AsyncMock(return_value=_make_response(answer, f"No page {url}", url))
    else:
        send = AsyncMock(side_effect=answer)

    with (
        patch("oss.src.tasks.taskiq.webhooks.tasks.send_webhook_request", send),
        patch("oss.src.tasks.taskiq.webhooks.tasks.log") as log,
    ):
        await deliver_webhook(**kwargs)

    (call,) = log.method_calls
    assert kwargs["subscription_id"] in call.args
    assert kwargs["delivery_id"] in call.args
    for hidden in ("path-secret", "query-secret", "/hook", "93.184.216.34"):
        assert hidden not in str(call)


# ---------------------------------------------------------------------------
# Real delivery task (deliver_webhook) — strict mode
# ---------------------------------------------------------------------------


@pytest.mark.anyio
@pytest.mark.parametrize(
    "url",
    [
        "https://10.0.0.5/hook",
        "https://127.0.0.1/hook",
        "https://169.254.169.254/latest/meta-data/",
        "https://100.64.0.1/hook",
    ],
)
async def test_deliver_webhook_strict_internal_target_blocked_no_body(
    url, monkeypatch, _configured_crypt_key
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")

    dao = MagicMock()
    dao.create_delivery = AsyncMock()
    send_mock = AsyncMock()

    with patch("oss.src.tasks.taskiq.webhooks.tasks.send_webhook_request", send_mock):
        await deliver_webhook(**_delivery_kwargs(url=url, dao=dao))

    send_mock.assert_not_awaited()
    dao.create_delivery.assert_awaited_once()
    delivery = dao.create_delivery.await_args.kwargs["delivery"]
    assert delivery.status.code == "400"
    assert delivery.data.response is None
    assert delivery.data.error is not None


@pytest.mark.anyio
async def test_deliver_webhook_strict_public_target_keeps_body(
    monkeypatch, _configured_crypt_key
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")

    url = "https://93.184.216.34/hook"
    dao = MagicMock()
    dao.create_delivery = AsyncMock()

    with patch(
        "oss.src.tasks.taskiq.webhooks.tasks.send_webhook_request",
        AsyncMock(return_value=_make_response(200, "public-delivery-ok", url)),
    ):
        await deliver_webhook(**_delivery_kwargs(url=url, dao=dao))

    dao.create_delivery.assert_awaited_once()
    delivery = dao.create_delivery.await_args.kwargs["delivery"]
    assert delivery.data.response.status_code == 200
    assert delivery.data.response.body == "public-delivery-ok"
