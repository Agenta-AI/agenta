import json
from datetime import datetime, timezone
from typing import Callable, List, Optional
from uuid import UUID

from sqlalchemy import and_, delete, exists, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from oss.src.core.secrets.context import set_crypt_key
from oss.src.core.secrets.dtos import SecretOwner
from oss.src.core.secrets.enums import SecretKind, SecretOwnerKind
from oss.src.core.secrets.types import (
    MasterKeyRefused,
    MasterKeyUnavailable,
    SecretDoesNotOpen,
    SecretStorageError,
)
from oss.src.core.shared.dtos import Windowing
from oss.src.core.webhooks.types import (
    WebhookSubscription,
    WebhookSubscriptionCreate,
    WebhookSubscriptionEdit,
    WebhookSubscriptionQuery,
    WebhookDelivery,
    WebhookDeliveryCreate,
    WebhookDeliveryQuery,
)
from oss.src.core.webhooks.exceptions import (
    WebhookSecretNotReadableError,
    WebhookSubscriptionNotFoundError,
)
from oss.src.core.webhooks.interfaces import WebhooksDAOInterface

from oss.src.dbs.postgres.secrets.dao import ROW_ORGANIZATION_ID, SecretsDAO
from oss.src.dbs.postgres.secrets.dbes import SecretDataKeyDBE, SecretsDBE
from oss.src.dbs.postgres.shared.engine import (
    TransactionsEngine,
    get_transactions_engine,
)
from oss.src.dbs.postgres.shared.utils import apply_windowing
from oss.src.dbs.postgres.webhooks.dbes import (
    WebhookSubscriptionDBE,
    WebhookDeliveryDBE,
)
from oss.src.dbs.postgres.webhooks.mappings import (
    map_subscription_dbe_to_dto,
    map_subscription_dto_to_dbe_create,
    map_subscription_dto_to_dbe_edit,
    map_delivery_dbe_to_dto,
    map_delivery_dto_to_dbe_create,
)
from oss.src.utils.env import env
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)


class WebhooksDAO(WebhooksDAOInterface):
    def __init__(self, engine: TransactionsEngine = None):
        if engine is None:
            engine = get_transactions_engine()
        self.engine = engine
        self._secrets_dao = SecretsDAO(engine=engine)

    # --- SUBSCRIPTIONS ------------------------------------------------------ #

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
        subscription_dbe = map_subscription_dto_to_dbe_create(
            project_id=project_id,
            user_id=user_id,
            #
            subscription=subscription,
            #
            secret_id=secret_id,
        )

        async with self.engine.session() as session:
            session.add(subscription_dbe)

            await session.commit()

            await session.refresh(subscription_dbe)

        return map_subscription_dbe_to_dto(
            subscription_dbe=subscription_dbe,
        )

    async def fetch_subscription(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> Optional[WebhookSubscription]:
        async with self.engine.session() as session:
            stmt = select(WebhookSubscriptionDBE).where(
                WebhookSubscriptionDBE.project_id == project_id,
                WebhookSubscriptionDBE.id == subscription_id,
            )

            result = await session.execute(stmt)

            subscription_dbe = result.scalar_one_or_none()

            if not subscription_dbe:
                return None

            return map_subscription_dbe_to_dto(
                subscription_dbe=subscription_dbe,
            )

    async def fetch_subscription_with_secret(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> Optional[WebhookSubscription]:
        async with self.engine.session() as session:
            stmt = (
                select(
                    WebhookSubscriptionDBE,
                    SecretsDBE,
                    SecretDataKeyDBE,
                    ROW_ORGANIZATION_ID,
                )
                .select_from(WebhookSubscriptionDBE)
                .outerjoin(
                    SecretsDBE,
                    and_(
                        SecretsDBE.id == WebhookSubscriptionDBE.secret_id,
                        SecretsDBE.project_id == WebhookSubscriptionDBE.project_id,
                    ),
                )
                .outerjoin(
                    SecretDataKeyDBE, SecretDataKeyDBE.id == SecretsDBE.data_key_id
                )
                .where(
                    WebhookSubscriptionDBE.project_id == project_id,
                    WebhookSubscriptionDBE.id == subscription_id,
                )
            )

            row = (await session.execute(stmt)).one_or_none()

        if row is None:
            return None

        subscription_dbe, secrets_dbe, *data_key = row
        subscription = map_subscription_dbe_to_dto(
            subscription_dbe=subscription_dbe,
        )

        if secrets_dbe is None:
            if subscription.secret_id is not None:
                log.error(
                    "[WEBHOOKS DAO] The secret of a subscription is not in its "
                    f"project project={project_id} subscription={subscription_id}"
                )
            return subscription

        try:
            secret = await self._open_secret(
                secrets_dbe, *data_key, project_id=project_id
            )
        except (MasterKeyUnavailable, SecretStorageError):
            raise WebhookSecretNotReadableError(
                subscription=subscription, temporary=True
            ) from None
        except (SecretDoesNotOpen, MasterKeyRefused):
            raise WebhookSecretNotReadableError(
                subscription=subscription, temporary=False
            ) from None

        return subscription.model_copy(update={"secret": secret})

    async def _open_secret(
        self,
        secrets_dbe: SecretsDBE,
        key_dbe: Optional[SecretDataKeyDBE],
        organization_id: Optional[UUID],
        *,
        project_id: UUID,
    ) -> Optional[str]:
        # The worker reads without the vault service, which sets the key elsewhere.
        with set_crypt_key(crypt_key=env.agenta.crypt_key):
            await self._secrets_dao.open_rows(
                [(secrets_dbe, key_dbe, organization_id)],
                # The project of the caller, not of the row: the value is bound to it.
                owner=SecretOwner(kind=SecretOwnerKind.PROJECT, id=project_id),
            )

        try:
            key = json.loads(secrets_dbe.data)["provider"]["key"]
            if key is not None:
                # Not text, or text that has no UTF-8 form: no delivery could use it.
                key.encode()
        except (ValueError, KeyError, TypeError, AttributeError):
            log.warning("[WEBHOOKS DAO] An opened value is not a webhook secret")
            # `from None`: the error quotes the value.
            raise SecretDoesNotOpen() from None

        return key or None

    async def edit_subscription(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription: WebhookSubscriptionEdit,
        #
        resolve_edit: Callable[
            [WebhookSubscription, WebhookSubscriptionEdit], WebhookSubscriptionEdit
        ],
        secret_id: UUID | None = None,
        session: Optional[AsyncSession] = None,
    ) -> Optional[WebhookSubscription]:
        if session is None:
            # The engine commits its session at the end of the block.
            async with self.engine.session() as own_session:
                return await self.edit_subscription(
                    project_id=project_id,
                    user_id=user_id,
                    subscription=subscription,
                    secret_id=secret_id,
                    resolve_edit=resolve_edit,
                    session=own_session,
                )

        stmt = (
            select(WebhookSubscriptionDBE)
            .where(
                WebhookSubscriptionDBE.id == subscription.id,
                WebhookSubscriptionDBE.project_id == project_id,
            )
            .with_for_update()
        )

        subscription_dbe = (await session.execute(stmt)).scalar_one_or_none()

        if not subscription_dbe:
            return None

        subscription = resolve_edit(
            map_subscription_dbe_to_dto(subscription_dbe=subscription_dbe),
            subscription,
        )

        map_subscription_dto_to_dbe_edit(
            subscription_dbe=subscription_dbe,
            #
            user_id=user_id,
            #
            subscription=subscription,
            #
            secret_id=secret_id,
        )

        await session.flush()
        await session.refresh(subscription_dbe)

        return map_subscription_dbe_to_dto(
            subscription_dbe=subscription_dbe,
        )

    async def set_subscription_active(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription_id: UUID,
        is_active: bool,
    ) -> Optional[WebhookSubscription]:
        """Change only the active flag, on a locked row, so a toggle never writes back an
        address or mode that a concurrent edit replaced."""
        async with self.engine.session() as session:
            stmt = (
                select(WebhookSubscriptionDBE)
                .where(
                    WebhookSubscriptionDBE.id == subscription_id,
                    WebhookSubscriptionDBE.project_id == project_id,
                )
                .with_for_update()
            )

            result = await session.execute(stmt)

            subscription_dbe = result.scalar_one_or_none()

            if not subscription_dbe:
                return None

            subscription_dbe.flags = {
                **(subscription_dbe.flags or {}),
                "is_active": is_active,
            }
            subscription_dbe.updated_by_id = user_id

            await session.commit()

            await session.refresh(subscription_dbe)

            return map_subscription_dbe_to_dto(
                subscription_dbe=subscription_dbe,
            )

    async def delete_subscription(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> bool:
        while True:
            async with self.engine.session() as session:
                found = (
                    await session.execute(
                        select(WebhookSubscriptionDBE.secret_id).where(
                            WebhookSubscriptionDBE.project_id == project_id,
                            WebhookSubscriptionDBE.id == subscription_id,
                        )
                    )
                ).one_or_none()

                if found is None:
                    return False

                secret_id = found.secret_id

                if secret_id is not None:
                    # An edit locks the secret first too, so the two never deadlock.
                    await session.execute(
                        select(SecretsDBE.id)
                        .where(SecretsDBE.id == secret_id)
                        .with_for_update()
                    )

                deleted = await session.execute(
                    delete(WebhookSubscriptionDBE).where(
                        WebhookSubscriptionDBE.project_id == project_id,
                        WebhookSubscriptionDBE.id == subscription_id,
                        WebhookSubscriptionDBE.secret_id.is_not_distinct_from(
                            secret_id
                        ),
                    )
                )

                if deleted.rowcount == 0:
                    # Deleted, or an edit stored another secret, since the read above.
                    continue

                if secret_id is not None:
                    # Without a read of the value, so a secret that does not open goes too.
                    await session.execute(
                        delete(SecretsDBE).where(
                            SecretsDBE.id == secret_id,
                            SecretsDBE.project_id == project_id,
                            SecretsDBE.kind == SecretKind.WEBHOOK_PROVIDER,
                            ~exists().where(
                                WebhookSubscriptionDBE.project_id == project_id,
                                WebhookSubscriptionDBE.secret_id == secret_id,
                            ),
                        )
                    )

                await session.commit()

                return True

    async def query_subscriptions(
        self,
        *,
        project_id: UUID,
        #
        subscription: Optional[WebhookSubscriptionQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[WebhookSubscription]:
        async with self.engine.session() as session:
            stmt = select(WebhookSubscriptionDBE).filter(
                WebhookSubscriptionDBE.project_id == project_id,
            )

            if subscription:
                if subscription.name is not None:
                    stmt = stmt.filter(
                        WebhookSubscriptionDBE.name.ilike(f"%{subscription.name}%"),
                    )

                if subscription.description is not None:
                    stmt = stmt.filter(
                        WebhookSubscriptionDBE.description.ilike(
                            f"%{subscription.description}%"
                        ),
                    )

                if subscription.tags is not None:
                    stmt = stmt.filter(
                        WebhookSubscriptionDBE.tags.contains(subscription.tags),
                    )

                # meta is JSON (not JSONB) — containment (@>) is not supported
                # if subscription.meta is not None:
                #     stmt = stmt.filter(
                #         WebhookSubscriptionDBE.meta.contains(subscription.meta),
                #     )

            if windowing:
                stmt = apply_windowing(
                    stmt=stmt,
                    DBE=WebhookSubscriptionDBE,
                    attribute="id",
                    order="descending",
                    windowing=windowing,
                )

            result = await session.execute(stmt)

            dtos = [
                map_subscription_dbe_to_dto(
                    subscription_dbe=dbe,
                )
                for dbe in result.scalars().all()
            ]

            return dtos

    # --- DELIVERIES --------------------------------------------------------- #

    async def create_delivery(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        delivery: WebhookDeliveryCreate,
    ) -> WebhookDelivery:
        delivery_dbe = map_delivery_dto_to_dbe_create(
            project_id=project_id,
            user_id=user_id,
            #
            delivery=delivery,
        )

        async with self.engine.session() as session:
            values = {
                c.name: getattr(delivery_dbe, c.name)
                for c in WebhookDeliveryDBE.__table__.columns
                if not (
                    c.name in ("id", "created_at", "updated_at", "deleted_at")
                    and getattr(delivery_dbe, c.name) is None
                )
            }

            stmt = insert(WebhookDeliveryDBE).values(**values)
            stmt = stmt.on_conflict_do_update(
                index_elements=["project_id", "subscription_id", "event_id"],
                set_={
                    "status": stmt.excluded.status,
                    "data": stmt.excluded.data,
                    "updated_at": datetime.now(timezone.utc),
                    "updated_by_id": stmt.excluded.created_by_id,
                },
            )
            try:
                await session.execute(stmt)
            except IntegrityError as error:
                if "webhook_deliveries_subscription_id_fkey" not in str(error.orig):
                    raise
                # `from None`: the error quotes the row, which holds the custom headers.
                raise WebhookSubscriptionNotFoundError(
                    subscription_id=str(delivery.subscription_id),
                ) from None
            await session.commit()

            refreshed_stmt = select(WebhookDeliveryDBE).where(
                WebhookDeliveryDBE.project_id == project_id,
                WebhookDeliveryDBE.subscription_id == delivery.subscription_id,
                WebhookDeliveryDBE.event_id == delivery.event_id,
            )
            delivery_dbe = (await session.execute(refreshed_stmt)).scalar_one_or_none()

        if delivery_dbe is None:
            # Deleted with its subscription, since the commit above.
            raise WebhookSubscriptionNotFoundError(
                subscription_id=str(delivery.subscription_id),
            )

        return map_delivery_dbe_to_dto(
            delivery_dbe=delivery_dbe,
        )

    async def fetch_delivery(
        self,
        *,
        project_id: UUID,
        #
        delivery_id: UUID,
    ) -> Optional[WebhookDelivery]:
        async with self.engine.session() as session:
            stmt = select(WebhookDeliveryDBE).where(
                WebhookDeliveryDBE.project_id == project_id,
                WebhookDeliveryDBE.id == delivery_id,
            )

            result = await session.execute(stmt)

            delivery_dbe = result.scalar_one_or_none()

            if not delivery_dbe:
                return None

            return map_delivery_dbe_to_dto(
                delivery_dbe=delivery_dbe,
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
        async with self.engine.session() as session:
            stmt = select(WebhookDeliveryDBE).filter(
                WebhookDeliveryDBE.project_id == project_id,
            )

            if delivery:
                if delivery.status is not None and delivery.status.code is not None:
                    stmt = stmt.filter(
                        WebhookDeliveryDBE.status["code"].astext
                        == str(delivery.status.code),
                    )

                if delivery.subscription_id is not None:
                    stmt = stmt.filter(
                        WebhookDeliveryDBE.subscription_id == delivery.subscription_id,
                    )

                if delivery.event_id is not None:
                    stmt = stmt.filter(
                        WebhookDeliveryDBE.event_id == delivery.event_id,
                    )

            if windowing:
                stmt = apply_windowing(
                    stmt=stmt,
                    DBE=WebhookDeliveryDBE,
                    attribute="created_at",
                    order="descending",
                    windowing=windowing,
                )

            result = await session.execute(stmt)

            dtos = [
                map_delivery_dbe_to_dto(
                    delivery_dbe=dbe,
                )
                for dbe in result.scalars().all()
            ]

            return dtos
