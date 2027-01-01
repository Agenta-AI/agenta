import asyncio
import base64
import hashlib
import hmac
from contextlib import asynccontextmanager
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from functools import wraps
from typing import Any, Dict, List, Mapping, Optional, Set, Tuple
from uuid import UUID

from croniter import croniter

from agenta.sdk.decorators.running import WorkflowServiceRequest

from oss.src.core.access.dtos import PrincipalRef, RunContext, RunEnvelope, RunOrigin
from oss.src.core.account_choices.items import run_person_id
from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.principals import stored_work_envelope
from oss.src.core.access.service import get_access_service
from oss.src.core.access.types import AccessDenied, MissingPrincipal
from oss.src.core.gateway.providers.composio.client import (
    ComposioIdentifierError,
    path_segment,
)
from oss.src.core.gateway.providers.composio.errors import composio_log_reason
from oss.src.core.gateway.providers.composio.projects import ComposioProjects
from oss.src.core.gateway.scope import (
    PROVIDER_PROJECT_ID_KEY,
    ProviderScope,
    organization_of,
)
from oss.src.utils.locking import acquire_lock, release_lock
from oss.src.utils.logging import get_module_logger
from oss.src.utils.env import env
from oss.src.utils.caching import get_cache, set_cache
from oss.src.dbs.redis.shared.engine import get_cache_engine

from oss.src.core.gateway.catalog.service import CatalogService
from oss.src.core.gateway.connections.service import ConnectionsService
from oss.src.core.sessions.executions.dtos import SessionExecutionSettlement
from oss.src.core.sessions.executions.interfaces import SessionExecutionsDAOInterface
from oss.src.core.sessions.inputs.dtos import PendingInputKind
from oss.src.core.git.types import RetrieveRefsInconsistent, RetrieveRefsInsufficient
from oss.src.core.triggers.dtos import (
    ProviderTrigger,
    DiscoveredTriggerAlternative,
    DiscoveredTriggerEvent,
    TriggerCapabilitiesResult,
    TriggerCapability,
    TriggerCapabilityConnection,
    TriggerCatalogEvent,
    TriggerCatalogEventDetails,
    TriggerCatalogEventsPage,
    TriggerCatalogEventsSnapshot,
    TriggerCatalogIntegration,
    TriggerCatalogIntegrationsPage,
    TriggerCatalogProvider,
    TriggerProviderKind,
    TriggerConnectAffordance,
    TriggerConnection,
    TriggerConnectionRequirement,
    TriggerConnectionCreate,
    TriggerDiscoveryConnectionState,
    TriggerDiscoveryGuidance,
    TriggerDelivery,
    TriggerDeliveryCreate,
    TriggerDeliveryQuery,
    TriggerSchedule,
    TriggerScheduleSubmission,
    TriggerScheduleCreate,
    TriggerScheduleData,
    TriggerScheduleEdit,
    TriggerScheduleFlags,
    TriggerScheduleQuery,
    TriggerScheduleSessionInput,
    TriggerScheduleSetBy,
    TriggerSubscription,
    TriggerSubscriptionCreate,
    TriggerSubscriptionEdit,
    TriggerSubscriptionQuery,
)
from oss.src.core.triggers.exceptions import (
    AdapterError,
    ConnectionNotFoundError,
    OwnerConfirmationRequired,
    ScheduleNotFoundError,
    SubscriptionBusyError,
    SubscriptionNotFoundError,
    TriggerReferenceInvalid,
    TriggerScheduleInvalid,
    WebhookAddressError,
)
from oss.src.core.triggers.interfaces import (
    ScheduleEnqueuerInterface,
    TriggersDAOInterface,
)
from oss.src.core.triggers.registry import TriggersGatewayRegistry
from oss.src.core.triggers.utils import (
    WebhookSecretResolver,
    needs_owner_confirmation,
    purge_hidden_schedule,
    resolve_trigger_target,
    log_hidden_schedule_purged,
    schedule_is_wakeup,
    with_confirmed_revision,
)
from oss.src.core.shared.dtos import Reference, Windowing
from oss.src.core.shared.exceptions import EntityCreationConflict
from oss.src.core.workflows.dtos import AGENT_REFERENCE_KEYS, ResolvedTarget
from oss.src.core.workflows.service import WorkflowsService


log = get_module_logger(__name__)

_RESTORE_ATTEMPTS = 3
# A change of one subscription makes a few provider calls and one write.
_TURN_LOCK_SECONDS = 300
_TURN_WAIT_SECONDS = 30.0
_TURN_POLL_SECONDS = 0.2


def _takes_turns(method):
    """Run changes of one subscription one after the other, provider calls included, so a
    restore after a reconnect and a person's edit never mix their settings. A stop goes on
    when another change does not end: it must always be possible."""

    @wraps(method)
    async def wrapper(self, *, project_id: UUID, **kwargs):
        subscription = kwargs.get("subscription")
        subscription_id = kwargs.get("subscription_id") or subscription.id
        async with self._subscription_turn(
            project_id=project_id,
            subscription_id=subscription_id,
            always=kwargs.get("is_active") is False,
        ):
            return await method(self, project_id=project_id, **kwargs)

    return wrapper


_ENQUEUE_TIMEOUT_SECONDS = 5.0
# Limit recovery independently of matching. Fresh occurrences use a separate pass.
_MAX_SCHEDULE_RETRIES_PER_REFRESH = 2000
_SCHEDULE_ENQUEUE_CONCURRENCY = 10

# The `run_at` part of a one-time event id, `<schedule id>:<run_at>`: ISO form in UTC
# to the second. `TriggersDAO.fetch_due_one_time_schedules` renders the same text in
# SQL to find fired schedules, so the two formats must stay equal.
_ONE_TIME_RUN_AT_FORMAT = "%Y-%m-%dT%H:%M:%S+00:00"


# Bounds the retries of every one-time schedule that server code creates, from its
# first fire attempt: after it, a hidden schedule is removed with its deliveries (this
# also removes one whose fire enqueued its input but stopped before the delete), and a
# wake-up schedule is paused with a final failed delivery.
_ONE_TIME_SCHEDULE_FIRE_WINDOW = timedelta(hours=1)

WAKEUP_EVENT_KEY = "wakeup"
_WAKEUP_STALE_ERROR = "The wake-up failed for one hour and was paused."


def _schedule_envelope(run_envelope: RunEnvelope, *, schedule_id: UUID) -> RunEnvelope:
    """The stored envelope of a schedule that server code creates: the authority and
    sender of `run_envelope`, origin `schedule` with the schedule id, no approval."""
    return run_envelope.model_copy(
        update={
            "context": RunContext(
                origin=RunOrigin.SCHEDULE, origin_id=str(schedule_id)
            ),
            "approved_by": None,
        }
    )


def _one_time_run_at_text(run_at: datetime) -> str:
    return run_at.astimezone(timezone.utc).strftime(_ONE_TIME_RUN_AT_FORMAT)


# Seconds /subscriptions/test long-polls for a captured event before teardown.
_TEST_TIMEOUT_SECONDS = 300

_CATALOG_CACHE_NAMESPACE = "triggers:catalog"
# Minimum distinct use-case terms a candidate must match before it can be promoted to the
# primary (capabilities[0]) result. Discovery scores the whole catalog, so a single shared
# generic term ("issue", "email") is not strong enough evidence to surface an integration
# as the best match; an exact phrase hit also clears this.
_DISCOVERY_MIN_PRIMARY_TERMS = 2
_DISCOVERY_STOPWORDS = {
    "a",
    "an",
    "and",
    "at",
    "for",
    "from",
    "in",
    "is",
    "me",
    "new",
    "of",
    "on",
    "or",
    "the",
    "to",
    "when",
    "whenever",
    "with",
    # Meta-vocabulary ("slack triggers") and question filler ("what can gmail do")
    # add noise — "what" even substring-matches WHATSAPP, "can" matches CANVAS.
    "anyone",
    "can",
    "could",
    "did",
    "do",
    "does",
    "how",
    "my",
    "should",
    "someone",
    "trigger",
    "triggered",
    "triggers",
    "webhook",
    "webhooks",
    "what",
    "whats",
    "which",
    "who",
}
_TRIGGER_DISCOVERY_NO_MATCH_NOTE = (
    "No trigger event matched this use case. Try a more specific integration name "
    "or browse the trigger catalog for available events."
)
_TRIGGER_DISCOVERY_NO_CONFIDENT_MATCH_NOTE = (
    "No confident match for this use case. The closest catalog events are listed in "
    "alternatives, capped by limit_alternatives (raise it to see more); check each "
    "one's integration and description before using it."
)


def _discovery_terms(value: str) -> List[str]:
    terms: List[str] = []
    token = ""
    for char in (value or "").lower():
        if char.isalnum():
            token += char
            continue
        if len(token) > 1 and token not in _DISCOVERY_STOPWORDS:
            terms.append(token)
        token = ""
    if len(token) > 1 and token not in _DISCOVERY_STOPWORDS:
        terms.append(token)

    seen = set()
    deduped: List[str] = []
    for term in terms:
        if term not in seen:
            seen.add(term)
            deduped.append(term)
    return deduped


def _normalize_words(value: Optional[str]) -> str:
    normalized = "".join(
        char if char.isalnum() else " " for char in (value or "").lower()
    )
    return " ".join(normalized.split())


def _named_integrations(
    *,
    terms: List[str],
    integrations: Dict[str, TriggerCatalogIntegration],
) -> Set[str]:
    """Integration slugs the use case names explicitly: a use case that names a platform
    is hard-constrained to it. Equality (not substring) so "dropbox" does not name "box".
    Accepted risk: toolkits named after ordinary words ("linear", "box") restrict any use
    case that mentions the word for another reason.
    """
    term_set = set(terms)
    # Adjacent-term concatenations so "google calendar" names googlecalendar
    # and "one drive" names one_drive.
    joined = {a + b for a, b in zip(terms, terms[1:])}
    named: Set[str] = set()
    for slug, integration in integrations.items():
        key = "".join(c for c in str(integration.key or "").lower() if c.isalnum())
        name = "".join(c for c in str(integration.name or "").lower() if c.isalnum())
        name_words = set(_normalize_words(integration.name).split())
        if (
            key in term_set
            or name in term_set
            or key in joined
            or name in joined
            or (name_words and name_words <= term_set)
        ):
            named.add(slug)
    return named


def _match_signal(
    *,
    use_case: str,
    event: TriggerCatalogEvent,
    integration: TriggerCatalogIntegration,
) -> Tuple[int, int, bool]:
    """Score a candidate plus the evidence behind it.

    Returns ``(score, matched_terms, exact_phrase)`` where ``matched_terms`` is the count of
    distinct use-case terms that hit anywhere in the candidate and ``exact_phrase`` is whether
    the whole use case appears verbatim. Callers gate the primary match on the evidence, not the
    raw score, since one strongly-weighted term can score as high as two weak ones.
    """
    haystack = " ".join(
        str(part or "")
        for part in (
            event.key,
            event.name,
            event.description,
            integration.key,
            integration.name,
            integration.description,
        )
    ).lower()
    needle = (use_case or "").strip().lower()
    exact_phrase = bool(needle and needle in haystack)
    score = 50 if exact_phrase else 0
    matched_terms = 0
    event_key = str(event.key or "").lower()
    integration_key = str(integration.key or "").lower()
    terms = _discovery_terms(use_case)
    for term in terms:
        hit = False
        if term in haystack:
            score += 5
            hit = True
        if term in event_key:
            score += 3
            hit = True
        if term in integration_key:
            score += 2
            hit = True
        if hit:
            matched_terms += 1

    # Adjacency bonus: consecutive CONTENT terms appearing side by side in the event
    # key/name break score ties the paged provider search used to resolve via its own
    # relevance ordering (e.g. "issue created" prefers ISSUE_CREATED over
    # ISSUE_COMMENT_CREATED). Integration-name tokens are excluded before pairing:
    # they prefix every event key of that integration, so a bigram like
    # "slack message" would be a spurious adjacency. Score-only; matched_terms and
    # exact_phrase stay untouched.
    integration_name = str(integration.name or "").lower()
    content_terms = [
        term
        for term in terms
        if term not in integration_key and term not in integration_name
    ]
    normalized_key = _normalize_words(event.key)
    normalized_name = _normalize_words(event.name)
    for first, second in zip(content_terms, content_terms[1:]):
        bigram = f"{first} {second}"
        if bigram in normalized_key or bigram in normalized_name:
            score += 4

    # Deprecated events lose term-level ties to their live replacement. Score-only:
    # matched_terms/exact_phrase untouched, so an exact-phrase ask (+50) can still
    # surface a deprecated event.
    if str(event.description or "").lstrip().lower().startswith("deprecated"):
        score -= 25

    return score, matched_terms, exact_phrase


def _score_trigger_match(
    *,
    use_case: str,
    event: TriggerCatalogEvent,
    integration: TriggerCatalogIntegration,
) -> int:
    return _match_signal(
        use_case=use_case,
        event=event,
        integration=integration,
    )[0]


def _has_primary_evidence(
    *,
    use_case: str,
    event: TriggerCatalogEvent,
    integration: TriggerCatalogIntegration,
) -> bool:
    """Whether a candidate is strong enough to surface as the primary match.

    Requires an exact-phrase hit or at least ``_DISCOVERY_MIN_PRIMARY_TERMS`` distinct matched
    terms, so a single generic term shared with a broad catalog page falls to the no-match path
    instead of promoting an arbitrary integration.
    """
    _score, matched_terms, exact_phrase = _match_signal(
        use_case=use_case,
        event=event,
        integration=integration,
    )
    return exact_phrase or matched_terms >= _DISCOVERY_MIN_PRIMARY_TERMS


async def recheck_trigger_principal(
    *, project_id: UUID, trigger, origin: RunOrigin
) -> RunEnvelope:
    """A trigger that is started again must still have a principal that may run it.
    Raises `MissingPrincipal` or `AccessDenied`, so a resume of a trigger whose key or
    creator is gone is refused at once instead of at its next tick. Returns the
    envelope its runs carry."""

    if trigger.principal is None:
        raise MissingPrincipal()
    access = get_access_service()
    organization_id = await access.project_organization_id(project_id=project_id)
    if organization_id is None:
        raise MissingPrincipal("The trigger's project has no organization")
    envelope = stored_work_envelope(
        principal=trigger.principal,
        organization_id=organization_id,
        project_id=project_id,
        origin=origin,
        origin_id=str(trigger.id),
        created_by_id=trigger.created_by_id,
    )
    try:
        await access.require(envelope=envelope, action=Permission.RUN_WORKFLOWS)
    except AccessDenied as denied:
        # The router names the principal kind in the refusal.
        denied.principal_kind = trigger.principal.kind
        raise
    return envelope


def _project_account_id(connection: Any) -> Optional[str]:
    """The connection's account when it lives in the organization's own provider
    project; None in the shared one."""
    data = connection.data if isinstance(connection.data, dict) else {}
    if not data.get(PROVIDER_PROJECT_ID_KEY):
        return None
    return connection.provider_connection_id


def _resumed_meta(meta):
    """The trigger's meta without the reason of its last automatic pause."""

    if not meta or "paused_reason" not in meta:
        return meta
    return {key: value for key, value in dict(meta).items() if key != "paused_reason"}


# How a settled detached run reads on its delivery. "continued" is not here on purpose: the
# run went on in a continuation, so the delivery is not finished yet. "not_running" is a Stop
# that reached the runner after the run was gone; it reads like "stopped".
_RUN_OUTCOME_STATUS: Dict[str, str] = {
    "completed": "success",
    "failed": "failed",
    "stopped": "failed",
    "not_running": "failed",
    "lost": "failed",
}

# Outcomes after which a child execution may carry the run on.
_HANDED_ON = ("continued", "lost")


def _successor(
    execution: SessionExecutionSettlement,
    candidates: List[SessionExecutionSettlement],
    seen: Set[str],
) -> Optional[SessionExecutionSettlement]:
    """The child that carries the run on, or None when the run ended here.

    After "continued", only the continuation a person's answer started counts (it names its
    interaction); a queued message does not. After "lost", only a lost continuation attempt
    is carried on, by its replacement; a lost first run stays failed, even when a queued
    message starts after it. Among the children that count: one still going, else one that
    ended the run (the last settled), else the last one handed on.
    """
    if execution.terminal_outcome == "continued":
        candidates = [c for c in candidates if c.source_interaction_id is not None]
    elif execution.parent_execution_id is None:
        return None
    candidates = [c for c in candidates if c.execution_id not in seen]
    if not candidates:
        return None
    going = [c for c in candidates if c.terminal_outcome is None]
    if going:
        return going[0]
    return max(
        candidates,
        key=lambda c: (
            c.terminal_outcome not in _HANDED_ON,
            c.settled_at or datetime.min.replace(tzinfo=timezone.utc),
        ),
    )


class TriggersService:
    """Triggers domain orchestration.

    Covers the read-only events catalog and subscription/delivery CRUD.
    Subscriptions bind a provider event to a workflow on top of a shared gateway
    connection; the provider-side trigger instance (``ti_*``) is minted/managed
    through the adapter, never the catalog routes.
    """

    def __init__(
        self,
        *,
        adapter_registry: TriggersGatewayRegistry,
        catalog_service: CatalogService,
        triggers_dao: TriggersDAOInterface,
        connections_service: ConnectionsService,
        workflows_service: WorkflowsService,
        # Reads how a detached run ended, so its delivery stops reading "dispatched".
        # None in test compositions that do not read deliveries.
        executions_dao: Optional[SessionExecutionsDAOInterface] = None,
        # Assigned post-construction in the composition root (worker wiring); guarded at use.
        schedule_enqueuer: Optional[ScheduleEnqueuerInterface] = None,
        # Each organization's own Composio project, for its webhook. None: one shared
        # project only.
        composio_projects: Optional[ComposioProjects] = None,
    ):
        self.adapter_registry = adapter_registry
        self.executions_dao = executions_dao
        self.catalog_service = catalog_service
        self.dao = triggers_dao
        self.connections_service = connections_service
        self.workflows_service = workflows_service
        self.schedule_enqueuer = schedule_enqueuer
        # Refuses a turn-on while the agent's model needs setup. Set at wiring.
        self.needs_setup_guard: Optional[Any] = None
        self.webhook_secret_resolver = WebhookSecretResolver(
            adapter_registry=adapter_registry,
            projects=composio_projects,
        )
        self._composio_projects = composio_projects
        # Only such a deployment restores subscriptions after a reconnect.
        self._changes_take_turns = bool(
            composio_projects is not None and composio_projects.project_per_organization
        )

    @asynccontextmanager
    async def _subscription_turn(
        self, *, project_id: UUID, subscription_id: UUID, always: bool = False
    ):
        """Goes on without the lock when the lock store is down, so that it never stops a
        person from changing an automation. `SubscriptionBusyError` when another change
        holds the lock for too long, unless `always`."""
        if not self._changes_take_turns:
            yield
            return
        lock = {
            "namespace": "trigger-subscription",
            "key": str(subscription_id),
            "project_id": str(project_id),
        }
        owner = None
        busy = False
        deadline = asyncio.get_running_loop().time() + _TURN_WAIT_SECONDS
        try:
            while owner is None:
                owner = await acquire_lock(**lock, ttl=_TURN_LOCK_SECONDS, strict=True)
                if owner is None:
                    if asyncio.get_running_loop().time() >= deadline:
                        busy = True
                        break
                    await asyncio.sleep(_TURN_POLL_SECONDS)
        except Exception as e:  # noqa: BLE001
            log.warning("Subscription lock failed: %s", type(e).__name__)
        if owner is None:
            if busy and not always:
                raise SubscriptionBusyError()
            log.warning("Subscription %s is changed without its lock", subscription_id)
        try:
            yield
        finally:
            if owner is not None:
                await release_lock(**lock, owner=owner)

    # -----------------------------------------------------------------------
    # Catalog browse — providers + integrations come from the SHARED gateway
    # catalog service; this layer narrows them to the triggers subclass DTOs so
    # the router only ever sees triggers-domain types. Events are the
    # triggers-specific leaf (via the triggers adapter).
    # -----------------------------------------------------------------------

    async def list_providers(self) -> List[TriggerCatalogProvider]:
        providers = await self.catalog_service.list_providers()
        return [
            TriggerCatalogProvider.model_validate(p.model_dump()) for p in providers
        ]

    async def get_provider(
        self,
        *,
        provider_key: str,
    ) -> Optional[TriggerCatalogProvider]:
        provider = await self.catalog_service.get_provider(provider_key=provider_key)
        if not provider:
            return None
        return TriggerCatalogProvider.model_validate(provider.model_dump())

    async def list_integrations(
        self,
        *,
        provider_key: str,
        #
        search: Optional[str] = None,
        sort_by: Optional[str] = None,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
    ) -> TriggerCatalogIntegrationsPage:
        page = await self.catalog_service.list_integrations(
            provider_key=provider_key,
            search=search,
            sort_by=sort_by,
            limit=limit,
            cursor=cursor,
        )
        items = [
            TriggerCatalogIntegration.model_validate(i.model_dump())
            for i in page.integrations
        ]
        return TriggerCatalogIntegrationsPage(
            integrations=items,
            next_cursor=page.next_cursor,
            total=page.total,
        )

    async def get_integration(
        self,
        *,
        provider_key: str,
        integration_key: str,
    ) -> Optional[TriggerCatalogIntegration]:
        integration = await self.catalog_service.get_integration(
            provider_key=provider_key,
            integration_key=integration_key,
        )
        if not integration:
            return None
        return TriggerCatalogIntegration.model_validate(integration.model_dump())

    async def list_events(
        self,
        *,
        provider_key: str,
        integration_key: str,
        #
        query: Optional[str] = None,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
    ) -> TriggerCatalogEventsPage:
        """List events for an integration with optional search and pagination."""
        adapter = self.adapter_registry.get(provider_key)
        return await adapter.list_events(
            integration_key=integration_key,
            query=query,
            limit=limit,
            cursor=cursor,
        )

    async def get_event(
        self,
        *,
        provider_key: str,
        integration_key: str,
        event_key: str,
    ) -> Optional[TriggerCatalogEventDetails]:
        """Return full event detail including its trigger_config schema, or None."""
        adapter = self.adapter_registry.get(provider_key)
        return await adapter.get_event(
            integration_key=integration_key,
            event_key=event_key,
        )

    async def discover_triggers(
        self,
        *,
        project_id: UUID,
        use_cases: List[str],
        provider_key: str = TriggerProviderKind.COMPOSIO.value,
        limit_alternatives: int = 3,
    ) -> TriggerCapabilitiesResult:
        """Keyword event discovery joined with the project's connection state."""
        capabilities: List[TriggerCapability] = []
        states: Dict[str, TriggerConnectionRequirement] = {}
        state_order: List[str] = []

        snapshot = await self._cached_event_catalog(provider_key=provider_key)

        for use_case in use_cases:
            matches = self._discover_events_for_use_case(
                use_case=use_case,
                snapshot=snapshot,
            )
            surfaced = matches[: 1 + max(limit_alternatives, 0)]

            # Require stronger evidence before promoting a candidate to the primary match:
            # if the top candidate is only a weak/ambiguous hit, fall to the no-match path
            # instead of surfacing an arbitrary integration as the best match.
            if surfaced and not _has_primary_evidence(
                use_case=use_case,
                event=surfaced[0][1],
                integration=surfaced[0][2],
            ):
                surfaced = []

            if not surfaced:
                # Still hand the agent the closest scored events so a weak or
                # browse-shaped ask gets something actionable; alternatives carry
                # no connection info, so no state lookups here.
                alternatives = [
                    DiscoveredTriggerAlternative(
                        integration=alt_event.integration or alt_integration.key,
                        event_key=alt_event.key,
                        description=alt_event.description,
                        provider_event=alt_event.key,
                    )
                    for _alt_score, alt_event, alt_integration in matches[
                        : max(limit_alternatives, 0)
                    ]
                ]
                capabilities.append(
                    TriggerCapability(
                        use_case=use_case,
                        alternatives=alternatives,
                        note=(
                            _TRIGGER_DISCOVERY_NO_CONFIDENT_MATCH_NOTE
                            if alternatives
                            else _TRIGGER_DISCOVERY_NO_MATCH_NOTE
                        ),
                    )
                )
                continue

            for _score, event, integration in surfaced:
                key = event.integration or integration.key
                if key not in states:
                    states[key] = await self._trigger_discovery_connection_state(
                        project_id=project_id,
                        provider_key=provider_key,
                        integration_key=key,
                    )
                    state_order.append(key)

            _score, event, integration = surfaced[0]
            integration_key = event.integration or integration.key
            # Catalog snapshot items already carry trigger_config/payload — no live call.
            detailed_event = (
                event
                if isinstance(event, TriggerCatalogEventDetails)
                else TriggerCatalogEventDetails(**event.model_dump())
            )
            requirement = states.get(integration_key)
            connection = None
            if requirement is not None:
                connection = TriggerCapabilityConnection(
                    state=requirement.state,
                    id=(
                        requirement.id
                        if requirement.state == TriggerDiscoveryConnectionState.READY
                        else None
                    ),
                    slug=(
                        requirement.slug
                        if requirement.state == TriggerDiscoveryConnectionState.READY
                        else None
                    ),
                )

            capabilities.append(
                TriggerCapability(
                    use_case=use_case,
                    integration=integration_key,
                    event=DiscoveredTriggerEvent(
                        provider=detailed_event.provider or provider_key,
                        integration=integration_key,
                        event_key=detailed_event.key,
                        trigger_config=detailed_event.trigger_config,
                        payload=detailed_event.payload,
                        description=detailed_event.description,
                        provider_event=detailed_event.key,
                    ),
                    alternatives=[
                        DiscoveredTriggerAlternative(
                            integration=alt_event.integration or alt_integration.key,
                            event_key=alt_event.key,
                            description=alt_event.description,
                            provider_event=alt_event.key,
                        )
                        for _alt_score, alt_event, alt_integration in surfaced[1:]
                    ],
                    connection=connection,
                )
            )

        ready = bool(capabilities) and all(
            capability.event is not None
            and capability.connection is not None
            and capability.connection.state == TriggerDiscoveryConnectionState.READY
            for capability in capabilities
        )
        notes = [
            capability.note
            for capability in capabilities
            if capability.note is not None
        ]

        return TriggerCapabilitiesResult(
            capabilities=capabilities,
            connections=[states[key] for key in state_order],
            guidance=TriggerDiscoveryGuidance(
                plan_steps=[
                    "Use the returned event_key and trigger_config to build a "
                    "create_subscription request after the connection is ready.",
                    "Map event payload fields into inputs_fields before going live.",
                ],
                pitfalls=[
                    "A ready connection id is required before creating or live-testing "
                    "a subscription.",
                    "Catalog payloads are samples; verify provider-specific fields "
                    "before relying on them in inputs_fields.",
                ],
            ),
            ready=ready,
            notes=notes,
        )

    async def _cached_event_catalog(
        self,
        *,
        provider_key: str,
    ) -> TriggerCatalogEventsSnapshot:
        # Provider-only key: the catalog is identical for every project, so the
        # cache is project-agnostic on purpose (mirrors the tools-discovery cache).
        cache_key = {"provider": provider_key}
        cached = await get_cache(
            namespace=_CATALOG_CACHE_NAMESPACE,
            key=cache_key,
            model=TriggerCatalogEventsSnapshot,
        )
        if cached is not None:
            return cached

        adapter = self.adapter_registry.get(provider_key)
        try:
            snapshot = await asyncio.wait_for(
                adapter.list_all_events(),
                timeout=env.composio.catalog_fetch_deadline_seconds,
            )
        except asyncio.TimeoutError as e:
            raise AdapterError(
                provider_key=provider_key,
                operation="list_all_events",
                detail="catalog fetch deadline exceeded",
            ) from e

        await set_cache(
            namespace=_CATALOG_CACHE_NAMESPACE,
            key=cache_key,
            value=snapshot,
            ttl=env.composio.catalog_cache_ttl_seconds,
        )
        return snapshot

    @staticmethod
    def _discover_events_for_use_case(
        *,
        use_case: str,
        snapshot: TriggerCatalogEventsSnapshot,
    ) -> List[Tuple[int, TriggerCatalogEvent, TriggerCatalogIntegration]]:
        integrations: Dict[str, TriggerCatalogIntegration] = {}
        matches: List[Tuple[int, TriggerCatalogEvent, TriggerCatalogIntegration]] = []
        seen = set()

        for event in snapshot.events:
            slug = event.integration or ""
            key = (slug, event.key)
            if key in seen:
                continue
            seen.add(key)
            integration = integrations.get(slug)
            if integration is None:
                integration = TriggerCatalogIntegration(
                    key=slug,
                    name=snapshot.integration_names.get(slug, slug),
                )
                integrations[slug] = integration
            score = _score_trigger_match(
                use_case=use_case,
                event=event,
                integration=integration,
            )
            if score <= 0:
                continue
            matches.append((score, event, integration))

        # An event from the wrong platform is unusable no matter how well its words
        # match ("discord message received" must never surface Slack).
        named = _named_integrations(
            terms=_discovery_terms(use_case),
            integrations=integrations,
        )
        if named:
            matches = [
                match for match in matches if (match[1].integration or "") in named
            ]

        return sorted(matches, key=lambda item: item[0], reverse=True)

    async def _trigger_discovery_connection_state(
        self,
        *,
        project_id: UUID,
        provider_key: str,
        integration_key: str,
    ) -> TriggerConnectionRequirement:
        connections = await self.query_connections(
            project_id=project_id,
            provider_key=provider_key,
            integration_key=integration_key,
            is_active=None,
        )
        ready = next(
            (
                connection
                for connection in connections
                if connection.is_active
                and connection.is_valid
                and (connection.provider_connection_id or not connection.has_auth)
            ),
            None,
        )
        if ready is not None:
            return TriggerConnectionRequirement(
                integration=integration_key,
                state=TriggerDiscoveryConnectionState.READY,
                id=ready.id,
                slug=ready.slug,
            )

        state = await self._trigger_connection_auth_state(
            provider_key=provider_key,
            integration_key=integration_key,
        )
        existing_slugs = {
            connection.slug for connection in connections if connection.slug
        }
        connect_slug = f"{integration_key}-main"
        suffix = 2
        while connect_slug in existing_slugs:
            connect_slug = f"{integration_key}-main-{suffix}"
            suffix += 1

        return TriggerConnectionRequirement(
            integration=integration_key,
            state=state,
            connect=TriggerConnectAffordance(
                body={
                    "connection": {
                        "provider_key": provider_key,
                        "integration_key": integration_key,
                        "slug": connect_slug,
                    }
                }
            ),
        )

    async def _trigger_connection_auth_state(
        self,
        *,
        provider_key: str,
        integration_key: str,
    ) -> TriggerDiscoveryConnectionState:
        integration = await self.get_integration(
            provider_key=provider_key,
            integration_key=integration_key,
        )
        schemes = {
            scheme.value if hasattr(scheme, "value") else str(scheme)
            for scheme in (integration.auth_schemes if integration else []) or []
        }
        if "api_key" in schemes and "oauth" not in schemes:
            return TriggerDiscoveryConnectionState.NEEDS_INPUT
        return TriggerDiscoveryConnectionState.NEEDS_AUTH

    # -----------------------------------------------------------------------
    # Connections — shared `gateway_connections` rows via the shared
    # ConnectionsService; narrowed to the triggers subclass so the router only
    # ever sees triggers-domain types. Independent surface from tools; both
    # operate over the same rows.
    # -----------------------------------------------------------------------

    @staticmethod
    def _as_trigger_connection(conn) -> Optional[TriggerConnection]:
        return TriggerConnection.model_validate(conn.model_dump()) if conn else None

    async def query_connections(
        self,
        *,
        project_id: UUID,
        provider_key: Optional[str] = None,
        integration_key: Optional[str] = None,
        is_active: Optional[bool] = True,
    ) -> List[TriggerConnection]:
        conns = await self.connections_service.query_connections(
            project_id=project_id,
            provider_key=provider_key,
            integration_key=integration_key,
            is_active=is_active,
        )
        return [TriggerConnection.model_validate(c.model_dump()) for c in conns]

    async def get_connection(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
    ) -> Optional[TriggerConnection]:
        conn = await self.connections_service.get_connection(
            project_id=project_id,
            connection_id=connection_id,
        )
        return self._as_trigger_connection(conn)

    async def create_connection(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        connection_create: TriggerConnectionCreate,
    ) -> TriggerConnection:
        conn = await self.connections_service.initiate_connection(
            project_id=project_id,
            user_id=user_id,
            #
            connection_create=connection_create,
        )
        return TriggerConnection.model_validate(conn.model_dump())

    async def delete_connection(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
    ) -> bool:
        return await self.connections_service.delete_connection(
            project_id=project_id,
            connection_id=connection_id,
        )

    async def refresh_connection(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
        #
        force: bool = False,
    ) -> TriggerConnection:
        conn = await self.connections_service.refresh_connection(
            project_id=project_id,
            connection_id=connection_id,
            force=force,
        )
        return TriggerConnection.model_validate(conn.model_dump())

    async def revoke_connection(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
    ) -> TriggerConnection:
        conn = await self.connections_service.revoke_connection(
            project_id=project_id,
            connection_id=connection_id,
        )
        return TriggerConnection.model_validate(conn.model_dump())

    # -----------------------------------------------------------------------
    # Subscriptions
    # -----------------------------------------------------------------------

    async def _require_connection(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
    ):
        connection = await self.connections_service.get_connection(
            project_id=project_id,
            connection_id=connection_id,
        )
        if not connection:
            raise ConnectionNotFoundError(connection_id=str(connection_id))
        return connection

    async def _validate_references(
        self,
        *,
        project_id: UUID,
        references: Optional[dict],
    ) -> Optional[UUID]:
        """Assert the bound reference family resolves — without pinning it.

        Returns the target agent (the artifact id) of a direct reference, and None for
        an environment reference, whose target is resolved at each dispatch.

        The FE sends a partial family under the proper prefix (``application`` /
        ``evaluator``, or ``environment`` + ``application``). We delegate to
        ``WorkflowsService.retrieve_workflow_revision`` to confirm it currently
        resolves to a runnable revision (the graceful-failure guarantee), but we
        deliberately do NOT overwrite the stored references with the resolved
        revision: an environment slug, or an artifact/variant without a revision,
        means "resolve latest at trigger time." Persisting the resolved revision
        here would freeze that binding at save time. The dispatcher re-resolves
        from the raw references on every fire (``invoke_workflow`` ->
        ``_ensure_request_revision``), so latest-tracking is preserved.
        """
        if not references or not self.workflows_service:
            return None

        def _ref(value):
            if value is None:
                return None
            return value if isinstance(value, Reference) else Reference(**dict(value))

        prefix = next(
            (
                p
                for p in ("application", "evaluator", "workflow")
                if any(references.get(k) for k in (p, f"{p}_variant", f"{p}_revision"))
            ),
            None,
        )
        environment_ref = _ref(references.get("environment"))
        if prefix is None and environment_ref is None:
            return None

        key = None
        if environment_ref is not None:
            artifact = _ref(references.get("application") or references.get("workflow"))
            artifact_slug = getattr(artifact, "slug", None)
            key = f"{artifact_slug}.revision" if artifact_slug else None

        # The refs come from the client, so refs that disagree with each other or
        # do not name one revision are a bad request, not a server error.
        try:
            revision, _, _ = await self.workflows_service.retrieve_workflow_revision(
                project_id=project_id,
                environment_ref=environment_ref,
                key=key,
                workflow_ref=_ref(references.get(prefix)) if prefix else None,
                workflow_variant_ref=(
                    _ref(references.get(f"{prefix}_variant")) if prefix else None
                ),
                workflow_revision_ref=(
                    _ref(references.get(f"{prefix}_revision")) if prefix else None
                ),
            )
        except (RetrieveRefsInconsistent, RetrieveRefsInsufficient) as e:
            raise TriggerReferenceInvalid(e.message) from e
        if revision is None:
            raise TriggerReferenceInvalid(
                "Bound workflow reference could not be resolved to a runnable revision."
            )
        if environment_ref is not None or any(
            key.startswith("environment") for key in references
        ):
            return None
        return revision.workflow_id or revision.artifact_id

    async def _current_target(
        self, *, project_id: UUID, data: Any
    ) -> Optional[ResolvedTarget]:
        """The revision that a fire of the trigger would run now."""
        references = getattr(data, "references", None)
        selector = getattr(data, "selector", None)
        return await resolve_trigger_target(
            self.workflows_service,
            project_id=project_id,
            references=(
                {
                    key: ref.model_dump(mode="json", exclude_none=True)
                    for key, ref in references.items()
                }
                if references
                else None
            ),
            selector=(
                selector.model_dump(mode="json", exclude_none=True)
                if selector is not None
                else None
            ),
        )

    async def _confirmed_meta(self, *, project_id: UUID, trigger: Any):
        """The trigger's meta with the revision it would run now as the one its owner
        confirmed. A save makes its caller the owner, so the save confirms."""
        target = await self._current_target(project_id=project_id, data=trigger.data)
        return with_confirmed_revision(
            trigger.meta, target.revision_id if target is not None else None
        )

    async def _resumed_trigger_meta(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        trigger: Any,
        envelope: RunEnvelope,
    ):
        """The meta of a trigger that `user_id` turns on again. The owner's start
        confirms the revision it would run now; a start by anyone else is refused
        while that revision waits for the owner's confirmation."""
        meta = _resumed_meta(trigger.meta)
        target = await self._current_target(project_id=project_id, data=trigger.data)
        if target is None:
            return meta
        owner_id = await get_access_service().acting_user_id(
            authority=envelope.authority
        )
        if owner_id is not None and user_id == owner_id:
            return with_confirmed_revision(meta, target.revision_id)
        if needs_owner_confirmation(
            owner_id=owner_id, meta=trigger.meta, target=target
        ):
            log.info(
                "[triggers] start refused: the revision waits for the owner",
                trigger_id=str(trigger.id),
                project_id=str(project_id),
                caller_id=str(user_id),
            )
            raise OwnerConfirmationRequired()
        return meta

    async def create_subscription(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription: TriggerSubscriptionCreate,
        principal: PrincipalRef,
    ) -> TriggerSubscription:
        """Mint the provider-side ``ti_*`` on a shared connection, then persist.

        `principal` is the creating request's principal: the subscription runs as it."""
        # A test subscription captures events without a bound workflow, so the
        # reference requirement is relaxed; it is also always "on".
        artifact_id = None
        if subscription.flags.is_test:
            subscription.flags.is_active = True
        else:
            artifact_id = await self._validate_references(
                project_id=project_id,
                references=subscription.data.references,
            )

        subscription.meta = await self._confirmed_meta(
            project_id=project_id, trigger=subscription
        )

        connection = await self._require_connection(
            project_id=project_id,
            connection_id=subscription.connection_id,
        )

        # The provider call below is an upsert, so a duplicate create would silently
        # rewrite the live trigger's config before the unique index rejects the row.
        # Conflict on (connection, event) locally first to keep the provider untouched.
        existing = await self.dao.query_subscriptions(
            project_id=project_id,
            subscription=TriggerSubscriptionQuery(
                connection_id=subscription.connection_id,
                event_key=subscription.data.event_key,
            ),
            windowing=Windowing(limit=1),
        )
        if existing:
            raise EntityCreationConflict(
                entity="Trigger subscription",
                message="A subscription for this connection and event already exists.",
                conflict={
                    "subscription_id": str(existing[0].id),
                    "trigger_id": existing[0].trigger_id,
                },
            )

        adapter = self.adapter_registry.get(connection.provider_key.value)

        trigger_id = await adapter.create_subscription(
            project_id=project_id,
            event_key=subscription.data.event_key,
            connected_account_id=connection.provider_connection_id,
            trigger_config=subscription.data.trigger_config or {},
            scope=await self._trigger_scope(
                project_id=project_id,
                connection=connection,
                event_key=subscription.data.event_key,
            ),
        )

        return await self.dao.create_subscription(
            project_id=project_id,
            user_id=user_id,
            #
            subscription=subscription,
            #
            trigger_id=trigger_id,
            principal=principal,
            artifact_id=artifact_id,
            provider_account_id=_project_account_id(connection),
        )

    async def fetch_subscription(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> Optional[TriggerSubscription]:
        return await self.dao.fetch_subscription(
            project_id=project_id,
            subscription_id=subscription_id,
        )

    async def fetch_subscription_including_deleted(
        self,
        *,
        project_id: UUID,
        #
        subscription_id: UUID,
    ) -> Optional[TriggerSubscription]:
        return await self.dao.fetch_subscription_including_deleted(
            project_id=project_id,
            subscription_id=subscription_id,
        )

    async def query_subscriptions(
        self,
        *,
        project_id: UUID,
        #
        subscription: Optional[TriggerSubscriptionQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[TriggerSubscription]:
        return await self.dao.query_subscriptions(
            project_id=project_id,
            subscription=subscription,
            windowing=windowing,
        )

    async def _sync_provider_enabled(
        self,
        *,
        project_id: UUID,
        subscription: TriggerSubscription,
        is_active: bool,
        is_valid: bool,
    ) -> None:
        """Reflect the combined desired state onto the provider ``ti_*``.

        The provider trigger should only fire when the subscription is BOTH
        locally active and provider-valid, so ``enabled = is_active and is_valid``.
        Single source of truth for edit/start/stop/refresh/revoke so they can't
        disagree and re-enable a revoked/paused trigger.
        """
        trigger_id = subscription.trigger_id
        if trigger_id is None:
            return
        connection = await self._require_connection(
            project_id=project_id,
            connection_id=subscription.connection_id,
        )
        adapter = self.adapter_registry.get(connection.provider_key.value)
        await adapter.set_subscription_status(
            trigger_id=trigger_id,
            enabled=is_active and is_valid,
            scope=ProviderScope.for_connection(
                organization_id=await organization_of(project_id=project_id),
                data=connection.data,
            ),
        )

    async def _upsert_provider_trigger(
        self,
        *,
        project_id: UUID,
        subscription: TriggerSubscriptionEdit,
    ) -> ProviderTrigger:
        """Upsert the edited connection, event and filters; return the ``ti_*`` id and
        the account it is on.

        Composio's upsert may update the stored instance or mint a new one.
        """
        connection = await self._require_connection(
            project_id=project_id,
            connection_id=subscription.connection_id,
        )
        adapter = self.adapter_registry.get(connection.provider_key.value)
        trigger_id = await adapter.create_subscription(
            project_id=project_id,
            event_key=subscription.data.event_key,
            connected_account_id=connection.provider_connection_id,
            trigger_config=subscription.data.trigger_config or {},
            scope=await self._trigger_scope(
                project_id=project_id,
                connection=connection,
                event_key=subscription.data.event_key,
            ),
        )
        return ProviderTrigger(trigger_id, _project_account_id(connection))

    async def _needs_provider_setup(
        self, *, project_id: UUID, subscription: TriggerSubscription
    ) -> bool:
        """True when the connection has an account in the organization's own project and
        the stored trigger was made on another one: a restore that failed or did not run.
        The next save, start or refresh then sets the trigger up."""
        if self._composio_projects is None or not subscription.trigger_id:
            return False
        connection = await self.connections_service.get_connection(
            project_id=project_id, connection_id=subscription.connection_id
        )
        if connection is None or not (connection.is_active and connection.is_valid):
            return False
        account_id = _project_account_id(connection)
        return account_id is not None and account_id != subscription.provider_account_id

    async def _disable_stopped_trigger(
        self, *, project_id: UUID, subscription: TriggerSubscription
    ) -> None:
        """A change enabled the trigger after a person stopped the subscription. Best
        effort: the dispatcher drops the events of a stopped subscription."""
        try:
            await self._sync_provider_enabled(
                project_id=project_id,
                subscription=subscription,
                is_active=False,
                is_valid=subscription.flags.is_valid,
            )
        except Exception as e:  # pylint: disable=broad-exception-caught
            log.warning(
                "Failed to disable the trigger of stopped subscription %s: %s",
                subscription.id,
                composio_log_reason(e),
            )

    async def _sync_and_store(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        existing: TriggerSubscription,
        edit: TriggerSubscriptionEdit,
    ) -> Optional[TriggerSubscription]:
        """Bring the flags of `edit` to the provider, then store it. The trigger is set
        up first when it is not on the connection's account."""
        trigger = None
        target = existing
        if edit.flags.is_valid and await self._needs_provider_setup(
            project_id=project_id, subscription=existing
        ):
            trigger = await self._upsert_provider_trigger(
                project_id=project_id, subscription=edit
            )
            target = existing.model_copy(update={"trigger_id": trigger.trigger_id})
        await self._sync_provider_enabled(
            project_id=project_id,
            subscription=target,
            is_active=edit.flags.is_active,
            is_valid=edit.flags.is_valid,
        )
        stored = {}
        if trigger is not None:
            stored["trigger_id"] = trigger.trigger_id
            stored["provider_account_id"] = trigger.account_id
        try:
            updated = await self.dao.edit_subscription(
                project_id=project_id,
                user_id=user_id,
                subscription=edit,
                unless_stopped_since=existing,
                **stored,
            )
        except SubscriptionBusyError:
            if target.trigger_id != existing.trigger_id:
                await self._discard_provider_trigger(
                    project_id=project_id, subscription=target
                )
            else:
                await self._disable_stopped_trigger(
                    project_id=project_id, subscription=existing
                )
            raise
        if trigger is not None and trigger.trigger_id != existing.trigger_id:
            await self._discard_provider_trigger(
                project_id=project_id,
                subscription=existing if updated is not None else target,
            )
        return updated

    async def _trigger_scope(
        self, *, project_id: UUID, connection, event_key: str
    ) -> ProviderScope:
        """The scope of a trigger instance on `connection`. An instance in the
        organization's own provider project only fires if that project has its webhook,
        so the webhook is made here when it is missing, after the event key is checked."""
        try:
            path_segment(event_key)
        except ComposioIdentifierError as e:
            raise AdapterError(
                provider_key=connection.provider_key.value,
                operation="create_subscription",
                detail=str(e),
            ) from e
        scope = ProviderScope.for_connection(
            organization_id=await organization_of(project_id=project_id),
            data=connection.data,
        )
        if scope.provider_project_id is not None:
            try:
                secret = await self.webhook_secret_resolver.resolve(
                    organization_id=scope.organization_id, for_setup=True
                )
            except WebhookAddressError as e:
                raise AdapterError(
                    provider_key=connection.provider_key.value,
                    operation="ensure_webhook_subscription",
                    detail=str(e),
                ) from e
            if secret is None:
                raise AdapterError(
                    provider_key=connection.provider_key.value,
                    operation="ensure_webhook_subscription",
                    detail=(
                        "The event address of the organization could not be set up."
                        if self.webhook_secret_resolver.has_public_address()
                        else "App events need a public HTTPS address of the API."
                    ),
                )
        return scope

    async def _discard_provider_trigger(
        self,
        *,
        project_id: UUID,
        subscription: TriggerSubscription,
    ) -> None:
        """Best effort: delete a trigger that no stored subscription has. Another one can
        have it, because the provider returns one trigger for each connection and event."""
        try:
            if await self.dao.fetch_subscription_by_trigger_id(
                project_id=project_id, trigger_id=subscription.trigger_id
            ):
                return
            await self._delete_provider_subscription(
                project_id=project_id,
                subscription=subscription,
            )
        except Exception as e:  # pylint: disable=broad-exception-caught
            log.warning(
                "Failed to delete provider trigger %s for subscription %s: %s",
                subscription.trigger_id,
                subscription.id,
                composio_log_reason(e),
            )

    async def restore_subscriptions(
        self,
        *,
        project_id: UUID,
        connection: Any,
    ) -> None:
        """Re-create each subscription's provider trigger on a reconnected account.

        Best effort per subscription: one failure is logged and does not stop the others.
        Personal connections have no subscriptions.
        """
        if getattr(connection, "user_id", None) is not None:
            return
        subscriptions = await self.dao.query_subscriptions(
            project_id=project_id,
            subscription=TriggerSubscriptionQuery(connection_id=connection.id),
        )
        for existing in subscriptions:
            try:
                await self._restore_subscription(
                    project_id=project_id,
                    subscription_id=existing.id,
                    connection_id=connection.id,
                )
            except Exception as e:  # pylint: disable=broad-exception-caught
                log.warning(
                    "Failed to restore provider trigger for subscription %s on "
                    "reconnected connection %s: %s",
                    existing.id,
                    connection.id,
                    composio_log_reason(e),
                )

    @_takes_turns
    async def _restore_subscription(
        self, *, project_id: UUID, subscription_id: UUID, connection_id: UUID
    ) -> None:
        """Only the trigger id is stored, and only when the row did not change since it
        was read. A row edited meanwhile is read and set up again."""
        for _ in range(_RESTORE_ATTEMPTS):
            current = await self.dao.fetch_subscription(
                project_id=project_id, subscription_id=subscription_id
            )
            if (
                current is None
                or not current.trigger_id
                or current.connection_id != connection_id
                or not await self._needs_provider_setup(
                    project_id=project_id, subscription=current
                )
            ):
                return
            trigger = await self._upsert_provider_trigger(
                project_id=project_id,
                subscription=TriggerSubscriptionEdit(
                    id=current.id,
                    connection_id=current.connection_id,
                    data=current.data,
                    flags=current.flags,
                ),
            )
            await self._sync_provider_enabled(
                project_id=project_id,
                subscription=current.model_copy(
                    update={"trigger_id": trigger.trigger_id}
                ),
                is_active=current.flags.is_active,
                is_valid=current.flags.is_valid,
            )
            if await self.dao.replace_trigger_id(
                project_id=project_id,
                expected=current,
                trigger_id=trigger.trigger_id,
                provider_account_id=trigger.account_id,
            ):
                if trigger.trigger_id != current.trigger_id:
                    await self._discard_provider_trigger(
                        project_id=project_id, subscription=current
                    )
                return
            # The row was deleted or changed, so the new trigger may be unused.
            await self._discard_provider_trigger(
                project_id=project_id,
                subscription=current.model_copy(
                    update={"trigger_id": trigger.trigger_id}
                ),
            )
        log.warning(
            "Subscription %s kept changing while its provider trigger was restored",
            subscription_id,
        )

    @_takes_turns
    async def edit_subscription(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription: TriggerSubscriptionEdit,
        principal: PrincipalRef,
    ) -> Optional[TriggerSubscription]:
        """Full-PUT edit. Reflects the connection, event, trigger_config and the
        combined is_active/is_valid onto the provider ``ti_*``. The editor
        (`principal`) becomes the executing principal in the same write."""
        existing = await self.dao.fetch_subscription(
            project_id=project_id,
            subscription_id=subscription.id,
        )
        if existing is None:
            return None

        # Test subscriptions skip the bound-workflow requirement and stay "on".
        # Turning test OFF (test → prod) re-imposes it: references must resolve,
        # else the edit is rejected and the user must supply a valid binding.
        artifact_id = None
        if subscription.flags.is_test:
            subscription.flags.is_active = True
        else:
            artifact_id = await self._validate_references(
                project_id=project_id,
                references=subscription.data.references,
            )
        subscription.meta = await self._confirmed_meta(
            project_id=project_id, trigger=subscription
        )

        target_changed = (
            subscription.connection_id != existing.connection_id
            or subscription.data.event_key != existing.data.event_key
        )
        config_changed = (subscription.data.trigger_config or {}) != (
            existing.data.trigger_config or {}
        )

        if existing.trigger_id is None or not (
            target_changed
            or config_changed
            or await self._needs_provider_setup(
                project_id=project_id, subscription=existing
            )
        ):
            if subscription.flags.is_active != existing.flags.is_active:
                await self._sync_provider_enabled(
                    project_id=project_id,
                    subscription=existing,
                    is_active=subscription.flags.is_active,
                    is_valid=existing.flags.is_valid,
                )

            # The target agent follows the edited references.
            try:
                return await self.dao.edit_subscription(
                    project_id=project_id,
                    user_id=user_id,
                    subscription=subscription,
                    artifact_id=artifact_id,
                    principal=principal,
                    unless_stopped_since=existing,
                )
            except SubscriptionBusyError:
                await self._disable_stopped_trigger(
                    project_id=project_id, subscription=existing
                )
                raise

        if target_changed:
            # The upsert would return another subscription's ti_* for its
            # (connection, event); conflict locally before touching the provider.
            others = await self.dao.query_subscriptions(
                project_id=project_id,
                subscription=TriggerSubscriptionQuery(
                    connection_id=subscription.connection_id,
                    event_key=subscription.data.event_key,
                ),
                windowing=Windowing(limit=1),
            )
            if others and others[0].id != existing.id:
                raise EntityCreationConflict(
                    entity="Trigger subscription",
                    message="A subscription for this connection and event already exists.",
                    conflict={
                        "subscription_id": str(others[0].id),
                        "trigger_id": others[0].trigger_id,
                    },
                )

        trigger_id, provider_account_id = await self._upsert_provider_trigger(
            project_id=project_id,
            subscription=subscription,
        )
        target = existing.model_copy(
            update={
                "trigger_id": trigger_id,
                "connection_id": subscription.connection_id,
            }
        )
        replacement = target if trigger_id != existing.trigger_id else None

        try:
            # The upsert re-enables a disabled instance, so re-apply the desired state.
            await self._sync_provider_enabled(
                project_id=project_id,
                subscription=target,
                is_active=subscription.flags.is_active,
                is_valid=existing.flags.is_valid,
            )
            edited = await self.dao.edit_subscription(
                project_id=project_id,
                user_id=user_id,
                subscription=subscription,
                artifact_id=artifact_id,
                trigger_id=trigger_id,
                provider_account_id=provider_account_id,
                principal=principal,
                unless_stopped_since=existing,
            )
        except Exception as e:
            if replacement is not None:
                await self._discard_provider_trigger(
                    project_id=project_id,
                    subscription=replacement,
                )
            elif isinstance(e, SubscriptionBusyError):
                await self._disable_stopped_trigger(
                    project_id=project_id, subscription=existing
                )
            raise

        if replacement is not None:
            # A row deleted mid-edit keeps nothing; otherwise the old ti_* is stale.
            await self._discard_provider_trigger(
                project_id=project_id,
                subscription=existing if edited is not None else replacement,
            )
        return edited

    async def delete_subscription(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription_id: UUID,
    ) -> bool:
        """Soft-delete the local row first, then best-effort delete the provider ``ti_*``.

        Local state must land before the provider call: a degraded provider (a
        rotated key, a timeout, a 5xx) must never leave a user unable to delete a
        firing automation (P0-2) — mirrors `delete_connection`'s existing
        tolerance in the connections domain. A provider failure is logged and
        recorded as a `needs_provider_cleanup` marker for reconciliation instead
        of raised.

        Deleting a subscription must NOT revoke the shared connection (C7): the
        provider call targets only the trigger instance, never the ``ca_*``.
        """
        existing = await self.dao.fetch_subscription(
            project_id=project_id,
            subscription_id=subscription_id,
        )
        if existing is None:
            return False

        deleted = await self.dao.delete_subscription(
            project_id=project_id,
            user_id=user_id,
            subscription_id=subscription_id,
        )

        try:
            await self._delete_provider_subscription(
                project_id=project_id,
                subscription=existing,
            )
        except Exception as e:  # pylint: disable=broad-exception-caught
            log.warning(
                "Failed to delete provider trigger for subscription %s, "
                "local delete already applied: %s",
                subscription_id,
                composio_log_reason(e),
            )
            await self.dao.mark_subscription_needs_provider_cleanup(
                project_id=project_id,
                subscription_id=subscription_id,
            )

        return deleted

    async def _delete_provider_subscription(
        self,
        *,
        project_id: UUID,
        subscription: TriggerSubscription,
    ) -> None:
        trigger_id = subscription.trigger_id
        if trigger_id is None:
            return
        # The provider delete needs only `trigger_id` — look up the connection just
        # for its provider_key, and fall back to the default provider when the
        # connection row is already gone (P2-5: a soft-deleted subscription whose
        # connection was deleted must still attempt cleanup, or the upstream
        # `ti_*` fires into a 200-ACK void forever).
        connection = await self.connections_service.get_connection(
            project_id=project_id,
            connection_id=subscription.connection_id,
        )
        provider_key = (
            connection.provider_key.value
            if connection is not None
            else TriggerProviderKind.COMPOSIO.value
        )
        adapter = self.adapter_registry.get(provider_key)
        organization_id = await organization_of(project_id=project_id)
        # With the connection gone, where its account lived is not known any more; the
        # organization's own project is the best guess (a miss there is a 404, ignored).
        scope = (
            ProviderScope.for_connection(
                organization_id=organization_id, data=connection.data
            )
            if connection is not None
            else ProviderScope(organization_id=organization_id)
        )
        await adapter.delete_subscription(trigger_id=trigger_id, scope=scope)

    async def cleanup_test_subscription(
        self,
        *,
        project_id: UUID,
        subscription_id: UUID,
    ) -> bool:
        """Remove a temporary provider trigger and physically purge its local history."""
        existing = await self.dao.fetch_subscription(
            project_id=project_id,
            subscription_id=subscription_id,
        )
        if existing is None:
            return False

        if not existing.flags.is_test:
            # This is a physical, unrecoverable purge — refuse anything that
            # isn't a short-lived test subscription so a wrong subscription_id
            # can't destroy real automation history.
            raise ValueError("cleanup_test_subscription only purges test subscriptions")

        await self._delete_provider_subscription(
            project_id=project_id,
            subscription=existing,
        )
        return await self.dao.purge_subscription(
            project_id=project_id,
            subscription_id=subscription_id,
        )

    async def refresh_subscription(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription_id: UUID,
    ) -> TriggerSubscription:
        """Re-sync the provider ``ti_*`` and mark the row valid."""
        return await self._set_valid(
            project_id=project_id,
            user_id=user_id,
            subscription_id=subscription_id,
            is_valid=True,
        )

    async def revoke_subscription(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription_id: UUID,
    ) -> TriggerSubscription:
        """Disable the provider ``ti_*`` and mark the row invalid.

        Drives the third-party-sync axis (``is_valid``); the user's local
        play/pause (``is_active``) is left untouched, as is the shared
        connection (C7).
        """
        return await self._set_valid(
            project_id=project_id,
            user_id=user_id,
            subscription_id=subscription_id,
            is_valid=False,
        )

    async def _check_needs_setup(
        self, *, project_id: UUID, trigger: Any, envelope: RunEnvelope
    ) -> None:
        """Refuse turning on a trigger whose agent's model needs setup, for the person
        its runs use (`envelope` is the one its runs carry)."""
        if self.needs_setup_guard is None:
            return
        data = getattr(trigger, "data", None)
        references = getattr(data, "references", None)
        selector = getattr(data, "selector", None)
        await self.needs_setup_guard.check(
            project_id=project_id,
            references=(
                {
                    key: ref.model_dump(mode="json", exclude_none=True)
                    for key, ref in references.items()
                }
                if references
                else None
            ),
            selector=(
                selector.model_dump(mode="json", exclude_none=True)
                if selector is not None
                else None
            ),
            run_person_id=run_person_id(envelope),
        )

    @_takes_turns
    async def set_subscription_active(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription_id: UUID,
        is_active: bool,
    ) -> TriggerSubscription:
        """Full-PUT play/pause toggle; touches only local is_active (never is_valid).

        Distinct from /revoke, which drives the provider ti_* / is_valid axis.

        Stopping (``is_active=False``) writes local state first, then attempts the
        provider sync best-effort: a degraded provider must never block a user
        from stopping a firing automation (P0-2), mirroring `delete_subscription`.
        Starting keeps the provider-first order — the enable call must actually
        succeed before the subscription can be trusted to run again.
        """
        existing = await self.dao.fetch_subscription(
            project_id=project_id,
            subscription_id=subscription_id,
        )
        if existing is None:
            raise SubscriptionNotFoundError(subscription_id=str(subscription_id))

        if is_active:
            envelope = await recheck_trigger_principal(
                project_id=project_id, trigger=existing, origin=RunOrigin.SUBSCRIPTION
            )
            await self._check_needs_setup(
                project_id=project_id, trigger=existing, envelope=envelope
            )
            meta = await self._resumed_trigger_meta(
                project_id=project_id,
                user_id=user_id,
                trigger=existing,
                envelope=envelope,
            )
        else:
            meta = existing.meta

        edit = TriggerSubscriptionEdit(
            id=existing.id,
            connection_id=existing.connection_id,
            name=existing.name,
            description=existing.description,
            tags=existing.tags,
            meta=meta,
            data=existing.data,
            flags=existing.flags.model_copy(update={"is_active": is_active}),
        )

        if is_active:
            updated = await self._sync_and_store(
                project_id=project_id, user_id=user_id, existing=existing, edit=edit
            )
        else:
            updated = await self.dao.edit_subscription(
                project_id=project_id,
                user_id=user_id,
                subscription=edit,
            )
            try:
                await self._sync_provider_enabled(
                    project_id=project_id,
                    subscription=existing,
                    is_active=is_active,
                    is_valid=existing.flags.is_valid,
                )
            except Exception as e:  # pylint: disable=broad-exception-caught
                log.warning(
                    "Failed to sync provider disable for subscription %s, "
                    "local stop already applied: %s",
                    subscription_id,
                    composio_log_reason(e),
                )
                await self.dao.mark_subscription_needs_provider_cleanup(
                    project_id=project_id,
                    subscription_id=subscription_id,
                )
        if updated is None:
            raise SubscriptionNotFoundError(subscription_id=str(subscription_id))
        return updated

    async def test_subscription(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        subscription: TriggerSubscriptionCreate,
        principal: PrincipalRef,
    ) -> Optional[TriggerDelivery]:
        """One-shot test: capture the first delivery for this (connection, event),
        then tear down.

        Normally mints a short-lived test subscription and deletes it (including on
        timeout and on any error). If a live subscription already owns the provider
        trigger (the partial-unique index forbids a duplicate active row), capture
        against that existing subscription instead and leave it in place.
        """
        subscription.flags.is_test = True

        owns_created = True
        try:
            created = await self.create_subscription(
                project_id=project_id,
                user_id=user_id,
                subscription=subscription,
                principal=principal,
            )
        except EntityCreationConflict as err:
            # Capture against the exact colliding subscription (project-scoped, non-deleted),
            # not a fuzzy connection+event match that could land on a stale or inactive row.
            trigger_id = (err.conflict or {}).get("trigger_id")
            existing = (
                await self.dao.fetch_subscription_by_trigger_id(
                    project_id=project_id,
                    trigger_id=trigger_id,
                )
                if trigger_id
                else None
            )
            if existing is None:
                raise
            created = existing
            owns_created = False

        # A reused live subscription may already carry past deliveries; capture only
        # a delivery newer than the current latest. A freshly minted test
        # subscription has none, so no baseline is taken and the first delivery wins.
        baseline_id = None
        if not owns_created:
            baseline = await self.dao.query_deliveries(
                project_id=project_id,
                delivery=TriggerDeliveryQuery(subscription_id=created.id),
                windowing=Windowing(limit=1),
            )
            baseline_id = baseline[0].id if baseline else None

        try:
            return await self.dao.poll_delivery_after(
                project_id=project_id,
                subscription_id=created.id,
                baseline_id=baseline_id,
                timeout_seconds=_TEST_TIMEOUT_SECONDS,
            )
        finally:
            if owns_created:
                # A transient provider failure during teardown must not mask a
                # captured result (or a real error from the `try` block) with an
                # unrelated AdapterError raised from `finally`.
                try:
                    await self.cleanup_test_subscription(
                        project_id=project_id,
                        subscription_id=created.id,
                    )
                except AdapterError as e:
                    log.warning(
                        "Failed to clean up test subscription %s: %s",
                        created.id,
                        composio_log_reason(e),
                    )

    @_takes_turns
    async def _set_valid(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        subscription_id: UUID,
        is_valid: bool,
    ) -> TriggerSubscription:
        existing = await self.dao.fetch_subscription(
            project_id=project_id,
            subscription_id=subscription_id,
        )
        if existing is None:
            raise SubscriptionNotFoundError(subscription_id=str(subscription_id))

        edit = TriggerSubscriptionEdit(
            id=existing.id,
            connection_id=existing.connection_id,
            name=existing.name,
            description=existing.description,
            tags=existing.tags,
            meta=existing.meta,
            data=existing.data,
            flags=existing.flags.model_copy(update={"is_valid": is_valid}),
        )

        updated = await self._sync_and_store(
            project_id=project_id, user_id=user_id, existing=existing, edit=edit
        )
        if updated is None:
            raise SubscriptionNotFoundError(subscription_id=str(subscription_id))
        return updated

    # -----------------------------------------------------------------------
    # Schedules
    # -----------------------------------------------------------------------

    @staticmethod
    def _validate_schedule(expr: str) -> None:
        """Reject anything that is not a valid 5-field cron expression (UTC), or
        that fires more often than ``env.triggers.schedule_min_interval_minutes``."""
        if not isinstance(expr, str) or len(expr.split()) != 5:
            raise TriggerScheduleInvalid(
                schedule=expr if isinstance(expr, str) else None,
                reason="not a 5-field cron expression",
            )
        if not croniter.is_valid(expr):
            raise TriggerScheduleInvalid(
                schedule=expr,
                reason="cron expression is not parseable",
            )

        floor = env.triggers.schedule_min_interval_minutes
        gap = TriggersService._smallest_gap_minutes(expr, stop_below=floor)
        if gap is not None and gap < floor:
            raise TriggerScheduleInvalid(
                f"Schedule may run at most once every {floor} minutes, "
                f"but this one runs every {TriggersService._humanize_gap(gap)}.",
                schedule=expr,
                reason=f"fires every {TriggersService._humanize_gap(gap)}, "
                f"below the {floor}-minute minimum",
            )

    # A cron's tightest gap always appears within two days of its FIRST fire: a
    # sub-daily gap needs a multi-valued minute or hour field, and those repeat on
    # every day the day-fields admit. Anchoring on the first fire rather than on the
    # scan's base keeps that true for day-restricted expressions such as
    # "0,1 0 31 1 *", whose only fires sit a month out.
    _SCHEDULE_SCAN_WINDOW_MINUTES = 2 * 24 * 60
    # Backstop against a pathological expression. Two days of every-minute fires is
    # 2880 samples, and the loop exits early the moment it finds a violating gap.
    _SCHEDULE_SCAN_MAX_SAMPLES = 5000

    @staticmethod
    def _smallest_gap_minutes(expr: str, *, stop_below: int) -> Optional[float]:
        """Smallest gap in minutes between two consecutive fires of ``expr``.

        Returns ``None`` when the expression fires at most once inside the scan
        window, which means it is sparser than the window and clears any floor.
        Stops as soon as a gap below ``stop_below`` is found, so a runaway
        expression costs two samples rather than the full window.
        """
        try:
            iterator = croniter(expr, datetime(2024, 1, 1, tzinfo=timezone.utc))
            previous = iterator.get_next(datetime)
        except Exception:  # pylint: disable=broad-exception-caught
            # croniter validated the expression above; a date it cannot resolve
            # (e.g. "0 0 30 2 *") never fires, so there is no cadence to police.
            return None

        horizon = previous + timedelta(
            minutes=TriggersService._SCHEDULE_SCAN_WINDOW_MINUTES
        )
        smallest: Optional[float] = None

        for _ in range(TriggersService._SCHEDULE_SCAN_MAX_SAMPLES):
            try:
                current = iterator.get_next(datetime)
            except Exception:  # pylint: disable=broad-exception-caught
                break
            if current > horizon:
                break
            gap = (current - previous).total_seconds() / 60
            smallest = gap if smallest is None else min(smallest, gap)
            if smallest < stop_below:
                break
            previous = current

        return smallest

    @staticmethod
    def _humanize_gap(minutes: float) -> str:
        """Render a gap for an error message: "1 minute", "5 minutes", "2 hours"."""
        if minutes >= 60 and minutes % 60 == 0:
            hours = int(minutes // 60)
            return f"{hours} hour" if hours == 1 else f"{hours} hours"
        rounded = int(minutes) if float(minutes).is_integer() else round(minutes, 1)
        return f"{rounded} minute" if rounded == 1 else f"{rounded} minutes"

    @staticmethod
    def _align_to_minute_utc(dt: Optional[datetime]) -> Optional[datetime]:
        if dt is None:
            return None
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).replace(second=0, microsecond=0)

    @classmethod
    def _normalize_window(cls, data: TriggerScheduleData) -> None:
        data.start_time = cls._align_to_minute_utc(data.start_time)
        data.end_time = cls._align_to_minute_utc(data.end_time)
        if (
            data.start_time is not None
            and data.end_time is not None
            and data.end_time <= data.start_time
        ):
            raise TriggerScheduleInvalid(
                message="Schedule end_time must be after start_time.",
                schedule=data.schedule,
                reason="empty window",
            )

    @classmethod
    def _normalize_timing(cls, data: TriggerScheduleData) -> None:
        """Validate a cron schedule and its window, or round a one-time `run_at` up
        to the whole minute in UTC. Ticks are whole minutes, so the first tick at or
        after `run_at` does not change, and the one-time event id has no seconds."""
        if data.run_at is None:
            cls._validate_schedule(data.schedule)
            cls._normalize_window(data)
            return
        run_at = data.run_at
        if run_at.tzinfo is None:
            run_at = run_at.replace(tzinfo=timezone.utc)
        # Compare in UTC: Python's equality across zones is false for a time in a
        # repeated daylight saving hour, even for the same instant.
        run_at = run_at.astimezone(timezone.utc)
        floored = cls._align_to_minute_utc(run_at)
        data.run_at = floored if floored == run_at else floored + timedelta(minutes=1)

    async def create_schedule(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        schedule: TriggerScheduleCreate,
        principal: PrincipalRef,
    ) -> TriggerSchedule:
        """`principal` is the creating request's principal: the schedule runs as it."""
        self._normalize_timing(schedule.data)

        artifact_id = await self._validate_references(
            project_id=project_id,
            references=schedule.data.references,
        )
        schedule.meta = await self._confirmed_meta(
            project_id=project_id, trigger=schedule
        )

        return await self.dao.create_schedule(
            project_id=project_id,
            user_id=user_id,
            #
            schedule=schedule,
            principal=principal,
            artifact_id=artifact_id,
        )

    async def fetch_schedule(
        self,
        *,
        project_id: UUID,
        #
        schedule_id: UUID,
    ) -> Optional[TriggerSchedule]:
        return await self.dao.fetch_schedule(
            project_id=project_id,
            schedule_id=schedule_id,
        )

    async def fetch_schedule_including_deleted(
        self,
        *,
        project_id: UUID,
        #
        schedule_id: UUID,
    ) -> Optional[TriggerSchedule]:
        return await self.dao.fetch_schedule_including_deleted(
            project_id=project_id,
            schedule_id=schedule_id,
        )

    async def query_schedules(
        self,
        *,
        project_id: UUID,
        #
        schedule: Optional[TriggerScheduleQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[TriggerSchedule]:
        return await self.dao.query_schedules(
            project_id=project_id,
            schedule=schedule,
            windowing=windowing,
        )

    async def edit_schedule(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        schedule: TriggerScheduleEdit,
        principal: PrincipalRef,
    ) -> Optional[TriggerSchedule]:
        """Full-PUT edit (load the current row, override owned fields). The editor
        (`principal`) becomes the executing principal in the same write."""
        existing = await self.dao.fetch_schedule(
            project_id=project_id,
            schedule_id=schedule.id,
        )
        if existing is None:
            return None

        self._normalize_timing(schedule.data)

        artifact_id = await self._validate_references(
            project_id=project_id,
            references=schedule.data.references,
        )
        schedule.meta = await self._confirmed_meta(
            project_id=project_id, trigger=schedule
        )

        # The target agent follows the edited references.
        return await self.dao.edit_schedule(
            project_id=project_id,
            user_id=user_id,
            schedule=schedule,
            artifact_id=artifact_id,
            principal=principal,
        )

    async def delete_schedule(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        schedule_id: UUID,
    ) -> bool:
        return await self.dao.delete_schedule(
            project_id=project_id,
            user_id=user_id,
            schedule_id=schedule_id,
        )

    async def create_session_schedule(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        schedule_id: UUID,
        event_key: str,
        run_at: datetime,
        session_id: str,
        session_input: TriggerScheduleSessionInput,
        run_envelope: RunEnvelope,
    ) -> TriggerSchedule:
        """Create a hidden one-time schedule that sends `session_input` into the
        existing session `session_id` at `run_at` (rounded up to the minute), with the
        given id. Server code only: no route reaches it.

        It runs with `run_envelope`: its authority and sender, with origin `schedule`,
        `origin_id` = the schedule id, and no `parent_run_id`, `run_id` or
        `approved_by`. `principal_kind` and `principal_id` come from its authority. A
        repeat with the same id creates nothing and returns the first schedule.

        `session_input.content` is the turn's invoke request on `session_id`, and its
        references must name the agent, so the fire checks `RUN_WORKFLOWS` on it."""
        if run_envelope.authority.project_id != project_id:
            raise ValueError("The run envelope belongs to another project.")
        request = WorkflowServiceRequest.model_validate(deepcopy(session_input.content))
        if request.session_id != session_id:
            raise ValueError("The session input's request names another session.")
        if not AGENT_REFERENCE_KEYS.intersection(request.references or {}):
            raise ValueError("The session input's request must name its agent.")
        if request.on_busy is not None:
            raise ValueError("The session input's request must not carry on_busy.")

        envelope = _schedule_envelope(run_envelope, schedule_id=schedule_id)
        target = await resolve_trigger_target(
            self.workflows_service,
            project_id=project_id,
            references=request.references,
            selector=request.selector,
        )
        data = TriggerScheduleData(
            event_key=event_key,
            run_at=run_at,
            session_id=session_id,
            session_input=session_input,
        )
        self._normalize_timing(data)

        schedule = await self.dao.create_schedule_if_absent(
            project_id=project_id,
            user_id=user_id,
            schedule_id=schedule_id,
            schedule=TriggerScheduleCreate(
                data=data,
                flags=TriggerScheduleFlags(is_active=True, is_hidden=True),
                meta=with_confirmed_revision(
                    None, target.revision_id if target is not None else None
                ),
            ),
            principal=envelope.authority.principal,
            run_envelope=envelope,
        )
        if schedule is None:
            raise ValueError("The schedule with this id is gone.")
        if not schedule.flags.is_hidden:
            raise ValueError("The schedule with this id is not a session schedule.")
        return schedule

    async def create_wakeup(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        schedule_id: UUID,
        run_at: datetime,
        session_id: str,
        text: str,
        set_by: TriggerScheduleSetBy,
        run_envelope: RunEnvelope,
        references: Optional[Dict[str, Any]] = None,
    ) -> TriggerSchedule:
        """Create a visible one-time wake-up schedule with the given id that sends
        `text` into the existing session `session_id` at `run_at` (rounded up to the
        minute), as an input of kind `wakeup`. The stored request has no references:
        the fire takes them from the target session and puts the prefix line in front
        of the message. It runs with `run_envelope` as `create_session_schedule` does.
        `references` are the calling turn's when the wake-up goes into the calling
        session: the revision they name is the one the wake-up may run. A repeat with the same id creates nothing and returns
        the first schedule."""
        if run_envelope.authority.project_id != project_id:
            raise ValueError("The run envelope belongs to another project.")
        envelope = _schedule_envelope(run_envelope, schedule_id=schedule_id)
        target = await resolve_trigger_target(
            self.workflows_service, project_id=project_id, references=references
        )
        data = TriggerScheduleData(
            event_key=WAKEUP_EVENT_KEY,
            run_at=run_at,
            session_id=session_id,
            session_input=TriggerScheduleSessionInput(
                kind=PendingInputKind.wakeup,
                content={
                    "session_id": session_id,
                    "data": {
                        "inputs": {"messages": [{"role": "user", "content": text}]}
                    },
                },
                set_by=set_by,
            ),
        )
        self._normalize_timing(data)

        schedule = await self.dao.create_schedule_if_absent(
            project_id=project_id,
            user_id=user_id,
            schedule_id=schedule_id,
            schedule=TriggerScheduleCreate(
                data=data,
                flags=TriggerScheduleFlags(is_active=True, is_hidden=False),
                meta=with_confirmed_revision(
                    None, target.revision_id if target is not None else None
                ),
            ),
            principal=envelope.authority.principal,
            run_envelope=envelope,
        )
        if schedule is None:
            raise ValueError("The schedule with this id is gone.")
        if not schedule_is_wakeup(schedule):
            raise ValueError("The schedule with this id is not a wake-up.")
        return schedule

    async def count_scheduled_wakeups(
        self,
        *,
        project_id: UUID,
        session_id: Optional[str] = None,
    ) -> int:
        return await self.dao.count_scheduled_wakeups(
            project_id=project_id, session_id=session_id
        )

    async def purge_session_schedule(
        self,
        *,
        project_id: UUID,
        #
        schedule_id: UUID,
    ) -> bool:
        """Remove a hidden schedule and its deliveries from the table, by id. A
        schedule that is gone is left as it is (False)."""
        return await purge_hidden_schedule(
            dao=self.dao,
            project_id=project_id,
            schedule_id=schedule_id,
        )

    async def set_schedule_active(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        schedule_id: UUID,
        is_active: bool,
    ) -> TriggerSchedule:
        """Full-PUT play/pause toggle; touches only flags.is_active."""
        existing = await self.dao.fetch_schedule(
            project_id=project_id,
            schedule_id=schedule_id,
        )
        if existing is None:
            raise ScheduleNotFoundError(schedule_id=str(schedule_id))

        if is_active and existing.data.run_at is not None:
            raise TriggerScheduleInvalid(
                message="A one-time schedule cannot be resumed. Set a new one.",
                reason="one-time schedule",
            )

        end = existing.data.end_time
        if is_active and end is not None and datetime.now(timezone.utc) >= end:
            raise TriggerScheduleInvalid(
                message="Cannot start a schedule whose end_time has passed.",
                schedule=existing.data.schedule,
                reason="window ended",
            )

        if is_active:
            envelope = await recheck_trigger_principal(
                project_id=project_id, trigger=existing, origin=RunOrigin.SCHEDULE
            )
            await self._check_needs_setup(
                project_id=project_id, trigger=existing, envelope=envelope
            )
            meta = await self._resumed_trigger_meta(
                project_id=project_id,
                user_id=user_id,
                trigger=existing,
                envelope=envelope,
            )
        else:
            meta = existing.meta

        edit = TriggerScheduleEdit(
            id=existing.id,
            name=existing.name,
            description=existing.description,
            tags=existing.tags,
            meta=meta,
            data=existing.data,
            flags=existing.flags.model_copy(update={"is_active": is_active}),
        )

        updated = await self.dao.edit_schedule(
            project_id=project_id,
            user_id=user_id,
            schedule=edit,
        )
        if updated is None:
            raise ScheduleNotFoundError(schedule_id=str(schedule_id))
        return updated

    async def refresh_schedules(
        self,
        *,
        timestamp: datetime,
        interval: int,
    ) -> bool:
        """Fire every active schedule whose cron matches this tick, then every due
        one-time schedule (`_refresh_one_time_schedules`).

        Mirrors live-eval ``refresh_runs``: point-in-time ``croniter.match`` gate,
        deterministic ``event_id`` per (schedule, tick) for dedup. Commit all recurring
        matches before enqueue and retry pending submissions from earlier refreshes.
        """
        log.info(
            f"[SCHEDULE] Refreshing schedules at {timestamp} every {interval} minute(s)"
        )

        if not timestamp:
            return False

        try:
            schedules = await self.dao.fetch_active_recurring_schedules_with_project()
        except Exception as e:  # pylint: disable=broad-exception-caught
            log.error(f"[SCHEDULE] Error fetching active schedules: {e}", exc_info=True)
            return False

        if self.schedule_enqueuer is None:
            log.warning(
                "[SCHEDULE] Schedule queue is not configured; skipping schedule dispatch"
            )
            return False

        failures = 0
        try:
            pending = await self.dao.fetch_schedule_submissions(
                limit=_MAX_SCHEDULE_RETRIES_PER_REFRESH
            )
        except Exception:
            log.exception("[SCHEDULE] Failed to load pending schedule submissions")
            pending = []
            failures += 1

        current = []
        for project_id, schedule in schedules:
            try:
                end = schedule.data.end_time
                if end is not None and timestamp >= end:
                    await self.set_schedule_active(
                        project_id=project_id,
                        user_id=schedule.created_by_id,
                        schedule_id=schedule.id,
                        is_active=False,
                    )
                    continue

                start = schedule.data.start_time
                if start is not None and timestamp < start:
                    continue

                if not croniter.match(schedule.data.schedule, timestamp):
                    continue

                event_id = f"{schedule.id}:{timestamp.isoformat()}"

                already_seen = await self.dao.dedup_seen_schedule(
                    project_id=project_id,
                    schedule_id=schedule.id,
                    event_id=event_id,
                )
                if already_seen:
                    continue

                submission = self._schedule_submission(
                    project_id=project_id,
                    schedule=schedule,
                    event_id=event_id,
                    timestamp=timestamp.isoformat(),
                )
                if await self.dao.store_schedule_submission(submission=submission):
                    current.append(submission)

            except Exception as e:  # pylint: disable=broad-exception-caught
                failures += 1
                log.error(
                    f"[SCHEDULE] Error refreshing schedule {schedule.id}: {e}",
                    exc_info=True,
                )

        # Commit every match before a slow queue can block the rest of the minute.
        failures += await self._enqueue_recurring(current)

        # `timestamp` is the minute that just ended (the tick time minus the
        # interval), which is right for `croniter.match`. A one-time schedule is due
        # at the tick time itself, so a `run_at` of 15:49 fires at the 15:49 tick.
        one_time_ok = await self._refresh_one_time_schedules(
            timestamp=timestamp + timedelta(minutes=interval)
        )

        failures += await self._enqueue_recurring(pending)
        return failures == 0 and one_time_ok

    @staticmethod
    def _schedule_submission(
        *,
        project_id: UUID,
        schedule: TriggerSchedule,
        event_id: str,
        timestamp: str,
    ) -> TriggerScheduleSubmission:
        event = {
            "metadata": {
                "trigger_slug": schedule.data.event_key,
                "id": event_id,
            },
            "payload": {"timestamp": timestamp},
        }
        return TriggerScheduleSubmission(
            project_id=project_id,
            schedule_id=schedule.id,
            event_id=event_id,
            event=event,
        )

    async def _enqueue_recurring(
        self, submissions: List[TriggerScheduleSubmission]
    ) -> int:
        failures = 0
        for offset in range(0, len(submissions), _SCHEDULE_ENQUEUE_CONCURRENCY):
            batch = submissions[offset : offset + _SCHEDULE_ENQUEUE_CONCURRENCY]
            results = await asyncio.gather(
                *(self._enqueue_submission(item, recurring=True) for item in batch),
                return_exceptions=True,
            )
            failed = sum(isinstance(result, BaseException) for result in results)
            failures += failed
            # A queue outage should cost one batch of timeouts, not one per event.
            if failed == len(batch):
                break
        return failures

    async def _enqueue_submission(
        self, submission: TriggerScheduleSubmission, *, recurring: bool
    ) -> None:
        assert self.schedule_enqueuer is not None
        try:
            await asyncio.wait_for(
                self.schedule_enqueuer.enqueue(submission=submission),
                timeout=_ENQUEUE_TIMEOUT_SECONDS,
            )
            if recurring:
                await self.dao.delete_schedule_submission(
                    project_id=submission.project_id,
                    schedule_id=submission.schedule_id,
                    event_id=submission.event_id,
                )
        except Exception as error:
            log.warning(
                "[SCHEDULE] Enqueue or acknowledgment failed. A retry may duplicate the message.",
                project_id=submission.project_id,
                schedule_id=submission.schedule_id,
                event_id=submission.event_id,
                error_type=type(error).__name__,
            )
            if recurring:
                await self.dao.defer_schedule_submission(submission=submission)
            raise

    async def _refresh_one_time_schedules(self, *, timestamp: datetime) -> bool:
        """Fire every due one-time schedule once: late rather than never.

        `timestamp` is the tick time. Due means `run_at` at or before the earlier of
        the tick and the server's own time, so a tick sent far ahead fires nothing
        early. The DAO leaves out schedules that already have a delivery for their
        event id `<schedule id>:<run_at in ISO form>`, unless that delivery is
        retryable. A schedule still waiting in the task queue has no delivery yet, so a
        later tick queues it again; if two tasks carry the same event id, the
        dispatcher's delivery claim lets one fire.

        First it removes the hidden schedules, and pauses the wake-up schedules, whose
        first fire attempt is older than `_ONE_TIME_SCHEDULE_FIRE_WINDOW`: a fire that
        keeps failing with a retryable error stops, and a hidden fire that stopped
        after its enqueue and before its delete leaves no row behind. A schedule that
        never fired stays.
        """
        due_by = min(
            self._align_to_minute_utc(timestamp),
            self._align_to_minute_utc(datetime.now(timezone.utc)),
        )

        limit = env.triggers.one_time_schedules_max_per_tick
        failures = 0
        try:
            stale = await self.dao.purge_stale_hidden_schedules(
                first_fired_before=datetime.now(timezone.utc)
                - _ONE_TIME_SCHEDULE_FIRE_WINDOW,
                limit=limit,
            )
        except Exception as e:  # pylint: disable=broad-exception-caught
            failures += 1
            stale = []
            log.error(
                f"[SCHEDULE] Error removing stale hidden schedules: {e}", exc_info=True
            )
        for project_id, schedule in stale:
            log_hidden_schedule_purged(project_id=project_id, schedule=schedule)

        # Before the pause: a fire that stored its input and stopped before it wrote
        # its outcome delivered the wake-up, so it is completed, not paused.
        try:
            delivered = await self.dao.complete_delivered_stale_wakeups(
                first_fired_before=datetime.now(timezone.utc)
                - _ONE_TIME_SCHEDULE_FIRE_WINDOW,
                limit=limit,
            )
        except Exception as e:  # pylint: disable=broad-exception-caught
            failures += 1
            delivered = []
            log.error(
                f"[SCHEDULE] Error completing delivered stale wake-up schedules: {e}",
                exc_info=True,
            )
        for project_id, schedule in delivered:
            log.info(
                "[SCHEDULE] Completed delivered stale wake-up schedule",
                schedule_id=str(schedule.id),
                project_id=str(project_id),
                session_id=schedule.data.session_id,
            )

        try:
            paused = await self.dao.pause_stale_wakeup_schedules(
                first_fired_before=datetime.now(timezone.utc)
                - _ONE_TIME_SCHEDULE_FIRE_WINDOW,
                limit=limit,
                error=_WAKEUP_STALE_ERROR,
            )
        except Exception as e:  # pylint: disable=broad-exception-caught
            failures += 1
            paused = []
            log.error(
                f"[SCHEDULE] Error pausing stale wake-up schedules: {e}", exc_info=True
            )
        for project_id, schedule in paused:
            log.info(
                "[SCHEDULE] Paused stale wake-up schedule",
                schedule_id=str(schedule.id),
                project_id=str(project_id),
                session_id=schedule.data.session_id,
            )

        try:
            schedules = await self.dao.fetch_due_one_time_schedules(
                due_by=due_by,
                limit=limit,
            )
        except Exception as e:  # pylint: disable=broad-exception-caught
            log.error(
                f"[SCHEDULE] Error fetching due one-time schedules: {e}", exc_info=True
            )
            return False

        for project_id, schedule in schedules:
            try:
                run_at = _one_time_run_at_text(schedule.data.run_at)
                event_id = f"{schedule.id}:{run_at}"

                log.info(
                    "[SCHEDULE] Dispatching one-time schedule...",
                    project_id=project_id,
                    schedule_id=schedule.id,
                    run_at=run_at,
                )

                submission = self._schedule_submission(
                    project_id=project_id,
                    schedule=schedule,
                    event_id=event_id,
                    timestamp=run_at,
                )
                await self._enqueue_submission(submission, recurring=False)

            except Exception as e:  # pylint: disable=broad-exception-caught
                failures += 1
                log.error(
                    f"[SCHEDULE] Error refreshing one-time schedule {schedule.id}: {e}",
                    exc_info=True,
                )

        return failures == 0

    # -----------------------------------------------------------------------
    # Deliveries
    # -----------------------------------------------------------------------

    async def fetch_delivery(
        self,
        *,
        project_id: UUID,
        #
        delivery_id: UUID,
    ) -> Optional[TriggerDelivery]:
        delivery = await self.dao.fetch_delivery(
            project_id=project_id,
            delivery_id=delivery_id,
        )
        if delivery is None:
            return None
        resolved = await self._with_run_outcomes(
            project_id=project_id, deliveries=[delivery]
        )
        return resolved[0]

    async def query_deliveries(
        self,
        *,
        project_id: UUID,
        #
        delivery: Optional[TriggerDeliveryQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[TriggerDelivery]:
        deliveries = await self.dao.query_deliveries(
            project_id=project_id,
            delivery=delivery,
            windowing=windowing,
        )
        return await self._with_run_outcomes(
            project_id=project_id, deliveries=deliveries
        )

    async def _with_run_outcomes(
        self,
        *,
        project_id: UUID,
        deliveries: List[TriggerDelivery],
    ) -> List[TriggerDelivery]:
        """Show how a detached run ended on its "dispatched" delivery.

        The dispatcher writes `202 dispatched` when the runner accepts a detached run. It has
        no callback for the end of the run, so the stored row never changes after that. The
        end of the run is in `session_executions`: the run id is the first execution id, and a
        run that waited for a person goes on in a child execution (`parent_execution_id`).
        One read of the sessions' executions finds the last one of each run. A settled run
        reads `success` or `failed`; a run that still goes on keeps `dispatched`. The stored
        row does not change.

        Not every child carries the run on: a message queued in the session also starts as a
        child of the execution that just ended. See `_successor` for which children count.
        """
        if self.executions_dao is None:
            return deliveries

        runs: Dict[UUID, Tuple[str, str]] = {}
        for delivery in deliveries:
            if delivery.id is None or delivery.status.message != "dispatched":
                continue
            data = delivery.data
            run_id = (data.result or {}).get("run_id") if data else None
            if data and data.session_id and run_id:
                runs[delivery.id] = (data.session_id, str(run_id))
        if not runs:
            return deliveries

        executions = await self.executions_dao.query_session_executions(
            project_id=project_id,
            session_ids=[session_id for session_id, _ in runs.values()],
        )
        by_id = {(e.session_id, e.execution_id): e for e in executions}
        children: Dict[Tuple[str, str], List[SessionExecutionSettlement]] = {}
        for e in executions:
            if e.parent_execution_id:
                children.setdefault((e.session_id, e.parent_execution_id), []).append(e)

        resolved: List[TriggerDelivery] = []
        for delivery in deliveries:
            run = runs.get(delivery.id) if delivery.id else None
            execution = by_id.get(run) if run else None
            # Follow the run into the execution that carries it on: the continuation after a
            # person answered ("continued"), or the replacement of a lost attempt ("lost").
            # `seen` stops a malformed cycle.
            seen = set()
            while (
                execution is not None
                and execution.terminal_outcome in _HANDED_ON
                and execution.execution_id not in seen
            ):
                seen.add(execution.execution_id)
                successor = _successor(
                    execution,
                    children.get((execution.session_id, execution.execution_id), []),
                    seen,
                )
                if successor is None:
                    break
                execution = successor
            message = (
                _RUN_OUTCOME_STATUS.get(execution.terminal_outcome or "")
                if execution
                else None
            )
            if execution is None or message is None:
                resolved.append(delivery)
                continue
            status_update: Dict[str, Any] = {"message": message}
            if execution.settled_at:
                status_update["timestamp"] = execution.settled_at
            resolved.append(
                delivery.model_copy(
                    update={"status": delivery.status.model_copy(update=status_update)}
                )
            )
        return resolved

    async def write_delivery(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID] = None,
        #
        delivery: TriggerDeliveryCreate,
    ) -> Optional[TriggerDelivery]:
        """Write a delivery row.

        A subscription-scoped delivery routes through the liveness-gated DAO path
        (`write_subscription_delivery_if_live`) — this public service method must
        not reopen the hole that one was added to close (P3-6). No production
        caller today; a schedule-scoped delivery has no equivalent gate to bypass,
        so it still goes straight to `write_delivery`.
        """
        if delivery.subscription_id is not None and delivery.schedule_id is None:
            return await self.dao.write_subscription_delivery_if_live(
                project_id=project_id,
                user_id=user_id,
                delivery=delivery,
            )
        return await self.dao.write_delivery(
            project_id=project_id,
            user_id=user_id,
            delivery=delivery,
        )

    # -----------------------------------------------------------------------
    # Inbound webhook — registration + signature verification
    # -----------------------------------------------------------------------

    async def ensure_webhook_registered(self) -> None:
        """Ensure Composio's delivery webhook exists (startup, herd-safe)."""
        await self.webhook_secret_resolver.resolve()
        await self.webhook_secret_resolver.report_webhook_url()

    @staticmethod
    def _is_fresh(timestamp: str) -> bool:
        """Reject a webhook-timestamp outside the bounded replay window."""
        try:
            sent_at = int(timestamp)
        except ValueError:
            return False
        age = abs(datetime.now(timezone.utc).timestamp() - sent_at)
        return age <= env.composio.webhook_replay_window_seconds

    async def _claim_webhook_id(
        self, webhook_id: str, *, organization_id: Optional[UUID] = None
    ) -> bool:
        """Atomically claim ``webhook_id`` for the replay window; False if already seen.

        Each signing source has its own ids: the shared project, and each organization's
        own project, so one source cannot claim another source's id."""
        engine = get_cache_engine()
        key = (
            f"triggers:composio:org-webhook-seen:{organization_id}:{webhook_id}"
            if organization_id
            else f"triggers:composio:webhook-seen:{webhook_id}"
        )
        claimed = await engine.set(
            key, b"1", nx=True, ex=env.composio.webhook_replay_window_seconds
        )
        return claimed is not None

    async def verify_signature(
        self,
        *,
        body: bytes,
        headers: Mapping[str, str],
        organization_id: Optional[UUID] = None,
    ) -> bool:
        """Verify Composio's HMAC over ``{webhook-id}.{webhook-timestamp}.{body}``.

        Composio follows Standard Webhooks: ``webhook-signature`` holds one or
        more space-separated ``v1,<base64 digest>`` entries, as its SDK's
        ``verify_webhook`` expects.

        On mismatch, refresh the secret once (it rotates if the subscription is
        recreated) and retry before rejecting. Beyond the signature, rejects a
        stale ``webhook-timestamp`` and dedups ``webhook-id`` in Redis (both
        against the same bounded window) so a captured valid request cannot
        replay.
        """
        signature = headers.get("webhook-signature") or headers.get(
            "x-composio-signature"
        )
        # Every refusal names the address it came to: the shared one, or an organization's.
        source = str(organization_id) if organization_id else "shared"
        if not signature:
            log.warning("[TRIGGER SIGNATURE] no signature source=%s", source)
            return False

        webhook_id = headers.get("webhook-id") or ""
        timestamp = headers.get("webhook-timestamp") or ""
        # webhook_id is untrusted header input; truncate + %r so it can't inject newlines or bloat logs.
        safe_webhook_id = webhook_id[:64]
        if not webhook_id or not self._is_fresh(timestamp):
            log.warning(
                "[TRIGGER SIGNATURE] stale or missing timestamp source=%s webhook_id=%r",
                source,
                safe_webhook_id,
            )
            return False

        # Byte-exact signing input: avoids the lossy utf-8 decode for non-utf-8 bodies.
        signed_bytes = f"{webhook_id}.{timestamp}.".encode("utf-8") + body
        provided = [
            part[len("v1,") :] for part in signature.split() if part.startswith("v1,")
        ]
        if not provided:
            log.warning(
                "[TRIGGER SIGNATURE] no v1 signature source=%s webhook_id=%r",
                source,
                safe_webhook_id,
            )
            return False

        verified = False
        # An organization's own webhook is never recreated, so its secret does not rotate
        # and a mismatch needs no second read from Composio.
        refreshes = (False,) if organization_id else (False, True)
        for force_refresh in refreshes:
            # With `organization_id` only that organization's own project's secret
            # verifies, so a valid event names the project it came from.
            secret = await self.webhook_secret_resolver.resolve(
                organization_id=organization_id,
                force_refresh=force_refresh,
            )
            if not secret:
                log.warning("[TRIGGER SIGNATURE] no secret source=%s", source)
                return False
            expected = base64.b64encode(
                hmac.new(secret.encode("utf-8"), signed_bytes, hashlib.sha256).digest()
            ).decode("ascii")

            if any(hmac.compare_digest(expected, sig) for sig in provided):
                verified = True
                break

        if not verified:
            log.warning(
                "[TRIGGER SIGNATURE] no match source=%s webhook_id=%r",
                source,
                safe_webhook_id,
            )
            return False

        if not await self._claim_webhook_id(
            webhook_id, organization_id=organization_id
        ):
            log.warning(
                "[TRIGGER SIGNATURE] replay rejected source=%s webhook_id=%r",
                source,
                safe_webhook_id,
            )
            return False

        return True
