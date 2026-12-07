"""``export_agent_package`` as a reserved ``tools.agenta.*`` handler.

Registered in ``core/tools/platform_handlers.py`` and reached through ``POST /tools/call``,
like ``create_app``. It writes the validated, unzipped package of an agent into a fresh folder
of the calling session's drive, so the Builder (or the ``create-template`` skill) edits the
files in place instead of writing them one token at a time. ``session_id`` and
``caller_agent_id`` are bound from the run and stripped from the model-visible schema.
"""

from __future__ import annotations

import json
from typing import Any, Dict, Optional
from uuid import UUID

from pydantic import ValidationError

from oss.src.core.access.dtos import ResourceKind, ResourceRef
from oss.src.core.access.permissions.types import Permission
from oss.src.core.agent_templates.dtos import AgentTemplateExportSelection
from oss.src.core.agent_templates.exceptions import (
    AgentTemplateError,
    TemplateExportAgentNotFound,
    TemplateExportDriveError,
    TemplateExportInvalid,
    TemplateExportSelectionDenied,
)
from oss.src.core.agent_templates.exporter import (
    AgentTemplateExporter,
    ExportAccess,
    RequestExportAccess,
)
from oss.src.core.mounts.types import MountError
from oss.src.core.shared.dtos import Reference
from oss.src.core.tools.dtos import AgentError, PlatformHandlerResult
from oss.src.core.tools.exceptions import (
    PlatformToolHandlerRefused,
    PlatformToolHandlerUnavailable,
)

EXPORT_AGENT_PACKAGE_CALL_REF = "tools.agenta.export_agent_package"
EXPORT_AGENT_PACKAGE_DEFAULT_TIMEOUT_MS = 30_000

_FIELDS = ("agent", "parent_dir", "metadata", "selection")
_BOUND_FIELDS = ("session_id", "caller_agent_id")
_FIND_AGENT_STEP = (
    "Call list_agents and pass the agent's `slug` or `id` as `agent`, not its name."
)

_BOUND_FROM_RUN_SCHEMA: Dict[str, Any] = {
    "type": "string",
    "description": "Bound from the run; the model never sets it.",
}
_NAME_LIST_SCHEMA: Dict[str, Any] = {"type": "array", "items": {"type": "string"}}

EXPORT_AGENT_PACKAGE_TOOL_DEFINITION: Dict[str, Any] = {
    "op": "export_agent_package",
    "handler": EXPORT_AGENT_PACKAGE_CALL_REF,
    "description": (
        "Write an agent's template package, already valid and unzipped, into a new folder "
        "of this session's drive in one call. Returns `output_dir` and the file list. "
        "Then edit the files in `output_dir`, add SETUP.md, zip the folder contents and "
        "check the zip with validate_template. Each call creates a new folder; it never "
        "writes into an existing one."
    ),
    "input_schema": {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "agent": {
                "type": "string",
                "description": "The agent's slug or id. Leave it out to export yourself.",
            },
            "parent_dir": {
                "type": "string",
                "default": "templates",
                "description": (
                    "Folder of the session drive that gets the new package folder "
                    "`<parent_dir>/<key>-<suffix>`."
                ),
            },
            "metadata": {
                "type": "object",
                "additionalProperties": False,
                "description": "Optional package identity; each field left out keeps the agent's value.",
                "properties": {
                    "key": {"type": "string"},
                    "name": {"type": "string"},
                    "version": {"type": "string"},
                    "description": {"type": "string"},
                },
            },
            "selection": {
                "type": "object",
                "additionalProperties": False,
                "description": (
                    "Optional parts to include. A list left out takes the default: every "
                    "skill, portable MCP server, connection and automation. Agent files "
                    "are leaf file paths and default to none."
                ),
                "properties": {
                    "include_instructions": {"type": "boolean", "default": True},
                    "include_skill_names": _NAME_LIST_SCHEMA,
                    "include_connection_keys": _NAME_LIST_SCHEMA,
                    "include_mcp_server_names": _NAME_LIST_SCHEMA,
                    "include_automation_keys": _NAME_LIST_SCHEMA,
                    "include_agent_file_paths": _NAME_LIST_SCHEMA,
                },
            },
            "session_id": _BOUND_FROM_RUN_SCHEMA,
            "caller_agent_id": _BOUND_FROM_RUN_SCHEMA,
        },
    },
    "context_bindings": {
        "session_id": "$ctx.session.id",
        "caller_agent_id": "$ctx.workflow.artifact.id",
    },
    "read_only": False,
    "timeout_ms": EXPORT_AGENT_PACKAGE_DEFAULT_TIMEOUT_MS,
}


def _error(
    code: str, message: str, *, next_step: Optional[str] = None, retryable: bool = False
) -> PlatformHandlerResult:
    return PlatformHandlerResult.failure(
        AgentError(code=code, message=message, retryable=retryable, next_step=next_step)
    )


def _invalid(exc: AgentTemplateError) -> PlatformHandlerResult:
    return PlatformHandlerResult.failure(
        AgentError(
            code="template_export_invalid",
            message=exc.message,
            retryable=False,
            next_step="Change the arguments as the message says, then call again.",
            details=exc.details or None,
        )
    )


def _parse(arguments: Any) -> Dict[str, Any]:
    if isinstance(arguments, str):
        try:
            arguments = json.loads(arguments)
        except json.JSONDecodeError as e:
            raise TemplateExportInvalid(f"arguments are not valid JSON: {e.msg}") from e
    if not isinstance(arguments, dict):
        raise TemplateExportInvalid("arguments must be a JSON object.")
    unknown = sorted(set(arguments) - set(_FIELDS) - set(_BOUND_FIELDS))
    if unknown:
        raise TemplateExportInvalid(
            f"`{unknown[0]}` is not a field of export_agent_package.",
            details={"field": unknown[0]},
        )
    return arguments


def _agent_reference(raw: Any) -> tuple[str, Optional[Reference]]:
    if not isinstance(raw, str) or not raw.strip():
        return "", None
    raw = raw.strip()
    try:
        return raw, Reference(id=UUID(raw))
    except ValueError:
        pass
    try:
        return raw, Reference(slug=raw)
    except ValidationError:
        return raw, None


async def _visible(
    workflows_service: Any, *, project_id: UUID, read_scope: Any, agent_id: UUID
) -> bool:
    """Whether the caller's read scope shows the agent: the rule `list_agents` applies."""
    if workflows_service is None or read_scope is None:
        return True
    return bool(
        await workflows_service.query_workflows(
            project_id=project_id,
            read_scope=read_scope,
            workflow_refs=[Reference(id=agent_id)],
            include_archived=True,
        )
    )


async def _may_write_session(
    access: ExportAccess, *, session_id: str, mount_id: Optional[UUID] = None
) -> bool:
    if mount_id is not None:
        return await access.allows(
            action=Permission.EDIT_MOUNTS,
            resource=ResourceRef(kind=ResourceKind.MOUNT, id=str(mount_id)),
        )
    return await access.allows(action=Permission.EDIT_SESSIONS) and await access.allows(
        action=Permission.EDIT_SESSIONS,
        resource=ResourceRef(kind=ResourceKind.SESSION, id=session_id),
    )


async def handle_export_agent_package(
    *,
    arguments: Any,
    headers: Any = None,
    project_id: UUID,
    user_id: UUID,
    workflows_service: Any = None,
    tracing_service: Any = None,
    timeout_ms: int = EXPORT_AGENT_PACKAGE_DEFAULT_TIMEOUT_MS,
    mounts_service: Any = None,
    agent_template_exporter: Optional[AgentTemplateExporter] = None,
    agent_read_scope: Any = None,
    session_caller: Any = None,
    access: Optional[ExportAccess] = None,
) -> PlatformHandlerResult:
    if mounts_service is None or agent_template_exporter is None:
        raise PlatformToolHandlerUnavailable(
            "export_agent_package is not enabled on this deployment."
        )
    access = access or RequestExportAccess(project_id=project_id)
    try:
        parsed = _parse(arguments)
    except TemplateExportInvalid as e:
        return _error(
            "invalid_arguments",
            e.message,
            next_step="Send the arguments as a JSON object.",
        )
    session_id = parsed.get("session_id")
    if not isinstance(session_id, str) or not session_id.strip():
        raise PlatformToolHandlerRefused(
            "session_id is bound from the run and was missing."
        )
    session_id = session_id.strip()

    agent_value = parsed.get("agent")
    if agent_value is None:
        # No agent named: the calling agent exports itself.
        agent_value = parsed.get("caller_agent_id")
    raw, reference = _agent_reference(agent_value)
    if not raw:
        return _error(
            "invalid_arguments",
            "`agent` must be the slug or id of the agent.",
            next_step=_FIND_AGENT_STEP,
        )
    not_found = _error(
        "agent_not_found",
        f"No agent in this project has the slug or id '{raw}'.",
        next_step=_FIND_AGENT_STEP,
    )
    agent_id = (
        await agent_template_exporter.resolve_agent_id(
            project_id=project_id, reference=reference
        )
        if reference is not None
        else None
    )
    if agent_id is None or not await _visible(
        workflows_service,
        project_id=project_id,
        read_scope=agent_read_scope,
        agent_id=agent_id,
    ):
        return not_found

    selection_value = parsed.get("selection")
    try:
        selection = (
            AgentTemplateExportSelection.model_validate(selection_value)
            if selection_value is not None
            else None
        )
    except ValidationError as e:
        first = e.errors()[0]
        location = ".".join(str(part) for part in first.get("loc", ()))
        return _invalid(
            TemplateExportInvalid(
                f"`selection.{location}` is invalid: {first.get('msg')}.",
                details={"field": f"selection.{location}"},
            )
        )

    if not await _may_write_session(access, session_id=session_id):
        return _error(
            "access_denied",
            "You may not write files in this session.",
            next_step="Tell the person that they need the right to edit this session.",
        )
    try:
        mount = await mounts_service.get_or_create_session_mount(
            project_id=project_id, user_id=user_id, session_id=session_id
        )
    except MountError:
        return _error(
            "drive_error",
            "The session drive is not available.",
            next_step="Wait a moment, then call again.",
            retryable=True,
        )
    if not await _may_write_session(access, session_id=session_id, mount_id=mount.id):
        return _error(
            "access_denied",
            "You may not write files in this session's drive.",
            next_step="Tell the person that they need the right to edit files here.",
        )

    try:
        result = await agent_template_exporter.export_to_directory(
            project_id=project_id,
            agent_id=agent_id,
            access=access,
            mount_id=mount.id,
            parent_dir=parsed.get("parent_dir"),
            metadata=parsed.get("metadata"),
            selection=selection,
        )
    except TemplateExportAgentNotFound:
        return not_found
    except TemplateExportSelectionDenied as e:
        return _error(
            "access_denied",
            e.message,
            next_step="Leave that part out of `selection`, or ask the person for access.",
        )
    except TemplateExportInvalid as e:
        return _invalid(e)
    except TemplateExportDriveError as e:
        return _error(
            "drive_error",
            e.message,
            next_step="Call export_agent_package again; it writes a new folder.",
            retryable=True,
        )
    return PlatformHandlerResult(content=result.model_dump(mode="json"))
