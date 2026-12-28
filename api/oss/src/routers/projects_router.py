from typing import List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel

from fastapi import Request, HTTPException
from sqlalchemy.exc import NoResultFound
from fastapi.responses import JSONResponse

from oss.src.apis.fastapi.shared.api_key_audit import log_api_key_delete_refused
from oss.src.core.access.api_keys import ApiKeyStatesUnavailable
from oss.src.core.access.context import get_request_access
from oss.src.core.access.organizations import OrganizationAction, decide_organization
from oss.src.core.access.service import (
    invalidate_scope_after_delete,
    read_scope_principals_before_delete,
)
from oss.src.utils.cancellation import finishes_before_cancel
from oss.src.utils.common import APIRouter
from oss.src.services import db_manager
from oss.src.core.memberships.dtos import ProjectListing
from oss.src.core.memberships.service import get_memberships_service
from oss.src.core.access.permissions.service import (
    check_action_access,
    check_organization_write,
)
from oss.src.core.access.permissions.types import Permission, RequiredRole

from oss.src.utils.logging import get_module_logger

from ee.src.core.access.entitlements.service import check_project_limit
from ee.src.core.access.entitlements.types import ProjectLimitReachedError

log = get_module_logger(__name__)


class ProjectsResponse(BaseModel):
    organization_id: Optional[UUID] = None
    organization_name: Optional[str] = None
    workspace_id: Optional[UUID] = None
    workspace_name: Optional[str] = None
    project_id: UUID
    project_name: str
    is_default_project: bool = False
    user_role: Optional[str] = None


class CreateProjectRequest(BaseModel):
    name: str
    make_default: bool = False


class UpdateProjectRequest(BaseModel):
    name: Optional[str] = None
    make_default: Optional[bool] = None


router = APIRouter()


_CONTEXT_REQUIRED = "Workspace and organization context are required"
_PERMISSION_DENIED = (
    "You do not have permission to perform this action. "
    "Please contact your Organization Owner"
)


async def _require(request: Request, project_id, permission: Permission) -> None:
    allowed = await check_action_access(
        user_uid=str(request.state.user_id),
        project_id=str(project_id),
        permission=permission,
    )
    if not allowed:
        raise HTTPException(status_code=403, detail=_PERMISSION_DENIED)


async def _require_admin(request: Request, project_id) -> None:
    # The default project carries organization writes, so choosing it is for owners and
    # admins, also where a member may create and rename projects.
    allowed = await check_action_access(
        user_uid=str(request.state.user_id),
        project_id=str(project_id),
        role=RequiredRole.ADMIN,
    )
    if not allowed:
        raise HTTPException(status_code=403, detail=_PERMISSION_DENIED)


def _project_to_response(listing: ProjectListing) -> ProjectsResponse:
    summary = listing.summary
    return ProjectsResponse(
        organization_id=summary.organization_id,
        organization_name=summary.organization_name,
        workspace_id=summary.workspace_id,
        workspace_name=summary.workspace_name,
        project_id=summary.project_id,
        project_name=summary.project_name,
        is_default_project=summary.is_default,
        user_role=listing.membership.role,
    )


async def _fetch_listing(request: Request, project_id) -> Optional[ProjectListing]:
    return await get_memberships_service().fetch_for_user(
        user_id=UUID(str(request.state.user_id)),
        project_id=UUID(str(project_id)),
    )


async def _organization_projects(request: Request) -> List[ProjectsResponse]:
    """Every project of the request's organization, also the ones the caller is not a
    member of, for an owner or admin choosing who may use an organization connection."""
    raw = getattr(request.state, "organization_id", None)
    organization_id = UUID(str(raw)) if raw else None
    decision = (
        await decide_organization(
            access=get_request_access(),
            organization_id=organization_id,
            action=OrganizationAction.MANAGE_ORGANIZATION_SECRETS,
        )
        if organization_id
        else None
    )
    if decision is None or not decision.allowed:
        raise HTTPException(status_code=403, detail=_PERMISSION_DENIED)
    projects = await db_manager.fetch_projects_by_organization(organization_id)
    return [
        ProjectsResponse(
            organization_id=project.organization_id,
            workspace_id=project.organization_id,
            project_id=project.id,
            project_name=project.project_name,
            is_default_project=bool(project.is_default),
        )
        for project in projects
    ]


@router.get(
    "/",
    operation_id="get_projects",
    response_model=List[ProjectsResponse],
)
async def get_projects(
    request: Request,
    scope: Literal["member", "organization"] = "member",
):
    if scope == "organization":
        return await _organization_projects(request)
    try:
        listings = await get_memberships_service().list_for_user(
            user_id=UUID(str(request.state.user_id))
        )

        if not listings:
            return JSONResponse(
                status_code=404,
                content={"message": "No projects found."},
            )

        projects: List[ProjectsResponse] = [
            _project_to_response(listing) for listing in listings
        ]

        return projects

    except Exception as exc:  # pylint: disable=bare-except
        log.error(exc)

        # Not 404: /m reads a 404 as "no project", which would hide a failed read.
        return JSONResponse(
            status_code=500,
            content={"message": "Could not list projects."},
        )


@router.get(
    "/{project_id}",
    operation_id="get_project",
    response_model=ProjectsResponse,
)
async def get_project(
    project_id: str,
    request: Request,
) -> ProjectsResponse:
    try:
        lookup_project_id = project_id
        if project_id == "current":
            lookup_project_id = str(getattr(request.state, "project_id", ""))
            if not lookup_project_id:
                raise HTTPException(
                    status_code=400, detail="Active project context is missing"
                )

        try:
            listing = await _fetch_listing(request, lookup_project_id)
        except ValueError:
            listing = None
        if listing is None:
            raise HTTPException(status_code=404, detail="Project not found")

        return _project_to_response(listing)

    except HTTPException:
        raise
    except Exception as exc:  # pylint: disable=bare-except
        log.error(exc)
        raise HTTPException(status_code=500, detail="Unable to fetch project") from exc


@router.post(
    "/",
    operation_id="create_project",
    response_model=ProjectsResponse,
    status_code=201,
)
async def create_project(
    request: Request,
    payload: CreateProjectRequest,
) -> ProjectsResponse:
    organization_id = getattr(request.state, "organization_id", None)

    if not organization_id:
        raise HTTPException(status_code=400, detail=_CONTEXT_REQUIRED)

    # Creating a project is an organization-level act: it authorizes on the
    # organization's default project, like the workspace endpoints.
    try:
        default_project_id = await db_manager.get_default_project_id_from_workspace(
            workspace_id=str(organization_id)
        )
    except NoResultFound as exc:
        raise HTTPException(status_code=400, detail=_CONTEXT_REQUIRED) from exc
    await _require(request, default_project_id, Permission.CREATE_WORKSPACE)
    # A new project is an organization write, which refuses every service key and run
    # credential (CONTRACT section 6): a service account belongs to its own project only.
    if not await check_organization_write():
        raise HTTPException(status_code=403, detail=_PERMISSION_DENIED)
    if payload.make_default:
        await _require_admin(request, default_project_id)

    project_name = payload.name.strip()

    if not project_name:
        raise HTTPException(status_code=400, detail="Project name cannot be empty")

    try:
        await check_project_limit(UUID(str(organization_id)))
    except ProjectLimitReachedError as e:
        raise HTTPException(
            status_code=403,
            detail={"code": e.code, "message": e.message, "limit": e.limit},
        ) from e

    scope = await get_memberships_service().create_project(
        organization_id=UUID(str(organization_id)),
        name=project_name,
        is_default=payload.make_default,
        actor_user_id=UUID(str(request.state.user_id)),
    )

    # Import here to avoid circular import at module load time
    from oss.src.core.evaluators.defaults import create_default_evaluators
    from oss.src.core.environments.defaults import create_default_environments

    await create_default_evaluators(
        project_id=scope.project_id,
        user_id=UUID(request.state.user_id),
    )
    await create_default_environments(
        project_id=scope.project_id,
        user_id=UUID(request.state.user_id),
    )

    listing = await _fetch_listing(request, scope.project_id)
    if listing is None:
        raise HTTPException(status_code=404, detail="Project not found")

    return _project_to_response(listing)


@router.delete(
    "/{project_id}",
    operation_id="delete_project",
)
@finishes_before_cancel()
async def delete_project(
    project_id: UUID,
    request: Request,
):
    organization_id = getattr(request.state, "organization_id", None)

    if not organization_id:
        raise HTTPException(status_code=400, detail="Workspace context is required")

    project = await db_manager.fetch_project_by_id(project_id=str(project_id))

    # The context is the project's organization.
    if not project or str(organization_id) != str(project.organization_id):
        raise HTTPException(status_code=404, detail="Project not found")

    if await _fetch_listing(request, project_id) is None:
        raise HTTPException(status_code=404, detail="Project not found")

    await _require(request, project_id, Permission.DELETE_WORKSPACE)
    if not await check_organization_write():
        raise HTTPException(status_code=403, detail=_PERMISSION_DENIED)

    # The project's keys and bindings go with it; their cached principals and the
    # members' cached access to it are cleared after the delete.
    scope_snapshot = await read_scope_principals_before_delete(project_ids=[project_id])
    try:
        await db_manager.delete_project(str(project_id))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ApiKeyStatesUnavailable:
        log_api_key_delete_refused(
            request, target_kind="project", target_id=str(project_id)
        )
        return JSONResponse(
            status_code=503,
            content={
                "detail": "The project could not be deleted right now. Try again later."
            },
        )
    await invalidate_scope_after_delete(snapshot=scope_snapshot)

    return JSONResponse(status_code=200, content={"detail": "Project deleted"})


@router.patch(
    "/{project_id}",
    operation_id="update_project",
    response_model=ProjectsResponse,
)
async def update_project(
    project_id: UUID,
    payload: UpdateProjectRequest,
    request: Request,
) -> ProjectsResponse:
    listing = await _fetch_listing(request, project_id)
    if listing is None:
        raise HTTPException(status_code=404, detail="Project not found")

    await _require(request, project_id, Permission.EDIT_WORKSPACE)
    if not await check_organization_write():
        raise HTTPException(status_code=403, detail=_PERMISSION_DENIED)
    if payload.make_default:
        # Making a project the default changes which project carries organization
        # writes, so it needs the admin role here and on the organization's current
        # default (its first project by the same order when it has no default).
        await _require_admin(request, project_id)
        current = await db_manager.get_project_by_workspace(
            str(listing.summary.organization_id)
        )
        if str(current.id) != str(project_id):
            await _require_admin(request, current.id)

    if payload.name is None and payload.make_default is None:
        raise HTTPException(
            status_code=400, detail="Provide a new name and/or set default flag"
        )

    if payload.name is not None:
        try:
            await db_manager.update_project_name(
                str(project_id), project_name=payload.name
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    if payload.make_default is not None:
        if payload.make_default is False:
            raise HTTPException(
                status_code=400,
                detail="make_default can only be set to true",
            )
        await db_manager.set_default_project(str(project_id))

    listing = await _fetch_listing(request, project_id)
    if listing is None:
        raise HTTPException(status_code=404, detail="Project not found")

    return _project_to_response(listing)
