"""Core webhook delivery logic invoked by the TaskIQ worker.

Two messages reach the worker:
  - `deliver_event`: only the subscription id and the event. The worker reads the
    subscription and its secret from Postgres when it sends.
  - `deliver_webhook`: URL, headers, encrypted secret and payload inline. The dispatcher of
    the former release sends this one, and the queue can still hold it during an upgrade.

One delivery record exists per subscription and event. Each try updates it.

Outcome of a try:
  - 2xx                   → "success"
  - 1xx / 3xx / 4xx       → "failed", no new try (the receiver understood)
  - refused address       → "failed", no new try
  - address not resolved  → "failed", no new try. A lookup that times out, or that fails
                            while connecting, is first repeated inside the task
  - deleted               → no record, nothing is sent. Also ends a try planned before
  - stopped, or the event type was removed → "skipped", nothing is sent
  - secret not readable   → "failed", or as an error when it is temporary
  - 5xx / timeout / error → "retrying" and a new try later, or "failed" on the last try
"""

from typing import Any, Awaitable, Callable, Dict, Optional, TypeVar
from uuid import UUID

import httpx
from agenta.sdk.utils.net import EgressRefused

from oss.src.core.shared.dtos import Status
from oss.src.core.webhooks.delivery import (
    SECRET_NOT_READABLE_ERROR,
    PreparedWebhookRequestError,
    WebhookLookupTimeoutError,
    delivery_error,
    format_webhook_response_body,
    make_delivery_id,
    prepare_webhook_request,
    send_webhook_request,
    subscription_context,
    unsent_delivery,
)
from oss.src.core.webhooks.exceptions import (
    WebhookSecretNotReadableError,
    WebhookSubscriptionNotFoundError,
)
from oss.src.core.webhooks.types import (
    WEBHOOK_LOOKUP_RETRIES,
    WebhookDeliveryCreate,
    WebhookDeliveryResponseInfo,
    WebhookEventType,
    WebhookSubscription,
)
from oss.src.core.webhooks.interfaces import WebhooksDAOInterface
from oss.src.utils.crypting import decrypt
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

# Plans the next try of a delivery. None in its place: this is the last try.
ScheduleRetry = Callable[[], Awaitable[None]]


def _is_retryable(status_code: int) -> bool:
    return status_code >= 500


def _log_response(status: int, *, subscription_id: UUID, delivery_id: UUID) -> None:
    """The address can hold a secret and the body can repeat it, so the log has neither.
    The delivery record has both."""
    if status < 300:
        return
    write = log.warning if status < 400 else log.error
    write(
        "[WEBHOOKS TASK] Answer %d subscription=%s delivery=%s",
        status,
        subscription_id,
        delivery_id,
    )


def _log_deleted(*, project_id: UUID, subscription_id: UUID, event_id: UUID) -> None:
    log.info(
        "[WEBHOOKS TASK] The subscription is deleted project=%s subscription=%s event=%s",
        project_id,
        subscription_id,
        event_id,
    )


async def _record(
    dao: WebhooksDAOInterface,
    *,
    project_id: UUID,
    delivery: WebhookDeliveryCreate,
) -> None:
    """Write the record of a try. A subscription that was deleted during the try has no
    records: they are deleted with it."""
    try:
        await dao.create_delivery(
            project_id=project_id, user_id=None, delivery=delivery
        )
    except WebhookSubscriptionNotFoundError:
        _log_deleted(
            project_id=project_id,
            subscription_id=delivery.subscription_id,
            event_id=delivery.event_id,
        )


async def deliver_webhook(
    *,
    project_id: UUID,
    #
    delivery_id: UUID,
    subscription_id: UUID,
    event_id: UUID,
    #
    event_type: str,
    #
    url: str,
    headers: dict,
    payload_fields: Optional[Dict[str, Any]],
    auth_mode: Optional[str],
    #
    event: Dict[str, Any],
    subscription: Dict[str, Any],
    #
    encrypted_secret: str,
    #
    schedule_retry: Optional[ScheduleRetry],
    #
    dao: WebhooksDAOInterface,
) -> None:
    """Deliver a message that carries the address and the encrypted secret."""
    try:
        subscribed = await dao.fetch_subscription(
            project_id=project_id,
            subscription_id=subscription_id,
        )
    except Exception:
        if schedule_retry is not None:
            await schedule_retry()
        raise

    if subscribed is None:
        _log_deleted(
            project_id=project_id,
            subscription_id=subscription_id,
            event_id=event_id,
        )
        return

    try:
        signing_secret = decrypt(encrypted_secret)
    except ValueError:
        log.error(
            "[WEBHOOKS TASK] The secret does not open project=%s subscription=%s event=%s",
            project_id,
            subscription_id,
            event_id,
        )
        await _record(
            dao,
            project_id=project_id,
            delivery=unsent_delivery(
                subscription_id=subscription_id,
                event_id=event_id,
                event_type=event_type,
                url=url,
                error=SECRET_NOT_READABLE_ERROR,
            ),
        )
        return

    await _send(
        project_id=project_id,
        delivery_id=delivery_id,
        subscription_id=subscription_id,
        event_id=event_id,
        event_type=event_type,
        url=url,
        headers=headers,
        payload_fields=payload_fields,
        auth_mode=auth_mode,
        event=event,
        subscription=subscription,
        signing_secret=signing_secret,
        schedule_retry=schedule_retry,
        dao=dao,
    )


def _receives(subscription: WebhookSubscription, event_type: str) -> bool:
    event_types = subscription.data.event_types
    return (
        event_types is None
        or event_type in event_types
        # Sent to one chosen subscription, whatever types it receives.
        or event_type == WebhookEventType.WEBHOOKS_SUBSCRIPTIONS_TESTED
    )


async def deliver_event(
    *,
    project_id: UUID,
    subscription_id: UUID,
    event: Dict[str, Any],
    #
    schedule_retry: Optional[ScheduleRetry],
    #
    dao: WebhooksDAOInterface,
) -> None:
    """Deliver an event to a subscription as it is now, not as it was when queued."""
    event_id = UUID(event["event_id"])
    event_type = event["event_type"]

    secret_error: Optional[WebhookSecretNotReadableError] = None
    try:
        subscription = await dao.fetch_subscription_with_secret(
            project_id=project_id,
            subscription_id=subscription_id,
        )
    except WebhookSecretNotReadableError as error:
        secret_error = error
        subscription = error.subscription
    except Exception:
        # No record: without the database there is none to write either.
        if schedule_retry is not None:
            await schedule_retry()
        raise

    if subscription is None:
        # Its delivery records are deleted with it, so there is nothing to record.
        _log_deleted(
            project_id=project_id,
            subscription_id=subscription_id,
            event_id=event_id,
        )
        return

    status_message = "failed"
    reason = None
    will_retry = False
    if not subscription.flags.is_active:
        status_message = "skipped"
        reason = "Not sent, because this webhook is not active."
    elif not _receives(subscription, event_type):
        status_message = "skipped"
        reason = "Not sent, because this webhook no longer receives this type of event."
    elif secret_error is not None:
        reason = SECRET_NOT_READABLE_ERROR
        will_retry = secret_error.temporary and schedule_retry is not None
        if will_retry:
            status_message = "retrying"
    elif not subscription.secret:
        reason = "Not sent, because this webhook has no secret."

    if reason is not None:
        log.warning(
            "[WEBHOOKS TASK] %s project=%s subscription=%s event=%s",
            reason,
            project_id,
            subscription_id,
            event_id,
        )
        try:
            await _record(
                dao,
                project_id=project_id,
                delivery=unsent_delivery(
                    subscription_id=subscription_id,
                    event_id=event_id,
                    event_type=event_type,
                    url=str(subscription.data.url),
                    error=reason,
                    status_message=status_message,
                ),
            )
        finally:
            if will_retry:
                await schedule_retry()
        return

    await _send(
        project_id=project_id,
        delivery_id=make_delivery_id(
            event_id=event_id, subscription_id=subscription_id
        ),
        subscription_id=subscription_id,
        event_id=event_id,
        event_type=event_type,
        url=str(subscription.data.url),
        headers=subscription.data.headers or {},
        payload_fields=subscription.data.payload_fields,
        auth_mode=subscription.data.auth_mode,
        event=event,
        subscription=subscription_context(subscription),
        signing_secret=subscription.secret,
        schedule_retry=schedule_retry,
        dao=dao,
    )


_Result = TypeVar("_Result")


async def _with_lookup_retries(call: Callable[[], Awaitable[_Result]]) -> _Result:
    """Tries again inside the task when the address was not resolved. Nothing was sent at
    that point, so no request arrives twice."""
    for _ in range(WEBHOOK_LOOKUP_RETRIES):
        try:
            return await call()
        except WebhookLookupTimeoutError:
            pass
        except EgressRefused as error:
            if not error.temporary:
                raise
    return await call()


async def _send(
    *,
    project_id: UUID,
    #
    delivery_id: UUID,
    subscription_id: UUID,
    event_id: UUID,
    #
    event_type: str,
    #
    url: str,
    headers: dict,
    payload_fields: Optional[Dict[str, Any]],
    auth_mode: Optional[str],
    #
    event: Dict[str, Any],
    subscription: Dict[str, Any],
    #
    signing_secret: str,
    #
    schedule_retry: Optional[ScheduleRetry],
    #
    dao: WebhooksDAOInterface,
) -> None:
    """Send the payload to a single subscriber endpoint and record the outcome."""
    try:
        prepared = await _with_lookup_retries(
            lambda: prepare_webhook_request(
                project_id=project_id,
                delivery_id=delivery_id,
                event_id=event_id,
                event_type=event_type,
                url=url,
                headers=headers,
                payload_fields=payload_fields,
                auth_mode=auth_mode,
                event=event,
                subscription=subscription,
                signing_secret=signing_secret,
            )
        )
    except PreparedWebhookRequestError as e:
        await _record(
            dao,
            project_id=project_id,
            delivery=WebhookDeliveryCreate(
                id=delivery_id,
                subscription_id=subscription_id,
                event_id=event_id,
                status=Status(code="400", message="failed"),
                data=e.data.model_copy(update={"error": str(e)}),
            ),
        )
        return

    try:
        response = await _with_lookup_retries(
            lambda: send_webhook_request(
                url=url,
                payload_json=prepared.payload_json,
                headers=prepared.request_headers,
            )
        )
    except EgressRefused as e:
        # Never planned again: the address is not allowed, or its lookups are used up.
        code = "400"
        message = "failed"
        retryable = False
        data = prepared.data.model_copy(update={"error": delivery_error(e, prepared)})
    except Exception as e:
        prefix = "Timeout: " if isinstance(e, httpx.TimeoutException) else ""
        error = delivery_error(e, prepared, prefix=prefix)
        # Only the type: the text of an error can name the host.
        log.error(
            "[WEBHOOKS TASK] No answer subscription=%s delivery=%s error=%s",
            subscription_id,
            delivery_id,
            type(e).__name__,
        )
        code = "0"
        message = "failed"
        retryable = True
        data = prepared.data.model_copy(update={"error": error})
    else:
        response_info = WebhookDeliveryResponseInfo(
            status_code=response.status_code,
            body=format_webhook_response_body(
                response,
                resolved_ip=prepared.resolved_ip,
                request_headers=prepared.request_headers,
            ),
        )
        _log_response(
            response.status_code,
            subscription_id=subscription_id,
            delivery_id=delivery_id,
        )
        code = str(response.status_code)
        message = "success" if response.is_success else "failed"
        retryable = _is_retryable(response.status_code)
        data = prepared.data.model_copy(update={"response": response_info})

    will_retry = retryable and schedule_retry is not None
    if will_retry:
        message = "retrying"

    try:
        await _record(
            dao,
            project_id=project_id,
            delivery=WebhookDeliveryCreate(
                id=delivery_id,
                subscription_id=subscription_id,
                event_id=event_id,
                status=Status(code=code, message=message),
                data=data,
            ),
        )
    except Exception as e:
        # A database error can quote the row, and the row holds the custom headers.
        raise RuntimeError(
            f"The delivery record was not written: {type(e).__name__}"
        ) from None
    finally:
        # After the record, so that this write never replaces the one of the new try.
        if will_retry:
            await schedule_retry()
