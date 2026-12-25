from typing import List
from fastapi import Request, HTTPException
from fastapi.responses import JSONResponse
from sqlalchemy.exc import NoResultFound

from oss.src.utils.cancellation import finishes_before_cancel
from oss.src.utils.common import APIRouter
from oss.src.services import api_key_service
from oss.src.core.access.api_keys import ApiKeyStatesUnavailable
from oss.src.models.api.api_models import ListAPIKeysResponse, RevokedAPIKeysResponse
from oss.src.apis.fastapi.shared.api_key_audit import (
    log_api_key_delete_refused,
    log_api_keys_revoke_refused,
    log_api_keys_revoked,
)

from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.permissions.service import check_action_access
from oss.src.apis.fastapi.shared.personal import require_person_principal
from oss.src.core.auth.helper import api_key_prefix_log_ref


router = APIRouter()


@router.get(
    "/keys/",
    operation_id="list_api_keys",
)
async def list_api_keys(
    request: Request,
) -> List[ListAPIKeysResponse]:
    """
    List the personal API keys of the authenticated user in the project. Service keys
    are listed under `/service-accounts/{service_account_id}/keys/`.

    Args:
        request (Request): The incoming request object.

    Returns:
        List[ListAPIKeysResponse]: A list of API Keys associated with the user.
    """

    require_person_principal(request)
    has_permission = await check_action_access(
        user_uid=request.state.user_id,
        project_id=request.state.project_id,
        permission=Permission.VIEW_API_KEYS,
    )
    if not has_permission:
        return JSONResponse(
            {
                "detail": "You do not have access to perform this action. Please contact your organization admin."
            },
            status_code=403,
        )

    api_keys = await api_key_service.list_api_keys(
        user_id=request.state.user_id,
        project_id=request.state.project_id,
    )

    return [
        ListAPIKeysResponse(
            prefix=api_key.prefix,
            created_at=str(api_key.created_at) if api_key.created_at else None,
            last_used_at=str(api_key.updated_at) if api_key.updated_at else None,
            expiration_date=api_key.expiration_date,
        )
        for api_key in api_keys
    ]


@router.post(
    "/keys/",
    operation_id="create_api_key",
    response_model=str,
)
async def create_api_key(
    request: Request,
):
    """
    Creates a personal API key: it acts as the user, with the user's role.

    Args:
        request (Request): The request object containing the user ID in the request state.

    Returns:
        str: The created API key.
    """

    require_person_principal(request)
    has_permission = await check_action_access(
        user_uid=request.state.user_id,
        project_id=request.state.project_id,
        permission=Permission.EDIT_API_KEYS,
    )
    if not has_permission:
        return JSONResponse(
            {
                "detail": "You do not have access to perform this action. Please contact your organization admin."
            },
            status_code=403,
        )

    from ee.src.core.fraud.service import check_api_key_creation  # noqa: PLC0415

    # Never raises and never blocks the key: a flagged account keeps the key and
    # loses its free credits.
    await check_api_key_creation(
        user_id=request.state.user_id,
        project_id=request.state.project_id,
    )

    api_key = await api_key_service.create_api_key(
        user_id=request.state.user_id,
        project_id=request.state.project_id,
    )

    return api_key


@router.delete(
    "/keys/{key_prefix}",
    operation_id="delete_api_key",
    response_model=dict,
)
@finishes_before_cancel()
async def delete_api_key(
    request: Request,
    key_prefix: str,
):
    """
    Delete a personal API key of the authenticated user by its prefix.

    Args:
        key_prefix (str): The prefix of the API key to be deleted.
        request (Request): The incoming request object.

    Returns:
        dict: A dictionary containing a success message upon successful deletion.

    Raises:
        HTTPException: If the API key is not found or does not belong to the user.
    """

    require_person_principal(request)
    has_permission = await check_action_access(
        user_uid=request.state.user_id,
        project_id=request.state.project_id,
        permission=Permission.EDIT_API_KEYS,
    )
    if not has_permission:
        return JSONResponse(
            {
                "detail": "You do not have access to perform this action. Please contact your organization admin."
            },
            status_code=403,
        )

    try:
        await api_key_service.delete_api_key(
            user_id=request.state.user_id, key_prefix=key_prefix
        )
        return {"message": "API key deleted successfully"}
    except NoResultFound:
        raise HTTPException(
            status_code=404, detail="API key not found or does not belong to the user."
        )
    except ApiKeyStatesUnavailable:
        log_api_key_delete_refused(
            request,
            target_kind="api_key_prefix_ref",
            target_id=api_key_prefix_log_ref(key_prefix),
            project_id=request.state.project_id,
        )
        return JSONResponse(
            {"detail": "The key could not be deleted right now. Try again later."},
            status_code=503,
        )


@router.post(
    "/keys/revoke-all",
    operation_id="revoke_all_api_keys",
    response_model=RevokedAPIKeysResponse,
)
@finishes_before_cancel()
async def revoke_all_api_keys(
    request: Request,
) -> RevokedAPIKeysResponse:
    """
    Delete every API key that acts as the authenticated user, in every project: their
    personal keys and their legacy keys. Service keys are not included. A key used to
    call this route is deleted too.

    Answers 503, and deletes nothing, when the cached key states cannot be updated.

    Returns:
        RevokedAPIKeysResponse: How many keys were deleted.
    """

    try:
        require_person_principal(request)
    except HTTPException:
        log_api_keys_revoke_refused(request, owner_kind="user", refusal="not_a_person")
        raise

    try:
        count = await api_key_service.revoke_api_keys_of_user(
            user_id=str(request.state.user_id)
        )
    except ApiKeyStatesUnavailable:
        log_api_keys_revoke_refused(
            request, owner_kind="user", refusal="cache_unavailable"
        )
        return JSONResponse(
            {"detail": "The keys could not be revoked right now. Try again later."},
            status_code=503,
        )

    log_api_keys_revoked(request, owner_kind="user", revoked_count=count)

    return RevokedAPIKeysResponse(count=count)
