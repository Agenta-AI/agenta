"""The static workflow catalogue: code-defined static workflows.

Agenta ships its own managed workflows to every project without per-project seeding or a
migration. Their code version is served from this catalogue under a reserved ``__ag__*`` slug
namespace, never the database, and they carry
``flags.is_static=True`` (slug-derived) so clients and the frontend recognize them. A client
changes only the editable fields of an entry that lists them (below); every other part is
read-only.

An entry may list ``editable`` paths. A project may commit those fields for itself; the server
stores them in the project's workflow tables under the entry's fixed ids, and every read puts
them on top of the code version. Everything else in the entry stays code-defined. For such an
entry a version is the project's commit, as for any agent, not a catalogue version.

An entry may also map ``extendable`` list paths to the one kind of item a project may add
there (``gateway_connection``, ``mcp_server`` or ``skill_reference``). A read puts the
project's items after the entry's own items; a commit stores only the project's items and
drops own items sent back (matched by key) and items of any other kind. On the builder every
permission of a project item must be ``ask`` or ``deny``, so the code-defined agent never runs
a project's tool without a person's approval.

The catalogue is the concrete :class:`StaticWorkflowProvider`. It holds, per reserved slug, a
``latest`` version pointer and a map of immutable versions. An artifact-level lookup (no version)
resolves to ``latest``; a revision-level lookup with a version pins that immutable version. Updating
an entry (or adding a ``vN+1``) ships with the release and updates every project at once.

Trust comes from the platform authoring the content in code: the reserved namespace guarantees a
user cannot author or shadow it, and the code version never comes from Postgres. Only the
values of an entry's editable fields are read from the project's tables.
"""

from typing import Any, Callable, Dict, List, Optional, Tuple, Union, get_args
from uuid import UUID, uuid5, NAMESPACE_DNS

from agenta.sdk.agents.adapters.agenta_builtins import (
    BUILD_AN_AGENT_SKILL,
    BUILD_AN_AGENT_SLUG,
    CREATE_TEMPLATE_SKILL,
    CREATE_TEMPLATE_SLUG,
    GETTING_STARTED_WITH_AGENTA_SKILL,
    GETTING_STARTED_WITH_AGENTA_SLUG,
)
from agenta.sdk.agents.platform.workflow import (
    REQUEST_CONNECTION_TOOL_NAME,
    REQUEST_CONNECTION_WORKFLOW_SLUG,
    REQUEST_SECRET_TOOL_NAME,
    REQUEST_SECRET_WORKFLOW_SLUG,
)
from agenta.sdk.agents.platform.op_catalog import PLATFORM_OPS
from agenta.sdk.agents.skills.models import SkillTemplate
from agenta.sdk.agents.tools import AGENTA_TOOLS
from agenta.sdk.engines.running.utils import (
    AGENTA_BUILTIN_SKILL_URI,
    infer_flags_from_data,
    normalize_snippet_data,
)

from oss.src.core.apps.assembly import AGENTA_APPS_SKILL, AGENTA_APPS_SLUG
from oss.src.core.workflows.build_kit import (
    AGENTA_BUILTIN_AGENT_URI,
    BUILD_KIT_WORKFLOW_DESCRIPTION,
    BUILD_KIT_WORKFLOW_NAME,
    BUILD_KIT_WORKFLOW_SLUG,
    REQUEST_CONNECTION_WORKFLOW_NAME,
    REQUEST_INPUT_WORKFLOW_SLUG,
    build_agent_template_overlay,
    build_kit_op_access,
)
from oss.src.core.workflows.builder_agent import (
    BUILDER_AGENT_SLUG,
    builder_agent_revision,
)
from oss.src.core.workflows.dtos import (
    WorkflowRevision,
    WorkflowRevisionData,
    WorkflowRevisionFlags,
)
from oss.src.core.workflows.interfaces import StaticWorkflowProvider
from oss.src.core.workflows.types import (
    STATIC_SLUG_PREFIX,
    ProjectItemKind,
    is_static_workflow_slug,
)


__all__ = [
    "BUILD_KIT_WORKFLOW_SLUG",
    "STATIC_SLUG_PREFIX",
    "StaticWorkflowCatalog",
]

# Deterministic UUIDv5 namespace: the stable project-wide root (uuid5(NAMESPACE_DNS, "agenta"))
# sub-namespaced under "catalog". Stable across instances/restarts so a static workflow keeps the
# same artifact / variant / revision ids everywhere. Changing it re-keys every static workflow.
_STATIC_NAMESPACE_UUID = uuid5(uuid5(NAMESPACE_DNS, "agenta"), "catalog")
WorkflowRevisionDeclaration = Union[WorkflowRevision, Callable[[], WorkflowRevision]]


def normalize_static_version(version: Optional[Union[str, int]]) -> Optional[str]:
    """Canonical form for comparing static workflow versions.

    Static versions are declared as ``vN`` but a round-tripped reference can arrive as ``N`` or the
    integer ``N`` (the frontend coerces ``workflow.version`` to a number). Reduce all three to the
    bare digits so ``"v1"``, ``"1"``, and ``1`` resolve the same revision.
    """
    if version is None:
        return None
    text = str(version).strip()
    if not text:
        return None
    if text[0] in ("v", "V") and text[1:].isdigit():
        return text[1:]
    return text


# ---------------------------------------------------------------------------
# Catalogue definition
# ---------------------------------------------------------------------------
#
# Each entry maps a reserved slug to a `latest` version pointer and a map of immutable versions.
# A version payload is a FULL WorkflowRevision carrying the declared content (name, description,
# data); the catalogue stamps the structural fields (ids / slug / version) and the inferred flags
# on resolution. The catalogue is a FULL workflow catalogue, not skill-specific; what a given entry
# *is* falls out of its ``data.uri`` and explicit catalogue metadata.


def _skill_revision(skill_template: SkillTemplate) -> WorkflowRevision:
    """A static skill as a full WorkflowRevision. The skill content is canonical in the SDK
    (agenta_builtins), imported here so the embed path (this catalogue) and the forced path
    (AgentaHarness) stay one source. Structural fields (ids / slug / version) and flags are filled
    by the catalogue on resolution."""
    return WorkflowRevision(
        name=skill_template.name,
        description=skill_template.description,
        data=WorkflowRevisionData(
            uri=AGENTA_BUILTIN_SKILL_URI,
            parameters={"skill": skill_template.model_dump(mode="json")},
        ),
    )


def _client_tool_revision() -> WorkflowRevision:
    return WorkflowRevision(
        name=REQUEST_CONNECTION_WORKFLOW_NAME,
        description="Ask the user to connect an external account or a gateway target.",
        data=WorkflowRevisionData(
            uri="client:tool:request_connection:v0",
            parameters={
                # A tool config (the ``tools`` field holds configs, discriminated by ``type``),
                # not a resolved spec (``kind``): the embed inlines this at ``parameters.tool`` and
                # the SDK coerces it to a ``ClientToolConfig`` -> ``ClientToolSpec``.
                "tool": {
                    "type": "client",
                    "name": REQUEST_CONNECTION_TOOL_NAME,
                    "description": (
                        "Request a connection from the user: either an external integration "
                        "('integration') or a gateway target ('target') that a model or MCP "
                        "call was refused for because it is not registered yet. Provide "
                        "exactly one of 'integration' or 'target'."
                    ),
                    "input_schema": {
                        "type": "object",
                        "properties": {
                            "integration": {
                                "type": "string",
                                "description": "The external integration key the user should connect, for example 'slack' or 'github'. Omit when connecting a gateway target instead (use 'target').",
                            },
                            "target": {
                                "type": "object",
                                "description": (
                                    "A gateway target to connect instead of an external "
                                    "integration: a model provider on the LLM plane, or a "
                                    "server on the MCP plane. Use this after a model or tool "
                                    "call was refused for an unregistered target. Omit when "
                                    "connecting an external integration (use 'integration')."
                                ),
                                "properties": {
                                    "plane": {
                                        "type": "string",
                                        "enum": ["llm", "mcp"],
                                        "description": "Which gateway the target lives on.",
                                    },
                                    "name": {
                                        "type": "string",
                                        "description": "The provider name (LLM plane, e.g. 'openai') or server slug (MCP plane, e.g. 'acme-notion') to connect.",
                                    },
                                },
                                "required": ["plane", "name"],
                                "additionalProperties": False,
                            },
                            "slug": {
                                "type": "string",
                                "description": "Optional stable connection slug to create or reuse. Defaults to the integration key. Ignored for a gateway target.",
                            },
                            "mode": {
                                "type": "string",
                                "enum": ["oauth", "api_key"],
                                "description": "Connection flow to request. Defaults to 'oauth'. Ignored for a gateway target.",
                            },
                        },
                        "required": [],
                        # "Exactly one of integration or target" lives in the descriptions, not in
                        # a root-level oneOf. OpenAI rejects any tool whose parameter root carries
                        # oneOf/anyOf/allOf/enum/const/not (`invalid_function_parameters`), and
                        # xAI reads a root-level union branch as the root itself. Either refusal
                        # fails every turn, because the build kit declares this tool on all of them.
                        "additionalProperties": False,
                    },
                    "render": {"kind": "connect"},
                }
            },
        ),
    )


def request_connection_tool() -> Dict[str, Any]:
    """The `request_connection` client tool entry, for an agent that lists it inline."""
    return _client_tool_revision().data.parameters["tool"]


def _request_secret_revision() -> WorkflowRevision:
    return WorkflowRevision(
        name="Request secret",
        description="Ask the user to configure a custom secret for this agent.",
        data=WorkflowRevisionData(
            uri="client:tool:request_secret:v0",
            parameters={
                "tool": {
                    "type": "client",
                    "name": REQUEST_SECRET_TOOL_NAME,
                    "description": (
                        "Pause the run and ask the user to configure a custom secret. "
                        "Call this tool when a credential the operation needs is not "
                        "available, and let the user set it up here instead of asking "
                        "for the value. Never ask the user to paste a credential into "
                        "chat, and never inspect or print the value of a configured "
                        "credential. Choose `name` and `env_var` yourself: the user can "
                        "change both in the setup, so do not ask for them first. If a "
                        "service refuses a saved value (expired, revoked, or wrong), call "
                        "this tool with the same `env_var` and `rejected: true` so the user "
                        "can enter a new value. If the "
                        "user cancels the setup, stop the affected "
                        "operation and do not ask for that secret again unless the user "
                        "asks to retry."
                    ),
                    "input_schema": {
                        "type": "object",
                        "properties": {
                            "name": {
                                "type": "string",
                                "description": "Readable credential name.",
                            },
                            "env_var": {
                                "type": "string",
                                "description": "Suggested environment variable name.",
                            },
                            "reason": {
                                "type": "string",
                                "description": "Why the credential is required.",
                            },
                            "rejected": {
                                "type": "boolean",
                                "description": (
                                    "True when a service refused the saved value."
                                ),
                            },
                        },
                        "required": ["name", "env_var", "reason"],
                        "additionalProperties": False,
                    },
                    "render": {"kind": "secret"},
                }
            },
        ),
    )


def request_secret_tool(*, with_agent: bool) -> Dict[str, Any]:
    """The `request_secret` client tool entry, for an agent that lists it inline. With
    `with_agent`, the call names the agent that gets the secret (the builder's form);
    without it, the secret goes to the agent of the chat, as the embeddable entry says."""
    # A new dict on each call, so the changes below never reach the embeddable entry.
    tool = _request_secret_revision().data.parameters["tool"]
    if not with_agent:
        return tool
    tool["description"] = (
        "Ask the person to configure a custom secret for one of the agents you build, in "
        "a card. Name that agent in `agent`; the secret is saved for it, not for you. "
        + tool["description"]
    )
    schema = tool["input_schema"]
    schema["properties"] = {
        "agent": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "description": (
                "The agent's `slug` or `id`, as `list_agents` returns it. The secret is "
                "saved for that agent."
            ),
        },
        **schema["properties"],
    }
    schema["required"] = ["agent", *schema["required"]]
    return tool


REQUEST_INPUT_TOOL_NAME = "request_input"


def request_input_tool() -> Dict[str, Any]:
    """The `request_input` client tool entry, for an agent that lists it inline."""
    return _request_input_revision().data.parameters["tool"]


def _request_input_revision() -> WorkflowRevision:
    """The elicitation client tool (interaction kinds M1): pause and collect typed input.

    The payload contract ({message, requestedSchema} flat dialect, accept/decline/cancel result
    envelope, secret-field refusal) is pinned by the shared golden fixtures at
    ``web/packages/agenta-shared/tests/fixtures/elicitation_*.json`` and enforced by the
    browser-side validator. Design: docs/design/agent-chat-interaction-kinds/decisions.md
    """
    return WorkflowRevision(
        name="Request input",
        description="Ask the user for structured input via an inline form.",
        data=WorkflowRevisionData(
            uri="client:tool:request_input:v0",
            parameters={
                "tool": {
                    "type": "client",
                    "name": REQUEST_INPUT_TOOL_NAME,
                    "description": (
                        "Pause the run and ask the user for typed input via an inline form. "
                        "Use this instead of guessing values the user must confirm — for "
                        "example, collect a non-secret setting before request_connection (an "
                        "account subdomain, which workspace to use); or collect schedule "
                        "details (frequency, time of day, timezone) before create_schedule. "
                        "`requestedSchema` must be a FLAT JSON object schema: top-level "
                        "string/number/integer/boolean properties (enum, format, title and "
                        "default allowed). For a multi-pick question use {type: 'array', "
                        "items: {type: 'string', enum: [...]}} — the ONLY array shape "
                        "allowed; no nested objects or deeper arrays. When options need "
                        "explaining, replace `enum` with oneOf: [{const, title, description}] "
                        "(works inside `items` too) — such options render as selectable cards "
                        "with the description under each title. When you can "
                        "propose a sensible value, set it as the field's `default` (a "
                        "primitive): it prefills the form so the user can accept everything "
                        "in one click. Enum options are SUGGESTIONS, not a hard constraint — "
                        "the form lets the user type their own value, so keep enums short and "
                        "likely rather than exhaustive. Supported `format` values: "
                        "'date', 'date-time', 'email', 'uri', 'multiline', and 'cron' — use "
                        "'multiline' for any long or free-form text field (notes, a "
                        "description, a message body) and 'cron' for a recurring schedule "
                        "(renders a friendly schedule builder; the value is a 5-field cron "
                        "expression). A form with SEVERAL questions shows them all on one "
                        'screen. Set "x-ag-stepper": true on requestedSchema only to present '
                        "one question at a time with a final review step. NEVER request secrets "
                        "(passwords, API keys, tokens), and never ask about one through a form "
                        "(its name, env var, or purpose). For a connected account use "
                        "request_connection; for a custom secret use request_secret when a "
                        "custom secret is needed and the tool is available. "
                        "The result is {action: 'accept'|'decline'|'cancel', content?}: on "
                        "accept, `content` holds the user's values; respect a decline or "
                        "cancel — do not re-ask."
                    ),
                    "input_schema": {
                        "type": "object",
                        "properties": {
                            "message": {
                                "type": "string",
                                "description": "What you need and why, in one or two sentences shown above the form.",
                            },
                            "requestedSchema": {
                                # Some models send the object as a JSON string. The harness
                                # checks this schema before the call reaches the chat, so it
                                # admits a string; the chat parses it and refuses a string that
                                # is not a JSON object.
                                "type": ["object", "string"],
                                "description": "Flat JSON Schema (type 'object', primitive top-level properties only) describing the fields to collect.",
                            },
                        },
                        "required": ["message", "requestedSchema"],
                        "additionalProperties": False,
                    },
                    "render": {"kind": "elicitation"},
                }
            },
        ),
    )


def _build_kit_revision() -> WorkflowRevision:
    return WorkflowRevision(
        name=BUILD_KIT_WORKFLOW_NAME,
        description=BUILD_KIT_WORKFLOW_DESCRIPTION,
        data=WorkflowRevisionData(
            uri=AGENTA_BUILTIN_AGENT_URI,
            parameters={
                "agent": build_agent_template_overlay(),
                "op_access": build_kit_op_access(),
            },
        ),
    )


# The Agenta tools the settings UI lists, with each tool's read-only flag. The tools themselves
# and the defaults live in the SDK and in each agent's saved `agenta_tools` entry.
AGENTA_TOOLS_WORKFLOW_SLUG = "__ag__agenta_tools"


def _agenta_tools_revision() -> WorkflowRevision:
    return WorkflowRevision(
        name="Agenta tools",
        description="The Agenta tools an agent can turn on for every run.",
        data=WorkflowRevisionData(
            uri=AGENTA_BUILTIN_AGENT_URI,
            parameters={
                "op_access": {
                    op: "read" if PLATFORM_OPS[op].read_only else "write"
                    for op in AGENTA_TOOLS
                }
            },
        ),
    )


# Each entry: a reserved slug -> {latest: <ver>, versions: {<ver>: WorkflowRevision factory}}.
_STATIC_WORKFLOWS: Dict[str, Dict[str, Any]] = {
    GETTING_STARTED_WITH_AGENTA_SLUG: {
        "kind": "skill",
        "embeddable": True,
        "latest": "v1",
        "versions": {
            "v1": _skill_revision(GETTING_STARTED_WITH_AGENTA_SKILL),
        },
    },
    REQUEST_CONNECTION_WORKFLOW_SLUG: {
        "kind": "tool",
        "embeddable": True,
        "latest": "v1",
        "versions": {
            "v1": _client_tool_revision(),
        },
    },
    REQUEST_SECRET_WORKFLOW_SLUG: {
        "kind": "tool",
        "embeddable": True,
        "latest": "v1",
        "versions": {"v1": _request_secret_revision()},
    },
    REQUEST_INPUT_WORKFLOW_SLUG: {
        "kind": "tool",
        "embeddable": True,
        "latest": "v1",
        "versions": {
            "v1": _request_input_revision(),
        },
    },
    BUILD_AN_AGENT_SLUG: {
        "kind": "skill",
        "embeddable": True,
        "latest": "v1",
        "versions": {
            "v1": _skill_revision(BUILD_AN_AGENT_SKILL),
        },
    },
    BUILD_KIT_WORKFLOW_SLUG: {
        "kind": "agent_config",
        "embeddable": False,
        "latest": "v1",
        "versions": {
            "v1": _build_kit_revision,
        },
    },
    AGENTA_TOOLS_WORKFLOW_SLUG: {
        "kind": "agent_config",
        "embeddable": False,
        "latest": "v1",
        "versions": {"v1": _agenta_tools_revision},
    },
    BUILDER_AGENT_SLUG: {
        "kind": "agent",
        "embeddable": False,
        # The fields a project may commit for itself; the rest stays in code. Paths start at
        # the root of revision `data`. Not `harness.permissions`: those rules decide which
        # builder tools may run.
        "editable": ["parameters.agent.llm", "parameters.agent.harness.kind"],
        # The lists a project may add items to, after the builder's own, by item kind.
        "extendable": {
            "parameters.agent.tools": "gateway_connection",
            "parameters.agent.mcps": "mcp_server",
            "parameters.agent.skills": "skill_reference",
        },
        "latest": "v1",
        "versions": {"v1": builder_agent_revision},
    },
    AGENTA_APPS_SLUG: {
        "kind": "skill",
        "embeddable": True,
        "latest": "v1",
        "versions": {
            "v1": _skill_revision(AGENTA_APPS_SKILL),
        },
    },
    CREATE_TEMPLATE_SLUG: {
        "kind": "skill",
        "embeddable": True,
        "latest": "v1",
        "versions": {
            "v1": _skill_revision(CREATE_TEMPLATE_SKILL),
        },
    },
}


def _artifact_uuid(*, slug: str) -> UUID:
    """Stable UUIDv5 for a static workflow's artifact (the workflow identity).

    Version-independent: the artifact is the same workflow across every version, so its id must
    not change when the catalogue adds a ``vN+1``. Same for the variant.
    """
    return uuid5(_STATIC_NAMESPACE_UUID, f"artifact:{slug}")


# The builder's artifact id: what the `run_agent_id` claim of a builder run holds.
BUILDER_AGENT_ID = _artifact_uuid(slug=BUILDER_AGENT_SLUG)


def is_builder_agent(agent_id: Optional[UUID]) -> bool:
    """The one predicate that names the builder, read from its reserved static catalog
    identity. The session tools give it a wider scope than any other agent."""
    return agent_id is not None and agent_id == BUILDER_AGENT_ID


def _variant_uuid(*, slug: str) -> UUID:
    return uuid5(_STATIC_NAMESPACE_UUID, f"variant:{slug}")


def _revision_uuid(*, slug: str, version: str) -> UUID:
    """Stable UUIDv5 for one immutable revision (version-scoped, unlike artifact / variant)."""
    return uuid5(_STATIC_NAMESPACE_UUID, f"revision:{slug}:{version}")


class StaticWorkflowCatalog(StaticWorkflowProvider):
    """Code-defined catalogue of static workflows keyed by reserved slug. An entry is
    read-only unless it lists ``editable`` paths."""

    def __init__(
        self,
        *,
        catalog: Optional[Dict[str, Dict[str, Any]]] = None,
    ) -> None:
        self._catalog = catalog if catalog is not None else _STATIC_WORKFLOWS
        self._validate_catalog()
        self._index_by_id = self._build_id_index()

    def _build_id_index(self) -> Dict[UUID, Tuple[str, Optional[str]]]:
        """Map each deterministic id back to ``(slug, version)``.

        Lets an id-only reference (artifact / variant / revision id) resolve through the catalogue
        without a DB query. Artifact and variant ids are version-independent, so they map to
        ``(slug, None)`` (the artifact-level lookup that resolves to ``latest``); a revision id
        maps to its pinned ``(slug, version)``.
        """
        index: Dict[UUID, Tuple[str, Optional[str]]] = {}
        for slug, entry in self._catalog.items():
            index[_artifact_uuid(slug=slug)] = (slug, None)
            index[_variant_uuid(slug=slug)] = (slug, None)
            for version in entry.get("versions") or {}:
                index[_revision_uuid(slug=slug, version=version)] = (slug, version)
        return index

    def _validate_catalog(self) -> None:
        """Fail fast at construction if any entry is malformed. A broken catalogue is a code error,
        not a runtime input error. Each version payload must carry a ``data`` with a ``uri``; the
        WorkflowRevisionData model validates the rest."""
        for slug, entry in self._catalog.items():
            if not slug.startswith(STATIC_SLUG_PREFIX):
                raise ValueError(
                    f"Static workflow slug {slug!r} must start with {STATIC_SLUG_PREFIX!r}."
                )
            latest = entry.get("latest")
            versions = entry.get("versions") or {}
            if latest not in versions:
                raise ValueError(
                    f"Static workflow {slug!r} latest version {latest!r} is not in versions "
                    f"{sorted(versions)}."
                )
            self._validate_editable(slug=slug, editable=entry.get("editable"))
            self._validate_extendable(
                slug=slug,
                extendable=entry.get("extendable"),
                editable=entry.get("editable") or [],
            )
            for version, revision in versions.items():
                if callable(revision):
                    continue
                if (
                    not isinstance(revision, WorkflowRevision)
                    or not revision.data
                    or not revision.data.uri
                ):
                    raise ValueError(
                        f"Static workflow {slug!r} version {version!r} must be a "
                        f"WorkflowRevision with data.uri."
                    )

    @staticmethod
    def _validate_editable(*, slug: str, editable: Any) -> None:
        """An ``editable`` list holds distinct dotted paths under ``parameters``, and no path
        sits inside another (a commit could then write one through the other)."""
        if editable is None:
            return
        if not isinstance(editable, list) or not editable:
            raise ValueError(
                f"Static workflow {slug!r} editable must be a non-empty list of paths."
            )
        paths = []
        for path in editable:
            segments = path.split(".") if isinstance(path, str) else []
            if len(segments) < 2 or segments[0] != "parameters" or not all(segments):
                raise ValueError(
                    f"Static workflow {slug!r} editable path {path!r} must be a dotted "
                    "path under 'parameters'."
                )
            paths.append(tuple(segments))
        for path in paths:
            for other in paths:
                if path != other and other[: len(path)] == path:
                    raise ValueError(
                        f"Static workflow {slug!r} editable path {'.'.join(other)!r} "
                        f"sits inside {'.'.join(path)!r}."
                    )
        if len(set(paths)) != len(paths):
            raise ValueError(f"Static workflow {slug!r} editable paths repeat.")

    @staticmethod
    def _validate_extendable(
        *, slug: str, extendable: Any, editable: List[str]
    ) -> None:
        """An ``extendable`` map holds dotted paths under ``parameters``, each with a known
        item kind, and no path shares a subtree with an ``editable`` path."""
        if extendable is None:
            return
        if not isinstance(extendable, dict) or not extendable:
            raise ValueError(
                f"Static workflow {slug!r} extendable must be a non-empty map of paths."
            )
        editable_paths = [tuple(path.split(".")) for path in editable]
        for path, kind in extendable.items():
            segments = tuple(path.split(".")) if isinstance(path, str) else ()
            if len(segments) < 2 or segments[0] != "parameters" or not all(segments):
                raise ValueError(
                    f"Static workflow {slug!r} extendable path {path!r} must be a dotted "
                    "path under 'parameters'."
                )
            if kind not in get_args(ProjectItemKind):
                raise ValueError(
                    f"Static workflow {slug!r} extendable path {path!r} has unknown kind "
                    f"{kind!r}."
                )
            for other in editable_paths:
                shorter = min(len(segments), len(other))
                if segments[:shorter] == other[:shorter]:
                    raise ValueError(
                        f"Static workflow {slug!r} extendable path {path!r} overlaps "
                        f"editable path {'.'.join(other)!r}."
                    )

    def _entry(self, *, id: Optional[UUID], slug: Optional[str]) -> Dict[str, Any]:
        resolved_slug = slug
        if id is not None:
            match = self._index_by_id.get(id)
            resolved_slug = match[0] if match is not None else None
        return (self._catalog.get(resolved_slug) if resolved_slug else None) or {}

    def editable_paths(
        self,
        *,
        id: Optional[UUID] = None,
        slug: Optional[str] = None,
    ) -> List[str]:
        return list(self._entry(id=id, slug=slug).get("editable") or [])

    def extendable_lists(
        self,
        *,
        id: Optional[UUID] = None,
        slug: Optional[str] = None,
    ) -> Dict[str, ProjectItemKind]:
        return dict(self._entry(id=id, slug=slug).get("extendable") or {})

    def list_slugs(self) -> List[str]:
        """Every reserved slug in the catalogue, in declaration order.

        The public way to enumerate the catalogue (each slug resolves through
        :meth:`retrieve_revision`); callers must not reach into the backing dict."""
        return list(self._catalog)

    def is_static_slug(self, slug: Optional[str]) -> bool:
        return is_static_workflow_slug(slug)

    def is_static_id(self, entity_id: Optional[UUID]) -> bool:
        return entity_id is not None and entity_id in self._index_by_id

    def is_embeddable(
        self,
        *,
        id: Optional[UUID] = None,
        slug: Optional[str] = None,
    ) -> bool:
        resolved_slug = slug
        if id is not None:
            match = self._index_by_id.get(id)
            if match is not None:
                resolved_slug = match[0]

        if resolved_slug is None:
            return True

        entry = self._catalog.get(resolved_slug)
        if not entry:
            return True
        return bool(entry.get("embeddable", True))

    def retrieve_revision(
        self,
        *,
        id: Optional[UUID] = None,
        slug: Optional[str] = None,
        version: Optional[str] = None,
    ) -> Optional[WorkflowRevision]:
        # id-only ref: the reverse index maps a synthetic id (deploy emits artifact / variant ids)
        # to (slug, version), so it resolves through the catalogue and never DB-queries. An id wins
        # when given, since it already encodes its own slug/version.
        if id is not None:
            match = self._index_by_id.get(id)
            if match is None:
                return None
            slug, version = match

        if slug is None:
            return None

        entry = self._catalog.get(slug)
        if not entry:
            return None

        versions: Dict[str, Any] = entry.get("versions") or {}

        # No version -> latest (the artifact-level lookup). A version pins that immutable revision.
        # "Latest" is never a version value; it is the no-version lookup.
        resolved_version = version if version is not None else entry.get("latest")
        version_key = self._match_version(versions, resolved_version)
        if version_key is None:
            return None

        return self._build_revision(
            slug=slug,
            version=version_key,
            declared=versions[version_key],
        )

    @staticmethod
    def _match_version(
        versions: Dict[str, Any],
        version: Optional[Union[str, int]],
    ) -> Optional[str]:
        """The stored version key matching ``version`` under normalized comparison, or None.

        Every version compare in this catalogue routes through here so ``"v1"``, ``"1"``, and ``1``
        all resolve the same declared revision.
        """
        target = normalize_static_version(version)
        for stored in versions:
            if normalize_static_version(stored) == target:
                return stored
        return None

    @staticmethod
    def _declared_revision(
        declared: WorkflowRevisionDeclaration,
    ) -> WorkflowRevision:
        return declared() if callable(declared) else declared

    def _build_revision(
        self,
        *,
        slug: str,
        version: str,
        declared: WorkflowRevisionDeclaration,
    ) -> WorkflowRevision:
        declared = self._declared_revision(declared)
        # A snippet (skill) keeps only uri + parameters; for runnable static workflows this is a
        # no-op. Flags are inferred: is_skill from the uri, is_static from the (reserved) slug.
        data = normalize_snippet_data(declared.data)
        flags = infer_flags_from_data(data=data, slug=slug)

        # Take the declared content (name / description / data) and stamp the structural fields
        # (ids / slug / version) + the inferred flags.
        return declared.model_copy(
            update={
                "id": _revision_uuid(slug=slug, version=version),
                "slug": slug,
                "version": version,
                "flags": WorkflowRevisionFlags(**flags.model_dump()),
                "data": data,
                "workflow_id": _artifact_uuid(slug=slug),
                "workflow_slug": slug,
                "workflow_variant_id": _variant_uuid(slug=slug),
                # `model_copy` skips the alias sync of `model_post_init`. The generic names
                # are what a run's resolved references are built from, and a static agent's
                # tools bind its artifact id from them.
                "artifact_id": _artifact_uuid(slug=slug),
                "artifact_slug": slug,
                "variant_id": _variant_uuid(slug=slug),
            }
        )
