from uuid import UUID

from fastapi import APIRouter, Request, status, HTTPException

from oss.src.apis.fastapi.shared.headers import HeaderMaskingRoute
from oss.src.utils.exceptions import intercept_exceptions
from oss.src.utils.caching import (
    AGENTA_CACHE_TTL,
    get_cache,
    invalidate_cache,
    invalidate_cache_entries,
    set_cache,
)
from oss.src.core.secrets.headers import mask_header_values
from oss.src.core.webhooks.service import WebhooksService
from oss.src.core.webhooks.types import (
    SUBSCRIPTIONS_CACHE_KEY,
    SUBSCRIPTIONS_WITHOUT_SECRETS_CACHE_KEY,
    WebhookSubscription,
    WebhookSubscriptionEdit,
)
from oss.src.core.webhooks.exceptions import (
    WebhookAuthorizationSecretRequiredError,
    WebhookSecretNotReadableError,
    WebhookSubscriptionNotFoundError,
)
from oss.src.apis.fastapi.webhooks.models import (
    WebhookSubscriptionCreateRequest,
    WebhookSubscriptionTestRequest,
    WebhookSubscriptionEditRequest,
    WebhookSubscriptionQueryRequest,
    WebhookSubscriptionResponse,
    WebhookSubscriptionsResponse,
    #
    WebhookDeliveryCreateRequest,
    WebhookDeliveryQueryRequest,
    WebhookDeliveryResponse,
    WebhookDeliveriesResponse,
)

from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.permissions.service import check_action_access
from oss.src.apis.fastapi.shared.exceptions import FORBIDDEN_EXCEPTION


def _without_secret(subscription: WebhookSubscription) -> WebhookSubscription:
    """The subscription without its signing secret value."""
    return subscription.model_copy(update={"secret": None})


def _for_cache(subscription: WebhookSubscription) -> WebhookSubscription:
    """What a read returns: no signing secret, and masked header values."""
    data = subscription.data
    if data.headers:
        masked = mask_header_values({"headers": data.headers})
        data = data.model_copy(update=masked)
    return subscription.model_copy(update={"secret": None, "data": data})


async def _clear_subscription_lists(project_id: str) -> None:
    """Both list entries, so that pods of two releases see the write."""
    await invalidate_cache_entries(
        [
            {"namespace": "webhooks", "project_id": project_id, "key": key}
            for key in (
                SUBSCRIPTIONS_CACHE_KEY,
                SUBSCRIPTIONS_WITHOUT_SECRETS_CACHE_KEY,
            )
        ]
    )


class WebhooksRouter:
    def __init__(
        self,
        *,
        webhooks_service: WebhooksService,
    ):
        self.webhooks_service = webhooks_service

        self.router = APIRouter(route_class=HeaderMaskingRoute)

        # --- WEBHOOK SUBSCRIPTIONS ------------------------------------------ #

        self.router.add_api_route(
            "/subscriptions/",
            self.create_subscription,
            methods=["POST"],
            operation_id="create_webhook_subscription",
            response_model=WebhookSubscriptionResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )
        self.router.add_api_route(
            "/subscriptions/test",
            self.test_subscription,
            methods=["POST"],
            operation_id="test_webhook_subscription",
            response_model=WebhookDeliveryResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )
        self.router.add_api_route(
            "/subscriptions/{subscription_id}",
            self.fetch_subscription,
            methods=["GET"],
            operation_id="fetch_webhook_subscription",
            response_model=WebhookSubscriptionResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )
        self.router.add_api_route(
            "/subscriptions/{subscription_id}",
            self.edit_subscription,
            methods=["PUT"],
            operation_id="edit_webhook_subscription",
            response_model=WebhookSubscriptionResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )
        self.router.add_api_route(
            "/subscriptions/{subscription_id}",
            self.delete_subscription,
            methods=["DELETE"],
            operation_id="delete_webhook_subscription",
            status_code=status.HTTP_204_NO_CONTENT,
        )
        self.router.add_api_route(
            "/subscriptions/query",
            self.query_subscriptions,
            methods=["POST"],
            operation_id="query_webhook_subscriptions",
            response_model=WebhookSubscriptionsResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )
        self.router.add_api_route(
            "/subscriptions/{subscription_id}/start",
            self.start_subscription,
            methods=["POST"],
            operation_id="start_webhook_subscription",
            response_model=WebhookSubscriptionResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )
        self.router.add_api_route(
            "/subscriptions/{subscription_id}/stop",
            self.stop_subscription,
            methods=["POST"],
            operation_id="stop_webhook_subscription",
            response_model=WebhookSubscriptionResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )

        # --- WEBHOOK DELIVERIES --------------------------------------------- #

        self.router.add_api_route(
            "/deliveries",
            self.create_delivery,
            methods=["POST"],
            operation_id="create_webhook_delivery",
            response_model=WebhookDeliveryResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )
        self.router.add_api_route(
            "/deliveries/{delivery_id}",
            self.fetch_delivery,
            methods=["GET"],
            operation_id="fetch_webhook_delivery",
            response_model=WebhookDeliveryResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )
        self.router.add_api_route(
            "/deliveries/query",
            self.query_deliveries,
            methods=["POST"],
            operation_id="query_webhook_deliveries",
            response_model=WebhookDeliveriesResponse,
            response_model_exclude_none=True,
            status_code=status.HTTP_200_OK,
        )

    # --- WEBHOOK SUBSCRIPTIONS ---------------------------------------------- #

    @intercept_exceptions()
    async def create_subscription(
        self,
        request: Request,
        *,
        body: WebhookSubscriptionCreateRequest,
    ) -> WebhookSubscriptionResponse:
        has_permission = await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(request.state.project_id),
            permission=Permission.EDIT_WEBHOOKS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION  # type: ignore

        try:
            subscription = await self.webhooks_service.create_subscription(
                project_id=UUID(request.state.project_id),
                user_id=UUID(str(request.state.user_id)),
                #
                subscription=body.subscription,
            )
        except WebhookAuthorizationSecretRequiredError as e:
            raise HTTPException(status_code=400, detail=e.message) from e

        await set_cache(
            namespace="webhooks",
            project_id=str(request.state.project_id),
            key=f"subscription:{subscription.id}",
            value=_for_cache(subscription),
            ttl=AGENTA_CACHE_TTL,
        )
        await _clear_subscription_lists(str(request.state.project_id))

        return WebhookSubscriptionResponse(
            count=1 if subscription else 0,
            subscription=subscription,
        )

    @intercept_exceptions()
    async def fetch_subscription(
        self,
        request: Request,
        *,
        subscription_id: UUID,
    ) -> WebhookSubscriptionResponse:
        has_permission = await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(request.state.project_id),
            permission=Permission.VIEW_WEBHOOKS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION  # type: ignore

        cached = await get_cache(
            namespace="webhooks",
            project_id=str(request.state.project_id),
            key=f"subscription:{subscription_id}",
            model=WebhookSubscription,
            is_list=False,
        )

        if cached is not None:
            # An entry cached by an older pod can still hold the signing secret.
            return WebhookSubscriptionResponse(
                count=1, subscription=_without_secret(cached)
            )

        subscription = await self.webhooks_service.fetch_subscription(
            project_id=UUID(request.state.project_id),
            #
            subscription_id=subscription_id,
        )

        if not subscription:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Webhook subscription not found",
            )

        await set_cache(
            namespace="webhooks",
            project_id=str(request.state.project_id),
            key=f"subscription:{subscription_id}",
            value=_for_cache(subscription),
            ttl=AGENTA_CACHE_TTL,
        )

        return WebhookSubscriptionResponse(
            count=1,
            subscription=_without_secret(subscription),
        )

    @intercept_exceptions()
    async def edit_subscription(
        self,
        request: Request,
        *,
        subscription_id: UUID,
        body: WebhookSubscriptionEditRequest,
    ) -> WebhookSubscriptionResponse:
        has_permission = await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(request.state.project_id),
            permission=Permission.EDIT_WEBHOOKS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if str(subscription_id) != str(body.subscription.id):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Path subscription_id does not match body id",
            )

        try:
            subscription = await self.webhooks_service.edit_subscription(
                project_id=UUID(request.state.project_id),
                user_id=UUID(str(request.state.user_id)),
                #
                subscription=body.subscription,
            )
        except WebhookAuthorizationSecretRequiredError as e:
            raise HTTPException(status_code=400, detail=e.message) from e

        if not subscription:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Webhook subscription not found",
            )

        await set_cache(
            namespace="webhooks",
            project_id=str(request.state.project_id),
            key=f"subscription:{subscription.id}",
            value=_for_cache(subscription),
            ttl=AGENTA_CACHE_TTL,
        )
        await _clear_subscription_lists(str(request.state.project_id))

        return WebhookSubscriptionResponse(
            count=1,
            # The value only when this request set it, like on create, and only the
            # request's own value.
            subscription=subscription.model_copy(
                update={"secret": body.subscription.secret}
            ),
        )

    @intercept_exceptions()
    async def delete_subscription(
        self,
        request: Request,
        *,
        subscription_id: UUID,
    ) -> None:
        has_permission = await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(request.state.project_id),
            permission=Permission.EDIT_WEBHOOKS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION  # type: ignore

        deleted = await self.webhooks_service.delete_subscription(
            project_id=UUID(request.state.project_id),
            #
            subscription_id=subscription_id,
        )

        if not deleted:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Webhook subscription not found",
            )

        await invalidate_cache(
            namespace="webhooks",
            project_id=str(request.state.project_id),
            key=f"subscription:{subscription_id}",
        )
        await _clear_subscription_lists(str(request.state.project_id))

    @intercept_exceptions()
    async def query_subscriptions(
        self,
        request: Request,
        *,
        body: WebhookSubscriptionQueryRequest,
    ) -> WebhookSubscriptionsResponse:
        has_permission = await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(request.state.project_id),
            permission=Permission.VIEW_WEBHOOKS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION  # type: ignore

        subscriptions = await self.webhooks_service.query_subscriptions(
            project_id=UUID(request.state.project_id),
            #
            subscription=body.subscription,
            #
            windowing=body.windowing,
        )

        return WebhookSubscriptionsResponse(
            count=len(subscriptions),
            subscriptions=[_without_secret(item) for item in subscriptions],
        )

    async def _set_subscription_active(
        self,
        *,
        request: Request,
        subscription_id: UUID,
        is_active: bool,
    ) -> WebhookSubscriptionResponse:
        has_permission = await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(request.state.project_id),
            permission=Permission.EDIT_WEBHOOKS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION  # type: ignore

        subscription = await self.webhooks_service.set_subscription_active(
            project_id=UUID(request.state.project_id),
            user_id=UUID(str(request.state.user_id)),
            #
            subscription_id=subscription_id,
            is_active=is_active,
        )

        if not subscription:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Webhook subscription not found",
            )

        await set_cache(
            namespace="webhooks",
            project_id=str(request.state.project_id),
            key=f"subscription:{subscription.id}",
            value=_for_cache(subscription),
            ttl=AGENTA_CACHE_TTL,
        )
        await _clear_subscription_lists(str(request.state.project_id))

        return WebhookSubscriptionResponse(
            count=1,
            subscription=_without_secret(subscription),
        )

    @intercept_exceptions()
    async def start_subscription(
        self,
        request: Request,
        *,
        subscription_id: UUID,
    ) -> WebhookSubscriptionResponse:
        return await self._set_subscription_active(
            request=request,
            subscription_id=subscription_id,
            is_active=True,
        )

    @intercept_exceptions()
    async def stop_subscription(
        self,
        request: Request,
        *,
        subscription_id: UUID,
    ) -> WebhookSubscriptionResponse:
        return await self._set_subscription_active(
            request=request,
            subscription_id=subscription_id,
            is_active=False,
        )

    # --- WEBHOOK DELIVERIES ------------------------------------------------- #

    @intercept_exceptions()
    async def create_delivery(
        self,
        request: Request,
        *,
        body: WebhookDeliveryCreateRequest,
    ) -> WebhookDeliveryResponse:
        has_permission = await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(request.state.project_id),
            permission=Permission.EDIT_WEBHOOKS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION  # type: ignore

        delivery = await self.webhooks_service.create_delivery(
            project_id=UUID(request.state.project_id),
            user_id=UUID(str(request.state.user_id)),
            #
            delivery=body.delivery,
        )

        return WebhookDeliveryResponse(
            count=1 if delivery else 0,
            delivery=delivery,
        )

    @intercept_exceptions()
    async def fetch_delivery(
        self,
        request: Request,
        *,
        delivery_id: UUID,
    ) -> WebhookDeliveryResponse:
        has_permission = await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(request.state.project_id),
            permission=Permission.VIEW_WEBHOOKS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION  # type: ignore

        delivery = await self.webhooks_service.fetch_delivery(
            project_id=UUID(request.state.project_id),
            #
            delivery_id=delivery_id,
        )
        if not delivery:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Webhook delivery not found",
            )

        return WebhookDeliveryResponse(
            count=1,
            delivery=delivery,
        )

    @intercept_exceptions()
    async def query_deliveries(
        self,
        request: Request,
        *,
        body: WebhookDeliveryQueryRequest,
    ) -> WebhookDeliveriesResponse:
        has_permission = await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(request.state.project_id),
            permission=Permission.VIEW_WEBHOOKS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION  # type: ignore

        deliveries = await self.webhooks_service.query_deliveries(
            project_id=UUID(request.state.project_id),
            #
            delivery=body.delivery,
            #
            windowing=body.windowing,
        )

        return WebhookDeliveriesResponse(
            count=len(deliveries),
            deliveries=deliveries,
        )

    # --- WEBHOOK TESTS ------------------------------------------------------ #

    async def _test_subscription_impl(
        self,
        *,
        request: Request,
        body: WebhookSubscriptionTestRequest,
    ) -> WebhookDeliveryResponse:
        has_permission = await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(request.state.project_id),
            permission=Permission.EDIT_WEBHOOKS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if (body.subscription_id is None) == (body.subscription is None):
            raise HTTPException(
                status_code=400,
                detail="Provide exactly one of subscription_id or subscription",
            )

        subscription = body.subscription

        if subscription is None:
            assert body.subscription_id is not None
            existing = await self.webhooks_service.fetch_subscription(
                project_id=UUID(request.state.project_id),
                subscription_id=body.subscription_id,
            )

            if not existing:
                raise HTTPException(
                    status_code=404, detail="Webhook subscription not found"
                )

            subscription = WebhookSubscriptionEdit(
                id=existing.id,
                name=existing.name,
                description=existing.description,
                data=existing.data,
                flags=existing.flags,
            )

        assert subscription is not None

        try:
            delivery = await self.webhooks_service.test_subscription(
                project_id=UUID(request.state.project_id),
                user_id=UUID(str(request.state.user_id)),
                subscription=subscription,
            )
        except WebhookAuthorizationSecretRequiredError as e:
            raise HTTPException(status_code=400, detail=e.message) from e
        except WebhookSubscriptionNotFoundError as e:
            raise HTTPException(status_code=404, detail=str(e)) from e
        except WebhookSecretNotReadableError as e:
            raise HTTPException(status_code=503, detail=e.message) from e

        return WebhookDeliveryResponse(
            count=1 if delivery else 0,
            delivery=delivery,
        )

    @intercept_exceptions()
    async def test_subscription(
        self,
        request: Request,
        *,
        body: WebhookSubscriptionTestRequest,
    ) -> WebhookDeliveryResponse:
        return await self._test_subscription_impl(
            request=request,
            body=body,
        )
