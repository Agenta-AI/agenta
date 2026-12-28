"""Deterministic agent export: an agent's configuration as an Agent Plugin package.

The exporter reads the agent's latest revision, its skills, gateway connections, portable
MCP servers, automations and home-drive files from the services that own them. It calls no
model and starts no sandbox. Every package passes the same parser the loader uses before it
leaves: as zip bytes for a download, or unzipped into a fresh folder of a session drive.

Each section is read only when the caller may read it. A preview leaves an unreadable
section out and says so in `excluded`; an export that names a part of one is refused.
"""

import asyncio
import hashlib
import io
import json
import re
import secrets
import zipfile
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from typing import Any, Callable, Iterator, Optional, Protocol
from urllib.parse import urlsplit
from uuid import UUID

import aiohttp
import yaml
from miniopy_async.error import MinioException
from pydantic import ValidationError

from agenta.sdk.agents import SkillTemplate

from oss.src.core.access.dtos import ResourceKind, ResourceRef
from oss.src.core.access.permissions.types import Permission
from oss.src.core.agent_templates.archive import (
    PackageLimits,
    PackageTreeWriter,
    member_parts,
)
from oss.src.core.agent_templates.dtos import (
    AgentTemplateDirectoryExportResult,
    AgentTemplateExportArchive,
    AgentTemplateExportAutomationPreview,
    AgentTemplateExportConnectionOption,
    AgentTemplateExportConnectionPreview,
    AgentTemplateExportContents,
    AgentTemplateExportExcludedItem,
    AgentTemplateExportExcludedKind,
    AgentTemplateExportFileEntry,
    AgentTemplateExportInstructions,
    AgentTemplateExportLimits,
    AgentTemplateExportMCPServerPreview,
    AgentTemplateExportMetadata,
    AgentTemplateExportPermissions,
    AgentTemplateExportPin,
    AgentTemplateExportPossibleSecret,
    AgentTemplateExportPreviewResult,
    AgentTemplateExportSelection,
    AgentTemplateExportSkillPreview,
    InternalTemplateSource,
    ResolvedTemplateSource,
)
from oss.src.core.agent_templates.exceptions import (
    TemplateExportAgentNotFound,
    TemplateExportChanged,
    TemplateExportDriveError,
    TemplateExportInvalid,
    TemplateExportSelectionDenied,
    TemplatePackageInvalid,
    TemplateSourceInvalid,
)
from oss.src.core.agent_templates.parser import (
    RESERVED_WORKSPACE_ROOTS,
    TemplatePackageParser,
    workspace_path,
)
from oss.src.core.agent_templates.scanner import scan_possible_secrets
from oss.src.core.agent_templates.sources import package_digest
from oss.src.core.gateways.mcps.dtos import URL_SECRET_PLACEHOLDER
from oss.src.core.mounts.service import validate_file_path
from oss.src.core.mounts.types import (
    MountError,
    MountFileNotFound,
    MountPathInvalid,
    MountPreconditionFailed,
)
from oss.src.core.shared.dtos import Reference
from oss.src.core.store.types import StoreObjectTooLarge
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

PLUGIN_SCHEMA_URL = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"
MCP_SCHEMA_URL = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"
DEFAULT_TEMPLATE_VERSION = "1.0.0"
DEFAULT_PARENT_DIR = "templates"

MAX_PREVIEW_ENTRIES = 2000
MAX_PREVIEW_SCAN_BYTES = 8 * 1024 * 1024
MAX_PREVIEW_SCAN_WORKERS = 8
MAX_POSSIBLE_SECRETS = 200
MAX_CLAIM_ATTEMPTS = 5

_ZIP_TIMESTAMP = (2020, 1, 1, 0, 0, 0)
_ZIP_FILE_MODE = 0o100644
_ZIP_UNIX_SYSTEM = 3
_PLATFORM_SLUG_PREFIX = "__ag__"
# The package files that hold saved automation inputs, trigger settings and MCP URLs.
_MANIFEST_FILES = ("ai.agenta/agents.json", "mcp.json")
_RUNTIME_SETTINGS = ("llm", "harness", "runner", "sandbox")
_UNPORTABLE_TOOL_TYPES = {"code", "client", "reference"}
_TEMPLATE_PERMISSIONS = {"inherit", "allow", "ask", "deny", "allow_reads"}
_SKILL_FILE_MAX_BYTES = 200_000
# `ai.agenta/agents/<key>/files/` comes before an agent file's own path in the package.
_AGENT_FILE_PREFIX_SEGMENTS = 4

_REASON_TOO_LARGE = "Larger than the 1 MiB per-file limit."
_REASON_BINARY = "Binary or non-UTF-8 file."
_REASON_RESERVED = "Reserved startup or configuration path."
_REASON_INTERNAL = "Internal runtime folder."
_REASON_UNSAFE_PATH = "This path cannot be stored in a template."
_REASON_TOO_DEEP = "Too deeply nested for a template."
_EXCLUDED_ROOT_FOLDERS = {
    ".tools": "Internal tools folder.",
    ".apps": "Internal apps folder.",
    "agents": _REASON_INTERNAL,
    # The loader reads a leading `agent-files/` as the home drive itself.
    "agent-files": _REASON_RESERVED,
}
# Common file types that are not UTF-8 text. Refused by name, so the preview marks them
# without a read: a file its read budget skips stays selectable and can fail the export.
_BINARY_SUFFIXES = frozenset(
    """
    .zip .gz .tgz .bz2 .xz .zst .7z .rar .tar .jar .whl
    .png .jpg .jpeg .gif .webp .avif .heic .bmp .ico .tif .tiff .psd
    .mp3 .wav .ogg .flac .m4a .mp4 .mov .webm .mkv .avi
    .pdf .docx .xlsx .pptx .epub
    .woff .woff2 .ttf .otf .eot
    .sqlite .sqlite3 .db .parquet .pkl .npy .pyc .so .dylib .dll .exe .wasm
    """.split()
)
_NOTE_LISTING_LIMIT = (
    "Some agent files were not listed or scanned because the preview limit was reached."
)
_NOTE_READ_LIMIT = (
    "Some agent files were not scanned because the preview read limit was reached."
)
_NOTE_READ_FAILED = "Some agent files could not be read for scanning."
_NOTE_TOO_MANY_SECRETS = (
    f"More than {MAX_POSSIBLE_SECRETS} possible secrets were found; only the first "
    f"{MAX_POSSIBLE_SECRETS} are shown."
)
_REASON_PACKAGE_LIMIT = "The selected files exceed the 4 MiB package limit."
_REASON_GATEWAY_TOOL = "Only a Composio integration can be part of a template."
# Higher is stricter. Merging two policies for one integration keeps the stricter value.
# Operational storage failures; programming errors still propagate.
_STORAGE_ERRORS = (MountError, MinioException, aiohttp.ClientError, OSError)
_PERMISSION_RANK = {"inherit": 0, "allow": 1, "allow_reads": 2, "ask": 3, "deny": 4}
_REASON_MCP_URL = (
    "Endpoint passes credentials or parameters in the URL, which template mcp.json "
    "cannot represent safely."
)
_REASON_MCP_NO_URL = "The MCP server has no URL that a template can carry."
_REASON_MCP_TOOL_FILTER = (
    "Endpoint restricts allowed tools with a filter that template export cannot "
    "represent."
)


class ExportAccess(Protocol):
    """The caller's decisions: project-wide with no resource, else on one resource."""

    async def allows(
        self, *, action: Permission, resource: Optional[ResourceRef] = None
    ) -> bool: ...


class RequestExportAccess:
    """`ExportAccess` for the current request's principal in one project."""

    def __init__(self, *, project_id: UUID) -> None:
        self._project_id = project_id

    async def allows(
        self, *, action: Permission, resource: Optional[ResourceRef] = None
    ) -> bool:
        from oss.src.core.access.context import get_request_access
        from oss.src.core.access.service import get_access_service

        access = get_request_access()
        if access is None:
            return False
        decision = await get_access_service().check_request(
            access=access,
            action=action,
            project_id=self._project_id,
            resource=resource,
        )
        return decision.allowed


@dataclass
class _Connection:
    preview: AgentTemplateExportConnectionPreview
    servers: set[str]
    integration: Optional[str]

    def requirement(self) -> dict[str, Any]:
        requirement: dict[str, Any] = {
            "key": self.preview.key,
            "required": self.preview.required,
            "purpose": self.preview.purpose,
            "options": [
                option.model_dump(exclude_none=True) for option in self.preview.options
            ],
        }
        if self.preview.permissions is not None:
            requirement["policy"] = {
                "permissions": self.preview.permissions.model_dump(exclude_none=True)
            }
        return requirement


@dataclass
class _Automation:
    recipe: dict[str, Any]
    connection_key: Optional[str]

    def preview(self) -> AgentTemplateExportAutomationPreview:
        trigger = self.recipe["trigger"]
        return AgentTemplateExportAutomationPreview(
            key=self.recipe["key"],
            name=self.recipe["name"],
            required=self.recipe["required"],
            trigger_type=trigger["type"],
            summary=trigger.get("schedule") or trigger.get("event_key"),
            inputs_fields=self.recipe.get("inputs_fields"),
        )


@dataclass
class _Plan:
    project_id: UUID
    agent_id: UUID
    metadata: AgentTemplateExportMetadata
    instructions: str
    skills: dict[str, SkillTemplate] = field(default_factory=dict)
    mcp_servers: dict[str, str] = field(default_factory=dict)
    connections: dict[str, _Connection] = field(default_factory=dict)
    automations: dict[str, _Automation] = field(default_factory=dict)
    excluded: list[AgentTemplateExportExcludedItem] = field(default_factory=list)
    can_read_triggers: bool = False
    can_read_mcp: bool = False
    # The home drive, when the caller may read it.
    drive_id: Optional[UUID] = None

    def exclude(
        self, kind: AgentTemplateExportExcludedKind, name: str, reason: str
    ) -> None:
        self.excluded.append(
            AgentTemplateExportExcludedItem(kind=kind, name=name, reason=reason)
        )


@dataclass
class _Selected:
    include_instructions: bool
    skills: list[str]
    mcp_servers: list[str]
    connections: list[str]
    automations: list[str]
    agent_files: dict[str, bytes]


class _PossibleSecrets:
    """The possible secrets of one export, capped at `MAX_POSSIBLE_SECRETS`.

    Each scan asks for one match more than the room left, so a full list knows whether
    more matches existed."""

    def __init__(self) -> None:
        self.items: list[AgentTemplateExportPossibleSecret] = []
        self.is_truncated = False

    @property
    def room(self) -> int:
        return MAX_POSSIBLE_SECRETS - len(self.items)

    def scan(self, text: str, *, path: str) -> None:
        if self.room <= 0:
            self.is_truncated = self.is_truncated or bool(
                scan_possible_secrets(text, path=path, max_matches=1)
            )
            return
        self.add(scan_possible_secrets(text, path=path, max_matches=self.room + 1))

    def add(self, found: list[AgentTemplateExportPossibleSecret]) -> None:
        room = self.room
        if len(found) > room:
            self.is_truncated = True
        self.items.extend(found[: max(room, 0)])


def _scan_note(*notes: Optional[str]) -> Optional[str]:
    present = [note for note in notes if note]
    return " ".join(present) if present else None


def _combine_permissions(values: list[str]) -> str:
    """One permission for one tool from every source, the same in every agent mode.

    The gateway resolves `inherit` against the agent's run mode, so `inherit` is not
    simply weaker than an explicit value. `deny` wins. `inherit` beside only `allow`
    stays `inherit` (allow adds nothing). `inherit` beside `ask` or `allow_reads` has no
    value that matches in every mode, so it becomes `deny`. Explicit values alone take
    the strictest."""
    if "deny" in values:
        return "deny"
    if "inherit" in values:
        return "inherit" if set(values) <= {"inherit", "allow"} else "deny"
    return max(values, key=_PERMISSION_RANK.__getitem__)


def _merge_permissions(
    policies: list[Optional[AgentTemplateExportPermissions]],
) -> Optional[AgentTemplateExportPermissions]:
    """One policy for several tools of one integration, whatever their order.

    Every source counts: a tool saved without a policy, or a policy without a default,
    means `inherit`. A tool named in any policy combines what each policy gives it (its
    own entry there, else that policy's default), the way the gateway resolves one
    tool; unnamed tools combine the defaults."""
    sources = [
        policy or AgentTemplateExportPermissions(default="inherit")
        for policy in policies
    ]
    names = sorted({name for policy in sources for name in policy.tools})
    default = _combine_permissions([p.default or "inherit" for p in sources])
    tools = {
        name: _combine_permissions(
            [p.tools.get(name, p.default or "inherit") for p in sources]
        )
        for name in names
    }
    if default == "inherit" and not tools:
        return None
    return AgentTemplateExportPermissions(default=default, tools=tools)


@dataclass
class _ScanReads:
    """Why some selectable files went unscanned in a preview."""

    budget_hit: bool = False
    failed: bool = False


@dataclass
class _ScanBudget:
    remaining: int = MAX_PREVIEW_SCAN_BYTES
    pending: int = 0
    condition: asyncio.Condition = field(default_factory=asyncio.Condition)


def _slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return slug[:64].strip("-")


def _unique(base: str, taken: set[str]) -> str:
    base = base or "item"
    candidate, number = base, 2
    while candidate in taken:
        suffix = f"-{number}"
        candidate = f"{base[: 64 - len(suffix)].strip('-')}{suffix}"
        number += 1
    taken.add(candidate)
    return candidate


def _json_bytes(value: Any) -> bytes:
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def skill_markdown(skill: SkillTemplate) -> str:
    frontmatter: dict[str, Any] = {
        "name": skill.name,
        "description": skill.description,
    }
    if skill.disable_model_invocation:
        frontmatter["disable-model-invocation"] = True
    header = yaml.safe_dump(
        frontmatter, sort_keys=False, allow_unicode=True, width=1_000_000
    )
    return f"---\n{header}---\n\n{skill.body.strip()}\n"


def skill_file_path(path: str) -> str:
    """A bundled skill file path in canonical form: `./references/a.md` and
    `references//a.md` both become `references/a.md`. `SkillFile` already refuses `..`,
    absolute paths and backslashes."""
    return "/".join(part for part in path.split("/") if part not in ("", "."))


def _skill_paths_collide(paths: list[str]) -> bool:
    """Whether a skill's file paths break the package writer's collision rules: the
    same path after case folding, a path that is also a folder of another, or a file
    that would replace the composed `SKILL.md`."""
    files: set[str] = set()
    folders: set[str] = set()
    for path in paths:
        key = path.casefold()
        if not key or key == "skill.md" or key in files or key in folders:
            return True
        files.add(key)
        parts = key.split("/")
        folders.update("/".join(parts[:depth]) for depth in range(1, len(parts)))
    return bool(files & folders)


def _skill_files(skill: SkillTemplate) -> dict[str, bytes]:
    files = {"SKILL.md": skill_markdown(skill).encode("utf-8")}
    for item in skill.files:
        files[skill_file_path(item.path)] = item.content.encode("utf-8")
    return files


def _digest(body: bytes) -> str:
    return "sha256:" + hashlib.sha256(body).hexdigest()


def _instructions_path(key: str) -> str:
    return f"ai.agenta/agents/{key}/AGENTS.md"


def agent_file_package_path(key: str, path: str) -> str:
    return f"ai.agenta/agents/{key}/files/{path}"


def _permissions(value: Any) -> Optional[AgentTemplateExportPermissions]:
    """The template-supported part of a saved permissions object, or None."""
    if not isinstance(value, dict):
        return None
    default = value.get("default")
    tools = value.get("tools") if isinstance(value.get("tools"), dict) else {}
    permissions = AgentTemplateExportPermissions(
        default=default if default in _TEMPLATE_PERMISSIONS else None,
        tools={
            name: permission
            for name, permission in tools.items()
            if isinstance(name, str) and name and permission in _TEMPLATE_PERMISSIONS
        },
    )
    if permissions.default is None and not permissions.tools:
        return None
    return permissions


def _mcp_url_reason(url: Optional[str], binding_kind: Optional[str]) -> Optional[str]:
    """Why an MCP endpoint cannot be carried in mcp.json, or None when it can."""
    if not url:
        return _REASON_MCP_NO_URL
    if binding_kind in {"url", "query"} or URL_SECRET_PLACEHOLDER in url:
        return _REASON_MCP_URL
    try:
        parts = urlsplit(url)
        parts.port  # noqa: B018 - raises on an invalid port
    except ValueError:
        return _REASON_MCP_NO_URL
    if parts.scheme not in {"http", "https"} or not parts.hostname:
        return _REASON_MCP_NO_URL
    # Any userinfo counts, even an empty one (`https://@host/`).
    if (
        parts.username is not None
        or parts.password is not None
        or "@" in parts.netloc
        or parts.query
        or parts.fragment
    ):
        return _REASON_MCP_URL
    return None


def _has_tool_filter(value: Any) -> bool:
    """Whether a saved MCP policy limits which tools the server offers."""
    if not isinstance(value, dict):
        return False
    mode = value.get("mode")
    return (mode is not None and mode != "all") or bool(value.get("names"))


def folder_exclusion_reason(path: str) -> Optional[str]:
    """Why a home-drive folder is listed but never exported, or None."""
    parts = path.strip("/").split("/")
    for part in parts:
        if part == ".git":
            return "Git metadata folder."
        if part.startswith(".agenta-"):
            return _REASON_INTERNAL
    root = parts[0]
    if root in _EXCLUDED_ROOT_FOLDERS:
        return _EXCLUDED_ROOT_FOLDERS[root]
    if root.lower() in RESERVED_WORKSPACE_ROOTS:
        return _REASON_RESERVED
    return None


def file_exclusion_reason(
    path: str, *, size: int, limits: PackageLimits
) -> Optional[str]:
    """Why a home-drive file cannot be exported, from its path and listed size only."""
    parts = path.split("/")
    if len(parts) > 1:
        reason = folder_exclusion_reason("/".join(parts[:-1]))
        if reason is not None:
            return reason
    if parts[-1].startswith(".agenta-") or (len(parts) == 1 and parts[0] == "agents"):
        return _REASON_INTERNAL
    if parts[0].lower() in RESERVED_WORKSPACE_ROOTS or parts[0] == "agent-files":
        return _REASON_RESERVED
    try:
        member_parts(path)
        workspace_path(path)
    except (TemplateSourceInvalid, TemplatePackageInvalid):
        return _REASON_UNSAFE_PATH
    if len(parts) + _AGENT_FILE_PREFIX_SEGMENTS > limits.max_path_segments:
        return _REASON_TOO_DEEP
    if size > limits.max_file_bytes:
        return _REASON_TOO_LARGE
    if PurePosixPath(parts[-1]).suffix.lower() in _BINARY_SUFFIXES:
        return _REASON_BINARY
    return None


def _is_text(body: bytes) -> bool:
    if b"\x00" in body:
        return False
    try:
        body.decode("utf-8")
    except UnicodeDecodeError:
        return False
    return True


def zip_package(root: Path) -> bytes:
    """Deterministic zip bytes: sorted POSIX paths, one fixed timestamp, mode 0644."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(
            (p for p in root.rglob("*") if p.is_file() and not p.is_symlink()),
            key=lambda p: p.relative_to(root).as_posix(),
        ):
            info = zipfile.ZipInfo(path.relative_to(root).as_posix(), _ZIP_TIMESTAMP)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = _ZIP_UNIX_SYSTEM
            info.external_attr = _ZIP_FILE_MODE << 16
            archive.writestr(info, path.read_bytes())
    return buffer.getvalue()


def _parent_dir(value: Any) -> str:
    if value is None:
        return DEFAULT_PARENT_DIR
    if not isinstance(value, str):
        raise TemplateExportInvalid(
            "`parent_dir` must be a relative folder path.",
            details={"field": "parent_dir"},
        )
    parent = value.strip().strip("/") if not value.startswith("/") else value
    parts = parent.split("/")
    if (
        not parent
        or parent.startswith("/")
        or "\\" in parent
        or any(ord(char) < 32 or ord(char) == 127 for char in parent)
        or any(part in {"", ".", ".."} or part == ".git" for part in parts)
        or parts[0] == "agent-files"
        or len(parts) > 6
        or len(parent) > 256
    ):
        raise TemplateExportInvalid(
            "`parent_dir` must be a relative folder path inside the session drive, "
            "outside agent-files/ and .git.",
            details={"field": "parent_dir"},
        )
    return parent


class AgentTemplateExporter:
    def __init__(
        self,
        *,
        workflows_service: Any,
        triggers_service: Any,
        mcp_service: Any,
        connections_service: Any,
        mounts_service: Any,
        package_parser: Optional[TemplatePackageParser] = None,
        limits: Optional[PackageLimits] = None,
        suffix_factory: Optional[Callable[[], str]] = None,
    ) -> None:
        self._workflows = workflows_service
        self._triggers = triggers_service
        self._mcp = mcp_service
        self._connections = connections_service
        self._mounts = mounts_service
        self._parser = package_parser or TemplatePackageParser()
        self._limits = limits or PackageLimits()
        self._suffix = suffix_factory or (lambda: secrets.token_hex(4))

    @property
    def limits(self) -> PackageLimits:
        return self._limits

    def _limits_result(self) -> AgentTemplateExportLimits:
        return AgentTemplateExportLimits(
            max_files=self._limits.max_files,
            max_file_bytes=self._limits.max_file_bytes,
            max_total_bytes=self._limits.max_total_bytes,
            max_archive_bytes=self._limits.max_archive_bytes,
        )

    # -- agent and sections ------------------------------------------------------------

    async def resolve_agent_id(
        self, *, project_id: UUID, reference: Reference
    ) -> Optional[UUID]:
        """The id of the workflow a slug or id names in this project, or None."""
        workflow = await self._workflows.fetch_workflow(
            project_id=project_id, workflow_ref=reference, include_archived=False
        )
        return workflow.id if workflow is not None else None

    async def _plan(
        self, *, project_id: UUID, agent_id: UUID, access: ExportAccess
    ) -> _Plan:
        if not await access.allows(action=Permission.VIEW_WORKFLOWS):
            raise TemplateExportAgentNotFound()
        workflow = await self._workflows.fetch_workflow(
            project_id=project_id,
            workflow_ref=Reference(id=agent_id),
            include_archived=False,
        )
        if (
            workflow is None
            or workflow.deleted_at is not None
            or (workflow.slug or "").startswith(_PLATFORM_SLUG_PREFIX)
        ):
            raise TemplateExportAgentNotFound()
        if not await access.allows(
            action=Permission.VIEW_WORKFLOWS,
            resource=ResourceRef(kind=ResourceKind.AGENT, id=str(workflow.id)),
        ):
            raise TemplateExportAgentNotFound()
        revision = await self._workflows.fetch_workflow_revision(
            project_id=project_id,
            workflow_ref=Reference(id=workflow.id),
            include_archived=False,
        )
        parameters = (
            revision.data.parameters
            if revision is not None and revision.data is not None
            else None
        )
        agent = parameters.get("agent") if isinstance(parameters, dict) else None
        if (
            revision is None
            or revision.flags is None
            or not revision.flags.is_agent
            # `is_static` lives on the revision flags; the artifact flags have no such field.
            or revision.flags.is_static
            or not isinstance(agent, dict)
        ):
            raise TemplateExportAgentNotFound()

        key = _slugify(workflow.slug or workflow.name or "") or "agent"
        name = (workflow.name or key).strip()[:200] or key
        description = (workflow.description or "").strip()[:1000] or name
        instructions = agent.get("instructions")
        agents_md = (
            instructions.get("agents_md") if isinstance(instructions, dict) else None
        )
        plan = _Plan(
            project_id=project_id,
            agent_id=workflow.id,
            metadata=AgentTemplateExportMetadata(
                key=key,
                name=name,
                version=DEFAULT_TEMPLATE_VERSION,
                description=description,
            ),
            instructions=agents_md if isinstance(agents_md, str) else "",
            can_read_triggers=await access.allows(action=Permission.VIEW_TRIGGERS),
            can_read_mcp=await access.allows(action=Permission.VIEW_MCP_ENDPOINTS),
        )
        for setting in _RUNTIME_SETTINGS:
            if agent.get(setting):
                plan.exclude(
                    "runtime_setting",
                    setting,
                    "Model and runtime settings stay with this project.",
                )
        if agent.get("subagents"):
            plan.exclude(
                "subagent",
                "subagents",
                "A template holds one agent without subagents.",
            )
        await self._plan_skills(plan, agent, access)
        taken: set[str] = set()
        self._plan_gateway_connections(plan, agent, taken)
        await self._plan_mcp_servers(plan, agent, taken)
        await self._plan_automations(plan)
        await self._plan_drive(plan, agent, access)
        return plan

    async def _plan_skills(
        self, plan: _Plan, agent: dict[str, Any], access: ExportAccess
    ) -> None:
        items = agent.get("skills") if isinstance(agent.get("skills"), list) else []
        for item in items:
            if not isinstance(item, dict):
                continue
            label = item.get("name") if isinstance(item.get("name"), str) else "skill"
            embed = item.get("@ag.embed")
            if isinstance(embed, dict):
                references = embed.get("@ag.references")
                references = references if isinstance(references, dict) else {}
                workflow_ref = references.get("workflow")
                slug = (
                    workflow_ref.get("slug") if isinstance(workflow_ref, dict) else None
                )
                if isinstance(slug, str) and slug.startswith(_PLATFORM_SLUG_PREFIX):
                    continue
                skill = await self._embedded_skill(plan.project_id, references, access)
                if skill is _PLATFORM_SKILL:
                    continue
                if skill is _HIDDEN_SKILL:
                    plan.exclude(
                        "skill", label, "You do not have access to this skill."
                    )
                    continue
            else:
                skill = item
            try:
                parsed = SkillTemplate.model_validate(skill)
            except (ValidationError, TypeError, ValueError):
                plan.exclude("skill", label, "The skill could not be read.")
                continue
            if parsed.name in plan.skills:
                plan.exclude("skill", parsed.name, "Another skill has the same name.")
                continue
            paths = [skill_file_path(file.path) for file in parsed.files]
            if _skill_paths_collide(paths):
                plan.exclude(
                    "skill", parsed.name, "Two skill files have the same path."
                )
                continue
            if any(
                len(file.content.encode("utf-8")) > _SKILL_FILE_MAX_BYTES
                for file in parsed.files
            ):
                plan.exclude(
                    "skill", parsed.name, "A skill file is larger than 200 KB."
                )
                continue
            plan.skills[parsed.name] = parsed

    async def _embedded_skill(
        self, project_id: UUID, references: dict, access: ExportAccess
    ) -> Any:
        refs: dict[str, Reference] = {}
        for name in ("workflow", "workflow_variant", "workflow_revision"):
            value = references.get(name)
            if isinstance(value, dict):
                try:
                    refs[f"{name}_ref"] = Reference.model_validate(value)
                except ValidationError:
                    return None
        if not refs:
            return None
        try:
            revision = await self._workflows.fetch_workflow_revision(
                project_id=project_id, include_archived=False, **refs
            )
        except Exception:  # noqa: BLE001 - an unreadable skill is reported, not fatal
            log.warning("agent export: embedded skill could not be read")
            return None
        if revision is None or revision.data is None:
            return None
        if (getattr(revision, "workflow_slug", None) or "").startswith(
            _PLATFORM_SLUG_PREFIX
        ) or (
            revision.flags is not None and getattr(revision.flags, "is_static", False)
        ):
            return _PLATFORM_SKILL
        # The skill's own read check, the one a direct read of its revision makes.
        workflow_id = getattr(revision, "workflow_id", None)
        if workflow_id is None or not await access.allows(
            action=Permission.VIEW_WORKFLOWS,
            resource=ResourceRef(kind=ResourceKind.AGENT, id=str(workflow_id)),
        ):
            return _HIDDEN_SKILL
        parameters = revision.data.parameters
        return parameters.get("skill") if isinstance(parameters, dict) else None

    def _plan_gateway_connections(
        self, plan: _Plan, agent: dict[str, Any], taken: set[str]
    ) -> None:
        policies: dict[str, list[Optional[AgentTemplateExportPermissions]]] = {}
        tools = agent.get("tools") if isinstance(agent.get("tools"), list) else []
        for tool in tools:
            if not isinstance(tool, dict):
                continue
            kind = tool.get("type")
            label = tool.get("name") if isinstance(tool.get("name"), str) else None
            if kind in _UNPORTABLE_TOOL_TYPES:
                plan.exclude(
                    "tool",
                    label or kind,
                    f"A {kind} tool cannot be part of a template.",
                )
                continue
            if kind != "gateway_connection":
                continue
            connection = tool.get("connection")
            connection = connection if isinstance(connection, dict) else {}
            integration = connection.get("integration")
            if (
                connection.get("provider", "composio") != "composio"
                or not isinstance(integration, str)
                or not integration
            ):
                provider = connection.get("provider")
                name = next(
                    value
                    for value in (
                        label,
                        integration,
                        provider if provider != "composio" else None,
                        kind,
                    )
                    if isinstance(value, str) and value
                )
                plan.exclude("tool", name, _REASON_GATEWAY_TOOL)
                continue
            policy = tool.get("policy") if isinstance(tool.get("policy"), dict) else {}
            policies.setdefault(integration, []).append(
                _permissions(policy.get("permissions"))
            )
        # First-seen order keeps keys stable; the policy merge ignores the order.
        for integration, integration_policies in policies.items():
            key = _unique(_slugify(integration), taken)
            plan.connections[key] = _Connection(
                preview=AgentTemplateExportConnectionPreview(
                    key=key,
                    required=True,
                    purpose=f"Connect your {integration} account.",
                    options=[
                        AgentTemplateExportConnectionOption(
                            kind="gateway", provider="composio", integration=integration
                        )
                    ],
                    permissions=_merge_permissions(integration_policies),
                ),
                servers=set(),
                integration=integration,
            )

    async def _plan_mcp_servers(
        self, plan: _Plan, agent: dict[str, Any], taken: set[str]
    ) -> None:
        servers = agent.get("mcps") if isinstance(agent.get("mcps"), list) else []
        servers = [server for server in servers if isinstance(server, dict)]
        if not servers:
            return
        if not plan.can_read_mcp:
            plan.exclude(
                "mcp_server",
                "MCP servers",
                "You do not have access to MCP servers in this project.",
            )
            return
        endpoints: Optional[dict[str, Any]] = None
        for server in servers:
            name = server.get("name")
            if not isinstance(name, str) or not name or name in plan.mcp_servers:
                continue
            connection = server.get("connection")
            connection = connection if isinstance(connection, dict) else {}
            url: Optional[str] = None
            binding_kind: Optional[str] = None
            if connection.get("type") == "http":
                url = (
                    connection.get("url")
                    if isinstance(connection.get("url"), str)
                    else None
                )
            elif (
                connection.get("type") == "gateway"
                and connection.get("namespace") == "custom"
                and isinstance(connection.get("slug"), str)
            ):
                if endpoints is None:
                    endpoints = {
                        endpoint.slug: endpoint
                        for endpoint in await self._mcp.query_endpoints(
                            project_id=plan.project_id
                        )
                        if getattr(endpoint, "slug", None)
                    }
                endpoint = endpoints.get(connection["slug"])
                route = endpoint.data.route if endpoint is not None else None
                url = route.base_url if route is not None else None
                binding = route.credential_binding if route is not None else None
                binding_kind = binding.kind if binding is not None else None
            reason = _mcp_url_reason(url, binding_kind)
            policy_value = server.get("policy")
            tool_filter = (
                policy_value.get("tools") if isinstance(policy_value, dict) else None
            )
            if reason is None and _has_tool_filter(tool_filter):
                reason = _REASON_MCP_TOOL_FILTER
            key = _unique(_slugify(name), taken)
            policy = (
                server.get("policy") if isinstance(server.get("policy"), dict) else {}
            )
            tool_permissions = policy.get("tool_permissions")
            tool_permissions = (
                tool_permissions if isinstance(tool_permissions, dict) else {}
            )
            new_tool = policy.get("new_tool_permission")
            permissions = _permissions(
                {
                    # With a per-tool table, a tool missing from it gets the new-tool
                    # permission (`ask` when unset), as `MCPPolicy` resolves it; the
                    # whole-server permission no longer applies to it.
                    "default": (new_tool or "ask")
                    if tool_permissions or new_tool is not None
                    else policy.get("permission"),
                    "tools": tool_permissions,
                }
            )
            if reason is not None:
                plan.exclude("mcp_server", name, reason)
                plan.exclude(
                    "connection", key, f"Depends on excluded MCP server '{name}'."
                )
                continue
            plan.mcp_servers[name] = url  # type: ignore[assignment]
            plan.connections[key] = _Connection(
                preview=AgentTemplateExportConnectionPreview(
                    key=key,
                    required=True,
                    purpose=f"Connect the {name} MCP server.",
                    options=[
                        AgentTemplateExportConnectionOption(kind="mcp", server=name)
                    ],
                    permissions=permissions,
                ),
                servers={name},
                integration=None,
            )

    async def _plan_automations(self, plan: _Plan) -> None:
        if not plan.can_read_triggers:
            plan.exclude(
                "automation",
                "Automations",
                "You do not have access to automations in this project.",
            )
            return
        taken: set[str] = set()
        schedules = await self._triggers.query_schedules(project_id=plan.project_id)
        for schedule in sorted(schedules, key=lambda s: (s.name or "", str(s.id))):
            data = schedule.data
            if (
                schedule.artifact_id != plan.agent_id
                or schedule.flags.is_hidden
                or data.session_id is not None
                or not data.schedule
            ):
                continue
            label = (schedule.name or "").strip() or "Schedule"
            key = _unique(_slugify(label) or "schedule", taken)
            recipe: dict[str, Any] = {
                "key": key,
                "name": label,
                "required": False,
                "trigger": {"type": "schedule", "schedule": data.schedule},
            }
            if data.inputs_fields is not None:
                recipe["inputs_fields"] = data.inputs_fields
            plan.automations[key] = _Automation(recipe=recipe, connection_key=None)

        subscriptions = [
            item
            for item in await self._triggers.query_subscriptions(
                project_id=plan.project_id
            )
            if item.artifact_id == plan.agent_id
        ]
        if not subscriptions:
            return
        by_integration = {
            connection.integration: key
            for key, connection in plan.connections.items()
            if connection.integration
        }
        integration_of = {
            connection.id: connection.integration_key
            for connection in await self._connections.query_connections(
                project_id=plan.project_id, is_active=None
            )
        }
        for subscription in sorted(
            subscriptions, key=lambda s: (s.name or "", str(s.id))
        ):
            data = subscription.data
            label = (subscription.name or "").strip() or data.event_key
            connection_key = by_integration.get(
                integration_of.get(subscription.connection_id)
            )
            if connection_key is None:
                plan.exclude(
                    "automation",
                    label,
                    "Needs a connection that is not part of the export.",
                )
                continue
            key = _unique(_slugify(label) or "subscription", taken)
            trigger: dict[str, Any] = {
                "type": "subscription",
                "connection": connection_key,
                "event_key": data.event_key,
            }
            if data.trigger_config:
                trigger["trigger_config"] = data.trigger_config
            recipe = {"key": key, "name": label, "required": False, "trigger": trigger}
            if data.inputs_fields is not None:
                recipe["inputs_fields"] = data.inputs_fields
            plan.automations[key] = _Automation(
                recipe=recipe, connection_key=connection_key
            )

    async def _plan_drive(
        self, plan: _Plan, agent: dict[str, Any], access: ExportAccess
    ) -> None:
        try:
            if agent.get("drives") is not None:
                slug = agent.get("home_drive")
                mount = (
                    await self._mounts.fetch_mount_by_slug(
                        project_id=plan.project_id, slug=slug
                    )
                    if isinstance(slug, str) and slug
                    else None
                )
            else:
                mount = await self._mounts.fetch_agent_drive(
                    project_id=plan.project_id, artifact_id=str(plan.agent_id)
                )
        except MountError:
            mount = None
        if mount is None or mount.deleted_at is not None:
            return
        allowed = (
            await access.allows(action=Permission.VIEW_MOUNTS)
            and await access.allows(
                action=Permission.VIEW_MOUNTS,
                resource=ResourceRef(kind=ResourceKind.AGENT, id=str(plan.agent_id)),
            )
            and await access.allows(
                action=Permission.VIEW_MOUNTS,
                resource=ResourceRef(kind=ResourceKind.MOUNT, id=str(mount.id)),
            )
        )
        if not allowed:
            plan.exclude(
                "agent_files",
                "Agent files",
                "You do not have access to this agent's files.",
            )
            return
        plan.drive_id = mount.id

    # -- preview -----------------------------------------------------------------------

    async def preview(
        self, *, project_id: UUID, agent_id: UUID, access: ExportAccess
    ) -> AgentTemplateExportPreviewResult:
        plan = await self._plan(project_id=project_id, agent_id=agent_id, access=access)
        key = plan.metadata.key
        found = _PossibleSecrets()
        found.scan(plan.instructions, path=_instructions_path(key))
        skills: list[AgentTemplateExportSkillPreview] = []
        for name in sorted(plan.skills):
            files = _skill_files(plan.skills[name])
            for path in sorted(files):
                found.scan(files[path].decode("utf-8"), path=f"skills/{name}/{path}")
            skills.append(
                AgentTemplateExportSkillPreview(
                    name=name,
                    description=plan.skills[name].description,
                    file_count=len(files),
                    size=sum(len(body) for body in files.values()),
                )
            )
        manifests = self._package_files(
            plan,
            plan.metadata,
            _Selected(
                include_instructions=False,
                skills=[],
                mcp_servers=sorted(plan.mcp_servers),
                connections=sorted(plan.connections),
                automations=sorted(plan.automations),
                agent_files={},
            ),
        )
        for path in _MANIFEST_FILES:
            if path in manifests:
                found.scan(manifests[path].decode("utf-8"), path=path)
        selected_servers = set(plan.mcp_servers)
        contents = AgentTemplateExportContents(
            instructions=AgentTemplateExportInstructions(
                content=plan.instructions,
                size=len(plan.instructions.encode("utf-8")),
            ),
            skills=skills,
            connections=[
                connection.preview.model_copy(
                    update={
                        "is_included_by_default": connection.servers <= selected_servers
                    }
                )
                for _, connection in sorted(plan.connections.items())
            ],
            mcp_servers=[
                AgentTemplateExportMCPServerPreview(name=name, url=url)
                for name, url in sorted(plan.mcp_servers.items())
            ],
            automations=[
                automation.preview()
                for _, automation in sorted(plan.automations.items())
            ],
        )
        files_note: Optional[str] = None
        if plan.drive_id is not None:
            entries, truncated, reads = await self._preview_files(plan, found)
            contents.agent_files = entries
            contents.is_agent_files_truncated = truncated
            files_note = _scan_note(
                _NOTE_LISTING_LIMIT if truncated else None,
                _NOTE_READ_LIMIT if reads.budget_hit else None,
                _NOTE_READ_FAILED if reads.failed else None,
            )
        note = _scan_note(
            files_note, _NOTE_TOO_MANY_SECRETS if found.is_truncated else None
        )
        return AgentTemplateExportPreviewResult(
            metadata=plan.metadata,
            contents=contents,
            excluded=plan.excluded,
            possible_secrets=found.items,
            is_scan_incomplete=note is not None,
            possible_secrets_note=note,
            content_digest=self._content_digest(plan),
            limits=self._limits_result(),
        )

    async def _preview_files(
        self, plan: _Plan, found: _PossibleSecrets
    ) -> tuple[list[AgentTemplateExportFileEntry], bool, "_ScanReads"]:
        """The home-drive tree entries, whether the listing stopped at its budget, and
        which selectable files the read budget or a failed read left unscanned."""
        try:
            tree = await self._mounts.list_tree_bounded(
                project_id=plan.project_id,
                mount_id=plan.drive_id,
                max_keys=MAX_PREVIEW_ENTRIES,
                skip_folder=lambda path: folder_exclusion_reason(path) is not None,
            )
        except _STORAGE_ERRORS as exc:
            # The rest of the preview still answers; the drive is reported unscanned,
            # never as an empty drive.
            log.warning(
                "agent export: preview listing failed", error=type(exc).__name__
            )
            return [], False, _ScanReads(failed=True)
        entries: list[AgentTemplateExportFileEntry] = []
        candidates: list[AgentTemplateExportFileEntry] = []
        for item in tree.entries:
            if item.is_folder:
                reason = folder_exclusion_reason(item.path)
                entries.append(
                    AgentTemplateExportFileEntry(
                        path=item.path,
                        is_folder=True,
                        is_selectable=reason is None,
                        reason=reason,
                    )
                )
                continue
            reason = file_exclusion_reason(
                item.path, size=item.size, limits=self._limits
            )
            entry = AgentTemplateExportFileEntry(
                path=item.path,
                size=item.size,
                is_selectable=reason is None,
                reason=reason,
            )
            entries.append(entry)
            if reason is None:
                candidates.append(entry)
        entries.sort(key=lambda entry: entry.path)

        budget = _ScanBudget()
        reads = _ScanReads()
        texts: dict[str, str] = {}
        workers = asyncio.Semaphore(MAX_PREVIEW_SCAN_WORKERS)

        async def read(entry: AgentTemplateExportFileEntry) -> None:
            async with workers:
                body = await self._read_for_scan(plan, entry, budget, reads)
            if body is None:
                return
            if not _is_text(body):
                entry.is_selectable, entry.reason = False, _REASON_BINARY
                return
            texts[entry.path] = body.decode("utf-8")
            entry.digest = _digest(body)

        await asyncio.gather(*(read(entry) for entry in candidates))
        # Scanned in path order after the reads, so the 200-match cap keeps the same
        # matches whatever order the reads finished in.
        for path in sorted(texts):
            found.scan(
                texts[path], path=agent_file_package_path(plan.metadata.key, path)
            )
        return entries, tree.is_truncated, reads

    async def _read_for_scan(
        self,
        plan: _Plan,
        entry: AgentTemplateExportFileEntry,
        budget: _ScanBudget,
        reads: "_ScanReads",
    ) -> Optional[bytes]:
        """Read one file under the shared preview budget, or None when it is skipped.

        A read may pull `max_bytes + 1` bytes before it detects an overflow, so each read
        reserves that much first. Overflows keep their whole reservation charged; only a
        complete read refunds what it did not use."""
        limit = self._limits.max_file_bytes + 1
        async with budget.condition:
            while budget.remaining < limit and budget.pending > 0:
                await budget.condition.wait()
            if budget.remaining <= 1 or (
                budget.pending == 0 and entry.size + 1 > budget.remaining
            ):
                reads.budget_hit = True
                return None
            reserved = min(limit, budget.remaining)
            budget.pending += reserved
            budget.remaining -= reserved
        body: Optional[bytes] = None
        try:
            body = await self._mounts.read_file_bytes(
                project_id=plan.project_id,
                mount_id=plan.drive_id,
                path=entry.path,
                max_bytes=reserved - 1,
            )
        except StoreObjectTooLarge:
            if reserved - 1 >= self._limits.max_file_bytes:
                entry.is_selectable, entry.reason = False, _REASON_TOO_LARGE
            else:
                reads.budget_hit = True
        except _STORAGE_ERRORS as exc:
            # One unreadable file leaves the rest of the preview intact. The log names
            # the error class only, never the tenant's file path.
            log.warning("agent export: preview read failed", error=type(exc).__name__)
            reads.failed = True
        finally:
            async with budget.condition:
                budget.pending -= reserved
                if body is not None:
                    budget.remaining += reserved - len(body)
                budget.condition.notify_all()
        return body

    # -- export ------------------------------------------------------------------------

    def _metadata(
        self, plan: _Plan, override: Optional[AgentTemplateExportMetadata | dict]
    ) -> AgentTemplateExportMetadata:
        if override is None:
            return plan.metadata
        if isinstance(override, AgentTemplateExportMetadata):
            return override
        if not isinstance(override, dict):
            raise TemplateExportInvalid(
                "`metadata` must be an object with key, name, version and description.",
                details={"field": "metadata"},
            )
        try:
            return AgentTemplateExportMetadata.model_validate(
                {**plan.metadata.model_dump(), **override}
            )
        except ValidationError as exc:
            first = exc.errors()[0]
            location = ".".join(str(part) for part in first.get("loc", ()))
            raise TemplateExportInvalid(
                f"`metadata.{location}` is invalid: {first.get('msg')}.",
                details={"field": f"metadata.{location}"},
            ) from exc

    async def _select(
        self,
        plan: _Plan,
        selection: AgentTemplateExportSelection,
        scanned: dict[str, str],
    ) -> _Selected:
        """The chosen parts with their bytes. `scanned` holds the pinned file digests."""

        def unique(values: list[str], field_name: str) -> list[str]:
            if len(set(values)) != len(values):
                raise TemplateExportInvalid(
                    "A selection list names the same item twice.",
                    details={"field": f"selection.{field_name}"},
                )
            return values

        skills = selection.include_skill_names
        if skills is None:
            skills = sorted(plan.skills)
        for name in unique(skills, "include_skill_names"):
            if name not in plan.skills:
                raise TemplateExportInvalid(
                    f"Skill '{name}' cannot be exported.",
                    details={"field": "selection.include_skill_names", "value": name},
                )

        servers = selection.include_mcp_server_names
        if servers is None:
            servers = sorted(plan.mcp_servers)
        elif servers and not plan.can_read_mcp:
            raise TemplateExportSelectionDenied(
                "You do not have access to MCP servers in this project.",
                details={"field": "selection.include_mcp_server_names"},
            )
        for name in unique(servers, "include_mcp_server_names"):
            if name not in plan.mcp_servers:
                raise TemplateExportInvalid(
                    f"MCP server '{name}' cannot be exported.",
                    details={
                        "field": "selection.include_mcp_server_names",
                        "value": name,
                    },
                )

        connections = selection.include_connection_keys
        if connections is None:
            connections = sorted(
                key
                for key, connection in plan.connections.items()
                if connection.servers <= set(servers)
            )
        for key in unique(connections, "include_connection_keys"):
            connection = plan.connections.get(key)
            if connection is None:
                raise TemplateExportInvalid(
                    f"Connection '{key}' cannot be exported.",
                    details={
                        "field": "selection.include_connection_keys",
                        "value": key,
                    },
                )
            missing = sorted(connection.servers - set(servers))
            if missing:
                raise TemplateExportInvalid(
                    f"Connection '{key}' needs MCP server '{missing[0]}', which is not "
                    "selected.",
                    details={
                        "field": "selection.include_connection_keys",
                        "value": key,
                    },
                )

        automations = selection.include_automation_keys
        if automations is None:
            automations = sorted(
                key
                for key, automation in plan.automations.items()
                if automation.connection_key is None
                or automation.connection_key in connections
            )
        elif automations and not plan.can_read_triggers:
            raise TemplateExportSelectionDenied(
                "You do not have access to automations in this project.",
                details={"field": "selection.include_automation_keys"},
            )
        for key in unique(automations, "include_automation_keys"):
            automation = plan.automations.get(key)
            if automation is None:
                raise TemplateExportInvalid(
                    f"Automation '{key}' cannot be exported.",
                    details={
                        "field": "selection.include_automation_keys",
                        "value": key,
                    },
                )
            if (
                automation.connection_key is not None
                and automation.connection_key not in connections
            ):
                raise TemplateExportInvalid(
                    f"Automation '{key}' needs connection "
                    f"'{automation.connection_key}', which is not selected.",
                    details={
                        "field": "selection.include_automation_keys",
                        "value": key,
                    },
                )

        paths = unique(selection.include_agent_file_paths, "include_agent_file_paths")
        if paths and plan.drive_id is None:
            raise TemplateExportSelectionDenied(
                "You do not have access to this agent's files.",
                details={"field": "selection.include_agent_file_paths"},
            )
        # Files read for the package share what instructions and skills leave of the
        # package limit, so an oversized selection stops at its first overflowing read.
        remaining = self._limits.max_total_bytes - (
            len(plan.instructions.encode("utf-8"))
            if selection.include_instructions
            else 0
        )
        for name in skills:
            remaining -= sum(
                len(body) for body in _skill_files(plan.skills[name]).values()
            )
        agent_files: dict[str, bytes] = {}
        for path in sorted(paths):
            try:
                body = await self._read_selected_file(plan, path, remaining=remaining)
            except TemplateExportInvalid as exc:
                # The preview scanned this file, so a refusal of the file itself means it
                # was deleted or replaced since. The package limit is about the selection.
                if path in scanned and exc.details["reason"] != _REASON_PACKAGE_LIMIT:
                    raise TemplateExportChanged() from exc
                raise
            if path in scanned and scanned[path] != _digest(body):
                raise TemplateExportChanged()
            agent_files[path] = body
            remaining -= len(body)

        return _Selected(
            include_instructions=selection.include_instructions,
            skills=sorted(skills),
            mcp_servers=sorted(servers),
            connections=sorted(connections),
            automations=sorted(automations),
            agent_files=agent_files,
        )

    async def _read_selected_file(
        self, plan: _Plan, path: str, *, remaining: int
    ) -> bytes:
        def refuse(reason: str) -> TemplateExportInvalid:
            return TemplateExportInvalid(
                f"Agent file '{path}' cannot be exported: {reason}",
                details={
                    "field": "selection.include_agent_file_paths",
                    "value": path,
                    "reason": reason,
                },
            )

        if not isinstance(path, str) or not path or path != path.strip("/"):
            raise refuse(_REASON_UNSAFE_PATH)
        reason = file_exclusion_reason(path, size=0, limits=self._limits)
        if reason is not None:
            raise refuse(reason)
        if remaining <= 0:
            raise refuse(_REASON_PACKAGE_LIMIT)
        # `payload_limit` is the most a file may hold. Detecting an overflow costs one
        # more byte (the store's probe), and the export stops at the first overflow, so
        # selected files never buffer more than `max_total_bytes + 1` bytes in total.
        payload_limit = min(remaining, self._limits.max_file_bytes)
        unavailable = TemplateExportDriveError(
            "An agent file could not be read from storage."
        )
        try:
            body = await self._mounts.read_file_bytes(
                project_id=plan.project_id,
                mount_id=plan.drive_id,
                path=path,
                max_bytes=payload_limit,
            )
        except StoreObjectTooLarge as exc:
            if payload_limit < self._limits.max_file_bytes:
                raise refuse(_REASON_PACKAGE_LIMIT) from exc
            raise refuse(_REASON_TOO_LARGE) from exc
        except MountPathInvalid as exc:
            raise refuse(_REASON_UNSAFE_PATH) from exc
        except MountFileNotFound as exc:
            try:
                listing = await self._mounts.list_shallow_entries(
                    project_id=plan.project_id,
                    mount_id=plan.drive_id,
                    path=path,
                    max_keys=1,
                )
            except _STORAGE_ERRORS as listing_exc:
                raise unavailable from listing_exc
            if listing.files or listing.folders:
                raise refuse("This is a folder; select its files.") from exc
            raise refuse("The file does not exist.") from exc
        except _STORAGE_ERRORS as exc:
            raise unavailable from exc
        if not _is_text(body):
            raise refuse(_REASON_BINARY)
        return body

    def _package_files(
        self,
        plan: _Plan,
        metadata: AgentTemplateExportMetadata,
        selected: _Selected,
    ) -> dict[str, bytes]:
        key = metadata.key
        files: dict[str, bytes] = {}
        files["plugin.json"] = _json_bytes(
            {
                "$schema": PLUGIN_SCHEMA_URL,
                "name": key,
                "version": metadata.version,
                "description": metadata.description,
                "extensions": {"ai.agenta": {"manifest": "./ai.agenta/agents.json"}},
            }
        )
        files[_instructions_path(key)] = (
            plan.instructions.encode("utf-8") if selected.include_instructions else b""
        )
        for name in selected.skills:
            for path, body in _skill_files(plan.skills[name]).items():
                files[f"skills/{name}/{path}"] = body
        entries = []
        for path in sorted(selected.agent_files):
            package_path = agent_file_package_path(key, path)
            files[package_path] = selected.agent_files[path]
            entries.append(
                {"type": "file", "source": f"./{package_path}", "path": path}
            )
        agent: dict[str, Any] = {
            "name": metadata.name,
            "description": metadata.description,
            "instructions": f"./{_instructions_path(key)}",
            "skills": selected.skills,
            "connections": [
                plan.connections[key_].requirement() for key_ in selected.connections
            ],
            "automations": [
                plan.automations[key_].recipe for key_ in selected.automations
            ],
            "workspace": {"entries": entries},
        }
        files["ai.agenta/agents.json"] = _json_bytes(
            {"schema_version": 1, "entry": key, "agents": {key: agent}}
        )
        if selected.mcp_servers:
            files["mcp.json"] = _json_bytes(
                {
                    "$schema": MCP_SCHEMA_URL,
                    "mcpServers": {
                        name: {"type": "streamable-http", "url": plan.mcp_servers[name]}
                        for name in selected.mcp_servers
                    },
                }
            )
        return files

    def _content_digest(self, plan: _Plan) -> str:
        """One digest of everything a package can take from the plan. The metadata is left
        out: the person edits it, and the package takes theirs."""
        files = self._package_files(
            plan,
            AgentTemplateExportMetadata(
                key="agent", name="agent", version="1", description="agent"
            ),
            _Selected(
                include_instructions=True,
                skills=sorted(plan.skills),
                mcp_servers=sorted(plan.mcp_servers),
                connections=sorted(plan.connections),
                automations=sorted(plan.automations),
                agent_files={},
            ),
        )
        return _digest(
            _json_bytes({path: _digest(files[path]) for path in sorted(files)})
        )

    @contextmanager
    def _staged(
        self, files: dict[str, bytes], metadata: AgentTemplateExportMetadata
    ) -> Iterator[tuple[Path, str]]:
        with TemporaryDirectory() as tmp:
            try:
                writer = PackageTreeWriter(Path(tmp) / "package", limits=self._limits)
                for path in sorted(files):
                    writer.write_file(path, [files[path]])
                root = writer.finish()
                digest = package_digest(root)
                self._parser.parse(
                    ResolvedTemplateSource(
                        source=InternalTemplateSource(key=metadata.key),
                        root=root,
                        version=metadata.version,
                        digest=digest,
                        package_key=metadata.key,
                    )
                )
            except (TemplateSourceInvalid, TemplatePackageInvalid) as exc:
                raise TemplateExportInvalid(
                    exc.message, details={"reason": exc.code, **exc.details}
                ) from exc
            yield root, digest

    async def _assemble(
        self,
        *,
        project_id: UUID,
        agent_id: UUID,
        access: ExportAccess,
        metadata: Optional[AgentTemplateExportMetadata | dict],
        selection: Optional[AgentTemplateExportSelection],
        pin: Optional[AgentTemplateExportPin] = None,
    ) -> tuple[_Plan, AgentTemplateExportMetadata, dict[str, bytes]]:
        plan = await self._plan(project_id=project_id, agent_id=agent_id, access=access)
        # Before the selection, which could name a part that is gone.
        if pin is not None and pin.content_digest != self._content_digest(plan):
            raise TemplateExportChanged()
        chosen = self._metadata(plan, metadata)
        selected = await self._select(
            plan,
            selection or AgentTemplateExportSelection(),
            pin.agent_file_digests if pin is not None else {},
        )
        return plan, chosen, self._package_files(plan, chosen, selected)

    async def export_zip(
        self,
        *,
        project_id: UUID,
        agent_id: UUID,
        access: ExportAccess,
        metadata: AgentTemplateExportMetadata,
        selection: AgentTemplateExportSelection,
        pin: Optional[AgentTemplateExportPin] = None,
    ) -> AgentTemplateExportArchive:
        _, chosen, files = await self._assemble(
            project_id=project_id,
            agent_id=agent_id,
            access=access,
            metadata=metadata,
            selection=selection,
            pin=pin,
        )
        with self._staged(files, chosen) as (root, digest):
            content = zip_package(root)
        if len(content) > self._limits.max_archive_bytes:
            raise TemplateExportInvalid(
                "The template archive is larger than the 5 MiB limit.",
                details={"limit": self._limits.max_archive_bytes},
            )
        return AgentTemplateExportArchive(
            content=content, key=chosen.key, version=chosen.version, digest=digest
        )

    async def export_to_directory(
        self,
        *,
        project_id: UUID,
        agent_id: UUID,
        access: ExportAccess,
        mount_id: UUID,
        parent_dir: Any = None,
        metadata: Optional[dict] = None,
        selection: Optional[AgentTemplateExportSelection] = None,
    ) -> AgentTemplateDirectoryExportResult:
        """Write the validated package unzipped into a fresh `<parent_dir>/<key>-<suffix>`.

        A folder is claimed by creating its `plugin.json` with a create-only write, after
        a check that the folder is empty and before a check that nothing else appeared.
        A folder that fails either check is left as it is, never deleted and never
        returned, and the next attempt takes a new suffix."""
        parent = _parent_dir(parent_dir)
        plan, chosen, files = await self._assemble(
            project_id=project_id,
            agent_id=agent_id,
            access=access,
            metadata=metadata,
            selection=selection,
        )
        with self._staged(files, chosen) as (_, digest):
            pass
        members = sorted(files)
        found = self._scan_package(chosen.key, files)

        for attempt in range(MAX_CLAIM_ATTEMPTS):
            output_dir = f"{parent}/{chosen.key}-{self._suffix()}"
            try:
                for member in members:
                    validate_file_path(f"{output_dir}/{member}")
            except MountPathInvalid as exc:
                raise TemplateExportInvalid(
                    "`parent_dir` gives a folder path the drive cannot store.",
                    details={"field": "parent_dir"},
                ) from exc
            try:
                if not await self._claim(project_id, mount_id, output_dir, files):
                    log.info("agent export: folder claim refused", attempt=attempt + 1)
                    continue
                for member in members:
                    if member == "plugin.json":
                        continue
                    await self._mounts.write_file(
                        project_id=project_id,
                        mount_id=mount_id,
                        path=f"{output_dir}/{member}",
                        content=files[member],
                        if_none_match_any=True,
                    )
            except _STORAGE_ERRORS as exc:
                raise TemplateExportDriveError(
                    "The package could not be written to the session drive."
                ) from exc
            return AgentTemplateDirectoryExportResult(
                output_dir=output_dir,
                files=members,
                key=chosen.key,
                version=chosen.version,
                digest=digest,
                excluded=plan.excluded,
                possible_secrets=found.items,
                is_scan_incomplete=found.is_truncated,
                possible_secrets_note=(
                    _NOTE_TOO_MANY_SECRETS if found.is_truncated else None
                ),
            )
        raise TemplateExportDriveError(
            f"No free folder for the package was found in {MAX_CLAIM_ATTEMPTS} attempts."
        )

    async def _claim(
        self,
        project_id: UUID,
        mount_id: UUID,
        output_dir: str,
        files: dict[str, bytes],
    ) -> bool:
        before = await self._mounts.list_shallow_entries(
            project_id=project_id, mount_id=mount_id, path=output_dir, max_keys=1
        )
        if before.files or before.folders:
            return False
        claim = f"{output_dir}/plugin.json"
        try:
            written = await self._mounts.write_file(
                project_id=project_id,
                mount_id=mount_id,
                path=claim,
                content=files["plugin.json"],
                if_none_match_any=True,
            )
        except MountPreconditionFailed:
            return False
        after = await self._mounts.list_shallow_entries(
            project_id=project_id, mount_id=mount_id, path=output_dir, max_keys=2
        )
        # Exactly our manifest: an empty listing means it was removed after the claim.
        if after.folders or len(after.files) != 1 or after.files[0].path != claim:
            return False
        # The same manifest, not one written over ours: compare etags when both exist.
        listed = after.files[0].etag
        return not (written.etag and listed and written.etag != listed)

    @staticmethod
    def _scan_package(key: str, files: dict[str, bytes]) -> _PossibleSecrets:
        found = _PossibleSecrets()
        files_prefix = agent_file_package_path(key, "")
        for path in sorted(files):
            if (
                path.startswith("skills/")
                or path == _instructions_path(key)
                or path in _MANIFEST_FILES
                or path.startswith(files_prefix)
            ):
                found.scan(files[path].decode("utf-8"), path=path)
        return found


# Marks an embedded skill the platform supplies, which an export leaves out.
_PLATFORM_SKILL = object()
# Marks an embedded skill the caller may not read, which an export lists as excluded.
_HIDDEN_SKILL = object()
