from typing import List, Optional
from uuid import UUID

from pydantic import BaseModel

from oss.src.core.service_accounts.dtos import (
    ServiceAccount,
    ServiceAccountCreate,
    ServiceAccountEdit,
    ServiceAccountKey,
)


class ServiceAccountCreateRequest(BaseModel):
    service_account: ServiceAccountCreate


class ServiceAccountEditRequest(BaseModel):
    service_account: ServiceAccountEdit


class ServiceAccountResponse(BaseModel):
    count: int = 0
    service_account: Optional[ServiceAccount] = None


class ServiceAccountsResponse(BaseModel):
    count: int = 0
    service_accounts: List[ServiceAccount] = []


class ServiceAccountIdResponse(BaseModel):
    count: int = 0
    service_account_id: Optional[UUID] = None


class ServiceAccountKeyCreateResponse(BaseModel):
    count: int = 0
    api_key: Optional[ServiceAccountKey] = None
    # The raw key, returned once. Store it now: it cannot be read again.
    value: Optional[str] = None


class ServiceAccountKeysResponse(BaseModel):
    count: int = 0
    api_keys: List[ServiceAccountKey] = []


class ServiceAccountKeyIdResponse(BaseModel):
    count: int = 0
    api_key_id: Optional[UUID] = None
