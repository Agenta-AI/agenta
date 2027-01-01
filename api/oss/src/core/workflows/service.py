import asyncio
import copy
import json
from contextlib import asynccontextmanager
from typing import (
    Any,
    AsyncIterator,
    Awaitable,
    Callable,
    Dict,
    Optional,
    List,
    Mapping,
    NamedTuple,
    Protocol,
    Tuple,
    Union,
    TYPE_CHECKING,
)
from oss.src.core.access.context import reset_request_access, set_request_access
from oss.src.core.access.dtos import (
    RequestAccess,
    RequestCredentialKind,
    ResourceKind,
    ResourceRef,
    RunDeadline,
    RunEnvelope,
)
from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.prefetch import request_memo_scope
from oss.src.core.access.service import get_access_service
from oss.src.core.access.types import MissingPrincipal
from oss.src.core.account_choices.claims import sign_run_accounts
from oss.src.core.account_choices.items import user_items_of_revision
from oss.src.core.git.dtos import RevisionGrouping
from urllib.parse import ParseResult, unquote, urlparse
from uuid import UUID, uuid4

import httpx

if TYPE_CHECKING:
    from oss.src.core.environments.service import EnvironmentsService
    from oss.src.core.embeds.service import EmbedsService
    from oss.src.core.mounts.dtos import Mount
    from oss.src.core.mounts.service import MountsService
    from oss.src.core.triggers.interfaces import TriggersDAOInterface

from oss.src.utils.logging import get_module_logger
from oss.src.utils.caching import get_cache, invalidate_cache, set_cache
from oss.src.utils.env import env
from oss.src.utils.helpers import effective_services_internal_url, parse_url
from oss.src.core.gateways.dtos import no_cookie_jar
from oss.src.core.gateways.egress import EgressRefusedError, open_egress, egress_client
from oss.src.core.events.utils import publish_revision_event

from agenta.sdk.engines.running.utils import (
    has_pinned_revision_reference,
    infer_flags_from_data,
    infer_url_from_uri,
    infer_outputs_schema,
    is_agent_uri,
    is_code_execution_uri,
    is_managed_key,
    normalize_snippet_data,
    parse_uri,
    retrieve_interface,
    seed_empty_parameters_from_configuration,
)
from agenta.sdk.engines.running.digest import may_hold_embed, run_configuration_digest
from agenta.sdk.engines.tracing.propagation import inject
from agenta.sdk.agents import (
    AgentTemplate,
    AgentTemplateShapeError,
    InvalidHarnessKindError,
    InvalidAgentDrivesError as AgentDrivesShapeError,
    InvalidAgentInstructionsError as AgentInstructionsShapeError,
    MCPConfigurationError,
    SkillValidationError,
    ToolConfigurationError,
    InvalidHomeDriveError as HomeDriveShapeError,
    InvalidSessionDriveError as SessionDriveShapeError,
    MAX_AGENT_DRIVES,
    validate_agent_drives,
    validate_agent_instructions,
    validate_has_session_drive,
    validate_home_drive,
)
from agenta.sdk.agents.config_errors import ConfigEntryError
from agenta.sdk.agents.dtos import BARE_TEMPLATE_KEYS
from agenta.sdk.agents.tools import (
    ADDITIONAL_BUILDER_AGENT_TOOLS,
    AgentaToolsConfig,
    coerce_tool_configs,
)

from oss.src.core.sessions.watch.interfaces import SessionsWatchPublisherInterface
from oss.src.core.shared.dtos import Reference, Windowing
from oss.src.core.shared.exceptions import (
    EntityCreationConflict,
    EntityCreationIdempotencyConflict,
)
from oss.src.core.shared.idempotency import (
    idempotent_workflow_slug,
    resource_identity,
    request_fingerprint as fingerprint_of,
    request_key_hash,
)
from oss.src.core.git.dtos import (
    ArtifactCreate,
    ArtifactEdit,
    ArtifactQuery,
    ArtifactFork,
    RetrievalInfo,
    #
    VariantCreate,
    VariantEdit,
    VariantQuery,
    VariantFork,
    #
    Revision,
    RevisionCreate,
    RevisionEdit,
    RevisionQuery,
    RevisionCommit,
    RevisionsLog,
)
from oss.src.core.git.utils import build_retrieval_info, revision_references
from oss.src.core.workflows.dtos import CreatedAgent
from oss.src.core.workflows.dtos import (
    AGENT_REFERENCE_KEYS,
    JsonSchemas,
    ResolvedTarget,
    WorkflowArtifactFlags,
    WorkflowArtifactQueryFlags,
    WorkflowVariantFlags,
    WorkflowRevisionFlags,
    WorkflowRevisionQueryFlags,
    WorkflowFlags,
    #
    Workflow,
    WorkflowCreate,
    WorkflowEdit,
    WorkflowQuery,
    WorkflowVariantFork,
    WorkflowRevisionsLog,
    #
    WorkflowVariant,
    WorkflowVariantCreate,
    WorkflowVariantEdit,
    WorkflowVariantQuery,
    #
    WorkflowRevision,
    WorkflowRevisionCreate,
    WorkflowRevisionEdit,
    WorkflowRevisionQuery,
    WorkflowRevisionCommit,
    WorkflowRevisionData,
    #
    CommitWarning,
    CommitOutcome,
    ConfigReadOutcome,
    DeltaResolution,
    #
    SimpleWorkflow,
    SimpleWorkflowCreateResult,
    SimpleWorkflowFlags,
    SimpleWorkflowQueryFlags,
    SimpleWorkflowData,
    SimpleWorkflowCreate,
    SimpleWorkflowEdit,
    SimpleWorkflowQuery,
    #
    WorkflowServiceRequest,
    WorkflowServiceBatchResponse,
    WorkflowServiceStreamResponse,
)
from oss.src.core.git.types import (
    InitialRevisionConflict,
    InlineResolveInvalid,
    RevisionConflict,
    RevisionUnchanged,
    VariantForkError,
    validate_revision_refs_sufficient,
    validate_variant_refs_sufficient,
    needs_default_variant_resolution,
    validate_retrieve_refs_consistent,
)
from oss.src.core.workflows.change_set import (
    OTHER_AGENT_COMMIT_SCOPE,
    ChangeSetError,
    Reason,
    apply_change_set,
    editable_scope,
    item_key,
)
from oss.src.core.workflows.new_agent import (
    new_agent_revision_data,
    new_agent_slug,
    operations_set_model,
    with_caller_model,
)
from oss.src.core.workflows.read_config import (
    ReadConfigError,
    clamp_max_bytes,
    project_config,
)
from oss.src.core.workflows.commit_support import (
    PLATFORM_TOOL_REJECTION,
    derive_commit_message,
    find_platform_tool_entries,
    normalize_operations,
)
from oss.src.core.workflows.build_kit import (
    BUILD_KIT_WORKFLOW_SLUG,
    DEFAULT_BUILD_KIT_OPS,
)
from oss.src.core.workflows.interfaces import (
    StaticWorkflowProvider,
    WorkflowsDAOInterface,
)
from oss.src.core.sessions.types import SessionReference
from oss.src.core.secrets.headers import (
    MaskedHeaderValueError,
    has_masked_revision_data,
    mask_revision_data,
    mask_typed_revision_data,
    restore_data_header_values,
    restore_revision_data,
)
from oss.src.core.sharing.dtos import (
    OWNERLESS_PROJECT_POLICY,
    AccessPolicy,
    AgentReadScope,
    Visibility,
)
from oss.src.core.mounts.agent_drives import fill_agent_drive_keys
from oss.src.core.mounts.types import is_static_agent_drive_slug
from oss.src.core.sharing.admission import agent_check_context, bind_run_session
from oss.src.core.sharing.service import (
    get_sharing_service,
    invalidate_sharing_caches,
)
from oss.src.core.workflows.static_catalog import (
    is_builder_agent,
    normalize_static_version,
)
from oss.src.core.workflows.static_editable import (
    MergeMode,
    check_project_item_key,
    merge_stored,
    new_project_embeds,
    stored_changes,
)
from oss.src.core.workflows.dtos import WorkflowServiceDetachedResponse
from oss.src.core.workflows.types import (
    AgentaToolNotAllowedError,
    AgentNotAnEvaluatorError,
    EmbedInWorkflowUriError,
    AgentDriveNotFoundError,
    AgentDriveNotSharedError,
    AgentReferenceUnresolved,
    InvalidAgentConfigurationError,
    HomeDriveNotAllowedError,
    InvalidAgentDrivesError,
    InvalidHomeDriveError,
    InvalidSessionDriveError,
    InvalidAgentHarnessError,
    InvalidAgentConnectionError,
    InvalidAgentInstructionsError,
    MountLookupMissing,
    StaticFieldNotEditableError,
    StaticWorkflowReadOnly,
    StaticWorkflowSlug,
    WorkflowServiceUrlMissing,
    ParentRunExpired,
    WorkflowDetachedStartFailed,
    WorkflowDetachedStartNeverSent,
    WorkflowDetachedStartRejected,
    WorkflowDetachedStartUnavailable,
    before_start_is_sent,
    WorkflowSandboxRefused,
    service_failure_status,
    answered_by_service,
    detached_start_never_sent,
    transport_never_sent,
    is_static_workflow_slug,
)

# Resolution is now handled by EmbedsService
from oss.src.core.embeds.dtos import (
    ErrorPolicy,
    ResolutionInfo,
)
from oss.src.core.embeds.exceptions import (
    EmbedError,
    EmbedReferenceInconsistentError,
    NonEmbeddableWorkflowReferenceError,
)
from oss.src.core.embeds.utils import (
    AG_EMBED_KEY,
    create_universal_resolver,
    find_object_embeds,
    find_snippet_embeds,
    find_string_embeds,
)

from oss.src.middlewares.auth import (
    SECRET_RESOLVE_GRANT,
    SERVICE_CALLBACK_TOKEN_AUDIENCE,
    RunCredentialDeadlineReached,
    sign_secret_token,
)
from oss.src.services.db_manager import get_project_by_id

from agenta.sdk.decorators.running import (
    WorkflowServiceRequest,  # noqa: F811
    WorkflowServiceBatchResponse,  # noqa: F811
    WorkflowServiceStreamResponse,  # noqa: F811
    WorkflowRequestData,
    WorkflowServiceStatus,
)

log = get_module_logger(__name__)


# ------------------------------------------------------------------------------


class RevisionConflictError(Exception):
    """The commit was built on a base that is no longer the head. HTTP 409.

    Carries both ids so the agent can read the exact new revision in one step, and the
    next step so it knows what to do with them. It deliberately does NOT carry the
    configuration: that would recreate the large-payload problem this project exists to
    remove (contract commit-transaction.md 6.1).
    """

    code = "revision_conflict"

    def __init__(
        self,
        *,
        base_revision_id: str,
        current_revision_id: str,
        current_revision_version: Optional[str] = None,
    ) -> None:
        super().__init__("The workflow head changed. No revision was committed.")
        self.base_revision_id = base_revision_id
        self.current_revision_id = current_revision_id
        self.current_revision_version = current_revision_version

    def to_detail(self) -> Dict[str, Any]:
        """The canonical agent-actionable envelope. See `api/AGENTS.md`.

        NOT retryable, which is a correction. Replaying this exact request cannot succeed:
        it carries a `base_revision_id` that is no longer the head, and it will carry the
        same one forever. What the caller does is re-read and re-anchor, which is the
        `next_step`. Marking it retryable told a small model to send the same stale bytes
        again.
        """
        details: Dict[str, Any] = {
            "base_revision_id": self.base_revision_id,
            "current_revision_id": self.current_revision_id,
        }
        if self.current_revision_version is not None:
            details["current_revision_version"] = self.current_revision_version
        return {
            "code": self.code,
            "message": "The workflow head changed. No revision was committed.",
            "retryable": False,
            "next_step": (
                "Read the configuration again for the new revision, re-anchor your edits "
                "to it, and send the commit again with the new base_revision_id."
            ),
            "details": details,
        }


def _reject_unreadable_agent_instructions(data: Any) -> None:
    """Refuse a commit whose agent instructions the runtime would read as "no prompt".

    Runs only when the commit carries ``parameters.agent.instructions`` at all: a workflow that
    is not an agent, and an agent with no instructions, commit exactly as before. The rule
    itself is the SDK's, which owns the agent template shape.
    """
    if hasattr(data, "model_dump"):
        data = data.model_dump(mode="json", exclude_none=True)
    if not isinstance(data, dict):
        return
    parameters = data.get("parameters")
    if not isinstance(parameters, dict):
        return
    agent = parameters.get("agent")
    if not isinstance(agent, dict):
        return
    instructions = agent.get("instructions")
    # An embed resolves before a run, so its shape is only known then.
    if _holds_embed(instructions):
        return
    try:
        validate_agent_instructions(instructions)
    except AgentInstructionsShapeError as e:
        raise InvalidAgentInstructionsError(
            received_type=type(instructions).__name__, message=e.message
        ) from e


def _reject_unrunnable_agent_connection(data: Any) -> None:
    """Refuse a commit whose agent connection the runtime cannot use (M5).

    Runs only when the commit carries ``parameters.agent.llm.connection``; an agent with no
    connection keeps the project default, as before. One shape is refused: scope
    ``organization`` without a slug, or with a namespace other than ``organization``. The
    namespace makes an older runtime refuse the connection instead of reading the slug as a
    project connection. Nothing here checks whether a named item exists or is usable; the
    run reports that.
    """
    if hasattr(data, "model_dump"):
        data = data.model_dump(mode="json", exclude_none=True)
    if not isinstance(data, dict):
        return
    agent = (data.get("parameters") or {}).get("agent")
    if not isinstance(agent, dict):
        return
    llm = agent.get("llm")
    connection = llm.get("connection") if isinstance(llm, dict) else None
    if not isinstance(connection, dict):
        return
    slug = connection.get("slug")
    slug = slug.strip() if isinstance(slug, str) else ""
    if connection.get("scope") == "organization" or (
        connection.get("namespace") == "organization"
    ):
        if (
            connection.get("scope") != "organization"
            or connection.get("namespace") != "organization"
            or not slug
        ):
            raise InvalidAgentConnectionError(
                reason="organization_connection_incomplete",
                message=(
                    "An organization connection needs scope 'organization', namespace "
                    "'organization' and the connection's slug."
                ),
                next_step=(
                    'Set agent.llm.connection to {"mode": "agenta", "scope": '
                    '"organization", "namespace": "organization", "slug": "<slug>"} and '
                    "send the commit again."
                ),
            )


def _agent_config(data: Any) -> Optional[dict]:
    """``parameters.agent`` of a revision's data, or None for a workflow that is not an
    agent."""
    if hasattr(data, "model_dump"):
        data = data.model_dump(mode="json", exclude_none=True)
    if not isinstance(data, dict):
        return None
    agent = (data.get("parameters") or {}).get("agent")
    return agent if isinstance(agent, dict) else None


def _agent_drives(agent: dict) -> Tuple[Optional[List[Any]], Optional[str]]:
    """The parsed drive entries and home drive of an agent configuration. ``None``
    entries: a legacy configuration without ``drives``.

    The rules are the SDK's: a broken entry answers ``invalid_drive_entry``, a broken
    ``home_drive`` answers ``invalid_home_drive``, a broken ``has_session_drive`` answers
    ``invalid_session_drive``.
    """
    try:
        validate_has_session_drive(agent.get("has_session_drive"))
    except SessionDriveShapeError as e:
        raise InvalidSessionDriveError(
            field="has_session_drive",
            value=e.value,
            message="has_session_drive must be true or false.",
            next_step=(
                "Set parameters.agent.has_session_drive to true or false, then commit again."
            ),
        ) from e
    try:
        drives = validate_agent_drives(agent.get("drives"))
    except AgentDrivesShapeError as e:
        raise InvalidAgentDrivesError(
            field=e.field,
            value=e.value,
            message=f"The drive list is not valid: parameters.agent.{e.field} {e.reason}.",
            next_step=(
                "Correct parameters.agent.drives as the message says, then commit again."
            ),
        ) from e
    try:
        home_drive = validate_home_drive(agent.get("home_drive"), drives)
    except HomeDriveShapeError as e:
        raise InvalidHomeDriveError(
            field="home_drive",
            value=e.value,
            message=f"The home drive is not valid: parameters.agent.home_drive {e.reason}.",
            next_step=(
                "Set home_drive to the slug of a read-write entry of drives, or to null."
            ),
        ) from e
    return drives, home_drive


def _with_agent_config(data: Any, agent: dict) -> Any:
    """``data`` (a dict or a revision data model) with ``parameters.agent`` replaced."""
    if hasattr(data, "model_copy"):
        return data.model_copy(
            update={"parameters": {**(data.parameters or {}), "agent": agent}}
        )
    return {**data, "parameters": {**(data.get("parameters") or {}), "agent": agent}}


def _validate_persisted_shape(data: dict) -> list[str]:
    """The engine's final gate: the finished tree must be storable as it stands.

    It asserts the revision DTO, so the failure is a 422 naming the field rather than a
    later uncaught pydantic error (contract commit-transaction.md 3, step 5). It also runs
    the SDK's rules for ``gateway_connection`` entries, which span the list (an `account`
    on each entry of an integration with several, distinct accounts and connections), so
    an entry the next run would refuse is refused at commit. Only those entries: other
    tool types keep the shapes they were stored with. It checks every such entry, not only
    the ones the change touched, so a stored entry the SDK refuses also fails an unrelated
    edit; the fix is to replace or remove that entry, which the next run needs anyway.
    """
    WorkflowRevisionData(**data)
    agent = (data.get("parameters") or {}).get("agent")
    tools = agent.get("tools") if isinstance(agent, dict) else None
    if not isinstance(tools, list):
        return []
    connections = [
        entry
        for entry in tools
        if isinstance(entry, dict) and entry.get("type") == "gateway_connection"
    ]
    result = coerce_tool_configs(connections, on_error="collect")
    return [diagnostic.message for diagnostic in result.diagnostics]


def _platform_sandbox_kind(service_url: str, uri: Optional[str]) -> Optional[str]:
    """What a call to the platform's own services container runs: "agent", "code", None for
    a workflow that runs no user code, or "unknown" when the target cannot be told."""
    base = urlparse(parse_url(env.agenta.services_url)).path.rstrip("/")
    path = unquote(urlparse(service_url).path.removeprefix(base)).rstrip("/")
    # The services container removes its public prefix in a loop, so a repeated one still routes.
    while path == "/services" or path.startswith("/services/"):
        path = path.removeprefix("/services")

    # Explicit URLs and URI aliases reach the same /{key}/{version} mounts. The root picks the
    # handler from the URI.
    key: Optional[str] = path.lstrip("/").partition("/")[0]
    if not key:
        provider, _, uri_key, _ = parse_uri(uri or "")
        key = uri_key if provider == "agenta" else None

    if key == "agent":
        return "agent"
    if is_code_execution_uri(f"custom:{key}") or is_code_execution_uri(
        f"builtin:{key}"
    ):
        return "code"
    return None if is_managed_key(key) else "unknown"


def _is_embed(value: Any) -> bool:
    return (isinstance(value, dict) and "@ag.embed" in value) or (
        isinstance(value, str) and "@ag.embed" in value
    )


def _effective_port(parsed) -> Optional[int]:
    """The port a parsed URL dials, with the scheme default filled in."""
    try:
        port = parsed.port
    except ValueError:
        return None
    if port is not None:
        return port
    return {"http": 80, "https": 443}.get((parsed.scheme or "").lower())


def _parse_service_url(url: str) -> ParseResult:
    return urlparse(parse_url(url).rstrip("/"))


def service_dial_url(url: str) -> str:
    """The URL to dial for `url`, a route at or under this install's public services address.

    With an internal address set, the route moves to it. Without one, `url` is returned.
    Raises `ValueError` when `url` is not a platform service URL: every other URL goes
    through the outbound address guard. With an internal address set, raises
    `httpx.InvalidURL` when the HTTP client does not accept `url`.
    """
    if not WorkflowsService._is_platform_service_url(url):
        raise ValueError("The URL is not under the public services address.")

    internal = effective_services_internal_url()
    if internal is None:
        return url

    # `urlparse` drops tabs and line breaks without an error, and the HTTP client refuses them.
    httpx.URL(url)

    base_path = _parse_service_url(env.agenta.services_url).path.rstrip("/")
    public = _parse_service_url(url)
    # From the URL itself: the parsed form above has no trailing slash, also in the query.
    query = urlparse(url).query

    route = public.path[len(base_path) :]
    if public.params:
        route = f"{route};{public.params}"
    if query:
        route = f"{route}?{query}"

    # The route is added after the internal address, so it starts a path or a query.
    if route and not route.startswith(("/", "?")):
        raise ValueError("The route does not start with a slash.")

    # Joined as text: a relative URL join reads a route that starts with two slashes as a host.
    dial_url = f"{internal}{route}"

    dialled, configured = httpx.URL(dial_url), httpx.URL(internal)
    if (dialled.scheme, dialled.host, dialled.port) != (
        configured.scheme,
        configured.host,
        configured.port,
    ):
        raise ValueError("The route changes the host of the internal services address.")

    return dial_url


def service_dial_mounts() -> Dict[str, None]:
    """The httpx `mounts` that make a client dial the internal services address directly.

    An outbound proxy from the environment is for destinations outside the install.
    """
    internal = effective_services_internal_url()
    if internal is None:
        return {}

    url = httpx.URL(internal)
    return {f"{url.scheme}://{url.netloc.decode('ascii')}": None}


def log_services_unreachable(dialled: httpx.URL, error: Exception) -> None:
    log.warning(
        "[services] This container cannot reach the services container. Set "
        "AGENTA_SERVICES_INTERNAL_URL to an address this container can open.",
        host=dialled.host,
        port=dialled.port,
        error=type(error).__name__,
    )


# `resolve_agent_artifact_id`: the most specific reference wins, revision before variant
# before artifact; `environment` comes after every workflow and application key.
_AGENT_REFERENCE_ORDER = (
    ("workflow_revision", "revision"),
    ("application_revision", "revision"),
    ("workflow_variant", "variant"),
    ("application_variant", "variant"),
    ("workflow", "artifact"),
    ("application", "artifact"),
)


def _artifact_id_of_references(references: Optional[dict]) -> Optional[UUID]:
    """The agent a run's references name by artifact id, for its account choices, when
    the request already carried its revision (so nothing was resolved here). No read: an
    agent named only by revision, variant or slug gets no account choices, and its
    "user" items fall back to defaults and sign-ins."""
    for key, level in _AGENT_REFERENCE_ORDER:
        if level != "artifact":
            continue
        reference = (references or {}).get(key)
        reference_id = (
            reference.get("id")
            if isinstance(reference, dict)
            else getattr(reference, "id", None)
        )
        if not reference_id:
            continue
        try:
            return UUID(str(reference_id))
        except ValueError:
            continue
    return None


# The lists whose entries the runtime parses one by one, and the error that names an entry.
_AGENT_TEMPLATE_LISTS = (
    ("skills", SkillValidationError),
    ("mcps", MCPConfigurationError),
    ("tools", ToolConfigurationError),
)


def _holds_embed(value: Any) -> bool:
    wrapped = {"value": value}
    return bool(
        find_object_embeds(wrapped)
        or find_string_embeds(wrapped)
        or find_snippet_embeds(wrapped)
    )


# The builder's own ops that another agent may not list. The build-kit ops are left out:
# every playground agent already runs them.
_BUILDER_ONLY_REFUSED = frozenset(ADDITIONAL_BUILDER_AGENT_TOOLS) - set(
    DEFAULT_BUILD_KIT_OPS
)


def _reject_builder_only_tools(template: AgentTemplate) -> None:
    """Refuse an ``agenta_tools`` entry that lists an op only the builder may hold."""
    listed = [
        op
        for tool in template.tools
        if isinstance(tool, AgentaToolsConfig)
        for op in tool.tools
        if op in _BUILDER_ONLY_REFUSED
    ]
    if listed:
        raise AgentaToolNotAllowedError(tools=listed)


def reject_agent_uri(data: Any) -> None:
    """Refuse data that names the agent, for a save that `edit_workflows` does not guard."""
    if is_agent_uri(getattr(data, "uri", None)):
        raise AgentNotAnEvaluatorError()


def _reject_embed_in_uri(data: Dict[str, Any]) -> None:
    """The URI decides who may save a revision and what runs, so it is stored as it is
    used: `EmbedsService` never resolves it."""
    uri = data.get("uri")
    if isinstance(uri, str) and ("@ag." in uri or "@{{" in uri):
        raise EmbedInWorkflowUriError()


def _holds_embed_to_resolve(data: WorkflowRevisionData) -> bool:
    """Whether a part of the revision that a run uses still holds an embed."""
    configuration = data.model_dump(
        mode="json", exclude_none=True, exclude={"uri", "schemas"}
    )
    try:
        return any(
            find(configuration)
            for find in (find_object_embeds, find_string_embeds, find_snippet_embeds)
        )
    except (EmbedError, ValueError):
        return True


def _reject_unrunnable_agent(data: Any, *, is_builder: bool = False) -> None:
    """Refuse a configuration the agent runtime cannot run, and an embed in any URI.

    Called by `_build_revision_commit`, which builds every revision a commit stores, and by
    the simple create and edit paths before their first write, where a refusal at the final
    commit would leave the earlier writes behind. A fork copies stored revisions without
    building them, so it is not checked.

    The instructions rule applies to any workflow that carries `parameters.agent`. The
    runtime's own parse, `AgentTemplate.from_params`, applies to an agent (the uri key the
    `is_agent` flag is inferred from): it runs before every run, and a refusal there fails
    every run of the agent. It reads the result, not the change, so an agent stored with
    such a field refuses every change until the change corrects it.

    The template is found the way the runtime finds it: at `parameters.agent` when that is
    an object, else the parameters themselves (the bare template, or the `prompt` fallback).
    A part that holds an embed is left out: embeds resolve server-side before a run, so its
    content is only known then.
    """
    if hasattr(data, "model_dump"):
        data = data.model_dump(mode="json", exclude_none=True)
    if not isinstance(data, dict):
        return
    _reject_embed_in_uri(data)
    _reject_unreadable_agent_instructions(data)
    _reject_unrunnable_agent_connection(data)
    # The drive fields have their own codes; checked before the parse, which refuses
    # them too but only as a general configuration issue.
    agent = _agent_config(data)
    if agent is not None:
        _agent_drives(agent)

    _, _, key, _ = parse_uri(data.get("uri"))
    parameters = data.get("parameters")
    if key != "agent" or not isinstance(parameters, dict):
        return

    wrapped = isinstance(parameters.get("agent"), dict)
    template = parameters["agent"] if wrapped else parameters
    # Only an embed with a body resolves; an empty one replaces nothing.
    if template.get(AG_EMBED_KEY):
        return
    root = "parameters.agent" if wrapped else "parameters"

    # The path of each list entry the parse sees, by its position in the parsed list. The
    # runtime reads a single object as a list of one.
    lists = {name for name, _ in _AGENT_TEMPLATE_LISTS}
    paths: Dict[str, List[str]] = {}
    kept: Dict[str, Any] = {}
    for name, value in template.items():
        if name in lists and isinstance(value, list):
            indexes = [i for i, entry in enumerate(value) if not _holds_embed(entry)]
            paths[name] = [f"{root}.{name}[{i}]" for i in indexes]
            kept[name] = [value[i] for i in indexes]
        elif not _holds_embed(value):
            if name in lists and isinstance(value, dict):
                paths[name] = [f"{root}.{name}"]
            kept[name] = value

    # The runtime reads a bare template, not the `prompt` fallback, whenever the
    # parameters hold a definition field. When every such field holds an embed, the
    # filtered fields are parsed as that template, so the parse does not fall back.
    bare_template = not wrapped and any(name in template for name in BARE_TEMPLATE_KEYS)
    if bare_template and not any(name in kept for name in BARE_TEMPLATE_KEYS):
        parsed = {"agent": {k: v for k, v in kept.items() if k != "prompt"}}
    else:
        parsed = {**parameters, "agent": kept} if wrapped else kept

    try:
        template = AgentTemplate.from_params(parsed)
    except InvalidHarnessKindError as e:
        raise InvalidAgentHarnessError(value=e.value, message=e.message) from e
    # The parse's refusals: the entry errors, the template shape error, and the
    # `ValueError` the parse raises for a field it cannot read (a secret reference without
    # a slug, an unknown permission default). Any other type is a defect in the parser, not
    # in the configuration, and must not reach the caller as "correct your fields".
    except (ConfigEntryError, AgentTemplateShapeError, ValueError) as e:
        issues = [str(e)]
        for name, error_type in _AGENT_TEMPLATE_LISTS:
            if not isinstance(e, error_type) or e.index is None:
                continue
            entry_paths = paths.get(name, [])
            if 0 <= e.index < len(entry_paths):
                issues = e.describe(entry_paths[e.index])
                break
        log.info("[workflows] agent configuration refused", issues=issues)
        raise InvalidAgentConfigurationError(issues=issues) from e
    # Read from the parsed template, so every shape the runtime reads is checked.
    if not is_builder:
        _reject_builder_only_tools(template)


def read_revision_config(
    revision: WorkflowRevision,
    *,
    path: Optional[list] = None,
    max_bytes: Optional[int] = None,
) -> ConfigReadOutcome:
    """One part of a revision the caller already holds, as the config read answers it."""
    data = (
        revision.data.model_dump(mode="json", exclude_none=True)
        if revision.data
        else None
    )
    result = project_config(data, path, max_bytes=clamp_max_bytes(max_bytes))
    return ConfigReadOutcome(
        revision=revision,
        path=result.path,
        value=result.value,
        bytes=result.bytes,
        is_draft=False,
        warnings=list(result.warnings),
    )


def new_agent_policy(access: Optional[AccessPolicy], *, is_agent: bool) -> AccessPolicy:
    """The visibility a created agent ends with, for the drive checks before the create
    writes anything: the asked access when the create writes it (an agent, private,
    with an owner), else shared (the first agent commit writes a shared row for an
    agent without one)."""
    if (
        is_agent
        and access is not None
        and access.visibility == Visibility.PRIVATE
        and access.owner_user_id is not None
    ):
        return access
    return AccessPolicy(visibility=Visibility.PROJECT, owner_user_id=None)


def reject_no_place_for_own_drive(agent: dict) -> None:
    """A new agent's first commit adds its own drive unless it states `home_drive`, so a
    stated `drives` list must leave one of the `MAX_AGENT_DRIVES` places for it."""
    drives = agent.get("drives")
    if (
        "home_drive" not in agent
        and isinstance(drives, list)
        and len(drives) >= MAX_AGENT_DRIVES
    ):
        raise InvalidAgentDrivesError(
            field="drives",
            value=len(drives),
            message=(
                f"An agent uses at most {MAX_AGENT_DRIVES} drives, and its own drive "
                "takes one of them."
            ),
            next_step="Remove a drive from parameters.agent.drives, then commit again.",
        )


_REFERENCE_LEVELS = ("", "_variant", "_revision")


class _ServerRevision(NamedTuple):
    """The revision this process read for a request, and the content it put on it."""

    revision: WorkflowRevision
    content: Dict[str, Any]


def _embed_server_revision(
    *, request: WorkflowServiceRequest, revision: WorkflowRevision, content: Any
) -> None:
    """Put the content on the request, and keep an own copy to compare with later."""
    if not request.data:
        request.data = WorkflowRequestData()
    request.data.revision = content
    request._server_revision = _ServerRevision(
        revision=revision, content=copy.deepcopy(content)
    )


def _server_revision(request: Any) -> Optional[_ServerRevision]:
    """The revision the API read for this request, while the request still runs exactly
    that content. `None` when the caller sent a configuration, or code changed it since.

    The fact lives on a private attribute, so nothing in a request body can set it.
    """
    server = getattr(request, "_server_revision", None)
    data = getattr(request, "data", None)
    if (
        not isinstance(server, _ServerRevision)
        or data is None
        or data.parameters
        or data.revision != server.content
    ):
        return None
    return server


def _caller_supplied_config(request: Any) -> bool:
    """Whether the request runs a configuration of the caller (inline parameters or a
    revision), not a saved revision the API read itself."""
    data = getattr(request, "data", None)
    if not data or not (data.revision or data.parameters):
        return False
    return _server_revision(request) is None


def _names_exactly(*, references: Dict[str, Any], revision: WorkflowRevision) -> bool:
    """Whether the request's execution references carry the ids of this revision, its
    variant and its artifact, and no other. The service hashes the ids it receives, so an
    id that did not come from the database must not get into the signed digest."""
    own = revision_references(revision=revision, entity_type="workflow")

    def _id(reference: Any) -> Optional[str]:
        value = (
            reference.get("id")
            if isinstance(reference, dict)
            else getattr(reference, "id", None)
        )
        return str(value).lower() if value is not None else None

    named = [
        family
        for family in ("workflow", "application", "evaluator")
        if any(references.get(f"{family}{level}") for level in _REFERENCE_LEVELS)
    ]
    return len(named) == 1 and all(
        _id(references.get(f"{named[0]}{level}")) == _id(own.get(f"workflow{level}"))
        for level in _REFERENCE_LEVELS
    )


async def _require_edit_workflows_for_agent_config(*, envelope: RunEnvelope) -> None:
    """An agent run with the caller's own configuration is an edit: it needs `edit_workflows`.

    The agent configuration sets the sandbox, the runner permissions, the tools and the
    model connection. A caller who may only run a workflow runs a saved revision. The
    check asks the run's own principal, not the current request's: a queued message of
    one person can start inside the request that ends another person's turn.
    """
    await get_access_service().require(
        envelope=envelope, action=Permission.EDIT_WORKFLOWS
    )


class _CachedWorkflow(Workflow):
    # Older processes invalidate the same artifact key. Their writes omit this
    # field and require a scoped database read before use by a newer process.
    cache_project_id: Optional[UUID] = None


class WorkflowsService:
    WORKFLOW_ARTIFACT_CACHE_TTL = 60
    WORKFLOW_ARTIFACT_FLAG_KEYS = frozenset(
        {
            "is_application",
            "is_evaluator",
            "is_snippet",
        }
    )
    # Server-owned flags a user may never persist. Only the synthetic catalogue revision sets
    # is_static=True, and it never touches the DB; any user-supplied value is scrubbed on write.
    SERVER_OWNED_FLAG_KEYS = frozenset({"is_static"})

    def __init__(
        self,
        *,
        workflows_dao: WorkflowsDAOInterface,
        #
        environments_service: Optional["EnvironmentsService"] = None,  # type: ignore
        embeds_service: Optional["EmbedsService"] = None,  # type: ignore
        static_catalog: Optional[StaticWorkflowProvider] = None,
        watch_publisher: Optional[SessionsWatchPublisherInterface] = None,
    ):
        self.workflows_dao = workflows_dao
        self.environments_service = environments_service
        self.embeds_service = embeds_service
        self.static_catalog = static_catalog
        self._watch = watch_publisher
        self._session_continuation_resumer: Optional[
            Callable[..., Awaitable[Optional[str]]]
        ] = None
        # Reads the session row's name and whether the session already has a turn. Injected
        # rather than constructed here for the same reason the continuation resumer is: this
        # service owns workflows, and the sessions services live above it.
        self._session_context_resolver: Optional[
            Callable[..., Awaitable[tuple[Optional[str], bool]]]
        ] = None
        # Archiving an agent pauses the triggers that target it. Set by the composition
        # root that serves the archive routes (the triggers DAO is built after this
        # service there).
        self._triggers_dao: Optional["TriggersDAOInterface"] = None
        self._mount_lookup: Optional["MountsService"] = None

    def set_triggers_dao(self, triggers_dao: "TriggersDAOInterface") -> None:
        self._triggers_dao = triggers_dao

    def set_mount_lookup(self, mounts_service: "MountsService") -> None:
        """The mounts service the drive checks read through (``fetch_mount_by_slug``,
        ``fetch_agent_drive``, ``create_agent_drive``). Set by the composition root,
        because the mounts service depends on this service."""
        self._mount_lookup = mounts_service

    def _require_mount_lookup(self) -> "MountsService":
        if self._mount_lookup is None:
            raise MountLookupMissing()
        return self._mount_lookup

    async def _own_drive_and_policy(
        self, *, project_id: UUID, artifact_id: UUID
    ) -> Tuple[Optional[Any], Optional[AccessPolicy]]:
        """The drive created with the agent and its visibility, or (None, None)."""
        own = await self._require_mount_lookup().fetch_agent_drive(
            project_id=project_id, artifact_id=str(artifact_id)
        )
        if own is None:
            return None, None
        policy = await get_sharing_service().fetch_mount_policy(
            project_id=project_id, mount_id=own.id
        )
        if policy is None:
            return None, None
        return own, policy

    async def _agent_policy(
        self, *, project_id: UUID, artifact_id: Optional[UUID]
    ) -> Optional[AccessPolicy]:
        if artifact_id is None:
            return None
        return (
            await get_sharing_service().fetch_agent_policy_cached(
                project_id=project_id, artifact_id=artifact_id
            )
        ).policy

    async def ensure_agent_drive(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        artifact_id: UUID,
        include_archived: bool,
        first_agent_owner_user_id: Optional[UUID] = None,
    ) -> Optional["Mount"]:
        """The drive created with the agent, created now when the agent has none. The
        new drive's visibility is the agent's; an agent with no access row gets a shared
        drive, owned by ``first_agent_owner_user_id`` when given. None when the agent
        does not exist (a static-catalog agent exists in code)."""
        lookup = self._require_mount_lookup()
        own = await lookup.fetch_agent_drive(
            project_id=project_id, artifact_id=str(artifact_id)
        )
        if own is not None:
            return own
        static_slug = self._static_agent_drive_slug(artifact_id)
        if static_slug is not None:
            # A static agent with its own drive in its catalog entry: the reserved slug
            # the entry lists, named after the agent, shared with no owner (the agent has
            # no access row and no owner).
            return await lookup.create_agent_drive(
                project_id=project_id,
                user_id=user_id,
                artifact_id=str(artifact_id),
                agent_slug=None,
                agent_name=self.static_catalog.retrieve_revision(id=artifact_id).name,
                visibility=OWNERLESS_PROJECT_POLICY,
                slug=static_slug,
            )
        workflow = await self.fetch_workflow(
            project_id=project_id,
            workflow_ref=Reference(id=artifact_id),
            include_archived=include_archived,
        )
        if workflow is None and not (
            self.static_catalog is not None
            and self.static_catalog.is_static_id(artifact_id)
        ):
            return None
        agent_policy = await self._agent_policy(
            project_id=project_id, artifact_id=artifact_id
        )
        visibility = agent_policy or (
            AccessPolicy(
                visibility=Visibility.PROJECT,
                owner_user_id=first_agent_owner_user_id,
            )
            if first_agent_owner_user_id is not None
            else OWNERLESS_PROJECT_POLICY
        )
        return await lookup.create_agent_drive(
            project_id=project_id,
            user_id=user_id,
            artifact_id=str(artifact_id),
            agent_slug=getattr(workflow, "slug", None),
            agent_name=getattr(workflow, "name", None),
            visibility=visibility,
        )

    def _static_agent_drive_slug(self, artifact_id: UUID) -> Optional[str]:
        """The slug of a static catalog agent's own drive: the first ``drives`` entry its
        catalog configuration lists under ``is_static_agent_drive_slug``. None for any
        other agent. No read."""
        if self.static_catalog is None or not self.static_catalog.is_static_id(
            artifact_id
        ):
            return None
        revision = self.static_catalog.retrieve_revision(id=artifact_id)
        if revision is None:
            return None
        drives = (_agent_config(revision.data) or {}).get("drives")
        return next(
            (
                entry["slug"]
                for entry in (drives if isinstance(drives, list) else [])
                if isinstance(entry, dict)
                and isinstance(entry.get("slug"), str)
                and is_static_agent_drive_slug(entry["slug"], agent_slug=revision.slug)
            ),
            None,
        )

    async def ensure_static_agent_drive(
        self,
        *,
        project_id: UUID,
        envelope: RunEnvelope,
        artifact_id: UUID,
    ) -> None:
        """Create the own drive of a static catalog agent at its first run in the
        project, shared with no owner. A static agent is never committed, so the commit
        never creates it. Called by both run credential mints, before the runner signs the
        run's drives. Best effort: on a failure the run goes on without the drive, which
        the runner skips because it cannot sign it."""
        if self._static_agent_drive_slug(artifact_id) is None:
            return
        try:
            user_id = await get_access_service().acting_user_id(
                authority=envelope.authority
            )
            if user_id is None:
                log.info(
                    "[DRIVES] static agent drive not created: the run has no acting user",
                    project_id=str(project_id),
                    artifact_id=str(artifact_id),
                )
                return
            await self.ensure_agent_drive(
                project_id=project_id,
                user_id=user_id,
                artifact_id=artifact_id,
                include_archived=True,
            )
        except Exception:  # pylint: disable=broad-except
            log.warning(
                "[DRIVES] static agent drive create failed",
                project_id=str(project_id),
                artifact_id=str(artifact_id),
                exc_info=True,
            )

    async def fill_agent_revision_drives(
        self,
        *,
        project_id: UUID,
        artifact_id: Optional[UUID],
        data: Any,
        create_missing: bool = False,
        user_id: Optional[UUID] = None,
        first_agent_owner_user_id: Optional[UUID] = None,
    ) -> Any:
        """``data`` with the drive keys stated for an agent configuration.

        With ``create_missing`` (a commit): an agent with no drive whose configuration
        has no ``home_drive`` key gets its own drive, listed and set as home. Then a
        configuration without ``drives`` (or with ``drives: null``) is filled
        (``fill_agent_drive_keys``). On a read, an agent with no drive keeps the legacy
        configuration."""
        agent = _agent_config(data)
        if agent is None or artifact_id is None:
            return data
        if (
            create_missing
            and "home_drive" not in agent
            and await self._require_mount_lookup().fetch_agent_drive(
                project_id=project_id, artifact_id=str(artifact_id)
            )
            is None
        ):
            reject_no_place_for_own_drive(agent)
            own = await self.ensure_agent_drive(
                project_id=project_id,
                user_id=user_id,
                artifact_id=artifact_id,
                include_archived=True,
                first_agent_owner_user_id=first_agent_owner_user_id,
            )
            if own is not None:
                drives = agent.get("drives")
                return _with_agent_config(
                    data,
                    {
                        **agent,
                        "has_session_drive": agent.get("has_session_drive")
                        is not False,
                        "drives": [
                            *(drives if isinstance(drives, list) else []),
                            {"slug": own.slug},
                        ],
                        "home_drive": own.slug,
                    },
                )
        if agent.get("drives") is not None:
            return data
        own, own_policy = await self._own_drive_and_policy(
            project_id=project_id, artifact_id=artifact_id
        )
        if own is None and not create_missing:
            return data
        agent_policy = await self._agent_policy(
            project_id=project_id, artifact_id=artifact_id
        )
        return _with_agent_config(
            data,
            fill_agent_drive_keys(
                agent,
                own.slug if own is not None else None,
                own_policy,
                agent_policy,
            ),
        )

    async def reject_unusable_agent_drives(
        self,
        *,
        project_id: UUID,
        data: Any,
        artifact_id: Optional[UUID] = None,
        new_agent_policy: Optional[AccessPolicy] = None,
    ) -> None:
        """Refuse an agent commit whose drive list breaks a rule, names a drive the saver
        may not use, or breaks the visibility rules of its agent. Before the agent
        exists, ``new_agent_policy`` is the visibility the create gives it (see
        ``new_agent_policy``); without it and without ``artifact_id`` only the entry
        rules and the drive lookups run."""
        agent = _agent_config(data)
        if agent is None:
            return
        drives, home_drive = _agent_drives(agent)
        if not drives:
            return
        lookup = self._require_mount_lookup()
        sharing = get_sharing_service()
        agent_policy = (
            new_agent_policy
            if artifact_id is None
            else await self._agent_policy(
                project_id=project_id, artifact_id=artifact_id
            )
        )
        check_visibility = artifact_id is not None or new_agent_policy is not None
        agent_is_private = (
            agent_policy is not None and agent_policy.visibility == Visibility.PRIVATE
        )
        for index, drive in enumerate(drives):
            mount = await lookup.fetch_mount_by_slug(
                project_id=project_id, slug=drive.slug
            )
            policy = None
            # No channel exception at save: `context` stays None.
            if mount is not None and await sharing.may_use_mount(
                project_id=project_id, mount_id=mount.id
            ):
                policy = await sharing.fetch_mount_policy(
                    project_id=project_id, mount_id=mount.id
                )
            if policy is None:
                raise AgentDriveNotFoundError(
                    field=f"drives[{index}].slug",
                    value=drive.slug,
                    message=f"The drive '{drive.slug}' does not exist in this project.",
                    next_step="Create the drive first, then commit again.",
                )
            if not check_visibility:
                continue
            if not agent_is_private and policy.visibility == Visibility.PRIVATE:
                raise AgentDriveNotSharedError(
                    field=f"drives[{index}].slug",
                    value=drive.slug,
                    message=(
                        f"The drive '{drive.slug}' is private, and a shared agent can "
                        "attach only shared drives."
                    ),
                    next_step="Make the agent private, or attach a shared drive.",
                )
            if (
                drive.slug == home_drive
                and sharing.check_home_drive(agent_policy, policy) is not None
            ):
                raise HomeDriveNotAllowedError(
                    field="home_drive",
                    value=drive.slug,
                    message=(
                        f"The drive '{drive.slug}' cannot be the home drive of a private "
                        "agent: it is not a private drive of the agent's owner."
                    ),
                    next_step=(
                        "Set home_drive to a private drive you own, or to null. Attach "
                        "shared drives without making them home."
                    ),
                )

    def set_session_continuation_resumer(
        self, callback: Callable[..., Awaitable[Optional[str]]]
    ) -> None:
        self._session_continuation_resumer = callback

    def set_session_context_resolver(
        self, callback: Callable[..., Awaitable[tuple[Optional[str], bool]]]
    ) -> None:
        self._session_context_resolver = callback

    async def _resume_pending_session_continuation(
        self, *, project_id: UUID, request: WorkflowServiceRequest
    ) -> bool:
        session_id = request.session_id
        meta = request.meta or {}
        if (
            not session_id
            or meta.get("control_command_id")
            or self._session_continuation_resumer is None
        ):
            return False
        return bool(
            await self._session_continuation_resumer(
                project_id=project_id,
                session_id=session_id,
            )
        )

    @staticmethod
    def _artifact_cache_key(artifact_id: UUID) -> str:
        return str(artifact_id)

    def _reject_static_slug(self, slug: Optional[str]) -> None:
        """Reject a user-supplied slug in the reserved static namespace.

        Static workflows are served from code by the catalogue; a user must not be able to
        author or shadow one. The check is a pure function independent of the catalogue, so it
        holds even when no catalogue is injected (evaluators, migrations, the worker). Resolution
        of a reserved slug never falls through to the DB, so this guard plus that short-circuit
        close both directions.
        """
        if is_static_workflow_slug(slug):
            raise StaticWorkflowSlug(slug)

    def _reject_static_id(self, *entity_ids: Optional[UUID]) -> None:
        """Reject a write that names a static workflow by id.

        A static workflow with editable fields has rows in a project once that project
        commits them. Those rows are storage for the commit only: every other write on them
        (an edit, an archive, a fork, a revision created outside the commit) stays refused.
        """
        if self.static_catalog is None:
            return
        for entity_id in entity_ids:
            if self.static_catalog.is_static_id(entity_id):
                revision = self.static_catalog.retrieve_revision(id=entity_id)
                raise StaticWorkflowReadOnly(
                    revision.slug if revision else str(entity_id)
                )

    async def _reject_static_revision_write(
        self,
        *,
        project_id: UUID,
        revision_id: Optional[UUID],
    ) -> None:
        """The same refusal for a write that names a stored revision of a static workflow,
        whose id is random and so is not in the catalogue."""
        if self.static_catalog is None or revision_id is None:
            return
        self._reject_static_id(revision_id)
        stored = await self.workflows_dao.fetch_revision(
            project_id=project_id,
            revision_ref=Reference(id=revision_id),
        )
        if stored is not None:
            self._reject_static_id(stored.artifact_id)

    def static_editable_paths(self, entity_id: Optional[UUID]) -> Dict[str, MergeMode]:
        """The editable paths, with their merge modes, of the static workflow ``entity_id``
        names (artifact, variant or catalogue revision id). Empty for any other id."""
        if self.static_catalog is None or entity_id is None:
            return {}
        return self.static_catalog.editable_paths(id=entity_id)

    def _merge_static_revision(
        self,
        stored: WorkflowRevision,
    ) -> Optional[WorkflowRevision]:
        """A stored revision of a static workflow, read as the current code version with the
        stored changes of its editable fields applied by merge mode. None for a revision of
        any other workflow.

        Keyed on the artifact id, never on the revision slug: a stored revision has a random
        slug. The result keeps the reserved slug and the fixed ids, so every reader treats it
        as the static workflow; its ``id`` and ``version`` are the stored revision's.
        """
        artifact_id = stored.workflow_id or stored.artifact_id
        editable = self.static_editable_paths(artifact_id)
        if not editable:
            return None
        code = self.static_catalog.retrieve_revision(id=artifact_id)
        if code is None or code.data is None:
            return None

        # Catalogue paths start at `data`, and all of them sit under `parameters`.
        parameters = merge_stored(
            code={"parameters": code.data.parameters or {}},
            stored={
                "parameters": (stored.data.parameters if stored.data else None) or {}
            },
            editable=editable,
        )["parameters"]

        return code.model_copy(
            update={
                "id": stored.id,
                "version": stored.version,
                "data": code.data.model_copy(update={"parameters": parameters}),
                "created_at": stored.created_at,
                "created_by_id": stored.created_by_id,
                "message": stored.message,
                "author": stored.author,
                "date": stored.date,
            }
        )

    @classmethod
    def _scrub_server_owned_flags(cls, flags: dict) -> dict:
        """Force a present server-owned flag to False in a user-supplied stored-flags dict.

        ``is_static`` is slug-derived, never user-declarable: the DB always stores it False, and the
        read path re-infers it from the (reserved) slug. When a caller supplies it, hard-code False
        (rather than dropping the key) so the stored row stays explicit and a forged
        ``is_static=true`` can never round-trip. A dict that never had the key (e.g. the artifact
        flag dump) is untouched.
        """
        return {
            key: (False if key in cls.SERVER_OWNED_FLAG_KEYS else value)
            for key, value in flags.items()
        }

    @classmethod
    def _drop_default_server_owned_query_flags(cls, flags: dict) -> dict:
        """For query filters: drop a server-owned flag only when it is False (its default).

        A caller re-posting a workflow's serialized flags carries ``is_static=False``; filtering on
        it would match nothing useful (every stored row is False; staticness is read-time slug
        inference, not a stored fact). An explicit ``is_static=True`` is dropped too for the same
        reason: it does not correspond to any stored value.
        """
        return {
            key: value
            for key, value in flags.items()
            if key not in cls.SERVER_OWNED_FLAG_KEYS
        }

    async def _get_cached_workflow(
        self,
        *,
        project_id: UUID,
        artifact_id: UUID,
        include_archived: Optional[bool] = True,
    ) -> Optional[Workflow]:
        workflow = await get_cache(
            namespace="artifact",
            project_id=str(project_id),
            key=self._artifact_cache_key(artifact_id),
            model=_CachedWorkflow,
        )

        if workflow is None or workflow.cache_project_id != project_id:
            return None

        if include_archived is not True and workflow.deleted_at is not None:
            return None

        return Workflow(**workflow.model_dump(exclude={"cache_project_id", "access"}))

    async def _refresh_workflow_cache(
        self,
        *,
        project_id: UUID,
        workflow: Workflow,
    ) -> None:
        if not workflow.id:
            return

        cache_key = self._artifact_cache_key(workflow.id)

        await invalidate_cache(
            namespace="artifact",
            project_id=str(project_id),
            key=cache_key,
        )
        # Never cache the access policy: a sharing write does not clear this
        # namespace, so a cached policy would go stale. Lists read it in their own
        # statement; direct reads leave it unset.
        await set_cache(
            namespace="artifact",
            project_id=str(project_id),
            key=cache_key,
            value=_CachedWorkflow(
                cache_project_id=project_id, **workflow.model_dump(exclude={"access"})
            ),
            ttl=self.WORKFLOW_ARTIFACT_CACHE_TTL,
        )

    @classmethod
    def _dump_flags(cls, flags: Optional[object]) -> dict:
        if not flags:
            return {}

        if hasattr(flags, "model_dump"):
            return flags.model_dump(
                mode="json",
                exclude_none=True,
                exclude_unset=True,
            )

        if isinstance(flags, dict):
            return {key: value for key, value in flags.items() if value is not None}

        return {}

    @classmethod
    def _dump_stored_flags(cls, flags: Optional[object]) -> dict:
        if not flags:
            return {}

        if hasattr(flags, "model_dump"):
            dumped = flags.model_dump(
                mode="json",
                exclude_none=True,
            )
        elif isinstance(flags, dict):
            dumped = {key: value for key, value in flags.items() if value is not None}
        else:
            return {}

        # is_static is server-owned (slug-derived); never persist a user-supplied value.
        return cls._scrub_server_owned_flags(dumped)

    @classmethod
    def _dump_stored_revision_flags(cls, flags: Optional[object]) -> dict:
        return {
            key: value
            for key, value in cls._dump_stored_flags(flags).items()
            if key not in cls.WORKFLOW_ARTIFACT_FLAG_KEYS
        }

    @classmethod
    def _split_workflow_flag_values(
        cls,
        flags: Optional[object],
    ) -> tuple[dict, dict]:
        flag_values = cls._dump_flags(flags)
        artifact_flag_values = {
            key: value
            for key, value in flag_values.items()
            if key in cls.WORKFLOW_ARTIFACT_FLAG_KEYS
        }
        revision_flag_values = {
            key: value
            for key, value in flag_values.items()
            if key not in cls.WORKFLOW_ARTIFACT_FLAG_KEYS
        }
        return artifact_flag_values, revision_flag_values

    @classmethod
    def _artifact_flags_from_any(
        cls,
        flags: Optional[object],
    ) -> Optional[WorkflowArtifactFlags]:
        artifact_flag_values, _ = cls._split_workflow_flag_values(flags)
        return (
            WorkflowArtifactFlags(**artifact_flag_values)
            if artifact_flag_values
            else None
        )

    @classmethod
    def _artifact_query_flags_from_any(
        cls,
        flags: Optional[object],
    ) -> Optional[WorkflowArtifactQueryFlags]:
        artifact_flag_values, _ = cls._split_workflow_flag_values(flags)
        return (
            WorkflowArtifactQueryFlags(**artifact_flag_values)
            if artifact_flag_values
            else None
        )

    @classmethod
    def _revision_flags_from_any(
        cls,
        flags: Optional[object],
    ) -> Optional[WorkflowRevisionFlags]:
        _, revision_flag_values = cls._split_workflow_flag_values(flags)
        return (
            WorkflowRevisionFlags(**revision_flag_values)
            if revision_flag_values
            else None
        )

    @classmethod
    def _revision_query_flags_from_any(
        cls,
        flags: Optional[object],
    ) -> Optional[WorkflowRevisionQueryFlags]:
        _, revision_flag_values = cls._split_workflow_flag_values(flags)
        return (
            WorkflowRevisionQueryFlags(**revision_flag_values)
            if revision_flag_values
            else None
        )

    @classmethod
    def _merge_workflow_flags(
        cls,
        *,
        artifact_flags: Optional[object],
        revision_flags: Optional[object],
    ) -> Optional[WorkflowRevisionFlags]:
        merged_flag_values = {
            **cls._split_workflow_flag_values(artifact_flags)[0],
            **cls._split_workflow_flag_values(revision_flags)[1],
        }

        return (
            WorkflowRevisionFlags(**merged_flag_values) if merged_flag_values else None
        )

    @classmethod
    def _matches_requested_flags(
        cls,
        *,
        actual_flags: Optional[object],
        requested_flags: Optional[object],
    ) -> bool:
        if not requested_flags:
            return True

        actual_flag_values = cls._dump_flags(actual_flags)
        requested_flag_values = cls._dump_flags(requested_flags)

        return all(
            actual_flag_values.get(flag_name) == expected_value
            for flag_name, expected_value in requested_flag_values.items()
        )

    async def _inject_artifact_flags_into_variant(
        self,
        *,
        project_id: UUID,
        variant: WorkflowVariant,
        include_archived: Optional[bool] = True,
    ) -> WorkflowVariant:
        workflow = await self.fetch_workflow(
            project_id=project_id,
            #
            workflow_ref=Reference(id=variant.workflow_id),
            #
            include_archived=include_archived,
        )

        return variant.model_copy(
            update={
                "flags": WorkflowVariantFlags(
                    **(
                        self._dump_flags(workflow.flags)
                        if workflow and workflow.flags
                        else {}
                    )
                )
                if workflow and workflow.flags
                else None
            }
        )

    async def _normalize_revision_for_read(
        self,
        *,
        project_id: UUID,
        revision: WorkflowRevision,
        include_archived: Optional[bool] = True,
        workflow: Optional[Workflow] = None,
    ) -> WorkflowRevision:
        # A stored revision of a static workflow holds only its editable fields; it reads as
        # the code version with those fields on top.
        merged = self._merge_static_revision(revision)
        if merged is not None:
            return merged

        if revision.data and not revision.data.url and revision.data.uri:
            path = infer_url_from_uri(revision.data.uri)
            if path:
                revision = revision.model_copy(
                    update={
                        "data": revision.data.model_copy(
                            update={"url": env.agenta.services_url.rstrip("/") + path}
                        )
                    }
                )

        # The empty placeholder a variant is seeded with has nothing to merge onto, and
        # merging would give it flags it was never configured with. A first revision that
        # CARRIES content is a configured revision that happens to be version 0, so it
        # reads like any other: without the merge it would lose the artifact-owned flags
        # and drop out of every flag-filtered listing.
        if revision.version == "0" and revision.data is None and revision.flags is None:
            return revision

        # Callers fanning out over many revisions pass the workflow already
        # resolved (deduped by workflow_id) to avoid a fetch per revision.
        if workflow is None:
            workflow = await self.fetch_workflow(
                project_id=project_id,
                #
                workflow_ref=Reference(id=revision.workflow_id),
                #
                include_archived=include_archived,
            )

        merged_flags = self._merge_workflow_flags(
            artifact_flags=workflow.flags if workflow else None,
            revision_flags=revision.flags,
        )

        # is_static is slug-derived, never stored. Re-infer it on read from the (reserved) slug so a
        # consumer recognizes a static revision without slug-sniffing.
        if is_static_workflow_slug(revision.slug):
            merged_flags = (merged_flags or WorkflowRevisionFlags()).model_copy(
                update={"is_static": True}
            )

        update: Dict[str, Any] = {"flags": merged_flags}
        # A revision stored before drives were configurable reads with its drive keys,
        # so the agent service and the visibility change see the drive it already uses.
        if (
            self._mount_lookup is not None
            and merged_flags is not None
            and merged_flags.is_agent
            and revision.data is not None
        ):
            update["data"] = await self.fill_agent_revision_drives(
                project_id=project_id,
                artifact_id=revision.workflow_id,
                data=revision.data,
            )
        return revision.model_copy(update=update)

    @staticmethod
    def _validate_execution_reference_families(
        *,
        request: WorkflowServiceRequest,
    ) -> tuple[
        Optional[str], Optional[Reference], Optional[Reference], Optional[Reference]
    ]:
        """Returns the caller's family name and its (artifact, variant, revision) refs.

        The family name matters to the caller because the resolved references are written
        back under it: re-keying an `application_variant` request's result as `workflow`
        would make the request carry two families, which this very check rejects.
        """
        refs = request.references or {}

        families = {
            "workflow": (
                refs.get("workflow"),
                refs.get("workflow_variant"),
                refs.get("workflow_revision"),
            ),
            "application": (
                refs.get("application"),
                refs.get("application_variant"),
                refs.get("application_revision"),
            ),
            "evaluator": (
                refs.get("evaluator"),
                refs.get("evaluator_variant"),
                refs.get("evaluator_revision"),
            ),
        }

        populated = [
            (name, artifact_ref, variant_ref, revision_ref)
            for name, (artifact_ref, variant_ref, revision_ref) in families.items()
            if any(ref is not None for ref in (artifact_ref, variant_ref, revision_ref))
        ]

        if len(populated) > 1:
            names = ", ".join(name for name, *_ in populated)
            error = ValueError(
                "Workflow execution accepts exactly one of the workflow, "
                f"application, or evaluator reference families. Received: {names}."
            )
            error.status_code = 400  # type: ignore[attr-defined]
            raise error

        if not populated:
            return None, None, None, None

        family, artifact_ref, variant_ref, revision_ref = populated[0]
        return family, artifact_ref, variant_ref, revision_ref

    @staticmethod
    def _get_revision_data(
        *,
        request: WorkflowServiceRequest,
    ) -> Optional[WorkflowRevisionData]:
        revision = request.data.revision if request.data else None
        if not revision:
            return None

        revision_data = revision.get("data") if "data" in revision else revision
        if not revision_data:
            return None

        return WorkflowRevisionData(**revision_data)

    @staticmethod
    def _get_service_url(
        *,
        revision_data: Optional[WorkflowRevisionData],
    ) -> Optional[str]:
        if revision_data is None:
            return None

        url = revision_data.url

        if not url and revision_data.uri:
            path = infer_url_from_uri(revision_data.uri)
            if path:
                url = env.agenta.services_url.rstrip("/") + path

        if not url:
            return None

        return parse_url(url).rstrip("/")

    @staticmethod
    def _is_platform_service_url(url: Optional[str]) -> bool:
        """Whether ``url`` is under the operator's own ``AGENTA_SERVICES_URL``.

        A revision's ``url`` is tenant data. Only a URL under the configured services base
        may receive the ``secret-resolve`` grant or skip the egress check; every other URL is
        a tenant-registered destination. The comparison is structural (scheme, host, port,
        path prefix) so userinfo, a look-alike host, or dot segments cannot pass as the
        platform.
        """
        if not url:
            return False

        base = _parse_service_url(env.agenta.services_url)
        target = _parse_service_url(url)

        if target.username is not None or target.password is not None:
            return False

        if (target.scheme or "").lower() != (base.scheme or "").lower():
            return False

        if (target.hostname or "").lower() != (base.hostname or "").lower():
            return False

        if _effective_port(target) != _effective_port(base):
            return False

        segments = target.path.split("/")
        if any(part in (".", "..") for part in segments):
            return False
        if "%2e" in target.path.lower() or "%2f" in target.path.lower():
            return False

        base_path = base.path.rstrip("/")
        return target.path == base_path or target.path.startswith(base_path + "/")

    @staticmethod
    def _service_grants(service_url: Optional[str]) -> Optional[List[str]]:
        """The grants a credential sent to ``service_url`` may carry."""
        if WorkflowsService._is_platform_service_url(service_url):
            return [SECRET_RESOLVE_GRANT]
        return None

    @staticmethod
    def _service_audience(service_url: Optional[str]) -> Optional[str]:
        """The audience confining a credential sent to ``service_url``."""
        if WorkflowsService._is_platform_service_url(service_url):
            return None
        return SERVICE_CALLBACK_TOKEN_AUDIENCE

    @staticmethod
    async def _open_service(
        *,
        url: str,
        headers: dict,
        timeout: float | httpx.Timeout,
        project_id: Optional[UUID] = None,
    ) -> tuple[httpx.AsyncClient, str, dict | httpx.Headers]:
        """Resolve how one service call is made: ``(client, url, headers)``.

        A URL under ``AGENTA_SERVICES_URL`` is the operator's own service and is dialled at
        the internal services address when one is set. Any other URL came from tenant data,
        so it goes through the gateway egress boundary. Raises :class:`EgressRefusedError`.
        """
        if WorkflowsService._is_platform_service_url(url):
            try:
                target_url, mounts = service_dial_url(url), service_dial_mounts()
            except (ValueError, httpx.InvalidURL):
                reason = "the service URL is not valid"
                log.warning(
                    "[services] A workflow service URL was refused",
                    reason=reason,
                    project_id=str(project_id) if project_id else None,
                )
                # The parser's own text can quote the URL.
                raise EgressRefusedError(url=url, detail=reason) from None
            client = httpx.AsyncClient(
                timeout=timeout,
                follow_redirects=False,
                cookies=no_cookie_jar(),
                mounts=mounts,
            )
            return client, target_url, headers

        target = await open_egress(url, above_caller=headers)

        return egress_client(timeout=timeout), target.url, target.headers

    @staticmethod
    def _log_connect_failure(
        *,
        url: str,
        target_url: str,
        error: Exception,
    ) -> None:
        """Log `error` when it is a failed connection to the platform's own services
        container. For a tenant URL the advice would be wrong and the host is tenant data,
        so nothing is logged."""
        if not isinstance(error, (httpx.ConnectError, httpx.ConnectTimeout)):
            return
        if WorkflowsService._is_platform_service_url(url):
            log_services_unreachable(httpx.URL(target_url), error)

    @staticmethod
    async def _post_service_json(
        *,
        url: str,
        credentials: str,
        payload: dict,
        timeout: float = 60.0,
        project_id: Optional[UUID] = None,
    ) -> tuple[httpx.Response, Optional[dict]]:
        headers = inject(
            {
                "Authorization": credentials,
                "Content-Type": "application/json",
                "Accept": "application/json",
            }
        )

        (
            service_client,
            target_url,
            target_headers,
        ) = await WorkflowsService._open_service(
            url=url, headers=headers, timeout=timeout, project_id=project_id
        )

        # Redirects are never followed: a 3xx would re-point a credentialed request at a
        # host nothing checked.
        async with service_client as client:
            try:
                response = await client.post(
                    target_url,
                    json=payload,
                    headers=target_headers,
                )
            except httpx.RequestError as error:
                WorkflowsService._log_connect_failure(
                    url=url, target_url=target_url, error=error
                )
                raise

        body = None

        try:
            parsed = response.json()
            if isinstance(parsed, dict):
                body = parsed
        except Exception:
            body = None

        return response, body

    @staticmethod
    async def _stream_service_started(
        *,
        url: str,
        credentials: str,
        payload: dict,
        run_id: str,
        strict_first_record: bool = False,
        project_id: Optional[UUID] = None,
    ) -> WorkflowServiceDetachedResponse:
        """Stream the service ``/invoke`` and return on the FIRST record (the started handshake).

        The deployed workflow service emits one NDJSON record the moment each is built; the first
        one means the run is accepted and owned (the alive-held handshake). We return then and
        close the connection — the runner owns the run (alive watchdog) and persists independently
        (producer-driven ingest), so draining to completion is unnecessary. The read timeout is
        generous (sandbox cold-start can take seconds); we are NOT awaiting the whole run, so it
        is not the batch 60s-whole-run budget.

        ``strict_first_record`` (a durable control command) surfaces an explicit failure frame
        instead of reporting it as a start. It does NOT require a particular record shape: see
        ``_detached_start_failure`` for why the two producers on this stream disagree about the
        vocabulary, and why anything unrecognised is a start.
        """
        headers = inject(
            {
                "Authorization": credentials,
                "Content-Type": "application/json",
                "Accept": "application/x-ndjson",
            }
        )

        # connect/write/pool bounded; read=None so we can wait for the first frame across a
        # cold-start without ever budgeting the whole run.
        timeout = httpx.Timeout(connect=30.0, read=None, write=30.0, pool=30.0)

        try:
            (
                service_client,
                target_url,
                target_headers,
            ) = await WorkflowsService._open_service(
                url=url, headers=headers, timeout=timeout, project_id=project_id
            )
        except EgressRefusedError as error:
            # Refused before any request left, so the start provably never reached the
            # service: a caller holding a dispatch claim may release it.
            raise WorkflowDetachedStartNeverSent(
                f"Workflow service URL was refused: {error.relay_detail}"
            ) from error

        try:
            # Redirects are never followed: a 3xx would re-point a credentialed request at
            # a host nothing checked.
            async with service_client as client:
                async with client.stream(
                    "POST",
                    target_url,
                    json=payload,
                    headers=target_headers,
                ) as response:
                    if response.status_code < 200 or response.status_code >= 300:
                        raw = await response.aread()
                        message = (
                            f"Workflow service returned HTTP {response.status_code} on detached start: "
                            f"{raw[:500]!r}"
                        )
                        # A status that only an intermediary, or the service's own front door, can
                        # produce. The run was not accepted, so a one-shot caller may start over.
                        if detached_start_never_sent(response):
                            if WorkflowsService._is_platform_service_url(url):
                                raise WorkflowDetachedStartNeverSent(message)
                            raise WorkflowDetachedStartUnavailable(message)
                        if answered_by_service(response):
                            status = service_failure_status(raw)
                            raise WorkflowDetachedStartRejected(
                                message,
                                failure_code=status.get("failure_code"),
                                failure_details=status.get("details"),
                            )
                        raise WorkflowDetachedStartFailed(message)

                    trace_id = response.headers.get("x-ag-trace-id")
                    span_id = response.headers.get("x-ag-span-id")

                    async for line in response.aiter_lines():
                        line = line.strip()
                        if not line:
                            continue
                        # First meaningful record = started/accepted. Return WITHOUT draining;
                        # exiting the context closes the connection (run keeps going on the runner).
                        try:
                            record = json.loads(line)
                        except json.JSONDecodeError as error:
                            if strict_first_record:
                                raise WorkflowDetachedStartFailed(
                                    "Workflow service emitted malformed NDJSON before detached start."
                                ) from error
                            record = None
                        if strict_first_record and not isinstance(record, dict):
                            raise WorkflowDetachedStartFailed(
                                "Workflow service emitted a non-object record before detached start."
                            )
                        if strict_first_record and isinstance(record, dict):
                            failure = WorkflowsService._detached_start_failure(record)
                            if failure is not None:
                                raise WorkflowDetachedStartRejected(
                                    f"Workflow service rejected detached start: {failure}"
                                )
                        record_run_id = (
                            record.get("run_id") if isinstance(record, dict) else None
                        )
                        return WorkflowServiceDetachedResponse(
                            run_id=record_run_id or run_id,
                            accepted=True,
                            trace_id=trace_id,
                            span_id=span_id,
                        )

        # A transport failure on the request we addressed: nothing was delivered, so a one-shot
        # caller may start over. On a redirect hop it proves nothing, and `transport_never_sent`
        # is what tells the two apart.
        except (httpx.RequestError, httpx.InvalidURL) as error:
            WorkflowsService._log_connect_failure(
                url=url, target_url=target_url, error=error
            )
            if transport_never_sent(error, url=target_url):
                raise WorkflowDetachedStartNeverSent(
                    f"Workflow service was never reached on detached start: {error!r}"
                ) from error
            raise

        # The stream closed before any record arrived: the run never started.
        raise WorkflowDetachedStartFailed(
            "Workflow service closed the stream before emitting a started record."
        )

    @staticmethod
    def _detached_start_failure(record: dict) -> Optional[str]:
        """Read an explicit failure out of the FIRST record, in either wire vocabulary.

        Two producers can answer this stream and they do not share a vocabulary.

        * The deployed workflow SERVICE is the ordinary case. It streams agenta event frames,
          ``{"type": ..., "data": {...}}``, and its failure frame is ``{"type": "error"}``. There
          is no ``kind`` anywhere on that wire.
        * The agent RUNNER's own NDJSON, ``{"kind": "event"|"result"}``, reaches this parser only
          where a deployment forwards the runner stream verbatim. Its failure is a terminal
          ``{"kind": "result", "result": {"ok": false}}``.

        Everything else is the started handshake. Rejecting an unrecognised record instead is what
        made EVERY durable continuation report `unreachable` while the runner was in fact already
        running the turn: the service's first frame carries ``type``, never ``kind``.

        A runner that refuses a continuation outright never reaches here at all. The SDK turns its
        ``ok: false`` result into an exception inside the already-committed ASGI response, so the
        service closes the stream having written nothing, and the caller raises the
        "closed the stream" failure above.
        """
        if record.get("kind") == "result":
            result = record.get("result")
            if isinstance(result, dict) and result.get("ok") is True:
                return None
            detail = (
                result.get("error")
                if isinstance(result, dict)
                else "malformed result record"
            )
            return str(detail or "the runner rejected the run")

        if record.get("type") == "error":
            data = record.get("data")
            message = data.get("message") if isinstance(data, dict) else None
            code = data.get("code") if isinstance(data, dict) else None
            detail = str(message or "the service reported an error")
            return f"{detail} ({code})" if code else detail

        return None

    @staticmethod
    def _coerce_invoke_response(
        *,
        response: httpx.Response,
        body: Optional[dict],
    ) -> WorkflowServiceBatchResponse:
        payload = dict(body or {})

        if response.headers.get("x-ag-trace-id") and "trace_id" not in payload:
            payload["trace_id"] = response.headers["x-ag-trace-id"]

        if response.headers.get("x-ag-span-id") and "span_id" not in payload:
            payload["span_id"] = response.headers["x-ag-span-id"]

        if "status" not in payload or not isinstance(payload["status"], dict):
            payload["status"] = {}

        payload["status"].setdefault("code", response.status_code)

        if response.status_code < 200 or response.status_code >= 300:
            payload["status"].setdefault(
                "type",
                "https://agenta.ai/docs/errors#v1:api:workflow-service-invoke-error",
            )
            payload["status"].setdefault(
                "message",
                response.text or "Workflow service invocation failed.",
            )

        return WorkflowServiceBatchResponse.model_validate(payload)

    async def resolve_request_target(
        self,
        *,
        project_id: UUID,
        request: WorkflowServiceRequest,
    ) -> Optional[ResolvedTarget]:
        """Resolve the request's references to one revision, once, and leave the
        revision on the request, so the invoke runs the target that was checked.
        `None` when nothing resolves. `archived` is true when the target's artifact is
        archived (the artifact read is cached)."""

        revision = await self._ensure_request_revision(
            project_id=project_id, request=request
        )
        if revision is None or revision.artifact_id is None or revision.id is None:
            return None
        # A static revision has a synthetic artifact with no row: it is never archived.
        slug = getattr(revision, "slug", None)
        flags = getattr(revision, "flags", None)
        if (slug and is_static_workflow_slug(slug)) or getattr(
            flags, "is_static", False
        ):
            # A stored change to its editable fields has an author in the project.
            author = getattr(revision, "author", None)
            return ResolvedTarget(
                artifact_id=revision.artifact_id,
                revision_id=revision.id,
                author=author,
                is_static=author is None,
            )
        workflow = await self.fetch_workflow(
            project_id=project_id,
            workflow_ref=Reference(id=revision.artifact_id),
        )
        return ResolvedTarget(
            artifact_id=revision.artifact_id,
            revision_id=revision.id,
            archived=workflow is None or workflow.deleted_at is not None,
            author=revision.author,
        )

    async def is_agent_artifact(
        self,
        *,
        project_id: UUID,
        artifact_id: UUID,
    ) -> bool:
        """True when the artifact exists in the project and is an agent (one of its
        revisions carries `flags.is_agent`). A prompt or an evaluator is no agent: it
        has no sharing. One read, never cached."""

        return await self.workflows_dao.is_agent_artifact(
            project_id=project_id, artifact_id=artifact_id
        )

    async def listed_agent_drives(
        self,
        *,
        project_id: UUID,
        artifact_id: UUID,
        read_scope: AgentReadScope,
    ) -> Tuple[List[Any], List[Any]]:
        """The drives (mounts) that the latest revision of every variant of the agent
        lists, read with the drive keys filled, and the home drives among them. A slug
        that names no drive is skipped."""

        lookup = self._require_mount_lookup()
        variants = await self.query_workflow_variants(
            project_id=project_id,
            read_scope=read_scope,
            workflow_refs=[Reference(id=artifact_id)],
        )
        slugs: Dict[str, bool] = {}
        for variant in variants:
            revision = await self.fetch_workflow_revision(
                project_id=project_id,
                workflow_variant_ref=Reference(id=variant.id),
            )
            agent = _agent_config(revision.data) if revision is not None else None
            entries = agent.get("drives") if agent is not None else None
            if not isinstance(entries, list):
                continue
            home = agent.get("home_drive")
            for entry in entries:
                slug = entry.get("slug") if isinstance(entry, dict) else None
                if isinstance(slug, str) and slug:
                    slugs[slug] = slugs.get(slug, False) or slug == home
        drives, homes = [], []
        for slug, is_home in slugs.items():
            mount = await lookup.fetch_mount_by_slug(project_id=project_id, slug=slug)
            if mount is None:
                continue
            drives.append(mount)
            if is_home:
                homes.append(mount)
        return drives, homes

    async def fetch_drives_used_by(
        self,
        *,
        project_id: UUID,
        slugs: List[str],
        read_scope: AgentReadScope,
    ) -> Dict[str, List[UUID]]:
        """The ids of the agents in `read_scope` that use each drive, by slug. One read,
        never cached."""

        return await self.workflows_dao.fetch_drives_used_by(
            project_id=project_id,
            slugs=slugs,
            read_scope=read_scope,
        )

    async def fetch_agents_using_drives(
        self,
        *,
        project_id: UUID,
        artifact_id: UUID,
        slugs: List[str],
        read_scope: AgentReadScope,
    ) -> List[str]:
        """The names of the other agents in `read_scope` that use one of the drives:
        the latest revision of one of their variants lists it, or it is their own drive
        and they state no `drives`. One read, never cached."""

        return await self.workflows_dao.fetch_agents_using_drives(
            project_id=project_id,
            artifact_id=artifact_id,
            slugs=slugs,
            read_scope=read_scope,
        )

    async def has_other_agents_using_drives(
        self,
        *,
        project_id: UUID,
        artifact_id: UUID,
        slugs: List[str],
    ) -> bool:
        """True when any other agent of the project uses one of the drives, also a
        private agent the caller cannot see. One read, never cached."""

        return await self.workflows_dao.has_other_agents_using_drives(
            project_id=project_id,
            artifact_id=artifact_id,
            slugs=slugs,
        )

    async def has_revision_with_drives(
        self,
        *,
        project_id: UUID,
        artifact_id: UUID,
    ) -> bool:
        """True when a stored revision of the agent states `drives`, or the catalog
        configuration of a static agent does: the legacy sign route then refuses. One
        read, never cached; none for a static agent."""

        if self.static_catalog is not None and self.static_catalog.is_static_id(
            artifact_id
        ):
            revision = self.static_catalog.retrieve_revision(id=artifact_id)
            agent = _agent_config(revision.data) if revision is not None else None
            return agent is not None and isinstance(agent.get("drives"), list)
        return await self.workflows_dao.has_revision_with_drives(
            project_id=project_id, artifact_id=artifact_id
        )

    async def resolve_run_agent_id(
        self,
        *,
        project_id: UUID,
        envelope: RunEnvelope,
        references: Any,
        resolved_revision: Optional[WorkflowRevision] = None,
        admitted_agent_id: Optional[UUID] = None,
        session_id: Optional[str] = None,
    ) -> Optional[UUID]:
        """The `run_agent_id` claim of a run credential: the agent the API resolved
        itself (the revision it resolved, else the agent `RunAdmission.admit_request`
        resolved for this request, else the agent `references` name, resolved in this
        project) and that the run's principal may run. None for a run with no stored
        agent (an inline configuration), a reference that resolves to nothing, or an
        agent the principal may not run. Never a raw id from the caller. For a static
        catalog agent, creates its own drive first (`ensure_static_agent_drive`)."""

        if resolved_revision is not None:
            artifact_id = resolved_revision.workflow_id
        elif admitted_agent_id is not None:
            artifact_id = admitted_agent_id
        else:
            elements = [
                SessionReference.model_validate(
                    {
                        **(
                            value.model_dump()
                            if hasattr(value, "model_dump")
                            else dict(value or {})
                        ),
                        "key": key,
                    }
                )
                for key, value in (
                    references.items() if isinstance(references, dict) else ()
                )
                if key in AGENT_REFERENCE_KEYS
            ]
            try:
                artifact_id = await self.resolve_agent_artifact_id(
                    project_id=project_id, references=elements
                )
            except AgentReferenceUnresolved:
                return None
        if artifact_id is None:
            return None
        decision = await get_access_service().decide(
            authority=envelope.authority,
            principal=envelope.authority.principal,
            action=Permission.RUN_WORKFLOWS,
            resource=ResourceRef(kind=ResourceKind.AGENT, id=str(artifact_id)),
            # The same context as the run's admission in `session_id`.
            context=await agent_check_context(envelope=envelope, session_id=session_id),
        )
        if not decision.allowed:
            return None
        return artifact_id

    async def resolve_agent_artifact_id(
        self,
        *,
        project_id: UUID,
        references: Optional[List[SessionReference]],
    ) -> Optional[UUID]:
        """The artifact id of the agent `references` name: the most specific key of
        `AGENT_REFERENCE_KEYS` (revision, then variant, then artifact, in the
        `workflow` and `application` families; `environment` last, resolved to its
        current revision), by id or slug. One indexed read for a workflow or
        application key, no read scope, never cached (an archived or deleted target
        is denied at once).

        `None` only when no key of `AGENT_REFERENCE_KEYS` is present (a draft run).
        Raises `AgentReferenceUnresolved` when such a key is present and nothing
        resolves (unknown, deleted, archived, or in another project)."""

        by_key: Dict[str, SessionReference] = {}
        for reference in references or []:
            if reference.key in AGENT_REFERENCE_KEYS and reference.key not in by_key:
                by_key[reference.key] = reference
        if not by_key:
            return None

        specific = self._most_specific_agent_reference(by_key)
        if specific is not None:
            level, reference = specific
            static_id = await self._static_artifact_id(
                project_id=project_id, level=level, reference=reference
            )
            if static_id is not None:
                return static_id
            return await self._fetch_agent_artifact_id(
                project_id=project_id, level=level, reference=reference
            )

        environment = by_key["environment"]
        if not (environment.id or environment.slug):
            raise AgentReferenceUnresolved()
        return await self._resolve_environment_agent(
            project_id=project_id,
            environment=Reference(id=environment.id, slug=environment.slug),
        )

    @staticmethod
    def _most_specific_agent_reference(
        by_key: Mapping[str, Any],
    ) -> Optional[Tuple[str, Reference]]:
        """The most specific present key of `_AGENT_REFERENCE_ORDER` in `by_key`, with
        its level. `None` when no such key is present. Raises
        `AgentReferenceUnresolved` when that key has neither id nor slug: a less
        specific key never stands in for it."""

        for key, level in _AGENT_REFERENCE_ORDER:
            reference = by_key.get(key)
            if reference is None:
                continue
            if not (reference.id or reference.slug):
                raise AgentReferenceUnresolved()
            return level, Reference(id=reference.id, slug=reference.slug)
        return None

    async def _fetch_agent_artifact_id(
        self,
        *,
        project_id: UUID,
        level: str,
        reference: Reference,
    ) -> UUID:
        artifact_id = await self.workflows_dao.fetch_agent_artifact_id(
            project_id=project_id,
            level=level,
            reference=reference,
        )
        if artifact_id is None:
            raise AgentReferenceUnresolved()
        return artifact_id

    async def _static_artifact_id(
        self,
        *,
        project_id: UUID,
        level: str,
        reference: Reference,
    ) -> Optional[UUID]:
        """The fixed artifact id of the static (code-defined) workflow `reference` names
        at `level`, by the same rules as every other static read
        (`_resolve_static_revision`). None for a reference that is not static."""

        ref = Reference(id=reference.id, slug=reference.slug)
        is_static, revision = await self._resolve_static_revision(
            project_id=project_id,
            workflow_ref=ref if level == "artifact" else None,
            workflow_variant_ref=ref if level == "variant" else None,
            workflow_revision_ref=ref if level == "revision" else None,
        )
        if not is_static:
            return None
        if revision is None:
            raise AgentReferenceUnresolved()
        return revision.workflow_id

    def _static_code_revision(
        self, *refs: Optional[Reference]
    ) -> Optional[WorkflowRevision]:
        """The code version of the static workflow the first static ref names, by
        reserved slug, else by catalogue id. A slug wins over an id, because the id of
        a stored revision is not in the catalogue."""
        for ref in refs:
            if ref is not None and self.static_catalog.is_static_slug(ref.slug):
                return self.static_catalog.retrieve_revision(slug=ref.slug)
        for ref in refs:
            if ref is not None and self.static_catalog.is_static_id(ref.id):
                return self.static_catalog.retrieve_revision(id=ref.id)
        return None

    async def _merged_static_revision_by_id(
        self,
        *,
        project_id: UUID,
        code: WorkflowRevision,
        revision_id: UUID,
    ) -> Optional[WorkflowRevision]:
        """The project's stored revision `revision_id` of the static workflow `code`,
        merged onto the code version. None when the project has no such revision, or the
        revision belongs to another workflow."""
        if not self.static_editable_paths(code.workflow_id):
            return None
        stored = await self.workflows_dao.fetch_revision(
            project_id=project_id,
            revision_ref=Reference(id=revision_id),
        )
        if stored is None or stored.artifact_id != code.workflow_id:
            return None
        return self._merge_static_revision(
            WorkflowRevision(**stored.model_dump(mode="json"))
        )

    async def _project_static_revision(
        self,
        *,
        project_id: UUID,
        code: WorkflowRevision,
        workflow_ref: Optional[Reference],
        workflow_variant_ref: Optional[Reference],
        workflow_revision_ref: Optional[Reference],
    ) -> Optional[WorkflowRevision]:
        """Resolve a reference to a static workflow with editable fields in one project.

        Its versions are the project's commits, as for any agent: a stored revision id
        or a commit version reads that commit, and no revision id and no version reads
        the latest. A catalogue version such as "v1" names no commit. Every read is the
        code version with the commit's editable fields on top.
        The catalogue revision id reads the latest, so a reference taken before the
        project's first commit still resolves. With no commit the code version answers.
        """
        for ref, fixed_id in (
            (workflow_ref, code.workflow_id),
            (workflow_variant_ref, code.workflow_variant_id),
            (workflow_revision_ref, None),
        ):
            if ref is None:
                continue
            if fixed_id is not None and ref.id is not None and ref.id != fixed_id:
                return None
            if ref.slug is not None and ref.slug != code.slug:
                return None

        revision_id = workflow_revision_ref.id if workflow_revision_ref else None
        if revision_id is not None and revision_id != code.id:
            revision = await self._merged_static_revision_by_id(
                project_id=project_id, code=code, revision_id=revision_id
            )
            # As for any revision: an id with a version that disagrees is refused.
            validate_retrieve_refs_consistent(
                artifact_ref=None,
                variant_ref=None,
                revision_ref=Reference(version=workflow_revision_ref.version),
                resolved_revision_ref=(
                    Reference(version=revision.version) if revision else None
                ),
                entity_type="workflow",
            )
            return revision

        version = next(
            (
                ref.version
                for ref in (workflow_revision_ref, workflow_variant_ref, workflow_ref)
                if ref is not None and ref.version is not None
            ),
            None,
        )
        if revision_id is not None:
            version = None
        stored = await self.workflows_dao.fetch_revision(
            project_id=project_id,
            variant_ref=Reference(id=code.workflow_variant_id),
            revision_ref=(
                Reference(version=str(version)) if version is not None else None
            ),
            include_archived=False,
        )
        if stored is not None:
            return self._merge_static_revision(
                WorkflowRevision(**stored.model_dump(mode="json"))
            )
        # No commit: the code version is the latest. A version names a commit only.
        return code if version is None else None

    async def _resolve_environment_agent(
        self,
        *,
        project_id: UUID,
        environment: Reference,
    ) -> UUID:
        """An environment reference with no workflow key: the one agent the current
        revision of the (not archived) environment deploys. Each deployed entry
        resolves by its most specific reference (revision, then variant, then
        artifact), which must exist in this project, not be deleted or archived, and
        belong to the entry's artifact. Zero or several deployed agents, or any
        mismatch, are unresolved (fail closed)."""

        if self.environments_service is None:
            raise AgentReferenceUnresolved()
        environment_revision = (
            await self.environments_service.fetch_environment_revision(
                project_id=project_id,
                environment_ref=environment,
                include_archived=False,
            )
        )
        deployed = (
            environment_revision.data.references
            if environment_revision and environment_revision.data
            else None
        ) or {}
        entries = [
            entry
            for entry in deployed.values()
            if isinstance(entry, dict)
            and any(key in entry for key, _ in _AGENT_REFERENCE_ORDER)
        ]
        # Several deployed artifacts cannot name the run's agent: fail before any read.
        named = {
            (ref.id, None if ref.id else ref.slug)
            for entry in entries
            for ref in [entry.get("workflow") or entry.get("application")]
            if ref is not None
        }
        if not entries or len(named) > 1:
            raise AgentReferenceUnresolved()

        artifact_ids = set()
        for entry in entries:
            level, reference = self._most_specific_agent_reference(entry)
            artifact_id = await self._fetch_agent_artifact_id(
                project_id=project_id, level=level, reference=reference
            )
            if level != "artifact":
                artifact_ref = entry.get("workflow") or entry.get("application")
                if artifact_ref is not None and artifact_ref.id:
                    if artifact_ref.id != artifact_id:
                        raise AgentReferenceUnresolved()
                elif artifact_ref is not None and artifact_ref.slug:
                    if artifact_id != await self._fetch_agent_artifact_id(
                        project_id=project_id,
                        level="artifact",
                        reference=Reference(slug=artifact_ref.slug),
                    ):
                        raise AgentReferenceUnresolved()
            artifact_ids.add(artifact_id)

        if len(artifact_ids) != 1:
            raise AgentReferenceUnresolved()
        return artifact_ids.pop()

    async def fetch_request_revision(
        self,
        *,
        project_id: UUID,
        request: WorkflowServiceRequest,
    ) -> Optional[WorkflowRevision]:
        """The revision a request's references and selector resolve to, or None."""
        return await self._ensure_request_revision(
            project_id=project_id, request=request
        )

    async def _ensure_request_revision(
        self,
        *,
        project_id: UUID,
        request: WorkflowServiceRequest,
    ) -> Optional[WorkflowRevision]:
        """Embed the resolved revision in the request. A request that already carries
        one is not resolved again. Returns the revision it resolved, else `None`."""

        if request.data and request.data.revision:
            return None

        if not request.references:
            return None

        refs = request.references
        (
            family,
            workflow_ref,
            workflow_variant_ref,
            workflow_revision_ref,
        ) = self._validate_execution_reference_families(request=request)
        workflow_revision = None
        retrieval_info: Optional[RetrievalInfo] = None
        selector_key = (
            request.selector.get("key")
            if isinstance(request.selector, dict)
            else getattr(request.selector, "key", None)
        )

        if "environment" in refs:
            key = selector_key or (
                f"{workflow_ref.slug}.revision"
                if workflow_ref and workflow_ref.slug
                else None
            )
            (
                workflow_revision,
                _,
                retrieval_info,
            ) = await self.retrieve_workflow_revision(
                project_id=project_id,
                environment_ref=refs["environment"],
                key=key,
            )

        elif workflow_revision_ref or workflow_variant_ref or workflow_ref:
            (
                workflow_revision,
                _,
                retrieval_info,
            ) = await self.retrieve_workflow_revision(
                project_id=project_id,
                workflow_ref=workflow_ref,
                workflow_variant_ref=workflow_variant_ref,
                workflow_revision_ref=workflow_revision_ref,
            )

        if workflow_revision and workflow_revision.data:
            _embed_server_revision(
                request=request,
                revision=workflow_revision,
                content={"data": workflow_revision.data.model_dump(mode="json")},
            )

        self._write_back_resolved_references(
            request=request,
            family=family or "workflow",
            retrieval_info=retrieval_info,
        )

        return workflow_revision

    @staticmethod
    def _write_back_resolved_references(
        *,
        request: WorkflowServiceRequest,
        family: str,
        retrieval_info: Optional[RetrievalInfo],
    ) -> None:
        """Put the references this resolution actually used back onto the request.

        Embedding the revision in `request.data.revision` above is what suppresses the
        SDK's reference hydration, and that hydration is the only step that adds the
        sibling artifact and revision references. Without this write-back a caller who
        sent one variant reference (`test_run` does exactly that) produces a turn stored
        with that single reference, and a session the UI has no artifact id to open.

        Only the caller's own family is written. A key the caller left empty is added
        outright; a key they did supply is ENRICHED, never replaced — the caller's own
        values always win, and the resolution only fills the fields they omitted. That
        matters because a caller who sends a bare variant id (`test_run` again) would
        otherwise store a variant element with no slug, while the SDK-hydration path
        stores one with a slug: the same session described two ways depending on which
        producer wrote it.
        """
        if not retrieval_info or not retrieval_info.references:
            return

        targets = {
            "workflow": family,
            "workflow_variant": f"{family}_variant",
            "workflow_revision": f"{family}_revision",
        }
        references = dict(request.references or {})
        for key, reference in retrieval_info.references.items():
            target = targets.get(key)
            if target is None:
                continue
            existing = references.get(target)
            references[target] = (
                reference
                if existing is None
                else WorkflowsService._enrich_reference(
                    existing=existing,
                    resolved=reference,
                )
            )

        request.references = references

    @staticmethod
    def _enrich_reference(*, existing, resolved: Reference):
        """Fill the fields the caller omitted; keep every field they set.

        Refuses to merge when the two disagree on an identity the caller pinned — the id
        or the slug — because either mismatch means they name different entities, and the
        merge would produce one reference carrying the caller's id with another entity's
        slug, or vice versa.
        """
        current = (
            {key: value for key, value in existing.items() if value is not None}
            if isinstance(existing, dict)
            else existing.model_dump(exclude_none=True)
        )

        for field in ("id", "slug"):
            mine, theirs = current.get(field), getattr(resolved, field)
            if mine is not None and theirs is not None and str(mine) != str(theirs):
                return existing

        merged = resolved.model_dump(exclude_none=True)
        merged.update(current)
        return Reference(**merged)

    # workflows ----------------------------------------------------------------

    async def create_workflow(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_create: WorkflowCreate,
        #
        workflow_id: Optional[UUID] = None,
        #
        platform_meta: bool = False,
        #
        access: Optional[AccessPolicy] = None,
    ) -> Optional[Workflow]:
        """`access` is the policy the ownership rule gave the request. A declared
        agent (`flags.is_agent`) with an owner gets its `agent_access` row in the
        artifact's own transaction; anything else gets no row (project-visible,
        ownerless). `Workflow.access` is the applied policy."""
        self._reject_static_slug(workflow_create.slug)

        artifact_flags = self._artifact_flags_from_any(workflow_create.flags)
        artifact_create = ArtifactCreate(
            **workflow_create.model_dump(
                mode="json",
                exclude_none=True,
                exclude={"flags", "visibility"},
            ),
            flags=self._dump_stored_flags(artifact_flags) or None,
        )

        is_agent = bool(workflow_create.flags and workflow_create.flags.is_agent)
        owned = access is not None and access.owner_user_id is not None
        # A person who asks for a private agent when creating the artifact gets it, also
        # before its first agent revision marks it as one (QA D4): the row is written now,
        # and that first commit keeps it. Evaluators and snippets are never agents.
        flags = workflow_create.flags
        asked_private = (
            workflow_create.visibility == Visibility.PRIVATE
            and access is not None
            and access.visibility == Visibility.PRIVATE
            and not (flags and (flags.is_evaluator or flags.is_snippet))
        )
        if (is_agent or asked_private) and owned:
            artifact = await self.workflows_dao.create_agent_artifact(
                project_id=project_id,
                user_id=user_id,
                #
                artifact_create=artifact_create,
                access=access,
                #
                artifact_id=workflow_id,
                #
                platform_meta=platform_meta,
            )
            applied = access
        else:
            artifact = await self.workflows_dao.create_artifact(
                project_id=project_id,
                user_id=user_id,
                #
                artifact_create=artifact_create,
                #
                artifact_id=workflow_id,
                #
                platform_meta=platform_meta,
            )
            applied = OWNERLESS_PROJECT_POLICY

        if not artifact:
            return None

        workflow = Workflow(**artifact.model_dump(mode="json"))

        await self._refresh_workflow_cache(
            project_id=project_id,
            workflow=workflow,
        )

        if applied.owner_user_id is not None:
            # A decision made before the create (an id known in advance) can have
            # cached "no row" for this artifact.
            await invalidate_sharing_caches(
                project_id=project_id, artifact_ids=[workflow.id]
            )

        return workflow.model_copy(update={"access": applied})

    async def fetch_workflow(
        self,
        *,
        project_id: UUID,
        #
        workflow_ref: Reference,
        #
        include_archived: Optional[bool] = True,
    ) -> Optional[Workflow]:
        if workflow_ref.id:
            workflow = await self._get_cached_workflow(
                project_id=project_id,
                artifact_id=workflow_ref.id,
                include_archived=include_archived,
            )

            if workflow is not None:
                return workflow

        artifact = await self.workflows_dao.fetch_artifact(
            project_id=project_id,
            #
            artifact_ref=workflow_ref,
            #
            include_archived=include_archived,
        )

        if not artifact:
            return None

        workflow = Workflow(**artifact.model_dump(mode="json"))

        await self._refresh_workflow_cache(
            project_id=project_id,
            workflow=workflow,
        )

        return workflow

    async def edit_workflow(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_edit: WorkflowEdit,
        #
        platform_meta: bool = False,
    ) -> Optional[Workflow]:
        self._reject_static_id(workflow_edit.id)

        current_artifact = await self.workflows_dao.fetch_artifact(
            project_id=project_id,
            #
            artifact_ref=Reference(id=workflow_edit.id),
            #
            include_archived=False,
        )
        if not current_artifact:
            return None

        artifact_edit_kwargs = workflow_edit.model_dump(
            mode="json",
            exclude_none=True,
            exclude={"flags"},
        )
        # exclude_none drops a null folder_id, but a null sent on purpose moves the
        # workflow to the top level.
        if "folder_id" in workflow_edit.model_fields_set:
            artifact_edit_kwargs["folder_id"] = workflow_edit.folder_id
        if "flags" in workflow_edit.model_fields_set:
            artifact_flags = self._artifact_flags_from_any(workflow_edit.flags)
            artifact_edit_kwargs["flags"] = (
                self._dump_stored_flags(artifact_flags) or None
            )

        artifact_edit = ArtifactEdit(**artifact_edit_kwargs)

        artifact = await self.workflows_dao.edit_artifact(
            project_id=project_id,
            user_id=user_id,
            #
            artifact_edit=artifact_edit,
            #
            platform_meta=platform_meta,
        )

        if not artifact:
            return None

        workflow = Workflow(**artifact.model_dump(mode="json"))

        await self._refresh_workflow_cache(
            project_id=project_id,
            workflow=workflow,
        )

        if self._watch is not None:
            try:
                await self._watch.changed(
                    project_id=str(project_id),
                    entity="workflow",
                    id=str(workflow_edit.id),
                )
            except Exception:
                log.warning(
                    "[WATCH] workflow change publish failed",
                    project_id=str(project_id),
                    workflow_id=str(workflow_edit.id),
                )

        return workflow

    async def query_workflows(
        self,
        *,
        project_id: UUID,
        read_scope: AgentReadScope,
        #
        workflow_query: Optional[WorkflowQuery] = None,
        #
        workflow_refs: Optional[List[Reference]] = None,
        #
        include_archived: Optional[bool] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[Workflow]:
        artifact_query = (
            ArtifactQuery(
                **workflow_query.model_dump(
                    mode="json",
                    exclude_none=True,
                    exclude={"flags"},
                ),
                flags=self._drop_default_server_owned_query_flags(
                    self._dump_flags(
                        self._artifact_query_flags_from_any(workflow_query.flags)
                    )
                )
                or None,
            )
            if workflow_query
            else ArtifactQuery()
        )

        # model_dump(exclude_none=True) strips folder_id when it's None,
        # but None means "root level only" (WHERE folder_id IS NULL).
        # Re-apply it so the DAO sees it in model_fields_set.
        if workflow_query and "folder_id" in workflow_query.model_fields_set:
            if "folder_id" not in artifact_query.model_fields_set:
                artifact_query.folder_id = workflow_query.folder_id
                artifact_query.model_fields_set.add("folder_id")

        artifacts = await self.workflows_dao.query_artifacts(
            project_id=project_id,
            #
            artifact_query=artifact_query,
            #
            artifact_refs=workflow_refs,
            #
            include_archived=include_archived,
            #
            windowing=windowing,
            #
            read_scope=read_scope,
        )

        workflows = []

        for artifact in artifacts:
            workflow = Workflow(
                **artifact.model_dump(mode="json"),
            )
            if not self._matches_requested_flags(
                actual_flags=workflow.flags,
                requested_flags=workflow_query.flags if workflow_query else None,
            ):
                continue
            workflows.append(workflow)

        return workflows

    async def archive_workflow(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_id: UUID,
    ) -> Optional[Workflow]:
        self._reject_static_id(workflow_id)

        artifact = await self.workflows_dao.archive_artifact(
            project_id=project_id,
            user_id=user_id,
            #
            artifact_id=workflow_id,
        )

        if not artifact:
            return None

        _workflow = Workflow(**artifact.model_dump(mode="json"))

        await self._refresh_workflow_cache(
            project_id=project_id,
            workflow=_workflow,
        )

        # Its schedules and subscriptions stop. Unarchiving does not resume them.
        if self._triggers_dao is not None:
            # Best effort: the archive is committed. A tick refuses an archived target
            # anyway (`agent_deleted`), so a failed pause here is caught up there.
            try:
                paused = await self._triggers_dao.pause_triggers_for_artifact(
                    project_id=project_id,
                    artifact_id=workflow_id,
                    reason="agent_deleted",
                )
            except Exception:  # pylint: disable=broad-except
                log.warning(
                    "[triggers] pause after archive failed",
                    project_id=str(project_id),
                    artifact_id=str(workflow_id),
                    exc_info=True,
                )
                paused = 0
            if paused:
                log.info(
                    "[triggers] paused",
                    trigger_kind="artifact",
                    trigger_id=str(workflow_id),
                    project_id=str(project_id),
                    principal_kind=None,
                    principal_id=None,
                    reason="agent_deleted",
                    count=paused,
                )

        return _workflow

    async def unarchive_workflow(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_id: UUID,
    ) -> Optional[Workflow]:
        self._reject_static_id(workflow_id)

        artifact = await self.workflows_dao.unarchive_artifact(
            project_id=project_id,
            user_id=user_id,
            #
            artifact_id=workflow_id,
        )

        if not artifact:
            return None

        _workflow = Workflow(**artifact.model_dump(mode="json"))

        await self._refresh_workflow_cache(
            project_id=project_id,
            workflow=_workflow,
        )

        return _workflow

    # workflow variants --------------------------------------------------------

    async def create_workflow_variant(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_variant_create: WorkflowVariantCreate,
    ) -> Optional[WorkflowVariant]:
        self._reject_static_slug(workflow_variant_create.slug)
        self._reject_static_id(
            workflow_variant_create.workflow_id, workflow_variant_create.artifact_id
        )

        _variant_create = VariantCreate(
            **workflow_variant_create.model_dump(
                mode="json",
                exclude_none=True,
                exclude={"flags"},
            ),
        )

        variant = await self.workflows_dao.create_variant(
            project_id=project_id,
            user_id=user_id,
            #
            variant_create=_variant_create,
        )

        if not variant:
            return None

        _workflow_variant = WorkflowVariant(
            **variant.model_dump(mode="json"),
        )
        return await self._inject_artifact_flags_into_variant(
            project_id=project_id,
            variant=_workflow_variant,
        )

    async def fetch_workflow_variant(
        self,
        *,
        project_id: UUID,
        #
        workflow_ref: Optional[Reference] = None,
        workflow_variant_ref: Optional[Reference] = None,
        #
        include_archived: Optional[bool] = True,
    ) -> Optional[WorkflowVariant]:
        validate_variant_refs_sufficient(
            variant_ref=workflow_variant_ref,
            entity_type="workflow",
        )
        variant = await self.workflows_dao.fetch_variant(
            project_id=project_id,
            #
            artifact_ref=workflow_ref,
            variant_ref=workflow_variant_ref,
            #
            include_archived=include_archived,
        )

        if not variant:
            return None

        _workflow_variant = WorkflowVariant(
            **variant.model_dump(mode="json"),
        )
        return await self._inject_artifact_flags_into_variant(
            project_id=project_id,
            variant=_workflow_variant,
            include_archived=include_archived,
        )

    async def edit_workflow_variant(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_variant_edit: WorkflowVariantEdit,
    ) -> Optional[WorkflowVariant]:
        self._reject_static_id(workflow_variant_edit.id)

        _variant_edit = VariantEdit(
            **workflow_variant_edit.model_dump(
                mode="json",
                exclude_none=True,
                exclude={"flags"},
            ),
        )

        variant = await self.workflows_dao.edit_variant(
            project_id=project_id,
            user_id=user_id,
            #
            variant_edit=_variant_edit,
        )

        if not variant:
            return None

        _workflow_variant = WorkflowVariant(
            **variant.model_dump(mode="json"),
        )
        return await self._inject_artifact_flags_into_variant(
            project_id=project_id,
            variant=_workflow_variant,
        )

    async def query_workflow_variants(
        self,
        *,
        project_id: UUID,
        read_scope: AgentReadScope,
        #
        workflow_variant_query: Optional[WorkflowVariantQuery] = None,
        #
        workflow_refs: Optional[List[Reference]] = None,
        workflow_variant_refs: Optional[List[Reference]] = None,
        #
        include_archived: Optional[bool] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[WorkflowVariant]:
        _variant_query = (
            VariantQuery(
                **workflow_variant_query.model_dump(
                    mode="json",
                    exclude_none=True,
                    exclude={"flags"},
                ),
            )
            if workflow_variant_query
            else VariantQuery()
        )

        variants = await self.workflows_dao.query_variants(
            project_id=project_id,
            #
            variant_query=_variant_query,
            #
            artifact_refs=workflow_refs,
            variant_refs=workflow_variant_refs,
            #
            include_archived=include_archived,
            #
            windowing=windowing,
            #
            read_scope=read_scope,
        )

        _workflow_variants = []

        for variant in variants:
            workflow_variant = await self._inject_artifact_flags_into_variant(
                project_id=project_id,
                variant=WorkflowVariant(
                    **variant.model_dump(mode="json"),
                ),
                include_archived=include_archived,
            )
            if not self._matches_requested_flags(
                actual_flags=workflow_variant.flags,
                requested_flags=(
                    workflow_variant_query.flags if workflow_variant_query else None
                ),
            ):
                continue
            _workflow_variants.append(workflow_variant)

        return _workflow_variants

    async def fork_workflow_variant(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_variant_fork: WorkflowVariantFork,
        workflow_variant_ref: Reference,
        workflow_revision_ref: Optional[Reference] = None,
    ) -> Optional[WorkflowVariant]:
        self._reject_static_slug(workflow_variant_fork.slug)
        self._reject_static_id(workflow_variant_ref.id)

        source_variant = await self.fetch_workflow_variant(
            project_id=project_id,
            workflow_variant_ref=workflow_variant_ref,
        )
        if not source_variant:
            raise VariantForkError("Fork source variant could not be resolved.")
        self._reject_static_id(source_variant.artifact_id)

        source_revision_id: Optional[UUID] = None
        if workflow_revision_ref is not None:
            source_revision = await self.fetch_workflow_revision(
                project_id=project_id,
                workflow_variant_ref=workflow_variant_ref,
                workflow_revision_ref=workflow_revision_ref,
            )
            if not source_revision:
                raise VariantForkError("Fork source revision could not be resolved.")
            source_revision_id = source_revision.id

        _variant_fork = VariantFork(
            **workflow_variant_fork.model_dump(mode="json"),
        )

        _artifact_fork = ArtifactFork(
            variant_id=source_variant.id,
            revision_id=source_revision_id,
            variant=_variant_fork,
        )

        variant = await self.workflows_dao.fork_variant(
            project_id=project_id,
            user_id=user_id,
            #
            artifact_fork=_artifact_fork,
        )

        if not variant:
            return None

        _workflow_variant = WorkflowVariant(
            **variant.model_dump(mode="json"),
        )
        return await self._inject_artifact_flags_into_variant(
            project_id=project_id,
            variant=_workflow_variant,
        )

    async def archive_workflow_variant(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_variant_id: UUID,
    ) -> Optional[WorkflowVariant]:
        self._reject_static_id(workflow_variant_id)

        variant = await self.workflows_dao.archive_variant(
            project_id=project_id,
            user_id=user_id,
            #
            variant_id=workflow_variant_id,
        )

        if not variant:
            return None

        _workflow_variant = WorkflowVariant(
            **variant.model_dump(mode="json"),
        )
        return await self._inject_artifact_flags_into_variant(
            project_id=project_id,
            variant=_workflow_variant,
        )

    async def unarchive_workflow_variant(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_variant_id: UUID,
    ) -> Optional[WorkflowVariant]:
        self._reject_static_id(workflow_variant_id)

        variant = await self.workflows_dao.unarchive_variant(
            project_id=project_id,
            user_id=user_id,
            #
            variant_id=workflow_variant_id,
        )

        if not variant:
            return None

        _workdlow_variant = WorkflowVariant(
            **variant.model_dump(mode="json"),
        )
        return await self._inject_artifact_flags_into_variant(
            project_id=project_id,
            variant=_workdlow_variant,
        )

    # workflow revisions -------------------------------------------------------

    async def create_workflow_revision(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_revision_create: WorkflowRevisionCreate,
    ) -> Optional[WorkflowRevision]:
        self._reject_static_slug(workflow_revision_create.slug)
        self._reject_static_id(
            workflow_revision_create.workflow_id,
            workflow_revision_create.workflow_variant_id,
        )
        self._reject_non_embeddable_workflow_embeds(
            getattr(workflow_revision_create, "data", None)
        )

        _revision_create = RevisionCreate(
            **workflow_revision_create.model_dump(
                mode="json",
                exclude_none=True,
                exclude={"flags"},
            ),
            flags=self._dump_stored_revision_flags(
                self._revision_flags_from_any(workflow_revision_create.flags)
            )
            or None,
        )

        revision = await self.workflows_dao.create_revision(
            project_id=project_id,
            user_id=user_id,
            #
            revision_create=_revision_create,
        )

        if not revision:
            return None

        _workflow_revision = WorkflowRevision(
            **revision.model_dump(mode="json"),
        )
        return await self._normalize_revision_for_read(
            project_id=project_id,
            revision=_workflow_revision,
        )

    @staticmethod
    def _ref_is_static(ref: Optional[Reference]) -> bool:
        return ref is not None and is_static_workflow_slug(ref.slug)

    @staticmethod
    def _reference_category(entity_type: str) -> str:
        return entity_type.split("_", 1)[0] if "_" in entity_type else entity_type

    def _non_embeddable_static_workflow_slug(
        self,
        ref: Reference,
    ) -> Optional[str]:
        if ref.slug == BUILD_KIT_WORKFLOW_SLUG:
            return BUILD_KIT_WORKFLOW_SLUG

        if not self.static_catalog:
            return None

        if ref.slug and not self.static_catalog.is_embeddable(slug=ref.slug):
            return ref.slug
        if ref.id and not self.static_catalog.is_embeddable(id=ref.id):
            revision = self.static_catalog.retrieve_revision(id=ref.id)
            return revision.slug if revision and revision.slug else str(ref.id)
        return None

    def _reject_non_embeddable_workflow_embeds(
        self,
        data: Optional[WorkflowRevisionData],
    ) -> None:
        if not data:
            return

        configuration = data.model_dump(mode="json", exclude_none=True)
        embeds = (
            *find_object_embeds(configuration),
            *find_string_embeds(configuration),
            *find_snippet_embeds(configuration),
        )
        for embed in embeds:
            for entity_type, ref in embed.references.items():
                if self._reference_category(entity_type) != "workflow":
                    continue
                slug = self._non_embeddable_static_workflow_slug(ref)
                if slug:
                    raise NonEmbeddableWorkflowReferenceError(slug)

    async def _reject_inconsistent_workflow_embeds(
        self,
        *,
        project_id: UUID,
        data: Optional[WorkflowRevisionData],
    ) -> None:
        """Refuse an embed whose refs name two different workflows (one slug, another's
        id). Stored, it would fail every run of the revision that carries it."""
        if not data:
            return

        configuration = data.model_dump(mode="json", exclude_none=True)
        embeds = (
            *find_object_embeds(configuration),
            *find_string_embeds(configuration),
            *find_snippet_embeds(configuration),
        )

        # The run-time resolver itself, so commit applies the same lookup and retry rules.
        resolve = create_universal_resolver(
            project_id=project_id,
            include_archived=True,
            workflows_service=self,
        )

        async def check(refs: Dict[str, Reference]) -> None:
            try:
                await resolve(refs)
            except EmbedReferenceInconsistentError:
                raise
            except EmbedError:
                # Missing or non-embeddable targets are not this check's concern.
                pass

        checks = []
        for embed in embeds:
            refs = {
                entity_type: ref
                for entity_type, ref in embed.references.items()
                if self._reference_category(entity_type) == "workflow"
            }
            identifiers = sum(
                value is not None
                for ref in refs.values()
                for value in (ref.id, ref.slug, ref.version)
            )
            # A single identifier cannot disagree with itself.
            if identifiers >= 2:
                checks.append(check(refs))
        await asyncio.gather(*checks)

    async def _reject_reserved_embed_names(
        self,
        *,
        project_id: UUID,
        stored: Dict[str, Any],
        previous: Dict[str, Any],
        editable: Dict[str, MergeMode],
    ) -> None:
        """Refuse a new project embed whose resolved name has the reserved prefix: the run
        uses that name, not the reference. It resolves as the committing caller, through
        the same visibility check as every other resolve, so the refusal never shows content
        the caller may not read. An embed that does not resolve, or that names a workflow
        the caller may not read, is not checked and is stored as sent."""
        embeds = new_project_embeds(stored=stored, previous=previous, editable=editable)
        if not embeds or self.embeds_service is None:
            return
        resolved = await asyncio.gather(
            *(
                self.embeds_service.resolve_configuration(
                    project_id=project_id,
                    configuration={"item": item},
                    error_policy=ErrorPolicy.KEEP,
                )
                for _, item in embeds
            )
        )
        for (path, _), (configuration, _) in zip(embeds, resolved):
            check_project_item_key(
                path=path, key=item_key(path.split(".")[-1], configuration["item"])
            )

    def _ref_has_static_id(self, ref: Optional[Reference]) -> bool:
        return (
            ref is not None
            and self.static_catalog is not None
            and self.static_catalog.is_static_id(ref.id)
        )

    async def _resolve_static_revision(
        self,
        *,
        project_id: UUID,
        workflow_ref: Optional[Reference],
        workflow_variant_ref: Optional[Reference],
        workflow_revision_ref: Optional[Reference],
    ) -> tuple[bool, Optional[WorkflowRevision]]:
        """Resolve a static-namespace reference to a synthetic catalogue revision.

        Returns ``(is_static, revision)``. When ``is_static`` is True the reference is in the
        static namespace (by reserved ``__ag__*`` slug, or by a synthetic catalogue id) and the
        caller must NOT fall through to the general DB lookup — even when ``revision`` is None
        (an unknown version, a non-matching paired ref, or no catalogue injected), so a user can
        never shadow static content. A static workflow with editable fields reads the project's
        commits of those fields (`_project_static_revision`); its code version never comes from
        the DB. The static-slug detection is a pure function independent of the catalogue, so a
        static slug short-circuits even when no catalogue is wired (``revision`` is then None).
        A revision-level reference resolves to its ``version``; an artifact / variant reference
        resolves to ``latest`` (or to a pinned ``version``). A non-static reference returns
        ``(False, None)`` so the caller continues to the DB path unchanged.
        """
        static = (
            self._ref_is_static(workflow_revision_ref)
            or self._ref_is_static(workflow_ref)
            or self._ref_is_static(workflow_variant_ref)
            or self._ref_has_static_id(workflow_revision_ref)
            or self._ref_has_static_id(workflow_ref)
            or self._ref_has_static_id(workflow_variant_ref)
        )

        if not static:
            return (False, None)

        # Static: never fall through to the DB. Without a catalogue we still short-circuit, but
        # there is no synthetic content to serve, so return None.
        if not self.static_catalog:
            return (True, None)

        # A static workflow with editable fields resolves in the project: its versions are
        # the project's commits.
        code = self._static_code_revision(
            workflow_revision_ref, workflow_ref, workflow_variant_ref
        )
        if code is not None and self.static_editable_paths(code.workflow_id):
            code = self.static_catalog.retrieve_revision(slug=code.slug)
            return (
                True,
                await self._project_static_revision(
                    project_id=project_id,
                    code=code,
                    workflow_ref=workflow_ref,
                    workflow_variant_ref=workflow_variant_ref,
                    workflow_revision_ref=workflow_revision_ref,
                ),
            )

        # A static reference must not silently ignore a paired ref that points elsewhere. Resolve
        # the static revision, then reject (return None) when any sibling ref is non-matching.
        revision = self._lookup_static_revision(
            workflow_ref=workflow_ref,
            workflow_variant_ref=workflow_variant_ref,
            workflow_revision_ref=workflow_revision_ref,
        )

        if revision is not None and not self._static_refs_consistent(
            revision=revision,
            workflow_ref=workflow_ref,
            workflow_variant_ref=workflow_variant_ref,
            workflow_revision_ref=workflow_revision_ref,
        ):
            return (True, None)

        return (True, revision)

    def _lookup_static_revision(
        self,
        *,
        workflow_ref: Optional[Reference],
        workflow_variant_ref: Optional[Reference],
        workflow_revision_ref: Optional[Reference],
    ) -> Optional[WorkflowRevision]:
        # Slug refs first (the revision ref pins a version), then id-only refs. A revision-level
        # slug resolves to its version; artifact / variant to latest. retrieve_revision dispatches.
        if self._ref_is_static(workflow_revision_ref):
            return self.static_catalog.retrieve_revision(
                slug=workflow_revision_ref.slug,
                version=workflow_revision_ref.version,
            )
        if self._ref_is_static(workflow_ref):
            return self.static_catalog.retrieve_revision(
                slug=workflow_ref.slug,
                version=workflow_ref.version,
            )
        if self._ref_is_static(workflow_variant_ref):
            return self.static_catalog.retrieve_revision(
                slug=workflow_variant_ref.slug,
                version=workflow_variant_ref.version,
            )

        for ref in (workflow_revision_ref, workflow_ref, workflow_variant_ref):
            if self._ref_has_static_id(ref):
                return self.static_catalog.retrieve_revision(id=ref.id)

        return None

    @staticmethod
    def _static_refs_consistent(
        *,
        revision: WorkflowRevision,
        workflow_ref: Optional[Reference],
        workflow_variant_ref: Optional[Reference],
        workflow_revision_ref: Optional[Reference],
    ) -> bool:
        """Whether every supplied ref agrees with the resolved static revision.

        A static reference that carries a non-matching sibling (e.g. an unrelated variant id) must
        not be served as if the extra ref did not exist.
        """
        # The reserved namespace uses one slug across all three levels, so every level's slug ref
        # is expected to equal the revision's reserved slug.
        reserved_slug = revision.workflow_slug
        checks = (
            (workflow_ref, revision.workflow_id, reserved_slug),
            (workflow_variant_ref, revision.workflow_variant_id, reserved_slug),
            (workflow_revision_ref, revision.id, reserved_slug),
        )
        for ref, resolved_id, resolved_slug in checks:
            if ref is None:
                continue
            if ref.id is not None and ref.id != resolved_id:
                return False
            if ref.slug is not None and ref.slug != resolved_slug:
                return False
            if ref.version is not None and normalize_static_version(
                ref.version
            ) != normalize_static_version(revision.version):
                return False
        return True

    async def fetch_workflow_revision(
        self,
        *,
        project_id: UUID,
        #
        workflow_ref: Optional[Reference] = None,
        workflow_variant_ref: Optional[Reference] = None,
        workflow_revision_ref: Optional[Reference] = None,
        #
        include_archived: Optional[bool] = True,
    ) -> Optional[WorkflowRevision]:
        if not workflow_ref and not workflow_variant_ref and not workflow_revision_ref:
            return None

        # Static workflows live under the reserved `__ag__*` slug namespace (or a synthetic
        # catalogue id) and their code version is served from code, never from Postgres.
        # Resolve them before the general DB lookup so a user can never shadow static
        # content; one with editable fields reads only the project's commits of those
        # fields. A reserved reference never falls through to the general lookup, even when
        # its version is unknown, a paired ref is non-matching, or no catalogue is injected;
        # a non-reserved reference falls through unchanged.
        is_reserved, static_revision = await self._resolve_static_revision(
            project_id=project_id,
            workflow_ref=workflow_ref,
            workflow_variant_ref=workflow_variant_ref,
            workflow_revision_ref=workflow_revision_ref,
        )
        if is_reserved:
            return static_revision

        validate_variant_refs_sufficient(
            variant_ref=workflow_variant_ref,
            entity_type="workflow",
        )
        validate_revision_refs_sufficient(
            artifact_ref=workflow_ref,
            variant_ref=workflow_variant_ref,
            revision_ref=workflow_revision_ref,
            entity_type="workflow",
        )

        _original_workflow_ref = workflow_ref
        _original_workflow_variant_ref = workflow_variant_ref

        if needs_default_variant_resolution(
            artifact_ref=workflow_ref,
            variant_ref=workflow_variant_ref,
            revision_ref=workflow_revision_ref,
        ):
            workflow = await self.fetch_workflow(
                project_id=project_id,
                #
                workflow_ref=workflow_ref,
                #
                include_archived=include_archived,
            )

            if not workflow:
                return None

            workflow_ref = Reference(
                id=workflow.id,
                slug=workflow.slug,
            )

            workflow_variant = await self.fetch_workflow_variant(
                project_id=project_id,
                #
                workflow_ref=workflow_ref,
                #
                include_archived=include_archived,
            )

            if not workflow_variant:
                return None

            workflow_variant_ref = Reference(
                id=workflow_variant.id,
                slug=workflow_variant.slug,
            )

        revision = await self.workflows_dao.fetch_revision(
            project_id=project_id,
            #
            variant_ref=workflow_variant_ref,
            revision_ref=workflow_revision_ref,
            #
            include_archived=include_archived,
        )

        if not revision:
            return None

        validate_retrieve_refs_consistent(
            artifact_ref=_original_workflow_ref,
            variant_ref=_original_workflow_variant_ref,
            revision_ref=workflow_revision_ref,
            resolved_artifact_ref=Reference(
                id=revision.artifact_id,
                slug=revision.artifact_slug,
            ),
            resolved_variant_ref=Reference(
                id=revision.variant_id,
                slug=revision.variant_slug,
            ),
            resolved_revision_ref=Reference(
                id=revision.id,
                slug=revision.slug,
                version=revision.version,
            ),
            entity_type="workflow",
        )

        _workflow_revision = WorkflowRevision(
            **revision.model_dump(mode="json"),
        )
        return await self._normalize_revision_for_read(
            project_id=project_id,
            revision=_workflow_revision,
            include_archived=include_archived,
        )

    async def retrieve_workflow_revision(
        self,
        *,
        project_id: UUID,
        #
        environment_ref: Optional[Reference] = None,
        environment_variant_ref: Optional[Reference] = None,
        environment_revision_ref: Optional[Reference] = None,
        key: Optional[str] = None,
        #
        workflow_ref: Optional[Reference] = None,
        workflow_variant_ref: Optional[Reference] = None,
        workflow_revision_ref: Optional[Reference] = None,
        #
        resolve: bool = False,
        #
        include_archived: Optional[bool] = True,
    ) -> tuple[
        Optional[WorkflowRevision],
        Optional[ResolutionInfo],
        Optional[RetrievalInfo],
    ]:
        environment_retrieval_info: Optional[RetrievalInfo] = None
        is_environment_backed = bool(
            environment_ref or environment_variant_ref or environment_revision_ref
        )

        if is_environment_backed:
            if not self.environments_service:
                log.warning("retrieve_workflow_revision: no environments_service")
                return None, None, None

            (
                environment_revision,
                _,
                environment_retrieval_info,
            ) = await self.environments_service.retrieve_environment_revision(
                project_id=project_id,
                #
                environment_ref=environment_ref,
                environment_variant_ref=environment_variant_ref,
                environment_revision_ref=environment_revision_ref,
            )

            references_by_key = (
                environment_revision.data.references
                if environment_revision and environment_revision.data
                else None
            )
            workflow_references = (
                references_by_key.get(key) if references_by_key and key else None
            )

            if not workflow_references:
                return None, None, None

            env_workflow_ref = workflow_references.get("workflow")
            env_workflow_variant_ref = workflow_references.get("workflow_variant")
            env_workflow_revision_ref = workflow_references.get("workflow_revision")

            validate_retrieve_refs_consistent(
                artifact_ref=workflow_ref,
                variant_ref=workflow_variant_ref,
                revision_ref=workflow_revision_ref,
                resolved_artifact_ref=env_workflow_ref,
                resolved_variant_ref=env_workflow_variant_ref,
                resolved_revision_ref=env_workflow_revision_ref,
                entity_type="workflow",
            )

            workflow_ref = env_workflow_ref
            workflow_variant_ref = env_workflow_variant_ref
            workflow_revision_ref = env_workflow_revision_ref

        if resolve:
            result = await self.resolve_workflow_revision(
                project_id=project_id,
                #
                workflow_ref=workflow_ref,
                workflow_variant_ref=workflow_variant_ref,
                workflow_revision_ref=workflow_revision_ref,
                #
                include_archived=include_archived,
            )
            workflow_revision, resolution_info = result if result else (None, None)
        else:
            workflow_revision = await self.fetch_workflow_revision(
                project_id=project_id,
                #
                workflow_ref=workflow_ref,
                workflow_variant_ref=workflow_variant_ref,
                workflow_revision_ref=workflow_revision_ref,
                #
                include_archived=include_archived,
            )
            resolution_info = None

        if is_environment_backed:
            environment_references = (
                environment_retrieval_info.references
                if environment_retrieval_info
                else None
            )
            retrieval_info = build_retrieval_info(
                revision=workflow_revision,
                entity_type="workflow",
                environment_references=environment_references,
                selector_key=key,
            )
        else:
            retrieval_info = build_retrieval_info(
                revision=workflow_revision,
                entity_type="workflow",
            )

        return workflow_revision, resolution_info, retrieval_info

    async def edit_workflow_revision(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_revision_edit: WorkflowRevisionEdit,
    ) -> Optional[WorkflowRevision]:
        await self._reject_static_revision_write(
            project_id=project_id, revision_id=workflow_revision_edit.id
        )

        _workflow_revision_edit = RevisionEdit(
            **workflow_revision_edit.model_dump(
                mode="json",
                exclude_none=True,
                exclude={"flags"},
            ),
            flags=self._dump_stored_revision_flags(
                self._revision_flags_from_any(workflow_revision_edit.flags)
            )
            or None,
        )

        revision = await self.workflows_dao.edit_revision(
            project_id=project_id,
            user_id=user_id,
            #
            revision_edit=_workflow_revision_edit,
        )

        if not revision:
            return None

        _workflow_revision = WorkflowRevision(
            **revision.model_dump(mode="json"),
        )
        return await self._normalize_revision_for_read(
            project_id=project_id,
            revision=_workflow_revision,
        )

    async def query_workflow_revisions(
        self,
        *,
        project_id: UUID,
        read_scope: AgentReadScope,
        #
        workflow_revision_query: Optional[WorkflowRevisionQuery] = None,
        #
        workflow_refs: Optional[List[Reference]] = None,
        workflow_variant_refs: Optional[List[Reference]] = None,
        workflow_revision_refs: Optional[List[Reference]] = None,
        #
        include_archived: Optional[bool] = None,
        #
        grouping: Optional[RevisionGrouping] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[WorkflowRevision]:
        _revision_query = (
            RevisionQuery(
                **workflow_revision_query.model_dump(
                    mode="json",
                    exclude_none=True,
                    exclude={"flags"},
                ),
                flags=self._drop_default_server_owned_query_flags(
                    self._dump_flags(
                        self._revision_query_flags_from_any(
                            workflow_revision_query.flags,
                        )
                    )
                )
                or None,
            )
            if workflow_revision_query
            else RevisionQuery()
        )

        revisions = await self.workflows_dao.query_revisions(
            project_id=project_id,
            #
            revision_query=_revision_query,
            #
            artifact_refs=workflow_refs,
            variant_refs=workflow_variant_refs,
            revision_refs=workflow_revision_refs,
            #
            include_archived=include_archived,
            #
            grouping=grouping,
            #
            windowing=windowing,
            #
            read_scope=read_scope,
        )

        _workflow_revisions = []

        # Fetch each distinct workflow once, not once per revision. `revisions` is the
        # plain git Revision DTO here (artifact_id), not yet the WorkflowRevision alias.
        workflows_by_id: Dict[UUID, Optional[Workflow]] = {}
        for revision in revisions:
            if revision.artifact_id not in workflows_by_id:
                workflows_by_id[revision.artifact_id] = await self.fetch_workflow(
                    project_id=project_id,
                    #
                    workflow_ref=Reference(id=revision.artifact_id),
                    #
                    include_archived=include_archived,
                )

        for revision in revisions:
            workflow_revision = await self._normalize_revision_for_read(
                project_id=project_id,
                revision=WorkflowRevision(
                    **revision.model_dump(mode="json"),
                ),
                include_archived=include_archived,
                workflow=workflows_by_id[revision.artifact_id],
            )
            if not self._matches_requested_flags(
                actual_flags=workflow_revision.flags,
                requested_flags=(
                    workflow_revision_query.flags if workflow_revision_query else None
                ),
            ):
                continue
            _workflow_revisions.append(workflow_revision)

        return _workflow_revisions

    async def query_workflow_head_revisions(
        self,
        *,
        project_id: UUID,
        read_scope: AgentReadScope,
        #
        workflow_revision_query: Optional[WorkflowRevisionQuery] = None,
        #
        artifact_search: Optional[str] = None,
        #
        include_archived: Optional[bool] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[WorkflowRevision]:
        """Head (latest) revision per variant, revision-flag-filtered in SQL —
        the correct-pagination path for revision-derived listings (skills)."""
        _revision_query = (
            RevisionQuery(
                **workflow_revision_query.model_dump(
                    mode="json",
                    exclude_none=True,
                    exclude={"flags"},
                ),
                flags=self._drop_default_server_owned_query_flags(
                    self._dump_flags(
                        self._revision_query_flags_from_any(
                            workflow_revision_query.flags,
                        )
                    )
                )
                or None,
            )
            if workflow_revision_query
            else RevisionQuery()
        )

        revisions = await self.workflows_dao.query_head_revisions(
            project_id=project_id,
            #
            revision_query=_revision_query,
            #
            artifact_search=artifact_search,
            #
            include_archived=include_archived,
            #
            windowing=windowing,
            #
            read_scope=read_scope,
        )

        _workflow_revisions = []

        workflows_by_id: Dict[UUID, Optional[Workflow]] = {}
        for revision in revisions:
            if revision.artifact_id not in workflows_by_id:
                workflows_by_id[revision.artifact_id] = await self.fetch_workflow(
                    project_id=project_id,
                    #
                    workflow_ref=Reference(id=revision.artifact_id),
                    #
                    include_archived=include_archived,
                )

        for revision in revisions:
            workflow_revision = await self._normalize_revision_for_read(
                project_id=project_id,
                revision=WorkflowRevision(
                    **revision.model_dump(mode="json"),
                ),
                include_archived=include_archived,
                workflow=workflows_by_id[revision.artifact_id],
            )
            _workflow_revisions.append(workflow_revision)

        return _workflow_revisions

    async def read_workflow_revision_config(
        self,
        *,
        project_id: UUID,
        workflow_variant_id: UUID,
        path: Optional[list] = None,
        max_bytes: Optional[int] = None,
    ) -> "ConfigReadOutcome":
        """Read one part of the variant's committed configuration.

        The answer always comes from the stored head, on every kind of run.

        Whether the RUN is a draft is not an input here. It is a fact about the caller's
        run context, not about the configuration, and it used to arrive as a request field,
        which meant a caller could assert it about itself (audit leak C38). The tool
        handler knows it from the run and decorates the answer; this method reports what is
        stored and nothing about who is asking.
        """
        head = await self.fetch_workflow_revision(
            project_id=project_id,
            workflow_variant_ref=Reference(id=workflow_variant_id),
            include_archived=False,
        )
        if head is None:
            raise ReadConfigError(
                "revision_not_found",
                "That variant has no revision to read.",
                status_code=404,
            )
        return read_revision_config(head, path=path, max_bytes=max_bytes)

    async def commit_workflow_revision_checked(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_revision_commit: WorkflowRevisionCommit,
        #
        platform_meta: bool = False,
        #
        scope_policy=None,
        agent_context: bool = False,
        #
        first_agent_owner_user_id: Optional[UUID] = None,
        attribution: Optional[str] = None,
    ) -> "CommitOutcome":
        """Commit with the base check, the no-change answer, and the warning list.

        The commit wrapper of ``contracts/commit-transaction.md``. Every other caller of
        ``commit_workflow_revision`` keeps its signature and its behavior; only the
        workflow commit endpoint routes through here.

        ``attribution`` is appended to the message in parentheses. Only an agent editing
        ANOTHER agent passes one (see ``agent_attribution``): that edit lands in a history
        whose owner did not watch it happen.
        """
        static_revision = self._editable_static_commit_target(workflow_revision_commit)
        if static_revision is not None:
            # Only the human and SDK route commits a static workflow's fields. A scoped
            # caller (an agent's tool) stays refused, as for any other static write.
            if scope_policy is not None:
                raise StaticWorkflowReadOnly(
                    static_revision.slug,
                    next_step=StaticWorkflowReadOnly.AGENT_NEXT_STEP,
                )
            return await self._commit_static_revision(
                project_id=project_id,
                user_id=user_id,
                workflow_revision_commit=workflow_revision_commit,
                code_revision=static_revision,
            )

        self._reject_static_slug(workflow_revision_commit.slug)

        warnings: List[CommitWarning] = []
        head: Optional[WorkflowRevision] = None
        if workflow_revision_commit.delta is not None:
            resolution = await self._resolve_revision_delta(
                project_id=project_id,
                workflow_revision_commit=workflow_revision_commit,
                scope_policy=scope_policy,
                agent_context=agent_context,
            )
            warnings = list(resolution.warnings)
            head = resolution.head
            workflow_revision_commit = resolution.commit
        else:
            # A full-data commit answers `no_change` on the same terms as a delta: the
            # comparison is a property of the result, not of how the caller expressed it.
            head = await self.fetch_workflow_revision(
                project_id=project_id,
                workflow_variant_ref=Reference(
                    id=workflow_revision_commit.workflow_variant_id
                    or workflow_revision_commit.variant_id
                ),
                include_archived=False,
            )
            # A stale base beats a no-change answer (commit-transaction.md 6, rule 2 over
            # rule 6). A stale caller can send data that equals the NEW head; telling it
            # `no_change` would confirm a base that had already moved. The delta arm runs
            # this check inside `_resolve_revision_delta`, before it applies anything.
            self._check_base_revision(
                workflow_revision_commit=workflow_revision_commit,
                current=head,
            )

        if attribution:
            workflow_revision_commit = workflow_revision_commit.model_copy(
                update={
                    "message": f"{workflow_revision_commit.message} ({attribution})"
                }
            )

        # Built before the comparison, because the comparison runs on what would be
        # STORED: enrichment fills `url` and `schemas`, and the flags are inferred from the
        # finished data (contract commit-transaction.md 5.1).
        candidate = self._build_revision_commit(
            workflow_revision_commit=workflow_revision_commit,
        )

        # There is ONE decision point, and it is inside the lock. Deciding here, before the
        # call, reads a head another writer can move afterwards: the caller was then told
        # `no_change` about a revision that was no longer the head, and the conflict the DAO
        # would have raised never happened because the early return skipped it.
        # Passing the expectation down is what makes the DAO re-read under the variant lock
        # and refuse the loser. `CommitLockTimeout` travels on unchanged: it is the 503.
        try:
            revision = await self.commit_workflow_revision(
                project_id=project_id,
                user_id=user_id,
                workflow_revision_commit=workflow_revision_commit,
                expected_head_revision_id=workflow_revision_commit.base_revision_id,
                no_change_check=self._no_change_check(candidate=candidate),
                platform_meta=platform_meta,
                first_agent_owner_user_id=first_agent_owner_user_id,
            )
        except RevisionConflict as e:
            raise RevisionConflictError(
                base_revision_id=e.expected_head_revision_id,
                current_revision_id=e.current_head_revision_id,
            ) from e
        except RevisionUnchanged as e:
            # A commit event evicts the warm session, so a change that changes nothing
            # must not create a revision, publish an event, or invalidate a cache.
            warnings.append(_NO_CHANGE_WARNING)
            # Re-read rather than answering with the head fetched earlier: the decision was
            # made against the head under the lock, and the answer has to describe that one.
            unchanged_head = (
                await self.fetch_workflow_revision(
                    project_id=project_id,
                    workflow_revision_ref=Reference(id=e.head_revision_id),
                )
                if e.head_revision_id is not None
                else None
            )
            return CommitOutcome(
                revision=unchanged_head,
                status="no_change",
                warnings=warnings,
            )
        return CommitOutcome(revision=revision, status="committed", warnings=warnings)

    def _editable_static_commit_target(
        self,
        workflow_revision_commit: WorkflowRevisionCommit,
    ) -> Optional[WorkflowRevision]:
        """The code version of the static workflow a commit names by id, when that workflow
        has editable fields. None for a commit on any other workflow. A commit that names a
        static workflow without editable fields, or mixes its ids with another workflow's,
        is refused."""
        variant_id = (
            workflow_revision_commit.workflow_variant_id
            or workflow_revision_commit.variant_id
        )
        artifact_id = (
            workflow_revision_commit.workflow_id or workflow_revision_commit.artifact_id
        )
        if self.static_catalog is None or not (
            self.static_catalog.is_static_id(variant_id)
            or self.static_catalog.is_static_id(artifact_id)
        ):
            return None

        code = self.static_catalog.retrieve_revision(id=variant_id or artifact_id)
        if (
            code is None
            or not self.static_editable_paths(code.workflow_id)
            or variant_id != code.workflow_variant_id
            or (artifact_id is not None and artifact_id != code.workflow_id)
        ):
            self._reject_static_id(variant_id, artifact_id)
        return code

    async def _commit_static_revision(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        workflow_revision_commit: WorkflowRevisionCommit,
        code_revision: WorkflowRevision,
    ) -> "CommitOutcome":
        """Commit a project's values of a static workflow's editable fields.

        Only three steps are the static workflow's own: a delta may change only the
        editable fields and only the project's own items, a full-data commit keeps only the
        project-owned parts of what it sends and ignores the rest (a client that read the
        builder before a release still saves), and the stored revision keeps only the
        project's changes (in rows created at the project's first commit; see
        `static_editable`).
        The rest is the normal commit: the base check, the enrichment and the checks of
        `_build_revision_commit` on the merged data, and the no-change decision under the
        variant lock.

        The revision slug is always the server's: the catalogue slug is reserved.
        """
        editable = self.static_editable_paths(code_revision.workflow_id)
        paths = list(editable)
        variant_ref = Reference(id=code_revision.workflow_variant_id)
        head = await self.fetch_workflow_revision(
            project_id=project_id,
            workflow_variant_ref=variant_ref,
            include_archived=False,
        )
        # With no stored revision, the head is the code version and its id is the base.
        has_stored_head = head is not None and head.id != code_revision.id
        self._check_base_revision(
            workflow_revision_commit=workflow_revision_commit,
            current=head,
        )

        warnings: List[CommitWarning] = []
        message = workflow_revision_commit.message
        if workflow_revision_commit.delta is not None:
            try:
                data, message, warnings = self._apply_delta(
                    base=mask_revision_data(
                        head.data.model_dump(mode="json", exclude_none=True)
                        if head and head.data
                        else {}
                    ),
                    workflow_revision_commit=workflow_revision_commit,
                    scope_policy=editable_scope([path.split(".") for path in paths]),
                )
            except ChangeSetError as e:
                if e.reason == Reason.OUT_OF_SCOPE:
                    raise StaticFieldNotEditableError(
                        field=".".join(str(segment) for segment in e.target or []),
                        editable=paths,
                    ) from e
                raise
        else:
            data = (
                workflow_revision_commit.data.model_dump(mode="json", exclude_none=True)
                if workflow_revision_commit.data
                else {}
            )
        # A form sends back the masked header values it read, and a delta applies to the
        # masked head; both keep the head's values, under the same addresses only.
        data = restore_revision_data(
            data,
            priors=(
                [head.data.model_dump(mode="json", exclude_none=True)]
                if head and head.data
                else []
            ),
        )

        code_data = code_revision.data.model_dump(mode="json", exclude_none=True)
        # The project's stored changes before this commit, read raw: the head is merged.
        previous = (
            await self.workflows_dao.fetch_revision(
                project_id=project_id, revision_ref=Reference(id=head.id)
            )
            if has_stored_head
            else None
        )
        previous_data = (
            (previous.model_dump(mode="json", exclude_none=True).get("data") or {})
            if previous is not None
            else {}
        )
        stored_data = stored_changes(
            code=code_data,
            result=data,
            previous=previous_data,
            editable=editable,
            full_data=workflow_revision_commit.delta is None,
        )
        await self._reject_reserved_embed_names(
            project_id=project_id,
            stored=stored_data,
            previous=previous_data,
            editable=editable,
        )
        merged = self._merge_static_revision(
            code_revision.model_copy(
                update={"data": WorkflowRevisionData(**stored_data)}
            )
        )
        # The checks and the flags of a normal commit, on what the builder will run.
        candidate = self._build_revision_commit(
            workflow_revision_commit=WorkflowRevisionCommit(
                workflow_id=code_revision.workflow_id,
                workflow_variant_id=code_revision.workflow_variant_id,
                message=message,
                data=merged.data,
            ),
        )
        await self._reject_inconsistent_workflow_embeds(
            project_id=project_id, data=merged.data
        )
        candidate.data = stored_data

        # Before the first commit there is no stored head for the in-lock check to compare
        # with. A commit that only repeats the code version stores nothing, so it does not
        # create the rows or pin the harness kind.
        if not has_stored_head and self._canonical_revision_record(
            data=stored_changes(
                code=code_data,
                result=code_data,
                previous={},
                editable=editable,
                full_data=True,
            ),
            flags=None,
        ) == self._canonical_revision_record(data=stored_data, flags=None):
            return CommitOutcome(
                revision=head,
                status="no_change",
                warnings=[*warnings, _NO_CHANGE_WARNING],
            )

        await self.workflows_dao.ensure_static_workflow_rows(
            project_id=project_id,
            user_id=user_id,
            artifact_id=code_revision.workflow_id,
            variant_id=code_revision.workflow_variant_id,
            slug=code_revision.slug,
            name=code_revision.name,
        )

        base_revision_id = workflow_revision_commit.base_revision_id
        try:
            revision = await self.workflows_dao.commit_revision(
                project_id=project_id,
                user_id=user_id,
                revision_commit=candidate,
                # A base that is the code version means "no stored revision yet": the
                # first of two commits at once wins, and the second is a conflict.
                initial=base_revision_id is not None and not has_stored_head,
                expected_head_revision_id=(
                    base_revision_id if has_stored_head else None
                ),
                no_change_check=self._no_change_check(candidate=candidate),
            )
        except RevisionConflict as e:
            raise RevisionConflictError(
                base_revision_id=e.expected_head_revision_id,
                current_revision_id=e.current_head_revision_id,
            ) from e
        except InitialRevisionConflict as e:
            current = await self.fetch_workflow_revision(
                project_id=project_id,
                workflow_variant_ref=variant_ref,
                include_archived=False,
            )
            raise RevisionConflictError(
                base_revision_id=str(base_revision_id),
                current_revision_id=str(current.id) if current else None,
            ) from e
        except RevisionUnchanged:
            return CommitOutcome(
                revision=await self.fetch_workflow_revision(
                    project_id=project_id,
                    workflow_variant_ref=variant_ref,
                    include_archived=False,
                ),
                status="no_change",
                warnings=[*warnings, _NO_CHANGE_WARNING],
            )

        if not revision:
            return CommitOutcome(revision=None, status="committed", warnings=warnings)

        stored = WorkflowRevision(**revision.model_dump(mode="json"))
        await publish_revision_event(
            domain="workflow",
            action="commit",
            project_id=project_id,
            user_id=user_id,
            revision=stored,
            message=message,
        )
        return CommitOutcome(
            revision=self._merge_static_revision(stored),
            status="committed",
            warnings=warnings,
        )

    def _no_change_check(self, *, candidate: RevisionCommit):
        """The comparison the DAO runs against the head it holds the lock on.

        A closure rather than a value, because the row it compares against does not exist
        yet at this point: it is whatever the head turns out to be once the lock is taken.
        """

        def unchanged(stored_head: Optional[Revision]) -> bool:
            if stored_head is None:
                return False
            return self._canonical_revision_record(
                data=candidate.data,
                flags=candidate.flags,
            ) == self._canonical_revision_record(
                data=stored_head.data,
                flags=stored_head.flags,
            )

        return unchanged

    async def _is_no_change(
        self,
        *,
        project_id: UUID,
        head: Optional[WorkflowRevision],
        candidate: RevisionCommit,
    ) -> bool:
        """Whether committing ``candidate`` would store what the head already holds.

        The head side reads the STORED row, never the read view: the read path merges the
        artifact's flags in and infers `url` on top of what was written, so comparing
        against it would answer "changed" forever (contract commit-transaction.md 5.1).
        """
        if head is None or head.id is None:
            return False

        stored_head = await self.workflows_dao.fetch_revision(
            project_id=project_id,
            #
            revision_ref=Reference(id=head.id),
        )
        if stored_head is None:
            return False

        return self._canonical_revision_record(
            data=candidate.data,
            flags=candidate.flags,
        ) == self._canonical_revision_record(
            data=stored_head.data,
            flags=stored_head.flags,
        )

    @staticmethod
    def _canonical_revision_record(
        *,
        data: Optional[dict],
        flags: Optional[dict],
    ) -> dict:
        """The persisted pair that decides equality (contract commit-transaction.md 5.1).

        `flags` belongs in it because two revisions can hold equal data and different
        inferred flags; comparing data alone would answer `no_change` for a commit that
        does change behavior, and the new flags would never reach the database. The
        contract's recursive key sort needs no step here: python compares dicts by content,
        not by key order.

        A field that is absent, null, or an empty string is the same field: not set. The
        distinction has no meaning anywhere in a configuration, and keeping it produced a
        pointless revision. An agent with no stored instructions gets a workspace file
        holding only the platform-guidance block; copying it back strips to `""`, which
        differed from absent and wrote a revision that changed nothing a reader can see.

        Only the EQUALITY question changes. Nothing rewrites the stored tree, because a
        commit that quietly normalized what it was given would be the worse bug: a caller
        that sets a field to empty on purpose must still see exactly that stored.
        """
        return {
            "data": WorkflowsService._without_unset_fields(data) or None,
            "flags": flags or None,
        }

    @staticmethod
    def _without_unset_fields(node: Any) -> Any:
        """Drop object fields that are absent in every way a caller can express it.

        An object left holding nothing is dropped too, and that is what the round trip
        actually needs: a copied-back file sets `instructions.agents_md` to empty, so the
        field goes and `instructions` is left as `{}` where the head had no `instructions`
        at all.

        Applied to dict KEYS only. A list keeps its elements and its length, because an
        empty string inside a list is a positional value and dropping it would silently
        renumber the entries around it.
        """
        if isinstance(node, dict):
            cleaned = {}
            for key, value in node.items():
                if value is None:
                    continue
                if isinstance(value, str) and not value.strip():
                    continue
                value = WorkflowsService._without_unset_fields(value)
                if isinstance(value, dict) and not value:
                    continue
                cleaned[key] = value
            return cleaned
        if isinstance(node, list):
            return [WorkflowsService._without_unset_fields(entry) for entry in node]
        return node

    async def restore_masked_header_values(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        data: Any,
        artifact_id: Optional[UUID],
        variant_id: Optional[UUID],
        base_revision_id: Optional[UUID] = None,
    ) -> Any:
        """The commit's data with each masked header value replaced by the stored value.

        Read routes return header values masked, and an edit form sends them back. The
        stored value is looked up in the target variant's head, then in the revision the
        change was built on, then in every revision of the workflow (a new variant forked
        in the browser has no head yet). Only a value stored at the same place, under the
        same addresses and with the same header name is used. A mask
        that nothing resolves is refused (`MaskedHeaderValueError`). The simple edit paths
        call this before their first write, so a refusal leaves nothing half saved.
        """
        if data is None:
            return data
        dumped = (
            data
            if isinstance(data, dict)
            else data.model_dump(mode="json", exclude_none=True)
        )
        if not has_masked_revision_data(dumped):
            return data
        # Compared as a reader saw both, with the inferred `url`; it is not stored.
        shown = _with_read_url(dumped)

        priors: List[Any] = []
        for ref in (
            {"workflow_variant_ref": Reference(id=variant_id)} if variant_id else None,
            (
                {"workflow_revision_ref": Reference(id=base_revision_id)}
                if base_revision_id
                else None
            ),
        ):
            if ref is None:
                continue
            prior = await self.fetch_workflow_revision(project_id=project_id, **ref)
            if prior is not None and prior.data is not None:
                if artifact_id is None or prior.workflow_id == artifact_id:
                    priors.append(
                        _with_read_url(
                            prior.data.model_dump(mode="json", exclude_none=True)
                        )
                    )

        try:
            restored = restore_revision_data(shown, priors=priors)
        except MaskedHeaderValueError:
            if artifact_id is None:
                raise
            others = await self.workflows_dao.query_revisions(
                project_id=project_id,
                revision_query=RevisionQuery(),
                artifact_refs=[Reference(id=artifact_id)],
                read_scope=AgentReadScope(owner_user_id=user_id),
            )
            # One prior for all of them, so two different values behind the same mask
            # are refused rather than picked by order.
            restored = restore_revision_data(
                shown,
                priors=[
                    *priors,
                    [
                        # The DAO returns `data` as it is stored, a dict.
                        _with_read_url(revision.data)
                        for revision in others
                        if revision.data is not None
                    ],
                ],
            )
        if "url" not in dumped:
            restored.pop("url", None)
        return (
            restored if isinstance(data, dict) else type(data).model_validate(restored)
        )

    async def commit_workflow_revision(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_revision_commit: WorkflowRevisionCommit,
        #
        initial: bool = False,
        #
        emit: bool = True,
        #
        expected_head_revision_id: Optional[UUID] = None,
        #
        no_change_check=None,
        #
        platform_meta: bool = False,
        #
        first_agent_owner_user_id: Optional[UUID] = None,
        #
        refuse_agent: bool = False,
    ) -> Optional[WorkflowRevision]:
        """`refuse_agent` refuses a commit whose final data, after a delta, names the
        agent: the evaluator saves pass it.

        `first_agent_owner_user_id` is the owner the ownership rule gives the
        request. When it is set and the committed revision is an agent revision, an
        artifact that never had an agent revision before gets a project-visible
        access row owned by that user (multi-step creation)."""
        self._reject_static_slug(workflow_revision_commit.slug)
        # A static workflow's editable fields commit only through the checked commit.
        self._reject_static_id(
            workflow_revision_commit.workflow_id,
            workflow_revision_commit.workflow_variant_id,
            workflow_revision_commit.artifact_id,
            workflow_revision_commit.variant_id,
        )

        if workflow_revision_commit.delta is not None:
            resolution = await self._resolve_revision_delta(
                project_id=project_id,
                workflow_revision_commit=workflow_revision_commit,
            )
            workflow_revision_commit = resolution.commit

        if refuse_agent:
            reject_agent_uri(workflow_revision_commit.data)

        _revision_commit = self._build_revision_commit(
            workflow_revision_commit=workflow_revision_commit,
        )

        await self._reject_inconsistent_workflow_embeds(
            project_id=project_id,
            data=workflow_revision_commit.data,
        )

        if not _revision_commit.artifact_id:
            if not _revision_commit.variant_id:
                return None

            variant = await self.workflows_dao.fetch_variant(
                project_id=project_id,
                #
                variant_ref=Reference(id=_revision_commit.variant_id),
            )

            if not variant:
                return None

            _revision_commit.artifact_id = variant.artifact_id
            self._reject_static_id(_revision_commit.artifact_id)

        _revision_commit.data = await self.restore_masked_header_values(
            project_id=project_id,
            user_id=user_id,
            data=_revision_commit.data,
            artifact_id=_revision_commit.artifact_id,
            variant_id=_revision_commit.variant_id,
            base_revision_id=workflow_revision_commit.base_revision_id,
        )
        # The comparison runs on what is stored, so on the restored values, not the masks.
        if no_change_check is not None:
            no_change_check = self._no_change_check(candidate=_revision_commit)

        # No agent revision is stored without its drive keys; the first one creates the
        # agent's drive unless the configuration opts out through `home_drive`.
        if _agent_config(_revision_commit.data) is not None:
            # The stated drives are checked before the fill creates a drive, so a
            # refused commit leaves no drive behind. The fill's own entries follow the
            # rules by construction.
            await self.reject_unusable_agent_drives(
                project_id=project_id,
                data=_revision_commit.data,
                artifact_id=_revision_commit.artifact_id,
            )
            if self._dump_flags(_revision_commit.flags).get("is_agent"):
                _revision_commit.data = await self.fill_agent_revision_drives(
                    project_id=project_id,
                    artifact_id=_revision_commit.artifact_id,
                    data=_revision_commit.data,
                    create_missing=True,
                    user_id=user_id,
                    first_agent_owner_user_id=first_agent_owner_user_id,
                )
                # The no-change comparison runs on what is stored: the filled data, so
                # a commit whose fill attached a drive is never answered `no_change`.
                if no_change_check is not None:
                    no_change_check = self._no_change_check(candidate=_revision_commit)

        revision = await self.workflows_dao.commit_revision(
            project_id=project_id,
            user_id=user_id,
            #
            revision_commit=_revision_commit,
            #
            initial=initial,
            #
            expected_head_revision_id=expected_head_revision_id,
            #
            no_change_check=no_change_check,
            platform_meta=platform_meta,
        )

        if not revision:
            return None

        _workflow_revision = WorkflowRevision(
            **revision.model_dump(mode="json"),
        )

        await self._ensure_first_agent_access(
            project_id=project_id,
            revision=_workflow_revision,
            owner_user_id=first_agent_owner_user_id,
        )

        if emit:
            await publish_revision_event(
                domain="workflow",
                action="commit",
                project_id=project_id,
                user_id=user_id,
                revision=_workflow_revision,
                message=workflow_revision_commit.message,
            )

        return await self._normalize_revision_for_read(
            project_id=project_id,
            revision=_workflow_revision,
        )

    async def _ensure_first_agent_access(
        self,
        *,
        project_id: UUID,
        revision: WorkflowRevision,
        owner_user_id: Optional[UUID],
    ) -> None:
        if owner_user_id is None or revision.id is None:
            return
        if not (revision.flags and revision.flags.is_agent):
            return
        artifact_id = revision.artifact_id or revision.workflow_id
        if artifact_id is None:
            return
        if await self.workflows_dao.ensure_first_agent_access(
            project_id=project_id,
            artifact_id=artifact_id,
            revision_id=revision.id,
            owner_user_id=owner_user_id,
        ):
            await invalidate_sharing_caches(
                project_id=project_id, artifact_ids=[artifact_id]
            )

    def _build_revision_commit(
        self,
        *,
        workflow_revision_commit: WorkflowRevisionCommit,
    ) -> RevisionCommit:
        """Enrich the commit's data and derive the flags that would be stored with it.

        Pure and free of I/O, so the no-change comparison can build the candidate and the
        insert can build it again without either owning a private copy of the enrichment
        (contract commit-transaction.md 4).
        """
        # A snippet (skill) is non-runnable content: strip every execution-surface field, only uri +
        # parameters survive. Holds even if a caller posts the skill uri under a normal slug.
        data = normalize_snippet_data(workflow_revision_commit.data)
        if data and data.uri and not data.url:
            _, kind, _, _ = parse_uri(data.uri)
            if kind != "builtin":
                path = infer_url_from_uri(data.uri)
                if path:
                    data = data.model_copy(
                        update={"url": env.agenta.services_url.rstrip("/") + path}
                    )

        self._reject_non_embeddable_workflow_embeds(data)

        if data and data.uri:
            interface = retrieve_interface(data.uri)
            current_schemas = data.schemas or {}
            schemas_dict = (
                current_schemas
                if isinstance(current_schemas, dict)
                else current_schemas.model_dump(mode="json", exclude_none=True)
            )

            if interface and interface.schemas:
                iface_schemas = (
                    interface.schemas
                    if isinstance(interface.schemas, dict)
                    else interface.schemas.model_dump(mode="json", exclude_none=True)
                )
                if "parameters" not in schemas_dict and "parameters" in iface_schemas:
                    schemas_dict["parameters"] = iface_schemas["parameters"]
                if "outputs" not in schemas_dict and "outputs" in iface_schemas:
                    schemas_dict["outputs"] = iface_schemas["outputs"]

            if data.parameters is not None:
                inferred_outputs = infer_outputs_schema(
                    uri=data.uri,
                    parameters=data.parameters,
                )
                if inferred_outputs is not None:
                    schemas_dict["outputs"] = inferred_outputs

            if schemas_dict:
                data = data.model_copy(update={"schemas": JsonSchemas(**schemas_dict)})

        # Here, and not only on the checked commit, because every writer (the builder's
        # tool, the commit endpoint, simple application and workflow create/edit) builds
        # its revision through this method.
        _reject_unrunnable_agent(
            data,
            is_builder=is_builder_agent(
                workflow_revision_commit.workflow_id
                or workflow_revision_commit.artifact_id
            ),
        )

        _revision_slug = workflow_revision_commit.slug or uuid4().hex[-12:]
        return RevisionCommit(
            **workflow_revision_commit.model_dump(
                mode="json",
                exclude_none=True,
                exclude={"flags", "data", "slug", "base_revision_id"},
            ),
            slug=_revision_slug,
            flags=self._dump_stored_revision_flags(
                self._revision_flags_from_any(
                    infer_flags_from_data(
                        flags=workflow_revision_commit.flags,
                        data=data,
                        slug=_revision_slug,
                    )
                )
            )
            or None,
            data=data.model_dump(mode="json", exclude_none=True) if data else None,
        )

    async def _resolve_revision_delta(
        self,
        *,
        project_id: UUID,
        workflow_revision_commit: WorkflowRevisionCommit,
        scope_policy=None,
        preview: bool = False,
        agent_context: bool = False,
    ) -> "DeltaResolution":
        """Resolve a delta commit into a full-data commit against the variant's head.

        Both delta forms go through the change-set engine, which owns the exclusivity rule
        (contract change-set.md 3.3) and every refusal either form can earn.

        ``preview`` is for a caller that resolves a delta to RUN it and never to store it,
        which today is `test_run`. It drops the requirement that an ordered delta carry a
        base revision id. That id is a precondition on a write, and a preview performs
        none. A base id the caller does supply is still checked, because a preview built on
        a head that moved is not the preview the caller asked for.
        """
        variant_id = (
            workflow_revision_commit.workflow_variant_id
            or workflow_revision_commit.variant_id
        )
        current = await self.fetch_workflow_revision(
            project_id=project_id,
            workflow_variant_ref=Reference(id=variant_id),
            include_archived=False,
        )
        base = (
            current.data.model_dump(mode="json", exclude_none=True)
            if current and current.data
            else {}
        )

        # TODO(S1b-lock lane): best effort until the check moves inside the DAO's locked
        # region; the read and the insert are still two transactions. See
        # docs/design/agent-config-editing/notes/dao-lock-impact.md.
        self._check_base_revision(
            workflow_revision_commit=workflow_revision_commit,
            current=current,
            require_base=not preview,
        )

        # The delta applies to the head as a reader sees it, with header values masked,
        # and stored values are kept only under the same addresses.
        resolved, message, warnings = self._apply_delta(
            base=mask_revision_data(base),
            workflow_revision_commit=workflow_revision_commit,
            scope_policy=scope_policy,
            agent_context=agent_context,
        )
        shown = mask_typed_revision_data(resolved)
        resolved = restore_revision_data(resolved, priors=[base])

        return DeltaResolution(
            shown_data=WorkflowRevisionData(**shown),
            commit=workflow_revision_commit.model_copy(
                update={
                    "data": WorkflowRevisionData(**resolved),
                    "delta": None,
                    "message": message,
                }
            ),
            head=current,
            warnings=warnings,
        )

    def _check_base_revision(
        self,
        *,
        workflow_revision_commit: WorkflowRevisionCommit,
        current: Optional[WorkflowRevision],
        require_base: bool = True,
    ) -> None:
        """Refuse a commit built on a base that is no longer the head.

        An ordered delta requires the base id, because its anchors are only meaningful
        against the revision the caller read. A legacy delta keeps it optional so shipped
        playbooks are unaffected. ``require_base`` is false only for a preview, which
        stores nothing and so has no write for the id to protect.
        """
        delta = workflow_revision_commit.delta
        is_ordered = delta is not None and delta.operations is not None
        base_revision_id = workflow_revision_commit.base_revision_id

        if base_revision_id is None:
            if is_ordered and require_base:
                raise ChangeSetError(
                    Reason.INVALID_DELTA,
                    "an ordered delta needs `base_revision_id`: the revision you read.",
                )
            return

        head_id = current.id if current else None
        if head_id is not None and str(head_id) != str(base_revision_id):
            raise RevisionConflictError(
                base_revision_id=str(base_revision_id),
                current_revision_id=str(head_id),
                current_revision_version=getattr(current, "version", None),
            )

    def _apply_delta(
        self,
        *,
        base: dict,
        workflow_revision_commit: WorkflowRevisionCommit,
        scope_policy=None,
        agent_context: bool = False,
    ) -> tuple[dict, Optional[str], List[CommitWarning]]:
        """Run either delta form through the engine, plus the wrapper-owned jobs.

        The engine classifies the form, so a delta carrying both arms is refused rather
        than silently losing one of them, and the legacy arm earns the same marker,
        scope, and unique-name refusals the ordered arm does.

        ``agent_context`` gates the three transformations that exist FOR THE AGENT, and
        gates nothing else. They were unconditional, so the general commit path (the
        playground's own save, the SDK, applications and evaluators) silently inherited
        agent policy it never asked for: its selectors were rewritten, a `tools` list
        holding a platform entry was refused, and a caller's own commit message was
        replaced by a derived one. Audit leaks C24, C25, C26 and C43.

        Scope ENFORCEMENT is deliberately NOT gated here. It travels as `scope_policy`
        into the engine, which sees the RESULT of an operation; a check at this level sees
        only what the caller named, and an operation that writes an ancestor object can
        change a refused path without naming it.
        """
        # `exclude_unset` and not `exclude_none`: an explicit `"value": null` is a value
        # the contract writes, and dropping it would report a missing value instead.
        delta = (
            workflow_revision_commit.delta.model_dump(mode="json", exclude_unset=True)
            if workflow_revision_commit.delta is not None
            else {}
        )
        is_ordered = delta.get("operations") is not None

        operations: list = delta.get("operations") or []
        warnings: list = []  # engine warnings; typed at the return
        if is_ordered and agent_context:
            # Forgives the two unambiguous selector mistakes and says so. A model makes
            # them; a caller writing operations by hand gets its target back unchanged and
            # a precise refusal if it is wrong, which is what a program wants.
            operations, warnings = normalize_operations(delta["operations"])
            delta = {**delta, "operations": operations}

        # The scope is the caller's: an agent's tools are confined to `parameters.agent`
        # (read-config.md 11.2), so they pass AGENT_COMMIT_SCOPE or
        # OTHER_AGENT_COMMIT_SCOPE.
        result = apply_change_set(
            base,
            delta,
            scope_policy,
            validate=_validate_persisted_shape,
        )
        warnings = warnings + list(result.warnings)

        # The build kit is injected for an agent's run and is not part of its stored
        # configuration, so an agent committing one is committing the playground's own
        # tools. Rejection beats silent stripping: the spike showed that errors teach.
        # Only the agent has a build kit, so only the agent is checked for it.
        if agent_context:
            offenders = find_platform_tool_entries(result.data)
            if offenders:
                raise ChangeSetError(
                    Reason.PLATFORM_TOOL_NOT_COMMITTABLE,
                    PLATFORM_TOOL_REJECTION.format(names=", ".join(offenders)),
                    entries=offenders,
                )

        # Derived for the agent, because free text was the site of every measured
        # argument-corruption failure. A human or an SDK caller writes its own message and
        # keeps it: replacing that was the leak, not the derivation.
        message = (
            derive_commit_message(operations)
            if is_ordered and agent_context
            else workflow_revision_commit.message
        )
        # The engine speaks its own dataclass. The typed model is what leaves the service.
        return result.data, message, [CommitWarning(**w.to_dict()) for w in warnings]

    async def log_workflow_revisions(
        self,
        *,
        project_id: UUID,
        #
        workflow_revisions_log: WorkflowRevisionsLog,
        #
        include_archived: Optional[bool] = False,
    ) -> List[WorkflowRevision]:
        _revisions_log = RevisionsLog(
            **workflow_revisions_log.model_dump(mode="json"),
        )

        revisions = await self.workflows_dao.log_revisions(
            project_id=project_id,
            #
            revisions_log=_revisions_log,
            #
            include_archived=include_archived,
        )

        _workflow_revisions = []

        # Fetch each distinct workflow once, not once per revision. `revisions` is the
        # plain git Revision DTO here (artifact_id), not yet the WorkflowRevision alias.
        workflows_by_id: Dict[UUID, Optional[Workflow]] = {}
        for revision in revisions:
            if revision.artifact_id not in workflows_by_id:
                workflows_by_id[revision.artifact_id] = await self.fetch_workflow(
                    project_id=project_id,
                    #
                    workflow_ref=Reference(id=revision.artifact_id),
                    #
                    include_archived=include_archived,
                )

        for revision in revisions:
            _workflow_revisions.append(
                await self._normalize_revision_for_read(
                    project_id=project_id,
                    revision=WorkflowRevision(
                        **revision.model_dump(mode="json"),
                    ),
                    include_archived=include_archived,
                    workflow=workflows_by_id[revision.artifact_id],
                )
            )

        return _workflow_revisions

    async def archive_workflow_revision(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_revision_id: UUID,
    ) -> Optional[WorkflowRevision]:
        await self._reject_static_revision_write(
            project_id=project_id, revision_id=workflow_revision_id
        )

        revision = await self.workflows_dao.archive_revision(
            project_id=project_id,
            user_id=user_id,
            #
            revision_id=workflow_revision_id,
        )

        if not revision:
            return None

        _workflow_revision = WorkflowRevision(
            **revision.model_dump(mode="json"),
        )

        return await self._normalize_revision_for_read(
            project_id=project_id,
            revision=_workflow_revision,
        )

    async def unarchive_workflow_revision(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_revision_id: UUID,
    ) -> Optional[WorkflowRevision]:
        await self._reject_static_revision_write(
            project_id=project_id, revision_id=workflow_revision_id
        )

        revision = await self.workflows_dao.unarchive_revision(
            project_id=project_id,
            user_id=user_id,
            #
            revision_id=workflow_revision_id,
        )

        if not revision:
            return None

        _workflow_revision = WorkflowRevision(
            **revision.model_dump(mode="json"),
        )

        return await self._normalize_revision_for_read(
            project_id=project_id,
            revision=_workflow_revision,
        )

    # workflow services --------------------------------------------------------

    async def _restore_inline_header_masks(
        self,
        *,
        project_id: UUID,
        request: WorkflowServiceRequest,
        envelope: RunEnvelope,
    ) -> None:
        """Put the stored value in place of each masked header value of the inline
        `parameters`, for a caller who may edit the workflow.

        Reads return stored header values masked, so a client that runs a configuration
        it read, changed or not, sends the masks back. The stored value comes only from
        the revision that the request's references name in this project and that is on the
        request (its address is the one the run goes to), under the rule of a save: the
        same place, addresses, header name and mask (`restore_revision_data`). Any other
        mask is refused (`MaskedHeaderValueError`, a 400), so a mask is never sent to a
        server as a header value.
        """
        data = getattr(request, "data", None)
        if not data:
            return
        revision = getattr(data, "revision", None)
        if isinstance(revision, dict):
            # A revision may come without the `data` level (`_get_revision_data`).
            restore_revision_data(revision.get("data", revision), priors=[])
        parameters = getattr(data, "parameters", None)
        if not parameters or not has_masked_revision_data({"parameters": parameters}):
            return

        stored = await self._editable_revision_data_on_request(
            project_id=project_id, request=request, envelope=envelope
        )
        data.parameters = restore_revision_data(
            {**(stored or {}), "parameters": parameters},
            priors=[stored] if stored else [],
        )["parameters"]

    async def _editable_revision_data_on_request(
        self,
        *,
        project_id: UUID,
        request: WorkflowServiceRequest,
        envelope: RunEnvelope,
    ) -> Optional[Dict[str, Any]]:
        """The stored data of the revision the references name, when the request carries
        that same data and the run's principal may edit the workflow. Else `None`."""
        on_request = request.data.revision if request.data else None
        if not isinstance(on_request, dict) or not request.references:
            return None
        # An own read: the revision on the request can also come from the caller.
        revision = await self._ensure_request_revision(
            project_id=project_id,
            request=WorkflowServiceRequest(
                references=dict(request.references), selector=request.selector
            ),
        )
        if revision is None or revision.data is None or revision.workflow_id is None:
            return None
        if on_request.get("data") != revision.data.model_dump(mode="json"):
            return None
        decision = await get_access_service().decide(
            authority=envelope.authority,
            principal=envelope.authority.principal,
            action=Permission.EDIT_WORKFLOWS,
            resource=ResourceRef(kind=ResourceKind.AGENT, id=str(revision.workflow_id)),
            context=envelope.context,
        )
        if not decision.allowed:
            return None
        return revision.data.model_dump(mode="json", exclude_none=True)

    async def _prepare_invoke(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        request: WorkflowServiceRequest,
        envelope: RunEnvelope,
        run_deadline: Optional[RunDeadline],
        admitted_agent_id: Optional[UUID] = None,
    ) -> tuple[str, Optional[str]]:
        """Shared invoke prelude for batch + detached: auth + ref-resolution + service URL.

        Centralizes the security-sensitive steps (project lookup, secret-token signing,
        ref→revision resolution, service_url derivation) so the batch and detached paths can
        never drift on auth or resolution. Returns ``(credentials, service_url)``; the missing
        service_url case is left to the caller (batch returns a 400 body; detached raises).
        `admitted_agent_id` is the agent `RunAdmission.admit_request` resolved for this
        request, so the `run_agent_id` claim costs no second read of the references.
        `run_deadline` is the run credential deadline and key of the caller when a run
        credential starts this run as its child (`run_deadline_of_request`, or
        `parent_run_deadline` of a stored envelope), so the child's credential never
        expires after its parent's and keeps its key. `None` when the API starts the run
        for a user, a trigger or a worker: the run gets its own deadline.
        """
        project = await get_project_by_id(
            project_id=str(project_id),
        )

        gateway_run_id = uuid4().hex

        request.meta = {**(request.meta or {}), "gateway_run_id": gateway_run_id}

        caller_supplied_config = _caller_supplied_config(request)

        resolved_revision = await self._ensure_request_revision(
            project_id=project_id,
            request=request,
        )
        await self._restore_inline_header_masks(
            project_id=project_id,
            request=request,
            envelope=envelope,
        )

        revision_data = self._get_revision_data(request=request)
        service_url = self._get_service_url(revision_data=revision_data)

        if caller_supplied_config and is_agent_uri(
            revision_data.uri if revision_data else None
        ):
            await _require_edit_workflows_for_agent_config(envelope=envelope)

        is_platform_service = self._is_platform_service_url(service_url)
        if (
            not env.agenta.unsandboxed_code_allowed
            and is_platform_service
            and service_url
            and revision_data is not None
        ):
            target_kind = _platform_sandbox_kind(service_url, revision_data.uri)
            refusal = None
            if target_kind == "agent":
                parameters = (
                    (request.data and request.data.parameters)
                    or revision_data.parameters
                    or {}
                )
                agent = parameters.get("agent")
                template = agent if isinstance(agent, dict) else parameters
                sandbox = template.get("sandbox")
                kind = sandbox.get("kind") if isinstance(sandbox, dict) else None
                provider = str(kind or env.runner.default_sandbox_provider).lower()
                # The SDK resolves embeds after this check. Only ancestors of
                # sandbox.kind can replace it (skill embeds are independent).
                if any(
                    _is_embed(value) for value in (parameters, agent, sandbox, kind)
                ):
                    refusal = "unresolved embed in agent sandbox configuration"
                elif provider not in ("daytona", "inprocess"):
                    refusal = (
                        f"agent sandbox.kind={provider!r} "
                        f"(AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER={env.runner.default_sandbox_provider!r})"
                    )
            elif target_kind == "code":
                runner = env.agenta.services.code.sandbox_runner
                if runner.lower() != "daytona":
                    refusal = f"AGENTA_SERVICES_CODE_SANDBOX_RUNNER={runner!r}"
            elif target_kind == "unknown":
                refusal = "neither the service URL nor the URI names a known workflow"

            if refusal:
                log.warning(
                    "Invoke refused with AGENTA_UNSANDBOXED_CODE_ALLOWED=false: %s",
                    refusal,
                )
                raise WorkflowSandboxRefused()

        # The grant lets the run's vault reads receive write-only secret values in
        # plaintext. It normally rides the credential `/access/permissions/check` re-mints,
        # but a service running with auth middleware disabled uses this token directly.
        # Only the operator's own services URL may receive it: a revision's `url` is tenant
        # data, and a token sent there is a token the tenant holds.
        # The run credential carries the caller's envelope. A detached run names its
        # runner turn (`meta.run_id`) in the run context.
        run_id = (request.meta or {}).get("run_id")
        if run_id is not None and envelope.context.run_id != str(run_id):
            envelope = envelope.model_copy(
                update={
                    "context": envelope.context.model_copy(
                        update={"run_id": str(run_id)}
                    )
                }
            )

        # Workers have no request memo. Both sharing checks read the channel
        # binding's creator from the principal record cached there.
        with request_memo_scope():
            # The token's user is the run's acting user, derived from its authority, so it
            # never pairs one principal with another user's identity (an approver, the
            # creator of a stored row). `user_id` stays the audit user of this call.
            acting_user_id = await get_access_service().acting_user_id(
                authority=envelope.authority
            )
            if acting_user_id is None:
                principal = envelope.authority.principal
                log.warning(
                    "[access] run credential denied",
                    project_id=str(project_id),
                    principal_kind=principal.kind.value,
                    principal_id=str(principal.id),
                    action="issue_run_credential",
                    reason="principal_inactive",
                )
                raise MissingPrincipal("The run's principal is not active")

            run_agent_id = await self.resolve_run_agent_id(
                project_id=project_id,
                envelope=envelope,
                references=getattr(request, "references", None),
                resolved_revision=resolved_revision,
                admitted_agent_id=admitted_agent_id,
                session_id=request.session_id,
            )
            run_session_id = await bind_run_session(
                envelope=envelope,
                session_id=request.session_id,
            )

        if run_agent_id is not None:
            # Before the runner signs the run's drives.
            await self.ensure_static_agent_drive(
                project_id=project_id, envelope=envelope, artifact_id=run_agent_id
            )

        run_configuration_digest = await self._finalize_saved_agent(
            project_id=project_id,
            request=request,
            run_id=gateway_run_id,
            is_platform_service=is_platform_service,
            envelope=envelope,
            acting_user_id=acting_user_id,
        )

        secret_token = await sign_secret_token(
            user_id=str(acting_user_id),
            project_id=str(project_id),
            organization_id=str(project.organization_id),
            gateway_run_id=gateway_run_id if is_platform_service else None,
            grants=self._service_grants(service_url),
            audience=self._service_audience(service_url),
            envelope=envelope,
            # The accounts of the revision's "user" items, for the run person: one read,
            # and none for a revision without "user" items or a non-platform service URL.
            run_accounts=(
                await sign_run_accounts(
                    envelope=envelope,
                    items=user_items_of_revision(revision_data),
                    artifact_id=(
                        resolved_revision.workflow_id
                        if resolved_revision is not None
                        else _artifact_id_of_references(
                            getattr(request, "references", None)
                        )
                    ),
                )
                if is_platform_service
                else None
            ),
            run_agent_id=run_agent_id,
            run_session_id=run_session_id,
            run_deadline=run_deadline,
            run_configuration_digest=run_configuration_digest,
        )

        credentials = f"Secret {secret_token}"

        await self._stamp_session_context(
            project_id=project_id,
            request=request,
            revision_data=revision_data,
        )

        return credentials, service_url

    async def _finalize_saved_agent(
        self,
        *,
        project_id: UUID,
        request: WorkflowServiceRequest,
        run_id: str,
        is_platform_service: bool,
        envelope: RunEnvelope,
        acting_user_id: UUID,
    ) -> Optional[str]:
        """Put a saved agent on the request as the service will run it, and return its
        digest for the run credential. `None` when the request does not run an agent
        revision this process read itself, runs one saved as an evaluator, or runs it with
        its embeds unresolved: the service then asks for `edit_workflows`.

        For a platform service the defaults and the embeds are filled here, because the
        service computes the digest after both. A service at another URL gets the
        revision as it is stored.
        """
        server = _server_revision(request)
        if server is None or not is_agent_uri(server.revision.data.uri):
            return None
        # Saved as an evaluator, with `edit_evaluators` only.
        if server.revision.flags and server.revision.flags.is_evaluator:
            return None

        data = WorkflowRevisionData(**copy.deepcopy(server.content["data"]))
        if is_platform_service:
            data = seed_empty_parameters_from_configuration(data)
            if (request.flags or {}).get("resolve", True) and may_hold_embed(
                data.parameters
            ):
                resolved = await self._resolve_agent_embeds(
                    project_id=project_id,
                    parameters=data.parameters,
                    envelope=envelope,
                    acting_user_id=acting_user_id,
                )
                if resolved is None:
                    return None
                data.parameters = resolved
                # The configuration is final: the service must not resolve it again.
                request.flags = {**(request.flags or {}), "resolve": False}
        content = {"data": data.model_dump(mode="json")}
        _embed_server_revision(
            request=request, revision=server.revision, content=content
        )

        references = request.references or {}
        if not _names_exactly(references=references, revision=server.revision):
            return None
        # With `flags.resolve` off the embeds stay raw, and the agent runs without the
        # limits they hold. That is not the saved configuration.
        if _holds_embed_to_resolve(data):
            return None

        return run_configuration_digest(
            revision=content["data"],
            parameters=data.parameters,
            references=references,
            run_id=run_id,
        )

    async def _resolve_agent_embeds(
        self,
        *,
        project_id: UUID,
        parameters: Any,
        envelope: RunEnvelope,
        acting_user_id: UUID,
    ) -> Optional[Dict[str, Any]]:
        """The parameters with their embeds resolved. `None` when they do not resolve:
        the service then tries, and reports the refusal to the caller as before.

        An embed resolves only for a principal who may read it. That is the run's
        principal: a worker has no request, and a queued message can start inside
        another person's request."""
        if not self.embeds_service:
            return None
        token = set_request_access(
            RequestAccess(
                principal=envelope.authority.principal,
                authority=envelope.authority,
                credential_kind=RequestCredentialKind.RUN_CREDENTIAL,
                acting_user_id=acting_user_id,
                envelope=envelope,
            )
        )
        try:
            result = await self.resolve_workflow_revision(
                project_id=project_id,
                workflow_revision=WorkflowRevision(
                    data=WorkflowRevisionData(parameters=parameters)
                ),
            )
        except (EmbedError, ValueError) as error:
            # A malformed embed raises a plain `ValueError`.
            log.info("[WORKFLOWS] agent embeds not resolved: %s", error)
            return None
        finally:
            reset_request_access(token)
        return result[0].data.parameters if result else None

    async def _stamp_session_context(
        self,
        *,
        project_id: UUID,
        request: WorkflowServiceRequest,
        revision_data: Optional[WorkflowRevisionData],
    ) -> None:
        """Put the agent's name, the session's name, and the first-turn flag on ``request.meta``.

        The platform prompt tells the agent to rename itself only while its name is a placeholder
        and to name the session once at the start. It could follow neither rule, because the run
        carried none of the three facts.

        This stamp does NOT cover playground traffic, and never did. The playground posts a turn
        straight to the agent service at ``{origin}/services/agent/v0/invoke``, which traefik
        routes past the API, so this prelude never runs for a UI turn (issue #6661). What it
        covers is the runs the API itself proxies: a HITL resume and a trigger fire, through
        ``invoke_workflow`` and ``invoke_workflow_detached``.

        The current agent service no longer reads this blob. It resolves the same three facts
        itself, in ``agenta.sdk.agents.platform.session_context``, because a service cannot tell
        this stamp apart from a forged copy in its own request body. The stamp remains the wire
        contract for a workflow service built on an SDK that predates that resolution, so a
        rolling deploy keeps working; the drop below still applies on every API path.

        Server-owned. A caller-supplied ``session_context`` is dropped first and replaced by
        what the server reads, never merged: it names the agent to itself, and a client must
        not be able to tell the agent it is already named. The drop happens before any read,
        so a read that fails leaves the key absent rather than leaving the client's version
        in place.

        Every fact is optional and ``None`` means UNKNOWN, not "no". Only a run with no
        session id asserts ``first_turn`` as a fact: that run opens a fresh session, so it is
        the first turn and the session has no name yet. A run that carries a session id but
        has no resolver installed knows nothing about that session, and says so.

        Gated to agent runs by the revision URI, so an evaluation batch over an LLM workflow
        pays nothing. Failures are swallowed: this shapes prompt text, and a session row that
        cannot be read must degrade to today's prompt rather than fail the run.
        """
        if request.meta:
            request.meta.pop("session_context", None)
        if revision_data is None:
            return
        _, _, key, _ = (
            parse_uri(revision_data.uri) if revision_data.uri else (None,) * 4
        )
        if key != "agent":
            return

        session_name: Optional[str] = None
        first_turn: Optional[bool] = None
        session_id = request.session_id
        try:
            agent_name = await self._resolve_agent_name(
                project_id=project_id,
                request=request,
            )
            if session_id is None:
                # No session id: this run opens a fresh session. First turn, no name.
                first_turn = True
            elif self._session_context_resolver is not None:
                session_name, first_turn = await self._session_context_resolver(
                    project_id=project_id,
                    session_id=session_id,
                )
            # A session id with no resolver installed: both facts stay unknown. Claiming
            # "unnamed, first turn" here would tell an already named session to name itself.
        # Prompt text, never a run-breaking read: degrade to today's prompt.
        except Exception as e:  # noqa: BLE001
            log.warning(
                "[WORKFLOWS] session context unavailable for "
                f"session={request.session_id}: {e}"
            )
            return

        request.meta = {
            **(request.meta or {}),
            "session_context": {
                "agent_name": agent_name,
                "session_name": session_name,
                "first_turn": first_turn,
            },
        }

    async def _resolve_agent_name(
        self,
        *,
        project_id: UUID,
        request: WorkflowServiceRequest,
    ) -> Optional[str]:
        """The workflow artifact's display name. That is what `rename_agent` renames.

        `rename_agent` targets the artifact (`PUT /api/workflows/{workflow_id}` bound to
        `$ctx.workflow.artifact.id`), so the artifact's name is the agent's name, not the
        revision's. No new query in the steady state: `fetch_workflow` serves the artifact from
        the same 60-second cache the read path already fills.
        """
        reference = (request.references or {}).get("workflow")
        artifact_id = (
            reference.get("id")
            if isinstance(reference, dict)
            else getattr(reference, "id", None)
        )
        if not artifact_id:
            return None
        workflow = await self.fetch_workflow(
            project_id=project_id,
            workflow_ref=Reference(id=artifact_id),
        )
        return workflow.name if workflow else None

    async def invoke_workflow(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        request: WorkflowServiceRequest,
        envelope: RunEnvelope,
        run_deadline: Optional[RunDeadline],
        #
        timeout: float = 60.0,
        admitted_agent_id: Optional[UUID] = None,
        **kwargs,
    ) -> Union[
        WorkflowServiceBatchResponse,
        WorkflowServiceStreamResponse,
    ]:
        if await self._resume_pending_session_continuation(
            project_id=project_id, request=request
        ):
            return WorkflowServiceBatchResponse(
                status=WorkflowServiceStatus(
                    type="https://agenta.ai/docs/errors#continuation-resumed",
                    code=409,
                    message=(
                        "A durable approval continuation already owns this session; "
                        "it was redelivered instead of starting a competing turn."
                    ),
                )
            )
        caller_supplied_config = _caller_supplied_config(request)
        caller_had_pinned_ref = has_pinned_revision_reference(request.references)

        credentials, service_url = await self._prepare_invoke(
            project_id=project_id,
            user_id=user_id,
            request=request,
            envelope=envelope,
            run_deadline=run_deadline,
            admitted_agent_id=admitted_agent_id,
        )

        if not service_url:
            return WorkflowServiceBatchResponse(
                status=WorkflowServiceStatus(
                    type="https://agenta.ai/docs/errors#v1:api:workflow-service-url-missing",
                    code=400,
                    message="Workflow revision has no runnable service URL.",
                )
            )

        payload = request.model_dump(
            mode="json",
            exclude_none=True,
        )
        revision_data = self._get_revision_data(request=request)
        if (
            not caller_supplied_config
            and caller_had_pinned_ref
            and self._is_platform_service_url(service_url)
            and revision_data is not None
            and is_code_execution_uri(revision_data.uri)
            and isinstance(payload.get("data"), dict)
        ):
            # Keep stored code evaluators by-reference on the wire so the services
            # container fetches the pinned revision itself instead of treating the
            # API-embedded revision as untrusted inline code. Only for the platform
            # services: a service at another URL gets a callback credential that cannot
            # read revisions, so it keeps the configuration inline.
            payload["data"].pop("revision", None)
            payload["data"].pop("parameters", None)

        try:
            _response, _body = await self._post_service_json(
                url=f"{service_url}/invoke",
                credentials=credentials,
                payload=payload,
                timeout=timeout,
                project_id=project_id,
            )
        except EgressRefusedError as error:
            return WorkflowServiceBatchResponse(
                status=WorkflowServiceStatus(
                    type="https://agenta.ai/docs/errors#v1:api:workflow-service-url-refused",
                    code=400,
                    message=f"Workflow service URL was refused: {error.relay_detail}",
                )
            )

        return self._coerce_invoke_response(
            response=_response,
            body=_body,
        )

    async def invoke_workflow_detached(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        request: WorkflowServiceRequest,
        envelope: RunEnvelope,
        #
        run_id: Optional[str] = None,
        control_command_id: Optional[UUID] = None,
        strict_start: bool = False,
        admitted_agent_id: Optional[UUID] = None,
        keep_session_warm: bool = False,
    ) -> WorkflowServiceDetachedResponse:
        """Fire-and-forget invoke: stream the service and return on the started handshake.

        Shares the batch path's prelude (``_prepare_invoke``) so auth + ref-resolution are
        identical, then streams ``/invoke`` and returns on the FIRST NDJSON record without
        draining (``_stream_service_started``). The runner owns the run thereafter (alive
        watchdog + producer-driven transcript ingest). ``run_id``/``project_id`` ride the
        request ``meta`` so the deployed workflow service threads them onto the runner wire
        (Foundation B) and the runner can prove alive-lock ownership on heartbeat.

        ``keep_session_warm`` sets ``flags.detached``. It tells the runner that this call closes
        the stream on purpose after the first record, so the close does not count as a lost
        client and the session's sandbox can park for the next message.
        """
        run_id = run_id or str(uuid4())
        if keep_session_warm:
            request.flags = {**(request.flags or {}), "detached": True}

        # Thread the coordination ids through `meta` so the workflow service forwards them onto
        # the runner wire (`runId`/`projectId`); merged, not overwritten.
        meta = dict(request.meta or {})
        meta["run_id"] = run_id
        meta["project_id"] = str(project_id)
        if control_command_id is not None:
            meta["control_command_id"] = str(control_command_id)
        request.meta = meta

        try:
            with before_start_is_sent():
                credentials, service_url = await self._prepare_invoke(
                    project_id=project_id,
                    user_id=user_id,
                    request=request,
                    envelope=envelope,
                    run_deadline=envelope.context.parent_run_deadline,
                    admitted_agent_id=admitted_agent_id,
                )
        except RunCredentialDeadlineReached as error:
            if envelope.context.parent_run_deadline is None:
                raise
            raise ParentRunExpired() from error

        if not service_url:
            raise WorkflowServiceUrlMissing()

        payload = request.model_dump(
            mode="json",
            exclude_none=True,
        )

        return await self._stream_service_started(
            url=f"{service_url}/invoke",
            credentials=credentials,
            payload=payload,
            run_id=run_id,
            strict_first_record=strict_start or bool(meta.get("control_command_id")),
            project_id=project_id,
        )

    async def resolve_workflow_revision(
        self,
        *,
        project_id: UUID,
        #
        workflow_ref: Optional[Reference] = None,
        workflow_variant_ref: Optional[Reference] = None,
        workflow_revision_ref: Optional[Reference] = None,
        #
        workflow_revision: Optional["WorkflowRevision"] = None,
        #
        max_depth: int = 10,
        max_embeds: int = 100,
        error_policy: str = "exception",
        #
        include_archived: Optional[bool] = True,
    ) -> Optional[tuple["WorkflowRevision", "ResolutionInfo"]]:
        """
        Fetch and resolve a workflow revision with embedded references.

        Resolves embedded workflow and environment references within the
        workflow revision's configuration data.

        When `workflow_revision` is provided, skips the fetch step and resolves
        its data inline. Only revision.data is used — id and other metadata are
        ignored. Use this when the caller already holds the revision (e.g. SDK).

        Args:
            project_id: Project scope
            user_id: User performing resolution
            workflow_ref: Workflow reference (mutually exclusive with workflow_revision)
            workflow_variant_ref: Variant reference (mutually exclusive with workflow_revision)
            workflow_revision_ref: Revision reference (mutually exclusive with workflow_revision)
            workflow_revision: Revision to resolve inline (skips fetch when set)
            max_depth: Maximum nesting depth for embeds
            max_embeds: Maximum total embeds allowed
            error_policy: How to handle errors (exception, placeholder, keep)
            include_archived: Include archived entities

        Returns:
            Tuple of (WorkflowRevision with resolved configuration, ResolutionInfo metadata)

        Raises:
            Various embed resolution errors based on error_policy
        """
        if not self.embeds_service:
            raise RuntimeError("EmbedsService not initialized")

        if workflow_revision is not None:
            # Inline mode: resolve the provided revision's data without fetching
            if not workflow_revision.data:
                raise InlineResolveInvalid(
                    field_name="workflow_revision",
                )
            (
                resolved_data,
                resolution_info,
            ) = await self.embeds_service.resolve_configuration(
                project_id=project_id,
                configuration=workflow_revision.data.model_dump(mode="json"),
                max_depth=max_depth,
                max_embeds=max_embeds,
                error_policy=ErrorPolicy(error_policy),
                include_archived=include_archived,
            )
            workflow_revision.data = WorkflowRevisionData(**resolved_data)
            return (workflow_revision, resolution_info)

        # Stored-revision mode: fetch by reference then resolve
        revision = await self.fetch_workflow_revision(
            project_id=project_id,
            #
            workflow_ref=workflow_ref,
            workflow_variant_ref=workflow_variant_ref,
            workflow_revision_ref=workflow_revision_ref,
            #
            include_archived=include_archived,
        )

        if not revision or not revision.data:
            return None

        (
            revision_data,
            resolution_info,
        ) = await self.embeds_service.resolve_configuration(
            project_id=project_id,
            configuration=revision.data.model_dump(mode="json"),
            max_depth=max_depth,
            max_embeds=max_embeds,
            error_policy=ErrorPolicy(error_policy),
            include_archived=include_archived,
        )

        # Update revision with resolved configuration
        revision.data = WorkflowRevisionData(**revision_data)

        return (revision, resolution_info)

    # --------------------------------------------------------------------------


# The legacy delta's merge and remove now run inside the engine, which is the only copy of
# either. One home: the legacy delta and the ordered `merge` operation must never drift
# apart, and a second copy here is exactly how they would (contract change-set.md, O12).


def _commit_owner(
    *,
    workflow: Workflow,
    first_agent_owner_user_id: Optional[UUID],
) -> Optional[UUID]:
    """The owner the create's commits pass on. None when the create already wrote the
    agent's access row, so the commits add no statement."""

    if workflow.access is not None and workflow.access.owner_user_id is not None:
        return None
    return first_agent_owner_user_id


def _with_read_url(data: Dict[str, Any]) -> Dict[str, Any]:
    """A stored revision's data with the `url` a read infers from its `uri`, so its header
    values are bound to the address the reader saw (`_normalize_revision_for_read`)."""
    if data.get("uri") and not data.get("url"):
        path = infer_url_from_uri(data["uri"])
        if path:
            return {**data, "url": env.agenta.services_url.rstrip("/") + path}
    return data


def _build_simple_workflow_data(
    revision_data: Optional[WorkflowRevisionData],
) -> SimpleWorkflowData:
    """Build SimpleWorkflowData, inferring url from uri if absent (on read)."""
    if not revision_data:
        return SimpleWorkflowData()
    data_dict = revision_data.model_dump(mode="json", exclude_none=True)
    if revision_data.uri and not revision_data.url:
        path = infer_url_from_uri(revision_data.uri)
        if path:
            data_dict["url"] = env.agenta.services_url.rstrip("/") + path
    return SimpleWorkflowData(**data_dict)


class _WorkflowCreateLock(Protocol):
    async def set(self, *args, **kwargs): ...

    async def eval(self, *args, **kwargs): ...


_RELEASE_WORKFLOW_CREATE_LOCK = """
if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('del', KEYS[1])
end
return 0
"""


# The idempotency namespace of `create_agent`, the agent tool that creates another agent.
_CREATE_AGENT_NAMESPACE = "other_agent_tools.create_agent"


class SimpleWorkflowsService:
    def __init__(
        self,
        *,
        workflows_service: WorkflowsService,
        lock_engine: Optional[_WorkflowCreateLock] = None,
    ):
        self.workflows_service = workflows_service
        self.lock_engine = lock_engine

    @asynccontextmanager
    async def _create_lock(
        self,
        *,
        project_id: UUID,
        namespace: str,
        request_key: str,
    ) -> AsyncIterator[None]:
        if self.lock_engine is None:
            yield
            return

        key_hash = request_key_hash(request_key)
        key = f"agenta:workflow:create:{project_id}:{namespace}:{key_hash}"
        token = uuid4().hex
        acquired = False

        try:
            for _ in range(100):
                acquired = bool(await self.lock_engine.set(key, token, nx=True, ex=30))
                if acquired:
                    break
                await asyncio.sleep(0.05)
        except Exception:
            log.warning(
                "workflow create lock unavailable; relying on database uniqueness",
                exc_info=True,
            )

        try:
            yield
        finally:
            if acquired:
                try:
                    await self.lock_engine.eval(
                        _RELEASE_WORKFLOW_CREATE_LOCK,
                        1,
                        key,
                        token,
                    )
                except Exception:
                    log.warning(
                        "workflow create lock release failed; waiting for TTL",
                        exc_info=True,
                    )

    @staticmethod
    def _idempotent_meta(
        *,
        namespace: str,
        request_key: str,
        request_fingerprint: str,
        existing: Optional[dict],
        trusted_meta: Optional[dict],
    ) -> dict:
        metadata = copy.deepcopy(existing or {})
        incoming = copy.deepcopy(trusted_meta or {})
        incoming_ag = incoming.pop("_ag", None)
        metadata.update(incoming)
        agenta = metadata.get("_ag")
        if agenta is None:
            agenta = {}
        if not isinstance(agenta, dict):
            raise ValueError("metadata._ag must be an object")
        agenta = copy.deepcopy(agenta)
        if incoming_ag is not None:
            if not isinstance(incoming_ag, dict):
                raise ValueError("trusted_meta._ag must be an object")
            agenta.update(incoming_ag)
        agenta["create_request"] = {
            "namespace": namespace,
            "key_hash": request_key_hash(request_key),
            "request_fingerprint": request_fingerprint,
        }
        metadata["_ag"] = agenta
        return metadata

    @staticmethod
    def _validate_idempotent_replay(
        *,
        workflow: Workflow,
        namespace: str,
        request_key: str,
        request_fingerprint: str,
    ) -> None:
        meta = workflow.meta if isinstance(workflow.meta, dict) else {}
        agenta = meta.get("_ag") if isinstance(meta, dict) else None
        create_request = (
            agenta.get("create_request") if isinstance(agenta, dict) else None
        )
        if not isinstance(create_request, dict) or create_request != {
            "namespace": namespace,
            "key_hash": request_key_hash(request_key),
            "request_fingerprint": request_fingerprint,
        }:
            raise EntityCreationIdempotencyConflict(namespace=namespace)

    async def fetch_idempotent_root(
        self,
        *,
        project_id: UUID,
        namespace: str,
        request_key: str,
        component: str,
    ) -> Optional[Workflow]:
        workflow_id = resource_identity(
            project_id,
            namespace,
            request_key,
            component,
        )
        return await self.workflows_service.fetch_workflow(
            project_id=project_id,
            workflow_ref=Reference(id=workflow_id),
        )

    @staticmethod
    def _idempotent_child_slugs(
        *,
        project_id: UUID,
        namespace: str,
        request_key: str,
        component: str,
    ) -> tuple[str, str, str]:
        return tuple(  # type: ignore[return-value]
            resource_identity(
                project_id, namespace, request_key, f"{component}:{child}"
            ).hex[-12:]
            for child in ("variant", "blank", "content")
        )

    async def fetch_idempotent_created(
        self,
        *,
        project_id: UUID,
        namespace: str,
        request_key: str,
        component: str,
    ) -> Optional[SimpleWorkflow]:
        """Read a finished idempotent create without writing, or None if any part is missing."""
        workflow = await self.fetch_idempotent_root(
            project_id=project_id,
            namespace=namespace,
            request_key=request_key,
            component=component,
        )
        if workflow is None or workflow.id is None:
            return None
        variant_slug, _, content_slug = self._idempotent_child_slugs(
            project_id=project_id,
            namespace=namespace,
            request_key=request_key,
            component=component,
        )
        variant = await self.workflows_service.fetch_workflow_variant(
            project_id=project_id,
            workflow_ref=Reference(id=workflow.id),
            workflow_variant_ref=Reference(slug=variant_slug),
        )
        if variant is None or variant.id is None:
            return None
        content = await self.workflows_service.fetch_workflow_revision(
            project_id=project_id,
            workflow_variant_ref=Reference(id=variant.id),
            workflow_revision_ref=Reference(slug=content_slug),
        )
        if content is None or content.id is None:
            return None
        return SimpleWorkflow(
            **workflow.model_dump(exclude={"flags"}),
            flags=SimpleWorkflowFlags(**WorkflowsService._dump_flags(content.flags)),
            variant_id=variant.id,
            revision_id=content.id,
            data=_build_simple_workflow_data(content.data),
        )

    # Keep artifact/variant/revision semantics aligned with ordinary create below.
    async def create_idempotent(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        namespace: str,
        request_key: str,
        request_fingerprint: str,
        component: str,
        simple_workflow_create: SimpleWorkflowCreate,
        trusted_meta: Optional[dict] = None,
        #
        access: Optional[AccessPolicy] = None,
        first_agent_owner_user_id: Optional[UUID] = None,
        message: Optional[str] = None,
        read_scope: Optional[AgentReadScope] = None,
    ) -> SimpleWorkflowCreateResult:
        """Create a workflow whose every write is keyed by ``request_key``, so a retry of a
        create that stopped part of the way finishes it instead of starting another one.

        ``message`` is the commit message of the revision that holds ``data``: the first
        revision a person sees in history.

        With ``read_scope``, a retry that finds a workflow this scope does not show, or an
        archived one, raises ``AgentReferenceUnresolved`` before any write, so a retry never
        reads or changes a workflow its caller cannot see.
        """
        if not namespace.strip() or not request_key.strip() or not component.strip():
            raise ValueError("namespace, request_key, and component must not be empty")
        if not request_fingerprint.strip():
            raise ValueError("request_fingerprint must not be empty")

        # Before any write: a refusal at the final commit would leave earlier writes behind.
        _reject_unrunnable_agent(simple_workflow_create.data)
        # A new workflow has no stored value a header mask could stand for.
        restore_data_header_values(simple_workflow_create, stored=None)

        # Drives are live state: checked before this call's first write, never on a replay
        # that writes nothing, so a drive archived after a completed create does not fail it.
        drives_checked = False

        async def check_drives_before_write() -> None:
            nonlocal drives_checked
            if not drives_checked:
                await self.workflows_service.reject_unusable_agent_drives(
                    project_id=project_id,
                    data=simple_workflow_create.data,
                    new_agent_policy=new_agent_policy(
                        access,
                        is_agent=bool(
                            WorkflowsService._dump_flags(
                                simple_workflow_create.flags
                            ).get("is_agent")
                        ),
                    ),
                )
                drives_checked = True

        workflow_id = resource_identity(
            project_id,
            namespace,
            request_key,
            component,
        )
        workflow_slug = idempotent_workflow_slug(
            slug=simple_workflow_create.slug,
            workflow_id=workflow_id,
        )
        variant_slug, blank_slug, content_slug = self._idempotent_child_slugs(
            project_id=project_id,
            namespace=namespace,
            request_key=request_key,
            component=component,
        )
        metadata = self._idempotent_meta(
            namespace=namespace,
            request_key=request_key,
            request_fingerprint=request_fingerprint,
            existing=simple_workflow_create.meta,
            trusted_meta=trusted_meta,
        )
        request = simple_workflow_create.model_copy(
            update={"slug": workflow_slug, "meta": metadata}
        )

        async with self._create_lock(
            project_id=project_id,
            namespace=namespace,
            request_key=request_key,
        ):
            workflow = await self.workflows_service.fetch_workflow(
                project_id=project_id,
                workflow_ref=Reference(id=workflow_id),
            )
            replayed = workflow is not None
            if workflow is None:
                workflow_flags = WorkflowFlags(
                    **WorkflowsService._dump_flags(request.flags)
                )
                await check_drives_before_write()
                try:
                    workflow = await self.workflows_service.create_workflow(
                        project_id=project_id,
                        user_id=user_id,
                        workflow_create=WorkflowCreate(
                            slug=request.slug,
                            name=request.name,
                            description=request.description,
                            flags=workflow_flags,
                            meta=request.meta,
                            tags=request.tags,
                        ),
                        workflow_id=workflow_id,
                        platform_meta=True,
                        access=access,
                    )
                except EntityCreationConflict:
                    replayed = True
                    workflow = await self.workflows_service.fetch_workflow(
                        project_id=project_id,
                        workflow_ref=Reference(id=workflow_id),
                    )
            if workflow is None:
                raise EntityCreationConflict("Workflow")
            if replayed and read_scope is not None:
                visible = await self.workflows_service.query_workflows(
                    project_id=project_id,
                    read_scope=read_scope,
                    workflow_refs=[Reference(id=workflow_id)],
                    # An archived agent is not handed back as the result of a create.
                    include_archived=False,
                )
                if not visible:
                    raise AgentReferenceUnresolved()
                # The direct read carries no policy; the list row carries the stored one.
                workflow = workflow.model_copy(update={"access": visible[0].access})
            commit_owner = _commit_owner(
                workflow=workflow, first_agent_owner_user_id=first_agent_owner_user_id
            )
            self._validate_idempotent_replay(
                workflow=workflow,
                namespace=namespace,
                request_key=request_key,
                request_fingerprint=request_fingerprint,
            )

            workflow_flags = WorkflowFlags(
                **WorkflowsService._dump_flags(request.flags)
            )
            variant = await self.workflows_service.fetch_workflow_variant(
                project_id=project_id,
                workflow_ref=Reference(id=workflow_id),
                workflow_variant_ref=Reference(slug=variant_slug),
            )
            if variant is None:
                await check_drives_before_write()
                try:
                    variant = await self.workflows_service.create_workflow_variant(
                        project_id=project_id,
                        user_id=user_id,
                        workflow_variant_create=WorkflowVariantCreate(
                            slug=variant_slug,
                            name=request.name,
                            description=request.description,
                            flags=workflow_flags,
                            tags=request.tags,
                            meta=request.meta,
                            workflow_id=workflow_id,
                        ),
                    )
                except EntityCreationConflict:
                    replayed = True
                    variant = await self.workflows_service.fetch_workflow_variant(
                        project_id=project_id,
                        workflow_ref=Reference(id=workflow_id),
                        workflow_variant_ref=Reference(slug=variant_slug),
                    )
            else:
                replayed = True
            if variant is None or variant.id is None:
                raise EntityCreationConflict("Workflow variant")

            blank = await self.workflows_service.fetch_workflow_revision(
                project_id=project_id,
                workflow_variant_ref=Reference(id=variant.id),
                workflow_revision_ref=Reference(slug=blank_slug),
            )
            if blank is None:
                await check_drives_before_write()
                try:
                    blank = await self.workflows_service.commit_workflow_revision(
                        project_id=project_id,
                        user_id=user_id,
                        workflow_revision_commit=WorkflowRevisionCommit(
                            slug=blank_slug,
                            name=request.name,
                            description=request.description,
                            flags=workflow_flags,
                            tags=request.tags,
                            meta=request.meta,
                            data=None,
                            message="Initial commit",
                            workflow_id=workflow_id,
                            workflow_variant_id=variant.id,
                        ),
                        platform_meta=True,
                        first_agent_owner_user_id=commit_owner,
                    )
                except EntityCreationConflict:
                    replayed = True
                    blank = await self.workflows_service.fetch_workflow_revision(
                        project_id=project_id,
                        workflow_variant_ref=Reference(id=variant.id),
                        workflow_revision_ref=Reference(slug=blank_slug),
                    )
            else:
                replayed = True
            if blank is None:
                raise EntityCreationConflict("Workflow blank revision")

            content = await self.workflows_service.fetch_workflow_revision(
                project_id=project_id,
                workflow_variant_ref=Reference(id=variant.id),
                workflow_revision_ref=Reference(slug=content_slug),
            )
            if content is None:
                await check_drives_before_write()
                try:
                    content = await self.workflows_service.commit_workflow_revision(
                        project_id=project_id,
                        user_id=user_id,
                        workflow_revision_commit=WorkflowRevisionCommit(
                            slug=content_slug,
                            name=request.name,
                            description=request.description,
                            flags=workflow_flags,
                            tags=request.tags,
                            meta=request.meta,
                            data=request.data,
                            message=message,
                            workflow_id=workflow_id,
                            workflow_variant_id=variant.id,
                        ),
                        platform_meta=True,
                        first_agent_owner_user_id=commit_owner,
                    )
                except EntityCreationConflict:
                    replayed = True
                    content = await self.workflows_service.fetch_workflow_revision(
                        project_id=project_id,
                        workflow_variant_ref=Reference(id=variant.id),
                        workflow_revision_ref=Reference(slug=content_slug),
                    )
            else:
                replayed = True
            if content is None:
                raise EntityCreationConflict("Workflow content revision")

            complete = SimpleWorkflow(
                **workflow.model_dump(exclude={"flags", "access"}),
                flags=SimpleWorkflowFlags(
                    **WorkflowsService._dump_flags(content.flags)
                ),
                variant_id=variant.id,
                revision_id=content.id,
                data=_build_simple_workflow_data(content.data),
                access=workflow.access,
            )
            return SimpleWorkflowCreateResult(
                workflow=complete,
                revision=content,
                replayed=replayed,
            )

    @staticmethod
    def _matches_requested_simple_workflow_flags(
        *,
        simple_workflow: SimpleWorkflow,
        requested_flags: Optional[SimpleWorkflowQueryFlags],
    ) -> bool:
        if not requested_flags:
            return True

        actual_flags = WorkflowsService._dump_flags(simple_workflow.flags)
        requested_flag_values = WorkflowsService._dump_flags(requested_flags)

        return all(
            actual_flags.get(flag_name) == expected_value
            for flag_name, expected_value in requested_flag_values.items()
        )

    # public -------------------------------------------------------------------

    # The retry-safe counterpart is create_idempotent above; keep role flags aligned.
    async def create(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        simple_workflow_create: SimpleWorkflowCreate,
        #
        platform_meta: bool = False,
        #
        workflow_id: Optional[UUID] = None,
        #
        access: Optional[AccessPolicy] = None,
        first_agent_owner_user_id: Optional[UUID] = None,
    ) -> Optional[SimpleWorkflow]:
        # Before the artifact exists: refusing only at the final commit would leave the
        # artifact, variant, and blank revision behind.
        _reject_unrunnable_agent(simple_workflow_create.data)
        # A new workflow has no stored value a header mask could stand for.
        restore_data_header_values(simple_workflow_create, stored=None)
        await self.workflows_service.reject_unusable_agent_drives(
            project_id=project_id,
            data=simple_workflow_create.data,
            new_agent_policy=new_agent_policy(
                access,
                is_agent=bool(
                    WorkflowsService._dump_flags(simple_workflow_create.flags).get(
                        "is_agent"
                    )
                ),
            ),
        )

        simple_workflow_flags = SimpleWorkflowFlags(
            **WorkflowsService._dump_flags(simple_workflow_create.flags)
        )

        workflow_flags = WorkflowFlags(
            **WorkflowsService._dump_flags(simple_workflow_flags),
        )

        workflow_create = WorkflowCreate(
            slug=simple_workflow_create.slug,
            #
            name=simple_workflow_create.name,
            description=simple_workflow_create.description,
            #
            flags=workflow_flags,
            meta=simple_workflow_create.meta,
            tags=simple_workflow_create.tags,
        )

        workflow: Optional[Workflow] = await self.workflows_service.create_workflow(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_create=workflow_create,
            #
            workflow_id=workflow_id,
            platform_meta=platform_meta,
            access=access,
        )

        if workflow is None:
            return None

        commit_owner = _commit_owner(
            workflow=workflow, first_agent_owner_user_id=first_agent_owner_user_id
        )

        workflow_variant_slug = uuid4().hex[-12:]

        workflow_variant_create = WorkflowVariantCreate(
            slug=workflow_variant_slug,
            #
            name=workflow_create.name,
            description=workflow_create.description,
            #
            flags=workflow_flags,
            tags=workflow_create.tags,
            meta=workflow_create.meta,
            #
            workflow_id=workflow.id,
        )

        workflow_variant: Optional[
            WorkflowVariant
        ] = await self.workflows_service.create_workflow_variant(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_variant_create=workflow_variant_create,
        )

        if workflow_variant is None:
            return None

        workflow_revision_slug = uuid4().hex[-12:]

        workflow_revision_commit = WorkflowRevisionCommit(
            slug=workflow_revision_slug,
            #
            name=workflow_create.name,
            description=workflow_create.description,
            #
            flags=workflow_flags,
            tags=workflow_create.tags,
            meta=workflow_create.meta,
            #
            data=None,
            #
            message="Initial commit",
            #
            workflow_id=workflow.id,
            workflow_variant_id=workflow_variant.id,
        )

        workflow_revision: Optional[
            WorkflowRevision
        ] = await self.workflows_service.commit_workflow_revision(
            project_id=project_id,
            user_id=user_id,
            workflow_revision_commit=workflow_revision_commit,
            platform_meta=platform_meta,
            first_agent_owner_user_id=commit_owner,
        )

        if workflow_revision is None:
            return None

        workflow_revision_slug = uuid4().hex[-12:]

        workflow_revision_commit = WorkflowRevisionCommit(
            slug=workflow_revision_slug,
            #
            name=workflow_create.name,
            description=workflow_create.description,
            #
            flags=workflow_flags,
            tags=workflow_create.tags,
            meta=workflow_create.meta,
            #
            data=simple_workflow_create.data,
            #
            workflow_id=workflow.id,
            workflow_variant_id=workflow_variant.id,
        )

        workflow_revision = await self.workflows_service.commit_workflow_revision(
            project_id=project_id,
            user_id=user_id,
            workflow_revision_commit=workflow_revision_commit,
            platform_meta=platform_meta,
            first_agent_owner_user_id=commit_owner,
        )

        if workflow_revision is None:
            return None

        simple_workflow = SimpleWorkflow(
            id=workflow.id,
            slug=workflow.slug,
            #
            name=workflow.name,
            description=workflow.description,
            #
            created_at=workflow.created_at,
            updated_at=workflow.updated_at,
            deleted_at=workflow.deleted_at,
            created_by_id=workflow.created_by_id,
            updated_by_id=workflow.updated_by_id,
            deleted_by_id=workflow.deleted_by_id,
            #
            flags=SimpleWorkflowFlags(
                **WorkflowsService._dump_flags(workflow_revision.flags)
            ),
            meta=workflow.meta,
            tags=workflow.tags,
            #
            variant_id=workflow_variant.id,
            revision_id=workflow_revision.id,
            #
            data=_build_simple_workflow_data(workflow_revision.data),
            #
            access=workflow.access,
        )

        return simple_workflow

    def compose_new_agent(
        self,
        operations: Optional[List[Any]],
        *,
        caller_agent: Optional[Dict[str, Any]] = None,
    ) -> tuple[dict, Optional[str], List[CommitWarning]]:
        """The first data of a new agent: the "New agent" template with the creating
        agent's model (``caller_agent`` is its ``parameters.agent``, see
        ``with_caller_model``), then ``operations`` applied the way an agent's edit of another
        agent applies them. Returns the data, the derived message clauses and the engine's
        warnings. Writes nothing: `create_agent` saves it, and the approval preview of
        `create_agent` shows it."""
        if operations_set_model(operations):
            caller_agent = None
        data = with_caller_model(new_agent_revision_data(), caller_agent)
        if not operations:
            return data, None, []
        data, message, warnings = self.workflows_service._apply_delta(
            base=data,
            workflow_revision_commit=WorkflowRevisionCommit(
                delta={"operations": operations}
            ),
            scope_policy=OTHER_AGENT_COMMIT_SCOPE,
            agent_context=True,
        )
        # A new agent has no stored value a header mask could stand for.
        return restore_revision_data(data, priors=[]), message, warnings

    async def create_agent(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        name: str,
        description: Optional[str] = None,
        visibility: Visibility = Visibility.PRIVATE,
        operations: Optional[list] = None,
        #
        message: str,
        session_id: str,
        read_scope: AgentReadScope,
        first_agent_owner_user_id: Optional[UUID] = None,
        caller_agent: Optional[Dict[str, Any]] = None,
    ) -> CreatedAgent:
        """A new agent from the "New agent" template, with an agent's operations applied.

        The operations run in memory, under the scope of another agent's edit, BEFORE anything is
        written, so one that fails creates nothing. The first saved revision then holds the
        template and the operations together, and ``message`` (plus the derived clauses) is
        its commit message. Returns the agent, that message, the engine's warnings and the
        agent's stored visibility, as a `CreatedAgent`. Without an owner the agent is project-visible, as a browser
        create without one is, because a private agent nobody owns would be hidden from
        everyone.

        The writes are the idempotent create, keyed by the person, the session and the
        arguments: the same arguments from the same person in the same session make one
        agent. A create that stops part of the way is finished by the next call with the
        same arguments, not left behind beside a second agent. A retry that finds an agent
        ``read_scope`` does not show, or an archived one, raises ``AgentReferenceUnresolved``.

        The fingerprint covers the name, the description and the operations, not the
        template data. A retry across a deploy that changed the "New agent" template
        therefore finishes the same agent with the new template. This edge case is accepted.
        """
        data, derived, warnings = self.compose_new_agent(
            operations, caller_agent=caller_agent
        )
        if derived:
            message = f"{message}; {derived}"

        # The embed checks every commit runs, here before the first write: refused only at
        # the content commit, they would leave the artifact, variant and blank revision
        # behind, and the corrected call would make a second agent.
        revision_data = WorkflowRevisionData(**data)
        # The first commit adds the agent's own drive; refused here, before the first
        # write, so a corrected call does not make a second agent.
        reject_no_place_for_own_drive(_agent_config(data) or {})
        self.workflows_service._reject_non_embeddable_workflow_embeds(revision_data)
        await self.workflows_service._reject_inconsistent_workflow_embeds(
            project_id=project_id, data=revision_data
        )

        fingerprint = fingerprint_of(
            {
                "name": name,
                "description": description,
                "visibility": visibility.value,
                "operations": operations or [],
            }
        )
        outcome = await self.create_idempotent(
            project_id=project_id,
            user_id=user_id,
            namespace=_CREATE_AGENT_NAMESPACE,
            request_key=f"{user_id}:{session_id}:{fingerprint}",
            request_fingerprint=fingerprint,
            component="agent",
            simple_workflow_create=SimpleWorkflowCreate(
                slug=new_agent_slug(name),
                name=name,
                description=description,
                flags=SimpleWorkflowFlags(is_application=True, is_agent=True),
                data=SimpleWorkflowData(**data),
            ),
            message=message,
            # The owner is saved with the artifact, in its transaction, so a create that
            # stops after the artifact never leaves an ownerless agent for the retry.
            access=(
                AccessPolicy(
                    visibility=visibility,
                    owner_user_id=first_agent_owner_user_id,
                )
                if first_agent_owner_user_id is not None
                else None
            ),
            first_agent_owner_user_id=first_agent_owner_user_id,
            read_scope=read_scope,
        )
        # The stored policy, also on a replay after the owner changed it. An agent with no
        # policy row is ownerless and project-visible.
        access = outcome.workflow.access
        applied = access.visibility if access is not None else Visibility.PROJECT
        # A replay can come after edits of the agent: the next edit starts from its head.
        head = (
            await self.workflows_service.fetch_workflow_revision(
                project_id=project_id,
                workflow_variant_ref=Reference(id=outcome.workflow.variant_id),
            )
            if outcome.replayed
            else None
        ) or outcome.revision
        return CreatedAgent(
            workflow=outcome.workflow,
            revision=outcome.revision,
            head=head,
            # A replay returns the stored revision, and with it its stored message.
            message=(outcome.revision.message if outcome.revision else None) or message,
            warnings=warnings,
            visibility=applied,
        )

    async def fetch(
        self,
        *,
        project_id: UUID,
        #
        workflow_id: UUID,
    ) -> Optional[SimpleWorkflow]:
        workflow_ref = Reference(id=workflow_id)

        workflow: Optional[Workflow] = await self.workflows_service.fetch_workflow(
            project_id=project_id,
            #
            workflow_ref=workflow_ref,
        )

        if workflow is None:
            return None

        workflow_variant: Optional[
            WorkflowVariant
        ] = await self.workflows_service.fetch_workflow_variant(
            project_id=project_id,
            #
            workflow_ref=workflow_ref,
        )

        if workflow_variant is None:
            return None

        workflow_revision: Optional[
            WorkflowRevision
        ] = await self.workflows_service.fetch_workflow_revision(
            project_id=project_id,
            #
            workflow_variant_ref=Reference(id=workflow_variant.id),
        )

        if workflow_revision is None:
            return None

        simple_workflow = SimpleWorkflow(
            id=workflow.id,
            slug=workflow.slug,
            #
            name=workflow.name,
            description=workflow.description,
            #
            created_at=workflow.created_at,
            updated_at=workflow.updated_at,
            deleted_at=workflow.deleted_at,
            created_by_id=workflow.created_by_id,
            updated_by_id=workflow.updated_by_id,
            deleted_by_id=workflow.deleted_by_id,
            #
            flags=SimpleWorkflowFlags(
                **WorkflowsService._dump_flags(workflow_revision.flags)
            ),
            meta=workflow.meta,
            tags=workflow.tags,
            #
            variant_id=workflow_variant.id,
            revision_id=workflow_revision.id,
            #
            data=_build_simple_workflow_data(workflow_revision.data),
        )

        return simple_workflow

    async def edit(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        simple_workflow_edit: SimpleWorkflowEdit,
        #
        first_agent_owner_user_id: Optional[UUID] = None,
    ) -> Optional[SimpleWorkflow]:
        # Before any write: a refusal at the final commit would leave earlier writes behind.
        _reject_unrunnable_agent(simple_workflow_edit.data)

        workflow_ref = Reference(id=simple_workflow_edit.id)

        workflow: Optional[Workflow] = await self.workflows_service.fetch_workflow(
            project_id=project_id,
            #
            workflow_ref=workflow_ref,
        )

        if workflow is None:
            return None

        workflow_variant: Optional[
            WorkflowVariant
        ] = await self.workflows_service.fetch_workflow_variant(
            project_id=project_id,
            #
            workflow_ref=workflow_ref,
        )

        if workflow_variant is None:
            return None

        should_commit_revision = bool(simple_workflow_edit.model_fields_set - {"id"})

        # The data the commit stores, chosen once and checked before the first write.
        workflow_revision_data: Optional[WorkflowRevisionData] = None
        if should_commit_revision:
            if simple_workflow_edit.data:
                workflow_revision_data = WorkflowRevisionData(
                    **simple_workflow_edit.data.model_dump(mode="json"),
                )
            else:
                latest_workflow_revision = (
                    await self.workflows_service.fetch_workflow_revision(
                        project_id=project_id,
                        #
                        workflow_variant_ref=Reference(id=workflow_variant.id),
                    )
                )

                if latest_workflow_revision is None:
                    return None

                workflow_revision_data = latest_workflow_revision.data

                # The commit below carries the stored data, so it is refused for the same
                # reason. Refuse it here, before the artifact write.
                _reject_unrunnable_agent(workflow_revision_data)

            workflow_revision_data = (
                await self.workflows_service.restore_masked_header_values(
                    project_id=project_id,
                    user_id=user_id,
                    data=workflow_revision_data,
                    artifact_id=workflow.id,
                    variant_id=workflow_variant.id,
                )
            )

            await self.workflows_service.reject_unusable_agent_drives(
                project_id=project_id,
                data=workflow_revision_data,
                artifact_id=workflow.id,
            )

        workflow_edit = WorkflowEdit(
            id=simple_workflow_edit.id,
            #
            name=simple_workflow_edit.name,
            description=simple_workflow_edit.description,
            #
            flags=(
                WorkflowFlags(
                    **WorkflowsService._dump_flags(simple_workflow_edit.flags),
                )
                if simple_workflow_edit.flags
                else (
                    WorkflowFlags(**WorkflowsService._dump_flags(workflow.flags))
                    if workflow.flags
                    else None
                )
            ),
            meta=simple_workflow_edit.meta
            if simple_workflow_edit.meta is not None
            else workflow.meta,
            tags=simple_workflow_edit.tags
            if simple_workflow_edit.tags is not None
            else workflow.tags,
        )

        workflow = await self.workflows_service.edit_workflow(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_edit=workflow_edit,
        )

        if workflow is None:
            return None

        if should_commit_revision:
            workflow_revision_slug = uuid4().hex[-12:]

            workflow_revision_commit = WorkflowRevisionCommit(
                slug=workflow_revision_slug,
                #
                name=workflow_edit.name,
                description=workflow_edit.description,
                #
                flags=workflow_edit.flags,
                tags=workflow_edit.tags,
                meta=workflow_edit.meta,
                #
                data=workflow_revision_data,
                #
                workflow_id=workflow.id,
                workflow_variant_id=workflow_variant.id,
            )

            workflow_revision: Optional[
                WorkflowRevision
            ] = await self.workflows_service.commit_workflow_revision(
                project_id=project_id,
                user_id=user_id,
                workflow_revision_commit=workflow_revision_commit,
                first_agent_owner_user_id=first_agent_owner_user_id,
            )
        else:
            workflow_revision = await self.workflows_service.fetch_workflow_revision(
                project_id=project_id,
                #
                workflow_variant_ref=Reference(id=workflow_variant.id),
            )

        if workflow_revision is None:
            return None

        simple_workflow = SimpleWorkflow(
            id=workflow.id,
            slug=workflow.slug,
            #
            name=workflow.name,
            description=workflow.description,
            #
            created_at=workflow.created_at,
            updated_at=workflow.updated_at,
            deleted_at=workflow.deleted_at,
            created_by_id=workflow.created_by_id,
            updated_by_id=workflow.updated_by_id,
            deleted_by_id=workflow.deleted_by_id,
            #
            flags=SimpleWorkflowFlags(
                **WorkflowsService._dump_flags(workflow_revision.flags)
            ),
            meta=workflow.meta,
            tags=workflow.tags,
            #
            variant_id=workflow_variant.id,
            revision_id=workflow_revision.id,
            #
            data=SimpleWorkflowData(
                **(
                    workflow_revision.data.model_dump(
                        mode="json",
                        exclude_none=True,
                        exclude_unset=True,
                    )
                    if workflow_revision.data
                    else {}
                ),
            ),
        )

        return simple_workflow

    async def archive(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_id: UUID,
    ) -> Optional[SimpleWorkflow]:
        workflow = await self.workflows_service.archive_workflow(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_id=workflow_id,
        )

        if workflow is None:
            return None

        return await self.fetch(
            project_id=project_id,
            workflow_id=workflow_id,
        )

    async def unarchive(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        workflow_id: UUID,
    ) -> Optional[SimpleWorkflow]:
        workflow = await self.workflows_service.unarchive_workflow(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_id=workflow_id,
        )

        if workflow is None:
            return None

        return await self.fetch(
            project_id=project_id,
            workflow_id=workflow_id,
        )

    async def query(
        self,
        *,
        project_id: UUID,
        read_scope: AgentReadScope,
        #
        simple_workflow_query: Optional[SimpleWorkflowQuery] = None,
        #
        workflow_refs: Optional[List[Reference]] = None,
        #
        include_archived: Optional[bool] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[SimpleWorkflow]:
        query_data = (
            simple_workflow_query.model_dump(
                mode="json",
                exclude_none=True,
                exclude_unset=True,
            )
            if simple_workflow_query
            else {}
        )
        requested_flags = simple_workflow_query.flags if simple_workflow_query else None
        query_data.pop("flags", None)
        workflow_query = WorkflowQuery(**query_data)

        workflows = await self.workflows_service.query_workflows(
            project_id=project_id,
            read_scope=read_scope,
            #
            workflow_query=workflow_query,
            #
            workflow_refs=workflow_refs,
            #
            include_archived=include_archived,
            #
            windowing=windowing,
        )

        simple_workflows = []

        for workflow in workflows:
            simple_workflow = await self.fetch(
                project_id=project_id,
                workflow_id=workflow.id,  # type: ignore
            )

            if simple_workflow:
                if not self._matches_requested_simple_workflow_flags(
                    simple_workflow=simple_workflow,
                    requested_flags=requested_flags,
                ):
                    continue

                # The policy read by the list statement (`fetch` leaves it unset).
                simple_workflows.append(
                    simple_workflow.model_copy(update={"access": workflow.access})
                )

        return simple_workflows

    # --------------------------------------------------------------------------


_NO_CHANGE_WARNING = CommitWarning(
    code="no_change",
    message=(
        "The change produced the configuration that is already stored, so no "
        "revision was created."
    ),
)
