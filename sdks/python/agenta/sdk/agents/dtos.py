"""Data contracts for the agent runtime (the DTO layer).

Everything the ports and adapters pass around: harness identity, capabilities, content
blocks, messages, run events, the run result, trace/tool-callback plumbing, the neutral
``AgentTemplate``, the per-harness configs a backend plumbs, and the ``SessionConfig`` bundle.

These are Pydantic models (the SDK already depends on Pydantic), kept neutral: an adapter
translates them to and from its engine's own shapes at its edge.
"""

from __future__ import annotations

import json
from enum import Enum
from typing import (
    Any,
    Callable,
    ClassVar,
    Dict,
    FrozenSet,
    List,
    Literal,
    Optional,
    Sequence,
    Tuple,
    Union,
    get_args,
)

from pydantic import (
    AliasChoices,
    BaseModel,
    ConfigDict,
    Field,
    ValidationError,
    field_validator,
    model_validator,
)

from agenta.sdk.engines.running.errors import ERRORS_BASE_URL, ErrorStatus
from agenta.sdk.utils.logging import get_module_logger

from .accounts import AccountSource
from .connections import EnvironmentCredentialBinding, ModelRef, ResolvedConnection
from .mcp import (
    MCPServerConfig,
    ResolvedMCPServer,
    mcp_servers_to_wire,
    parse_mcp_server_configs,
)
from .pi_builtins import PI_BUILTIN_TOOL_NAMES
from .sandbox_providers import run_default_sandbox_provider
from .skills import SkillTemplate, parse_skill_templates, skills_to_wire
from .permission_rules import wire_author_permission_rules
from .tools import (
    ToolCallback,
    ToolConfig,
    ToolConfigurationError,
    ToolSpec,
    coerce_tool_configs,
)
from .tools.models import PermissionMode, ResolvedGatewayPolicy, coerce_tool_spec

log = get_module_logger(__name__)


def _is_legacy_gateway_entry(entry: Any) -> bool:
    """Whether an entry is the pre-rework one-action gateway shape.

    The tag alone does not say so. A current-format ``gateway`` entry is still authored
    today, and a malformed one is a mistake its author must see, so the entry has to carry a
    positive mark of its age before it may be dropped:

    * ``provider_action``, the field name the pre-2026-08-27 writer used, or
    * neither ``action`` nor ``connection``, which no current-format entry can be missing.

    ``composio`` is the same shape under its older name: ``coerce_tool_config`` renames it
    before it parses, so a refusal for either spelling names the same legacy entry.
    """
    if not isinstance(entry, dict) or entry.get("type") not in ("gateway", "composio"):
        return False
    if entry.get("provider_action"):
        return True
    return not entry.get("action") and not entry.get("connection")


# ---------------------------------------------------------------------------
# Harness identity
# ---------------------------------------------------------------------------


class HarnessKind(str, Enum):
    """The coding agent program a run drives. A backend declares which it supports.

    ``pi_core`` is Pi; ``claude`` drives Claude Code; ``codex`` drives Codex.
    ``mock`` drives no real coding agent at all: it is a deterministic, LLM-free, network-free
    stand-in for testing, selecting a named behavior the runner resolves in-process.
    """

    PI = "pi_core"
    CLAUDE = "claude"
    CODEX = "codex"
    MOCK = "mock"

    @classmethod
    def coerce(cls, value: "HarnessKind | str") -> "HarnessKind":
        """Accept either an enum or a loose string (the playground sends a string).

        Raises :class:`InvalidHarnessKindError` for anything else, so a value the runtime
        cannot read fails as a named 400 rather than the enum's bare ``ValueError``.
        """
        if isinstance(value, cls):
            return value
        normalized = str(value).lower()
        # ``pi_agenta`` was a short-lived experiment (Pi plus a forced Agenta overlay), removed
        # 2026-08-29. Revisions saved while it existed still carry the value, so reading maps it
        # to plain Pi instead of refusing to load the config.
        if normalized == "pi_agenta":
            normalized = "pi_core"
        try:
            return cls(normalized)
        except ValueError as exc:
            raise InvalidHarnessKindError(value) from exc


class InvalidHarnessKindError(ErrorStatus, ValueError):
    """``harness.kind`` names a harness this runtime does not have.

    Maps to HTTP 400 so the caller is told the field, the value it sent, and the values that
    exist. Before this, a malformed kind reached ``make_harness`` as the enum's bare
    ``ValueError`` and surfaced as an unhandled 500 whose body was the Python repr, and the
    commit that stored it answered 200 (finding F4).

    It is also a ``ValueError``, because the enum has always raised one here and callers
    (and tests) guard ``coerce`` on that type. Inheriting both keeps those guards working
    while the middleware renders the coded status.
    """

    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:agent:invalid-harness-kind"

    def __init__(self, value: Any) -> None:
        allowed = ", ".join(sorted(kind.value for kind in HarnessKind))
        super().__init__(
            code=self.code,
            type=self.type,
            message=(
                f"invalid harness.kind ({type(value).__name__}) {value!r}; "
                f"expected one of {allowed}"
            ),
        )
        self.value = value


# ---------------------------------------------------------------------------
# Harness identity in the interface: a versioned slug + a display name
# ---------------------------------------------------------------------------

# The harness contract's versioned identity, in the repo's slug grammar
# (``agenta:<namespace>:<name>:v<N>``, mirroring ``agenta:builtin:agent:v0`` in
# ``engines/running/interfaces.py``). The namespace is ``harness`` and the trailing ``v0`` is
# bumped only when the harness contract shape breaks. This is purely the INTERFACE identity the
# agent_template schema advertises; the stored/wire harness VALUE stays the bare enum string
# (``pi_core`` / ``claude`` / ``codex``), which the runner reads as the runtime selector.


class HarnessIdentity(BaseModel):
    """One harness's interface identity: its bare value, versioned slug, and display name.

    ``value`` is the wire/runtime selector (the ``HarnessKind`` value); ``slug`` is the
    versioned contract identity in the repo's slug grammar; ``name`` is the human-facing label
    the playground dropdown shows. This is the single source the agent_template schema builds the
    harness ``oneOf`` from, so the slug, name, and value never drift across the SDK, the service
    schema, and the frontend control."""

    value: str
    slug: str
    name: str


# One entry per ``HarnessKind``. The slug version is ``v0`` for every harness today (the
# contract has not broken). ``HARNESS_IDENTITIES`` is the single source of truth.
HARNESS_IDENTITIES: List[HarnessIdentity] = [
    HarnessIdentity(
        value=HarnessKind.PI.value,
        slug=f"agenta:harness:{HarnessKind.PI.value}:v0",
        name="Pi",
    ),
    HarnessIdentity(
        value=HarnessKind.CLAUDE.value,
        slug=f"agenta:harness:{HarnessKind.CLAUDE.value}:v0",
        name="Claude Code",
    ),
    HarnessIdentity(
        value=HarnessKind.CODEX.value,
        slug=f"agenta:harness:{HarnessKind.CODEX.value}:v0",
        name="Codex",
    ),
    HarnessIdentity(
        value=HarnessKind.MOCK.value,
        slug=f"agenta:harness:{HarnessKind.MOCK.value}:v0",
        name="Mock",
    ),
]

# Harnesses that run when a config names them but that no list shown to users offers. ``mock`` is
# the LLM-free test stand-in; tests select it by setting ``harness.kind`` explicitly.
UNLISTED_HARNESS_KINDS: FrozenSet[str] = frozenset({HarnessKind.MOCK.value})


PERMISSION_MODES = frozenset({"allow", "ask", "deny", "allow_reads"})


class InvalidPermissionDefaultError(ValueError):
    """Raised when ``runner.permissions.default`` is not a recognized permission mode."""

    def __init__(self, value: str) -> None:
        super().__init__(
            f"invalid runner.permissions.default {value!r}; expected one of "
            f"{sorted(PERMISSION_MODES)}"
        )


class AgentTemplateShapeError(ErrorStatus):
    """A run request used a pre-migration flat agent-template key, or an unknown key in an
    execution-selector object (``harness`` / ``sandbox`` / ``runner``).

    Maps to HTTP 400 so a stale caller fails loud (naming the bad key and the expected shape)
    instead of silently falling back to defaults. Silent fallback is what let a pre-migration
    "E3 daytona" request run in the LOCAL sandbox and go green (finding F-016): the flat
    ``harness`` / ``sandbox`` strings and flat ``model`` / ``agents_md`` were simply ignored.
    """

    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:agent:invalid-template-shape"

    def __init__(self, message: str) -> None:
        super().__init__(code=self.code, type=self.type, message=message)


AGENT_INSTRUCTIONS_SHAPE_HINT = (
    'instructions must be an object with an agents_md string, e.g. {"agents_md": "..."}. '
    "Write the full AGENTS.md text in instructions.agents_md."
)


class InvalidAgentInstructionsError(ErrorStatus, ValueError):
    """``parameters.agent.instructions`` is present but is not ``{"agents_md": "<text>"}``.

    The runtime reads the prompt ONLY from ``instructions.agents_md``. Any other shape (a bare
    string, a list, an object without a string ``agents_md``) was read as "no instructions",
    so the agent ran with an empty prompt and nothing reported it.
    """

    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:agent:invalid-instructions"

    def __init__(self, value: Any) -> None:
        super().__init__(
            code=self.code,
            type=self.type,
            message=(
                f"{AGENT_INSTRUCTIONS_SHAPE_HINT} Got {_describe_instructions(value)}."
            ),
        )
        self.value = value


def _describe_instructions(value: Any) -> str:
    if isinstance(value, dict):
        if "agents_md" not in value:
            return "an object without agents_md"
        return f"agents_md of type {type(value['agents_md']).__name__}"
    return f"a {type(value).__name__}"


def validate_agent_instructions(instructions: Any) -> None:
    """Refuse an ``instructions`` value the runtime cannot read a prompt from.

    ``None`` (absent or explicit null) passes: an agent with no instructions is a valid
    configuration and many stored agents have none. Anything else must be an object whose
    ``agents_md`` is a string (empty allowed); other keys on the object are left alone.
    """
    if instructions is None:
        return
    if isinstance(instructions, dict) and isinstance(
        instructions.get("agents_md"), str
    ):
        return
    raise InvalidAgentInstructionsError(instructions)


# ---------------------------------------------------------------------------
# Sandbox permission (Layer 2: the sandbox security boundary)
# ---------------------------------------------------------------------------


class NetworkEgress(BaseModel):
    """The sandbox's outbound-network policy. ``mode`` is ``on`` (allow all egress, the
    default), ``off`` (block all egress), or ``allowlist`` (allow only the CIDR ranges in
    ``allowlist``). This is *declared* config; the runner enforces it on the sandbox provider
    in a later slice."""

    mode: Literal["on", "off", "allowlist"] = "on"
    allowlist: List[str] = Field(
        default_factory=list
    )  # CIDR ranges; mode == "allowlist"


class SandboxPermission(BaseModel):
    """The sandbox security boundary an agent runs inside (authoring config, versioned).

    ``network`` is the outbound-egress policy; ``filesystem`` is declared but not enforced
    today; ``enforcement`` picks ``strict`` (fail the run when the boundary cannot be applied)
    or ``best_effort``. Optional on :class:`AgentTemplate`: an unset value never reaches the wire,
    so existing configs are unaffected."""

    network: NetworkEgress = Field(default_factory=NetworkEgress)
    filesystem: Optional[Literal["on", "readonly", "off"]] = (
        None  # declared, NOT enforced
    )
    enforcement: Literal["strict", "best_effort"] = "strict"

    def to_wire(self) -> Dict[str, Any]:
        """The nested camelCase ``sandboxPermission`` object for the ``/run`` payload. ``filesystem``
        is dropped when unset (it is declared, not enforced) so an unset field never rides the wire."""
        return self.model_dump(mode="json", by_alias=True, exclude_none=True)


# ---------------------------------------------------------------------------
# Drives (the durable folders an agent mounts)
# ---------------------------------------------------------------------------

AgentDriveAccess = Literal["read-write", "read"]
AGENT_DRIVE_ACCESS_VALUES: Tuple[str, ...] = get_args(AgentDriveAccess)
MAX_AGENT_DRIVES = 8
_DRIVE_ENTRY_KEYS = ("slug", "access")


class InvalidAgentDrivesError(AgentTemplateShapeError):
    """``parameters.agent.drives`` breaks a drive rule.

    ``field`` is the path inside the agent configuration (``drives[1].slug``), so the commit
    route can name it in its envelope; ``value`` is the offending value, safe to echo.
    """

    type: str = f"{ERRORS_BASE_URL}#v0:agent:invalid-drive-entry"

    def __init__(self, *, field: str, value: Any, reason: str) -> None:
        super().__init__(f"agent template {field}: {reason}")
        self.field = field
        self.value = value
        self.reason = reason


class InvalidHomeDriveError(AgentTemplateShapeError):
    """``parameters.agent.home_drive`` names no read-write entry of ``drives``."""

    type: str = f"{ERRORS_BASE_URL}#v0:agent:invalid-home-drive"

    def __init__(self, *, value: Any, reason: str) -> None:
        super().__init__(f"agent template home_drive: {reason}")
        self.field = "home_drive"
        self.value = value
        self.reason = reason


class InvalidSessionDriveError(AgentTemplateShapeError):
    """``parameters.agent.has_session_drive`` is not a boolean."""

    type: str = f"{ERRORS_BASE_URL}#v0:agent:invalid-session-drive"

    def __init__(self, value: Any) -> None:
        super().__init__("agent template has_session_drive must be true or false")
        self.value = value


# The platform writes `drives/README.md` at every start, so no drive may take that name.
RESERVED_DRIVES_README = "README.md"


def _check_drive_entry(entry: Dict[str, Any], where: str) -> None:
    """The rules of one entry; :func:`validate_agent_drives` adds the rules across entries."""
    unknown = sorted(set(entry) - set(_DRIVE_ENTRY_KEYS))
    if unknown:
        raise InvalidAgentDrivesError(
            field=f"{where}.{unknown[0]}",
            value=unknown[0],
            reason="is not a drive field; allowed: slug, access",
        )
    slug = entry.get("slug")
    if (
        not isinstance(slug, str)
        or not slug.strip()
        or slug in (".", "..")
        or any(char in slug for char in ("/", "\\", "\0"))
    ):
        raise InvalidAgentDrivesError(
            field=f"{where}.slug",
            value=str(slug),
            reason="must be the slug of a drive: one folder name, without / or \\",
        )
    if slug.lower() == RESERVED_DRIVES_README.lower():
        # `drives/README.md` is the file the platform writes at every start.
        raise InvalidAgentDrivesError(
            field=f"{where}.slug",
            value=slug,
            reason=f"{RESERVED_DRIVES_README!r} is reserved for the drives README",
        )
    access = entry.get("access")
    if access is not None and access not in AGENT_DRIVE_ACCESS_VALUES:
        raise InvalidAgentDrivesError(
            field=f"{where}.access",
            value=str(access),
            reason=f"must be one of {list(AGENT_DRIVE_ACCESS_VALUES)}",
        )


class AgentDrive(BaseModel):
    """One entry of ``parameters.agent.drives``: a drive of the project, named by its slug.

    ``access`` is ``"read-write"`` (the default) or ``"read"``. Every attached drive appears
    at ``drives/<slug>/``. :func:`validate_agent_drives` owns the rules.
    """

    model_config = ConfigDict(extra="forbid")

    slug: str
    access: AgentDriveAccess = "read-write"

    @model_validator(mode="before")
    @classmethod
    def _check_entry(cls, data: Any) -> Any:
        if isinstance(data, dict):
            _check_drive_entry(data, "drives[]")
        return data

    def to_wire(self) -> Dict[str, Any]:
        return {"slug": self.slug, "access": self.access}


def validate_agent_drives(drives: Any) -> Optional[List[AgentDrive]]:
    """Parse ``parameters.agent.drives``, the one owner of the drive entry rules.

    ``None`` (absent or null) stays ``None``: the legacy configuration, whose run keeps
    today's agent drive found by the agent's id. Otherwise: a list of at most 8 entries; each
    has a ``slug`` that is one path segment, each slug at most once, and ``access`` ``read``
    or ``read-write``. An empty list means no drive at all.
    """
    if drives is None:
        return None
    if not isinstance(drives, list):
        raise InvalidAgentDrivesError(
            field="drives", value=type(drives).__name__, reason="must be a list"
        )
    if len(drives) > MAX_AGENT_DRIVES:
        raise InvalidAgentDrivesError(
            field="drives",
            value=len(drives),
            reason=f"has {len(drives)} entries; at most {MAX_AGENT_DRIVES} are allowed",
        )
    parsed: List[AgentDrive] = []
    seen_slugs: set = set()
    for index, entry in enumerate(drives):
        where = f"drives[{index}]"
        if isinstance(entry, AgentDrive):
            entry = entry.model_dump()
        if not isinstance(entry, dict):
            raise InvalidAgentDrivesError(
                field=where,
                value=type(entry).__name__,
                reason='must be an object, e.g. {"slug": "team-notes"}',
            )
        _check_drive_entry(entry, where)
        slug = entry["slug"]
        if slug in seen_slugs:
            raise InvalidAgentDrivesError(
                field=f"{where}.slug",
                value=slug,
                reason=f"the drive {slug!r} is listed more than once",
            )
        seen_slugs.add(slug)
        parsed.append(AgentDrive(slug=slug, access=entry.get("access") or "read-write"))
    return parsed


def validate_home_drive(
    home_drive: Any, drives: Optional[Sequence[AgentDrive]]
) -> Optional[str]:
    """Parse ``parameters.agent.home_drive``: ``None``, or the slug of a read-write entry."""
    if home_drive is None:
        return None
    if not isinstance(home_drive, str):
        raise InvalidHomeDriveError(
            value=type(home_drive).__name__, reason="must be a slug or null"
        )
    entry = next((drive for drive in drives or () if drive.slug == home_drive), None)
    if entry is None:
        raise InvalidHomeDriveError(
            value=home_drive, reason=f"names {home_drive!r}, which drives does not list"
        )
    if entry.access != "read-write":
        raise InvalidHomeDriveError(
            value=home_drive,
            reason=f"names {home_drive!r}, which is read only; a home drive is read-write",
        )
    return home_drive


def validate_has_session_drive(value: Any) -> bool:
    """Parse ``parameters.agent.has_session_drive``; ``None`` (absent or null) reads as ``True``."""
    if value is None:
        return True
    if not isinstance(value, bool):
        raise InvalidSessionDriveError(str(value))
    return value


# ---------------------------------------------------------------------------
# Capabilities
# ---------------------------------------------------------------------------


class HarnessCapabilities(BaseModel):
    """What a harness can do, probed by the sandbox-agent backend.

    Adapters branch on these flags rather than the harness name (no ``if pi``): deliver
    tools over MCP only when ``mcp_tools`` is set, skip image blocks without ``images``.
    """

    text_messages: bool = True
    images: bool = False
    file_attachments: bool = False
    mcp_tools: bool = False
    tool_calls: bool = False
    reasoning: bool = False
    plan_mode: bool = False
    permissions: bool = False
    usage: bool = False
    streaming_deltas: bool = False
    session_lifecycle: bool = False

    @classmethod
    def from_wire(
        cls, data: Optional[Dict[str, Any]]
    ) -> Optional["HarnessCapabilities"]:
        """Parse the camelCase capability object an adapter returns. ``None`` passes through."""
        if not isinstance(data, dict):
            return None
        return cls(
            text_messages=bool(data.get("textMessages", True)),
            images=bool(data.get("images", False)),
            file_attachments=bool(data.get("fileAttachments", False)),
            mcp_tools=bool(data.get("mcpTools", False)),
            tool_calls=bool(data.get("toolCalls", False)),
            reasoning=bool(data.get("reasoning", False)),
            plan_mode=bool(data.get("planMode", False)),
            permissions=bool(data.get("permissions", False)),
            usage=bool(data.get("usage", False)),
            streaming_deltas=bool(data.get("streamingDeltas", False)),
            session_lifecycle=bool(data.get("sessionLifecycle", False)),
        )


# ---------------------------------------------------------------------------
# Turn input: content blocks and messages
# ---------------------------------------------------------------------------


class ContentBlock(BaseModel):
    """One piece of a message, mirroring the ACP content-block kinds.

    ``text`` is the only kind callers send today; ``image`` and ``resource`` are plumbed so
    an image-capable harness can take them. A bare string normalizes to a single ``text``
    block on the wire.

    ``tool_call`` / ``tool_result`` carriers (``tool_call_id``/``tool_name``/``input``/
    ``output``/``is_error``) hold a resolved tool turn for structured-message continuation:
    the ``/messages`` egress folds inbound UIMessage tool/approval parts into these so a
    cross-turn HITL reply replays as a real tool call plus its result, and the model resumes
    from the result instead of re-asking. Mirrors ``ContentBlock`` in
    ``services/runner/src/protocol.ts``.
    """

    type: str  # "text" | "image" | "resource" | "attachment" | "tool_call" | "tool_result"
    text: Optional[str] = None
    data: Optional[str] = None  # base64 payload, used when type != "text"
    mime_type: Optional[str] = None
    uri: Optional[str] = None
    attachment_id: Optional[str] = None
    filename: Optional[str] = None
    size: Optional[int] = None
    # Tool-turn carriers (used by tool_call / tool_result blocks).
    tool_call_id: Optional[str] = None
    tool_name: Optional[str] = None
    input: Optional[Any] = None
    output: Optional[Any] = None
    is_error: Optional[bool] = None

    def to_wire(self) -> Dict[str, Any]:
        block: Dict[str, Any] = {"type": self.type}
        if self.text is not None:
            block["text"] = self.text
        if self.data is not None:
            block["data"] = self.data
        if self.mime_type is not None:
            block["mimeType"] = self.mime_type
        if self.uri is not None:
            block["uri"] = self.uri
        if self.attachment_id is not None:
            block["attachmentId"] = self.attachment_id
        if self.filename is not None:
            block["filename"] = self.filename
        if self.size is not None:
            block["size"] = self.size
        if self.tool_call_id is not None:
            block["toolCallId"] = self.tool_call_id
        if self.tool_name is not None:
            block["toolName"] = self.tool_name
        if self.input is not None:
            block["input"] = self.input
        if self.output is not None:
            block["output"] = self.output
        if self.is_error is not None:
            block["isError"] = self.is_error
        return block

    @classmethod
    def from_raw(cls, raw: Any) -> "ContentBlock":
        """Coerce a loose block (string or dict) into a ContentBlock."""
        if isinstance(raw, ContentBlock):
            return raw
        if isinstance(raw, str):
            return cls(type="text", text=raw)
        if isinstance(raw, dict):
            return cls(
                type=str(raw.get("type", "text")),
                text=raw.get("text"),
                data=raw.get("data"),
                mime_type=raw.get("mimeType") or raw.get("mime_type"),
                uri=raw.get("uri"),
                attachment_id=raw.get("attachmentId") or raw.get("attachment_id"),
                filename=raw.get("filename"),
                size=raw.get("size"),
                tool_call_id=raw.get("toolCallId") or raw.get("tool_call_id"),
                tool_name=raw.get("toolName") or raw.get("tool_name"),
                input=raw.get("input"),
                output=raw.get("output"),
                is_error=raw.get("isError")
                if raw.get("isError") is not None
                else raw.get("is_error"),
            )
        return cls(type="text", text=str(raw))


# A message's content is either a plain string or a list of content blocks.
MessageContent = Union[str, List[ContentBlock]]


class Message(BaseModel):
    """A chat message in an agent-runtime conversation. ``content`` is text or content blocks.

    Two unrelated types share the name ``Message`` in this SDK, on purpose, for two layers:

    - this one — the agent runtime's conversation message, imported from
      ``agenta.sdk.agents`` (it is deliberately *not* re-exported as ``agenta.Message``);
    - the prompt-template message ``agenta.Message`` (``agenta.sdk.utils.types.Message``),
      used by the prompt/completion layer.

    They never appear together in the same call, so the namespacing (top-level vs.
    ``agenta.sdk.agents``) is what keeps them apart. Import the agents one explicitly when you
    need both in one module.
    """

    role: str
    content: MessageContent = ""
    display_content: Optional[str] = None

    def to_wire(self) -> Dict[str, Any]:
        if isinstance(self.content, str):
            content: Any = self.content
        else:
            content = [block.to_wire() for block in self.content]
        result = {"role": self.role, "content": content}
        # Absence keeps legacy display; explicit null hides the message.
        if "display_content" in self.model_fields_set:
            result["display_content"] = self.display_content
        return result

    @classmethod
    def from_raw(cls, raw: Any) -> Optional["Message"]:
        """Coerce a loose dict (the playground's message shape) into a Message."""
        if isinstance(raw, Message):
            return raw
        if not isinstance(raw, dict) or "role" not in raw:
            return None
        content = raw.get("content", "")
        if isinstance(content, list):
            content = [ContentBlock.from_raw(block) for block in content]
        display = (
            {"display_content": raw["display_content"]}
            if "display_content" in raw
            else {}
        )
        return cls(role=str(raw["role"]), content=content, **display)


def to_messages(raw: Optional[List[Any]]) -> List[Message]:
    """Coerce a list of loose message dicts into :class:`Message` objects."""
    messages: List[Message] = []
    for item in raw or []:
        message = Message.from_raw(item)
        if message is not None:
            messages.append(message)
    return messages


# ---------------------------------------------------------------------------
# Run events
# ---------------------------------------------------------------------------


class Event(BaseModel):
    """One structured event from a run, mapped from an ACP ``session/update``.

    ``type`` is one of ``message``, ``thought``, ``tool_call``, ``tool_result``, ``data``,
    ``file``, ``interaction_*``, ``attachment_delivery``, ``usage``, ``error``, or ``done``.
    ``data`` carries the rest verbatim.
    """

    type: str
    data: Dict[str, Any] = Field(default_factory=dict)

    @classmethod
    def from_wire(cls, raw: Any) -> Optional["Event"]:
        if not isinstance(raw, dict) or not raw.get("type"):
            return None
        return cls(type=str(raw["type"]), data=raw)


# A live event sink. Synchronous: adapters invoke it as events arrive (or as a batch).
EventSink = Callable[[Event], None]


# ---------------------------------------------------------------------------
# Cross-boundary plumbing
# ---------------------------------------------------------------------------


class TraceContext(BaseModel):
    """The run's tracing inputs, captured once per turn and serialized into TWO role-separated wire
    objects (this is one capture, not one wire field).

    The fields below are the flat capture (what the service reads off the active span and env), but
    they play three different roles, so they ride the wire grouped by role rather than in one
    ``trace`` bucket (see the trace/telemetry interface restructure):

    - ``traceparent`` / ``baggage`` are per-call protocol CONTEXT (the W3C trace-context propagation
      headers, kept verbatim). They ride ``context.propagation`` via :meth:`context_to_wire`.
    - ``endpoint`` / ``authorization`` / ``capture_content`` are operator-owned telemetry CONFIG +
      POLICY + CREDENTIAL: where spans export, what is captured, and the exporter auth. They ride
      ``telemetry`` via :meth:`telemetry_to_wire`, with the credential nested under the exporter's
      ``headers`` rather than as a free-floating field.

    All fields optional; with none set the run traces standalone (or not at all), the
    standalone-SDK case."""

    traceparent: Optional[str] = None
    baggage: Optional[str] = None
    endpoint: Optional[str] = None  # OTLP traces URL
    authorization: Optional[str] = Field(default=None, repr=False)
    capture_content: bool = True

    def context_to_wire(self) -> Dict[str, Any]:
        """The per-call propagation CONTEXT (W3C ``traceparent`` / ``baggage``), grouped under
        ``context.propagation`` so it reads as protocol context, not config."""
        return {
            "propagation": {
                "traceparent": self.traceparent,
                "baggage": self.baggage,
            }
        }

    def telemetry_to_wire(self) -> Dict[str, Any]:
        """The telemetry CONFIG: the capture POLICY (``capture.content.enabled``) and the OTLP
        exporter destination (``exporters.otlp.endpoint``) with the CREDENTIAL nested under the
        exporter's standard ``authorization`` header."""
        return {
            "capture": {"content": {"enabled": self.capture_content}},
            "exporters": {
                "otlp": {
                    "endpoint": self.endpoint,
                    "headers": {"authorization": self.authorization},
                }
            },
        }


class RunContextReference(BaseModel):
    """One workflow entity inside :class:`RunContextWorkflow` — the artifact, the variant, or
    the revision (direct-call tools, Phase 3a).

    Mirrors the platform's canonical workflow reference shape (``{id, slug, version}``, the API's
    ``Reference``) so the run-context identity reads the same way the rest of the platform names a
    workflow entity. ``version`` is meaningful only for a revision; it stays unset on the artifact
    and the variant. All fields optional and best-effort."""

    id: Optional[str] = None
    slug: Optional[str] = None
    version: Optional[str] = None


class RunContextWorkflow(BaseModel):
    """The running workflow's own identity (direct-call tools, Phase 3a).

    Part of the per-turn :class:`RunContext` blob, grouped into the same three entities the
    platform uses for a workflow — the ``artifact`` (the workflow), the ``variant``, and the
    ``revision`` — each an ``{id, slug, version}`` :class:`RunContextReference`. A self-targeting
    platform tool binds one of these into its request body server-side (e.g.
    ``$ctx.workflow.variant.id`` for "update myself"), so the model supplies only the payload and
    cannot retarget a different variant. ``is_draft`` says whether the run targets a committed
    revision (``False``) or an uncommitted playground draft (``True``); it is inferred from whether
    a stored revision was referenced. All fields optional and best-effort: the service fills what
    it holds and omits the rest."""

    artifact: Optional[RunContextReference] = None
    variant: Optional[RunContextReference] = None
    revision: Optional[RunContextReference] = None
    is_draft: Optional[bool] = None


class RunContextTrace(BaseModel):
    """The current run's own trace identity (direct-call tools, Phase 3a).

    A tool that acts on the run's own trace (e.g. "annotate my trace") binds
    ``$ctx.trace.trace_id`` into its request body server-side."""

    trace_id: Optional[str] = None
    span_id: Optional[str] = None


class RunContextRun(BaseModel):
    """The current run's own identity inside ``runContext``.

    ``kind`` is deliberately nested under ``run`` so ``$ctx.run.kind`` is protocol context, not a
    new top-level command field. Reserved platform handlers use it to identify child test runs.
    """

    kind: Optional[str] = None


class RunContext(BaseModel):
    """The run's own context, delivered on ``/run`` and refreshed per turn (direct-call tools,
    Phase 3a; see ``projects/direct-call-tools/run-context.md``).

    The service computes this from the invocation's own trace + workflow identity and sends it on
    the ``/run`` request. It is consumed by tool context bindings: ``call.context`` on direct-call specs and
    ``contextBindings`` on callRef specs. The runner fills bound request fields from this blob at dispatch, server-side and hidden from the model.
    The model never reads run context directly.

    The inner keys are deliberately snake_case (``workflow.variant.id``, ``trace.trace_id``): they
    are the binding NAMESPACE that a catalog entry's ``$ctx.<dotted.path>`` token addresses, so
    they match those tokens exactly rather than the wire's camelCase convention. The service sends
    the conversation id through the top-level ``sessionId`` field; the runner adds the live
    ``$ctx.session.id`` token to its internal dispatch blob, never through this model. ``to_wire``
    emits only the sub-objects/fields that are set, so a run with no identity yields an empty blob
    (and the serializer omits the key entirely)."""

    run: Optional[RunContextRun] = None
    workflow: Optional[RunContextWorkflow] = None
    trace: Optional[RunContextTrace] = None

    def to_wire(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {}
        if self.run is not None:
            run = {
                key: value
                for key, value in self.run.model_dump().items()
                if value is not None
            }
            if run:
                out["run"] = run
        if self.workflow is not None:
            workflow: Dict[str, Any] = {}
            for entity in ("artifact", "variant", "revision"):
                reference = getattr(self.workflow, entity)
                if reference is not None:
                    fields = {
                        key: value
                        for key, value in reference.model_dump().items()
                        if value is not None
                    }
                    if fields:
                        workflow[entity] = fields
            if self.workflow.is_draft is not None:
                workflow["is_draft"] = self.workflow.is_draft
            if workflow:
                out["workflow"] = workflow
        if self.trace is not None:
            trace = {
                key: value
                for key, value in self.trace.model_dump().items()
                if value is not None
            }
            if trace:
                out["trace"] = trace
        return out


SessionOrigin = Literal["manual", "trigger", "channel", "api", "calling_session"]


class SessionContext(BaseModel):
    """API-supplied facts rendered by the SDK for the current turn.

    The name and turn facts are prompt inputs, not tool bindings or environment configuration.
    The runner receives only the rendered text as ``turnContext``. ``agent_slug`` is the
    agent's own slug: ``start_session`` takes a slug or an id, never the display name.

    ``runner_address`` is not a prompt input. It is the runner pod that ran the session's last
    turn, a routing hint the transport prefers over the Service URL. ``runner_replica_id`` is
    that pod's replica id: the transport uses the address only when the pod there answers with
    it. Neither is rendered and neither rides the ``/run`` body.
    """

    agent_name: Optional[str] = None
    agent_slug: Optional[str] = None
    session_name: Optional[str] = None
    first_turn: Optional[bool] = None
    runner_address: Optional[str] = None
    runner_replica_id: Optional[str] = None
    # Who created the session; a session with no row yet reads ``manual``, as the API reads an
    # unrecorded origin. Not rendered; it gates the tools only a person in the app can use.
    origin: Optional[SessionOrigin] = None


# ---------------------------------------------------------------------------
# Run result
# ---------------------------------------------------------------------------


class AgentResult(BaseModel):
    """A run's reply plus structured metadata. ``output`` is the final assistant text;
    ``usage`` rolls token/cost onto a workflow span; ``capabilities`` is what the harness
    was probed to support."""

    output: str = ""
    messages: List[Message] = Field(default_factory=list)
    events: List[Event] = Field(default_factory=list)
    usage: Optional[Dict[str, Any]] = None
    stop_reason: Optional[str] = None
    capabilities: Optional[HarnessCapabilities] = None
    session_id: Optional[str] = None
    model: Optional[str] = None
    trace_id: Optional[str] = None
    # The sandbox provider the run executed on, after the runner's harness routing.
    sandbox: Optional[str] = None


class SandboxSecretReference(BaseModel):
    """The secret a sandbox variable gets. An ``agent`` reference names a slug, in the
    project's list or, with ``namespace: "organization"``, the organization's. A ``user``
    reference names nothing: the secret the run person chose for this agent fills it."""

    model_config = ConfigDict(extra="forbid")
    slug: Optional[str] = None
    # Left out of the dump when unset, so a saved reference keeps its shape.
    namespace: Optional[Literal["organization"]] = Field(
        default=None, exclude_if=lambda value: value is None
    )
    account_source: Optional[AccountSource] = Field(
        default=None, exclude_if=lambda value: value is None
    )

    @model_validator(mode="after")
    def _slug_matches_account_source(self) -> "SandboxSecretReference":
        if self.account_source == "user":
            if self.slug is not None or self.namespace is not None:
                raise ValueError("a 'user' secret names no slug and no namespace")
        elif not self.slug:
            raise ValueError("a secret reference needs a slug")
        return self


class SandboxEnvironmentBinding(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["env"] = "env"
    name: str


class SandboxCredentialConfig(BaseModel):
    # The input can hold an inline secret value; errors must not echo it.
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    secret: SandboxSecretReference
    binding: SandboxEnvironmentBinding


class ResolvedSandboxCredential(BaseModel):
    model_config = ConfigDict(extra="forbid")
    binding: EnvironmentCredentialBinding
    value: str = Field(repr=False, min_length=1)

    def to_wire(self) -> Dict[str, Any]:
        return {"binding": self.binding.to_wire(), "value": self.value}


# ---------------------------------------------------------------------------
# The neutral agent definition + run selection
# ---------------------------------------------------------------------------


class AgentTemplate(BaseModel):
    """What an agent is and how it runs — the parsed agent template. ``instructions`` becomes
    ``AGENTS.md``. ``tools`` are provider-agnostic references; resolving them into runnable
    specs is the caller's job (the Agenta service does it server-side).

    The authoring template is one object at ``parameters.agent``: the definition flat
    (instructions/llm/tools/mcps/skills) plus nested ``harness`` / ``runner`` / ``sandbox`` sections
    (see ``big-agents-audit/agent-template-migration.md``). This runtime model is the FLATTENED parse
    of it: the harness adapters and ``wire_*`` methods read these flat fields. ``from_params`` reads
    the template and projects it here.

    ``harness`` / ``sandbox`` / ``permission_default`` are the execution selectors: which coding
    agent to drive (``harness.kind``), where it runs (``sandbox.kind``), and the runner-enforced
    default permission mode (``runner.permissions.default``). ``sandbox`` is a backend/environment concern the caller
    reads to pick a backend; it never enters the neutral run.

    ``harness_permissions`` is the selected harness's first-class allow/ask/deny posture (was
    ``harness_kwargs.<gating-harness>.permissions``); a gating harness (Claude) renders it into
    its settings. ``harness_extras`` is the selected harness's escape-hatch bag (was the keyed
    ``harness_kwargs`` slice), e.g. Pi's ``system`` / ``append_system`` prompt overrides. Only
    the selected harness's slice is carried — the keyed-by-harness bag collapses at parse time.
    """

    model_config = ConfigDict(populate_by_name=True)

    instructions: Optional[str] = None
    # ``model`` is the plain string every caller reads and hands to a harness. ``model_ref`` is
    # the structured provider/model/connection ref, populated only when the incoming model is
    # structured (a dict or a ``ModelRef``); a plain string leaves it ``None`` so a string-only
    # config's wire is byte-identical. See ``_split_model_ref`` and the provider-model-auth design.
    model: Optional[str] = None
    model_ref: Optional[ModelRef] = None
    tools: List[ToolConfig] = Field(default_factory=list)
    mcp_servers: List[MCPServerConfig] = Field(default_factory=list)
    skills: List[SkillTemplate] = Field(default_factory=list)
    # The selected harness's slice (the keyed-by-harness bag collapses at parse time).
    harness_permissions: Dict[str, Any] = Field(default_factory=dict)
    harness_extras: Dict[str, Any] = Field(default_factory=dict)
    sandbox_permission: Optional[SandboxPermission] = None
    sandbox_credentials: List[SandboxCredentialConfig] = Field(default_factory=list)
    # The drives the agent attaches, the one that holds its tools and app files, and whether
    # its session keeps a working folder in the store. ``drives`` None is the legacy
    # configuration: the run keeps today's agent drive found by the agent's id.
    drives: Optional[List[AgentDrive]] = None
    home_drive: Optional[str] = None
    has_session_drive: bool = True

    @field_validator("drives", mode="before")
    @classmethod
    def _check_drives(cls, value: Any) -> Optional[List[AgentDrive]]:
        return validate_agent_drives(value)

    @field_validator("has_session_drive", mode="before")
    @classmethod
    def _check_has_session_drive(cls, value: Any) -> bool:
        return validate_has_session_drive(value)

    @model_validator(mode="after")
    def _check_home_drive(self) -> "AgentTemplate":
        validate_home_drive(self.home_drive, self.drives)
        return self

    # The execution selectors: the coding agent to drive, where it runs, and the runner-enforced
    # default permission mode (sourced from ``runner.permissions.default``).
    harness: str = "pi_core"
    # A template that names no sandbox runs on the deployment's default provider, not always
    # on ``local`` (which a hardened deployment does not enable).
    sandbox: str = Field(default_factory=run_default_sandbox_provider)
    permission_default: PermissionMode = "allow_reads"

    @model_validator(mode="before")
    @classmethod
    def _coerce_model_ref(cls, data: Any) -> Any:
        return _split_model_ref(data)

    @field_validator("tools", mode="before")
    @classmethod
    def _coerce_tools(cls, value: Any) -> List[ToolConfig]:
        # Tolerance is deliberately narrow. A legacy ``gateway`` entry predates the rework
        # and no migration ever rewrote one, so an unrepairable one is dropped rather than
        # allowed to fail every run of an agent nobody can edit back into shape.
        #
        # Every OTHER refusal still fails the run, loudly and unchanged: a typo in a tool
        # name, a malformed connection entry, and two conflicting policies for the same
        # integration are all real misconfigurations the author must see. Dropping those
        # would take a tool the author believes is configured and make it vanish in silence.
        entries = _as_list(value)
        result = coerce_tool_configs(entries, on_error="collect")
        for diagnostic in result.diagnostics:
            entry = (
                entries[diagnostic.index]
                if 0 <= diagnostic.index < len(entries)
                else None
            )
            if not _is_legacy_gateway_entry(entry):
                raise ToolConfigurationError(
                    diagnostic.message,
                    index=diagnostic.index,
                    value=entry,
                    issues=diagnostic.issues,
                )
            log.warning(
                "agent: dropped an unrepairable legacy gateway tool entry: %s",
                diagnostic.message,
            )
        return result.tool_configs

    @field_validator("mcp_servers", mode="before")
    @classmethod
    def _coerce_mcp_servers(cls, value: Any) -> List[MCPServerConfig]:
        return parse_mcp_server_configs(_as_list(value))

    @field_validator("skills", mode="before")
    @classmethod
    def _coerce_skills(cls, value: Any) -> List[SkillTemplate]:
        return parse_skill_templates(_as_list(value))

    @classmethod
    def from_params(
        cls,
        params: Dict[str, Any],
        *,
        defaults: Optional["AgentTemplate"] = None,
    ) -> "AgentTemplate":
        """Build an :class:`AgentTemplate` from a request/config dict.

        Accepts two shapes, in priority order: the agent template at ``parameters.agent``
        (``{instructions, llm, tools, mcps, skills, harness, runner, sandbox}``), and the playground
        ``prompt`` prompt-template (system message -> instructions, ``llm_config`` -> model + tools)
        for a bare chat run. Unset fields fall back to ``defaults``. The execution selectors are read
        from the template's nested ``harness`` / ``runner`` / ``sandbox`` sections; the selected
        harness's ``permissions`` / ``extras`` collapse onto the flat ``harness_permissions`` /
        ``harness_extras`` here.
        """
        # Fail loud on a pre-migration flat template or unknown selector keys BEFORE parsing, so a
        # stale caller gets a named 400 instead of silently running defaults (finding F-016).
        _validate_agent_template_shape(params)
        base = defaults or cls()
        try:
            instructions, model, tools = _parse_agent_fields(params, base)
            harness, sandbox, permission_default = _parse_run_selection(params, base)
            harness_permissions, harness_extras = _parse_harness_slice(params, base)
        except (AttributeError, TypeError) as error:
            # The field readers expect objects and lists where the template has them; a
            # value of another type (``prompt.llm_config`` as a string, say) is the
            # caller's configuration, not a server fault: answer 400.
            raise AgentTemplateShapeError(
                f"a field of the agent template has the wrong type: {error}"
            ) from error
        try:
            return cls(
                instructions=instructions,
                model=model,
                tools=_as_list(tools),
                mcp_servers=_parse_mcp_servers_raw(params, base),
                skills=_parse_skills_raw(params, base),
                harness_permissions=harness_permissions,
                harness_extras=harness_extras,
                sandbox_permission=_parse_sandbox_permission(params, base),
                sandbox_credentials=_parse_sandbox_credentials(params, base),
                drives=_drive_field(params, "drives", base.drives),
                home_drive=_drive_field(params, "home_drive", base.home_drive),
                has_session_drive=_drive_field(
                    params, "has_session_drive", base.has_session_drive
                ),
                harness=harness,
                sandbox=sandbox,
                permission_default=permission_default,
            )
        except ValidationError as error:
            # A field value the template does not accept (a `connection.mode` it does not
            # know, say) is the caller's configuration, not a server fault: answer 400. Name
            # each field and the rule only; the raw input values may hold credentials.
            raise AgentTemplateShapeError(
                "; ".join(
                    f"{'.'.join(str(part) for part in issue['loc'])}: {issue['msg']}"
                    for issue in error.errors()
                )
            ) from error


# ---------------------------------------------------------------------------
# Per-harness configs (what an adapter consumes)
# ---------------------------------------------------------------------------


class HarnessAgentTemplate(BaseModel):
    """Base for a harness-specific config. A Harness produces one of these from the neutral
    config; a backend plumbs it as-is, with no business logic about how the harness works.

    The two subclasses differ in their *shape*, not just their identity, because the
    harnesses differ: Pi takes built-in tool names plus native tool specs; Claude has no
    built-ins and delivers tools over MCP. Both ship the same runner permission plan.
    ``wire_tools`` is where each config emits its own tool/permission
    fields for the ``/run`` payload.
    """

    model_config = ConfigDict(populate_by_name=True)

    harness: ClassVar[HarnessKind]

    agents_md: Optional[str] = None
    # ``model`` stays the plain string handed to the harness. ``model_ref`` carries author
    # intent for resolution; only the resolved connection crosses the runner boundary.
    model: Optional[str] = None
    model_ref: Optional[ModelRef] = None
    # ``resolved_connection`` carries the route and typed credential bindings produced by the
    # resolver. It serializes as one consumer-owned ``modelConnection`` object.
    resolved_connection: Optional[ResolvedConnection] = None
    tool_callback: Optional[ToolCallback] = None
    mcp_servers: List[ResolvedMCPServer] = Field(default_factory=list)
    skills: List[SkillTemplate] = Field(default_factory=list)
    sandbox_permission: Optional[SandboxPermission] = None
    sandbox_credentials: List[ResolvedSandboxCredential] = Field(
        default_factory=list, repr=False
    )
    permission_default: PermissionMode = "allow_reads"
    # The selected harness's first-class allow/ask/deny posture, carried verbatim from
    # ``AgentTemplate.harness_permissions`` by the harness adapter. A gating harness's CONFIG renders
    # it into files for the wire (see :meth:`wire_harness_files`); the raw slice does not ride the
    # wire.
    harness_permissions: Dict[str, Any] = Field(default_factory=dict)
    # Agenta-owned static and configuration-derived guidance. The runner chooses the existing
    # delivery channel from the harness and keeps this value outside lifecycle fingerprints.
    platform_instructions: Optional[str] = None
    drives: Optional[List[AgentDrive]] = None
    home_drive: Optional[str] = None
    has_session_drive: bool = True

    @field_validator("drives", mode="before")
    @classmethod
    def _check_drives(cls, value: Any) -> Optional[List[AgentDrive]]:
        return validate_agent_drives(value)

    @field_validator("has_session_drive", mode="before")
    @classmethod
    def _check_has_session_drive(cls, value: Any) -> bool:
        return validate_has_session_drive(value)

    @model_validator(mode="after")
    def _check_home_drive(self) -> "HarnessAgentTemplate":
        validate_home_drive(self.home_drive, self.drives)
        return self

    @model_validator(mode="before")
    @classmethod
    def _coerce_model_ref(cls, data: Any) -> Any:
        return _split_model_ref(data)

    @field_validator("mcp_servers", mode="before")
    @classmethod
    def _coerce_resolved_mcp_servers(cls, value: Any) -> List[ResolvedMCPServer]:
        return [
            item
            if isinstance(item, ResolvedMCPServer)
            else ResolvedMCPServer.model_validate(item)
            for item in value or []
        ]

    @field_validator("skills", mode="before")
    @classmethod
    def _coerce_skills(cls, value: Any) -> List[SkillTemplate]:
        return [
            item
            if isinstance(item, SkillTemplate)
            else SkillTemplate.model_validate(item)
            for item in value or []
        ]

    def wire_permissions(self) -> Dict[str, Any]:
        """The runner permission plan this harness contributes to the ``/run`` payload."""
        permissions: Dict[str, Any] = {"default": self.permission_default}
        rules = wire_author_permission_rules(
            self.harness_permissions, self.permission_default
        )
        if rules:
            permissions["rules"] = rules
        return {"permissions": permissions}

    def wire_tools(self) -> Dict[str, Any]:
        """The tool + permission fields this harness contributes to the ``/run`` payload."""
        raise NotImplementedError

    def wire_prompt(self) -> Dict[str, Any]:
        """The system-prompt fields this harness contributes to the ``/run`` payload. Empty
        by default; a harness that exposes prompt overrides (Pi) emits them here."""
        return {}

    def wire_platform_instructions(self) -> Dict[str, Any]:
        """The internal ``platformInstructions`` field for the ``/run`` payload."""
        if not self.platform_instructions:
            return {}
        return {"platformInstructions": self.platform_instructions}

    def wire_mcp(self) -> Dict[str, Any]:
        """The ``mcpServers`` field for the ``/run`` payload. Omitted when none are declared so
        a tool-free run's payload is unchanged (the golden wire contract)."""
        if not self.mcp_servers:
            return {}
        return {"mcpServers": mcp_servers_to_wire(self.mcp_servers)}

    def wire_skills(self) -> Dict[str, Any]:
        """The ``skills`` field for the ``/run`` payload. Skills are not tools, so they ride
        their own seam (sibling of :meth:`wire_mcp`). Omitted when none are declared so a
        skill-free run's payload is unchanged (the golden wire contract). Every entry is a
        resolved inline package by the time the wire is built."""
        if not self.skills:
            return {}
        return {"skills": skills_to_wire(self.skills)}

    def wire_sandbox_permission(self) -> Dict[str, Any]:
        """The ``sandboxPermission`` field for the ``/run`` payload. Omitted when unset so a
        run without a declared boundary is unchanged (the golden wire contract). Plumbing only:
        the runner does not enforce it yet (a later slice applies it on the sandbox provider)."""
        if self.sandbox_permission is None:
            return {}
        return {"sandboxPermission": self.sandbox_permission.to_wire()}

    def wire_drives(self) -> Dict[str, Any]:
        """The ``drives``, ``homeDrive`` and ``hasSessionDrive`` fields for the ``/run`` payload.
        A legacy configuration (no ``drives``) sends only ``hasSessionDrive``, so the runner
        keeps today's agent drive; otherwise the runner mounts exactly what it names."""
        if self.drives is None:
            return {"hasSessionDrive": self.has_session_drive}
        return {
            "drives": [drive.to_wire() for drive in self.drives],
            "homeDrive": self.home_drive,
            "hasSessionDrive": self.has_session_drive,
        }

    def wire_sandbox_credentials(self) -> Dict[str, Any]:
        if not self.sandbox_credentials:
            return {}
        return {
            "sandboxCredentials": [item.to_wire() for item in self.sandbox_credentials]
        }

    def wire_harness_files(self) -> Dict[str, Any]:
        """The generic ``harnessFiles`` field for the ``/run`` payload: files this harness's config
        renders to drop in the session cwd before the session starts. Empty by default (Pi/Agenta
        render none), so a config that produces no files is unchanged (the golden wire contract).

        This is where the per-harness translation of the harness's first-class ``permissions`` /
        ``extras`` slice happens in Python (it used to happen in the TS runner). A harness that turns
        its own slice into a config file overrides this; the runner is then a dumb writer that
        materializes each ``{path, content}`` entry into the cwd (``path`` relative to cwd) and has
        no harness knowledge."""
        return {}

    def wire_harness_mode(self) -> Dict[str, Any]:
        """The harness-specific ACP session mode override for the ``/run`` payload."""
        return {}

    def wire_connection_ref(self) -> Dict[str, Any]:
        """The author's connection CHOICE for the ``/run`` payload, not its resolved contents.

        This is the reference the author picked in the config (``self_managed``, or an Agenta
        connection named by slug). It stays separate from ``modelConnection`` because the two
        answer different questions: this one is "which connection did the author select", which
        the runner reads to route a named OpenAI-compatible Pi run through its models.json path
        (``pi-model-config.ts``); ``modelConnection`` is "what did that connection resolve to",
        which is credential material.

        Empty when ``model_ref`` is unset, and empty for the project default (``agenta`` with no
        slug) because that carries no information beyond the model itself, so a default run's
        payload stays byte-identical.
        """
        if self.model_ref is None:
            return {}
        connection = self.model_ref.connection
        if connection.mode == "agenta" and connection.slug is None:
            return {}
        wire: Dict[str, Any] = {"mode": connection.mode}
        if connection.slug is not None:
            wire["slug"] = connection.slug
        if connection.is_organization:
            wire["scope"] = connection.scope
        return {"connection": wire}

    def wire_model_connection(self) -> Dict[str, Any]:
        """The resolved model route and credentials, grouped under their consumer.

        ``modelCapabilities`` (resolved input modalities) is hoisted to the top level of the
        request: the runner's attachment-delivery chain reads ``request.modelCapabilities``,
        not the connection object.
        """
        if self.resolved_connection is None:
            return {}
        connection_wire = self.resolved_connection.to_wire()
        out: Dict[str, Any] = {"model": self.resolved_connection.model}
        capabilities = connection_wire.pop("modelCapabilities", None)
        if capabilities is not None:
            out["modelCapabilities"] = capabilities
        out["modelConnection"] = connection_wire
        return out


class PiAgentTemplate(HarnessAgentTemplate):
    """Pi's config. Resolved tool specs are delivered natively (Pi has no MCP; the runner
    registers them through the Pi extension). Built-in tools are not configured here: the
    runner activates all of them on every run. Pi has no native gate; the runner relay
    enforces the shared permission plan.

    ``system`` and ``append_system`` are Pi's two system-prompt layers, distinct from
    ``agents_md``. ``system`` *replaces* Pi's built-in base prompt outright (Pi's ``SYSTEM.md``
    / ``--system-prompt``); ``append_system`` *adds* to the base prompt without replacing it
    (Pi's ``APPEND_SYSTEM.md`` / ``--append-system-prompt``). Both are independent of
    ``agents_md``: Pi still appends the AGENTS.md project context after the system prompt
    either way, so AGENTS.md remains the right home for project conventions and these are
    only for changing or extending Pi's base persona."""

    harness: ClassVar[HarnessKind] = HarnessKind.PI

    def wire_model_connection(self) -> Dict[str, Any]:
        """Keep Pi's selector provider-qualified so equal model suffixes cannot misroute.

        ``modelConnection.provider`` describes credential ownership, but Pi routes on the
        top-level model string. Agenta inherits this behavior; Claude keeps its bare aliases.
        """
        wire = super().wire_model_connection()
        if not wire or self.resolved_connection is None:
            return wire
        provider = self.resolved_connection.provider
        model = self.resolved_connection.model
        prefix = f"{provider}/" if provider else ""
        # A custom endpoint's model id is the upstream's own name and may itself start with
        # the provider family (`openai/gpt-oss-120b` on Groq). The runner takes exactly one
        # `<provider>/` off a custom route's model, so the prefix is always added there.
        already_prefixed = (
            model.startswith(prefix) and self.resolved_connection.deployment != "custom"
        )
        wire["model"] = model if not prefix or already_prefixed else f"{prefix}{model}"
        return wire

    tool_specs: List[ToolSpec] = Field(
        default_factory=list,
        validation_alias=AliasChoices("tool_specs", "custom_tools"),
    )
    system: Optional[str] = None
    append_system: Optional[str] = None

    @field_validator("tool_specs", mode="before")
    @classmethod
    def _coerce_tool_specs(cls, value: Any) -> List[ToolSpec]:
        return [coerce_tool_spec(item) for item in value or []]

    @property
    def custom_tools(self) -> List[Dict[str, Any]]:
        return [tool_spec.to_wire() for tool_spec in self.tool_specs]

    def wire_tools(self) -> Dict[str, Any]:
        return {
            # Deprecated field, ignored by a current runner. Populated with every built-in so an
            # older runner (which still reads it as a grant list) activates the same set.
            "tools": list(PI_BUILTIN_TOOL_NAMES),
            "customTools": [tool_spec.to_wire() for tool_spec in self.tool_specs],
            "toolCallback": self.tool_callback.to_wire()
            if self.tool_callback
            else None,
            **self.wire_permissions(),
        }

    def wire_prompt(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {}
        if self.system is not None:
            out["systemPrompt"] = self.system
        if self.append_system is not None:
            out["appendSystemPrompt"] = self.append_system
        return out


class ClaudeAgentTemplate(HarnessAgentTemplate):
    """Claude's config. No Pi built-ins; tools are delivered over MCP."""

    harness: ClassVar[HarnessKind] = HarnessKind.CLAUDE

    tool_specs: List[ToolSpec] = Field(
        default_factory=list,
        validation_alias=AliasChoices("tool_specs", "custom_tools"),
    )

    @field_validator("tool_specs", mode="before")
    @classmethod
    def _coerce_tool_specs(cls, value: Any) -> List[ToolSpec]:
        return [coerce_tool_spec(item) for item in value or []]

    @property
    def custom_tools(self) -> List[Dict[str, Any]]:
        return [tool_spec.to_wire() for tool_spec in self.tool_specs]

    def wire_tools(self) -> Dict[str, Any]:
        return {
            "tools": [],  # Claude has no Pi built-in tools
            "customTools": [tool_spec.to_wire() for tool_spec in self.tool_specs],
            "toolCallback": self.tool_callback.to_wire()
            if self.tool_callback
            else None,
            **self.wire_permissions(),
        }

    def wire_harness_files(self) -> Dict[str, Any]:
        """Render the Claude harness's permission settings into a ``.claude/settings.json`` file
        the runner drops in the cwd. This is the claude adapter (Layer 1 translation), done in
        Python: parse the author's first-class ``harness_permissions`` slice, merge the Layer-2
        ``sandbox_permission`` derivation, the per-MCP-server Layer-3 permissions, and the
        per-resolved-tool Layer-3 permissions (``tool_specs`` -> ``mcp__agenta-tools__<tool>`` rules,
        F-046), and emit one ``harnessFiles`` entry. The resolved-tool rules matter because Claude
        Code's own permission gate fires BEFORE the runner relay, so without an ``allow`` rule an
        ``allow`` tool always parks. Omitted when Claude has nothing to write (no author options and
        no derived rules), so a boundary-free Claude run is byte-identical to before."""
        # Lazy import: ``adapters.claude_settings`` is light, but importing it at module top would
        # run ``adapters/__init__`` (which imports the harness adapters, which import this module),
        # so it is imported here to keep ``dtos`` free of that cycle.
        from .adapters.claude_settings import build_claude_settings_files

        files = build_claude_settings_files(
            self.harness_permissions,
            self.sandbox_permission,
            self.mcp_servers,
            self.tool_specs,
            self.permission_default,
        )
        if not files:
            return {}
        return {"harnessFiles": files}


class CodexAgentTemplate(HarnessAgentTemplate):
    """Codex's config. No Pi built-ins; tools are delivered over MCP."""

    harness: ClassVar[HarnessKind] = HarnessKind.CODEX

    tool_specs: List[ToolSpec] = Field(
        default_factory=list,
        validation_alias=AliasChoices("tool_specs", "custom_tools"),
    )

    @field_validator("tool_specs", mode="before")
    @classmethod
    def _coerce_tool_specs(cls, value: Any) -> List[ToolSpec]:
        return [coerce_tool_spec(item) for item in value or []]

    @property
    def custom_tools(self) -> List[Dict[str, Any]]:
        return [tool_spec.to_wire() for tool_spec in self.tool_specs]

    def wire_tools(self) -> Dict[str, Any]:
        return {
            "tools": [],  # Codex has no Pi built-in tools
            "customTools": [tool_spec.to_wire() for tool_spec in self.tool_specs],
            "toolCallback": self.tool_callback.to_wire()
            if self.tool_callback
            else None,
            **self.wire_permissions(),
        }

    def wire_harness_mode(self) -> Dict[str, Any]:
        """The author's Codex ACP session-mode override, from the ``permissions.mode`` option.

        One of ``agent`` / ``read-only`` / ``agent-full-access``; absent means the platform default
        ``agent-full-access`` (D-008). The runner image patches codex-acp's full-access preset from
        ``approvalPolicy: "never"`` to ``untrusted``, so Codex asks before every file patch and
        every shell command it does not know to be safe, and the run's ``permissions`` policy
        answers each request (``allow`` approves it, ``allow_reads`` approves a read-hinted request
        and parks a card for any other, and ``ask`` parks a card for every request).
        ``read-only`` keeps ``on-request``. ``agent`` is codex-acp's "Auto review" preset, where a
        reviewer model inside Codex answers its own requests, so the run's policy does not see
        them. Codex's own bubblewrap sandbox fails to initialize in our containers, so shell under
        ``agent`` and ``read-only`` is noisy; full access avoids that.
        An invalid value emits nothing (byte-identical wire; the golden contract)."""
        mode = self.harness_permissions.get("mode")
        if mode not in {"agent", "read-only", "agent-full-access"}:
            return {}
        return {"harnessMode": mode}

    def wire_harness_files(self) -> Dict[str, Any]:
        """Render the Codex harness's configuration into a ``.codex/config.toml`` file the runner
        drops in the cwd (``CODEX_HOME`` points at ``<cwd>/.codex``). This is the Codex adapter
        (Layer 1 translation), done in Python: parse the author's first-class ``harness_permissions``
        slice, carrying Codex's native ``approval_policy`` and ``sandbox_mode`` options verbatim.
        Omitted when Codex has nothing authored to write, so a text-only Codex run is byte-identical
        to before (the golden wire contract) and Codex runs under the ACP adapter's default mode.
        Layer 2 and Layer 3 rule derivation, and the platform default posture (decision D-008),
        land in the permissions milestone; no defaults are baked here (the ``codex-acp`` bridge
        overrides a config-file ``sandbox_mode`` with its per-turn ACP mode preset anyway, per
        ``spike/derisk-findings.md`` P2)."""
        # Lazy import: ``adapters.codex_settings`` is light, but importing it at module top would
        # run ``adapters/__init__`` (which imports the harness adapters, which import this module),
        # so it is imported here to keep ``dtos`` free of that cycle.
        from .adapters.codex_settings import build_codex_settings_files

        # Managed vs subscription decides the file-free auth provider block (D-002 final ruling).
        # The resolved connection is the authority (``credential_mode`` "env"/"none" = managed,
        # "runtime_provided" = subscription). When it is not threaded, fall back to the author's
        # connection intent so an explicit ``self_managed`` (subscription) is still excluded;
        # everything else defaults to managed, matching the runner's ``isManagedCodexRun``.
        credential_mode: Optional[str] = None
        gateway_base_url: Optional[str] = None
        gateway_header: Optional[str] = None
        gateway_model: Optional[str] = None
        if self.resolved_connection is not None:
            credential_mode = self.resolved_connection.credential_mode
            if self.resolved_connection.gateway_credentials is not None:
                gateway_header = self.resolved_connection.gateway_credentials.header
                if self.resolved_connection.endpoint is not None:
                    gateway_base_url = self.resolved_connection.endpoint.base_url
                    # The SAME id `wire_model_connection` puts on the wire, so the model the
                    # config declares and the model the runner would ask for are one string.
                    gateway_model = self.resolved_connection.model
        elif (
            self.model_ref is not None
            and self.model_ref.connection is not None
            and self.model_ref.connection.mode == "self_managed"
        ):
            credential_mode = "runtime_provided"

        files = build_codex_settings_files(
            self.harness_permissions,
            self.sandbox_permission,
            self.mcp_servers,
            self.tool_specs,
            self.permission_default,
            credential_mode=credential_mode,
            gateway_base_url=gateway_base_url,
            gateway_header=gateway_header,
            model=gateway_model,
        )
        if not files:
            return {}
        return {"harnessFiles": files}


class MockAgentTemplate(HarnessAgentTemplate):
    """The mock harness's config. No real coding agent, no tools, no network. ``behavior``
    names the deterministic behavior the runner resolves in-process; ``behavior_kwargs`` is a
    free-form bag passed through verbatim. Neither is validated or privileged here: resolving
    the name is the runner's job, matching the ``mock_v0`` service-level selector pattern."""

    harness: ClassVar[HarnessKind] = HarnessKind.MOCK

    behavior: Optional[str] = None
    behavior_kwargs: Dict[str, Any] = Field(default_factory=dict)

    def wire_tools(self) -> Dict[str, Any]:
        return {}

    def wire_harness_files(self) -> Dict[str, Any]:
        """Render the behavior selection into a ``.agenta/mock.json`` file the runner drops in
        the cwd; the mock reads its own config from its cwd, the same generic mechanism as the
        Claude and Codex settings files."""
        content = json.dumps(
            {"behavior": self.behavior, "kwargs": self.behavior_kwargs}
        )
        return {"harnessFiles": [{"path": ".agenta/mock.json", "content": content}]}


# ---------------------------------------------------------------------------
# The session bundle
# ---------------------------------------------------------------------------


class SessionConfig(BaseModel):
    """Everything one run needs except where it runs.

    ``agent`` is the agent definition. Model routing and credentials are carried by
    ``resolved_connection``. The ``custom_tools`` / ``tool_callback`` pair
    is the resolved tool delivery (Agenta produces it server-side; empty for a bare standalone
    run); built-in tools are not part of it, the runner activates them. The agent config's
    ``sandbox`` field is a
    backend/environment concern: the caller reads it to pick a backend BEFORE the session is
    built, and the run itself never consumes it (no adapter reads ``agent.sandbox``)."""

    model_config = ConfigDict(populate_by_name=True)

    agent: AgentTemplate
    # ``resolved_connection`` is the single source of model routing and credentials.
    resolved_connection: Optional[ResolvedConnection] = None
    permission_default: PermissionMode = "allow_reads"
    trace: Optional[TraceContext] = None
    # The run's own context (trace + variant identity), refreshed per turn and consumed only by a
    # tool's ``call.context`` binding at dispatch (direct-call tools, Phase 3a). Omitted from the
    # wire when unset, so a run that needs no binding is byte-identical to before.
    run_context: Optional[RunContext] = None
    # Refreshed per invoke and rendered as turn context before reaching the backend.
    session_context: Optional[SessionContext] = None
    session_id: Optional[str] = None
    # Explicit per-invoke ownership handoff. False preserves request-owned cancellation.
    detached: bool = False
    # Coordination identities supplied by the workflow service in request.meta. They remain
    # per-turn transport metadata: the harness never consumes them, but the runner uses turn_id as
    # the fresh execution guard and control_command_id to deduplicate durable continuation delivery.
    turn_id: Optional[str] = None
    # The session turn this execution belongs to, when it differs from turn_id: an approval
    # resume runs as a new execution of the turn that paused. The runner writes it as ag.turn.id.
    session_turn_id: Optional[str] = None
    project_id: Optional[str] = None
    control_command_id: Optional[str] = None
    # The post-hydration config this turn runs, carried verbatim so the runner can stamp it on
    # the interaction row of any HITL gate the turn parks (see
    # ``agents/utils/effective_config.py``). Wire-emitted only for a session run; never consumed
    # by a harness, so it changes nothing about how the turn executes.
    effective_parameters: Optional[Dict[str, Any]] = Field(default=None, repr=False)
    tool_specs: List[ToolSpec] = Field(
        default_factory=list,
        validation_alias=AliasChoices("tool_specs", "custom_tools"),
    )
    tool_callback: Optional[ToolCallback] = None
    # The compiled gateway connection policy the tool resolver produced. It is runner policy,
    # not harness configuration: the environment carries it directly to the backend and the
    # /run serializer. ``None`` when the agent has no connection entry.
    gateway_policy: Optional[ResolvedGatewayPolicy] = None
    mcp_servers: List[ResolvedMCPServer] = Field(default_factory=list)
    sandbox_credentials: List[ResolvedSandboxCredential] = Field(
        default_factory=list, repr=False
    )

    @field_validator("tool_specs", mode="before")
    @classmethod
    def _coerce_tool_specs(cls, value: Any) -> List[ToolSpec]:
        return [coerce_tool_spec(item) for item in value or []]

    @field_validator("mcp_servers", mode="before")
    @classmethod
    def _coerce_resolved_mcp_servers(cls, value: Any) -> List[ResolvedMCPServer]:
        return [
            item
            if isinstance(item, ResolvedMCPServer)
            else ResolvedMCPServer.model_validate(item)
            for item in value or []
        ]

    @property
    def custom_tools(self) -> List[Dict[str, Any]]:
        return [tool_spec.to_wire() for tool_spec in self.tool_specs]

    @property
    def gateway_accounts_by_integration(self) -> Dict[str, List[str]]:
        """Configured integrations and their account names for model guidance, without
        exposing runner policy."""
        if self.gateway_policy is None:
            return {}
        return self.gateway_policy.accounts_by_integration()


# ---------------------------------------------------------------------------
# Parsing helpers (ported from the agent service's inputs.py)
# ---------------------------------------------------------------------------


def _as_list(raw: Any) -> List[Any]:
    if isinstance(raw, dict):
        return [raw]
    if isinstance(raw, list):
        return raw
    return []


def _split_model_ref(data: Any) -> Any:
    """Populate ``model_ref`` from a structured ``model`` and keep ``model`` a plain string.

    Shared ``mode="before"`` validator body for :class:`AgentTemplate` and
    :class:`HarnessAgentTemplate`. The lowest-risk wiring (no behavior change in Slice 1):

    - ``model`` is a dict or a :class:`ModelRef` -> set ``model_ref`` from it and project
      ``model`` to its plain ``provider/model`` string. A structured config gains a typed ref
      and a back-compat string at once.
    - ``model`` is a plain string (bare or ``"provider/model"``) -> leave it as-is and leave
      ``model_ref`` ``None``. A string-only config is unchanged, so its wire stays
      byte-identical (the golden contract).

    An explicit ``model_ref`` already supplied is respected and never overwritten.
    """
    if not isinstance(data, dict):
        return data
    if data.get("model_ref") is not None:
        return data
    model = data.get("model")
    if isinstance(model, (ModelRef, dict)):
        ref = ModelRef.coerce(model)
        data = dict(data)
        data["model_ref"] = ref
        data["model"] = ref.to_model_string()
    return data


def _template(params: Dict[str, Any]) -> Dict[str, Any]:
    """The agent template value from a request dict, or ``{}``.

    The whole template sits at ``parameters.agent`` (the ``agent-template`` catalog type), exactly
    as the prompt template sits at ``parameters.prompt``. The portable definition
    (instructions/llm/tools/mcps/skills) is flat on it, and the execution parts (``harness`` /
    ``runner`` / ``sandbox``) are nested sub-objects. A caller may also pass the bare template
    directly (SDK use, resolved params), in which case ``params`` already holds the definition
    fields; the two are told apart by whether ``params["agent"]`` is itself a dict."""
    agent = params.get("agent")
    return agent if isinstance(agent, dict) else params


def _agent_element(params: Dict[str, Any]) -> Dict[str, Any]:
    """The agent template's definition fields (instructions/llm/tools/mcps/skills), or ``{}``."""
    return _template(params)


def _section(params: Dict[str, Any], key: str) -> Dict[str, Any]:
    """One execution section (``harness`` / ``runner`` / ``sandbox``) of the template, or ``{}``."""
    value = _template(params).get(key)
    return value if isinstance(value, dict) else {}


# The keys that mark a bare template (no `agent` wrapper) as an agent template.
BARE_TEMPLATE_KEYS = (
    "instructions",
    "llm",
    "tools",
    "mcps",
    "skills",
    "drives",
    "home_drive",
    "has_session_drive",
)


def _has_agent_template(params: Dict[str, Any]) -> bool:
    """True when the request carries an agent template (wrapped at ``agent``, or a bare template
    with definition fields), as opposed to the ``prompt`` chat fallback.

    Mirrors the ``has_template`` branch in :func:`_parse_agent_fields` so shape validation and
    field parsing agree on which requests own an agent template."""
    return isinstance(params.get("agent"), dict) or any(
        key in params for key in BARE_TEMPLATE_KEYS
    )


# The pre-migration flat definition keys and where they moved in the nested template. A caller
# still sending these silently lost its instructions/model before this guard (finding F-016).
_LEGACY_FLAT_TEMPLATE_KEYS: Dict[str, str] = {
    "model": 'llm.model (e.g. "llm": {"model": "gpt-5.5"})',
    "agents_md": 'instructions.agents_md (e.g. "instructions": {"agents_md": "..."})',
}

# The execution selectors and the exact keys each accepts. This set is the compat boundary: it is
# CLOSED (unknown key -> loud error) precisely because it is a small, coordinated, schema-driven
# enum surface (see ``build_agent_v0_default`` and the FE ``useModelHarness`` sections). The
# element itself and the portable definition fields (instructions/llm/tools/mcps/skills) stay OPEN
# for forward-compat; only these three objects are locked down.
_SELECTOR_ALLOWED_KEYS: Dict[str, frozenset] = {
    "harness": frozenset({"kind", "permissions", "extras"}),
    "sandbox": frozenset({"kind", "permissions", "credentials"}),
    "runner": frozenset({"kind", "permissions"}),
}


def _validate_agent_template_shape(params: Dict[str, Any]) -> None:
    """Reject a pre-migration flat agent template, and unknown keys in the execution selectors.

    Fails loud (HTTP 400, naming the bad key and the expected shape) instead of the old silent
    fallback to defaults that made finding F-016's false-green E3 possible. Scope is deliberately
    narrow: ONLY the agent-template element and its three selector objects are checked. The prompt
    chat fallback and the open definition fields are left untouched, so forward-compat additions to
    the portable template are never rejected here."""
    if not _has_agent_template(params):
        return
    element = _template(params)
    if not isinstance(element, dict):
        return

    if element is not params:
        # A selector beside the wrapped template is never read, so an `ask` posture there
        # would run under the default and let a write through without an approval.
        for section in _SELECTOR_ALLOWED_KEYS:
            if section in params:
                raise AgentTemplateShapeError(
                    f"{section!r} sits beside the agent template and is ignored; "
                    f"put it under agent.{section}"
                )

    for legacy_key, moved_to in _LEGACY_FLAT_TEMPLATE_KEYS.items():
        if legacy_key in element:
            raise AgentTemplateShapeError(
                f"agent template carries the pre-migration flat key {legacy_key!r}; "
                f"put it under {moved_to}"
            )

    for section, allowed in _SELECTOR_ALLOWED_KEYS.items():
        value = element.get(section)
        if value is None:
            continue
        if not isinstance(value, dict):
            if section in ("harness", "sandbox"):
                raise AgentTemplateShapeError(
                    f"agent template carries the pre-migration flat {section!r} "
                    f"({type(value).__name__} {value!r}); use nested {section}.kind "
                    f'(e.g. "{section}": {{"kind": "..."}})'
                )
            raise AgentTemplateShapeError(
                f"agent template {section!r} must be an object with keys "
                f"{sorted(allowed)} (got {type(value).__name__} {value!r})"
            )
        unknown = sorted(set(value) - allowed)
        if unknown:
            raise AgentTemplateShapeError(
                f"agent template {section!r} has unknown key(s) {unknown}; "
                f"allowed: {sorted(allowed)}"
            )


def _parse_mcp_servers_raw(
    params: Dict[str, Any],
    defaults: AgentTemplate,
) -> List[Any]:
    """Pull the raw ``mcps`` list from the nested ``agent`` element, falling back to defaults.

    Canonical validation happens on :class:`AgentTemplate` construction."""
    raw = _agent_element(params).get("mcps")
    if raw is None:
        return list(defaults.mcp_servers)
    return _as_list(raw)


def _parse_skills_raw(
    params: Dict[str, Any],
    defaults: AgentTemplate,
) -> List[Any]:
    """Pull the raw ``skills`` list from the nested ``agent`` element, falling back to defaults.

    Mirrors the MCP path so an unparsed ``skills`` is not silently dropped; canonical validation
    happens on :class:`AgentTemplate` construction. Each entry is a concrete inline ``SkillTemplate``
    by the time the request is built (any ``@ag.embed`` reference resolved server-side first)."""
    raw = _agent_element(params).get("skills")
    if raw is None:
        return list(defaults.skills)
    return _as_list(raw)


def _parse_harness_slice(
    params: Dict[str, Any],
    defaults: AgentTemplate,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """Pull the selected harness's first-class ``permissions`` + escape-hatch ``extras``.

    Reads ``harness.permissions`` / ``harness.extras`` from the envelope. The keyed-by-harness
    bag is gone: the template carries only the selected harness's slice. An absent section falls
    back to ``defaults``; an explicit empty dict clears the inherited slice."""
    harness = _section(params, "harness")
    permissions = harness.get("permissions")
    extras = harness.get("extras")
    return (
        dict(permissions)
        if isinstance(permissions, dict)
        else dict(defaults.harness_permissions),
        dict(extras) if isinstance(extras, dict) else dict(defaults.harness_extras),
    )


def _parse_run_selection(
    params: Dict[str, Any],
    defaults: AgentTemplate,
) -> Tuple[str, str, PermissionMode]:
    """Pull the execution selectors (harness kind / sandbox kind / permission default).

    ``harness`` from ``harness.kind``, ``sandbox`` from ``sandbox.kind``, and the runner policy
    from ``runner.permissions.default``. The kinds and permission mode are lower-cased so
    playground-supplied values match the bare runtime selectors."""
    # An absent, null, or blank kind means "use the default", which is what every config that
    # never set a harness relies on. Anything else must name a harness this runtime has, and a
    # kind it cannot read is refused HERE, where the template is parsed, rather than travelling
    # to `make_harness` and surfacing as an unhandled 500 (finding F4). The returned value keeps
    # its stored spelling, so a legacy value still normalizes where it always did.
    raw_harness = _section(params, "harness").get("kind")
    if raw_harness is None or not str(raw_harness).strip():
        harness = str(defaults.harness).lower()
    else:
        resolved = HarnessKind.coerce(raw_harness)
        # A STRING keeps its stored spelling, so a legacy value still normalizes exactly where
        # it always did (`make_harness` maps `pi_agenta` to Pi; collapsing it here would change
        # the harness identity a stored revision carries). A MEMBER has no spelling to keep, so
        # it becomes its wire value: `str()` on one gives "HarnessKind.CLAUDE", which lower-cased
        # to "harnesskind.claude" and made the SDK's own enum unusable as input.
        harness = (
            str(raw_harness).lower()
            if not isinstance(raw_harness, HarnessKind)
            else resolved.value
        )
    sandbox = str(_section(params, "sandbox").get("kind") or defaults.sandbox).lower()
    permissions = _section(params, "runner").get("permissions")
    raw_default = permissions.get("default") if isinstance(permissions, dict) else None
    if raw_default is None:
        permission_default = defaults.permission_default
    else:
        normalized = str(raw_default).lower()
        if normalized not in PERMISSION_MODES:
            raise InvalidPermissionDefaultError(normalized)
        permission_default = normalized
    return harness, sandbox, permission_default


def _parse_sandbox_permission(
    params: Dict[str, Any],
    defaults: AgentTemplate,
) -> Optional[SandboxPermission]:
    """Pull the sandbox boundary from ``sandbox.permissions``, falling back to defaults.

    Validates the loose dict into a :class:`SandboxPermission`; an absent value stays ``None`` so
    it never reaches the wire (a boundary-free run is unchanged)."""
    raw = _section(params, "sandbox").get("permissions")
    if raw is None:
        return defaults.sandbox_permission
    if isinstance(raw, SandboxPermission):
        return raw
    if isinstance(raw, dict):
        return SandboxPermission.model_validate(raw)
    return defaults.sandbox_permission


def _system_text(messages: Optional[List[Any]]) -> str:
    """Join the system-message content of a prompt-template into AGENTS.md text."""
    parts: List[str] = []
    for message in messages or []:
        if not isinstance(message, dict) or message.get("role") != "system":
            continue
        content = message.get("content")
        if isinstance(content, str):
            parts.append(content)
        elif isinstance(content, list):
            parts.extend(
                block.get("text", "")
                for block in content
                if isinstance(block, dict) and block.get("type") == "text"
            )
    return "\n\n".join(part for part in parts if part)


def _model_from_llm(llm: Dict[str, Any]) -> Any:
    """Project the nested ``agent.llm`` object back to the ``model`` value the validator consumes.

    A plain ``{model: "gpt-5.5"}`` (no provider / connection / extras) projects to the bare string
    so ``model_ref`` stays ``None`` and the wire is byte-identical. A structured llm (any of
    ``provider`` / ``connection`` / non-empty ``extras`` present) projects to a ``ModelRef``-shaped
    dict (``params`` is the ModelRef field name for the ``extras`` knobs bag) so ``_split_model_ref``
    builds the typed ref."""
    model = llm.get("model")
    provider = llm.get("provider")
    connection = llm.get("connection")
    extras = llm.get("extras")
    structured = bool(provider) or bool(connection) or bool(extras)
    if not structured:
        return model
    ref: Dict[str, Any] = {"model": model}
    if provider:
        ref["provider"] = provider
    if connection:
        ref["connection"] = connection
    if extras:
        ref["extras"] = extras
    return ref


def _parse_sandbox_credentials(
    params: Dict[str, Any], defaults: AgentTemplate
) -> List[SandboxCredentialConfig]:
    sandbox = _section(params, "sandbox")
    if "credentials" not in sandbox:
        return list(defaults.sandbox_credentials)
    raw = sandbox.get("credentials")
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise AgentTemplateShapeError(
            "agent template sandbox.credentials must be a list"
        )
    try:
        return [SandboxCredentialConfig.model_validate(item) for item in raw]
    except Exception as exc:
        raise AgentTemplateShapeError(
            f"agent template sandbox.credentials is invalid: {exc}"
        ) from exc


def _drive_field(params: Dict[str, Any], key: str, default: Any) -> Any:
    """The raw ``drives`` / ``home_drive`` / ``has_session_drive`` value; the model's
    validators apply the rules. A null reads as absent, except a stated
    ``home_drive: null``, which means no home drive."""
    if not _has_agent_template(params):
        return default
    template = _template(params)
    if key == "home_drive" and key in template:
        return template[key]
    value = template.get(key)
    return default if value is None else value


def _parse_agent_fields(
    params: Dict[str, Any],
    defaults: AgentTemplate,
) -> Tuple[Optional[str], Optional[str], Any]:
    """Pull (instructions, model, tools) from a request/config dict, with fallbacks.

    Two shapes: the agent template at ``parameters.agent`` (``instructions.agents_md`` / ``llm`` /
    ``tools`` flat on it), and the ``prompt`` prompt-template for a bare chat run. The agent-template
    shape wins when present; the prompt fallback applies only when there is no agent template."""
    has_template = isinstance(params.get("agent"), dict) or any(
        key in params for key in BARE_TEMPLATE_KEYS
    )
    if has_template:
        agent = _template(params)
        instructions = agent.get("instructions")
        agents_md = (
            instructions.get("agents_md") if isinstance(instructions, dict) else None
        )
        llm = agent.get("llm")
        model = _model_from_llm(llm) if isinstance(llm, dict) else None
        return (
            agents_md or defaults.instructions,
            model if model is not None else defaults.model,
            agent.get("tools") if agent.get("tools") is not None else defaults.tools,
        )

    prompt_cfg = params.get("prompt")
    if isinstance(prompt_cfg, dict):
        llm_config = prompt_cfg.get("llm_config") or {}
        model = llm_config.get("model") or defaults.model
        instructions = _system_text(prompt_cfg.get("messages")) or defaults.instructions
        raw_tools = llm_config.get("tools")
        if raw_tools is None:
            raw_tools = prompt_cfg.get("tools")
        if raw_tools is None:
            raw_tools = defaults.tools
        return instructions, model, raw_tools

    return defaults.instructions, defaults.model, defaults.tools
