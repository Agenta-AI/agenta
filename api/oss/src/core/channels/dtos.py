from datetime import datetime
from enum import Enum
from typing import Any, Dict, List, Literal, Optional, Set
from uuid import UUID

from pydantic import BaseModel, Field, field_validator, model_validator

from oss.src.core.sessions.types import SessionReference
from oss.src.core.sharing.types import SharedItemNotFound
from oss.src.core.shared.dtos import (
    Header,
    Identifier,
    Lifecycle,
    Metadata,
    Reference,
    Slug,
    Status,
    Windowing,
)


# ---------------------------------------------------------------------------
# Enums
# ---------------------------------------------------------------------------


class ChannelSpaceKind(str, Enum):
    PRIVATE = "private"
    GROUP = "group"
    TOPIC = "topic"


class ChannelSpaceMembership(str, Enum):
    """Whether the bot is in a discovered space, and if not, who can put it
    there. Unset where the platform reports no membership."""

    MEMBER = "member"
    JOINABLE = "joinable"  # the bot joins when the space is added
    INVITE_REQUIRED = "invite_required"  # a member must invite the bot


class ChannelEventKind(str, Enum):
    """The two kinds of thing an agent can be addressed by."""

    MESSAGE = "message"
    ACTION = "action"  # button click, reaction


class ChannelEventOrigin(str, Enum):
    """Who initiated the transfer — and therefore where the row sorts.

    Declared oldest-first: PULLED rows predate every PUSHED row, so
    `ORDER BY origin, id` is the log's true sequence.
    """

    PULLED = "pulled"  # we asked the platform for it (the history API)
    PUSHED = "pushed"  # the platform delivered it to our ingress


class ChannelTriggerKind(str, Enum):
    MENTION = "mention"
    COMMAND = "command"
    ACTION = "action"  # button, reaction, delegation


class ChannelSessionScope(str, Enum):
    THREAD = "thread"
    MESSAGE = "message"


# narrowest last; precedence picks the highest index any level stated
SESSION_SCOPE_ORDER = [ChannelSessionScope.THREAD, ChannelSessionScope.MESSAGE]


class ChannelPolicyLevel(str, Enum):
    CAPABILITY = "capability"  # the outermost; not editable
    CHANNEL = "channel"  # per-channel defaults
    AGENT = "agent"
    SPACE = "space"
    GRANT = "grant"


class ChannelTriggerState(str, Enum):
    """The fate of one turn. STARTED, not RUNNING: this column records what we
    did, not what is happening elsewhere."""

    STARTED = "started"  # we minted a turn and handed it to invoke
    SETTLED = "settled"  # the turn finished; the offset stands
    REFUSED = "refused"  # not granted, no agent, or an overlapping turn
    FAILED = "failed"


# The status code of a FAILED trigger whose start provably never reached the
# workflow service. Only such a turn, or a REFUSED one, leaves the offset where
# it was; any other failure may have run, so the next turn moves past it.
CHANNEL_TRIGGER_NEVER_SENT = "never_sent"
# The status code of a FAILED trigger whose start the workflow service itself
# answered with a failure. The turn never ran; the offset rule stays the default.
CHANNEL_TRIGGER_START_REJECTED = "start_rejected"
# The status code of a STARTED trigger whose start never reached the workflow service and
# whose next try waits. It counts for the offset, so a newer message does not carry this
# one along; only this trigger can be claimed again.
CHANNEL_TRIGGER_RETRYING = "retrying"


class ChannelDeliveryState(str, Enum):
    """Where one outbound message is in its life. CREATED, not PENDING: the row
    is inserted before the post is attempted."""

    CREATED = "created"  # row written, post not yet attempted
    SENT = "sent"  # the platform acknowledged; locator held
    FAILED = "failed"  # terminal after retries
    ABANDONED = "abandoned"  # we stopped trying — access revoked mid-thread
    # not sent, and kept: the platform would refuse it now (WhatsApp's 24-hour
    # reply window closed). Sent when the person next writes in the thread.
    HELD = "held"


class ChannelKeyGrain(str, Enum):
    CONNECTION = "connection"
    SPACE = "space"
    THREAD = "thread"


class ChannelGrantEffect(str, Enum):
    ALLOW = "allow"
    DENY = "deny"


# ---------------------------------------------------------------------------
# Capability declaration
#
# Fetched from the adapter, normalised by core, never trusted.
# ---------------------------------------------------------------------------


class ChannelProtocol(BaseModel):
    versions: List[str] = Field(default_factory=list)


class ChannelSigils(BaseModel):
    agent: Optional[str] = None
    command: Optional[str] = None


class ChannelNativeCommands(BaseModel):
    native: bool = False
    # a platform can offer commands that do not work where you need them
    in_conversation: bool = False


class ChannelAddressing(BaseModel):
    sigils: ChannelSigils = Field(default_factory=ChannelSigils)
    mention: bool = False
    commands: ChannelNativeCommands = Field(default_factory=ChannelNativeCommands)


class ChannelSpacesSupport(BaseModel):
    private: bool = False
    group: bool = False
    topic: bool = False


class ChannelConversation(BaseModel):
    # vocabulary is {"thread", "space"} — ChannelKeyGrain, not the
    # policy-level ChannelSessionScope ({"thread", "message"}); a platform
    # with no threads degenerates to "space", never to "message"
    units: List[ChannelKeyGrain] = Field(default_factory=list)
    # applies when no policy level states a session_scope; must be in units
    default: ChannelKeyGrain = ChannelKeyGrain.SPACE
    # Seconds after the person's last message during which a reply may be
    # sent; 0 means no window. Past it, replies are held (WhatsApp: 24 hours).
    reply_window_seconds: int = 0
    # A bare STOP (or UNSUBSCRIBE) opts the person out of this space until they
    # send START. Declared by platforms whose rules require it (WhatsApp).
    opt_out: bool = False


class ChannelFillMode(BaseModel):
    supported: bool = False
    # informational: names what an operator must grant; core does not interpret
    requires_permission: Optional[str] = None


class ChannelFill(BaseModel):
    backfill: ChannelFillMode = Field(default_factory=ChannelFillMode)
    forwardfill: ChannelFillMode = Field(default_factory=ChannelFillMode)


class ChannelControls(BaseModel):
    update: bool = False
    ephemeral: bool = False
    # How a running turn shows: "message" posts a "Thinking…" message;
    # "native" uses only the platform's own typing signal, for platforms that
    # cannot remove a message once sent (WhatsApp).
    indicator: Literal["message", "native"] = "message"
    # Whether a running turn also shows the name of each tool it uses, through
    # the adapter's `post_step`. Only without `update`: an edited message already
    # shows progress.
    steps: bool = False
    # Whether "Thinking…" or a step makes the platform show a finished or waiting
    # conversation as active again. Core then never posts one after the end of its
    # run.
    progress_reopens: bool = False
    # Whether the platform itself shows that a person asked for a stop. The stop
    # command then posts nothing while the run ends.
    stop_shown: bool = False


class ChannelButtons(BaseModel):
    supported: bool = False
    max: int = 0


class ChannelText(BaseModel):
    format: Literal["markdown", "plain", "html"] = "plain"
    max_chars: int = 0


class ChannelFileDirection(BaseModel):
    supported: bool = False
    max_bytes: int = 0


class ChannelFiles(BaseModel):
    send: ChannelFileDirection = Field(default_factory=ChannelFileDirection)
    receive: ChannelFileDirection = Field(default_factory=ChannelFileDirection)


class ChannelRendering(BaseModel):
    controls: ChannelControls = Field(default_factory=ChannelControls)
    buttons: ChannelButtons = Field(default_factory=ChannelButtons)
    text: ChannelText = Field(default_factory=ChannelText)
    files: ChannelFiles = Field(default_factory=ChannelFiles)


class ChannelIdentity(BaseModel):
    scope: Optional[str] = None
    stable: bool = False
    # the field set compose_external_key reads, per grain
    keys: Dict[ChannelKeyGrain, List[str]] = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# Setup declaration
#
# Three slots, any of them empty: instructions we give, a document we
# generate, fields we ask for. Empty is a declaration, not a special case —
# Agenta fills none, Slack fills all three. `fields` is what the form
# renders; what is stored and valid is the CHANNEL_SECRET discriminator's
# job, so this list restates no type.
# ---------------------------------------------------------------------------


class ChannelSetupField(BaseModel):
    name: str
    label: str
    secret: bool = False
    required: bool = True
    help: Optional[str] = None
    # A regex the trimmed value must match; enforced on create, and offered to
    # the form so it can say so before submitting.
    pattern: Optional[str] = None
    pattern_error: Optional[str] = None


class ChannelSetupDoc(BaseModel):
    """What `build_setup_document` generates, request-url-dependent and so
    never baked into the static capability declaration. A `zip` document
    carries the archive bytes base64-encoded in `content`."""

    format: str
    content: str
    filename: Optional[str] = None
    link: Optional[str] = None


class ChannelSetupIdentity(BaseModel):
    """How the app an operator creates from the setup document presents
    itself on the platform. Every field is optional; the adapter fills the
    gaps and fits each value to the platform's limits."""

    name: Optional[str] = None
    description: Optional[str] = None
    # the name people mention the bot by, without the "@"
    handle: Optional[str] = None


class ChannelSetup(BaseModel):
    instructions: List[str] = Field(default_factory=list)
    document: Optional[ChannelSetupDoc] = None
    fields: List[ChannelSetupField] = Field(default_factory=list)
    # true when the deployment has configured a hosted app for this channel --
    # the one-click install button is offered only when this is true
    hosted_available: bool = False


class ChannelPeopleSupport(BaseModel):
    """What the settings screen's people picker can ask the platform for."""

    # the whole workspace people list (Slack users.list)
    directory: bool = False
    # one member by exact email (Slack users.lookupByEmail)
    email_lookup: bool = False


class ChannelCapabilities(BaseModel):
    channel: str
    protocol: ChannelProtocol = Field(default_factory=ChannelProtocol)
    #
    addressing: ChannelAddressing = Field(default_factory=ChannelAddressing)
    spaces: ChannelSpacesSupport = Field(default_factory=ChannelSpacesSupport)
    conversation: ChannelConversation = Field(default_factory=ChannelConversation)
    fill: ChannelFill = Field(default_factory=ChannelFill)
    rendering: ChannelRendering = Field(default_factory=ChannelRendering)
    identity: ChannelIdentity = Field(default_factory=ChannelIdentity)
    setup: ChannelSetup = Field(default_factory=ChannelSetup)
    people: ChannelPeopleSupport = Field(default_factory=ChannelPeopleSupport)
    #
    commands: List[str] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Flags
# ---------------------------------------------------------------------------


class ChannelConnectionFlags(BaseModel):
    is_active: bool = True
    # set once verification (a real call against the platform) succeeds;
    # an unverified connection is configured but not yet routable
    is_verified: bool = False
    # the app is ours (OAuth install), not the customer's (pasted credentials);
    # decides which secret the adapter verifies signatures against
    is_hosted: bool = False


class ChannelAgentFlags(BaseModel):
    is_active: bool = True
    # the connection-wide fallback, used when there is no sigil and the space
    # names no default; at most one per connection
    is_default: bool = False


class ChannelSpaceFlags(BaseModel):
    is_active: bool = True
    # the one-time fetch happened here, including when it returned nothing
    is_backfilled: bool = False
    # the person sent STOP; nothing is answered until they send START
    is_opted_out: bool = False


class ChannelGrantFlags(BaseModel):
    # this agent answers this space when no sigil names anyone;
    # at most one per space
    is_default: bool = False


class ChannelThreadFlags(BaseModel):
    is_active: bool = True  # closed by !new, or by the space going inactive


class ChannelInboxEventFlags(BaseModel):
    # consumed as a control answer (an approval's typed reply or its button
    # click): it went to the parked interaction, or was dropped as unclear, so it
    # is never sent to the agent as conversation
    is_consumed: bool = False


class ChannelInboxTriggerFlags(BaseModel):
    # did THIS turn's input include fetched history?
    is_backfilled: bool = False


class ChannelOutboxEventFlags(BaseModel):
    """Empty today, same reason as the inbox event flags."""


# ---------------------------------------------------------------------------
# Policy
# ---------------------------------------------------------------------------


class ChannelPolicy(BaseModel):
    """What one level STATED. Every field optional; None means no opinion."""

    triggers: Optional[Set[ChannelTriggerKind]] = None
    session_scope: Optional[ChannelSessionScope] = None
    backfill: Optional[bool] = None
    forwardfill: Optional[bool] = None


class ChannelEffectivePolicy(BaseModel):
    """What the intersection DECIDED. Every field present, none optional."""

    triggers: Set[ChannelTriggerKind]
    session_scope: ChannelSessionScope
    backfill: bool
    forwardfill: bool
    decided_by: Dict[str, ChannelPolicyLevel]


# ---------------------------------------------------------------------------
# Data payloads
# ---------------------------------------------------------------------------


# The reference families the workflows service resolves at run time. A key
# outside this set hydrates nothing, and the agent fails on its first turn
# with "no runnable service URL" -- so refuse it at write time instead.
RESOLVABLE_AGENT_REFERENCE_KEYS = frozenset(
    {
        "workflow",
        "workflow_variant",
        "workflow_revision",
        "application",
        "application_variant",
        "application_revision",
    }
)


def channel_agent_references(
    references: Dict[str, Reference],
) -> List[SessionReference]:
    """A binding's references as the flat, keyed list `resolve_agent_artifact_id`
    reads, in both families (`workflow*` and `application*`). A binding that names no
    agent key names no agent it may run: it is refused with `SharedItemNotFound`,
    never read as "no agent"."""

    keyed = [
        SessionReference(key=key, id=ref.id, slug=ref.slug, version=ref.version)
        for key, ref in references.items()
        if key in RESOLVABLE_AGENT_REFERENCE_KEYS
    ]
    if not keyed:
        raise SharedItemNotFound()
    return keyed


class ChannelAgentToolSettings(BaseModel):
    """What the channel agent tools may do through this bot. Permissive by
    default: a bot saved before this block existed reads as these values."""

    # send_channel_message may post to any destination of this bot; replies
    # inside the conversation that woke the agent are not affected
    can_post_outside_conversation: bool = True
    # the space keys read and search may cover; None is every channel the bot
    # is in, [] turns read and search off. Keys, not row ids: the settings page
    # picks from discovered channels, which have no row until first contact.
    readable_space_keys: Optional[List[UUID]] = None


class ChannelAudienceLabel(BaseModel):
    """How the settings screen shows one person. Display only: the check never
    reads it, so a stale name never lets the wrong person in."""

    name: Optional[str] = None
    email: Optional[str] = None


class ChannelAgentAudience(BaseModel):
    """Whom this agent answers on its connection. Empty `senders` is everyone.
    Platform user ids (a Slack member id, a Telegram user id), as strings."""

    senders: List[str] = Field(default_factory=list)
    labels: Dict[str, ChannelAudienceLabel] = Field(default_factory=dict)

    @field_validator("senders", mode="before")
    @classmethod
    def _ids_as_strings(cls, value: Any) -> Any:
        # Telegram ids arrive as numbers from older rows and some clients; the
        # check compares strings. Nulls and blanks are dropped, repeats kept once.
        if isinstance(value, list):
            ids = [str(item).strip() for item in value if item is not None]
            return list(dict.fromkeys(item for item in ids if item))
        return value

    def admits(self, sender_id: Optional[Any]) -> bool:
        if not self.senders:
            return True
        return sender_id is not None and str(sender_id) in self.senders


# the most people a create or an edit may send; stored lists are not capped, so a
# list copied by the migration stays readable
MAX_AUDIENCE_SENDERS = 1000


def _check_audience_size(audience: Optional[ChannelAgentAudience]) -> None:
    if audience is not None and len(audience.senders) > MAX_AUDIENCE_SENDERS:
        raise ValueError(
            f"audience.senders holds at most {MAX_AUDIENCE_SENDERS} people"
        )


class ChannelAgentData(BaseModel):
    references: Dict[str, Reference]  # the bound workflow/variant/revision
    policy: Optional[ChannelPolicy] = None
    tools: ChannelAgentToolSettings = Field(default_factory=ChannelAgentToolSettings)
    audience: ChannelAgentAudience = Field(default_factory=ChannelAgentAudience)

    @field_validator("references")
    @classmethod
    def _references_must_be_resolvable(
        cls, references: Dict[str, Reference]
    ) -> Dict[str, Reference]:
        unknown = sorted(set(references) - RESOLVABLE_AGENT_REFERENCE_KEYS)
        if unknown:
            raise ValueError(
                f"references key(s) {unknown} cannot be resolved into a runnable "
                f"agent; use one of {sorted(RESOLVABLE_AGENT_REFERENCE_KEYS)}"
            )
        if not references:
            raise ValueError(
                "references must name the workflow the agent runs; use one of "
                f"{sorted(RESOLVABLE_AGENT_REFERENCE_KEYS)}"
            )
        # The runtime accepts one reference family per run (see
        # WorkflowsService._validate_execution_reference_families); an agent
        # bound to two would save fine and fail on its first turn.
        families = sorted({key.split("_", 1)[0] for key in references})
        if len(families) > 1:
            raise ValueError(
                "references must belong to one family (workflow or application), "
                f"not {families}"
            )
        return references


class ChannelBindingRestore(BaseModel):
    """An active binding a connection restore brings back, as the restore read it: its
    references, and the agent they resolve to (None when they resolve to no agent)."""

    references: Dict[str, Reference]
    artifact_id: Optional[UUID] = None


class ChannelSpaceData(BaseModel):
    external_locator: Dict[str, Any]  # the platform's own fields
    policy: Optional[ChannelPolicy] = None


class ChannelGrantData(BaseModel):
    policy: Optional[ChannelPolicy] = None


class ChannelPendingChoiceItem(BaseModel):
    """One rendered option. `label` is the agent's own words; `token` is
    ours and never shown -- it is what a click's `value` and a numbered
    reply's resolved position both collapse to."""

    label: str
    token: str


class ChannelPendingChoice(BaseModel):
    """The thread's single open question. Written wholesale by the outbox
    each time a choice renders -- a newer one replaces this field entirely,
    which is what makes an older token stop resolving without any separate
    expiry bookkeeping."""

    choices: List[ChannelPendingChoiceItem]
    # before the send, so never a limit for answers: that is `shown_at`
    posted_at: datetime
    # when the platform accepted the card, None until then: an answer that names
    # no card (a typed "Approve" or "1") counts only if it was written later
    shown_at: Optional[datetime] = None
    # the parked session interaction this choice answers, when it is an
    # approval card: the answer goes to the sessions respond path, and no
    # new turn opens
    interaction_id: Optional[str] = None
    # the same interaction's id in the session's records; the widget shows that step
    interaction_token: Optional[str] = None
    outbox_event_id: Optional[UUID] = None


class ChannelThreadData(BaseModel):
    # tracks the nullable external_key column: absent together, present together
    external_locator: Optional[Dict[str, Any]] = None
    # lives in this JSON blob rather than its own column -- no migration to
    # add a field here, and "newest wins" is exactly "this field is single-slot"
    pending_choice: Optional[ChannelPendingChoice] = None


# Defensive, not exhaustive: the union of every channel's own secret field
# names would need the adapter registry, which a leaf DTO must not import.
_REDACTED_CREDENTIAL_FIELDS = {
    "bot_token",
    "signing_secret",
    "webhook_secret",
    "access_token",
    "app_secret",
    "client_secret",
}
_REDACTED_VALUE = "[REDACTED]"


def _redact_credentials(value: Any) -> Any:
    """A platform that echoes a credential back would otherwise put it in
    our log; strip known field names wherever they appear, recursively."""

    if isinstance(value, dict):
        return {
            key: (
                _REDACTED_VALUE
                if isinstance(key, str) and key.lower() in _REDACTED_CREDENTIAL_FIELDS
                else _redact_credentials(val)
            )
            for key, val in value.items()
        }
    if isinstance(value, list):
        return [_redact_credentials(item) for item in value]
    return value


class ChannelInboxEventProcessed(BaseModel):
    """What core reads. The adapter's normalisation of the platform's payload."""

    content: List[Dict[str, Any]]  # normalised parts
    sender: Dict[str, Any]  # platform user, pre-identity-link
    # the platform's own time and reference for this message (Slack `ts`,
    # Telegram `date` and `message_id`): the channel read tool orders by the
    # first and matches the bot's own posts by the second
    sent_at: Optional[datetime] = None
    message_ref: Optional[str] = None
    # the message this one replies to, where the platform names it
    quoted_ref: Optional[str] = None
    # facts the sender's side supplied about where the message came from (the
    # embed's host page); shown to the model as provided, never verified
    context: Optional[Dict[str, Any]] = None
    # what the chat in Agenta shows for this message, where `content` is a text
    # that the platform wrote for the agent (Linear's prompt for an issue). It
    # becomes the turn's `display_content` when one person wrote the turn.
    display_content: Optional[str] = None

    @field_validator("content", "sender", "context", mode="after")
    @classmethod
    def _redact(cls, value):
        return _redact_credentials(value)


class ChannelInboxEventData(BaseModel):
    external_locator: Dict[str, Any]
    processed: ChannelInboxEventProcessed
    # the adapter's classification, carried through so a get-or-create space
    # knows its kind without re-parsing the platform payload
    space_kind: Optional[ChannelSpaceKind] = None
    # the adapter's verdict on whether the message spoke to the bot (an
    # app_mention, a sigil): the trigger gate reads it at dispatch
    addressed: Optional[bool] = None
    # raw:            Optional[Dict[str, Any]] = None


class ChannelOutboxEventData(BaseModel):
    external_locator: Optional[Dict[str, Any]] = None  # the receipt
    processed: Optional[Dict[str, Any]] = None  # the request we posted
    # raw:            Optional[Dict[str, Any]] = None

    @field_validator("processed", mode="after")
    @classmethod
    def _redact(cls, value):
        return _redact_credentials(value) if value is not None else value


# ---------------------------------------------------------------------------
# Connections
#
# Own table, not a row shared with tools/triggers: `channel` is a plain
# registry key and `external_key` is the uuid5 composed at CONNECTION grain.
# `data` stays a loose bag (locator, credential reference, per-install
# capability override, setup state) — adapters read it the same way they read
# any other connection payload.
# ---------------------------------------------------------------------------


class ChannelConnection(Identifier, Slug, Lifecycle, Header, Metadata):
    channel: str
    external_key: UUID
    #
    data: Optional[Dict[str, Any]] = None
    status: Optional[Status] = None
    flags: ChannelConnectionFlags = Field(default_factory=ChannelConnectionFlags)


class ChannelConnectionCreate(Slug, Header, Metadata):
    channel: str
    # derived, never taken from the caller — the service composes it from the
    # locator once verification discovers what it must, so a caller cannot
    # know it and anything sent here is overwritten. During
    # `verify_connection` it is set only for a stored connection.
    external_key: Optional[UUID] = None
    #
    # the plain, non-secret bucket: locator fields (Telegram's chat id, the
    # bridge's own `source`), and the bridge's `delivery_url` -- where we
    # call, not who is calling us, so it is not a credential and never rides
    # `credentials` / a vault-stored secret
    data: Optional[Dict[str, Any]] = None
    # raw field values for the declared setup fields; verified, written to a
    # CHANNEL_SECRET row, and never persisted on this row or echoed back
    credentials: Optional[Dict[str, Any]] = None
    flags: ChannelConnectionFlags = Field(default_factory=ChannelConnectionFlags)


class ChannelConnectionEdit(Identifier, Header, Metadata):
    """An edit names what changes. Every field is optional, and an omitted
    field keeps its stored value: the service layers the fields the caller
    sent over the existing row (`data` merges key by key) before the write.
    A plain rename once nulled the whole data blob and bricked the connection
    (F98)."""

    # channel and external_key are dropped: repointing a connection at a
    # different installation is a different row, not an edit of this one.
    slug: Optional[str] = None
    data: Optional[Dict[str, Any]] = None
    # present only to rotate: re-verified, then replaces the secret row's
    # contents without moving external_key
    credentials: Optional[Dict[str, Any]] = None
    flags: Optional[ChannelConnectionFlags] = None


class ChannelConnectionQuery(BaseModel):
    channel: Optional[str] = None
    slug: Optional[str] = None


class ChannelConnectionQueryRequest(BaseModel):
    connection: Optional[ChannelConnectionQuery] = None
    windowing: Optional[Windowing] = None


# ---------------------------------------------------------------------------
# Agents
# ---------------------------------------------------------------------------


class ChannelAgent(Identifier, Slug, Lifecycle, Header, Metadata):
    connection_id: UUID
    #
    data: ChannelAgentData
    flags: ChannelAgentFlags = Field(default_factory=ChannelAgentFlags)


class ChannelAgentCreate(Slug, Header, Metadata):
    connection_id: UUID
    #
    data: ChannelAgentData
    flags: ChannelAgentFlags = Field(default_factory=ChannelAgentFlags)


class ChannelAgentDataEdit(BaseModel):
    """`ChannelAgentData` for an edit: both fields optional, and an omitted one
    keeps its stored value. `policy: null` clears the policy on purpose."""

    references: Optional[Dict[str, Reference]] = None
    policy: Optional[ChannelPolicy] = None
    tools: Optional[ChannelAgentToolSettings] = None
    # replaced whole when sent: the list and its labels change together
    audience: Optional[ChannelAgentAudience] = None

    @model_validator(mode="before")
    @classmethod
    def _accept_full_data(cls, value: Any) -> Any:
        # a caller holding a complete ChannelAgentData may pass it as the edit
        if isinstance(value, ChannelAgentData):
            return value.model_dump()
        return value

    @model_validator(mode="after")
    def _reject_explicit_null_references(self) -> "ChannelAgentDataEdit":
        # omitting references keeps the stored ones; sending `references: null`
        # would wipe the agent's only runnable target, which the merged
        # ChannelAgentData then rejects as a confusing downstream error. Refuse
        # it here, at the edit boundary. `policy: null` stays allowed (it clears).
        if "references" in self.model_fields_set and self.references is None:
            raise ValueError(
                "references cannot be null on an edit; omit it to keep the "
                "stored workflow, or name a new one"
            )
        if "tools" in self.model_fields_set and self.tools is None:
            raise ValueError(
                "tools cannot be null on an edit; omit it to keep the stored "
                "settings, or send the fields to change"
            )
        if "audience" in self.model_fields_set and self.audience is None:
            raise ValueError(
                "audience cannot be null on an edit; send an empty senders "
                "list to answer everyone"
            )
        return self

    @field_validator("references")
    @classmethod
    def _references_must_be_resolvable(
        cls, references: Optional[Dict[str, Reference]]
    ) -> Optional[Dict[str, Reference]]:
        if references is None:
            return None
        return ChannelAgentData._references_must_be_resolvable(references)


class ChannelAgentEdit(Identifier, Header, Metadata):
    """Same contract as the connection edit: an omitted field keeps its stored
    value. A policy-only agent edit once reset `is_default` and muted the whole
    connection (F91)."""

    data: Optional[ChannelAgentDataEdit] = None
    flags: Optional[ChannelAgentFlags] = None


class ChannelAgentQuery(BaseModel):
    connection_id: Optional[UUID] = None
    slug: Optional[str] = None
    include_archived: Optional[bool] = Field(
        default=None,
        description=(
            "When `true`, include archived bindings and bindings of archived "
            "connections. Defaults to `false`."
        ),
    )


# ---------------------------------------------------------------------------
# Spaces
# ---------------------------------------------------------------------------


class ChannelSpace(Identifier, Lifecycle, Header, Metadata):
    connection_id: UUID
    kind: ChannelSpaceKind
    external_key: UUID
    #
    data: ChannelSpaceData
    flags: ChannelSpaceFlags = Field(default_factory=ChannelSpaceFlags)


class ChannelSpaceCreate(Header, Metadata):
    connection_id: UUID
    kind: ChannelSpaceKind
    external_key: UUID
    #
    data: ChannelSpaceData
    flags: ChannelSpaceFlags = Field(default_factory=ChannelSpaceFlags)


class ChannelSpaceEdit(Identifier, Header, Metadata):
    data: ChannelSpaceData
    flags: ChannelSpaceFlags = Field(default_factory=ChannelSpaceFlags)


class ChannelSpaceQuery(BaseModel):
    connection_id: Optional[UUID] = None
    kind: Optional[ChannelSpaceKind] = None
    external_key: Optional[UUID] = None


class ChannelSpaceCandidate(BaseModel):
    """One row in the configuration pick-list. Not an entity: no id, no
    lifecycle, nothing persisted until the operator chooses."""

    kind: ChannelSpaceKind
    external_locator: Dict[str, Any]
    #
    display_name: Optional[str] = None  # the platform's own name, for the list
    is_configured: bool = False  # a space row already exists for it
    # the key a space row for it has or will have; the channel tools' readable
    # list stores these, so a channel can be picked before it has a row
    external_key: Optional[UUID] = None
    membership: Optional[ChannelSpaceMembership] = None


class ChannelPerson(BaseModel):
    """One person the settings screen can add to an agent's people list. Not
    an entity: read from the platform or from stored messages, never stored as
    a row. `id` is what the people list stores and the check compares."""

    id: str
    name: Optional[str] = None
    username: Optional[str] = None
    email: Optional[str] = None
    is_guest: Optional[bool] = None
    is_bot: Optional[bool] = None
    is_deleted: Optional[bool] = None
    # where the picker found the person: they wrote to the bot, the cached
    # workspace directory, or a live lookup of a full email
    source: Optional[Literal["recent_senders", "directory", "email_lookup"]] = None


class ChannelPeopleDirectory(BaseModel):
    """The cached workspace people list behind the picker. `unavailable` when
    the platform cannot list people (Telegram); `failed` when the platform
    refused the last load (an app without the scope), until Refresh."""

    state: Literal["ready", "loading", "failed", "unavailable"]
    updated_at: Optional[datetime] = None


# ---------------------------------------------------------------------------
# Grants
# ---------------------------------------------------------------------------


def _validate_grant_rule(*, kind, space_id, effect, is_default) -> None:
    if (kind is None) == (space_id is None):
        raise ValueError("exactly one of kind or space_id must be set")
    if effect is ChannelGrantEffect.DENY and is_default:
        raise ValueError("a deny grant may not carry is_default")


class ChannelGrant(Identifier, Lifecycle, Header, Metadata):
    agent_id: UUID
    effect: ChannelGrantEffect
    kind: Optional[ChannelSpaceKind] = None
    space_id: Optional[UUID] = None
    #
    data: ChannelGrantData
    flags: ChannelGrantFlags = Field(default_factory=ChannelGrantFlags)

    @model_validator(mode="after")
    def _rule(self):
        _validate_grant_rule(
            kind=self.kind,
            space_id=self.space_id,
            effect=self.effect,
            is_default=self.flags.is_default,
        )
        return self


class ChannelGrantCreate(Header, Metadata):
    agent_id: UUID
    effect: ChannelGrantEffect
    kind: Optional[ChannelSpaceKind] = None
    space_id: Optional[UUID] = None
    #
    data: ChannelGrantData
    flags: ChannelGrantFlags = Field(default_factory=ChannelGrantFlags)

    @model_validator(mode="after")
    def _rule(self):
        _validate_grant_rule(
            kind=self.kind,
            space_id=self.space_id,
            effect=self.effect,
            is_default=self.flags.is_default,
        )
        return self


class ChannelGrantEdit(Identifier, Header, Metadata):
    data: ChannelGrantData
    flags: ChannelGrantFlags = Field(default_factory=ChannelGrantFlags)


class ChannelGrantQuery(BaseModel):
    agent_id: Optional[UUID] = None
    kind: Optional[ChannelSpaceKind] = None
    space_id: Optional[UUID] = None


# ---------------------------------------------------------------------------
# Threads (no Edit: the table is append-only)
# ---------------------------------------------------------------------------


class ChannelThread(Identifier, Lifecycle):
    space_id: UUID
    agent_id: UUID
    external_key: Optional[UUID] = None
    session_id: str
    #
    data: ChannelThreadData
    flags: ChannelThreadFlags = Field(default_factory=ChannelThreadFlags)


class ChannelThreadCreate(BaseModel):
    space_id: UUID
    agent_id: UUID
    external_key: Optional[UUID] = None
    session_id: str
    #
    data: ChannelThreadData
    flags: ChannelThreadFlags = Field(default_factory=ChannelThreadFlags)


class ChannelThreadQuery(BaseModel):
    space_id: Optional[UUID] = None
    agent_id: Optional[UUID] = None
    external_key: Optional[UUID] = None
    session_id: Optional[str] = None


# ---------------------------------------------------------------------------
# Inbox events (no Edit either; append-only log)
# ---------------------------------------------------------------------------


class ChannelInboxEvent(Identifier, Lifecycle):
    connection_id: UUID
    external_id: str
    kind: ChannelEventKind
    origin: ChannelEventOrigin
    space_id: Optional[UUID] = None
    # the provider's time, or the arrival time where the platform gave none
    sent_at: Optional[datetime] = None
    #
    status: Optional[Status] = None
    data: ChannelInboxEventData
    flags: ChannelInboxEventFlags = Field(default_factory=ChannelInboxEventFlags)

    @property
    def written_at(self) -> Optional[datetime]:
        """When the person wrote it, at the latest: a message can reach us late,
        and a platform's clock can be ahead. None when a time is missing."""
        if self.sent_at is None or self.created_at is None:
            return None
        return min(self.sent_at, self.created_at)


class ChannelInboxEventCreate(BaseModel):
    connection_id: UUID
    external_id: str
    kind: ChannelEventKind
    origin: ChannelEventOrigin
    space_id: Optional[UUID] = None
    #
    data: ChannelInboxEventData


class ChannelInboxEventQuery(BaseModel):
    id: Optional[UUID] = None
    connection_id: Optional[UUID] = None
    space_id: Optional[UUID] = None
    kind: Optional[ChannelEventKind] = None
    origin: Optional[ChannelEventOrigin] = None
    external_id: Optional[str] = None


# ---------------------------------------------------------------------------
# Inbox triggers
# ---------------------------------------------------------------------------


class ChannelInboxTrigger(Identifier, Lifecycle):
    thread_id: UUID
    event_id: UUID
    turn_id: str
    state: ChannelTriggerState
    #
    status: Optional[Status] = None
    flags: ChannelInboxTriggerFlags = Field(default_factory=ChannelInboxTriggerFlags)


class ChannelInboxTriggerCreate(BaseModel):
    thread_id: UUID
    event_id: UUID
    turn_id: str
    state: ChannelTriggerState = ChannelTriggerState.STARTED
    #
    flags: ChannelInboxTriggerFlags = Field(default_factory=ChannelInboxTriggerFlags)


class ChannelInboxTriggerQuery(BaseModel):
    id: Optional[UUID] = None
    thread_id: Optional[UUID] = None
    event_id: Optional[UUID] = None
    turn_id: Optional[str] = None
    state: Optional[ChannelTriggerState] = None


# ---------------------------------------------------------------------------
# Outbox events
# ---------------------------------------------------------------------------


class ChannelOutboxEvent(Identifier, Lifecycle):
    connection_id: UUID
    # None for a send_channel_message post, which belongs to no channel thread
    thread_id: Optional[UUID] = None
    space_id: Optional[UUID] = None
    # the turn for a reply, the tool call id for a send_channel_message post,
    # `refusal:<reason>` for the once-a-day note to a refused person
    turn_id: str
    key: UUID
    state: ChannelDeliveryState
    #
    status: Optional[Status] = None
    data: ChannelOutboxEventData
    flags: ChannelOutboxEventFlags = Field(default_factory=ChannelOutboxEventFlags)


class ChannelOutboxEventCreate(BaseModel):
    connection_id: UUID
    thread_id: Optional[UUID] = None
    space_id: Optional[UUID] = None
    turn_id: str
    key: UUID
    state: ChannelDeliveryState = ChannelDeliveryState.CREATED
    #
    data: ChannelOutboxEventData


class ChannelOutboxEventQuery(BaseModel):
    thread_id: Optional[UUID] = None
    turn_id: Optional[str] = None
    key: Optional[UUID] = None
    state: Optional[ChannelDeliveryState] = None


# ---------------------------------------------------------------------------
# Adapter-facing shapes
# ---------------------------------------------------------------------------


class ChannelRequestContext(BaseModel):
    """The inbound request, framework-free: a bridge produces one without ever
    holding a FastAPI `Request`. Telegram's identity rides a header, a
    per-bot URL rides the path, so an adapter gets all three rather than the
    body alone."""

    headers: Dict[str, str]
    path: str
    body: bytes


class ChannelInboundEvent(BaseModel):
    """What an adapter produces from a platform payload. Not a row: routing
    turns it into a ChannelInboxEventCreate once the space resolves."""

    external_id: str
    kind: ChannelEventKind
    origin: ChannelEventOrigin = ChannelEventOrigin.PUSHED
    #
    space_kind: ChannelSpaceKind
    # one locator, every grain: `compose_external_key` takes the declared
    # subset per grain rather than the adapter supplying one locator each.
    external_locator: Dict[str, Any]
    #
    processed: ChannelInboxEventProcessed
    # the adapter's own answer to trigger-or-fill
    addressed: bool = False


class ChannelHistoryPage(BaseModel):
    """One live history page. `next_cursor` is the platform's own, for a
    thread read that pages forward."""

    messages: List["ChannelHistoryMessage"] = Field(default_factory=list)
    has_more: bool = False
    next_cursor: Optional[str] = None


class ChannelHistoryMessage(BaseModel):
    """One message read live from the platform for the channel read tool.
    Returned, never stored."""

    message_ref: str
    thread_ref: Optional[str] = None
    sent_at: Optional[datetime] = None
    text: str = ""
    sender: Dict[str, Any] = Field(default_factory=dict)
    from_bot: bool = False  # this connection's own bot


class ChannelResolution(BaseModel):
    """Who runs, and under what policy. Composition of the input is separate."""

    space: ChannelSpace
    agent: ChannelAgent
    thread: ChannelThread
    policy: ChannelEffectivePolicy
    # set when the addressing event answered a pending choice that is a
    # parked approval: the dispatcher answers the interaction instead of
    # opening a turn
    answered_interaction_id: Optional[str] = None
    resolved_token: Optional[str] = None
    # set when the addressing event answered a pending choice; compose_input
    # substitutes this for the event's own content, so the log is never rewritten
    resolved_choice: Optional[str] = None


class ChannelRefusalReason(str, Enum):
    # the person is not on the agent's people list
    SENDER_NOT_LISTED = "sender_not_listed"
    # the agent's rules do not let it answer in this place (or in DMs)
    SPACE_OFF = "space_off"


class ChannelRefusal(BaseModel):
    """A message that addressed an agent the agent must not answer. Only an
    addressed message (a DM, or a mention or command elsewhere) is reported;
    anything else ends silently."""

    reason: ChannelRefusalReason
    space: ChannelSpace
    agent: ChannelAgent
    sender_id: str


class ChannelRouting(BaseModel):
    """`resolve_or_refuse`: a resolution, a refusal worth a note, or neither."""

    resolution: Optional[ChannelResolution] = None
    refusal: Optional[ChannelRefusal] = None


class ChannelTurnInput(BaseModel):
    """What the agent sees: this event, plus whatever fill the policy allowed."""

    content: List[Dict[str, Any]]
    is_backfilled: bool = False
    # the person's own words when `content` also holds parts this layer added
    # (attribution, host context): the chat shows this, the model sees content
    display_content: Optional[str] = None


# ---------------------------------------------------------------------------
# Requests and responses
# ---------------------------------------------------------------------------


class ChannelsCatalogResponse(BaseModel):
    count: int = 0
    channels: List[str] = Field(default_factory=list)


class ChannelCapabilitiesResponse(BaseModel):
    count: int = 0
    capabilities: Optional[ChannelCapabilities] = None


class ChannelConnectionsResponse(BaseModel):
    count: int = 0
    connections: List[ChannelConnection] = Field(default_factory=list)


class ChannelConnectionRequest(BaseModel):
    connection: ChannelConnectionCreate


class ChannelConnectionEditRequest(BaseModel):
    connection: ChannelConnectionEdit


class ChannelConnectionCreated(ChannelConnection):
    """`create_connection`'s actual return type for a channel that mints its
    own credential (the bridge): a `ChannelConnection` plus, for this one
    return trip only, the plaintext secret it just generated. Never
    persisted, never read back from the vault or from `data` -- callers that
    only need the connection see nothing different, since this is a strict
    supertype and `one_time_secret` is dropped by any handler that validates
    into the plain `ChannelConnection` shape (every existing response does)."""

    one_time_secret: Optional[str] = None


class ChannelConnectionResponse(BaseModel):
    count: int = 0
    connection: Optional[ChannelConnection] = None
    # populated only by create, only for a channel whose adapter generated a
    # one-time document (the bridge); every other channel's create response
    # is unchanged since this stays None and is dropped by
    # response_model_exclude_none
    setup: Optional[ChannelSetup] = None


class ChannelConnectionTeardownResponse(BaseModel):
    """Archive/unarchive: say what changed, and what did not — we never own
    the customer's app, so nothing here uninstalls anything on their side."""

    count: int = 0
    connection: Optional[ChannelConnection] = None
    platform_notice: str


class ChannelConnectionSetupResponse(BaseModel):
    """The declaration, plus the generated document: `setup.fields` and
    `setup.instructions` come straight from the capability declaration,
    `setup.document` is rebuilt per request from `build_setup_document`."""

    count: int = 0
    setup: Optional[ChannelSetup] = None


class ChannelSetupResponse(BaseModel):
    """The channel-level twin of `ChannelConnectionSetupResponse`: reachable
    with a channel name alone, before any connection row exists."""

    count: int = 0
    setup: Optional[ChannelSetup] = None


class ChannelAgentRequest(BaseModel):
    agent: ChannelAgentCreate

    @model_validator(mode="after")
    def _audience_size(self) -> "ChannelAgentRequest":
        # the request only: a stored list longer than this stays readable
        _check_audience_size(self.agent.data.audience)
        return self


class ChannelAgentEditRequest(BaseModel):
    agent: ChannelAgentEdit

    @model_validator(mode="after")
    def _audience_size(self) -> "ChannelAgentEditRequest":
        # the request only: a stored list longer than this stays readable
        if self.agent.data is not None:
            _check_audience_size(self.agent.data.audience)
        return self


class ChannelAgentQueryRequest(BaseModel):
    agent: Optional[ChannelAgentQuery] = None
    windowing: Optional[Windowing] = None


class ChannelAgentResponse(BaseModel):
    count: int = 0
    agent: Optional[ChannelAgent] = None


class ChannelAgentsResponse(BaseModel):
    count: int = 0
    agents: List[ChannelAgent] = Field(default_factory=list)


class ChannelSpaceRequest(BaseModel):
    space: ChannelSpaceCreate


class ChannelSpaceEditRequest(BaseModel):
    space: ChannelSpaceEdit


class ChannelSpaceQueryRequest(BaseModel):
    space: Optional[ChannelSpaceQuery] = None
    windowing: Optional[Windowing] = None


class ChannelSpaceResponse(BaseModel):
    count: int = 0
    space: Optional[ChannelSpace] = None


class ChannelSpacesResponse(BaseModel):
    count: int = 0
    spaces: List[ChannelSpace] = Field(default_factory=list)


class ChannelSpaceCandidatesResponse(BaseModel):
    count: int = 0
    candidates: List[ChannelSpaceCandidate] = Field(default_factory=list)


class ChannelPeopleQuery(BaseModel):
    # a name, a handle, or a full email; empty lists people who wrote first
    text: Optional[str] = None
    # people already on the list, returned from the workspace list when it has
    # them, so the screen can mark one who left ("No longer in Slack")
    ids: Optional[List[str]] = None


class ChannelPeopleQueryRequest(BaseModel):
    people: Optional[ChannelPeopleQuery] = None


class ChannelPeopleResponse(BaseModel):
    count: int = 0
    people: List[ChannelPerson] = Field(default_factory=list)
    directory: Optional[ChannelPeopleDirectory] = None


class ChannelPeopleDirectoryResponse(BaseModel):
    count: int = 0
    directory: Optional[ChannelPeopleDirectory] = None


class ChannelGrantRequest(BaseModel):
    grant: ChannelGrantCreate


class ChannelGrantEditRequest(BaseModel):
    grant: ChannelGrantEdit


class ChannelGrantQueryRequest(BaseModel):
    grant: Optional[ChannelGrantQuery] = None
    windowing: Optional[Windowing] = None


class ChannelGrantResponse(BaseModel):
    count: int = 0
    grant: Optional[ChannelGrant] = None


class ChannelGrantsResponse(BaseModel):
    count: int = 0
    grants: List[ChannelGrant] = Field(default_factory=list)


class ChannelThreadQueryRequest(BaseModel):
    thread: Optional[ChannelThreadQuery] = None
    windowing: Optional[Windowing] = None


class ChannelThreadResponse(BaseModel):
    count: int = 0
    thread: Optional[ChannelThread] = None


class ChannelThreadsResponse(BaseModel):
    count: int = 0
    threads: List[ChannelThread] = Field(default_factory=list)


class ChannelInboxEventQueryRequest(BaseModel):
    event: Optional[ChannelInboxEventQuery] = None
    windowing: Optional[Windowing] = None


class ChannelInboxEventsResponse(BaseModel):
    count: int = 0
    events: List[ChannelInboxEvent] = Field(default_factory=list)


class ChannelOutboxEventQueryRequest(BaseModel):
    event: Optional[ChannelOutboxEventQuery] = None
    windowing: Optional[Windowing] = None


class ChannelOutboxEventsResponse(BaseModel):
    count: int = 0
    events: List[ChannelOutboxEvent] = Field(default_factory=list)


class ChannelPolicyResolveRequest(BaseModel):
    agent_id: UUID
    space_id: UUID


class ChannelPolicyResponse(BaseModel):
    count: int = 0
    policy: Optional[ChannelEffectivePolicy] = None


class ChannelEventAck(BaseModel):
    """The 202 body. Mirrors TriggerEventAck exactly."""

    status: str = "accepted"
    detail: Optional[str] = None
