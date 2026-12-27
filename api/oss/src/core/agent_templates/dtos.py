import re
from pathlib import Path, PurePosixPath
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Discriminator,
    Field,
    Tag,
    field_validator,
    model_validator,
)

from oss.src.core.workflows.dtos import WorkflowRevisionData


class InternalTemplateSource(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["internal"] = "internal"
    key: str = Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


_GITHUB_REPO_URL = re.compile(
    r"^https://github\.com/"
    r"(?P<owner>[A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))/"
    r"(?P<repo>[A-Za-z0-9._-]{1,100}?)(?:\.git)?/?$"
)
_FULL_COMMIT = re.compile(r"^[0-9a-fA-F]{40}$")
_ABBREVIATED_COMMIT = re.compile(r"^[0-9a-fA-F]{4,39}$")
_MAX_GITHUB_PATH_SEGMENTS = 32
_MAX_GITHUB_PATH_CHARACTERS = 1024
_COMMIT_INSTRUCTIONS = (
    "Supply the full 40-character commit SHA the branch, tag or pull request head "
    "points to (for example the output of `git rev-parse <ref>`)."
)


def normalize_github_repo_url(value: str) -> str:
    match = _GITHUB_REPO_URL.match(value.strip())
    if not match or match.group("repo") in {".", ".."}:
        raise ValueError(
            "The repository URL must be a public GitHub URL of the form "
            "https://github.com/<owner>/<repo>."
        )
    # GitHub owner and repository names are case-insensitive.
    return f"https://github.com/{match.group('owner')}/{match.group('repo')}".lower()


class GitHubTemplateSource(BaseModel):
    """A package directory in a public GitHub repository at one exact commit.

    Branches, tags and abbreviated SHAs are rejected, never resolved: the caller
    resolves a mutable revision before loading, so the backend fetches only
    immutable content.
    """

    model_config = ConfigDict(extra="forbid")

    kind: Literal["github"] = "github"
    repo_url: str = Field(max_length=256)
    commit: str
    path: str = Field(max_length=_MAX_GITHUB_PATH_CHARACTERS)

    @model_validator(mode="before")
    @classmethod
    def reject_mutable_revision_fields(cls, value: Any) -> Any:
        if isinstance(value, dict):
            for field in ("ref", "branch", "tag"):
                if field in value:
                    raise ValueError(
                        f"'{field}' is not supported; GitHub templates load from "
                        f"'commit' only. {_COMMIT_INSTRUCTIONS}"
                    )
        return value

    @field_validator("repo_url")
    @classmethod
    def normalize_repo_url(cls, value: str) -> str:
        return normalize_github_repo_url(value)

    @field_validator("commit")
    @classmethod
    def require_full_commit(cls, value: str) -> str:
        value = value.strip()
        if _FULL_COMMIT.match(value):
            return value.lower()
        if _ABBREVIATED_COMMIT.match(value):
            raise ValueError(
                f"commit {value!r} looks like an abbreviated SHA, which is not "
                f"accepted. {_COMMIT_INSTRUCTIONS}"
            )
        raise ValueError(
            f"commit {value!r} is not a commit SHA; a branch or tag name is not "
            f"accepted. {_COMMIT_INSTRUCTIONS}"
        )

    @field_validator("path")
    @classmethod
    def require_package_directory(cls, value: str) -> str:
        normalized = value[:-1] if value.endswith("/") else value
        parts = normalized.split("/")
        if (
            not normalized
            or normalized.startswith("/")
            or "\\" in normalized
            or any(ord(char) < 32 for char in normalized)
            or any(part in {"", ".", ".."} for part in parts)
            or len(parts) > _MAX_GITHUB_PATH_SEGMENTS
        ):
            raise ValueError(
                "path must name the package directory as a relative path inside "
                "the repository, such as 'packages/my-template/1.0.0'."
            )
        return PurePosixPath(normalized).as_posix()

    @property
    def owner(self) -> str:
        return self.repo_url.split("/")[3]

    @property
    def repo(self) -> str:
        return self.repo_url.split("/")[4]


class TemplateRepositoryEntry(BaseModel):
    """One template package directory found in a repository scan."""

    path: str
    name: str
    version: str | None = None
    description: str | None = None


class TemplateRepositoryScan(BaseModel):
    repo_url: str
    # The full SHA the scanned ref resolved to; load each entry at this commit.
    commit: str
    templates: list[TemplateRepositoryEntry]


_SHA256_DIGEST_PATTERN = r"^sha256:[0-9a-f]{64}$"


class TemplateSourcePin(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: str = Field(min_length=1, max_length=128)
    digest: str = Field(pattern=_SHA256_DIGEST_PATTERN)


class UploadTemplateSource(BaseModel):
    """A zip the user uploaded as a staged session attachment.

    Attachments are immutable once ready (the row keeps a content digest), so the
    reference itself pins the bytes.
    """

    model_config = ConfigDict(extra="forbid")

    kind: Literal["upload"] = "upload"
    staging_session_id: str = Field(min_length=1, max_length=256)
    attachment_id: UUID


class SessionFileTemplateSource(BaseModel):
    """A zip in a session's working directory, such as one an agent wrote in chat.

    The file is mutable, so load requires the pin that validation returned and
    rejects bytes that no longer match it.
    """

    model_config = ConfigDict(extra="forbid")

    kind: Literal["session_file"] = "session_file"
    session_id: str = Field(min_length=1, max_length=256)
    path: str = Field(min_length=1, max_length=1024)
    pin: TemplateSourcePin | None = None


ArchiveTemplateSource = UploadTemplateSource | SessionFileTemplateSource


def _source_kind(value: Any) -> str:
    # Callers that predate the source union send an internal key without a kind.
    if isinstance(value, dict):
        return value.get("kind", "internal")
    return getattr(value, "kind", "internal")


TemplateSource = Annotated[
    Annotated[InternalTemplateSource, Tag("internal")]
    | Annotated[UploadTemplateSource, Tag("upload")]
    | Annotated[SessionFileTemplateSource, Tag("session_file")]
    | Annotated[GitHubTemplateSource, Tag("github")],
    Discriminator(_source_kind),
]


class ResolvedTemplateSource(BaseModel):
    model_config = ConfigDict(extra="forbid", arbitrary_types_allowed=True)

    source: TemplateSource
    root: Path
    version: str
    digest: str
    # The package's own plugin name. Archive sources have no catalog key.
    package_key: str | None = None

    @property
    def key(self) -> str:
        if isinstance(self.source, InternalTemplateSource):
            return self.source.key
        if not self.package_key:
            raise ValueError("A staged template source needs its package key.")
        return self.package_key


class GatewayTemplateChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")

    connection_key: str
    kind: Literal["gateway"]
    provider: str
    integration: str


class MCPTemplateChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")

    connection_key: str
    kind: Literal["mcp"]
    server: str


class SkipTemplateChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")

    connection_key: str
    kind: Literal["skip"]


TemplateConnectionChoice = Annotated[
    GatewayTemplateChoice | MCPTemplateChoice | SkipTemplateChoice,
    Field(discriminator="kind"),
]


class TemplateLoadCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: TemplateSource
    base_revision: WorkflowRevisionData
    ui_build_kit_enabled: bool = False
    ui_disabled_ops: list[str] = Field(default_factory=list, max_length=128)
    ui_op_permissions: dict[str, Literal["allow", "ask"]] = Field(
        default_factory=dict, max_length=128
    )
    staging_session_id: str | None = Field(default=None, min_length=1, max_length=256)
    attachment_ids: list[UUID] = Field(default_factory=list, max_length=10)
    initial_message: str
    connection_choices: list[TemplateConnectionChoice] = Field(default_factory=list)
    request_key: str
    # Create the agent and its files only; the caller sends `first_message` itself.
    create_only: bool = False


class TemplateFirstMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The composed setup message, and the text the person sees in its place.
    content: str
    display_content: str


class TemplateLoadResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    workflow_id: UUID
    workflow_slug: str
    variant_id: UUID
    revision_id: UUID
    # Null on a create-only load, which starts no session.
    session_id: str | None = None
    execution_id: str | None = None
    input_id: UUID | None = None
    replayed: bool
    # Template files not written: the agent has no drive created in this load.
    skipped_files: list[str] = []
    # Set on a create-only load only.
    first_message: TemplateFirstMessage | None = None


class TemplateValidationIssue(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str
    # Package-relative file, and the manifest field inside it when one applies.
    path: str | None = None
    field: str | None = None
    message: str
    next_step: str | None = None


class TemplateValidationResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    valid: bool
    version: str | None = None
    digest: str | None = None
    supported_schema_versions: list[str]
    issues: list[TemplateValidationIssue] = Field(default_factory=list)


# --- Agent export ------------------------------------------------------------------

_TEMPLATE_KEY_PATTERN = r"^[a-z0-9]+(?:-[a-z0-9]+)*$"
# Safe in a file name: the zip is served as `<key>-<version>.zip`.
_TEMPLATE_VERSION_PATTERN = r"^[0-9A-Za-z][0-9A-Za-z.+_-]*$"

AgentTemplateExportExcludedKind = Literal[
    "runtime_setting",
    "subagent",
    "automation",
    "mcp_server",
    "connection",
    "skill",
    "agent_files",
    "tool",
]


class AgentTemplateExportMetadata(BaseModel):
    """The package identity, editable before export."""

    model_config = ConfigDict(extra="forbid")

    key: str = Field(min_length=1, max_length=64, pattern=_TEMPLATE_KEY_PATTERN)
    name: str = Field(min_length=1, max_length=200)
    version: str = Field(min_length=1, max_length=64, pattern=_TEMPLATE_VERSION_PATTERN)
    description: str = Field(min_length=1, max_length=1000)


class AgentTemplateExportSelection(BaseModel):
    """Which parts go into the package. A list left out (null) takes the default parts;
    an empty list takes none. Agent files are leaf file paths only and default to none."""

    model_config = ConfigDict(extra="forbid")

    include_instructions: bool = True
    include_skill_names: list[str] | None = Field(default=None, max_length=256)
    include_connection_keys: list[str] | None = Field(default=None, max_length=256)
    include_mcp_server_names: list[str] | None = Field(default=None, max_length=256)
    include_automation_keys: list[str] | None = Field(default=None, max_length=256)
    include_agent_file_paths: list[str] = Field(default_factory=list, max_length=256)


class AgentTemplateExportInstructions(BaseModel):
    content: str
    size: int
    is_included_by_default: bool = True


class AgentTemplateExportSkillPreview(BaseModel):
    name: str
    description: str
    file_count: int
    size: int
    is_included_by_default: bool = True


class AgentTemplateExportConnectionOption(BaseModel):
    """One way to meet a connection: a gateway integration or an MCP server in mcp.json."""

    kind: Literal["gateway", "mcp"]
    provider: str | None = None
    integration: str | None = None
    server: str | None = None


class AgentTemplateExportPermissions(BaseModel):
    default: str | None = None
    tools: dict[str, str] = Field(default_factory=dict)


class AgentTemplateExportConnectionPreview(BaseModel):
    key: str
    required: bool
    purpose: str
    options: list[AgentTemplateExportConnectionOption]
    permissions: AgentTemplateExportPermissions | None = None
    setup_notes: str | None = None
    is_included_by_default: bool = True


class AgentTemplateExportMCPServerPreview(BaseModel):
    name: str
    url: str
    transport: Literal["streamable-http"] = "streamable-http"
    is_included_by_default: bool = True


class AgentTemplateExportAutomationPreview(BaseModel):
    key: str
    name: str
    required: bool
    trigger_type: Literal["schedule", "subscription"]
    summary: str
    inputs_fields: Any = None
    setup_notes: str | None = None
    is_included_by_default: bool = True


class AgentTemplateExportFileEntry(BaseModel):
    """One home-drive tree entry. `path`, `is_folder` and `size` match `MountFile`."""

    path: str
    is_folder: bool = False
    size: int = 0
    is_selectable: bool = True
    reason: str | None = None
    # Of the bytes the preview scanned; null when the file was not scanned.
    digest: str | None = None


class AgentTemplateExportContents(BaseModel):
    instructions: AgentTemplateExportInstructions
    skills: list[AgentTemplateExportSkillPreview] = Field(default_factory=list)
    connections: list[AgentTemplateExportConnectionPreview] = Field(
        default_factory=list
    )
    mcp_servers: list[AgentTemplateExportMCPServerPreview] = Field(default_factory=list)
    automations: list[AgentTemplateExportAutomationPreview] = Field(
        default_factory=list
    )
    agent_files: list[AgentTemplateExportFileEntry] = Field(default_factory=list)
    is_agent_files_truncated: bool = False


class AgentTemplateExportExcludedItem(BaseModel):
    """A part of the agent the package leaves out, and why.

    For one item, `name` is that item's own name in the agent configuration: the skill,
    MCP server, tool or automation name, the connection key, or the runtime setting key
    (`llm`, `harness`, `runner`, `sandbox`). For a whole section the caller may not read,
    `name` is the section label ("MCP servers", "Automations", "Agent files") and no item
    of that section is named, so nothing hidden leaks."""

    kind: AgentTemplateExportExcludedKind
    name: str
    reason: str


class AgentTemplateExportPossibleSecret(BaseModel):
    """An advisory match of a known credential format. `path` is package-relative."""

    code: str
    path: str
    line: int
    excerpt: str
    message: str


class AgentTemplateExportLimits(BaseModel):
    max_files: int
    max_file_bytes: int
    max_total_bytes: int
    max_archive_bytes: int


class AgentTemplateExportPreviewResult(BaseModel):
    metadata: AgentTemplateExportMetadata
    contents: AgentTemplateExportContents
    excluded: list[AgentTemplateExportExcludedItem] = Field(default_factory=list)
    possible_secrets: list[AgentTemplateExportPossibleSecret] = Field(
        default_factory=list
    )
    is_scan_incomplete: bool = False
    possible_secrets_note: str | None = None
    # Of every scanned part except the agent files, which carry their own.
    content_digest: str
    limits: AgentTemplateExportLimits


class AgentTemplateExportPin(BaseModel):
    """The digests a preview returned. An export with a pin is refused when the agent or
    a pinned file changed since, so the package holds the content that was scanned."""

    model_config = ConfigDict(extra="forbid")

    content_digest: str = Field(pattern=_SHA256_DIGEST_PATTERN)
    # By leaf file path. A selected file the preview did not scan has no entry.
    agent_file_digests: dict[
        str, Annotated[str, Field(pattern=_SHA256_DIGEST_PATTERN)]
    ] = Field(default_factory=dict, max_length=256)


class AgentTemplateExportArchive(BaseModel):
    """A validated package as deterministic zip bytes."""

    content: bytes
    key: str
    version: str
    digest: str

    @property
    def filename(self) -> str:
        return f"{self.key}-{self.version}.zip"


class AgentTemplateDirectoryExportResult(BaseModel):
    """A validated package written unzipped into a fresh folder of the session drive."""

    output_dir: str
    files: list[str]
    key: str
    version: str
    digest: str
    excluded: list[AgentTemplateExportExcludedItem] = Field(default_factory=list)
    possible_secrets: list[AgentTemplateExportPossibleSecret] = Field(
        default_factory=list
    )
    is_scan_incomplete: bool = False
    possible_secrets_note: str | None = None
