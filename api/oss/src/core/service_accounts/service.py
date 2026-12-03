"""Service accounts: named, non-human members of one project, with one role, and their
keys. A service key acts as its account (`PrincipalKind.SERVICE_ACCOUNT`).

The role must be one the plan offers for a member invite, never `owner`. Every write
clears the cached principal records after the commit, so a role change or a delete
applies at the account's next request.
"""

from typing import List
from uuid import UUID

from oss.src.core.access.dtos import PrincipalKind, PrincipalRef
from oss.src.core.access.service import AccessService, invalidate_deleted_api_keys
from oss.src.core.service_accounts.dtos import (
    ServiceAccount,
    ServiceAccountCreate,
    ServiceAccountEdit,
    ServiceAccountKey,
    ServiceAccountKeyCreated,
)
from oss.src.core.service_accounts.interfaces import ServiceAccountsDAOInterface
from oss.src.core.service_accounts.types import (
    ServiceAccountKeyNotFound,
    ServiceAccountNotFound,
)


class ServiceAccountsService:
    def __init__(
        self,
        *,
        service_accounts_dao: ServiceAccountsDAOInterface,
        access_service: AccessService,
    ):
        self.service_accounts_dao = service_accounts_dao
        self.access_service = access_service

    async def create(
        self,
        *,
        organization_id: UUID,
        project_id: UUID,
        user_id: UUID,
        #
        service_account_create: ServiceAccountCreate,
    ) -> ServiceAccount:
        await self.access_service.require_offered_role(
            organization_id=organization_id, role=service_account_create.role
        )
        return await self.service_accounts_dao.create(
            project_id=project_id,
            user_id=user_id,
            service_account_create=service_account_create,
        )

    async def fetch(
        self,
        *,
        project_id: UUID,
        service_account_id: UUID,
    ) -> ServiceAccount:
        service_account = await self.service_accounts_dao.fetch(
            project_id=project_id, service_account_id=service_account_id
        )
        if service_account is None:
            raise ServiceAccountNotFound()
        return service_account

    async def query(self, *, project_id: UUID) -> List[ServiceAccount]:
        return await self.service_accounts_dao.query(project_id=project_id)

    async def edit(
        self,
        *,
        organization_id: UUID,
        project_id: UUID,
        user_id: UUID,
        service_account_id: UUID,
        #
        service_account_edit: ServiceAccountEdit,
    ) -> ServiceAccount:
        """A full replace. The role is checked and the cached records are cleared on
        every edit: PUT always writes the role, and a role read before the write can
        be stale by then."""

        await self.access_service.require_offered_role(
            organization_id=organization_id, role=service_account_edit.role
        )
        service_account = await self.service_accounts_dao.edit(
            project_id=project_id,
            user_id=user_id,
            service_account_id=service_account_id,
            service_account_edit=service_account_edit,
        )
        if service_account is None:
            raise ServiceAccountNotFound()
        keys = await self.service_accounts_dao.list_keys(
            project_id=project_id, service_account_id=service_account_id
        )
        await self._invalidate(
            project_id=project_id,
            service_account_id=service_account_id,
            api_key_ids=[key.id for key in keys],
        )
        return service_account

    async def delete(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        service_account_id: UUID,
    ) -> UUID:
        deleted = await self.service_accounts_dao.delete(
            project_id=project_id,
            user_id=user_id,
            service_account_id=service_account_id,
        )
        if deleted is None:
            raise ServiceAccountNotFound()
        await invalidate_deleted_api_keys(
            keys=zip(deleted.api_key_ids, deleted.hashed_keys),
            source="service_accounts.delete",
        )
        await self._invalidate(
            project_id=project_id,
            service_account_id=service_account_id,
            api_key_ids=[],
        )
        return deleted.id

    async def create_key(
        self,
        *,
        project_id: UUID,
        service_account_id: UUID,
    ) -> ServiceAccountKeyCreated:
        created = await self.service_accounts_dao.create_key(
            project_id=project_id,
            service_account_id=service_account_id,
        )
        if created is None:
            raise ServiceAccountNotFound()
        return created

    async def list_keys(
        self,
        *,
        project_id: UUID,
        service_account_id: UUID,
    ) -> List[ServiceAccountKey]:
        await self.fetch(project_id=project_id, service_account_id=service_account_id)
        return await self.service_accounts_dao.list_keys(
            project_id=project_id, service_account_id=service_account_id
        )

    async def delete_key(
        self,
        *,
        project_id: UUID,
        service_account_id: UUID,
        key_id: UUID,
    ) -> UUID:
        hashed_key = await self.service_accounts_dao.delete_key(
            project_id=project_id,
            service_account_id=service_account_id,
            key_id=key_id,
        )
        if hashed_key is None:
            raise ServiceAccountKeyNotFound()
        await invalidate_deleted_api_keys(
            keys=[(key_id, hashed_key)], source="service_accounts.delete_key"
        )
        return key_id

    async def _invalidate(
        self,
        *,
        project_id: UUID,
        service_account_id: UUID,
        api_key_ids: List[UUID],
    ) -> None:
        # Stored `(api_key, K)` references of the account's keys and the channel
        # bindings it created carry its role too.
        binding_ids = await self.service_accounts_dao.list_binding_ids(
            project_id=project_id, service_account_id=service_account_id
        )
        await self.access_service.invalidate_principals(
            principals=[
                PrincipalRef(kind=PrincipalKind.SERVICE_ACCOUNT, id=service_account_id),
                *(
                    PrincipalRef(kind=PrincipalKind.API_KEY, id=key_id)
                    for key_id in api_key_ids
                ),
                *(
                    PrincipalRef(kind=PrincipalKind.INSTALLATION, id=binding_id)
                    for binding_id in binding_ids
                ),
            ]
        )
