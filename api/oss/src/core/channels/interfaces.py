from datetime import datetime
from abc import ABC, abstractmethod
from typing import Any, Dict, List, Optional, Sequence, Tuple
from uuid import UUID

from oss.src.core.channels.dtos import (
    ChannelAgent,
    ChannelAgentCreate,
    ChannelAgentEdit,
    ChannelAgentQuery,
    ChannelBindingRestore,
    ChannelConnection,
    ChannelConnectionCreate,
    ChannelConnectionEdit,
    ChannelConnectionQuery,
    ChannelDeliveryState,
    ChannelGrant,
    ChannelGrantCreate,
    ChannelGrantEdit,
    ChannelGrantQuery,
    ChannelInboxEvent,
    ChannelInboxEventCreate,
    ChannelInboxEventQuery,
    ChannelInboxTrigger,
    ChannelInboxTriggerCreate,
    ChannelInboxTriggerQuery,
    ChannelOutboxEvent,
    ChannelOutboxEventCreate,
    ChannelOutboxEventData,
    ChannelOutboxEventQuery,
    ChannelPendingChoice,
    ChannelSpace,
    ChannelSpaceCreate,
    ChannelSpaceEdit,
    ChannelSpaceKind,
    ChannelSpaceQuery,
    ChannelThread,
    ChannelThreadCreate,
    ChannelThreadQuery,
    ChannelTriggerState,
)
from oss.src.core.shared.dtos import Status, Windowing


class ChannelsDAOInterface(ABC):
    """Persistence contract for the channels domain."""

    # --- connections ---------------------------------------------------------- #

    @abstractmethod
    async def create_connection(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        connection: ChannelConnectionCreate,
    ) -> ChannelConnection: ...

    @abstractmethod
    async def fetch_connection(
        self,
        *,
        project_id: UUID,
        #
        connection_id: UUID,
    ) -> Optional[ChannelConnection]: ...

    @abstractmethod
    async def edit_connection(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        connection: ChannelConnectionEdit,
    ) -> Optional[ChannelConnection]: ...

    @abstractmethod
    async def archive_connection(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        connection_id: UUID,
    ) -> Optional[ChannelConnection]:
        """Set `deleted_at`/`deleted_by_id` in place -- never a delete.
        Cascades to this connection's own `channel_agents` rows in the same
        transaction; leaves spaces, grants, threads and the event log alone.
        """
        ...

    @abstractmethod
    async def unarchive_connection(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        connection_id: UUID,
        #
        guard_bindings: Dict[UUID, ChannelBindingRestore],
        guard_user_id: Optional[UUID],
    ) -> Optional[ChannelConnection]:
        """Clear `deleted_at`/`deleted_by_id` on this row and restore the bindings
        archived with it, in one transaction: the connection row is locked, then each
        agent of `guard_bindings` in id order (as in `create_agent`), then the bindings.
        A restored active binding comes back off when its agent is private and not
        `guard_user_id`'s, or when it is not in `guard_bindings` with the same
        references (it changed after the read)."""
        ...

    @abstractmethod
    async def delete_connection(
        self,
        *,
        project_id: UUID,
        #
        connection_id: UUID,
    ) -> bool: ...

    @abstractmethod
    async def query_connections(
        self,
        *,
        project_id: UUID,
        #
        connection: Optional[ChannelConnectionQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[ChannelConnection]: ...

    # --- agents ------------------------------------------------------------- #

    @abstractmethod
    async def create_agent(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        agent: ChannelAgentCreate,
        #
        guard_artifact_id: Optional[UUID] = None,
        guard_user_id: Optional[UUID] = None,
        # rollout only: also set the installation's allowed_senders, in the
        # same transaction (the field the previous release reads)
        installation_senders: Optional[List[str]] = None,
    ) -> ChannelAgent:
        """With `guard_artifact_id`, the write transaction first locks that agent's
        artifact, reads its policy uncached and raises `SharedItemNotFound` for a
        private agent whose owner is not `guard_user_id` (the human whose request writes;
        None for any other principal), before it writes the binding (the lock order of
        `set_agent_policy`)."""

    @abstractmethod
    async def fetch_agent(
        self,
        *,
        project_id: UUID,
        #
        agent_id: UUID,
    ) -> Optional[ChannelAgent]: ...

    @abstractmethod
    async def fetch_agent_by_slug(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
        #
        slug: str,
    ) -> Optional[ChannelAgent]:
        """Resolve the sigil. Backed by uq_channel_agents_connection_slug."""
        ...

    @abstractmethod
    async def fetch_default_agent(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
    ) -> Optional[ChannelAgent]:
        """The connection-wide fallback — the last step of the chain.

        Backed by the partial unique index on flags->>'is_default', so this
        returns at most one row by construction rather than by LIMIT 1.
        """
        ...

    @abstractmethod
    async def edit_agent(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        agent: ChannelAgentEdit,
        #
        guard_artifact_id: Optional[UUID] = None,
        guard_user_id: Optional[UUID] = None,
        guard_artifact_ids: Sequence[UUID] = (),
        # rollout only: also set the installation's allowed_senders, in the
        # same transaction (the field the previous release reads)
        installation_senders: Optional[List[str]] = None,
    ) -> Optional[ChannelAgent]:
        """`guard_artifact_id` and `guard_user_id` as in `create_agent`."""

    @abstractmethod
    async def clear_agent_default(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        agent_id: UUID,
    ) -> None:
        """Set only `flags.is_default` to false, in one statement: the binding keeps
        its references and every other flag as they are stored now."""

    @abstractmethod
    async def delete_agent(
        self,
        *,
        project_id: UUID,
        #
        agent_id: UUID,
    ) -> bool: ...

    @abstractmethod
    async def query_agents(
        self,
        *,
        project_id: UUID,
        #
        agent: Optional[ChannelAgentQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[ChannelAgent]: ...

    # --- spaces ------------------------------------------------------------- #

    @abstractmethod
    async def create_space(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        space: ChannelSpaceCreate,
    ) -> ChannelSpace: ...

    @abstractmethod
    async def fetch_space(
        self,
        *,
        project_id: UUID,
        #
        space_id: UUID,
    ) -> Optional[ChannelSpace]: ...

    @abstractmethod
    async def fetch_space_by_key(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
        #
        external_key: UUID,
    ) -> Optional[ChannelSpace]:
        """The routing lookup. None means "never seen before" -- permission is
        decided by grants, not by whether this row exists (see
        get_or_create_space).

        This is the whole reason external_key is a column rather than living
        inside the locator: the unique constraint serves this read.
        """
        ...

    @abstractmethod
    async def get_or_create_space(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        space: ChannelSpaceCreate,
    ) -> ChannelSpace:
        """First-contact space row. Idempotent on
        (project_id, connection_id, external_key): a race between two events
        addressing the same never-seen place returns the same row to both,
        never forking it. Authorises nothing -- that is the grant's job."""
        ...

    @abstractmethod
    async def edit_space(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        space: ChannelSpaceEdit,
    ) -> Optional[ChannelSpace]: ...

    @abstractmethod
    async def delete_space(
        self,
        *,
        project_id: UUID,
        #
        space_id: UUID,
    ) -> bool: ...

    @abstractmethod
    async def query_spaces(
        self,
        *,
        project_id: UUID,
        #
        space: Optional[ChannelSpaceQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[ChannelSpace]: ...

    @abstractmethod
    async def mark_space_backfilled(
        self,
        *,
        project_id: UUID,
        #
        space_id: UUID,
    ) -> Optional[ChannelSpace]:
        """Set flags.is_backfilled after the one-time history fetch.

        Separate from edit_space because the writer is a worker, not a person:
        an operator editing a space must not be able to clear this and trigger a
        refetch, and this write must not clobber a concurrent operator edit.
        """
        ...

    @abstractmethod
    async def set_space_opted_out(
        self,
        *,
        project_id: UUID,
        space_id: UUID,
        opted_out: bool,
        sent_at: datetime,
    ) -> Optional[ChannelSpace]:
        """Set flags.is_opted_out when the person sends STOP or START. Its own
        write for the same reason as `mark_space_backfilled`: the writer is the
        person on the platform, and it must not clobber an operator's edit.

        Fenced on `sent_at`, when the person sent it: a STOP or START sent
        before the last one applied changes nothing and returns None, so a
        delayed or redelivered START can never undo a later STOP. On a tie,
        STOP wins."""
        ...

    @abstractmethod
    async def attach_event_to_space(
        self,
        *,
        project_id: UUID,
        #
        event_id: UUID,
        space_id: UUID,
    ) -> Optional[ChannelInboxEvent]:
        """Set the log coordinate the ingress could not know.

        An inbound event is written before any space is resolved, so `space_id`
        is null until resolve() knows which space the locator names. Idempotent.
        """
        ...

    # --- grants ------------------------------------------------------------- #

    @abstractmethod
    async def create_grant(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        grant: ChannelGrantCreate,
        #
        guard_artifact_ids: Sequence[UUID] = (),
        guard_user_id: Optional[UUID] = None,
    ) -> ChannelGrant:
        """`guard_artifact_ids`: refuse, inside the write, a private agent whose
        owner is not `guard_user_id` (SharedItemNotFound)."""

    @abstractmethod
    async def fetch_grant(
        self,
        *,
        project_id: UUID,
        #
        agent_id: UUID,
        space_id: UUID,
    ) -> Optional[ChannelGrant]:
        """The pair lookup, for policy resolution. Backed by the unique constraint."""
        ...

    @abstractmethod
    async def fetch_default_grant(
        self,
        *,
        project_id: UUID,
        #
        space_id: UUID,
    ) -> Optional[ChannelGrant]:
        """The space's default agent — the middle step of the chain."""
        ...

    @abstractmethod
    async def query_matching_grants(
        self,
        *,
        project_id: UUID,
        agent_id: UUID,
        space_id: UUID,
        kind: ChannelSpaceKind,
    ) -> List[ChannelGrant]:
        """Every rule that could apply to this agent in this space — matching
        by id or by kind. Deny-first evaluation happens in the caller
        (`evaluate_grant_effect`), not here: this is the read, not the
        decision."""
        ...

    @abstractmethod
    async def edit_grant(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        grant: ChannelGrantEdit,
        #
        guard_artifact_ids: Sequence[UUID] = (),
        guard_user_id: Optional[UUID] = None,
    ) -> Optional[ChannelGrant]: ...

    @abstractmethod
    async def delete_grant(
        self,
        *,
        project_id: UUID,
        #
        grant_id: UUID,
        #
        guard_artifact_ids: Sequence[UUID] = (),
        guard_user_id: Optional[UUID] = None,
    ) -> bool: ...

    @abstractmethod
    async def query_grants(
        self,
        *,
        project_id: UUID,
        #
        grant: Optional[ChannelGrantQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[ChannelGrant]: ...

    async def query_recent_senders(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
        limit: int,
    ) -> List[Dict[str, Any]]:
        """The senders of this connection's newest stored messages, newest
        first, one entry per message (`{id, name, username}` as the adapter
        parsed them). For the settings screen's people picker only."""
        raise NotImplementedError

    @abstractmethod
    async def count_grants(
        self,
        *,
        project_id: UUID,
        #
        agent_id: UUID,
    ) -> int:
        """Does this agent have ANY grant? Zero means unrestricted.

        A count rather than a query because the service only needs the
        predicate, and an agent granted in five hundred spaces should not load
        five hundred rows to answer it.
        """
        ...

    # --- threads ------------------------------------------------------------ #

    @abstractmethod
    async def create_thread(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        thread: ChannelThreadCreate,
    ) -> ChannelThread: ...

    @abstractmethod
    async def fetch_current_thread(
        self,
        *,
        project_id: UUID,
        #
        space_id: UUID,
        external_key: Optional[UUID],
        agent_id: UUID,
    ) -> Optional[ChannelThread]:
        """The most recent thread row for this (space, key, agent) triple.

        `ORDER BY created_at DESC LIMIT 1` — the table is append-only and the
        latest row wins, so there is deliberately no unique constraint to
        read against. `external_key` is None when the scope is the space.
        """
        ...

    @abstractmethod
    async def fetch_active_thread(
        self,
        *,
        project_id: UUID,
        #
        space_id: UUID,
        external_key: Optional[UUID],
    ) -> Optional[ChannelThread]:
        """The newest active thread under this key, whichever agent holds it;
        None when no conversation is open there. A reply without a sigil
        continues the conversation that is open, not the default agent's."""
        ...

    @abstractmethod
    async def fetch_threads_awaiting_choice(
        self,
        *,
        project_id: UUID,
        #
        space_id: UUID,
        external_key: Optional[UUID],
    ) -> List[ChannelThread]:
        """The active threads under this key, one for each agent, that have a
        pending choice, newest first."""
        ...

    @abstractmethod
    async def fetch_thread_by_interaction(
        self,
        *,
        project_id: UUID,
        #
        space_id: UUID,
        interaction_id: str,
    ) -> Optional[ChannelThread]:
        """The thread in this space whose pending choice is this interaction, closed
        or not. The newest one, should two threads hold it."""
        ...

    @abstractmethod
    async def has_other_choice_since(
        self,
        *,
        project_id: UUID,
        #
        thread_id: UUID,
        space: ChannelSpace,
        thread_fields: Dict[str, Any],
        since: datetime,
        shown_after: datetime,
    ) -> bool:
        """Does another thread of this conversation have a pending choice, or did
        it get, lose or close one `since`? A closed thread (`!new`) counts too when
        its run asked later: its card came into the chat after `shown_after`.

        A DM is one conversation. In a shared place a thread belongs to it by the
        `thread_fields` of its locator, not by its key (an agent with one session
        for each message has other keys). There, the same place on the project's
        other connections counts too, such as a second Slack app in the channel."""
        ...

    @abstractmethod
    async def query_threads(
        self,
        *,
        project_id: UUID,
        #
        thread: Optional[ChannelThreadQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[ChannelThread]: ...

    @abstractmethod
    async def close_thread(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        thread_id: UUID,
    ) -> Optional[ChannelThread]:
        """Flip flags.is_active on THIS row, in place — never inserts.

        Threads are append-only and get no edit_thread; this mirrors
        transition_inbox_trigger's "update in place by id, never insert" shape.
        """
        ...

    @abstractmethod
    async def set_pending_choice(
        self,
        *,
        project_id: UUID,
        #
        thread_id: UUID,
        pending_choice: Optional[ChannelPendingChoice],
        expected_interaction_id: Optional[str] = None,
        shown: bool = False,
    ) -> Optional[ChannelThread]:
        """Overwrite the thread's single pending-choice slot, in place.
        `shown` stamps `shown_at` with the database clock; the same card
        handled again keeps its first stamp.

        Same "update in place by id, never insert" shape as close_thread. A
        newer choice replaces this field wholesale — that wholesale
        replacement is the entire supersession mechanism: an older token
        stops resolving because it is simply no longer stored anywhere.

        Clearing an expected interaction clears it on every thread of the space
        that holds it, since `!use` copies an open choice.
        """
        ...

    # --- inbox: the log ----------------------------------------------------- #

    @abstractmethod
    async def query_space_inbox_messages(
        self,
        *,
        project_id: UUID,
        space_id: UUID,
        thread_ts: Optional[str] = None,
        before: Optional[Tuple[datetime, Optional[UUID]]] = None,
        limit: int,
    ) -> List[ChannelInboxEvent]:
        """A space's stored messages, newest first by provider time: message
        events only, optionally one thread's, optionally before a time."""

    @abstractmethod
    async def query_space_outbox_messages(
        self,
        *,
        project_id: UUID,
        space_id: UUID,
        thread_ts: Optional[str] = None,
        before: Optional[Tuple[datetime, Optional[UUID]]] = None,
        limit: int,
    ) -> List[Tuple[ChannelOutboxEvent, Optional[str]]]:
        """The bot's sent posts in a space, newest first, each with its
        thread reference."""

    @abstractmethod
    async def search_space_messages(
        self,
        *,
        project_id: UUID,
        space_ids: List[UUID],
        query: str,
        after: Optional[datetime] = None,
        before: Optional[datetime] = None,
        limit: int,
        offset: int = 0,
    ) -> List[ChannelInboxEvent | Tuple[ChannelOutboxEvent, Optional[str]]]:
        """People's stored messages and the bot's sent posts in these spaces
        matching a full-text query, by relevance, then time, then id. A
        person's message is an inbox event; a bot post is its outbox row with
        its thread reference, as the outbox read returns it."""

    @abstractmethod
    async def record_inbox_event(
        self,
        *,
        project_id: UUID,
        #
        event: ChannelInboxEventCreate,
    ) -> Optional[ChannelInboxEvent]:
        """Append to the log. Returns None if already recorded.

        `INSERT ... ON CONFLICT (project_id, connection_id, external_id) DO
        NOTHING ... RETURNING`. None is the dedup contract, not an error: the
        platform redelivered and the caller must not invoke again. Same shape as
        `claim_delivery` in triggers.
        """
        ...

    @abstractmethod
    async def record_inbox_events(
        self,
        *,
        project_id: UUID,
        #
        events: List[ChannelInboxEventCreate],
    ) -> List[ChannelInboxEvent]:
        """Bulk append for backfill — one statement, so `id` order is fetch order.

        This is what makes `origin` sufficient for ordering: the batch is
        written in one pass, in the order the platform returned it.
        """
        ...

    @abstractmethod
    async def attach_space(
        self,
        *,
        project_id: UUID,
        #
        event_id: UUID,
        space_id: UUID,
    ) -> Optional[ChannelInboxEvent]:
        """Set space_id once the event is routed — it is null on arrival."""
        ...

    @abstractmethod
    async def query_events_since(
        self,
        *,
        project_id: UUID,
        #
        space_id: UUID,
        after_event_id: Optional[UUID],
        through_event_id: Optional[UUID] = None,
        #
        limit: Optional[int] = None,
    ) -> List[ChannelInboxEvent]:
        """The backlog read — a drain expressed as a range query.

        `WHERE (origin, id) > (PUSHED, :after_event_id) ORDER BY origin, id`, or
        the whole log when `after_event_id` is None (a thread nobody has
        addressed yet, which reads as "from the beginning"). With
        `through_event_id`, nothing after that PUSHED event: a turn's range
        stops at its own addressing message. Consumes nothing and claims
        nothing: two threads can read the same range concurrently.
        """
        ...

    @abstractmethod
    async def mark_inbox_event_consumed(
        self,
        *,
        project_id: UUID,
        #
        event_id: UUID,
    ) -> Optional[ChannelInboxEvent]:
        """Set flags.is_consumed: the event answered a parked interaction, or was
        dropped as unclear, and is never composed into a turn as conversation.
        Idempotent."""
        ...

    @abstractmethod
    async def query_inbox_events(
        self,
        *,
        project_id: UUID,
        #
        event: Optional[ChannelInboxEventQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[ChannelInboxEvent]: ...

    # --- inbox: the offsets ------------------------------------------------- #

    @abstractmethod
    async def fetch_latest_trigger(
        self,
        *,
        project_id: UUID,
        #
        thread_id: UUID,
        before_event_id: Optional[UUID] = None,
    ) -> Optional[ChannelInboxTrigger]:
        """This agent's consumer offset: the trigger with the latest event
        among those whose turn may have reached the agent. A REFUSED trigger,
        or a FAILED one whose status code is `CHANNEL_TRIGGER_NEVER_SENT`,
        provably never did and does not count, so its messages carry into the
        next turn. Any other FAILED trigger counts: its start may have run.

        With `before_event_id`, only triggers on earlier events: the offset
        for a turn addressed by that event. None means no such turn: read
        from the start.
        """
        ...

    @abstractmethod
    async def record_inbox_trigger(
        self,
        *,
        project_id: UUID,
        #
        trigger: ChannelInboxTriggerCreate,
    ) -> Optional[ChannelInboxTrigger]:
        """Move the offset — one insert per `(thread_id, event_id)`.

        A trigger that waits for a next try (`CHANNEL_TRIGGER_RETRYING`) is taken again
        in the same statement, under its own id and with the new turn id. None when the
        pair is taken otherwise: two workers raced the same addressing and this one
        lost. That is the entire concurrency story inbound; nothing is locked.
        """
        ...

    @abstractmethod
    async def close_waiting_triggers(
        self,
        *,
        project_id: UUID,
        #
        event_id: UUID,
        thread_id: Optional[UUID] = None,
    ) -> None:
        """Fail the event's triggers that still wait for a next try, as never sent. With
        `thread_id`: the waiting triggers of that thread, up to and with this event."""
        ...

    @abstractmethod
    async def transition_inbox_trigger(
        self,
        *,
        project_id: UUID,
        #
        trigger_id: UUID,
        state: ChannelTriggerState,
        status: Optional[Status] = None,
    ) -> Optional[ChannelInboxTrigger]:
        """Record the turn's fate in place, by id — never inserts.

        Same discipline as `update_delivery` in triggers: a post-invoke write
        failure must not manifest as "no row exists" on retry.
        """
        ...

    @abstractmethod
    async def query_inbox_triggers(
        self,
        *,
        project_id: UUID,
        #
        trigger: Optional[ChannelInboxTriggerQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[ChannelInboxTrigger]: ...

    @abstractmethod
    async def count_unstarted_triggers(
        self,
        *,
        project_id: UUID,
        #
        thread_ids: List[UUID],
    ) -> int:
        """The REFUSED triggers of these threads and the FAILED ones that never
        started (`never_sent`, `start_rejected`)."""
        ...

    # --- outbox ------------------------------------------------------------- #

    @abstractmethod
    async def record_outbox_event(
        self,
        *,
        project_id: UUID,
        #
        event: ChannelOutboxEventCreate,
    ) -> ChannelOutboxEvent:
        """Insert at state=CREATED, idempotent on `key`.

        `ON CONFLICT (project_id, key) DO NOTHING ... RETURNING`, falling back to
        a fetch — so a re-run of the outbox worker returns the EXISTING row
        rather than None. Unlike the inbox, the caller needs the row either way:
        it may still have to post it, and it must not fork the message.
        """
        ...

    @abstractmethod
    async def fetch_outbox_event(
        self,
        *,
        project_id: UUID,
        #
        event_id: UUID,
    ) -> Optional[ChannelOutboxEvent]: ...

    @abstractmethod
    async def fetch_outbox_event_by_key(
        self,
        *,
        project_id: UUID,
        #
        key: UUID,
    ) -> Optional[ChannelOutboxEvent]:
        """Find the row for an item without knowing its row id — for the edit path.

        The worker rendering a turn's final answer holds `(thread, turn, item)`
        and so can derive `key`, but it does not hold the `uuid7` id. This is why
        `key` is stored.
        """
        ...

    @abstractmethod
    async def claim_outbox_events(
        self,
        *,
        project_id: Optional[UUID] = None,
        #
        limit: int = 100,
    ) -> List[ChannelOutboxEvent]:
        """The delivery sweep: CREATED rows, oldest first.

        `project_id` is Optional here and only here on the write side, because a
        single sweeper serves every project — the same cross-project shape, and
        the same justification, as `fetch_active_schedules` in triggers.
        """
        ...

    @abstractmethod
    async def claim_outbox_delivery(
        self,
        *,
        project_id: UUID,
        #
        event_id: UUID,
        content: List[Dict[str, Any]],
        claim_ttl_seconds: float,
        overwrite_final: bool = True,
        delivery_key: Optional[str] = None,
        include_held: bool = False,
    ) -> Optional[ChannelOutboxEvent]:
        """Take the right to deliver `content` on this row, atomically.

        A HELD row (a reply kept past the platform's reply window) is only
        claimable with `include_held`, which only the release path passes: a
        redelivered turn must not re-send, or re-hold, a held reply.

        One conditional UPDATE: it succeeds only when the row is not already
        SENT with exactly this content and no other worker holds a live claim
        (status code `sending` with a fresh token in `status.message`, stamped
        less than `claim_ttl_seconds` ago by the database clock). A claim
        older than that belongs to a worker that died mid-post and is taken
        over. With `overwrite_final=False` a row whose sent content is a
        turn's final answer is not claimable, so a late progress edit never
        overwrites the answer. With `delivery_key`, a row whose last attempt
        at that same delivery ended with an unknown outcome (status code
        `delivery_uncertain`, the key in `status.type`) is not claimable: the
        post may already be in the chat. Nor is one the platform refused for
        good (`delivery_refused`, same key): it would refuse it again.

        Returns the claimed row (fresh, so the caller posts or edits against
        the current receipt), or None when another worker owns the delivery.
        The next `transition_outbox_event` releases the claim.
        """
        ...

    @abstractmethod
    async def transition_outbox_event(
        self,
        *,
        project_id: UUID,
        #
        event_id: UUID,
        state: ChannelDeliveryState,
        status: Optional[Status] = None,
        data: Optional[ChannelOutboxEventData] = None,
        claim_token: Optional[str] = None,
    ) -> Optional[ChannelOutboxEvent]:
        """Advance the row in place — SENT with a locator, or FAILED/ABANDONED.

        `data` is how the receipt lands. One posted message is one row for
        its whole life, so this is an update and never an insert.

        With `claim_token` (the `status.message` of a `claim_outbox_delivery`
        row), the update applies only while that claim still holds the row,
        and returns None once another worker has taken it over.
        """
        ...

    @abstractmethod
    async def query_outbox_events(
        self,
        *,
        project_id: UUID,
        #
        event: Optional[ChannelOutboxEventQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[ChannelOutboxEvent]: ...

    # --- ingress: the unscoped reads ----------------------------------------- #

    @abstractmethod
    async def query_active_connections(
        self,
        *,
        channel: str,
    ) -> List[Tuple[UUID, ChannelConnection]]:
        """Every active, verified, not archived connection of one channel, as
        (project_id, connection) pairs. Cross-project on purpose: the Discord
        socket loop holds one socket per connection in every project, as the
        schedule tick reads every project's active schedules
        (`fetch_active_recurring_schedules_with_project` in triggers). Credentials are
        not resolved here."""
        ...

    @abstractmethod
    async def get_project_and_connection_by_external_key(
        self,
        *,
        channel: str,
        external_key: UUID,
        include_archived: bool = False,
    ) -> Optional[Tuple[UUID, UUID]]:
        """Resolve a connection's composed identity to (project_id, connection_id).

        Archived rows are skipped unless `include_archived`: ingress must not
        route to a disconnected connection, but the unique key covers archived
        rows, so the create paths look them up to restore rather than collide.

        Deliberately cross-project, like `query_active_connections`. An inbound
        platform event carries no tenant, so this lookup *recovers* the project
        before anything else can be scoped. Exactly the shape and the
        justification of `get_project_and_subscription_by_trigger_id` in
        triggers. Backed by `uq_channel_connections_external_key`, so this
        returns at most one row by constraint — no `LIMIT 1` to hide a
        violation behind.
        """
        ...
