"""Core webhook delivery logic invoked by the TaskIQ worker.

Two messages reach the worker:
  - `deliver_event`: only the subscription id and the event. The worker reads the
    subscription and its secret from Postgres when it sends.
  - `deliver_webhook`: URL, headers, encrypted secret and payload inline. The dispatcher of
    the former release sends this one, and the queue can still hold it during an upgrade.

Only one write happens: a delivery record created on the final outcome.

Retry policy (enforced by TaskIQ):
  - 2xx                   → success delivery record, task completes normally
  - 1xx / 3xx / 4xx       → failure delivery record, task completes normally
                            (receiver understood; no retry makes sense)
  - address refused       → failure delivery record, task completes normally
  - address not resolved  → tried again inside the task, then failure delivery record
  - 5xx / timeout / error → raise exception so TaskIQ retries
  - retries exhausted     → failure delivery record, re-raise
"""

import asyncio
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
    retry_exception,
    prepare_webhook_request,
    send_webhook_request,
    subscription_context,
    unsent_delivery,
)
from oss.src.core.webhooks.exceptions import WebhookSecretNotReadableError
from oss.src.core.webhooks.types import (
    WEBHOOK_MAX_RETRIES,
    WebhookDeliveryCreate,
    WebhookDeliveryResponseInfo,
    WebhookEventType,
    WebhookSubscription,
)
from oss.src.core.webhooks.interfaces import WebhooksDAOInterface
from oss.src.utils.crypting import decrypt
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

# Waits between the tries to read a subscription and open its secret.
READ_RETRY_DELAYS = (10.0, 10.0, 10.0)  # seconds


def _is_retryable(status_code: int) -> bool:
    return status_code >= 500


def _log_response(
    response: httpx.Response,
    *,
    delivery_id: UUID,
    url: str,
    body: Optional[str],
) -> None:
    status = response.status_code
    body_preview = body[:500] if body is not None else "<omitted: non-public address>"

    if 100 <= status < 200 or 200 <= status < 300:
        # log.debug(
        #     "[WEBHOOKS TASK] %d from %s delivery=%s body=%s",
        #     status, url, delivery_id, body_preview,
        # )
        pass
    elif 300 <= status < 400:
        log.warning(
            "[WEBHOOKS TASK] %d from %s delivery=%s body=%s",
            status,
            url,
            delivery_id,
            body_preview,
        )
    else:
        log.error(
            "[WEBHOOKS TASK] %d from %s delivery=%s body=%s",
            status,
            url,
            delivery_id,
            body_preview,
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
    retry_count: int,
    #
    dao: WebhooksDAOInterface,
) -> None:
    """Deliver a message that carries the address and the encrypted secret."""
    try:
        signing_secret = decrypt(encrypted_secret)
    except ValueError:
        log.error(
            "[WEBHOOKS TASK] The secret does not open project=%s subscription=%s event=%s",
            project_id,
            subscription_id,
            event_id,
        )
        await dao.create_delivery(
            project_id=project_id,
            user_id=None,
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
        retry_count=retry_count,
        dao=dao,
    )


async def _fetch_subscription_with_secret(
    *,
    project_id: UUID,
    subscription_id: UUID,
    dao: WebhooksDAOInterface,
) -> Optional[WebhookSubscription]:
    """Waits inside the task while the database does not answer or the secret cannot be
    opened right now, because nothing runs a failed task again. Nothing was sent at that
    point, so no request arrives twice."""
    for delay in (*READ_RETRY_DELAYS, None):
        try:
            return await dao.fetch_subscription_with_secret(
                project_id=project_id,
                subscription_id=subscription_id,
            )
        except WebhookSecretNotReadableError as error:
            if not error.temporary or delay is None:
                raise
        except Exception as error:
            if delay is None:
                raise
            log.warning(
                "[WEBHOOKS TASK] The subscription was not read, trying again "
                "project=%s subscription=%s error=%s",
                project_id,
                subscription_id,
                type(error).__name__,
            )
        await asyncio.sleep(delay)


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
    retry_count: int,
    #
    dao: WebhooksDAOInterface,
) -> None:
    """Deliver an event to a subscription as it is now, not as it was when queued."""
    event_id = UUID(event["event_id"])
    event_type = event["event_type"]

    readable = True
    try:
        subscription = await _fetch_subscription_with_secret(
            project_id=project_id,
            subscription_id=subscription_id,
            dao=dao,
        )
    except WebhookSecretNotReadableError as error:
        readable = False
        subscription = error.subscription

    if subscription is None:
        # Its delivery records are deleted with it, so there is nothing to record.
        log.info(
            "[WEBHOOKS TASK] Not sent, the subscription is deleted "
            "project=%s subscription=%s event=%s",
            project_id,
            subscription_id,
            event_id,
        )
        return

    status_message = "failed"
    reason = None
    if not subscription.flags.is_active:
        status_message = "skipped"
        reason = "Not sent, because this webhook is not active."
    elif not _receives(subscription, event_type):
        status_message = "skipped"
        reason = "Not sent, because this webhook no longer receives this type of event."
    elif not readable:
        reason = SECRET_NOT_READABLE_ERROR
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
        await dao.create_delivery(
            project_id=project_id,
            user_id=None,
            delivery=unsent_delivery(
                subscription_id=subscription_id,
                event_id=event_id,
                event_type=event_type,
                url=str(subscription.data.url),
                error=reason,
                status_message=status_message,
            ),
        )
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
        retry_count=retry_count,
        dao=dao,
    )


_Result = TypeVar("_Result")


async def _with_lookup_retries(call: Callable[[], Awaitable[_Result]]) -> _Result:
    """Tries again inside the task when the address was not resolved, because nothing runs
    a failed task again. Nothing was sent at that point, so no request arrives twice."""
    for _ in range(WEBHOOK_MAX_RETRIES):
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
    retry_count: int,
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
        await dao.create_delivery(
            project_id=project_id,
            user_id=None,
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

        response_info = WebhookDeliveryResponseInfo(
            status_code=response.status_code,
            body=format_webhook_response_body(
                response,
                resolved_ip=prepared.resolved_ip,
                request_headers=prepared.request_headers,
            ),
        )

        _log_response(
            response,
            delivery_id=delivery_id,
            url=url,
            body=response_info.body,
        )

        final_data = prepared.data.model_copy(update={"response": response_info})

        if response.is_success:
            # 2xx — record success, task done
            await dao.create_delivery(
                project_id=project_id,
                user_id=None,
                delivery=WebhookDeliveryCreate(
                    id=delivery_id,
                    subscription_id=subscription_id,
                    event_id=event_id,
                    status=Status(code=str(response.status_code), message="success"),
                    data=final_data,
                ),
            )
            return

        if _is_retryable(response.status_code):
            # 5xx — retry; record only on final attempt
            is_last_attempt = retry_count >= WEBHOOK_MAX_RETRIES

            if is_last_attempt:
                await dao.create_delivery(
                    project_id=project_id,
                    user_id=None,
                    delivery=WebhookDeliveryCreate(
                        id=delivery_id,
                        subscription_id=subscription_id,
                        event_id=event_id,
                        status=Status(code=str(response.status_code), message="failed"),
                        data=final_data,
                    ),
                )
            response.raise_for_status()  # triggers TaskIQ retry

        else:
            # 1xx / 3xx / 4xx — permanent failure, no retry
            await dao.create_delivery(
                project_id=project_id,
                user_id=None,
                delivery=WebhookDeliveryCreate(
                    id=delivery_id,
                    subscription_id=subscription_id,
                    event_id=event_id,
                    status=Status(code=str(response.status_code), message="failed"),
                    data=final_data,
                ),
            )

    except EgressRefused as e:
        await dao.create_delivery(
            project_id=project_id,
            user_id=None,
            delivery=WebhookDeliveryCreate(
                id=delivery_id,
                subscription_id=subscription_id,
                event_id=event_id,
                status=Status(code="400", message="failed"),
                data=prepared.data.model_copy(
                    update={"error": delivery_error(e, prepared)}
                ),
            ),
        )

    except httpx.TimeoutException as e:
        is_last_attempt = retry_count >= WEBHOOK_MAX_RETRIES

        if is_last_attempt:
            await dao.create_delivery(
                project_id=project_id,
                user_id=None,
                delivery=WebhookDeliveryCreate(
                    id=delivery_id,
                    subscription_id=subscription_id,
                    event_id=event_id,
                    status=Status(code="0", message="failed"),
                    data=prepared.data.model_copy(
                        update={
                            "error": delivery_error(e, prepared, prefix="Timeout: ")
                        }
                    ),
                ),
            )

        raise retry_exception(e, prepared) from None

    except httpx.HTTPStatusError:
        # Already handled above via raise_for_status — re-raise for TaskIQ
        raise

    except Exception as e:
        is_last_attempt = retry_count >= WEBHOOK_MAX_RETRIES

        if is_last_attempt:
            await dao.create_delivery(
                project_id=project_id,
                user_id=None,
                delivery=WebhookDeliveryCreate(
                    id=delivery_id,
                    subscription_id=subscription_id,
                    event_id=event_id,
                    status=Status(code="0", message="failed"),
                    data=prepared.data.model_copy(
                        update={"error": delivery_error(e, prepared)}
                    ),
                ),
            )

        raise retry_exception(e, prepared) from None
