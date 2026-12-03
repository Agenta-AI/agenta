from typing import List
from fastapi import Request, HTTPException
from fastapi.responses import JSONResponse
from sqlalchemy.exc import NoResultFound

from oss.src.utils.common import APIRouter
from oss.src.services import api_key_service
from oss.src.models.api.api_models import ListAPIKeysResponse

from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.permissions.service import check_action_access
from oss.src.apis.fastapi.shared.personal import require_person_principal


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
