"""The one writer of `api_keys` rows (the legacy `APIKeyDB` model)."""

from datetime import datetime, timezone
from typing import List, Optional, Sequence, Tuple
from uuid import UUID

from sqlalchemy import delete, or_, select

from oss.src.core.access.api_keys import new_api_key, new_api_key_prefix
from oss.src.models.db_models import APIKeyDB, OrganizationDB, ProjectDB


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


async def delete_api_keys_of_user(
    session, *, user_id: UUID
) -> List[Tuple[UUID, Optional[str]]]:
    """Every key that acts as the user, in every project: their personal keys and their
    legacy keys. Not the service keys they made, which act as a service account. The
    caller commits. Returns (key id, stored hash) of each deleted key."""

    result = await session.execute(
        delete(APIKeyDB)
        .where(
            APIKeyDB.created_by_id == user_id,
            APIKeyDB.service_account_id.is_(None),
        )
        .returning(APIKeyDB.id, APIKeyDB.hashed_key)
    )
    return [(row.id, row.hashed_key) for row in result]


async def delete_api_keys_of_organization(
    session, *, organization_id: UUID
) -> List[Tuple[UUID, Optional[str]]]:
    """Every key of every project of the organization: personal, legacy and service
    keys. The service accounts stay. The caller commits. Returns (key id, stored hash)
    of each deleted key."""

    projects = select(ProjectDB.id).where(ProjectDB.organization_id == organization_id)
    result = await session.execute(
        delete(APIKeyDB)
        .where(APIKeyDB.project_id.in_(projects))
        .returning(APIKeyDB.id, APIKeyDB.hashed_key)
    )
    return [(row.id, row.hashed_key) for row in result]


async def delete_api_keys_of_scopes(
    session,
    *,
    organization_ids: Sequence[UUID] = (),
    project_ids: Sequence[UUID] = (),
) -> List[str]:
    """Before a cascade delete of these organizations and projects: lock their rows, so
    no key or project is added to them until the commit, then delete every key of their
    projects. The caller deletes the scopes and commits with `commit_key_delete`.
    Returns the stored hash of each deleted key."""

    if organization_ids:
        await session.execute(
            select(OrganizationDB.id)
            .where(OrganizationDB.id.in_(organization_ids))
            .with_for_update()
        )
    scope = []
    if organization_ids:
        scope.append(ProjectDB.organization_id.in_(organization_ids))
    if project_ids:
        scope.append(ProjectDB.id.in_(project_ids))
    if not scope:
        return []
    projects = (
        (
            await session.execute(
                select(ProjectDB.id).where(or_(*scope)).with_for_update()
            )
        )
        .scalars()
        .all()
    )
    if not projects:
        return []
    result = await session.execute(
        delete(APIKeyDB)
        .where(APIKeyDB.project_id.in_(projects))
        .returning(APIKeyDB.hashed_key)
    )
    return [hashed_key for hashed_key in result.scalars() if hashed_key]
