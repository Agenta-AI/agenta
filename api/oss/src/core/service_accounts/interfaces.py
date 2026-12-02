from abc import ABC, abstractmethod
from typing import List, Optional
from uuid import UUID

from oss.src.core.service_accounts.dtos import (
    DeletedServiceAccount,
    ServiceAccount,
    ServiceAccountCreate,
    ServiceAccountEdit,
    ServiceAccountKey,
    ServiceAccountKeyCreated,
)


class ServiceAccountsDAOInterface(ABC):
    @abstractmethod
    async def create(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        service_account_create: ServiceAccountCreate,
    ) -> ServiceAccount: ...

    @abstractmethod
    async def fetch(
        self,
        *,
        project_id: UUID,
        service_account_id: UUID,
    ) -> Optional[ServiceAccount]: ...

    @abstractmethod
    async def query(self, *, project_id: UUID) -> List[ServiceAccount]: ...

    @abstractmethod
    async def edit(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        service_account_id: UUID,
        #
        service_account_edit: ServiceAccountEdit,
    ) -> Optional[ServiceAccount]: ...

    @abstractmethod
    async def delete(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        service_account_id: UUID,
    ) -> Optional[DeletedServiceAccount]:
        """Mark the account deleted and delete its keys, in one transaction."""

    @abstractmethod
    async def create_key(
        self,
        *,
        project_id: UUID,
        service_account_id: UUID,
    ) -> Optional[ServiceAccountKeyCreated]: ...

    @abstractmethod
    async def list_keys(
        self,
        *,
        project_id: UUID,
        service_account_id: UUID,
    ) -> List[ServiceAccountKey]: ...

    @abstractmethod
    async def delete_key(
        self,
        *,
        project_id: UUID,
        service_account_id: UUID,
        key_id: UUID,
    ) -> Optional[str]:
        """The deleted key's stored hash, or `None` when no such key exists."""

    @abstractmethod
    async def list_binding_ids(
        self,
        *,
        project_id: UUID,
        service_account_id: UUID,
    ) -> List[UUID]:
        """The channel bindings the account created (their principal records carry
        its role)."""
