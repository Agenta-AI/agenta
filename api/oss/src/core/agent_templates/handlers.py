"""``export_agent_package`` as a reserved ``tools.agenta.*`` handler.

Registered in ``core/tools/platform_handlers.py`` and reached through ``POST /tools/call``.
It writes the validated, unzipped package of an agent into a fresh folder of the calling
session's drive, so the Builder (or the ``create-template`` skill) edits the files in place
instead of writing them one token at a time. The model-facing description and input schema
live in the SDK op catalog only (``PLATFORM_OPS["export_agent_package"]``).

The calling session and agent come from the run credential (``session_caller``), never from
the arguments.
"""

from __future__ import annotations

import json
from typing import Any, Dict, Optional
from uuid import UUID

from pydantic import ValidationError

from agenta.sdk.agents.platform.op_catalog import PLATFORM_OPS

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
from oss.src.core.mounts.dtos import Mount
from oss.src.core.mounts.types import MountError, MountSlugConflict
from oss.src.core.shared.dtos import Reference
from oss.src.core.tools.dtos import AgentError, PlatformHandlerResult
from oss.src.core.tools.exceptions import (
    PlatformToolHandlerRefused,
    PlatformToolHandlerUnavailable,
)

EXPORT_AGENT_PACKAGE_CALL_REF = "tools.agenta.export_agent_package"
EXPORT_AGENT_PACKAGE_DEFAULT_TIMEOUT_MS = PLATFORM_OPS[
    "export_agent_package"
].timeout_ms

_FIELDS = frozenset(
    PLATFORM_OPS["export_agent_package"].resolved_input_schema()["properties"]
)
# A runner built before these were dropped from the schema still sends them; they are
# ignored in favor of the run credential.
_IGNORED_FIELDS = frozenset({"session_id", "caller_agent_id"})
_FIND_AGENT_STEP = (
    "Call list_agents and pass the agent's `slug` or `id` as `agent`, not its name."
)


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


def _access_denied(message: str, next_step: str) -> PlatformHandlerResult:
    return _error("access_denied", message, next_step=next_step)


def _parse(arguments: Any) -> Dict[str, Any]:
    if isinstance(arguments, str):
        try:
            arguments = json.loads(arguments)
        except json.JSONDecodeError as e:
            raise TemplateExportInvalid(f"arguments are not valid JSON: {e.msg}") from e
    if arguments is None:
        arguments = {}
    if not isinstance(arguments, dict):
        raise TemplateExportInvalid("arguments must be a JSON object.")
    unknown = sorted(set(arguments) - _FIELDS - _IGNORED_FIELDS)
    if unknown:
        raise TemplateExportInvalid(
            f"`{unknown[0]}` is not a field of export_agent_package.",
            details={"field": unknown[0]},
        )
    return arguments


def _agent_reference(raw: Any) -> tuple[str, Optional[Reference]]:
    if isinstance(raw, UUID):
        return str(raw), Reference(id=raw)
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


async def _writable_session_mount(
    mounts_service: Any,
    access: ExportAccess,
    *,
    project_id: UUID,
    user_id: UUID,
    session_id: str,
) -> Mount | PlatformHandlerResult:
    """The session's working-folder mount, once the caller may write it.

    Every check runs before any mount row is written: an existing live mount is only
    read, and a missing one is created insert-only after the checks pass, so a refused
    caller never creates, reactivates or touches a mount row."""
    session = ResourceRef(kind=ResourceKind.SESSION, id=session_id)
    if not (
        await access.allows(action=Permission.EDIT_SESSIONS)
        and await access.allows(action=Permission.EDIT_SESSIONS, resource=session)
    ):
        return _access_denied(
            "You may not write files in this session.",
            "Tell the person that they need the right to edit this session.",
        )
    if not await access.allows(action=Permission.EDIT_MOUNTS):
        return _access_denied(
            "You may not write files in this session's drive.",
            "Tell the person that they need the right to edit files here.",
        )

    async def authorized(mount: Mount) -> Mount | PlatformHandlerResult:
        if await access.allows(
            action=Permission.EDIT_MOUNTS,
            resource=ResourceRef(kind=ResourceKind.MOUNT, id=str(mount.id)),
        ):
            return mount
        return _access_denied(
            "You may not write files in this session's drive.",
            "Tell the person that they need the right to edit files here.",
        )

    unavailable = _error(
        "drive_error",
        "The session drive is not available.",
        next_step="Tell the person that this session's files cannot be written.",
    )
    try:
        mount = await mounts_service.fetch_session_mount(
            project_id=project_id, session_id=session_id
        )
        if mount is not None:
            return await authorized(mount)
        try:
            return await mounts_service.create_session_mount(
                project_id=project_id, user_id=user_id, session_id=session_id
            )
        except MountSlugConflict:
            # Another writer created it first, or an archived row holds the name.
            mount = await mounts_service.fetch_session_mount(
                project_id=project_id, session_id=session_id
            )
            return await authorized(mount) if mount is not None else unavailable
    except MountError:
        return unavailable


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
    if session_caller is None or not session_caller.run_session_id:
        raise PlatformToolHandlerRefused(
            "export_agent_package needs the calling run's session."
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

    # No agent named: the calling agent exports itself.
    agent_value = parsed.get("agent")
    if agent_value is None:
        agent_value = session_caller.run_agent_id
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

    mount = await _writable_session_mount(
        mounts_service,
        access,
        project_id=project_id,
        user_id=user_id,
        session_id=session_caller.run_session_id,
    )
    if isinstance(mount, PlatformHandlerResult):
        return mount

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
        return _access_denied(
            e.message,
            "Leave that part out of `selection`, or ask the person for access.",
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
