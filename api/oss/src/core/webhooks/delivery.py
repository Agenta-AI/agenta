import hashlib
import hmac
import json
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Dict, Optional
from urllib.parse import urlparse, urlunparse
from uuid import NAMESPACE_DNS, UUID, uuid5

import httpx

from agenta.sdk.utils.resolvers import resolve_target_fields

from agenta.sdk.utils.header_masking import is_public_header
from oss.src.core.shared.dtos import Status
from oss.src.core.webhooks.types import (
    EVENT_CONTEXT_FIELDS,
    SUBSCRIPTION_CONTEXT_FIELDS,
    WEBHOOK_TIMEOUT,
    WebhookDelivery,
    WebhookDeliveryCreate,
    WebhookDeliveryData,
    WebhookEventType,
    WebhookSubscription,
)
from oss.src.core.webhooks.utils import (
    is_internal_ip,
    resolve_validated_webhook_ip,
)
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

NON_OVERRIDABLE_HEADERS = {
    "content-type",
    "content-length",
    "host",
    "user-agent",
    "x-agenta-event-type",
    "x-agenta-delivery-id",
    "x-agenta-event-id",
    "x-agenta-signature",
    "idempotency-key",
    "authorization",
}

REDACTED_HEADERS = {
    "authorization",
    "x-agenta-signature",
}

REDACTED_VALUE = "[REDACTED]"

SECRET_NOT_READABLE_ERROR = (
    "Not sent, because the secret of this webhook could not be opened."
)

# Deterministic delivery_id: same (event_id, subscription_id) always derives the same id, so a
# Redis-Streams redelivery re-mints an identical id instead of a fresh one (dedup backstop).
_DELIVERY_NAMESPACE = uuid5(uuid5(NAMESPACE_DNS, "agenta"), "webhooks.delivery")


def make_delivery_id(*, event_id: UUID, subscription_id: UUID) -> UUID:
    return uuid5(_DELIVERY_NAMESPACE, f"{event_id}:{subscription_id}")


def subscription_context(subscription: WebhookSubscription) -> Dict[str, Any]:
    """The subscription as a delivery payload may use it, without its secret."""
    return subscription.model_dump(
        mode="json",
        exclude_none=True,
        exclude={"secret", "secret_id"},
    )


def unsent_delivery(
    *,
    subscription_id: UUID,
    event_id: UUID,
    event_type: str,
    url: str,
    error: str,
    status_message: str = "failed",
) -> WebhookDeliveryCreate:
    """The record of a delivery that never left. Code "0": the receiver gave no answer."""
    return WebhookDeliveryCreate(
        id=make_delivery_id(event_id=event_id, subscription_id=subscription_id),
        subscription_id=subscription_id,
        event_id=event_id,
        status=Status(code="0", message=status_message),
        data=WebhookDeliveryData(
            event_type=_typed_event_type(event_type),
            url=url,
            error=error,
        ),
    )


def _typed_event_type(event_type: str) -> Optional[WebhookEventType]:
    try:
        return WebhookEventType(event_type)
    except ValueError:
        log.warning(
            "[WEBHOOKS DELIVERY] Unrecognized event_type %r — storing None in delivery data",
            event_type,
        )
        return None


@dataclass
class PreparedWebhookRequest:
    typed_event_type: Optional[WebhookEventType]
    data: WebhookDeliveryData
    payload_json: str
    request_headers: dict[str, str]
    resolved_ip: str


class PreparedWebhookRequestError(ValueError):
    def __init__(self, message: str, *, data: WebhookDeliveryData):
        super().__init__(message)
        self.data = data


def _redact_headers(headers: dict[str, str]) -> dict[str, str]:
    return {
        key: (REDACTED_VALUE if key.lower() in REDACTED_HEADERS else value)
        for key, value in headers.items()
    }


def _merge_headers(
    *,
    user_headers: Optional[dict],
    system_headers: dict[str, str],
) -> dict[str, str]:
    merged: dict[str, str] = {}
    dropped: list[str] = []

    for key, value in (user_headers or {}).items():
        key_str = str(key)
        if key_str.lower() in NON_OVERRIDABLE_HEADERS:
            dropped.append(key_str)
            continue
        merged[key_str] = str(value)

    if dropped:
        log.warning(
            "[WEBHOOKS DELIVERY] Dropped non-overwritable user headers: %s",
            ", ".join(sorted(set(dropped))),
        )

    merged.update(system_headers)
    return merged


def prepare_webhook_request(
    *,
    project_id: UUID,
    delivery_id: UUID,
    event_id: UUID,
    event_type: str,
    url: str,
    headers: dict,
    payload_fields: Optional[Dict[str, Any]],
    auth_mode: Optional[str],
    event: Dict[str, Any],
    subscription: Dict[str, Any],
    signing_secret: str,
) -> PreparedWebhookRequest:
    typed_event_type = _typed_event_type(event_type)

    context = {
        "event": {k: v for k, v in event.items() if k in EVENT_CONTEXT_FIELDS},
        "subscription": {
            k: v for k, v in subscription.items() if k in SUBSCRIPTION_CONTEXT_FIELDS
        },
        "scope": {"project_id": str(project_id)},
    }

    resolved_fields = payload_fields if payload_fields is not None else "$"
    payload = resolve_target_fields(resolved_fields, context)

    base_data = WebhookDeliveryData(
        event_type=typed_event_type,
        url=url,
        payload=payload,
    )

    try:
        resolved_ip = resolve_validated_webhook_ip(url)
    except ValueError as exc:
        raise PreparedWebhookRequestError(str(exc), data=base_data) from exc

    resolved_auth_mode = auth_mode or "signature"
    payload_json = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    timestamp = str(int(datetime.now(timezone.utc).timestamp()))

    if resolved_auth_mode == "authorization":
        system_headers = {
            "Content-Type": "application/json",
            "User-Agent": "Agenta-Webhook/1.0",
            "X-Agenta-Event-Type": event_type,
            "X-Agenta-Delivery-Id": str(delivery_id),
            "X-Agenta-Event-Id": str(event_id),
            "Idempotency-Key": str(delivery_id),
            "Authorization": signing_secret,
        }
    else:
        to_sign = f"{timestamp}.{payload_json}"
        signature = hmac.new(
            key=signing_secret.encode("utf-8"),
            msg=to_sign.encode("utf-8"),
            digestmod=hashlib.sha256,
        ).hexdigest()
        system_headers = {
            "Content-Type": "application/json",
            "User-Agent": "Agenta-Webhook/1.0",
            "X-Agenta-Event-Type": event_type,
            "X-Agenta-Delivery-Id": str(delivery_id),
            "X-Agenta-Event-Id": str(event_id),
            "Idempotency-Key": str(delivery_id),
            "X-Agenta-Signature": f"t={timestamp},v1={signature}",
        }

    request_headers = _merge_headers(
        user_headers=headers,
        system_headers=system_headers,
    )

    return PreparedWebhookRequest(
        typed_event_type=typed_event_type,
        data=base_data.model_copy(update={"headers": _redact_headers(request_headers)}),
        payload_json=payload_json,
        request_headers=request_headers,
        resolved_ip=resolved_ip,
    )


# Headers the delivery sets itself and that carry no stored value. The signature is an
# HMAC of the payload, not the secret.
_DELIVERY_HEADERS = frozenset(
    {
        "idempotency-key",
        "x-agenta-delivery-id",
        "x-agenta-event-id",
        "x-agenta-event-type",
        "x-agenta-signature",
    }
)


def _sends_secret(request_headers: dict[str, str]) -> bool:
    """Whether the request carries a stored value: the secret itself (authorization
    mode), or a header the subscription stores that is not a public format header."""
    for key in request_headers:
        name = key.lower()
        if name == "authorization":
            return True
        if name not in _DELIVERY_HEADERS and not is_public_header(name):
            return True
    return False


def mask_delivery_for_read(delivery: WebhookDelivery) -> WebhookDelivery:
    data = delivery.data
    if data is None or not _sends_secret(data.headers or {}):
        return delivery

    # Legacy error messages cannot be distinguished from exception type names.
    masked = data.model_copy(update={"error": None})
    if data.response is not None:
        masked.response = data.response.model_copy(update={"body": None})
    return delivery.model_copy(update={"data": masked})


def delivery_error(
    exc: BaseException, prepared: "PreparedWebhookRequest", *, prefix: str = ""
) -> str:
    """A transport error as a delivery keeps it. When the request carried the stored
    secret, only the error type is kept: transport messages can quote header values."""
    if _sends_secret(prepared.request_headers):
        return f"{prefix}{type(exc).__name__}"
    return f"{prefix}{exc}"


class WebhookTransportError(Exception):
    """A transport error re-raised for a retry without its message, for a request that
    carried the stored secret. Only its type name says what failed."""


def retry_exception(
    exc: BaseException, prepared: "PreparedWebhookRequest"
) -> BaseException:
    """The exception to raise for a retry: `exc` itself, or, when the request carried the
    stored secret, a `WebhookTransportError` that names only its type."""
    if _sends_secret(prepared.request_headers):
        return WebhookTransportError(type(exc).__name__)
    return exc


def format_webhook_response_body(
    response: httpx.Response,
    *,
    resolved_ip: str,
    request_headers: dict[str, str],
) -> Optional[str]:
    """Return a bounded response body, or None for internal targets and for a request
    that carried the stored secret (the receiver may return it in any form)."""
    if is_internal_ip(resolved_ip) or _sends_secret(request_headers):
        return None
    return response.text[:2000]


async def send_webhook_request(
    *,
    url: str,
    resolved_ip: str,
    payload_json: str,
    headers: dict[str, str],
) -> httpx.Response:
    """POST to the validated IP pinned at prepare-time, not a re-resolved hostname.

    Closes the validate/send TOCTOU: the URL's host is swapped for the literal IP
    (SNI + Host header keep the original hostname for TLS and routing).
    """
    parsed = urlparse(url)
    host_literal = f"[{resolved_ip}]" if ":" in resolved_ip else resolved_ip
    pinned_netloc = f"{host_literal}:{parsed.port}" if parsed.port else host_literal
    pinned_url = urlunparse(parsed._replace(netloc=pinned_netloc))

    # Host header must mirror the original authority: bracket an IPv6 literal and keep an explicit
    # port (RFC 9110 host grammar), not the bare hostname urlparse returns.
    hostname = parsed.hostname or ""
    host_header = f"[{hostname}]" if ":" in hostname else hostname
    if parsed.port:
        host_header = f"{host_header}:{parsed.port}"

    request_headers = {**headers, "Host": host_header}

    async with httpx.AsyncClient(timeout=WEBHOOK_TIMEOUT) as client:
        return await client.post(
            pinned_url,
            content=payload_json,
            headers=request_headers,
            extensions={"sni_hostname": parsed.hostname},
        )
