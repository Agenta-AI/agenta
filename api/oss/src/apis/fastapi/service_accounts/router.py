"""`/service-accounts/`: service accounts of the request's project and their keys.

Reads need `VIEW_SERVICE_ACCOUNTS`, writes `EDIT_SERVICE_ACCOUNTS`. Only a person
manages them, signed in or with a personal key: a service key and a run credential get
403, also with an admin role, so a leaked service key cannot make more keys or raise its
role. No response carries a key secret, except the one-time `value` of a key create.
"""

from functools import wraps
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, status

from oss.src.core.access.api_keys import ApiKeyStatesUnavailable
from oss.src.apis.fastapi.service_accounts.models import (
    ServiceAccountCreateRequest,
    ServiceAccountEditRequest,
    ServiceAccountIdResponse,
    ServiceAccountKeyCreateResponse,
    ServiceAccountKeyIdResponse,
    ServiceAccountKeysResponse,
    ServiceAccountResponse,
    ServiceAccountsResponse,
)
from oss.src.apis.fastapi.shared.api_key_audit import log_api_key_delete_refused
from oss.src.apis.fastapi.shared.exceptions import FORBIDDEN_EXCEPTION
from oss.src.apis.fastapi.shared.personal import require_person_principal
from oss.src.core.access.permissions.service import check_action_access
from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.types import RbacEntitlementUnavailable, RoleNotOffered
from oss.src.core.service_accounts.service import ServiceAccountsService
from oss.src.core.service_accounts.types import (
    ServiceAccountKeyNotFound,
    ServiceAccountNotFound,
)
from oss.src.utils.cancellation import finishes_before_cancel
from oss.src.utils.exceptions import intercept_exceptions


def handle_service_account_exceptions():
    def decorator(func):
        @wraps(func)
        async def wrapper(*args, **kwargs):
            try:
                return await func(*args, **kwargs)
            except (ServiceAccountNotFound, ServiceAccountKeyNotFound) as e:
                raise HTTPException(status_code=404, detail=e.message) from e
            except RoleNotOffered as e:
                raise HTTPException(status_code=400, detail=e.message) from e
            except RbacEntitlementUnavailable as e:
                raise HTTPException(status_code=503, detail=e.message) from e
            except ApiKeyStatesUnavailable as e:
                key_id = kwargs.get("key_id")
                request = kwargs.get("request")
                log_api_key_delete_refused(
                    request,
                    target_kind="api_key" if key_id else "service_account",
                    target_id=str(key_id or kwargs.get("service_account_id")),
                    project_id=getattr(request.state, "project_id", None)
                    if request is not None
                    else None,
                )
                raise HTTPException(
                    status_code=503,
                    detail="The delete could not be completed right now. Try again later.",
                ) from e

        return wrapper

    return decorator


async def _require(request: Request, permission: Permission) -> None:
    require_person_principal(request)
    if not await check_action_access(
        user_uid=request.state.user_id,
        project_id=request.state.project_id,
        permission=permission,
    ):
        raise FORBIDDEN_EXCEPTION


def _scope(request: Request) -> dict:
    return {
        "project_id": UUID(str(request.state.project_id)),
    }


class ServiceAccountsRouter:
    def __init__(self, *, service_accounts_service: ServiceAccountsService):
        self.service = service_accounts_service
        self.router = APIRouter()

        self.router.add_api_route(
            "/",
            self.create_service_account,
            methods=["POST"],
            operation_id="create_service_account",
            status_code=status.HTTP_200_OK,
            response_model=ServiceAccountResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/query",
            self.query_service_accounts,
            methods=["POST"],
            operation_id="query_service_accounts",
            status_code=status.HTTP_200_OK,
            response_model=ServiceAccountsResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/{service_account_id}",
            self.fetch_service_account,
            methods=["GET"],
            operation_id="fetch_service_account",
            status_code=status.HTTP_200_OK,
            response_model=ServiceAccountResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/{service_account_id}",
            self.edit_service_account,
            methods=["PUT"],
            operation_id="edit_service_account",
            status_code=status.HTTP_200_OK,
            response_model=ServiceAccountResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/{service_account_id}",
            self.delete_service_account,
            methods=["DELETE"],
            operation_id="delete_service_account",
            status_code=status.HTTP_200_OK,
            response_model=ServiceAccountIdResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/{service_account_id}/keys/",
            self.create_service_account_key,
            methods=["POST"],
            operation_id="create_service_account_key",
            status_code=status.HTTP_200_OK,
            response_model=ServiceAccountKeyCreateResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/{service_account_id}/keys/",
            self.list_service_account_keys,
            methods=["GET"],
            operation_id="list_service_account_keys",
            status_code=status.HTTP_200_OK,
            response_model=ServiceAccountKeysResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/{service_account_id}/keys/{key_id}",
            self.delete_service_account_key,
            methods=["DELETE"],
            operation_id="delete_service_account_key",
            status_code=status.HTTP_200_OK,
            response_model=ServiceAccountKeyIdResponse,
            response_model_exclude_none=True,
        )

    # POST /service-accounts/
    @intercept_exceptions()
    @handle_service_account_exceptions()
    async def create_service_account(
        self,
        *,
        request: Request,
        #
        service_account_create_request: ServiceAccountCreateRequest,
    ) -> ServiceAccountResponse:
        """Create a service account of the project. Its role must be one the plan
        offers for a member invite; `owner` is refused with `400`."""

        await _require(request, Permission.EDIT_SERVICE_ACCOUNTS)
        service_account = await self.service.create(
            organization_id=UUID(str(request.state.organization_id)),
            user_id=UUID(str(request.state.user_id)),
            service_account_create=service_account_create_request.service_account,
            **_scope(request),
        )
        return ServiceAccountResponse(count=1, service_account=service_account)

    # POST /service-accounts/query
    @intercept_exceptions()
    @handle_service_account_exceptions()
    async def query_service_accounts(
        self,
        *,
        request: Request,
    ) -> ServiceAccountsResponse:
        """List the project's service accounts, newest first. Key prefixes come from
        `GET /service-accounts/{service_account_id}/keys/`."""

        await _require(request, Permission.VIEW_SERVICE_ACCOUNTS)
        service_accounts = await self.service.query(**_scope(request))
        return ServiceAccountsResponse(
            count=len(service_accounts), service_accounts=service_accounts
        )

    # GET /service-accounts/{service_account_id}
    @intercept_exceptions()
    @handle_service_account_exceptions()
    async def fetch_service_account(
        self,
        *,
        request: Request,
        #
        service_account_id: UUID,
    ) -> ServiceAccountResponse:
        await _require(request, Permission.VIEW_SERVICE_ACCOUNTS)
        service_account = await self.service.fetch(
            service_account_id=service_account_id, **_scope(request)
        )
        return ServiceAccountResponse(count=1, service_account=service_account)

    # PUT /service-accounts/{service_account_id}
    @intercept_exceptions()
    @handle_service_account_exceptions()
    async def edit_service_account(
        self,
        *,
        request: Request,
        #
        service_account_id: UUID,
        service_account_edit_request: ServiceAccountEditRequest,
    ) -> ServiceAccountResponse:
        """Rename the account or change its role. A role change applies at the
        account's next request."""

        await _require(request, Permission.EDIT_SERVICE_ACCOUNTS)
        service_account = await self.service.edit(
            organization_id=UUID(str(request.state.organization_id)),
            user_id=UUID(str(request.state.user_id)),
            service_account_id=service_account_id,
            service_account_edit=service_account_edit_request.service_account,
            **_scope(request),
        )
        return ServiceAccountResponse(count=1, service_account=service_account)

    # DELETE /service-accounts/{service_account_id}
    @finishes_before_cancel()
    @intercept_exceptions()
    @handle_service_account_exceptions()
    async def delete_service_account(
        self,
        *,
        request: Request,
        #
        service_account_id: UUID,
    ) -> ServiceAccountIdResponse:
        """Delete the account and its keys. Its keys and the work stored with the
        account as principal are refused from now on."""

        await _require(request, Permission.EDIT_SERVICE_ACCOUNTS)
        deleted_id = await self.service.delete(
            user_id=UUID(str(request.state.user_id)),
            service_account_id=service_account_id,
            **_scope(request),
        )
        return ServiceAccountIdResponse(count=1, service_account_id=deleted_id)

    # POST /service-accounts/{service_account_id}/keys/
    @intercept_exceptions()
    @handle_service_account_exceptions()
    async def create_service_account_key(
        self,
        *,
        request: Request,
        #
        service_account_id: UUID,
    ) -> ServiceAccountKeyCreateResponse:
        """Create a key that acts as the service account. `value` is the raw key,
        returned only here."""

        await _require(request, Permission.EDIT_SERVICE_ACCOUNTS)
        created = await self.service.create_key(
            service_account_id=service_account_id,
            **_scope(request),
        )
        return ServiceAccountKeyCreateResponse(
            count=1, api_key=created.api_key, value=created.value
        )

    # GET /service-accounts/{service_account_id}/keys/
    @intercept_exceptions()
    @handle_service_account_exceptions()
    async def list_service_account_keys(
        self,
        *,
        request: Request,
        #
        service_account_id: UUID,
    ) -> ServiceAccountKeysResponse:
        await _require(request, Permission.VIEW_SERVICE_ACCOUNTS)
        api_keys = await self.service.list_keys(
            service_account_id=service_account_id, **_scope(request)
        )
        return ServiceAccountKeysResponse(count=len(api_keys), api_keys=api_keys)

    # DELETE /service-accounts/{service_account_id}/keys/{key_id}
    @finishes_before_cancel()
    @intercept_exceptions()
    @handle_service_account_exceptions()
    async def delete_service_account_key(
        self,
        *,
        request: Request,
        #
        service_account_id: UUID,
        key_id: UUID,
    ) -> ServiceAccountKeyIdResponse:
        """Delete one key of the account. Work the account set up keeps running."""

        await _require(request, Permission.EDIT_SERVICE_ACCOUNTS)
        deleted_id = await self.service.delete_key(
            service_account_id=service_account_id,
            key_id=key_id,
            **_scope(request),
        )
        return ServiceAccountKeyIdResponse(count=1, api_key_id=deleted_id)
