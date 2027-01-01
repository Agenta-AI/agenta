import asyncio
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
from uuid import UUID

from sqlalchemy import (
    Boolean,
    String,
    cast,
    delete,
    func,
    literal,
    select,
    tuple_,
    update,
)
from sqlalchemy.dialects.postgresql import JSON, JSONB, insert
from sqlalchemy.exc import IntegrityError

from oss.src.core.shared.dtos import Status, Windowing
from oss.src.core.shared.exceptions import EntityCreationConflict
from oss.src.core.triggers.dtos import (
    SCHEDULE_INPUT_KEY_PREFIX,
    TRIGGER_DELIVERY_CLAIMED_STATUS_CODE,
    TRIGGER_DELIVERY_RETRYABLE_STATUS_CODE,
    TRIGGER_DELIVERY_RETRYING_MESSAGE,
    TriggerDelivery,
    TriggerDeliveryCreate,
    TriggerDeliveryData,
    TriggerDeliveryQuery,
    TriggerSchedule,
    TriggerScheduleCreate,
    TriggerScheduleEdit,
    TriggerScheduleQuery,
    TriggerScheduleSubmission,
    TriggerSubscription,
    TriggerSubscriptionCreate,
    TriggerSubscriptionEdit,
    TriggerSubscriptionQuery,
)
from oss.src.core.access.dtos import PrincipalRef, RunEnvelope
from oss.src.core.sessions.inputs.dtos import PendingInputKind
from oss.src.core.triggers.exceptions import SubscriptionBusyError
from oss.src.core.triggers.interfaces import KEEP_ARTIFACT_ID, TriggersDAOInterface
from oss.src.utils.logging import get_module_logger

from oss.src.dbs.postgres.access.mappings import map_envelope_to_column
from oss.src.dbs.postgres.gateway.connections.dbes import ConnectionDBE
from oss.src.dbs.postgres.shared.engine import (
    TransactionsEngine,
    get_transactions_engine,
)
from oss.src.dbs.postgres.sessions.inputs.dbes import SessionInputDBE
from oss.src.dbs.postgres.shared.utils import apply_windowing
from oss.src.dbs.postgres.triggers.dbes import (
    TriggerDeliveryDBE,
    TriggerScheduleDBE,
    TriggerScheduleSubmissionDBE,
    TriggerSubscriptionDBE,
)
from oss.src.dbs.postgres.triggers.mappings import (
    map_delivery_dbe_to_dto,
    map_delivery_dto_to_dbe_create,
    map_schedule_dbe_to_dto,
    map_schedule_dto_to_dbe_create,
    map_schedule_dto_to_dbe_edit,
    map_schedule_submission_dbe_to_dto,
    map_subscription_dbe_to_dto,
    map_subscription_dto_to_dbe_create,
    map_subscription_dto_to_dbe_edit,
    subscription_meta_column,
)
from oss.src.dbs.postgres.triggers.upsert_utils import (
    build_trigger_delivery_claim,
    build_trigger_delivery_conflict,
    build_trigger_delivery_values,
)

log = get_module_logger(__name__)


def _map_schedule_rows(
    dbes: List[TriggerScheduleDBE],
) -> List[Tuple[UUID, TriggerSchedule]]:
    schedules: List[Tuple[UUID, TriggerSchedule]] = []
    for dbe in dbes:
        try:
            schedules.append(
                (dbe.project_id, map_schedule_dbe_to_dto(schedule_dbe=dbe))
            )
        except Exception as e:  # pylint: disable=broad-exception-caught
            # One malformed row must not drop every project's active
            # schedules for the tick; skip it and keep the rest.
            # Pydantic's ValidationError.__str__ embeds the offending
            # input_value, so log the exception type only, never {e}.
            log.error(
                "[SCHEDULE] Skipping malformed schedule row",
                schedule_id=str(dbe.id),
                project_id=str(dbe.project_id),
                error_type=type(e).__name__,
            )
    return schedules


def _schedule_is_visible():
    """Not a hidden schedule (`flags.is_hidden`). Every read that a public route uses
    filters on it; the fire path reads through its own functions."""
    return func.coalesce(
        TriggerScheduleDBE.flags["is_hidden"].astext.cast(Boolean), False
    ).is_(False)


def _schedule_is_hidden():
    """A hidden schedule (`flags.is_hidden`)."""
    return TriggerScheduleDBE.flags.contains({"is_hidden": True})


def _schedule_is_wakeup():
    """A wake-up schedule (`data.session_input.kind` is `wakeup`). The Python check is
    `schedule_is_wakeup` in `core/triggers/utils.py`."""
    return (
        TriggerScheduleDBE.data["session_input"]["kind"].astext
        == PendingInputKind.wakeup.value
    )


def _wakeup_fire_stopped_after_store():
    """A delivery that its fire left claimed, whose input the target session's queue
    already holds under `ag:schedule:<event id>`: the fire stored the input and stopped
    before it wrote its outcome, so the wake-up was delivered. Correlated on the
    schedule and the delivery of the enclosing statement."""
    return (
        TriggerDeliveryDBE.status["code"].astext == TRIGGER_DELIVERY_CLAIMED_STATUS_CODE
    ) & (
        select(SessionInputDBE.id)
        .where(
            SessionInputDBE.project_id == TriggerScheduleDBE.project_id,
            SessionInputDBE.session_id == TriggerScheduleDBE.data["session_id"].astext,
            SessionInputDBE.idempotency_key
            == func.concat(SCHEDULE_INPUT_KEY_PREFIX, TriggerDeliveryDBE.event_id),
        )
        # The schedule can sit two levels up (the pause nests it in its own
        # subquery), where the default correlation does not reach.
        .correlate_except(SessionInputDBE)
        .exists()
    )


def _delivery_is_visible():
    """Not a delivery of a hidden schedule."""
    return ~(
        select(TriggerScheduleDBE.id)
        .where(
            TriggerScheduleDBE.project_id == TriggerDeliveryDBE.project_id,
            TriggerScheduleDBE.id == TriggerDeliveryDBE.schedule_id,
            _schedule_is_hidden(),
        )
        .exists()
    )


# `meta.paused_reason` of a wake-up schedule that a failed fire paused.
_WAKEUP_PAUSED_REASON = "wakeup_failed"


def _set_principal(dbe, *, principal: PrincipalRef) -> None:
    dbe.principal_kind = principal.kind.value
    dbe.principal_id = principal.id


def _set_principal_and_target(dbe, *, principal: PrincipalRef, artifact_id) -> None:
    _set_principal(dbe, principal=principal)
    dbe.artifact_id = artifact_id


def _pause_statement(*, TriggerDBE, project_id: UUID, reason: str):
    """`flags.is_active = false`, `meta.paused_reason = reason` (both columns can be
    SQL NULL; `meta` is JSON, `flags` JSONB), tenant-scoped by project."""

    return (
        update(TriggerDBE)
        .where(TriggerDBE.project_id == project_id)
        .values(
            flags=func.coalesce(TriggerDBE.flags, cast({}, JSONB)).op("||")(
                cast({"is_active": False}, JSONB)
            ),
            meta=cast(
                func.coalesce(cast(TriggerDBE.meta, JSONB), cast({}, JSONB)).op("||")(
                    cast({"paused_reason": reason}, JSONB)
                ),
                JSON,
            ),
            updated_at=datetime.now(timezone.utc),
        )
    )


class TriggersDAO(TriggersDAOInterface):
    def __init__(self, engine: TransactionsEngine = None):
        if engine is None:
            engine = get_transactions_engine()
        self.engine = engine

    # --- SUBSCRIPTIONS ------------------------------------------------------ #

    async def create_subscription(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription: TriggerSubscriptionCreate,
        #
        trigger_id: str,
        principal: PrincipalRef,
        artifact_id: Optional[UUID],
        provider_account_id: Optional[str] = None,
    ) -> TriggerSubscription:
        subscription_dbe = map_subscription_dto_to_dbe_create(
            project_id=project_id,
            user_id=user_id,
            #
            subscription=subscription,
            #
            trigger_id=trigger_id,
            provider_account_id=provider_account_id,
        )
        _set_principal_and_target(
            subscription_dbe, principal=principal, artifact_id=artifact_id
        )

        try:
            async with self.engine.session() as session:
                session.add(subscription_dbe)

                await session.commit()

                await session.refresh(subscription_dbe)
        except IntegrityError as e:
            # A live subscription already occupies this provider trigger; the partial-unique
            # index forbids a second active row. Classify by the driver's constraint-name
            # metadata, falling back to the message so a duplicate never slips through to a 500.
            index_name = "ix_trigger_subscriptions_trigger_id"
            orig = getattr(e, "orig", None)
            constraint = getattr(
                getattr(orig, "__cause__", None), "constraint_name", None
            )
            if constraint == index_name or index_name in (
                str(orig) if orig else str(e)
            ):
                winner = await self.fetch_subscription_by_trigger_id(
                    project_id=project_id,
                    trigger_id=trigger_id,
                )
                conflict = {"trigger_id": trigger_id}
                if winner:
                    conflict["subscription_id"] = str(winner.id)
                raise EntityCreationConflict(
                    entity="Trigger subscription",
                    message="A subscription for this connection and event already exists.",
                    conflict=conflict,
                ) from e
            raise

        return map_subscription_dbe_to_dto(
            subscription_dbe=subscription_dbe,
        )

    async def fetch_subscription(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> Optional[TriggerSubscription]:
        async with self.engine.session() as session:
            stmt = select(TriggerSubscriptionDBE).where(
                TriggerSubscriptionDBE.project_id == project_id,
                TriggerSubscriptionDBE.id == subscription_id,
                TriggerSubscriptionDBE.deleted_at.is_(None),
            )

            result = await session.execute(stmt)

            subscription_dbe = result.scalar_one_or_none()

            if not subscription_dbe:
                return None

            return map_subscription_dbe_to_dto(
                subscription_dbe=subscription_dbe,
            )

    async def fetch_subscription_including_deleted(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> Optional[TriggerSubscription]:
        async with self.engine.session() as session:
            stmt = select(TriggerSubscriptionDBE).where(
                TriggerSubscriptionDBE.project_id == project_id,
                TriggerSubscriptionDBE.id == subscription_id,
            )
            subscription_dbe = (await session.execute(stmt)).scalar_one_or_none()
            if subscription_dbe is None:
                return None
            return map_subscription_dbe_to_dto(subscription_dbe=subscription_dbe)

    async def edit_subscription(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription: TriggerSubscriptionEdit,
        #
        artifact_id: Any = KEEP_ARTIFACT_ID,
        trigger_id: Optional[str] = None,
        principal: Optional[PrincipalRef] = None,
        provider_account_id: Optional[str] = None,
        unless_stopped_since: Optional[TriggerSubscription] = None,
    ) -> Optional[TriggerSubscription]:
        async with self.engine.session() as session:
            stmt = (
                select(TriggerSubscriptionDBE)
                .where(
                    TriggerSubscriptionDBE.id == subscription.id,
                    TriggerSubscriptionDBE.project_id == project_id,
                    TriggerSubscriptionDBE.deleted_at.is_(None),
                )
                .with_for_update()
            )

            result = await session.execute(stmt)

            subscription_dbe = result.scalar_one_or_none()

            if not subscription_dbe:
                return None

            read = unless_stopped_since
            if (
                read is not None
                and subscription.flags.is_active
                and not (subscription_dbe.flags or {}).get("is_active", True)
                # Paused already at the read: another stop shows in the time of the write.
                and (
                    read.flags.is_active
                    or read.updated_at != subscription_dbe.updated_at
                )
            ):
                raise SubscriptionBusyError()

            map_subscription_dto_to_dbe_edit(
                subscription_dbe=subscription_dbe,
                #
                user_id=user_id,
                #
                subscription=subscription,
            )
            # An edit route's save makes its caller the executing principal, in
            # this same write; lifecycle writes pass none and keep it.
            if principal is not None:
                _set_principal(subscription_dbe, principal=principal)
            if artifact_id is not KEEP_ARTIFACT_ID:
                subscription_dbe.artifact_id = artifact_id
            if trigger_id is not None:
                subscription_dbe.trigger_id = trigger_id
                subscription_dbe.meta = subscription_meta_column(
                    subscription_dbe.meta, provider_account_id=provider_account_id
                )

            await session.commit()

            await session.refresh(subscription_dbe)

            return map_subscription_dbe_to_dto(
                subscription_dbe=subscription_dbe,
            )

    async def replace_trigger_id(
        self,
        *,
        project_id: UUID,
        #
        expected: TriggerSubscription,
        #
        trigger_id: str,
        provider_account_id: Optional[str] = None,
    ) -> bool:
        async with self.engine.session() as session:
            stmt = (
                select(TriggerSubscriptionDBE)
                .where(
                    TriggerSubscriptionDBE.id == expected.id,
                    TriggerSubscriptionDBE.project_id == project_id,
                    TriggerSubscriptionDBE.deleted_at.is_(None),
                )
                .with_for_update()
            )
            subscription_dbe = (await session.execute(stmt)).scalar_one_or_none()
            if not subscription_dbe:
                return False
            current = map_subscription_dbe_to_dto(subscription_dbe=subscription_dbe)
            if (
                current.connection_id != expected.connection_id
                or current.trigger_id != expected.trigger_id
                or current.data != expected.data
                or current.flags != expected.flags
            ):
                return False
            subscription_dbe.trigger_id = trigger_id
            subscription_dbe.meta = subscription_meta_column(
                subscription_dbe.meta, provider_account_id=provider_account_id
            )
            await session.commit()
            return True

    async def delete_subscription(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription_id: UUID,
    ) -> bool:
        async with self.engine.session() as session:
            now = datetime.now(timezone.utc)
            stmt = (
                update(TriggerSubscriptionDBE)
                .where(
                    TriggerSubscriptionDBE.project_id == project_id,
                    TriggerSubscriptionDBE.id == subscription_id,
                    TriggerSubscriptionDBE.deleted_at.is_(None),
                )
                .values(
                    deleted_at=now,
                    deleted_by_id=user_id,
                    updated_at=now,
                    updated_by_id=user_id,
                )
                .returning(TriggerSubscriptionDBE.id)
            )
            result = await session.execute(stmt)
            await session.commit()
            return result.scalar_one_or_none() is not None

    async def purge_subscription(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> bool:
        async with self.engine.session() as session:
            stmt = delete(TriggerSubscriptionDBE).where(
                TriggerSubscriptionDBE.project_id == project_id,
                TriggerSubscriptionDBE.id == subscription_id,
            )
            result = await session.execute(stmt)
            await session.commit()
            return bool(result.rowcount)

    async def mark_subscription_needs_provider_cleanup(
        self,
        *,
        project_id: UUID,
        subscription_id: UUID,
    ) -> None:
        async with self.engine.session() as session:
            merged_meta = cast(
                func.coalesce(
                    cast(TriggerSubscriptionDBE.meta, JSONB), cast({}, JSONB)
                ).op("||")(cast({"needs_provider_cleanup": True}, JSONB)),
                JSON,
            )
            stmt = (
                update(TriggerSubscriptionDBE)
                .where(
                    TriggerSubscriptionDBE.project_id == project_id,
                    TriggerSubscriptionDBE.id == subscription_id,
                )
                .values(meta=merged_meta)
            )
            await session.execute(stmt)
            await session.commit()

    async def query_subscriptions(
        self,
        *,
        project_id: UUID,
        #
        subscription: Optional[TriggerSubscriptionQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[TriggerSubscription]:
        async with self.engine.session() as session:
            stmt = select(TriggerSubscriptionDBE).filter(
                TriggerSubscriptionDBE.project_id == project_id,
                TriggerSubscriptionDBE.deleted_at.is_(None),
            )

            if subscription:
                if subscription.name is not None:
                    stmt = stmt.filter(
                        TriggerSubscriptionDBE.name.ilike(f"%{subscription.name}%"),
                    )

                if subscription.connection_id is not None:
                    stmt = stmt.filter(
                        TriggerSubscriptionDBE.connection_id
                        == subscription.connection_id,
                    )

                if subscription.event_key is not None:
                    stmt = stmt.filter(
                        TriggerSubscriptionDBE.data["event_key"].astext
                        == subscription.event_key,
                    )

            if windowing:
                stmt = apply_windowing(
                    stmt=stmt,
                    DBE=TriggerSubscriptionDBE,
                    attribute="id",
                    order="descending",
                    windowing=windowing,
                )

            result = await session.execute(stmt)

            return [
                map_subscription_dbe_to_dto(subscription_dbe=dbe)
                for dbe in result.scalars().all()
            ]

    async def fetch_subscription_by_trigger_id(
        self,
        *,
        project_id: UUID,
        trigger_id: str,
    ) -> Optional[TriggerSubscription]:
        async with self.engine.session() as session:
            stmt = (
                select(TriggerSubscriptionDBE)
                .filter(
                    TriggerSubscriptionDBE.project_id == project_id,
                    TriggerSubscriptionDBE.trigger_id == trigger_id,
                    TriggerSubscriptionDBE.deleted_at.is_(None),
                )
                .limit(1)
            )

            result = await session.execute(stmt)

            subscription_dbe = result.scalars().first()

            if not subscription_dbe:
                return None

            return map_subscription_dbe_to_dto(subscription_dbe=subscription_dbe)

    async def fetch_connection_data(
        self, *, project_id: UUID, connection_id: UUID
    ) -> Optional[Dict[str, Any]]:
        async with self.engine.session() as session:
            row = (
                await session.execute(
                    select(ConnectionDBE.data).filter(
                        ConnectionDBE.project_id == project_id,
                        ConnectionDBE.id == connection_id,
                    )
                )
            ).first()
        if row is None:
            return None
        return row.data if isinstance(row.data, dict) else {}

    async def get_project_and_subscription_by_trigger_id(
        self,
        *,
        trigger_id: str,
    ) -> Optional[Tuple[UUID, TriggerSubscription]]:
        # Deliberately unscoped: inbound Composio events carry only the provider
        # trigger_id (ti_*) and no tenant scope, so this recovers project_id from
        # it. Duplicate live ids across projects are ambiguous and fail closed.
        async with self.engine.session() as session:
            stmt = (
                select(TriggerSubscriptionDBE)
                .filter(
                    TriggerSubscriptionDBE.trigger_id == trigger_id,
                    TriggerSubscriptionDBE.deleted_at.is_(None),
                )
                .limit(2)
            )

            result = await session.execute(stmt)
            subscription_dbes = result.scalars().all()
            if len(subscription_dbes) != 1:
                if len(subscription_dbes) > 1:
                    log.warning(
                        "[TRIGGERS] Ambiguous trigger_id across projects — "
                        "failing closed",
                        trigger_id=trigger_id,
                    )
                return None
            subscription_dbe = subscription_dbes[0]

            return (
                subscription_dbe.project_id,
                map_subscription_dbe_to_dto(subscription_dbe=subscription_dbe),
            )

    # --- DELIVERIES --------------------------------------------------------- #

    async def write_delivery(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        delivery: TriggerDeliveryCreate,
    ) -> TriggerDelivery:
        delivery_dbe = map_delivery_dto_to_dbe_create(
            project_id=project_id,
            user_id=user_id,
            #
            delivery=delivery,
        )

        by_schedule = delivery.subscription_id is None
        index_elements, index_where = build_trigger_delivery_conflict(by_schedule)

        async with self.engine.session() as session:
            values = build_trigger_delivery_values(delivery_dbe)

            stmt = insert(TriggerDeliveryDBE).values(**values)
            stmt = stmt.on_conflict_do_update(
                index_elements=index_elements,
                index_where=index_where,
                set_={
                    "status": stmt.excluded.status,
                    "data": stmt.excluded.data,
                    "updated_at": datetime.now(timezone.utc),
                    "updated_by_id": stmt.excluded.created_by_id,
                },
            )
            await session.execute(stmt)
            await session.commit()

            refreshed_stmt = select(TriggerDeliveryDBE).where(
                TriggerDeliveryDBE.project_id == project_id,
                TriggerDeliveryDBE.schedule_id == delivery.schedule_id
                if by_schedule
                else TriggerDeliveryDBE.subscription_id == delivery.subscription_id,
                TriggerDeliveryDBE.event_id == delivery.event_id,
            )
            delivery_dbe = (await session.execute(refreshed_stmt)).scalar_one()

        return map_delivery_dbe_to_dto(
            delivery_dbe=delivery_dbe,
        )

    async def write_subscription_delivery_if_live(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        delivery: TriggerDeliveryCreate,
    ) -> Optional[TriggerDelivery]:
        if delivery.subscription_id is None or delivery.schedule_id is not None:
            return None

        delivery_dbe = map_delivery_dto_to_dbe_create(
            project_id=project_id,
            user_id=user_id,
            delivery=delivery,
        )
        values = build_trigger_delivery_values(delivery_dbe)
        index_elements, index_where = build_trigger_delivery_conflict(by_schedule=False)
        live_subscription = (
            select(TriggerSubscriptionDBE.id)
            .where(
                TriggerSubscriptionDBE.project_id == project_id,
                TriggerSubscriptionDBE.id == delivery.subscription_id,
                TriggerSubscriptionDBE.deleted_at.is_(None),
                # Deliberately `is_active` only, NOT `is_active AND is_valid` like
                # `claim_trigger_delivery`'s real-invocation gate. The dispatcher
                # calls this to record the "subscription is invalid" 409 delivery
                # itself (dispatcher.py's `is_valid` branch), reached precisely
                # when is_valid is False — requiring is_valid here would silently
                # drop that failure explanation instead of recording it.
                TriggerSubscriptionDBE.flags.contains({"is_active": True}),
            )
            .with_for_update()
            .cte("live_trigger_subscription")
        )
        columns = list(values)
        stmt = insert(TriggerDeliveryDBE).from_select(
            columns,
            select(
                *(
                    literal(
                        values[column],
                        type_=TriggerDeliveryDBE.__table__.c[column].type,
                    )
                    for column in columns
                )
            ).select_from(live_subscription),
        )
        stmt = stmt.on_conflict_do_update(
            index_elements=index_elements,
            index_where=index_where,
            set_={
                "status": stmt.excluded.status,
                # Merge, not replace (P2-4): two redeliveries racing `dedup_seen` can
                # both reach this upsert; a wholesale replace can drop fields the
                # first write set (e.g. `data.session_id`) while the session still
                # points at this delivery. Mirrors `update_delivery`'s merge.
                "data": cast(
                    func.coalesce(
                        cast(TriggerDeliveryDBE.data, JSONB), cast({}, JSONB)
                    ).op("||")(cast(stmt.excluded.data, JSONB)),
                    JSON,
                ),
                "updated_at": datetime.now(timezone.utc),
                "updated_by_id": stmt.excluded.created_by_id,
            },
        ).returning(TriggerDeliveryDBE)

        async with self.engine.session() as session:
            result = await session.execute(stmt)
            delivery_dbe = result.scalar_one_or_none()
            await session.commit()

        if delivery_dbe is None:
            return None
        return map_delivery_dbe_to_dto(delivery_dbe=delivery_dbe)

    async def refuse_delivery(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        delivery: TriggerDeliveryCreate,
        reason: str,
    ) -> Optional[TriggerDelivery]:
        """Record a refused delivery and pause its trigger, in one transaction.

        The delivery takes the existing dedup key only when it is free or its row is
        retryable (a new try of the same event), so a repeated event writes nothing (no
        delivery, no trigger update). The schedule or subscription (tenant-scoped by
        `project_id`) gets `flags.is_active = false` and `meta.paused_reason = reason`.
        No session is created and no provider is synced. `write_subscription_delivery_if_live`
        cannot do this: it needs `is_active = true` and refuses schedules.
        """

        by_schedule = delivery.subscription_id is None
        if by_schedule == (delivery.schedule_id is None):
            raise ValueError("A delivery names exactly one schedule or subscription.")

        delivery_dbe = map_delivery_dto_to_dbe_create(
            project_id=project_id,
            user_id=user_id,
            delivery=delivery,
        )
        values = build_trigger_delivery_values(delivery_dbe)
        index_elements, index_where = build_trigger_delivery_conflict(by_schedule)
        insert_stmt = insert(TriggerDeliveryDBE).values(**values)
        insert_stmt = insert_stmt.on_conflict_do_update(
            index_elements=index_elements,
            index_where=index_where,
            where=TriggerDeliveryDBE.status["code"].astext
            == TRIGGER_DELIVERY_RETRYABLE_STATUS_CODE,
            set_={
                "status": insert_stmt.excluded.status,
                "data": insert_stmt.excluded.data,
                "updated_at": datetime.now(timezone.utc),
            },
        ).returning(TriggerDeliveryDBE)

        TriggerDBE = TriggerScheduleDBE if by_schedule else TriggerSubscriptionDBE
        trigger_id = delivery.schedule_id if by_schedule else delivery.subscription_id

        async with self.engine.session() as session:
            delivery_dbe = (await session.execute(insert_stmt)).scalar_one_or_none()
            # A repeated event lost the dedup race: another refusal already recorded
            # it and paused the trigger. Write nothing, so a resume made since is kept.
            if delivery_dbe is not None:
                await session.execute(
                    _pause_statement(
                        TriggerDBE=TriggerDBE,
                        project_id=project_id,
                        reason=reason,
                    ).where(TriggerDBE.id == trigger_id)
                )
            await session.commit()

        if delivery_dbe is None:
            return None
        return map_delivery_dbe_to_dto(delivery_dbe=delivery_dbe)

    async def pause_trigger(
        self,
        *,
        project_id: UUID,
        schedule_id: Optional[UUID] = None,
        subscription_id: Optional[UUID] = None,
        reason: str,
    ) -> None:
        if (schedule_id is None) == (subscription_id is None):
            raise ValueError("Pause names exactly one schedule or subscription.")
        TriggerDBE = TriggerScheduleDBE if schedule_id else TriggerSubscriptionDBE
        trigger_id = schedule_id or subscription_id
        async with self.engine.session() as session:
            await session.execute(
                _pause_statement(
                    TriggerDBE=TriggerDBE, project_id=project_id, reason=reason
                ).where(TriggerDBE.id == trigger_id)
            )
            await session.commit()

    async def pause_triggers_for_artifact(
        self,
        *,
        project_id: UUID,
        artifact_id: UUID,
        reason: str,
    ) -> int:
        """Pause every live schedule and subscription whose direct target is this
        agent. Environment-bound triggers (artifact_id NULL) are not touched."""

        paused = 0
        async with self.engine.session() as session:
            for TriggerDBE in (TriggerScheduleDBE, TriggerSubscriptionDBE):
                result = await session.execute(
                    _pause_statement(
                        TriggerDBE=TriggerDBE, project_id=project_id, reason=reason
                    )
                    .where(
                        TriggerDBE.artifact_id == artifact_id,
                        TriggerDBE.deleted_at.is_(None),
                        func.coalesce(
                            TriggerDBE.flags["is_active"].astext.cast(Boolean), True
                        ),
                    )
                    .returning(TriggerDBE.id)
                )
                paused += len(result.all())
            await session.commit()
        return paused

    async def update_delivery(
        self,
        *,
        project_id: UUID,
        delivery_id: UUID,
        #
        status: Status,
        data: Optional[TriggerDeliveryData] = None,
    ) -> Optional[TriggerDelivery]:
        async with self.engine.session() as session:
            values = {
                "status": status.model_dump(mode="json", exclude_none=True),
                "updated_at": datetime.now(timezone.utc),
            }
            if data is not None:
                update_data = cast(
                    data.model_dump(mode="json", exclude_none=True), JSONB
                )
                values["data"] = cast(
                    func.coalesce(
                        cast(TriggerDeliveryDBE.data, JSONB), cast({}, JSONB)
                    ).op("||")(update_data),
                    JSON,
                )

            stmt = (
                update(TriggerDeliveryDBE)
                .where(
                    TriggerDeliveryDBE.project_id == project_id,
                    TriggerDeliveryDBE.id == delivery_id,
                )
                .values(**values)
                .returning(TriggerDeliveryDBE)
            )
            result = await session.execute(stmt)
            delivery_dbe = result.scalar_one_or_none()
            await session.commit()

            if delivery_dbe is None:
                return None

        return map_delivery_dbe_to_dto(
            delivery_dbe=delivery_dbe,
        )

    async def fetch_delivery(
        self,
        *,
        project_id: UUID,
        #
        delivery_id: UUID,
    ) -> Optional[TriggerDelivery]:
        async with self.engine.session() as session:
            stmt = select(TriggerDeliveryDBE).where(
                TriggerDeliveryDBE.project_id == project_id,
                TriggerDeliveryDBE.id == delivery_id,
                _delivery_is_visible(),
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
        delivery: Optional[TriggerDeliveryQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[TriggerDelivery]:
        async with self.engine.session() as session:
            stmt = select(TriggerDeliveryDBE).filter(
                TriggerDeliveryDBE.project_id == project_id,
                _delivery_is_visible(),
            )

            if delivery:
                if delivery.status is not None and delivery.status.code is not None:
                    stmt = stmt.filter(
                        TriggerDeliveryDBE.status["code"].astext
                        == str(delivery.status.code),
                    )

                if delivery.subscription_id is not None:
                    stmt = stmt.filter(
                        TriggerDeliveryDBE.subscription_id == delivery.subscription_id,
                    )

                if delivery.schedule_id is not None:
                    stmt = stmt.filter(
                        TriggerDeliveryDBE.schedule_id == delivery.schedule_id,
                    )

                if delivery.event_id is not None:
                    stmt = stmt.filter(
                        TriggerDeliveryDBE.event_id == delivery.event_id,
                    )

            if windowing:
                stmt = apply_windowing(
                    stmt=stmt,
                    DBE=TriggerDeliveryDBE,
                    attribute="created_at",
                    order="descending",
                    windowing=windowing,
                )

            result = await session.execute(stmt)

            return [
                map_delivery_dbe_to_dto(delivery_dbe=dbe)
                for dbe in result.scalars().all()
            ]

    async def poll_delivery_after(
        self,
        *,
        project_id: UUID,
        subscription_id: UUID,
        baseline_id: Optional[UUID],
        timeout_seconds: float,
        interval_seconds: float = 1.0,
    ) -> Optional[TriggerDelivery]:
        stmt = (
            select(TriggerDeliveryDBE)
            .filter(
                TriggerDeliveryDBE.project_id == project_id,
                TriggerDeliveryDBE.subscription_id == subscription_id,
            )
            .order_by(TriggerDeliveryDBE.created_at.desc())
            .limit(1)
        )

        # A fresh checkout per tick. Holding one session across the sleeps kept a
        # pooled connection busy for the whole wait (up to minutes), and a handful of
        # concurrent waits could take every connection in the API pool.
        deadline = asyncio.get_event_loop().time() + timeout_seconds
        while asyncio.get_event_loop().time() < deadline:
            async with self.engine.session() as session:
                result = await session.execute(stmt)
                dbe = result.scalars().first()

            if dbe is not None and dbe.id != baseline_id:
                return map_delivery_dbe_to_dto(delivery_dbe=dbe)

            await asyncio.sleep(interval_seconds)

        return None

    async def dedup_seen(
        self,
        *,
        project_id: UUID,
        subscription_id: UUID,
        event_id: str,
    ) -> bool:
        async with self.engine.session() as session:
            stmt = (
                select(TriggerDeliveryDBE.status)
                .where(
                    TriggerDeliveryDBE.project_id == project_id,
                    TriggerDeliveryDBE.subscription_id == subscription_id,
                    TriggerDeliveryDBE.event_id == event_id,
                )
                .limit(1)
            )

            status = (await session.execute(stmt)).scalar_one_or_none()

        return self._dedup_seen_from_status(
            status=status,
            subscription_id=subscription_id,
            event_id=event_id,
        )

    async def dedup_seen_schedule(
        self,
        *,
        project_id: UUID,
        schedule_id: UUID,
        event_id: str,
    ) -> bool:
        async with self.engine.session() as session:
            stmt = (
                select(TriggerDeliveryDBE.status)
                .where(
                    TriggerDeliveryDBE.project_id == project_id,
                    TriggerDeliveryDBE.schedule_id == schedule_id,
                    TriggerDeliveryDBE.event_id == event_id,
                )
                .limit(1)
            )

            status = (await session.execute(stmt)).scalar_one_or_none()

        return self._dedup_seen_from_status(
            status=status,
            subscription_id=schedule_id,
            event_id=event_id,
        )

    @staticmethod
    def _dedup_seen_from_status(
        *,
        status: Optional[dict],
        subscription_id: UUID,
        event_id: str,
    ) -> bool:
        """No row at all is unambiguously unseen. A row stuck in the one
        retryable terminal state (P1-8) is NOT a duplicate either — the retry
        must reach the atomic claim, the actual authority on whether a
        re-claim wins, instead of short-circuiting here. Every other status
        (claimed, success, or a permanent failure) is a genuine duplicate."""
        if status is None:
            return False
        if (status or {}).get("code") == TRIGGER_DELIVERY_RETRYABLE_STATUS_CODE:
            log.info(
                "[TRIGGERS] Retryable delivery found for (parent=%s, event=%s) "
                "— treating as a retry, not a duplicate",
                subscription_id,
                event_id,
            )
            return False
        return True

    async def close_waiting_delivery(
        self,
        *,
        project_id: UUID,
        event_id: str,
        subscription_id: Optional[UUID] = None,
        schedule_id: Optional[UUID] = None,
        #
        error: str,
    ) -> None:
        if (schedule_id is None) == (subscription_id is None):
            raise ValueError("A delivery names exactly one schedule or subscription.")
        parent = (
            TriggerDeliveryDBE.schedule_id == schedule_id
            if schedule_id
            else TriggerDeliveryDBE.subscription_id == subscription_id
        )
        async with self.engine.session() as session:
            await session.execute(
                update(TriggerDeliveryDBE)
                .where(
                    TriggerDeliveryDBE.project_id == project_id,
                    parent,
                    TriggerDeliveryDBE.event_id == event_id,
                    TriggerDeliveryDBE.status["message"].astext
                    == TRIGGER_DELIVERY_RETRYING_MESSAGE,
                )
                .values(
                    status=Status(
                        code=TRIGGER_DELIVERY_RETRYABLE_STATUS_CODE,
                        message="failed",
                    ).model_dump(mode="json", exclude_none=True),
                    data=cast(
                        func.coalesce(
                            cast(TriggerDeliveryDBE.data, JSONB), cast({}, JSONB)
                        ).op("||")(cast({"error": error}, JSONB)),
                        JSON,
                    ),
                    updated_at=datetime.now(timezone.utc),
                )
            )
            await session.commit()

    # --- SCHEDULES ---------------------------------------------------------- #

    async def create_schedule(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        schedule: TriggerScheduleCreate,
        principal: PrincipalRef,
        artifact_id: Optional[UUID],
    ) -> TriggerSchedule:
        schedule_dbe = map_schedule_dto_to_dbe_create(
            project_id=project_id,
            user_id=user_id,
            #
            schedule=schedule,
        )
        _set_principal_and_target(
            schedule_dbe, principal=principal, artifact_id=artifact_id
        )

        async with self.engine.session() as session:
            session.add(schedule_dbe)

            await session.commit()

            await session.refresh(schedule_dbe)

        return map_schedule_dbe_to_dto(
            schedule_dbe=schedule_dbe,
        )

    async def fetch_schedule(
        self,
        *,
        project_id: UUID,
        #
        schedule_id: UUID,
    ) -> Optional[TriggerSchedule]:
        async with self.engine.session() as session:
            stmt = select(TriggerScheduleDBE).where(
                TriggerScheduleDBE.project_id == project_id,
                TriggerScheduleDBE.id == schedule_id,
                TriggerScheduleDBE.deleted_at.is_(None),
                _schedule_is_visible(),
            )

            result = await session.execute(stmt)

            schedule_dbe = result.scalar_one_or_none()

            if not schedule_dbe:
                return None

            return map_schedule_dbe_to_dto(
                schedule_dbe=schedule_dbe,
            )

    async def fetch_schedule_including_deleted(
        self,
        *,
        project_id: UUID,
        #
        schedule_id: UUID,
    ) -> Optional[TriggerSchedule]:
        async with self.engine.session() as session:
            stmt = select(TriggerScheduleDBE).where(
                TriggerScheduleDBE.project_id == project_id,
                TriggerScheduleDBE.id == schedule_id,
                _schedule_is_visible(),
            )
            schedule_dbe = (await session.execute(stmt)).scalar_one_or_none()
            if schedule_dbe is None:
                return None
            return map_schedule_dbe_to_dto(schedule_dbe=schedule_dbe)

    async def edit_schedule(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        schedule: TriggerScheduleEdit,
        #
        artifact_id: Any = KEEP_ARTIFACT_ID,
        principal: Optional[PrincipalRef] = None,
    ) -> Optional[TriggerSchedule]:
        async with self.engine.session() as session:
            stmt = (
                select(TriggerScheduleDBE)
                .where(
                    TriggerScheduleDBE.id == schedule.id,
                    TriggerScheduleDBE.project_id == project_id,
                    TriggerScheduleDBE.deleted_at.is_(None),
                    _schedule_is_visible(),
                )
                .with_for_update()
            )

            result = await session.execute(stmt)

            schedule_dbe = result.scalar_one_or_none()

            if not schedule_dbe:
                return None

            map_schedule_dto_to_dbe_edit(
                schedule_dbe=schedule_dbe,
                #
                user_id=user_id,
                #
                schedule=schedule,
            )
            # An edit route's save makes its caller the executing principal, in
            # this same write; lifecycle writes pass none and keep it.
            if principal is not None:
                _set_principal(schedule_dbe, principal=principal)
            if artifact_id is not KEEP_ARTIFACT_ID:
                schedule_dbe.artifact_id = artifact_id

            await session.commit()

            await session.refresh(schedule_dbe)

            return map_schedule_dbe_to_dto(
                schedule_dbe=schedule_dbe,
            )

    async def delete_schedule(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        schedule_id: UUID,
    ) -> bool:
        async with self.engine.session() as session:
            now = datetime.now(timezone.utc)
            stmt = (
                update(TriggerScheduleDBE)
                .where(
                    TriggerScheduleDBE.project_id == project_id,
                    TriggerScheduleDBE.id == schedule_id,
                    TriggerScheduleDBE.deleted_at.is_(None),
                    _schedule_is_visible(),
                )
                .values(
                    deleted_at=now,
                    deleted_by_id=user_id,
                    updated_at=now,
                    updated_by_id=user_id,
                )
                .returning(TriggerScheduleDBE.id)
            )
            result = await session.execute(stmt)
            await session.commit()
            return result.scalar_one_or_none() is not None

    async def purge_schedule(
        self,
        *,
        project_id: UUID,
        #
        schedule_id: UUID,
    ) -> bool:
        async with self.engine.session() as session:
            stmt = delete(TriggerScheduleDBE).where(
                TriggerScheduleDBE.project_id == project_id,
                TriggerScheduleDBE.id == schedule_id,
            )
            result = await session.execute(stmt)
            await session.commit()
            return bool(result.rowcount)

    async def query_schedules(
        self,
        *,
        project_id: UUID,
        #
        schedule: Optional[TriggerScheduleQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[TriggerSchedule]:
        async with self.engine.session() as session:
            # Recurring schedules only: a one-time schedule (`run_at` set) is read by id.
            stmt = select(TriggerScheduleDBE).filter(
                TriggerScheduleDBE.project_id == project_id,
                TriggerScheduleDBE.deleted_at.is_(None),
                TriggerScheduleDBE.run_at.is_(None),
                _schedule_is_visible(),
            )

            if schedule:
                if schedule.name is not None:
                    stmt = stmt.filter(
                        TriggerScheduleDBE.name.ilike(f"%{schedule.name}%"),
                    )

                if schedule.event_key is not None:
                    stmt = stmt.filter(
                        TriggerScheduleDBE.data["event_key"].astext
                        == schedule.event_key,
                    )

            if windowing:
                stmt = apply_windowing(
                    stmt=stmt,
                    DBE=TriggerScheduleDBE,
                    attribute="id",
                    order="descending",
                    windowing=windowing,
                )

            result = await session.execute(stmt)

            return [
                map_schedule_dbe_to_dto(schedule_dbe=dbe)
                for dbe in result.scalars().all()
            ]

    async def fetch_active_schedules(
        self,
        *,
        project_id: Optional[UUID] = None,
    ) -> List[TriggerSchedule]:
        async with self.engine.session() as session:
            stmt = select(TriggerScheduleDBE).where(
                TriggerScheduleDBE.flags.contains({"is_active": True}),
                TriggerScheduleDBE.deleted_at.is_(None),
            )

            if project_id is not None:
                stmt = stmt.where(
                    TriggerScheduleDBE.project_id == project_id,
                )

            result = await session.execute(stmt)

            return [
                map_schedule_dbe_to_dto(schedule_dbe=dbe)
                for dbe in result.scalars().all()
            ]

    async def fetch_active_recurring_schedules_with_project(
        self,
        *,
        project_id: Optional[UUID] = None,
    ) -> List[Tuple[UUID, TriggerSchedule]]:
        async with self.engine.session() as session:
            # One-time schedules (`run_at` set) have their own pass.
            stmt = select(TriggerScheduleDBE).where(
                TriggerScheduleDBE.flags.contains({"is_active": True}),
                TriggerScheduleDBE.deleted_at.is_(None),
                TriggerScheduleDBE.run_at.is_(None),
            )

            if project_id is not None:
                stmt = stmt.where(
                    TriggerScheduleDBE.project_id == project_id,
                )

            result = await session.execute(stmt)

            return _map_schedule_rows(result.scalars().all())

    async def fetch_due_one_time_schedules(
        self,
        *,
        due_by: datetime,
        limit: int,
    ) -> List[Tuple[UUID, TriggerSchedule]]:
        """Active one-time schedules with `run_at <= due_by` that have not fired,
        earliest first, at most `limit`. Reads through `ix_trigger_schedules_run_at`.

        "Fired" means a delivery row with the schedule's event id
        `<schedule id>:<run_at in ISO form>` exists and is not retryable, as in
        `_dedup_seen_from_status`: a retryable delivery fires again at a later tick.
        The expression below renders `run_at` as `_ONE_TIME_RUN_AT_FORMAT` in the
        triggers service does (UTC, to the second); the two must stay equal.
        """
        event_id = func.concat(
            cast(TriggerScheduleDBE.id, String),
            ":",
            func.to_char(
                func.timezone("UTC", TriggerScheduleDBE.run_at),
                'YYYY-MM-DD"T"HH24:MI:SS"+00:00"',
            ),
        )
        fired = (
            select(TriggerDeliveryDBE.id)
            .where(
                TriggerDeliveryDBE.project_id == TriggerScheduleDBE.project_id,
                TriggerDeliveryDBE.schedule_id == TriggerScheduleDBE.id,
                TriggerDeliveryDBE.event_id == event_id,
                func.coalesce(TriggerDeliveryDBE.status["code"].astext, "")
                != TRIGGER_DELIVERY_RETRYABLE_STATUS_CODE,
            )
            .exists()
        )

        async with self.engine.session() as session:
            stmt = (
                select(TriggerScheduleDBE)
                .where(
                    TriggerScheduleDBE.run_at.is_not(None),
                    TriggerScheduleDBE.run_at <= due_by,
                    TriggerScheduleDBE.deleted_at.is_(None),
                    TriggerScheduleDBE.flags.contains({"is_active": True}),
                    ~fired,
                )
                .order_by(TriggerScheduleDBE.run_at)
                .limit(limit)
            )

            result = await session.execute(stmt)

            return _map_schedule_rows(result.scalars().all())

    # --- SCHEDULE SUBMISSIONS ------------------------------------------------ #

    async def store_schedule_submission(
        self,
        *,
        submission: TriggerScheduleSubmission,
    ) -> bool:
        async with self.engine.session() as session:
            stmt = (
                insert(TriggerScheduleSubmissionDBE)
                .values(
                    project_id=submission.project_id,
                    schedule_id=submission.schedule_id,
                    event_id=submission.event_id,
                    event=submission.event,
                )
                .on_conflict_do_nothing(
                    index_elements=["project_id", "schedule_id", "event_id"]
                )
                .returning(TriggerScheduleSubmissionDBE.event_id)
            )
            inserted = (await session.execute(stmt)).scalar_one_or_none()
            await session.commit()
            return inserted is not None

    async def take_schedule_submissions(
        self,
        *,
        limit: int,
        project_id: Optional[UUID] = None,
    ) -> List[TriggerScheduleSubmission]:
        async with self.engine.session() as session:
            table = TriggerScheduleSubmissionDBE
            key = (table.project_id, table.schedule_id, table.event_id)
            oldest = select(*key)
            if project_id is not None:
                oldest = oldest.where(table.project_id == project_id)
            oldest = (
                oldest.order_by(table.last_attempted_at)
                .limit(limit)
                .with_for_update(skip_locked=True)
            )
            stmt = (
                update(table)
                .where(tuple_(*key).in_(oldest))
                .values(last_attempted_at=func.current_timestamp())
                .returning(table)
                .execution_options(synchronize_session=False)
            )
            submission_dbes = (await session.execute(stmt)).scalars().all()
            submissions = [
                map_schedule_submission_dbe_to_dto(submission_dbe=submission_dbe)
                for submission_dbe in submission_dbes
            ]
            await session.commit()
            return submissions

    async def delete_schedule_submission(
        self,
        *,
        project_id: UUID,
        schedule_id: UUID,
        event_id: str,
    ) -> None:
        async with self.engine.session() as session:
            await session.execute(
                delete(TriggerScheduleSubmissionDBE).where(
                    TriggerScheduleSubmissionDBE.project_id == project_id,
                    TriggerScheduleSubmissionDBE.schedule_id == schedule_id,
                    TriggerScheduleSubmissionDBE.event_id == event_id,
                )
            )
            await session.commit()

    # --- SCHEDULES THAT SERVER CODE CREATES ---------------------------------- #

    async def fetch_schedule_to_fire(
        self,
        *,
        project_id: UUID,
        schedule_id: UUID,
    ) -> Optional[TriggerSchedule]:
        """The schedule a queued fire names, hidden or not. Only the fire path reads
        through it; the public reads leave hidden schedules out."""
        async with self.engine.session() as session:
            stmt = select(TriggerScheduleDBE).where(
                TriggerScheduleDBE.project_id == project_id,
                TriggerScheduleDBE.id == schedule_id,
                TriggerScheduleDBE.deleted_at.is_(None),
            )
            schedule_dbe = (await session.execute(stmt)).scalar_one_or_none()
            if schedule_dbe is None:
                return None
            return map_schedule_dbe_to_dto(schedule_dbe=schedule_dbe)

    async def create_schedule_if_absent(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        schedule_id: UUID,
        schedule: TriggerScheduleCreate,
        principal: PrincipalRef,
        run_envelope: RunEnvelope,
    ) -> Optional[TriggerSchedule]:
        """Insert a schedule with the given id and flags, or do nothing when a row with
        that id exists. Returns the schedule with that id, the earlier one on a repeat,
        or None when the row is gone again."""
        schedule_dbe = map_schedule_dto_to_dbe_create(
            project_id=project_id,
            user_id=user_id,
            schedule=schedule,
        )
        _set_principal_and_target(schedule_dbe, principal=principal, artifact_id=None)
        values = {
            column.name: getattr(schedule_dbe, column.name)
            for column in TriggerScheduleDBE.__table__.columns
            if getattr(schedule_dbe, column.name) is not None
        }
        values["id"] = schedule_id
        values["run_envelope"] = map_envelope_to_column(envelope=run_envelope)

        insert_stmt = (
            insert(TriggerScheduleDBE)
            .values(**values)
            .on_conflict_do_nothing(index_elements=["project_id", "id"])
        )
        async with self.engine.session() as session:
            await session.execute(insert_stmt)
            await session.commit()
            stmt = select(TriggerScheduleDBE).where(
                TriggerScheduleDBE.project_id == project_id,
                TriggerScheduleDBE.id == schedule_id,
            )
            stored = (await session.execute(stmt)).scalar_one_or_none()
            if stored is None:
                return None
            return map_schedule_dbe_to_dto(schedule_dbe=stored)

    async def purge_hidden_schedule(
        self,
        *,
        project_id: UUID,
        schedule_id: UUID,
    ) -> Optional[TriggerSchedule]:
        """Remove a hidden schedule from the table; its deliveries go with it
        (`ON DELETE CASCADE`). Returns the removed schedule, or None when no hidden
        schedule has this id. Never removes a visible schedule."""
        async with self.engine.session() as session:
            stmt = (
                delete(TriggerScheduleDBE)
                .where(
                    TriggerScheduleDBE.project_id == project_id,
                    TriggerScheduleDBE.id == schedule_id,
                    _schedule_is_hidden(),
                )
                .returning(TriggerScheduleDBE)
            )
            removed = (await session.execute(stmt)).scalar_one_or_none()
            schedule = (
                map_schedule_dbe_to_dto(schedule_dbe=removed)
                if removed is not None
                else None
            )
            await session.commit()
            return schedule

    async def purge_stale_hidden_schedules(
        self,
        *,
        first_fired_before: datetime,
        limit: int,
    ) -> List[Tuple[UUID, TriggerSchedule]]:
        """Remove, in every project, the hidden schedules whose first fire attempt
        (the delivery's `created_at`) is older than `first_fired_before`, with their
        deliveries, at most `limit`. A schedule that never fired has no delivery and
        stays, so a late tick still fires it. Returns each removed schedule with its
        project id."""
        stale = (
            select(TriggerScheduleDBE.project_id, TriggerScheduleDBE.id)
            .where(
                _schedule_is_hidden(),
                select(TriggerDeliveryDBE.id)
                .where(
                    TriggerDeliveryDBE.project_id == TriggerScheduleDBE.project_id,
                    TriggerDeliveryDBE.schedule_id == TriggerScheduleDBE.id,
                    TriggerDeliveryDBE.created_at < first_fired_before,
                )
                .exists(),
            )
            .limit(limit)
            .subquery()
        )
        async with self.engine.session() as session:
            stmt = (
                delete(TriggerScheduleDBE)
                .where(
                    TriggerScheduleDBE.project_id == stale.c.project_id,
                    TriggerScheduleDBE.id == stale.c.id,
                )
                .returning(TriggerScheduleDBE)
            )
            removed = (await session.execute(stmt)).scalars().all()
            schedules = _map_schedule_rows(removed)
            await session.commit()
            return schedules

    async def count_scheduled_wakeups(
        self,
        *,
        project_id: UUID,
        session_id: Optional[str] = None,
    ) -> int:
        """The scheduled wake-ups (active, not deleted) of the project, or of one
        target session."""
        stmt = select(func.count()).where(
            TriggerScheduleDBE.project_id == project_id,
            TriggerScheduleDBE.deleted_at.is_(None),
            TriggerScheduleDBE.flags.contains({"is_active": True}),
            _schedule_is_wakeup(),
        )
        if session_id is not None:
            stmt = stmt.where(
                TriggerScheduleDBE.data["session_id"].astext == session_id
            )
        async with self.engine.session() as session:
            return (await session.execute(stmt)).scalar_one()

    async def complete_wakeup_fire(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        delivery_id: UUID,
        status: Status,
        data: TriggerDeliveryData,
        #
        schedule_id: UUID,
        is_admitted: bool,
    ) -> None:
        """Write a wake-up's delivery outcome and delete (soft delete, as `user_id`)
        the wake-up schedule when the fire was admitted, or pause it when it was not,
        in one transaction: a crash between two commits would leave an active
        schedule that holds a limit slot."""
        now = datetime.now(timezone.utc)
        delivery_stmt = (
            update(TriggerDeliveryDBE)
            .where(
                TriggerDeliveryDBE.project_id == project_id,
                TriggerDeliveryDBE.id == delivery_id,
            )
            .values(
                status=status.model_dump(mode="json", exclude_none=True),
                data=cast(
                    func.coalesce(
                        cast(TriggerDeliveryDBE.data, JSONB), cast({}, JSONB)
                    ).op("||")(
                        cast(data.model_dump(mode="json", exclude_none=True), JSONB)
                    ),
                    JSON,
                ),
                updated_at=now,
            )
        )
        if is_admitted:
            schedule_stmt = update(TriggerScheduleDBE).values(
                deleted_at=now,
                deleted_by_id=user_id,
                updated_at=now,
                updated_by_id=user_id,
            )
        else:
            schedule_stmt = _pause_statement(
                TriggerDBE=TriggerScheduleDBE,
                project_id=project_id,
                reason=_WAKEUP_PAUSED_REASON,
            )
        schedule_stmt = schedule_stmt.where(
            TriggerScheduleDBE.project_id == project_id,
            TriggerScheduleDBE.id == schedule_id,
            TriggerScheduleDBE.deleted_at.is_(None),
            _schedule_is_wakeup(),
        )
        # The schedule row first, then the delivery row: the order of
        # `pause_stale_wakeup_schedules`, so the two never wait on each other.
        async with self.engine.session() as session:
            await session.execute(schedule_stmt)
            await session.execute(delivery_stmt)
            await session.commit()

    async def complete_delivered_stale_wakeups(
        self,
        *,
        first_fired_before: datetime,
        limit: int,
    ) -> List[Tuple[UUID, TriggerSchedule]]:
        """Complete, in every project, the active wake-up schedules whose fire stored
        its input in the target session and then stopped before it wrote its outcome:
        the delivery is still claimed, it was created and last claimed before
        `first_fired_before`, and the session queue holds the input with the key
        `ag:schedule:<event id>`. Each
        delivery reads dispatched, and each schedule is deleted (soft delete, as its
        creator), in one transaction, as `complete_wakeup_fire` does for an admitted
        fire. At most `limit`. Returns each deleted schedule with its project id."""
        delivered = (
            select(
                TriggerScheduleDBE.project_id,
                TriggerScheduleDBE.id,
                TriggerDeliveryDBE.id.label("delivery_id"),
            )
            .join(
                TriggerDeliveryDBE,
                (TriggerDeliveryDBE.project_id == TriggerScheduleDBE.project_id)
                & (TriggerDeliveryDBE.schedule_id == TriggerScheduleDBE.id),
            )
            .where(
                TriggerScheduleDBE.deleted_at.is_(None),
                TriggerScheduleDBE.flags.contains({"is_active": True}),
                _schedule_is_wakeup(),
                # The claim itself is old too: a retry re-claims the row (and sets
                # `updated_at`) while it runs, so a live fire is never completed here.
                func.coalesce(
                    TriggerDeliveryDBE.updated_at, TriggerDeliveryDBE.created_at
                )
                < first_fired_before,
                _wakeup_fire_stopped_after_store(),
            )
            .limit(limit)
        )
        now = datetime.now(timezone.utc)
        completed: List[Tuple[UUID, TriggerSchedule]] = []
        async with self.engine.session() as session:
            rows = (await session.execute(delivered)).all()
            # The schedule row first, then the delivery row: the order of
            # `complete_wakeup_fire`, so the two never wait on each other.
            for project_id, schedule_id, delivery_id in rows:
                live = (
                    await session.execute(
                        select(TriggerScheduleDBE.id)
                        .where(
                            TriggerScheduleDBE.project_id == project_id,
                            TriggerScheduleDBE.id == schedule_id,
                            TriggerScheduleDBE.deleted_at.is_(None),
                        )
                        .with_for_update()
                    )
                ).scalar_one_or_none()
                if live is None:
                    continue
                # Still claimed, and by the same old claim, on the locked rows: a
                # fire that wrote its own outcome, or a retry that re-claimed the
                # row, meanwhile keeps it, and its schedule stays as it left it.
                dispatched = (
                    await session.execute(
                        update(TriggerDeliveryDBE)
                        .where(
                            TriggerDeliveryDBE.project_id == project_id,
                            TriggerDeliveryDBE.id == delivery_id,
                            TriggerDeliveryDBE.status["code"].astext
                            == TRIGGER_DELIVERY_CLAIMED_STATUS_CODE,
                            func.coalesce(
                                TriggerDeliveryDBE.updated_at,
                                TriggerDeliveryDBE.created_at,
                            )
                            < first_fired_before,
                        )
                        .values(
                            status=Status(code="202", message="dispatched").model_dump(
                                mode="json", exclude_none=True
                            ),
                            updated_at=now,
                        )
                        .returning(TriggerDeliveryDBE.id)
                    )
                ).scalar_one_or_none()
                if dispatched is None:
                    continue
                deleted = (
                    await session.execute(
                        update(TriggerScheduleDBE)
                        .where(
                            TriggerScheduleDBE.project_id == project_id,
                            TriggerScheduleDBE.id == schedule_id,
                        )
                        .values(
                            deleted_at=now,
                            deleted_by_id=TriggerScheduleDBE.created_by_id,
                            updated_at=now,
                            updated_by_id=TriggerScheduleDBE.created_by_id,
                        )
                        .returning(TriggerScheduleDBE)
                    )
                ).scalar_one()
                completed.extend(_map_schedule_rows([deleted]))
            await session.commit()
        return completed

    async def pause_stale_wakeup_schedules(
        self,
        *,
        first_fired_before: datetime,
        limit: int,
        error: str,
    ) -> List[Tuple[UUID, TriggerSchedule]]:
        """Pause, in every project, the active wake-up schedules whose first fire
        attempt (the delivery's `created_at`) is older than `first_fired_before`, at
        most `limit`, and write `error` as the final failed status of their delivery,
        in one transaction. A wake-up that never fired has no delivery and stays. A
        wake-up whose fire stored its input and stopped before its outcome was
        delivered: it is left for `complete_delivered_stale_wakeups`, never paused.
        Returns each paused schedule with its project id."""
        stale = (
            select(TriggerScheduleDBE.project_id, TriggerScheduleDBE.id)
            .where(
                TriggerScheduleDBE.deleted_at.is_(None),
                TriggerScheduleDBE.flags.contains({"is_active": True}),
                _schedule_is_wakeup(),
                select(TriggerDeliveryDBE.id)
                .where(
                    TriggerDeliveryDBE.project_id == TriggerScheduleDBE.project_id,
                    TriggerDeliveryDBE.schedule_id == TriggerScheduleDBE.id,
                    TriggerDeliveryDBE.created_at < first_fired_before,
                    ~_wakeup_fire_stopped_after_store(),
                )
                .exists(),
            )
            .limit(limit)
            .subquery()
        )
        pause_stmt = (
            _pause_statement(
                TriggerDBE=TriggerScheduleDBE,
                project_id=stale.c.project_id,
                reason=_WAKEUP_PAUSED_REASON,
            )
            # Checked again on the locked row: a fire that completed meanwhile
            # deleted the schedule, and its delivery must keep its outcome.
            .where(
                TriggerScheduleDBE.id == stale.c.id,
                TriggerScheduleDBE.deleted_at.is_(None),
            )
            .returning(TriggerScheduleDBE)
        )
        async with self.engine.session() as session:
            paused = _map_schedule_rows(
                (await session.execute(pause_stmt)).scalars().all()
            )
            for project_id, schedule in paused:
                await session.execute(
                    update(TriggerDeliveryDBE)
                    .where(
                        TriggerDeliveryDBE.project_id == project_id,
                        TriggerDeliveryDBE.schedule_id == schedule.id,
                    )
                    .values(
                        # The usual failed code; the pause, not the code, stops a
                        # new claim.
                        status=Status(
                            code=TRIGGER_DELIVERY_RETRYABLE_STATUS_CODE,
                            message="failed",
                        ).model_dump(mode="json", exclude_none=True),
                        data=cast(
                            func.coalesce(
                                cast(TriggerDeliveryDBE.data, JSONB), cast({}, JSONB)
                            ).op("||")(cast({"error": error}, JSONB)),
                            JSON,
                        ),
                        updated_at=datetime.now(timezone.utc),
                    )
                )
            await session.commit()
            return paused

    async def claim_schedule_delivery(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        delivery_id: UUID,
        schedule_id: UUID,
        event_id: str,
        data: TriggerDeliveryData,
    ) -> bool:
        """Claim the delivery of one fire of a live, active schedule, and create no
        session (a fire into an existing session). The same claim as
        `claim_trigger_delivery`: an insert on the dedup key that only a retryable
        delivery lets a second attempt take over. True when this call holds it."""
        values = build_trigger_delivery_values(
            {
                "id": delivery_id,
                "project_id": project_id,
                "created_by_id": user_id,
                "subscription_id": None,
                "schedule_id": schedule_id,
                "event_id": event_id,
                "status": Status(
                    code=TRIGGER_DELIVERY_CLAIMED_STATUS_CODE, message="claimed"
                ).model_dump(mode="json", exclude_none=True),
                "data": data.model_dump(mode="json", exclude_none=True),
            }
        )
        live_schedule = (
            select(TriggerScheduleDBE.id)
            .where(
                TriggerScheduleDBE.project_id == project_id,
                TriggerScheduleDBE.id == schedule_id,
                TriggerScheduleDBE.deleted_at.is_(None),
                TriggerScheduleDBE.flags.contains({"is_active": True}),
            )
            .with_for_update()
            .cte("live_trigger_schedule")
        )
        stmt = build_trigger_delivery_claim(
            values, by_schedule=True, live_parent=live_schedule
        ).returning(TriggerDeliveryDBE.id)

        async with self.engine.session() as session:
            claimed = (await session.execute(stmt)).scalar_one_or_none() is not None
            await session.commit()
        return claimed
