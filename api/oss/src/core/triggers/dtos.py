from datetime import datetime
from enum import Enum
from typing import Any, Dict, List, Literal, NamedTuple, Optional, Union
from uuid import UUID

from pydantic import BaseModel, Field, model_validator
from pydantic.json_schema import SkipJsonSchema

from oss.src.core.tools.dtos import AgentError
from oss.src.core.access.dtos import PrincipalRef, RunEnvelope
from oss.src.core.gateway.catalog.dtos import (
    CatalogIntegration,
    CatalogProvider,
)
from oss.src.core.sessions.inputs.dtos import PendingInputKind
from oss.src.core.gateway.connections.dtos import (
    Connection,
    ConnectionCreate,
    ConnectionCreateData,
    ConnectionStatus,
)
from oss.src.core.shared.dtos import (
    Header,
    Identifier,
    Lifecycle,
    Metadata,
    Reference,
    Selector,
    Status,
)


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

# How long a fire waits before each new try, in seconds. Only a fire whose agent provably
# did not start is tried again.
TRIGGER_RETRY_DELAYS = (10, 60, 300)

# The one delivery status that a retry may re-claim (P1-8): a transient failure
# (the runner was unreachable) rather than a permanent one (invalid config,
# unresolvable reference). Shared by the dedup pre-check and the atomic claim so
# they can never disagree on what counts as retryable.
TRIGGER_DELIVERY_RETRYABLE_STATUS_CODE = "500"

# The status message of a retryable delivery while its next try waits.
TRIGGER_DELIVERY_RETRYING_MESSAGE = "retrying"

# The start request may have left and its answer was lost, so the agent may be at work.
# Never retryable: a second claim could start the agent twice.
TRIGGER_DELIVERY_UNCONFIRMED_STATUS_CODE = "504"

# The status of a delivery that a fire claimed and has not completed yet.
TRIGGER_DELIVERY_CLAIMED_STATUS_CODE = "102"

# The prefix of the queue key of the input that a schedule's fire stores in its
# session: `ag:schedule:<event id>`.
SCHEDULE_INPUT_KEY_PREFIX = "ag:schedule:"


# ---------------------------------------------------------------------------
# Trigger Enums
# ---------------------------------------------------------------------------


class TriggerProviderKind(str, Enum):
    COMPOSIO = "composio"


class TriggerAuthScheme(str, Enum):
    OAUTH = "oauth"
    API_KEY = "api_key"


# ---------------------------------------------------------------------------
# Trigger Catalog
#
# The catalog leaf is an **event** (Composio "trigger type"), the analogue of a
# tools **action**. An event carries a ``trigger_config`` JSON Schema, the
# analogue of an action's ``input_parameters``.
# ---------------------------------------------------------------------------


class TriggerCatalogEvent(BaseModel):
    key: str
    #
    name: str
    description: Optional[str] = None
    #
    provider: Optional[str] = None
    integration: Optional[str] = None
    #
    categories: List[str] = Field(default_factory=list)
    logo: Optional[str] = None


class TriggerCatalogEventDetails(TriggerCatalogEvent):
    trigger_config: Optional[Dict[str, Any]] = None
    payload: Optional[Dict[str, Any]] = None


# Providers + integrations are SHARED across tools and triggers — defined once
# in gateway/catalog and inherited here as the triggers-side subclasses.
class TriggerCatalogProvider(CatalogProvider):
    key: TriggerProviderKind


class TriggerCatalogIntegration(CatalogIntegration):
    auth_schemes: Optional[List[TriggerAuthScheme]] = None


class TriggerCatalogIntegrationsPage(BaseModel):
    """A cursor-paginated page of trigger integrations."""

    integrations: List[TriggerCatalogIntegration] = []
    next_cursor: Optional[str] = None
    total: int = 0


class TriggerCatalogEventsPage(BaseModel):
    """A cursor-paginated page of trigger events."""

    events: List[TriggerCatalogEvent] = []
    next_cursor: Optional[str] = None
    total: int = 0


class TriggerCatalogEventsSnapshot(BaseModel):
    """The full provider event catalog, cached for discovery; never crosses the API boundary."""

    events: List[TriggerCatalogEventDetails] = []
    # toolkit slug -> display name
    integration_names: Dict[str, str] = {}


# ---------------------------------------------------------------------------
# Trigger discovery (discover_triggers)
# ---------------------------------------------------------------------------


class TriggerDiscoveryConnectionState(str, Enum):
    READY = "ready"
    NEEDS_AUTH = "needs_auth"
    NEEDS_INPUT = "needs_input"


class DiscoveredTriggerEvent(BaseModel):
    type: Literal["trigger"] = "trigger"
    provider: str = TriggerProviderKind.COMPOSIO.value
    integration: str
    event_key: str
    trigger_config: Optional[Dict[str, Any]] = None
    payload: Optional[Dict[str, Any]] = None
    description: Optional[str] = None
    provider_event: str


class DiscoveredTriggerAlternative(BaseModel):
    integration: str
    event_key: str
    description: Optional[str] = None
    provider_event: str


class TriggerCapabilityConnection(BaseModel):
    state: TriggerDiscoveryConnectionState
    id: Optional[UUID] = None
    slug: Optional[str] = None


class TriggerConnectAffordance(BaseModel):
    endpoint: str = "POST /triggers/connections/"
    body: Dict[str, Any]


class TriggerConnectionRequirement(BaseModel):
    integration: str
    state: TriggerDiscoveryConnectionState
    id: Optional[UUID] = None
    slug: Optional[str] = None
    connect: Optional[TriggerConnectAffordance] = None


class TriggerCapability(BaseModel):
    use_case: str
    integration: Optional[str] = None
    event: Optional[DiscoveredTriggerEvent] = None
    alternatives: List[DiscoveredTriggerAlternative] = Field(default_factory=list)
    connection: Optional[TriggerCapabilityConnection] = None
    note: Optional[str] = None


class TriggerDiscoveryGuidance(BaseModel):
    plan_steps: List[str] = Field(default_factory=list)
    pitfalls: List[str] = Field(default_factory=list)


class TriggerCapabilitiesResult(BaseModel):
    capabilities: List[TriggerCapability] = Field(default_factory=list)
    connections: List[TriggerConnectionRequirement] = Field(default_factory=list)
    guidance: TriggerDiscoveryGuidance = Field(default_factory=TriggerDiscoveryGuidance)
    ready: bool = False
    notes: List[str] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Trigger Connections — shared `gateway_connections` rows, inherited here so the
# triggers router/models never reference the generic gateway DTOs directly.
# ---------------------------------------------------------------------------


class TriggerConnectionStatus(ConnectionStatus):
    pass


class TriggerConnectionCreateData(ConnectionCreateData):
    auth_scheme: Optional[TriggerAuthScheme] = None


class TriggerConnection(Connection):
    provider_key: TriggerProviderKind
    status: Optional[TriggerConnectionStatus] = None


class TriggerConnectionCreate(ConnectionCreate):
    provider_key: TriggerProviderKind
    data: Optional[TriggerConnectionCreateData] = None


# ---------------------------------------------------------------------------
# Context allowlists (mapping; see mapping.md §3)
#
# The inbound analogue of webhooks' EVENT_CONTEXT_FIELDS / SUBSCRIPTION_CONTEXT_FIELDS.
# A subscription's inputs_fields template may only reference these context keys;
# ca_*/secrets/connection internals are never exposed.
# ---------------------------------------------------------------------------

TRIGGER_CONTEXT_FIELDS = {
    "event_id",
    "event_type",
    "timestamp",
    "created_at",
    "attributes",
}

SUBSCRIPTION_CONTEXT_FIELDS = {
    "id",
    "name",
    "tags",
    "meta",
    "created_at",
    "updated_at",
}


# ---------------------------------------------------------------------------
# Trigger Subscriptions
#
# A standing watch on one provider event. Mirrors a webhook subscription
# (subscribe-to-events lifecycle, CRUD) + FK to the shared gateway_connections
# row + a bound workflow reference. The provider-side trigger instance id
# (``ti_*``) is a top-level lookup key (indexed), not config inside ``data``.
# ---------------------------------------------------------------------------


class TriggerSubscriptionFlags(BaseModel):
    # is_active = user play/pause switch; is_valid = provider connection still good
    # (Composio can revoke a connection out from under a subscription).
    is_active: bool = True
    is_valid: bool = True
    # is_test = capture-and-skip mode: no bound-workflow required, events are recorded
    # as test deliveries (full event context) and the workflow is never invoked.
    is_test: bool = False


class TriggerSubscriptionData(BaseModel):
    event_key: str
    #
    trigger_config: Optional[Dict[str, Any]] = None
    #
    # MAPPING — inputs-only template resolved into WorkflowServiceRequest.data.inputs.
    # A bare selector string (e.g. "$") is allowed at top level = whole context.
    inputs_fields: Optional[Union[Dict[str, Any], str]] = None
    # Adds the event data to the agent's message.
    include_event: bool = True
    #
    # DESTINATION — the bound workflow, by reference (the /retrieve shape).
    references: Optional[Dict[str, Reference]] = None
    selector: Optional[Selector] = None


class ProviderTrigger(NamedTuple):
    """A trigger instance at the provider. `account_id` is the connected account it was
    made on, known only for an account in the organization's own provider project."""

    trigger_id: str
    account_id: Optional[str] = None


class TriggerSubscription(Identifier, Lifecycle, Header, Metadata):
    connection_id: UUID
    #
    trigger_id: Optional[str] = None
    # `ProviderTrigger.account_id` of `trigger_id`. Internal: never in an answer.
    provider_account_id: SkipJsonSchema[Optional[str]] = Field(
        default=None, exclude=True
    )
    #
    data: TriggerSubscriptionData
    #
    flags: TriggerSubscriptionFlags = Field(default_factory=TriggerSubscriptionFlags)
    #
    # Server-set, read-only: the principal the subscription runs as, and its direct
    # target agent (NULL for an environment reference).
    principal: Optional[PrincipalRef] = None
    artifact_id: Optional[UUID] = None


class TriggerSubscriptionCreate(Header, Metadata):
    connection_id: UUID
    #
    data: TriggerSubscriptionData
    #
    flags: TriggerSubscriptionFlags = Field(default_factory=TriggerSubscriptionFlags)


class TriggerSubscriptionEdit(Identifier, Header, Metadata):
    connection_id: UUID
    #
    data: TriggerSubscriptionData
    #
    flags: TriggerSubscriptionFlags = Field(default_factory=TriggerSubscriptionFlags)


class TriggerSubscriptionQuery(BaseModel):
    name: Optional[str] = None
    connection_id: Optional[UUID] = None
    event_key: Optional[str] = None


# ---------------------------------------------------------------------------
# Trigger Schedules
#
# A cron-driven analogue to a trigger subscription. Same mapping + bound-workflow
# reference, but fired by our own cron tick (``croniter.match`` on the minute of
# the tick) instead of a Composio event. No connection_id, no trigger_id.
# ---------------------------------------------------------------------------


class TriggerScheduleSubmission(BaseModel):
    project_id: UUID
    schedule_id: UUID
    event_id: str
    event: Dict[str, Any]


class TriggerScheduleFlags(BaseModel):
    # No is_valid: a schedule has no external connection to invalidate.
    is_active: bool = True
    # A schedule that server code created (`TriggersService.create_session_schedule`).
    # The reads of the public routes leave it and its deliveries out, and the public
    # create and edit routes refuse `true`. Like every server-created schedule, it is
    # purged (removed from the table) after its fire.
    is_hidden: bool = False


class TriggerScheduleSetBy(BaseModel):
    """The agent that set a wake-up. `agent_name` is a copy taken at create, so the
    prefix line keeps the name the agent had then. It is None when the agent has no
    stored name, and the prefix line then names no agent."""

    agent_id: Optional[UUID] = None
    agent_name: Optional[str] = None


class TriggerScheduleSessionInput(BaseModel):
    """The input that a schedule with `data.session_id` sends into that session.
    `content` is the turn's invoke request on the session, as `enqueue_session_input`
    takes it. A wake-up's `content` has no `references`: the dispatcher adds them
    from the target session at fire time."""

    kind: PendingInputKind
    content: Dict[str, Any]
    set_by: Optional[TriggerScheduleSetBy] = None

    @model_validator(mode="after")
    def _check_set_by(self) -> "TriggerScheduleSessionInput":
        if (self.set_by is not None) != (self.kind == PendingInputKind.wakeup):
            raise ValueError(
                "A session input has set_by exactly when its kind is wakeup."
            )
        return self


class TriggerScheduleData(BaseModel):
    event_key: str
    #
    # PERIOD — exactly one of `schedule` and `run_at`.
    # `schedule`: a 5-field cron expression (UTC, 1-minute floor); validated via croniter.
    schedule: Optional[str] = None
    # `run_at`: fire once, at the first tick at or after this time. Stored in the column
    # `trigger_schedules.run_at`, not in `data`. Only server code sets it.
    run_at: Optional[datetime] = None
    #
    # WINDOW — minute-aligned UTC bounds; [start_time, end_time), null = unbounded.
    # A schedule with `run_at` has no window.
    start_time: Optional[datetime] = None
    end_time: Optional[datetime] = None
    #
    # MAPPING — inputs-only template resolved into WorkflowServiceRequest.data.inputs.
    # A bare selector string (e.g. "$") is allowed at top level = whole context.
    inputs_fields: Optional[Union[Dict[str, Any], str]] = None
    #
    # DESTINATION — the bound workflow, by reference (the /retrieve shape), or an
    # existing session of the same project (`session_id`), which gets `session_input`.
    # Only server code sets `session_id` and `session_input`.
    references: Optional[Dict[str, Reference]] = None
    selector: Optional[Selector] = None
    session_id: Optional[str] = None
    session_input: Optional[TriggerScheduleSessionInput] = None

    @model_validator(mode="after")
    def _check_period(self) -> "TriggerScheduleData":
        if (self.schedule is None) == (self.run_at is None):
            raise ValueError(
                "A schedule needs exactly one of data.schedule and data.run_at."
            )
        if self.run_at is not None and (
            self.start_time is not None or self.end_time is not None
        ):
            raise ValueError(
                "A schedule with run_at cannot have start_time or end_time."
            )
        return self

    @model_validator(mode="after")
    def _check_destination(self) -> "TriggerScheduleData":
        if (self.session_id is None) != (self.session_input is None):
            raise ValueError(
                "A schedule has data.session_input exactly when it has data.session_id."
            )
        if self.session_id is not None and (
            self.references is not None
            or self.selector is not None
            or self.inputs_fields is not None
        ):
            raise ValueError(
                "A schedule with session_id cannot have references, selector or "
                "inputs_fields."
            )
        return self


class TriggerSchedule(Identifier, Lifecycle, Header, Metadata):
    data: TriggerScheduleData
    #
    flags: TriggerScheduleFlags = Field(default_factory=TriggerScheduleFlags)
    #
    # Server-set, read-only: the principal the schedule runs as, and its direct target
    # agent (NULL for an environment reference).
    principal: Optional[PrincipalRef] = None
    artifact_id: Optional[UUID] = None
    #
    # The stored authority of a schedule that server code created
    # (`trigger_schedules.run_envelope`). Internal: never in a response.
    run_envelope: Optional[RunEnvelope] = Field(default=None, exclude=True)


class TriggerScheduleCreate(Header, Metadata):
    data: TriggerScheduleData
    #
    flags: TriggerScheduleFlags = Field(default_factory=TriggerScheduleFlags)


class TriggerScheduleEdit(Identifier, Header, Metadata):
    data: TriggerScheduleData
    #
    flags: TriggerScheduleFlags = Field(default_factory=TriggerScheduleFlags)


class TriggerScheduleQuery(BaseModel):
    name: Optional[str] = None
    event_key: Optional[str] = None


# ---------------------------------------------------------------------------
# Trigger Deliveries
#
# One audit row per inbound event dispatched to its workflow — the inbound dual
# of webhook_deliveries. ``event_id`` is the I4 dedup key (provider metadata.id),
# unique per subscription.
# ---------------------------------------------------------------------------


class TriggerDeliveryData(BaseModel):
    event_key: Optional[str] = None
    # The session this delivery produced. Minted by the dispatcher rather than read back from the
    # run, so the link survives the detached path (which returns only a run id).
    session_id: Optional[str] = None
    #
    references: Optional[Dict[str, Reference]] = None
    inputs: Optional[Dict[str, Any]] = None
    # The normalized event context block (subscriptions only), for previews.
    event: Optional[Dict[str, Any]] = None
    #
    result: Optional[Dict[str, Any]] = None
    # The failure message (old readers keep reading a string); `error_details` holds
    # the agent-visible envelope of a refused delivery.
    error: Optional[str] = None
    error_details: Optional[AgentError] = None
    #
    # Self-describing test marker: a capture-and-skip delivery from an is_test
    # subscription, so the playground can filter without loading the subscription.
    is_test: Optional[bool] = None


class TriggerDelivery(Identifier, Lifecycle):
    status: Status

    data: Optional[TriggerDeliveryData] = None

    # Exactly one of subscription_id / schedule_id is set (XOR — enforced in DB).
    subscription_id: Optional[UUID] = None
    schedule_id: Optional[UUID] = None
    event_id: str


class TriggerDeliveryCreate(Identifier):
    status: Status

    data: Optional[TriggerDeliveryData] = None

    subscription_id: Optional[UUID] = None
    schedule_id: Optional[UUID] = None
    event_id: str


class TriggerDeliveryQuery(BaseModel):
    status: Optional[Status] = None

    subscription_id: Optional[UUID] = None
    schedule_id: Optional[UUID] = None
    event_id: Optional[str] = None


class TriggerWebhookRegistration(BaseModel):
    """The provider project's delivery webhook: its signing secret and the URL it posts to."""

    secret: str
    webhook_url: Optional[str] = None
