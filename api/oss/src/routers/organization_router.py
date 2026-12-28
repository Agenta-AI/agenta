from typing import List
from uuid import UUID

from fastapi.responses import JSONResponse
from fastapi import HTTPException, Request

from oss.src.utils.logging import get_module_logger
from oss.src.services import db_manager
from oss.src.utils.cancellation import finishes_before_cancel
from oss.src.utils.common import APIRouter
from oss.src.models.api.organization_models import (
    Organization,
    OrganizationDetails,
    CreateOrganizationPayload,
    OrganizationUpdate,
)
from oss.src.services import organization_service
from oss.src.services import api_key_service
from oss.src.core.access.api_keys import ApiKeyStatesUnavailable
from oss.src.apis.fastapi.shared.api_key_audit import (
    log_api_key_delete_refused,
    log_api_keys_revoke_refused,
    log_api_keys_revoked,
)
from oss.src.models.api.api_models import RevokedAPIKeysResponse
from oss.src.services.organization_service import (
    InviteNotFoundError,
    InviteExpiredError,
    InviteAlreadyAcceptedError,
    InviteEmailMismatchError,
)
from oss.src.models.api.workspace_models import (
    InviteRequest,
    ResendInviteRequest,
    InviteToken,
    CreateWorkspace,
    UpdateWorkspace,
    WorkspaceResponse,
)
from oss.src.core.access.permissions.service import (
    check_action_access,
    check_organization_write,
)
from oss.src.core.access.permissions.types import Permission
from oss.src.core.organizations.exceptions import (
    OrganizationCreationNotAllowedError,
)
from oss.src.core.cost_limits.service import enforce_cost_limit
from oss.src.core.cost_limits.types import (
    CostLimitExceeded,
    CostLimitGroup,
    CostLimitUnavailable,
)
from oss.src.core.memberships.service import get_memberships_service
from oss.src.middlewares.cost_limits import cost_limit_response
from oss.src.core.memberships.types import MemberNotFound, OrganizationNotFound


from ee.src.core.access.entitlements.service import (
    check_entitlements,
    scope_from,
    Tracker,
    Gauge,
    Flag,
    NOT_ENTITLED_RESPONSE,
)
from ee.src.core.organizations.service import (
    update_organization as update_organization_ee,
)
from ee.src.core.organizations.exceptions import OrganizationSlugConflictError
from ee.src.core.access.entitlements.types import (
    InstanceOrganizationLimitReachedError,
)

router = APIRouter()

log = get_module_logger(__name__)


@router.get("/", response_model=list[Organization], operation_id="list_organizations")
async def list_organizations(
    request: Request,
):
    """
    Returns a list of organizations associated with the user's session.

    Returns:
        list[Organization]: A list of organizations associated with the user's session.

    Raises:
        HTTPException: If there is an error retrieving the organizations from the database.
    """

    organizations_db = await db_manager.get_user_organizations(request.state.user_id)
    # A user can hold two membership rows in one organization: one item each.
    organizations_db = list({o.id: o for o in organizations_db}.values())

    response = [
        Organization(
            id=str(organization_db.id),
            slug=str(organization_db.slug),
            #
            name=str(organization_db.name),
            description=str(organization_db.description),
            #
            flags=organization_db.flags,
            tags=organization_db.tags,
            meta=organization_db.meta,
            #
            owner_id=organization_db.owner_id,
            #
            # Workspace removal step 2: the organization is the workspace (design D6).
            workspaces=[str(organization_db.id)],
        ).model_dump(exclude_unset=True)
        for organization_db in organizations_db
    ]
    return response


@router.get(
    "/{organization_id}",
    operation_id="fetch_organization_details",
    response_model=OrganizationDetails,
)
async def fetch_organization_details(
    organization_id: str,
    request: Request,
):
    """Return the details of the organization."""

    user_organizations = await db_manager.get_user_organizations(request.state.user_id)
    if not any(str(org.id) == str(organization_id) for org in user_organizations):
        return JSONResponse(
            status_code=403,
            content={"detail": "Not a member of this organization."},
        )

    # Both editions: return the org with its default workspace and real project
    # members + permissions (demo orgs skip members). tags/meta are included.
    organization = await db_manager.get_organization_by_id(
        organization_id=organization_id
    )
    if organization is None:
        return {}

    return await db_manager.get_org_details(organization)


@router.post(
    "/{organization_id}/workspaces/{workspace_id}/invite",
    operation_id="invite_user_to_workspace",
)
async def invite_user_to_organization(
    organization_id: str,
    payload: List[InviteRequest],
    workspace_id: str,
    request: Request,
):
    """
    Assigns a role to a user in an organization.

    Args:
        organization_id (str): The ID of the organization.
        payload (InviteRequest): The payload containing the organization id, user email, and role to assign.
        workspace_id (str): The ID of the workspace.

    Returns:
        bool: True if the role was successfully assigned, False otherwise.

    Raises:
        HTTPException: If the user does not have permission to perform this action.
        HTTPException: If there is an error assigning the role to the user.
    """

    try:
        if len(payload) != 1:
            return JSONResponse(
                status_code=400,
                content={"detail": "Only one user can be invited at a time."},
            )

        project = await organization_service.get_project_of_workspace_ref(workspace_id)
        if str(project.organization_id) != str(organization_id):
            return JSONResponse(
                status_code=404,
                content={"detail": "Workspace not found for organization."},
            )
        # An invite adds a person to the organization: an organization write, which
        # refuses every API key (CONTRACT section 6).
        has_permission = (
            await check_action_access(
                user_uid=request.state.user_id,
                project_id=str(project.id),
                permission=Permission.ADD_USER_TO_WORKSPACE,
            )
            and await check_organization_write()
        )
        if not has_permission:
            return JSONResponse(
                status_code=403,
                content={
                    "detail": "You do not have permission to perform this action. Please contact your Organization Owner"
                },
            )

        try:
            await enforce_cost_limit(
                group=CostLimitGroup.EMAILS,
                organization_id=organization_id,
                user_id=request.state.user_id,
            )
        except (CostLimitExceeded, CostLimitUnavailable) as e:
            return cost_limit_response(e)

        # Before the user gauge moves, so a refused role reserves no seat.
        role = await organization_service.resolve_workspace_invite_role(
            payload[0], organization_id=organization_id
        )

        owner = await db_manager.get_organization_owner(organization_id)
        owner_domain = owner.email.split("@")[-1].lower() if owner else ""
        user_domain = payload[0].email.split("@")[-1].lower()
        skip_meter = owner_domain != "agenta.ai" and user_domain == "agenta.ai"

        if not skip_meter:
            # The route operates on the workspace selected by the
            # path-param `{organization_id}`. Project the entitlement
            # check onto the target org so the right org's user
            # gauge gets the `+1`, not the caller's ambient org.
            check, _, _ = await check_entitlements(  # type: ignore
                key=Gauge.USERS,  # type: ignore
                delta=1,
                scope=scope_from(organization_id=UUID(organization_id)),  # type: ignore
            )

            if not check:
                return NOT_ENTITLED_RESPONSE(Tracker.GAUGES)

        invitation_response = await organization_service.invite_user_to_organization(
            payload=payload[0],
            project_id=str(project.id),
            user_id=request.state.user_id,
            role=role,
            organization_id=organization_id,
        )
        return invitation_response
    except Exception:
        log.error(
            "Invite user failed",
            organization_id=organization_id,
            workspace_id=workspace_id,
            project_id=getattr(request.state, "project_id", None),
            user_id=getattr(request.state, "user_id", None),
            exc_info=True,
        )
        raise


@router.post(
    "/{organization_id}/workspaces/{workspace_id}/invite/resend",
    operation_id="resend_invitation",
)
async def resend_user_invitation_to_organization(
    organization_id: str,
    workspace_id: str,
    payload: ResendInviteRequest,
    request: Request,
):
    """Resend an invitation to a user to an Organization.

    Raises:
        HTTPException: _description_; status_code: 500
        HTTPException: Invitation not found or has expired; status_code: 400
        HTTPException: You already belong to this organization; status_code: 400

    Returns:
        JSONResponse: Resent invitation to user; status_code: 200
    """

    project = await organization_service.get_project_of_workspace_ref(workspace_id)
    if str(project.organization_id) != str(organization_id):
        return JSONResponse(
            status_code=404,
            content={"detail": "Workspace not found for organization."},
        )
    # An invite adds a person to the organization: an organization write, which
    # refuses every API key (CONTRACT section 6).
    has_permission = (
        await check_action_access(
            user_uid=request.state.user_id,
            project_id=str(project.id),
            permission=Permission.ADD_USER_TO_WORKSPACE,
        )
        and await check_organization_write()
    )
    if not has_permission:
        return JSONResponse(
            status_code=403,
            content={
                "detail": "You do not have permission to perform this action. Please contact your Organization Owner"
            },
        )

    try:
        await enforce_cost_limit(
            group=CostLimitGroup.EMAILS,
            organization_id=organization_id,
            user_id=request.state.user_id,
        )
    except (CostLimitExceeded, CostLimitUnavailable) as e:
        return cost_limit_response(e)

    invite_user = await organization_service.resend_user_organization_invite(
        payload,
        project_id=str(project.id),
        user_id=request.state.user_id,
        organization_id=organization_id,
    )
    return invite_user


@router.post(
    "/{organization_id}/workspaces/{workspace_id}/invite/accept",
    operation_id="accept_invitation",
)
async def accept_organization_invitation(
    organization_id: str,
    workspace_id: str,
    project_id: str,
    payload: InviteToken,
    request: Request,
):
    """Accept an invitation to an organization.

    Raises:
        HTTPException: _description_; status_code: 500
        HTTPException: Invitation not found or has expired; status_code: 400
        HTTPException: You already belong to this organization; status_code: 400

    Returns:
        JSONResponse: Accepted invitation to workspace; status_code: 200
    """

    # Joining an organization is an organization write: only a person, never an API key
    # or a run credential (CONTRACT section 6).
    if not await check_organization_write():
        return JSONResponse(
            {
                "detail": "You do not have permission to perform this action. Please contact your Organization Owner"
            },
            status_code=403,
        )

    try:
        await organization_service.accept_organization_invitation(
            token=payload.token,
            organization_id=organization_id,
            workspace_id=workspace_id,
            email=payload.email,
            session_email=request.state.user_email,
        )
    except InviteNotFoundError as e:
        raise HTTPException(
            status_code=400,
            detail={"error": e.code, "message": "Invitation does not exist."},
        ) from e
    except InviteEmailMismatchError as e:
        raise HTTPException(
            status_code=400,
            detail={
                "error": e.code,
                "message": "Invitation is addressed to a different user.",
            },
        ) from e
    except InviteExpiredError as e:
        raise HTTPException(
            status_code=410,
            detail={"error": e.code, "message": "Invitation has expired."},
        ) from e
    except InviteAlreadyAcceptedError as e:
        raise HTTPException(
            status_code=409,
            detail={
                "error": e.code,
                "message": "Invitation has already been accepted.",
            },
        ) from e

    return JSONResponse({"message": "Added user to workspace"}, status_code=200)


async def _is_org_owner(organization_id: str, user_id: str) -> bool:
    organization = await db_manager.get_organization_by_id(
        organization_id=organization_id
    )
    return organization is not None and str(organization.owner_id) == str(user_id)


async def _check_org_owner(
    organization_id: str,
    user_id: str,
) -> bool:
    """The organization owner acting as a person, in the app or with a personal key:
    service keys, legacy keys and run credentials are refused
    (`check_organization_write`)."""

    if not await _is_org_owner(organization_id, user_id):
        return False
    return await check_organization_write()


@router.post("/", operation_id="create_organization")
async def create_organization(
    request: Request,
    payload: CreateOrganizationPayload,
):
    """Create a new organization."""
    # A new organization is an organization write: only a person, never an API key or a
    # run credential (CONTRACT section 6).
    if not await check_organization_write():
        return JSONResponse(
            {
                "detail": "You do not have permission to perform this action. Please contact your Organization Owner"
            },
            status_code=403,
        )
    try:
        user = await db_manager.get_user(request.state.user_id)
        if not user:
            return JSONResponse(
                {"detail": "User not found"},
                status_code=404,
            )

        from oss.src.services.commoners import (  # noqa: PLC0415
            create_organization_for_user,
        )

        organization = await create_organization_for_user(
            user_id=UUID(str(user.id)),
            organization_name=payload.name,
            organization_description=payload.description,
        )

        return JSONResponse(
            {
                "id": str(organization.id),
                "name": organization.name,
                "description": organization.description,
            },
            status_code=201,
        )

    except OrganizationCreationNotAllowedError as e:
        raise HTTPException(
            status_code=403,
            detail=e.message,
        ) from e

    except Exception as e:
        if isinstance(e, InstanceOrganizationLimitReachedError):
            raise HTTPException(
                status_code=403,
                detail={"code": e.code, "message": e.message, "limit": e.limit},
            ) from e
        log.error(
            "Unexpected error while creating organization",
            exc_info=True,
        )
        raise HTTPException(
            status_code=500,
            detail="An internal error occurred while creating the organization.",
        )


@router.put("/{organization_id}", operation_id="update_organization")
@router.patch("/{organization_id}", operation_id="patch_organization")
async def update_organization(
    request: Request,
    organization_id: str,
    payload: OrganizationUpdate,
):
    if (
        not payload.name
        and not payload.description
        and not payload.slug
        and not payload.flags
    ):
        return JSONResponse(
            {"detail": "Please provide a field to update"},
            status_code=400,
        )

    if not await _check_org_owner(organization_id, request.state.user_id):
        return JSONResponse(
            {"detail": "You do not have permission to perform this action"},
            status_code=403,
        )

    try:
        # EE accepts slug/flags; flag changes are entitlement-gated and run
        # through SSO/domain/auth-lockout validation in the EE service.
        if payload.flags is not None:
            check, _, _ = await check_entitlements(
                key=Flag.ACCESS,
                scope=scope_from(organization_id=UUID(organization_id)),
            )
            if not check:
                return NOT_ENTITLED_RESPONSE(Tracker.FLAGS)

        organization = await update_organization_ee(organization_id, payload)
        return organization

    except ValueError:
        # Slug validation errors (format, immutability, personal org, etc.)
        return JSONResponse(
            {"detail": "Invalid request data for organization update."},
            status_code=400,
        )
    except Exception as exc:
        if isinstance(exc, OrganizationSlugConflictError):
            return JSONResponse(
                {
                    "detail": "Slug already in use. Please select another slug or contact your administrator."
                },
                status_code=409,
            )
        log.error(
            "Unexpected error while updating organization",
            exc_info=True,
        )
        raise HTTPException(
            status_code=500,
            detail="An internal error occurred while updating the organization.",
        )


@router.post(
    "/{organization_id}/transfer/{new_owner_id}",
    operation_id="transfer_organization_ownership",
)
async def transfer_organization_ownership(
    request: Request,
    organization_id: str,
    new_owner_id: str,
):
    """Transfer organization ownership to another member."""
    if not await _check_org_owner(organization_id, request.state.user_id):
        # The owner with a key or a run credential gets the same refusal as the
        # other organization writes.
        detail = (
            "You do not have permission to perform this action"
            if await _is_org_owner(organization_id, request.state.user_id)
            else "Only the organization owner can transfer ownership"
        )
        return JSONResponse({"detail": detail}, status_code=403)

    try:
        await get_memberships_service().transfer_ownership(
            organization_id=UUID(organization_id),
            new_owner_id=UUID(new_owner_id),
            current_owner_id=UUID(str(request.state.user_id)),
        )

        return JSONResponse(
            {
                "organization_id": organization_id,
                "owner_id": new_owner_id,
            },
            status_code=200,
        )

    except (OrganizationNotFound, MemberNotFound, ValueError):
        log.warning(
            "Invalid organization ownership transfer request",
            exc_info=True,
        )
        return JSONResponse(
            {"detail": "Invalid organization or new owner for ownership transfer"},
            status_code=400,
        )
    except Exception:
        log.error(
            "Unexpected error while transferring organization ownership",
            exc_info=True,
        )
        raise HTTPException(
            status_code=500,
            detail="An internal error occurred while transferring organization ownership.",
        )


@router.delete("/{organization_id}", operation_id="delete_organization")
@finishes_before_cancel()
async def delete_organization(
    request: Request,
    organization_id: str,
):
    """Delete an organization (owner only)."""
    if not await _check_org_owner(organization_id, request.state.user_id):
        return JSONResponse(
            {"detail": "You do not have permission to perform this action"},
            status_code=403,
        )

    try:
        org_count = await db_manager.count_organizations_by_owner(
            str(request.state.user_id)
        )
        if org_count <= 1:
            return JSONResponse(
                {
                    "detail": "Cannot delete your last organization. You must have at least one organization."
                },
                status_code=400,
            )

        try:
            await db_manager.delete_organization(organization_id)
        except ApiKeyStatesUnavailable:
            log_api_key_delete_refused(
                request, target_kind="organization", target_id=organization_id
            )
            return JSONResponse(
                {
                    "detail": "The organization could not be deleted right now. Try again later."
                },
                status_code=503,
            )

        log.info(
            "[organization] organization deleted",
            organization_id=organization_id,
            user_id=request.state.user_id,
        )

        return JSONResponse(
            {"detail": "Organization deleted successfully"},
            status_code=200,
        )

    except Exception:
        log.error(
            "Unexpected error while deleting organization",
            exc_info=True,
        )
        raise HTTPException(
            status_code=500,
            detail="An internal error occurred while deleting the organization.",
        )


@router.post(
    "/{organization_id}/keys/revoke-all",
    operation_id="revoke_all_organization_api_keys",
    response_model=RevokedAPIKeysResponse,
)
@finishes_before_cancel()
async def revoke_all_organization_api_keys(
    request: Request,
    organization_id: UUID,
):
    """Delete every API key of every project of the organization (owner only): personal,
    legacy and service keys. The service accounts stay, without keys. Answers 503, and
    deletes nothing, when the cached key states cannot be updated."""
    if not await _check_org_owner(str(organization_id), request.state.user_id):
        log_api_keys_revoke_refused(
            request,
            owner_kind="organization",
            refusal="not_a_person"
            if await _is_org_owner(str(organization_id), request.state.user_id)
            else "not_the_owner",
            organization_id=str(organization_id),
        )
        return JSONResponse(
            {"detail": "You do not have permission to perform this action"},
            status_code=403,
        )

    try:
        count = await api_key_service.revoke_api_keys_of_organization(
            organization_id=str(organization_id)
        )
    except ApiKeyStatesUnavailable:
        log_api_keys_revoke_refused(
            request,
            owner_kind="organization",
            refusal="cache_unavailable",
            organization_id=str(organization_id),
        )
        return JSONResponse(
            {"detail": "The keys could not be revoked right now. Try again later."},
            status_code=503,
        )

    log_api_keys_revoked(
        request,
        owner_kind="organization",
        revoked_count=count,
        organization_id=str(organization_id),
    )

    return RevokedAPIKeysResponse(count=count)


# Workspace create and rename answer this, before any read or permission check: they
# grant nothing and write nothing.
_WORKSPACES_REMOVED = "Workspaces were removed. Projects belong to the organization."


@router.post(
    "/{organization_id}/workspaces/",
    operation_id="create_workspace",
    response_model=WorkspaceResponse,
)
async def create_workspace(
    request: Request,
    organization_id: str,
    payload: CreateWorkspace,
) -> WorkspaceResponse:
    """Workspaces were removed (workspace removal step 2): always 410."""
    raise HTTPException(status_code=410, detail=_WORKSPACES_REMOVED)


@router.put(
    "/{organization_id}/workspaces/{workspace_id}",
    operation_id="update_workspace",
    response_model=WorkspaceResponse,
)
async def update_workspace(
    request: Request,
    organization_id: str,
    workspace_id: str,
    payload: UpdateWorkspace,
) -> WorkspaceResponse:
    """Workspaces were removed (workspace removal step 2): always 410, and the name
    stays."""
    raise HTTPException(status_code=410, detail=_WORKSPACES_REMOVED)
