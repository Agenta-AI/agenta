from enum import Enum
from typing import Annotated, Any, Dict, List, Literal, Optional, Union
from uuid import UUID

from agenta.sdk.agents.tools import (
    BuiltinToolConfig,
    GatewayConnectionToolConfig,
    GatewayToolConfig,
)
from agenta.sdk.models.workflows import JsonSchemas
from agenta.sdk.agents.platform.op_catalog import (
    SUGGEST_REPLIES_MAX_LENGTH,
    SUGGEST_REPLIES_MAX_REPLIES,
)
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

from agenta.sdk.agents.accounts import AccountSource

from oss.src.core.workflows.dtos import WorkflowRevisionDelta

from oss.src.core.gateway.catalog.dtos import (
    CatalogCategory,
    CatalogIntegration,
    CatalogProvider,
)
from oss.src.core.gateway.connections.dtos import (
    Connection,
    ConnectionCreate,
    ConnectionCreateData,
    ConnectionStatus,
)
from oss.src.core.shared.dtos import (
    Identifier,
    Json,
    Status,
)

# ---------------------------------------------------------------------------
# Tool Enums
# ---------------------------------------------------------------------------


class ToolProviderKind(str, Enum):
    COMPOSIO = "composio"
    AGENTA = "agenta"


class ToolAuthScheme(str, Enum):
    OAUTH = "oauth"
    API_KEY = "api_key"


# ---------------------------------------------------------------------------
# Tool Catalog
# ---------------------------------------------------------------------------

# Tags type for filtering tools by tag flags (e.g. {"important": true})
Tags = Optional[Dict[str, bool]]


class ToolCatalogAction(BaseModel):
    key: str
    #
    name: str
    description: Optional[str] = None
    #
    categories: List[str] = []
    logo: Optional[str] = None
    #
    # The provider's own action ID, kept exactly as the provider spells it. Execution
    # reads it from here; no call path may rebuild it from the integration and the key.
    provider_action_id: Optional[str] = None
    #
    # From the MCP behavioral hints: True (read-only), False (mutating), None (unknown).
    read_only: Optional[bool] = None
    # Private runtime catalog data. Public action detail keeps schemas under ``schemas``.
    input_schema: Optional[Dict[str, Any]] = Field(default=None, exclude=True)


class ToolCatalogActionDetails(ToolCatalogAction):
    schemas: Optional[JsonSchemas] = None
    scopes: Optional[List[str]] = None


# Providers + integrations are SHARED across tools and triggers — defined once
# in gateway/catalog and inherited here so the tool-specific "details" leaves
# (nested actions) can extend them without duplicating the base shape.
class ToolCatalogIntegration(CatalogIntegration):
    auth_schemes: Optional[List[ToolAuthScheme]] = None


class ToolCatalogIntegrationDetails(ToolCatalogIntegration):
    actions: Optional[List[ToolCatalogAction]] = None


class ToolCatalogCategory(CatalogCategory):
    pass


class ToolCatalogProvider(CatalogProvider):
    key: ToolProviderKind


class ToolCatalogProviderDetails(ToolCatalogProvider):
    integrations: Optional[List[ToolCatalogIntegration]] = None


class ToolCatalogIntegrationsPage(BaseModel):
    """A cursor-paginated page of tool integrations."""

    integrations: List[ToolCatalogIntegration] = []
    next_cursor: Optional[str] = None
    total: int = 0


class ToolCatalogActionsPage(BaseModel):
    """A cursor-paginated page of tool actions."""

    actions: List[ToolCatalogAction] = []
    next_cursor: Optional[str] = None
    total: int = 0


class ToolCatalogEntry(BaseModel):
    """One catalog tool reduced to what the platform itself needs.

    This is what the whole-integration catalog cache holds. The input schema travels with
    identity because a gateway run must show the model the schema from the same concrete
    toolkit version it will execute.
    """

    key: str
    provider_action_id: str
    read_only: Optional[bool] = None
    input_schema: Optional[Dict[str, Any]] = None


# ---------------------------------------------------------------------------
# Tool Connections — shared `gateway_connections` rows, inherited here so the
# tools router/models never reference the generic gateway DTOs directly.
# ---------------------------------------------------------------------------


class ToolConnectionStatus(ConnectionStatus):
    pass


class ToolConnectionCreateData(ConnectionCreateData):
    auth_scheme: Optional[ToolAuthScheme] = None


class ToolConnection(Connection):
    provider_key: ToolProviderKind
    status: Optional[ToolConnectionStatus] = None


class ToolConnectionCreate(ConnectionCreate):
    provider_key: ToolProviderKind
    data: Optional[ToolConnectionCreateData] = None


# ---------------------------------------------------------------------------
# Tool Calls
# ---------------------------------------------------------------------------


class ToolCallFunction(BaseModel):
    """Mirrors OpenAI function call: {name, arguments}."""

    name: str  # ~ tool.slug
    arguments: Any  # JSON string (as returned by LLM) or parsed dict


class ToolCallData(BaseModel):
    """OpenAI tool_calls array item — passed verbatim from the LLM."""

    id: str  # LLM call ID (e.g. "call_zEoV...")
    type: str = "function"
    function: ToolCallFunction


def _concrete_toolkit_version(value: str) -> str:
    """Refuse the mutable alias and a blank, and store what is left trimmed.

    Blank is rejected here rather than left to the routes' truthiness checks: a
    whitespace-only version is truthy, and would reach the provider naming no version.
    """
    version = value.strip()
    if not version or version.lower() == "latest":
        raise ValueError("gateway toolkit version must be concrete")
    return version


class ToolCallContext(BaseModel):
    """Trusted routing the caller adds beside the model's arguments (contracts section 6).

    The runner reads every field from its private resolved policy, so none of it is
    model input. ``connection`` and ``tool`` are absent for ``gateway.search``. The
    gateway routes refuse a call whose context is missing or incomplete; there is no
    default connection to fall back to.
    """

    provider: Optional[str] = None
    integration: Optional[str] = None
    connection: Optional[str] = None
    # ``user``: the run person's own connection, from the run's `run_accounts` claim;
    # then ``connection`` is null. The runner copies it from the resolved reference.
    account_source: Optional[AccountSource] = None
    tool: Optional[str] = None
    toolkit_version: Optional[str] = None
    # ``gateway.search`` ranks across every configured integration at once, so it carries
    # one pinned version per integration rather than the single version a run uses.
    toolkit_versions: Optional[Dict[str, str]] = None

    @field_validator("toolkit_version")
    @classmethod
    def _require_concrete_toolkit_version(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return _concrete_toolkit_version(value)

    @field_validator("toolkit_versions")
    @classmethod
    def _require_concrete_toolkit_versions(
        cls, value: Optional[Dict[str, str]]
    ) -> Optional[Dict[str, str]]:
        if value is None:
            return None
        return {
            integration.strip().lower(): _concrete_toolkit_version(version)
            for integration, version in value.items()
            if integration.strip()
        }


class ToolCall(BaseModel):
    """Request envelope — wraps the raw OpenAI tool call."""

    data: ToolCallData
    context: Optional[ToolCallContext] = None


class ToolResultData(BaseModel):
    """OpenAI tool message — passed verbatim back to the LLM."""

    role: str = "tool"
    tool_call_id: str  # Echoed from ToolCallData.id
    content: str  # Execution result serialised as a JSON string


class ToolResult(Identifier):
    """Response envelope with Agenta identity, status, and the OpenAI tool message."""

    status: Optional[Status] = None
    data: Optional[ToolResultData] = None


# ---------------------------------------------------------------------------
# Tool Execution (adapter-level DTOs)
# ---------------------------------------------------------------------------


class ToolExecutionRequest(BaseModel):
    """Input DTO for executing a tool action via a provider adapter."""

    integration_key: str
    action_key: str
    provider_action_id: str  # read from the catalog, never rebuilt from the two above
    toolkit_version: str
    provider_connection_id: Optional[str] = None  # absent for no-auth toolkits
    user_id: Optional[str] = None
    arguments: Dict[str, Any] = {}


class ToolExecutionResponse(BaseModel):
    """Output DTO from executing a tool action via a provider adapter."""

    data: Optional[Json] = None
    error: Optional[str] = None
    successful: bool = False


# ---------------------------------------------------------------------------
# Tool references + resolution
# ---------------------------------------------------------------------------

# A provider-agnostic list of tool references lives under an agent revision's
# ``parameters["tools"]``. Each entry is a discriminated union on ``type``: config
# holds references and display metadata only, never secrets. The backend resolves
# them into model-ready specs at invoke time (see ToolsService.resolve_tools).


BuiltinTool = BuiltinToolConfig
ComposioTool = GatewayToolConfig
GatewayConnectionTool = GatewayConnectionToolConfig
ToolReference = Union[
    BuiltinToolConfig,
    GatewayToolConfig,
    GatewayConnectionToolConfig,
]


class ResolvedTool(BaseModel):
    """A runnable reference resolved into a model-ready tool spec.

    ``call_ref`` is the ``tools.{provider}.{integration}.{action}.{connection}`` slug
    the execution bridge sends back to ``POST /tools/call``.
    """

    name: str
    description: Optional[str] = None
    input_schema: Optional[Dict[str, Any]] = None
    call_ref: str
    read_only: Optional[bool] = None


class ResolvedGatewayTool(BaseModel):
    """One catalog tool as the SDK permission compiler reads it (contracts section 2)."""

    key: str
    read_only: Optional[bool] = None


class ResolvedGatewayConnection(BaseModel):
    """The catalog slice for one validated connection entry (contracts section 3).

    The whole integration is returned in one round trip, so the SDK compiles its
    per-tool policy without asking for each tool separately.
    """

    provider: str
    integration: str
    # The project connection's slug; null for a ``user`` entry, which names none.
    connection: Optional[str] = None
    account_source: Optional[AccountSource] = None
    toolkit_version: str
    tools: List[ResolvedGatewayTool] = Field(default_factory=list)


class GatewaySearchResult(BaseModel):
    """One translated search hit as the model reads it (contracts section 7).

    It never carries the connection slug, the provider account ID, the provider action
    ID, a permission value, or ``read_only``: the runner already owns the policy and
    the model needs none of them to call the tool.
    """

    integration: str
    tool: str
    name: str
    description: Optional[str] = None
    input_schema: Dict[str, Any]


class GatewaySearchResults(BaseModel):
    """The ``gateway.search`` result body. The runner filters and caps ``results``."""

    results: List[GatewaySearchResult] = Field(default_factory=list)


class UnavailableToolConnection(BaseModel):
    """A connection a tool reference names that is not usable now (needs setup)."""

    provider: str
    integration: str
    connection: Optional[str] = None
    account_source: Optional[AccountSource] = None


class ToolsResolution(BaseModel):
    """Outcome of resolving a ``tools`` list.

    ``builtins`` pass straight into Pi's ``tools: string[]``; ``custom`` become Pi
    ``customTools`` whose ``execute`` routes through ``/tools/call``.
    ``gateway_connections`` carries one catalog slice per connection entry.
    """

    builtins: List[str] = Field(default_factory=list)
    custom: List[ResolvedTool] = Field(default_factory=list)
    gateway_connections: List[ResolvedGatewayConnection] = Field(default_factory=list)
    # Connections left out because they need setup (missing, turned off, signed out),
    # only when the caller asked for that instead of a refusal.
    unavailable_connections: List[UnavailableToolConnection] = Field(
        default_factory=list
    )


# ---------------------------------------------------------------------------
# Platform tool handlers (reserved ``tools.agenta.*`` ops) — test_run contract
# ---------------------------------------------------------------------------
#
# The request/response contract for the server-side ``test_run`` handler (see
# ``core/tools/platform_handlers.py`` for the orchestration and the registry).
# Every model forbids extra fields: the arguments come straight from a model
# tool call and must not smuggle unknown keys.


class TestRunTarget(BaseModel):
    """The workflow variant under test. Bound from run context by the runner
    (``$ctx.workflow.variant.id``), never chosen by the model."""

    model_config = ConfigDict(extra="forbid")

    workflow_variant_id: UUID


class TestRunInputs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    messages: List[Dict[str, Any]]


class TestRunExpectations(BaseModel):
    """Checks that define a passing run. Without a ``terminal_tool`` the verdict can
    never be ``pass``, only ``unconfirmed``."""

    model_config = ConfigDict(extra="forbid")

    terminal_tool: Optional[str] = None


class TestRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target: TestRunTarget
    inputs: TestRunInputs
    # In-memory only: the delta is applied to the resolved revision for this one run and
    # never committed. Its scope is restricted to the ``parameters`` tree (enforced by the
    # handler) so it cannot redirect the child invoke.
    delta: Optional[WorkflowRevisionDelta] = None
    expectations: Optional[TestRunExpectations] = None


class TestRunToolDigest(BaseModel):
    """Per-tool observation, merged from transcript messages and trace spans.

    ``error`` is excluded from the payload: it only feeds the verdict, so a transient
    span-read failure cannot leak a false error flag to the model."""

    name: str
    called: bool = True
    returned: bool = False
    error: bool = Field(default=False, exclude=True)


class TestRunResolved(BaseModel):
    """Execution metadata resolved by the child run (read from its spans)."""

    harness: Optional[str] = None
    model: Optional[str] = None
    provider: Optional[str] = None
    connection_mode: Optional[str] = None


TestRunVerdict = Literal["pass", "incomplete", "unconfirmed", "failed"]


class TestRunResponse(BaseModel):
    output: str = ""
    tools: List[TestRunToolDigest] = Field(default_factory=list)
    approvals: List[str] = Field(default_factory=list)
    resolved: TestRunResolved = Field(default_factory=TestRunResolved)
    trace_id: Optional[str] = None
    test_id: Optional[str] = None
    verdict: TestRunVerdict
    verdict_reason: Optional[str] = None


# ---------------------------------------------------------------------------
# Tool discovery (discover_tools) — Agenta-native response contract
# ---------------------------------------------------------------------------
#
# ``discover_tools`` translates a Composio semantic search into Agenta terms so
# the agent never sees Composio. See ``docs/design/agent-workflows/projects/
# tool-discovery/design.md`` for the field-by-field mapping and the connection
# state machine, and ``core/tools/discovery.py`` for the translation itself.


# ---------------------------------------------------------------------------
# Platform-tool handler results
# ---------------------------------------------------------------------------


class AgentError(BaseModel):
    """The canonical agent-actionable failure envelope. See `api/AGENTS.md`.

    One shape for every expected failure an agent can see, whichever transport carries it.
    On the `/tools/call` seam it is the whole of `ToolResult.content`, with
    `STATUS_CODE_ERROR` over HTTP 200, because the runner hides non-2xx tool bodies and a
    failure the model cannot see is a failure it invents an explanation for.
    """

    model_config = ConfigDict(extra="forbid")

    code: str
    message: str
    retryable: bool
    next_step: Optional[str] = None
    details: Optional[Dict[str, Any]] = None


class PlatformHandlerResult(BaseModel):
    """What a platform-tool handler returns. The API boundary turns it into a ToolResult.

    Generic on purpose. The boundary used to receive a `TestRunResponse` and read
    `infra_failure` and `verdict_reason` off it by name, so a second handler could not be
    registered without the router learning its response type. It now reads only this.

    ``ok`` false means `STATUS_CODE_ERROR`, and then ``content`` is an :class:`AgentError`.
    That pairing is the contract the runner keys on: an error status always carries an
    envelope, so a parser never has to guess whether the body is a result or a failure.
    """

    content: Any
    ok: bool = True
    # Mirrored into `Status.message` for logs and non-agent readers. Never the mechanism:
    # the runner decides failure from the status code alone, because a message that stops
    # being mirrored must not turn a failure into a success.
    message: Optional[str] = None
    # Set ONLY when this call actually wrote a revision. The API boundary reads it to evict
    # the warm session and emit the frontend event, so a handler that stores nothing (a
    # `no_change` answer, a refusal, a read) leaves it None and nothing is emitted. Plain
    # ids rather than a workflow DTO: the tools layer does not depend on the workflows one.
    committed_revision: Optional[Dict[str, Any]] = None
    # Set when this call stored a revision of ANOTHER agent, which the caller's own session
    # does not need to hear about. The boundary clears the caches every write clears, and
    # emits nothing.
    committed_other_agent_revision: bool = False

    @classmethod
    def failure(cls, error: AgentError) -> "PlatformHandlerResult":
        return cls(content=error, ok=False, message=error.message)


class ToolConnectionState(str, Enum):
    """The connection state of one integration, derived per the design's state
    machine. ``ready`` reuses an existing connection; the other two need a human."""

    READY = "ready"  # an active+valid project connection exists; reuse it
    NEEDS_AUTH = "needs_auth"  # OAuth integration with no connection; initiate
    NEEDS_INPUT = "needs_input"  # API-key integration; collect a secret first


class DiscoveredTool(BaseModel):
    """A discovered tool, already shaped as a ``GatewayToolConfig`` plus the
    model-facing extras the setup agent needs. ``connection`` is filled only when
    the integration's state is ``ready``; otherwise the agent resolves it first.
    """

    type: Literal["gateway"] = "gateway"
    provider: str = "composio"
    integration: str
    action: str
    connection: Optional[str] = None  # filled only when state == ready
    input_schema: Optional[Dict[str, Any]] = None
    description: Optional[str] = None
    # The raw Composio slug, opaque and for debugging only — never the interface.
    provider_action: str


class DiscoveredAlternative(BaseModel):
    """A companion/prerequisite tool the one-line request omitted (Agenta-shaped)."""

    integration: str
    action: str
    description: Optional[str] = None
    provider_action: str


class CapabilityConnection(BaseModel):
    """The connection state for a capability's primary integration."""

    state: ToolConnectionState
    slug: Optional[str] = None  # present only when state == ready


class ConnectAffordance(BaseModel):
    """The Agenta create-connection call to run when a connection is missing.

    Speaks Agenta, not Composio: it points at ``POST /tools/connections/`` (which
    returns a ``redirect_url``), never at ``COMPOSIO_MANAGE_CONNECTIONS``.
    """

    endpoint: str = "POST /tools/connections/"
    body: Dict[str, Any]


class ConnectionRequirement(BaseModel):
    """One integration's connection state, deduped across the result."""

    integration: str
    state: ToolConnectionState
    slug: Optional[str] = None  # present only when state == ready
    connect: Optional[ConnectAffordance] = None  # present when not ready


class Capability(BaseModel):
    """One use_case resolved to a best-match tool, alternatives, and its state."""

    use_case: str
    integration: Optional[str] = None
    tool: Optional[DiscoveredTool] = None
    alternatives: List[DiscoveredAlternative] = Field(default_factory=list)
    connection: Optional[CapabilityConnection] = None
    difficulty: Optional[str] = None
    # Set when the use_case reads like a trigger/listen ask (D5 scope note).
    note: Optional[str] = None


class CapabilityGuidance(BaseModel):
    """Structured operating knowledge the setup agent composes into ``agents_md``.

    Composio slugs in the text are mapped to the same ``integration.action`` names
    used elsewhere, so nothing Composio leaks.
    """

    plan_steps: List[str] = Field(default_factory=list)
    pitfalls: List[str] = Field(default_factory=list)


class CapabilitiesResult(BaseModel):
    """The ``discover_tools`` response (Agenta-native)."""

    capabilities: List[Capability] = Field(default_factory=list)
    connections: List[ConnectionRequirement] = Field(default_factory=list)
    guidance: CapabilityGuidance = Field(default_factory=CapabilityGuidance)
    # True only when every primary-tool connection is ready (create-and-run now).
    ready: bool = False
    # Top-level scope notes, e.g. a trigger/listen ask that v1 does not cover (D5).
    notes: List[str] = Field(default_factory=list)


SuggestedReply = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=SUGGEST_REPLIES_MAX_LENGTH
    ),
]


class SuggestedReplies(BaseModel):
    """The replies of a `suggest_replies` call, trimmed."""

    model_config = ConfigDict(extra="forbid")

    replies: List[SuggestedReply] = Field(
        min_length=1, max_length=SUGGEST_REPLIES_MAX_REPLIES
    )
