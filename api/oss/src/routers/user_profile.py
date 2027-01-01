from uuid import UUID

from fastapi import Request, HTTPException
from fastapi.responses import JSONResponse

from oss.src.utils.caching import get_cache, set_cache, invalidate_cache
from oss.src.middlewares.auth import is_interactive_session

from oss.src.utils.cancellation import finishes_before_cancel
from oss.src.utils.common import APIRouter
from supertokens_python.framework.fastapi.fastapi_request import FastApiRequest

from oss.src.utils.client_ip import get_client_ip
from oss.src.models.api.user_models import User
from oss.src.models.api.user_models import UserUpdate
from oss.src.services import db_manager, user_service
from oss.src.core.memberships.service import get_memberships_service
from oss.src.core.accounts.service import PlatformAdminAccountsService
from oss.src.core.accounts.errors import (
    AdminError,
    AccountAuthDeletionError,
    AccountTombstoneError,
    AccountHasMembersError,
    AdminUserNotFoundError,
)


from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.permissions.service import check_action_access
from oss.src.apis.fastapi.shared.personal import require_person_principal


router = APIRouter()

_accounts_service = PlatformAdminAccountsService()


@router.get("/", operation_id="fetch_user_profile")
async def user_profile(request: Request):
    require_person_principal(request)
    cache_key = {}

    user = await get_cache(
        project_id=request.state.project_id,
        user_id=request.state.user_id,
        namespace="user_profile",
        key=cache_key,
        model=User,
    )

    if user is not None and str(user.id) == str(request.state.user_id):
        return user

    user = await db_manager.get_user_with_id(user_id=request.state.user_id)

    if user is None:
        raise HTTPException(
            status_code=400,
            detail="User not found. Please ensure that the user_id is specified correctly.",
        )

    # Fall back to created_at if no update has occurred
    updated_at = user.updated_at or user.created_at

    user = User(
        id=str(user.id),
        uid=str(user.uid),
        email=str(user.email),
        username=str(user.username),
        created_at=str(user.created_at) if user.created_at else None,
        updated_at=str(updated_at) if updated_at else None,
    )

    await set_cache(
        project_id=request.state.project_id,
        user_id=request.state.user_id,
        namespace="user_profile",
        key=cache_key,
        value=user,
    )

    return user


@router.put("/username", operation_id="update_user_username")
async def update_user_username(request: Request, payload: UserUpdate):
    require_person_principal(request)
    username = (payload.username or "").strip()
    if not username:
        raise HTTPException(status_code=400, detail="Username is required.")

    user = await db_manager.update_user_username(
        user_id=request.state.user_id,
        username=username,
    )

    await invalidate_cache(
        project_id=request.state.project_id,
        user_id=request.state.user_id,
        namespace="user_profile",
    )

    # Fall back to created_at if no update has occurred
    updated_at = user.updated_at or user.created_at

    return User(
        id=str(user.id),
        uid=str(user.uid),
        email=str(user.email),
        username=str(user.username),
        created_at=str(user.created_at) if user.created_at else None,
        updated_at=str(updated_at) if updated_at else None,
    )


# A stop between the login delete and the row delete would leave an account that nobody
# can sign in to.
@router.delete("/", operation_id="delete_user_account")
@finishes_before_cancel()
async def delete_user_account(request: Request):
    """Self-serve deletion of the caller's own account (EE only).

    Requires an interactive SuperTokens session. API keys and service tokens are
    rejected: this is an irreversible destructive action, so a leaked or embedded
    integration key must not be enough to delete the owning account.
    """
    require_person_principal(request)
    if not await is_interactive_session(request):
        raise HTTPException(
            status_code=403,
            detail="Account deletion requires an interactive login session.",
        )

    try:
        await _accounts_service.delete_own_account(user_id=request.state.user_id)
    except AccountHasMembersError as exc:
        raise HTTPException(
            status_code=409,
            detail={
                "code": exc.code,
                "message": exc.message,
                "details": exc.details,
            },
        )
    except AdminUserNotFoundError as exc:
        raise HTTPException(status_code=404, detail=exc.message)
    except AccountAuthDeletionError as exc:
        raise HTTPException(status_code=502, detail=exc.message)
    except AccountTombstoneError as exc:
        raise HTTPException(status_code=503, detail=exc.message)
    except AdminError as exc:
        raise HTTPException(status_code=400, detail=exc.message)

    await invalidate_cache(
        project_id=request.state.project_id,
        user_id=request.state.user_id,
        namespace="user_profile",
    )

    return JSONResponse({"detail": "Account deleted"}, status_code=200)


@router.post("/reset-password", operation_id="reset_user_password")
async def reset_user_password(request: Request, user_id: str):
    require_person_principal(request)
    has_permission = await check_action_access(
        user_uid=request.state.user_id,
        project_id=request.state.project_id,
        permission=Permission.RESET_PASSWORD,
    )
    if not has_permission:
        error_msg = "You do not have access to perform this action. Please contact your organization admin."
        return JSONResponse(
            {"detail": error_msg},
            status_code=403,
        )

    # The permission is checked on this project, so the target must be one of its
    # members, as the membership resolver decides it.
    try:
        is_member = await get_memberships_service().is_member(
            user_id=UUID(str(user_id)),
            project_id=UUID(str(request.state.project_id)),
        )
    except ValueError:
        is_member = False
    if not is_member:
        return JSONResponse(
            {"detail": "User not found in this project."},
            status_code=404,
        )

    project = await db_manager.get_project_by_id(request.state.project_id)
    owner = await db_manager.get_organization_owner(str(project.organization_id))
    if owner and str(owner.id) == str(user_id):
        return JSONResponse(
            {"detail": "The organization owner's password cannot be reset this way."},
            status_code=403,
        )

    try:
        user_password = await user_service.generate_user_password_reset_link(
            user_id=user_id,
            admin_user_id=request.state.user_id,
            project_id=str(request.state.project_id),
            organization_id=str(project.organization_id),
            client_ip=get_client_ip(FastApiRequest(request)),
        )
    except user_service.PasswordResetNotAllowedError:
        return JSONResponse(
            {"detail": "Access Denied."},
            status_code=403,
        )
    return user_password
