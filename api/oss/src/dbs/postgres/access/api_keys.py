"""The one writer of `api_keys` rows (the legacy `APIKeyDB` model)."""

from datetime import datetime, timezone
from typing import Optional, Tuple
from uuid import UUID

from sqlalchemy import select

from oss.src.core.access.api_keys import new_api_key, new_api_key_prefix
from oss.src.models.db_models import APIKeyDB


async def insert_api_key(
    session,
    *,
    project_id: UUID,
    created_by_id: UUID,
    service_account_id: Optional[UUID] = None,
    expiration_date: Optional[datetime] = None,
) -> Tuple[APIKeyDB, str]:
    """A personal key when `service_account_id` is None, else a key of that service
    account. For a service key, `created_by_id` is the account id (an actor id): a pod
    of the previous release finds no user for it and refuses the key, instead of acting
    as the person who made it. Adds the row to `session`; the caller commits. Returns
    (row, raw key shown once)."""

    while True:
        prefix = new_api_key_prefix()
        taken = (
            await session.execute(select(APIKeyDB.id).filter_by(prefix=prefix))
        ).first()
        if taken is None:
            break
    hashed_key, value = new_api_key(prefix=prefix)
    row = APIKeyDB(
        prefix=prefix,
        hashed_key=hashed_key,
        project_id=project_id,
        created_by_id=created_by_id,
        service_account_id=service_account_id,
        is_personal=service_account_id is None,
        rate_limit=0,
        expiration_date=expiration_date,
        hidden=False,
        created_at=datetime.now(timezone.utc),
    )
    session.add(row)
    await session.flush()
    return row, value
