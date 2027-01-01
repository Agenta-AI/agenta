import secrets
import string
from datetime import datetime, timezone
from typing import Any, List, Optional, Union
from uuid import UUID

import httpx
import uuid_utils.compat as uuid

from oss.src.core.secrets.headers import restore_data_header_values
from oss.src.core.secrets.dtos import (
    CreateSecretDTO,
    SecretDTO,
    UpdateSecretDTO,
    UpdateSecretPayloadDTO,
    WebhookProviderDTO,
    WebhookProviderSettingsDTO,
)
from oss.src.core.secrets.enums import SecretKind
from oss.src.core.secrets.services import VaultService
from oss.src.core.shared.dtos import Status, Windowing
from oss.src.core.webhooks.delivery import (
    PreparedWebhookRequestError,
    delivery_error,
    format_webhook_response_body,
    mask_delivery_for_read,
    prepare_webhook_request,
    send_webhook_request,
)
from oss.src.core.webhooks.types import (
    WebhookDeliveryResponseInfo,
    WebhookEventType,
    WebhookSubscription,
    WebhookSubscriptionCreate,
    WebhookSubscriptionEdit,
    WebhookSubscriptionQuery,
    WebhookDelivery,
    WebhookDeliveryCreate,
    WebhookDeliveryQuery,
)
from oss.src.core.webhooks.interfaces import WebhooksDAOInterface
from oss.src.core.webhooks.exceptions import (
    WebhookAuthorizationSecretRequiredError,
    WebhookSecretNotReadableError,
    WebhookSubscriptionNotFoundError,
)
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)


def _check_authorization_destination(
    existing: WebhookSubscription,
    subscription: Union[WebhookSubscriptionCreate, WebhookSubscriptionEdit],
    *,
    project_id: UUID,
    user_id: UUID,
) -> None:
    # Only authorization mode sends the raw value to the receiver.
    if (
        subscription.data.auth_mode == "authorization"
        and not subscription.secret
        and (
            not existing.secret_id
            or existing.data.auth_mode != "authorization"
            or existing.data.url != subscription.data.url
        )
    ):
        log.warning(
            f"[WEBHOOKS] Refused, a new authorization destination needs a secret "
            f"project={project_id} subscription={existing.id} user={user_id}"
        )
        raise WebhookAuthorizationSecretRequiredError(
            message="Enter a secret to authorize this webhook destination."
        )


class WebhooksService:
    def __init__(
        self,
        *,
        webhooks_dao: WebhooksDAOInterface,
        vault_service: VaultService,
    ):
        self.dao = webhooks_dao
        self.vault_service = vault_service

    def _generate_secret(self) -> str:
        alphabet = string.ascii_letters + string.digits

        return "".join(secrets.choice(alphabet) for _ in range(32))

    def _with_secret(
        self,
        *,
        subscription: WebhookSubscription,
        #
        secret: Optional[str],
    ) -> WebhookSubscription:
        # A copy, so the value stays on this one response and never on an object a DAO
        # or a cache may hand out again.
        return subscription.model_copy(update={"secret": secret})

    # --- subscriptions ------------------------------------------------------- #

    async def create_subscription(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription: WebhookSubscriptionCreate,
    ) -> WebhookSubscription:
        # A new row has no stored value a mask could stand for, so a mask is refused.
        subscription = restore_data_header_values(subscription, stored=None)
        auth_mode = subscription.data.auth_mode if subscription.data else None

        if auth_mode == "authorization" and not subscription.secret:
            raise WebhookAuthorizationSecretRequiredError()

        secret_value = subscription.secret or self._generate_secret()

        secret_dto = await self.vault_service.create_secret(
            project_id=project_id,
            #
            create_secret_dto=CreateSecretDTO(
                header={
                    "name": f"webhook-{subscription.name or 'subscription'}",
                    "description": "Webhook signing secret",
                },
                secret=SecretDTO(
                    kind=SecretKind.WEBHOOK_PROVIDER,
                    data=WebhookProviderDTO(
                        provider=WebhookProviderSettingsDTO(
                            key=secret_value,
                        ),
                    ),
                ),
                # A signing secret is a SHARED secret: the subscriber verifies our
                # signature with the same value. The create response below is the one
                # place the caller reads it; no vault or subscription read returns it.
                write_only=False,
            ),
        )

        result = await self.dao.create_subscription(
            project_id=project_id,
            user_id=user_id,
            #
            subscription=subscription,
            #
            secret_id=secret_dto.id,
        )

        return self._with_secret(
            subscription=result,
            secret=secret_value,
        )

    async def test_subscription(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID] = None,
        #
        subscription: Union[WebhookSubscriptionCreate, WebhookSubscriptionEdit],
    ) -> WebhookDelivery:
        auth_mode = subscription.data.auth_mode if subscription.data else None
        subscription_id = getattr(subscription, "id", None)
        secret_value = subscription.secret
        existing = None

        if subscription_id is not None:
            fetch = (
                self.dao.fetch_subscription
                if secret_value
                else self.dao.fetch_subscription_with_secret
            )
            try:
                existing = await fetch(
                    project_id=project_id,
                    subscription_id=subscription_id,
                )
            except WebhookSecretNotReadableError as error:
                log.error(
                    f"[WEBHOOKS] Test delivery refused, the secret does not open "
                    f"project={project_id} subscription={subscription_id} "
                    f"user={user_id} temporary={error.temporary}"
                )
                raise

            if existing is None:
                raise WebhookSubscriptionNotFoundError(
                    subscription_id=str(subscription_id),
                )

            _check_authorization_destination(
                existing, subscription, project_id=project_id, user_id=user_id
            )
            secret_value = secret_value or existing.secret

        # Reads mask the header values; a test of a stored row keeps its values, under
        # the same address only. A test of a draft has none, so a mask is refused.
        subscription = restore_data_header_values(subscription, stored=existing)

        if auth_mode == "authorization" and not secret_value:
            raise WebhookAuthorizationSecretRequiredError()

        if not secret_value:
            secret_value = self._generate_secret()

        timestamp = datetime.now(timezone.utc)
        event_id = uuid.uuid7()
        delivery_id = uuid.uuid7()
        effective_subscription_id = subscription_id or UUID(int=0)
        event_type = WebhookEventType.WEBHOOKS_SUBSCRIPTIONS_TESTED.value

        event = {
            "event_id": str(event_id),
            "event_type": event_type,
            "timestamp": timestamp.isoformat(),
            "created_at": timestamp.isoformat(),
            "attributes": {
                "subscription_id": str(subscription_id) if subscription_id else "draft",
            },
        }

        subscription_context = {
            **subscription.model_dump(
                mode="json",
                exclude_none=True,
                exclude={"secret"},
            ),
            "id": str(subscription_id) if subscription_id else "draft",
        }

        async def _finalize_delivery(delivery: WebhookDelivery) -> WebhookDelivery:
            if subscription_id is None:
                return delivery

            return await self.dao.create_delivery(
                project_id=project_id,
                user_id=user_id,
                #
                delivery=WebhookDeliveryCreate(
                    id=delivery.id,
                    status=delivery.status,
                    data=delivery.data,
                    subscription_id=delivery.subscription_id,
                    event_id=delivery.event_id,
                ),
            )

        try:
            prepared = await prepare_webhook_request(
                project_id=project_id,
                delivery_id=delivery_id,
                event_id=event_id,
                event_type=event_type,
                url=str(subscription.data.url),
                headers=subscription.data.headers or {},
                payload_fields=subscription.data.payload_fields,
                auth_mode=auth_mode,
                event=event,
                subscription=subscription_context,
                signing_secret=secret_value,
            )
        except PreparedWebhookRequestError as exc:
            return await _finalize_delivery(
                WebhookDelivery(
                    id=delivery_id,
                    created_at=timestamp,
                    updated_at=timestamp,
                    subscription_id=effective_subscription_id,
                    event_id=event_id,
                    status=Status(code="400", message="failed"),
                    data=exc.data.model_copy(update={"error": str(exc)}),
                )
            )

        try:
            response = await send_webhook_request(
                url=str(subscription.data.url),
                payload_json=prepared.payload_json,
                headers=prepared.request_headers,
            )
            response_info = WebhookDeliveryResponseInfo(
                status_code=response.status_code,
                body=format_webhook_response_body(
                    response,
                    resolved_ip=prepared.resolved_ip,
                    request_headers=prepared.request_headers,
                ),
            )

            return await _finalize_delivery(
                WebhookDelivery(
                    id=delivery_id,
                    created_at=timestamp,
                    updated_at=timestamp,
                    subscription_id=effective_subscription_id,
                    event_id=event_id,
                    status=Status(
                        code=str(response.status_code),
                        message="success" if response.is_success else "failed",
                    ),
                    data=prepared.data.model_copy(update={"response": response_info}),
                )
            )
        except httpx.TimeoutException as exc:
            return await _finalize_delivery(
                WebhookDelivery(
                    id=delivery_id,
                    created_at=timestamp,
                    updated_at=timestamp,
                    subscription_id=effective_subscription_id,
                    event_id=event_id,
                    status=Status(code="0", message="failed"),
                    data=prepared.data.model_copy(
                        update={
                            "error": delivery_error(exc, prepared, prefix="Timeout: ")
                        }
                    ),
                )
            )
        except Exception as exc:
            return await _finalize_delivery(
                WebhookDelivery(
                    id=delivery_id,
                    created_at=timestamp,
                    updated_at=timestamp,
                    subscription_id=effective_subscription_id,
                    event_id=event_id,
                    status=Status(code="0", message="failed"),
                    data=prepared.data.model_copy(
                        update={"error": delivery_error(exc, prepared)}
                    ),
                )
            )

    async def fetch_subscription(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> Optional[WebhookSubscription]:
        result = await self.dao.fetch_subscription(
            project_id=project_id,
            #
            subscription_id=subscription_id,
        )

        # The signing secret is returned once, by the call that set it. A read carries
        # only `secret_id`; deliveries and tests resolve the value server side.
        return result

    async def query_subscriptions(
        self,
        *,
        project_id: UUID,
        #
        subscription: Optional[WebhookSubscriptionQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[WebhookSubscription]:
        return await self.dao.query_subscriptions(
            project_id=project_id,
            #
            subscription=subscription,
            #
            windowing=windowing,
        )

    async def edit_subscription(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription: WebhookSubscriptionEdit,
    ) -> Optional[WebhookSubscription]:
        existing = await self.dao.fetch_subscription(
            project_id=project_id,
            subscription_id=subscription.id,
        )

        if existing is None:
            return None

        def resolve_edit(
            stored: WebhookSubscription,
            requested: WebhookSubscriptionEdit,
        ) -> WebhookSubscriptionEdit:
            _check_authorization_destination(
                stored, requested, project_id=project_id, user_id=user_id
            )
            # Reads mask the header values; a form sends the masks back to keep the values.
            return restore_data_header_values(requested, stored=stored)

        if subscription.secret is None:
            return await self.dao.edit_subscription(
                project_id=project_id,
                user_id=user_id,
                subscription=subscription,
                resolve_edit=resolve_edit,
            )

        result: Optional[WebhookSubscription] = None

        async def edit_with_secret(session: Any, secret_id: UUID) -> None:
            # In the transaction of the secret, so a delivery reads the former address with
            # the former secret or the new address with the new secret, never a mix.
            nonlocal result
            result = await self.dao.edit_subscription(
                project_id=project_id,
                user_id=user_id,
                subscription=subscription,
                secret_id=secret_id,
                resolve_edit=resolve_edit,
                session=session,
            )
            if result is None:
                raise WebhookSubscriptionNotFoundError(
                    subscription_id=str(subscription.id),
                )

        provider = WebhookProviderDTO(
            provider=WebhookProviderSettingsDTO(key=subscription.secret),
        )

        try:
            updated = None
            if existing.secret_id is not None:
                updated = await self.vault_service.update_secret(
                    secret_id=existing.secret_id,
                    project_id=project_id,
                    update_secret_dto=UpdateSecretDTO(
                        secret=UpdateSecretPayloadDTO(
                            kind=SecretKind.WEBHOOK_PROVIDER,
                            data=provider,
                        ),
                    ),
                    also_write=edit_with_secret,
                )

            # Not `result`: a write that is rolled back and runs again sets it too.
            if updated is None:
                # No secret yet, or it was deleted since the read above.
                await self.vault_service.create_secret(
                    project_id=project_id,
                    create_secret_dto=CreateSecretDTO(
                        header={
                            "name": f"webhook-{subscription.name or existing.name or 'subscription'}",
                            "description": "Webhook signing secret",
                        },
                        secret=SecretDTO(
                            kind=SecretKind.WEBHOOK_PROVIDER,
                            data=provider,
                        ),
                        # Same as the create path; the edit response returns the value.
                        write_only=False,
                    ),
                    also_write=edit_with_secret,
                )
        except WebhookSubscriptionNotFoundError:
            return None

        # The caller's own new value, returned once like on create.
        return self._with_secret(
            subscription=result,
            secret=subscription.secret,
        )

    async def delete_subscription(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> bool:
        deleted = await self.dao.delete_subscription(
            project_id=project_id,
            #
            subscription_id=subscription_id,
        )

        if deleted:
            # The cached vault list still holds the secret that went with it.
            await self.vault_service.invalidate_secrets_cache(project_id)

        return deleted

    async def set_subscription_active(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription_id: UUID,
        is_active: bool,
    ) -> Optional[WebhookSubscription]:
        """The play/pause switch: changes only is_active, in one locked row update."""
        return await self.dao.set_subscription_active(
            project_id=project_id,
            user_id=user_id,
            #
            subscription_id=subscription_id,
            is_active=is_active,
        )

    # --- deliveries --------------------------------------------------------- #

    async def fetch_delivery(
        self,
        *,
        project_id: UUID,
        #
        delivery_id: UUID,
    ) -> Optional[WebhookDelivery]:
        delivery = await self.dao.fetch_delivery(
            project_id=project_id,
            #
            delivery_id=delivery_id,
        )

        return mask_delivery_for_read(delivery) if delivery is not None else None

    async def create_delivery(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        delivery: WebhookDeliveryCreate,
    ) -> WebhookDelivery:
        return await self.dao.create_delivery(
            project_id=project_id,
            user_id=user_id,
            #
            delivery=delivery,
        )

    async def query_deliveries(
        self,
        *,
        project_id: UUID,
        #
        delivery: Optional[WebhookDeliveryQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[WebhookDelivery]:
        deliveries = await self.dao.query_deliveries(
            project_id=project_id,
            #
            delivery=delivery,
            #
            windowing=windowing,
        )
        return [mask_delivery_for_read(row) for row in deliveries]
