from datetime import datetime, timezone
from typing import Any, Dict, Optional
from uuid import UUID

from oss.src.core.shared.dtos import Status
from oss.src.core.triggers.dtos import (
    TriggerDelivery,
    TriggerDeliveryCreate,
    TriggerDeliveryData,
    TriggerSchedule,
    TriggerScheduleCreate,
    TriggerScheduleData,
    TriggerScheduleEdit,
    TriggerScheduleFlags,
    TriggerScheduleSubmission,
    TriggerSubscription,
    TriggerSubscriptionCreate,
    TriggerSubscriptionData,
    TriggerSubscriptionEdit,
    TriggerSubscriptionFlags,
)

from oss.src.dbs.postgres.access.mappings import (
    map_envelope_column,
    map_principal_columns,
)
from oss.src.dbs.postgres.triggers.dbes import (
    TriggerDeliveryDBE,
    TriggerScheduleDBE,
    TriggerScheduleSubmissionDBE,
    TriggerSubscriptionDBE,
)


# --- Subscription ----------------------------------------------------------- #


def map_subscription_dto_to_dbe_create(
    *,
    project_id: UUID,
    user_id: UUID,
    #
    subscription: TriggerSubscriptionCreate,
    #
    trigger_id: str,
    provider_account_id: Optional[str] = None,
) -> TriggerSubscriptionDBE:
    return TriggerSubscriptionDBE(
        project_id=project_id,
        #
        created_by_id=user_id,
        #
        connection_id=subscription.connection_id,
        trigger_id=trigger_id,
        #
        name=subscription.name,
        description=subscription.description,
        tags=subscription.tags,
        meta=subscription_meta_column(
            subscription.meta, provider_account_id=provider_account_id
        ),
        #
        flags=subscription.flags.model_dump(),
        #
        data=subscription.data.model_dump(mode="json", exclude_none=True),
    )


# The key of the `meta` column that holds the provider account of the stored trigger. It
# is written only together with a trigger id and never leaves the storage layer in `meta`,
# which a workflow can read.
_PROVIDER_ACCOUNT_KEY = "provider_account_id"


def subscription_meta_column(
    meta: Optional[Dict[str, Any]], *, provider_account_id: Optional[str]
) -> Optional[Dict[str, Any]]:
    """`meta` as stored. An account that a client sent in `meta` is never kept."""
    if provider_account_id is None and _PROVIDER_ACCOUNT_KEY not in (meta or {}):
        return meta
    rest = {k: v for k, v in (meta or {}).items() if k != _PROVIDER_ACCOUNT_KEY}
    if provider_account_id is not None:
        rest[_PROVIDER_ACCOUNT_KEY] = provider_account_id
    return rest


def stored_provider_account_id(
    subscription_dbe: TriggerSubscriptionDBE,
) -> Optional[str]:
    # A row from before this key existed can hold any value a client sent under it.
    value = (subscription_dbe.meta or {}).get(_PROVIDER_ACCOUNT_KEY)
    return value if isinstance(value, str) else None


def map_subscription_dbe_to_dto(
    *,
    subscription_dbe: TriggerSubscriptionDBE,
) -> TriggerSubscription:
    return TriggerSubscription(
        id=subscription_dbe.id,
        #
        created_at=subscription_dbe.created_at,
        updated_at=subscription_dbe.updated_at,
        deleted_at=subscription_dbe.deleted_at,
        created_by_id=subscription_dbe.created_by_id,
        updated_by_id=subscription_dbe.updated_by_id,
        deleted_by_id=subscription_dbe.deleted_by_id,
        #
        connection_id=subscription_dbe.connection_id,
        trigger_id=subscription_dbe.trigger_id,
        provider_account_id=stored_provider_account_id(subscription_dbe),
        #
        name=subscription_dbe.name,
        description=subscription_dbe.description,
        #
        tags=subscription_dbe.tags,
        meta=subscription_meta_column(subscription_dbe.meta, provider_account_id=None),
        #
        data=TriggerSubscriptionData.model_validate(subscription_dbe.data),
        #
        flags=TriggerSubscriptionFlags(**(subscription_dbe.flags or {})),
        #
        principal=map_principal_columns(
            kind=subscription_dbe.principal_kind, id=subscription_dbe.principal_id
        ),
        artifact_id=subscription_dbe.artifact_id,
    )


def map_subscription_dto_to_dbe_edit(
    *,
    subscription_dbe: TriggerSubscriptionDBE,
    #
    user_id: UUID,
    #
    subscription: TriggerSubscriptionEdit,
) -> None:
    subscription_dbe.updated_at = datetime.now(timezone.utc)
    subscription_dbe.updated_by_id = user_id

    subscription_dbe.connection_id = subscription.connection_id

    subscription_dbe.name = subscription.name
    subscription_dbe.description = subscription.description

    subscription_dbe.tags = subscription.tags
    subscription_dbe.meta = subscription_meta_column(
        subscription.meta,
        provider_account_id=stored_provider_account_id(subscription_dbe),
    )

    subscription_dbe.data = subscription.data.model_dump(mode="json", exclude_none=True)

    subscription_dbe.flags = subscription.flags.model_dump()


# --- Schedule --------------------------------------------------------------- #


def map_schedule_dto_to_dbe_create(
    *,
    project_id: UUID,
    user_id: UUID,
    #
    schedule: TriggerScheduleCreate,
) -> TriggerScheduleDBE:
    return TriggerScheduleDBE(
        project_id=project_id,
        #
        created_by_id=user_id,
        #
        name=schedule.name,
        description=schedule.description,
        tags=schedule.tags,
        meta=schedule.meta,
        #
        flags=schedule.flags.model_dump(),
        #
        data=schedule.data.model_dump(
            mode="json", exclude_none=True, exclude={"run_at"}
        ),
        run_at=schedule.data.run_at,
    )


def map_schedule_dbe_to_dto(
    *,
    schedule_dbe: TriggerScheduleDBE,
) -> TriggerSchedule:
    return TriggerSchedule(
        id=schedule_dbe.id,
        #
        created_at=schedule_dbe.created_at,
        updated_at=schedule_dbe.updated_at,
        deleted_at=schedule_dbe.deleted_at,
        created_by_id=schedule_dbe.created_by_id,
        updated_by_id=schedule_dbe.updated_by_id,
        deleted_by_id=schedule_dbe.deleted_by_id,
        #
        name=schedule_dbe.name,
        description=schedule_dbe.description,
        #
        tags=schedule_dbe.tags,
        meta=schedule_dbe.meta,
        #
        data=TriggerScheduleData.model_validate(
            {**(schedule_dbe.data or {}), "run_at": schedule_dbe.run_at}
        ),
        #
        flags=TriggerScheduleFlags(**(schedule_dbe.flags or {})),
        #
        principal=map_principal_columns(
            kind=schedule_dbe.principal_kind, id=schedule_dbe.principal_id
        ),
        artifact_id=schedule_dbe.artifact_id,
        run_envelope=map_envelope_column(data=schedule_dbe.run_envelope),
    )


def map_schedule_dto_to_dbe_edit(
    *,
    schedule_dbe: TriggerScheduleDBE,
    #
    user_id: UUID,
    #
    schedule: TriggerScheduleEdit,
) -> None:
    schedule_dbe.updated_by_id = user_id

    schedule_dbe.name = schedule.name
    schedule_dbe.description = schedule.description

    schedule_dbe.tags = schedule.tags
    schedule_dbe.meta = schedule.meta

    schedule_dbe.data = schedule.data.model_dump(
        mode="json", exclude_none=True, exclude={"run_at"}
    )
    schedule_dbe.run_at = schedule.data.run_at

    schedule_dbe.flags = schedule.flags.model_dump()


# --- Delivery --------------------------------------------------------------- #


def map_delivery_dto_to_dbe_create(
    *,
    project_id: UUID,
    user_id: UUID | None,
    #
    delivery: TriggerDeliveryCreate,
) -> TriggerDeliveryDBE:
    dbe_kwargs = dict(
        project_id=project_id,
        #
        created_by_id=user_id,
        #
        status=delivery.status.model_dump(mode="json", exclude_none=True)
        if delivery.status
        else None,
        #
        data=delivery.data.model_dump(mode="json", exclude_none=True)
        if delivery.data
        else None,
        #
        subscription_id=delivery.subscription_id,
        schedule_id=delivery.schedule_id,
        #
        event_id=delivery.event_id,
    )
    if delivery.id is not None:
        dbe_kwargs["id"] = delivery.id

    return TriggerDeliveryDBE(**dbe_kwargs)


def map_delivery_dbe_to_dto(
    *,
    delivery_dbe: TriggerDeliveryDBE,
) -> TriggerDelivery:
    return TriggerDelivery(
        id=delivery_dbe.id,
        #
        created_at=delivery_dbe.created_at,
        updated_at=delivery_dbe.updated_at,
        deleted_at=delivery_dbe.deleted_at,
        created_by_id=delivery_dbe.created_by_id,
        updated_by_id=delivery_dbe.updated_by_id,
        deleted_by_id=delivery_dbe.deleted_by_id,
        #
        status=Status.model_validate(delivery_dbe.status)
        if delivery_dbe.status
        else Status(),
        #
        data=TriggerDeliveryData.model_validate(delivery_dbe.data)
        if delivery_dbe.data
        else None,
        #
        subscription_id=delivery_dbe.subscription_id,
        schedule_id=delivery_dbe.schedule_id,
        #
        event_id=delivery_dbe.event_id,
    )


# --- Schedule submission ---------------------------------------------------- #


def map_schedule_submission_dbe_to_dto(
    *,
    submission_dbe: TriggerScheduleSubmissionDBE,
) -> TriggerScheduleSubmission:
    return TriggerScheduleSubmission(
        project_id=submission_dbe.project_id,
        schedule_id=submission_dbe.schedule_id,
        event_id=submission_dbe.event_id,
        event=submission_dbe.event,
    )
