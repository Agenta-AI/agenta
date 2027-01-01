"""Interfaces for webhooks data access."""

from typing import Any, Callable, List, Optional
from uuid import UUID

from oss.src.core.shared.dtos import Windowing
from oss.src.core.webhooks.types import (
    WebhookDelivery,
    WebhookDeliveryCreate,
    WebhookDeliveryQuery,
    WebhookSubscription,
    WebhookSubscriptionCreate,
    WebhookSubscriptionEdit,
    WebhookSubscriptionQuery,
)


class WebhooksDAOInterface:
    """Interface for webhooks data access."""

    # --- subscriptions ---------------------------------------------------------

    async def create_subscription(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription: WebhookSubscriptionCreate,
        #
        secret_id: UUID,
    ) -> WebhookSubscription:
        raise NotImplementedError

    async def fetch_subscription(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> Optional[WebhookSubscription]:
        raise NotImplementedError

    async def fetch_subscription_with_secret(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> Optional[WebhookSubscription]:
        """The subscription with `secret` filled in, or None in `secret` when it has none.

        One statement reads both, so the address, the headers and the secret always belong
        together. Raises `WebhookSecretNotReadableError` when the stored secret does not
        open."""
        raise NotImplementedError

    async def query_subscriptions(
        self,
        *,
        project_id: UUID,
        #
        subscription: Optional[WebhookSubscriptionQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[WebhookSubscription]:
        raise NotImplementedError

    async def edit_subscription(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription: WebhookSubscriptionEdit,
        #
        # Called with the stored row under the write lock. It returns the edit to store, or
        # raises to refuse it.
        resolve_edit: Callable[
            [WebhookSubscription, WebhookSubscriptionEdit], WebhookSubscriptionEdit
        ],
        secret_id: Optional[UUID] = None,
        # An open transaction to write in. The caller commits it.
        session: Optional[Any] = None,
    ) -> Optional[WebhookSubscription]:
        raise NotImplementedError

    async def set_subscription_active(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription_id: UUID,
        is_active: bool,
    ) -> Optional[WebhookSubscription]:
        raise NotImplementedError

    async def delete_subscription(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> bool:
        """Delete the subscription and, in the same transaction, its webhook secret, unless
        another subscription uses that secret. False when there is no such subscription.
        The caller invalidates the cache of the vault."""
        raise NotImplementedError

    # --- deliveries ------------------------------------------------------------

    async def create_delivery(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        delivery: WebhookDeliveryCreate,
    ) -> WebhookDelivery:
        """Raises `WebhookSubscriptionNotFoundError` when the subscription is deleted."""
        raise NotImplementedError

    async def fetch_delivery(
        self,
        *,
        project_id: UUID,
        #
        delivery_id: UUID,
    ) -> Optional[WebhookDelivery]:
        raise NotImplementedError

    async def query_deliveries(
        self,
        *,
        project_id: UUID,
        #
        delivery: Optional[WebhookDeliveryQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[WebhookDelivery]:
        raise NotImplementedError
