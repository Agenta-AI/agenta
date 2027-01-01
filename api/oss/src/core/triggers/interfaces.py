from abc import ABC, abstractmethod
from datetime import datetime
from typing import Any, Dict, List, Optional, Protocol, Tuple
from uuid import UUID

from oss.src.core.access.dtos import PrincipalRef, RunEnvelope
from oss.src.core.gateway.scope import ProviderScope
from oss.src.core.shared.dtos import Status, Windowing
from oss.src.core.triggers.dtos import (
    TriggerCatalogEventDetails,
    TriggerCatalogEventsPage,
    TriggerCatalogProvider,
    TriggerDelivery,
    TriggerDeliveryCreate,
    TriggerDeliveryData,
    TriggerDeliveryQuery,
    TriggerSchedule,
    TriggerScheduleSubmission,
    TriggerScheduleCreate,
    TriggerScheduleEdit,
    TriggerScheduleQuery,
    TriggerSubscription,
    TriggerSubscriptionCreate,
    TriggerSubscriptionEdit,
    TriggerSubscriptionQuery,
    TriggerWebhookRegistration,
)


# An edit that does not touch the references keeps the stored target agent.
KEEP_ARTIFACT_ID = object()


class TriggersGatewayInterface(ABC):
    """Port for external trigger providers (Composio, ...).

    The catalog reads (``list_events``/``get_event``) back the events catalog;
    the subscription verbs build/manage the provider-side trigger instance
    (``ti_*``) stored on a local subscription row.
    """

    @abstractmethod
    async def list_providers(self) -> List[TriggerCatalogProvider]: ...

    @abstractmethod
    async def list_events(
        self,
        *,
        integration_key: str,
        query: Optional[str] = None,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
    ) -> TriggerCatalogEventsPage: ...

    @abstractmethod
    async def get_event(
        self,
        *,
        integration_key: str,
        event_key: str,
    ) -> Optional[TriggerCatalogEventDetails]:
        """Return one event's detail, carrying its trigger_config JSON Schema."""
        ...

    @abstractmethod
    async def create_subscription(
        self,
        *,
        project_id: UUID,
        event_key: str,
        connected_account_id: str,
        trigger_config: Dict[str, Any],
        scope: ProviderScope,
        provider_account_id: Optional[str] = None,
    ) -> str:
        """Create the provider-side trigger instance; returns its id (``ti_*``)."""
        ...

    @abstractmethod
    async def set_subscription_status(
        self,
        *,
        trigger_id: str,
        enabled: bool,
        scope: ProviderScope,
    ) -> None:
        """Enable or disable the provider-side trigger instance."""
        ...

    @abstractmethod
    async def delete_subscription(
        self,
        *,
        trigger_id: str,
        scope: ProviderScope,
    ) -> None:
        """Permanently delete the provider-side trigger instance."""
        ...

    @abstractmethod
    async def ensure_webhook_subscription(
        self, *, webhook_url: str, scope: Optional[ProviderScope]
    ) -> TriggerWebhookRegistration:
        """Idempotently ensure the project-level delivery webhook; return its registration.

        Without `scope`, the deployment's shared provider project."""
        ...


class ScheduleEnqueuerInterface(Protocol):
    async def enqueue(self, *, submission: TriggerScheduleSubmission) -> None:
        """Return when the queue accepts the event. An error may mean a lost acknowledgment."""
        ...


class TriggersDAOInterface(ABC):
    """Persistence contract for the triggers domain (subscriptions + deliveries)."""

    @abstractmethod
    async def store_schedule_submission(
        self, *, submission: TriggerScheduleSubmission
    ) -> bool:
        """Commit before enqueue. False means a pending submission already owns this event."""
        ...

    @abstractmethod
    async def fetch_schedule_submissions(
        self, *, limit: int, project_id: Optional[UUID] = None
    ) -> List[TriggerScheduleSubmission]:
        """Read oldest first across projects, or restrict to one project for isolation."""
        ...

    @abstractmethod
    async def defer_schedule_submission(
        self, *, submission: TriggerScheduleSubmission
    ) -> None:
        """Move a failed enqueue behind the other pending events."""
        ...

    @abstractmethod
    async def delete_schedule_submission(
        self, *, project_id: UUID, schedule_id: UUID, event_id: str
    ) -> None: ...

    # --- subscriptions ------------------------------------------------------ #

    @abstractmethod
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
    ) -> TriggerSubscription: ...

    @abstractmethod
    async def fetch_subscription(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> Optional[TriggerSubscription]: ...

    @abstractmethod
    async def fetch_subscription_including_deleted(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> Optional[TriggerSubscription]:
        """Retrieve an exact subscription for authenticated historical display."""
        ...

    @abstractmethod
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
        """With a `principal`, the edit also writes it as the executing principal. A
        `trigger_id` is stored with the account it was made on (`provider_account_id`);
        without one, both stay. `unless_stopped_since` is the row as the caller read it:
        an edit that leaves the subscription active is not written over a stop that came
        after that read, and `SubscriptionBusyError` is raised."""
        ...

    @abstractmethod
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
        """Store a new provider trigger id and nothing else, only while the connection,
        data, flags and trigger id are still as `expected`. False when one changed or
        the row is gone."""
        ...

    @abstractmethod
    async def delete_subscription(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription_id: UUID,
    ) -> bool: ...

    @abstractmethod
    async def purge_subscription(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> bool:
        """Physically remove a subscription and its deliveries."""
        ...

    @abstractmethod
    async def mark_subscription_needs_provider_cleanup(
        self,
        *,
        project_id: UUID,
        subscription_id: UUID,
    ) -> None:
        """Best-effort marker for reconciliation: local state (soft-delete /
        is_active=false) already committed, but the matching provider cleanup
        call failed. Not scoped to `deleted_at IS NULL` — the caller may be
        marking a row it just soft-deleted."""
        ...

    @abstractmethod
    async def query_subscriptions(
        self,
        *,
        project_id: UUID,
        #
        subscription: Optional[TriggerSubscriptionQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[TriggerSubscription]: ...

    @abstractmethod
    async def fetch_subscription_by_trigger_id(
        self,
        *,
        project_id: UUID,
        trigger_id: str,
    ) -> Optional[TriggerSubscription]:
        """Fetch the live (non-deleted) subscription owning ``trigger_id`` in this project."""
        ...

    @abstractmethod
    async def fetch_connection_data(
        self, *, project_id: UUID, connection_id: UUID
    ) -> Optional[Dict[str, Any]]:
        """The data of a subscription's connection ({} when it has none), or None when
        the row is gone."""
        ...

    @abstractmethod
    async def get_project_and_subscription_by_trigger_id(
        self,
        *,
        trigger_id: str,
    ) -> Optional[Tuple[UUID, TriggerSubscription]]:
        """Resolve a ``ti_*`` to its (project_id, subscription).

        Deliberately cross-project: an inbound Composio event carries only the
        provider ``ti_*`` and no tenant scope, so this lookup *recovers* the
        project from the project-scoped partial-unique ``trigger_id`` column. Returns
        no match when multiple live projects share the id, rather than selecting a
        tenant. The only sanctioned unscoped DAO read — every other read/write takes
        ``project_id``.
        """
        ...

    # --- deliveries --------------------------------------------------------- #

    @abstractmethod
    async def write_delivery(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        delivery: TriggerDeliveryCreate,
    ) -> TriggerDelivery:
        """Upsert a delivery row (idempotent on event_id)."""
        ...

    async def refuse_delivery(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        delivery: TriggerDeliveryCreate,
        reason: str,
    ) -> Optional[TriggerDelivery]:
        """Record a refused delivery and pause its trigger in one transaction; the dedup
        key keeps a repeated event from writing twice. No session, no provider sync."""
        raise NotImplementedError

    async def pause_trigger(
        self,
        *,
        project_id: UUID,
        schedule_id: Optional[UUID] = None,
        subscription_id: Optional[UUID] = None,
        reason: str,
    ) -> None:
        """`flags.is_active = false` and `meta.paused_reason = reason`."""
        raise NotImplementedError

    async def pause_triggers_for_artifact(
        self,
        *,
        project_id: UUID,
        artifact_id: UUID,
        reason: str,
    ) -> int:
        """Pause the live triggers whose direct target is this agent."""
        raise NotImplementedError

    @abstractmethod
    async def write_subscription_delivery_if_live(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        delivery: TriggerDeliveryCreate,
    ) -> Optional[TriggerDelivery]:
        """Upsert only while the subscription parent remains live and active."""
        ...

    @abstractmethod
    async def update_delivery(
        self,
        *,
        project_id: UUID,
        delivery_id: UUID,
        #
        status: Status,
        data: Optional[TriggerDeliveryData] = None,
    ) -> Optional[TriggerDelivery]:
        """Complete a previously claimed delivery row to its terminal status.

        Updates the row in place by id and merges data so claim-time correlation
        fields survive terminal result or error writes.
        """
        ...

    @abstractmethod
    async def fetch_delivery(
        self,
        *,
        project_id: UUID,
        #
        delivery_id: UUID,
    ) -> Optional[TriggerDelivery]: ...

    @abstractmethod
    async def query_deliveries(
        self,
        *,
        project_id: UUID,
        #
        delivery: Optional[TriggerDeliveryQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[TriggerDelivery]: ...

    @abstractmethod
    async def poll_delivery_after(
        self,
        *,
        project_id: UUID,
        subscription_id: UUID,
        baseline_id: Optional[UUID],
        timeout_seconds: float,
        interval_seconds: float = 1.0,
    ) -> Optional[TriggerDelivery]:
        """Wait (on one held connection) for a delivery newer than baseline_id."""
        ...

    @abstractmethod
    async def dedup_seen(
        self,
        *,
        project_id: UUID,
        subscription_id: UUID,
        event_id: str,
    ) -> bool:
        """True if a delivery for this event_id already exists."""
        ...

    @abstractmethod
    async def dedup_seen_schedule(
        self,
        *,
        project_id: UUID,
        schedule_id: UUID,
        event_id: str,
    ) -> bool:
        """True if a delivery for this (schedule, event_id) already exists."""
        ...

    @abstractmethod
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
        """Fail the event's delivery if it still waits for a next try."""
        ...

    # --- schedules ---------------------------------------------------------- #

    @abstractmethod
    async def create_schedule(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        schedule: TriggerScheduleCreate,
        principal: PrincipalRef,
        artifact_id: Optional[UUID],
    ) -> TriggerSchedule: ...

    @abstractmethod
    async def fetch_schedule(
        self,
        *,
        project_id: UUID,
        #
        schedule_id: UUID,
    ) -> Optional[TriggerSchedule]: ...

    @abstractmethod
    async def fetch_schedule_including_deleted(
        self,
        *,
        project_id: UUID,
        #
        schedule_id: UUID,
    ) -> Optional[TriggerSchedule]:
        """Retrieve an exact schedule for authenticated historical display."""
        ...

    @abstractmethod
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
        """With a `principal`, the edit also writes it as the executing principal."""
        ...

    @abstractmethod
    async def delete_schedule(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        schedule_id: UUID,
    ) -> bool: ...

    @abstractmethod
    async def purge_schedule(
        self,
        *,
        project_id: UUID,
        #
        schedule_id: UUID,
    ) -> bool:
        """Physically remove a schedule and its deliveries."""
        ...

    @abstractmethod
    async def query_schedules(
        self,
        *,
        project_id: UUID,
        #
        schedule: Optional[TriggerScheduleQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[TriggerSchedule]: ...

    @abstractmethod
    async def fetch_active_schedules(
        self,
        *,
        project_id: Optional[UUID] = None,
    ) -> List[TriggerSchedule]: ...

    @abstractmethod
    async def fetch_active_recurring_schedules_with_project(
        self,
        *,
        project_id: Optional[UUID] = None,
    ) -> List[Tuple[UUID, TriggerSchedule]]: ...

    @abstractmethod
    async def fetch_due_one_time_schedules(
        self,
        *,
        due_by: datetime,
        limit: int,
    ) -> List[Tuple[UUID, TriggerSchedule]]: ...

    # Schedules that server code creates and fires into an existing session: hidden
    # ones, removed from the table after the fire, and wake-ups, deleted (soft delete)
    # or paused after the fire.

    @abstractmethod
    async def fetch_schedule_to_fire(
        self,
        *,
        project_id: UUID,
        schedule_id: UUID,
    ) -> Optional[TriggerSchedule]: ...

    @abstractmethod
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
    ) -> Optional[TriggerSchedule]: ...

    @abstractmethod
    async def purge_hidden_schedule(
        self,
        *,
        project_id: UUID,
        schedule_id: UUID,
    ) -> Optional[TriggerSchedule]: ...

    @abstractmethod
    async def purge_stale_hidden_schedules(
        self,
        *,
        first_fired_before: datetime,
        limit: int,
    ) -> List[Tuple[UUID, TriggerSchedule]]: ...

    @abstractmethod
    async def count_scheduled_wakeups(
        self,
        *,
        project_id: UUID,
        session_id: Optional[str] = None,
    ) -> int: ...

    @abstractmethod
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
    ) -> None: ...

    @abstractmethod
    async def complete_delivered_stale_wakeups(
        self,
        *,
        first_fired_before: datetime,
        limit: int,
    ) -> List[Tuple[UUID, TriggerSchedule]]: ...

    @abstractmethod
    async def pause_stale_wakeup_schedules(
        self,
        *,
        first_fired_before: datetime,
        limit: int,
        error: str,
    ) -> List[Tuple[UUID, TriggerSchedule]]: ...

    @abstractmethod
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
    ) -> bool: ...
