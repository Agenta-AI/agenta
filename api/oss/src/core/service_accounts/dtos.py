from datetime import datetime
from typing import Optional
from uuid import UUID

from pydantic import BaseModel, Field


class ServiceAccount(BaseModel):
    """A non-human member of one project, with one role. Its id is also its principal
    id (`PrincipalKind.SERVICE_ACCOUNT`)."""

    id: UUID
    name: str
    description: Optional[str] = None
    role: str
    # Number of live keys; display only.
    key_count: int = 0

    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    created_by_id: Optional[UUID] = None
    updated_by_id: Optional[UUID] = None


class ServiceAccountCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    description: Optional[str] = Field(default=None, max_length=1024)
    role: str = Field(min_length=1)


class ServiceAccountEdit(BaseModel):
    """The whole editable state (PUT): a missing description clears it."""

    name: str = Field(min_length=1, max_length=255)
    description: Optional[str] = Field(default=None, max_length=1024)
    role: str = Field(min_length=1)


class ServiceAccountKey(BaseModel):
    """A key of a service account, without its secret."""

    id: UUID
    prefix: str
    created_at: Optional[datetime] = None
    expires_at: Optional[datetime] = None
    created_by_id: Optional[UUID] = None


class ServiceAccountKeyCreated(BaseModel):
    api_key: ServiceAccountKey
    # The raw key, returned once.
    value: str


class DeletedServiceAccount(BaseModel):
    """What a delete removed, for the cache invalidation after the commit."""

    id: UUID
    # Aligned lists: the id and the stored hash of each deleted key.
    api_key_ids: list[UUID] = []
    hashed_keys: list[Optional[str]] = []
