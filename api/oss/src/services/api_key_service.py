from __future__ import annotations

import uuid
from typing import List, Union
from datetime import datetime, timezone

from sqlalchemy.future import select
from sqlalchemy.exc import NoResultFound
from sqlalchemy.orm import joinedload

from oss.src.utils.logging import get_module_logger
from oss.src.models.db_models import APIKeyDB, UserDB
from oss.src.core.access.api_keys import commit_key_delete, hashed_key_of_token
from oss.src.core.access.service import (
    invalidate_deleted_api_keys,
    invalidate_principals_after_write,
)
from oss.src.dbs.postgres.access.api_keys import (
    delete_api_keys_of_organization,
    delete_api_keys_of_user,
    insert_api_key,
)
from oss.src.core.access.dtos import PrincipalKind, PrincipalRef
from oss.src.dbs.postgres.shared.engine import get_transactions_engine

log = get_module_logger(__name__)


async def create_api_key(user_id: str, project_id: str, expiration_date=None):
    """
    Creates a personal API key of a user in a project. It acts as the user.

    Args:
        user_id (str): The ID of the user for whom the API key is being created.
        project_Id (str): The ID of the project.
        expiration_date (datetime, optional): The date and time when the API key will expire. Defaults to None.

    Returns:
        str: The raw API key with the prefix for user display.
    """

    engine = get_transactions_engine()

    async with engine.session() as session:
        _, raw_api_key_with_prefix = await insert_api_key(
            session,
            project_id=uuid.UUID(project_id),
            created_by_id=uuid.UUID(user_id),
            expiration_date=expiration_date,
        )
        await session.commit()

    # Return the raw API key (only once) for user display
    return raw_api_key_with_prefix


async def is_valid_api_key(key: str):
    """
    Checks if an API key is valid: it exists, it is not marked deleted, and it is not
    expired.

    Args:
    - key: The API key to be checked.

    Returns:
    - The API Key object if the API key is valid, False otherwise.
    """

    engine = get_transactions_engine()

    async with engine.session() as session:
        result = await session.execute(
            select(APIKeyDB)
            .options(joinedload(APIKeyDB.user).load_only(UserDB.id, UserDB.email))
            .filter_by(hashed_key=key, deleted_at=None)
        )

        api_key = result.scalars().first()
        if not api_key:
            return False

        if (
            api_key.expiration_date is not None
            and api_key.expiration_date < datetime.now(timezone.utc)
        ):
            return False

        return api_key


async def use_api_key(key: str) -> Union[APIKeyDB, bool]:
    """
    Validates and checks the rate limit of an API key.

    Args:
        key (str): The API key to be used and validated.

    Returns:
        [APIKeyDB, bool]: The API key object if the API key is valid, False if the API key is invalid.

    Raises:
        HTTPException: If there is an error using the API key.

    Example Usage:
    ```python
        # Initialize the APIKeyManager class object
        api_key_manager = APIKeyManager()

        # Call the use_api_key method
        result = await api_key_manager.use_api_key(api_key)

        # Check the result
        if result:
            # API key is valid
            pass
        else:
            # API key is invalid
            pass
    ```
    """

    prefixed_hashed_api_key = hashed_key_of_token(key)
    if prefixed_hashed_api_key is None:
        return False

    # Use the API key and check rate limiting
    api_key = await is_valid_api_key(key=prefixed_hashed_api_key)

    return False if not api_key else api_key


async def list_api_keys(user_id: str, project_id: str) -> List[APIKeyDB]:
    """
    Lists the personal keys of a user in a project, and their legacy keys (made before
    service accounts, or by an old pod during the rollout), so the creator can still
    see and revoke those. Never service keys.

    Args:
        user_id (str): The ID of the user.
        project_id (str): The ID of the project.

    Returns:
        List[APIKeyDB]: A list of APIKeyDB objects associated with the user, sorted by most recently created first.
    """

    engine = get_transactions_engine()

    async with engine.session() as session:
        result = await session.execute(
            select(APIKeyDB)
            .filter_by(
                created_by_id=uuid.UUID(user_id),
                project_id=uuid.UUID(project_id),
                hidden=False,
                service_account_id=None,
            )
            .order_by(APIKeyDB.created_at.desc())
        )
        api_keys = result.scalars().all()
        return api_keys


async def delete_api_key(user_id: str, key_prefix: str):
    """
    Deletes an API key associated with a user.

    Args:
        user_id (str): The ID of the user.
        key (str): The API key to be deleted.

    Raises:
        NoResultFound: If the API key does not exist or does not belong to the user.
        ApiKeyStatesUnavailable: If the cached key state could not be updated; the key
            is not deleted.
    """

    engine = get_transactions_engine()

    async with engine.session() as session:
        result = await session.execute(
            select(APIKeyDB)
            .filter_by(
                created_by_id=uuid.UUID(user_id),
                prefix=key_prefix,
                service_account_id=None,
            )
            # A second delete of the same key waits here and then finds no key, so it
            # never replaces the refusal of the first.
            .with_for_update()
        )
        existing_key = result.scalars().first()
        if not existing_key:
            raise NoResultFound("API key not found or does not belong to the user.")

        deleted = (existing_key.id, existing_key.hashed_key)
        await session.delete(existing_key)
        await commit_key_delete(session, hashed_keys=[existing_key.hashed_key])

    await invalidate_deleted_api_keys(
        keys=[deleted], source="api_key_service.delete_api_key"
    )


async def _revoke(delete, *, source: str, **scope) -> int:
    """Delete the keys, with a refusal in the cached state of each before the commit
    (`commit_key_delete`)."""

    engine = get_transactions_engine()

    async with engine.session() as session:
        deleted = await delete(session, **scope)
        await commit_key_delete(session, hashed_keys=[hashed for _, hashed in deleted])

    await invalidate_principals_after_write(
        principals=[
            PrincipalRef(kind=PrincipalKind.API_KEY, id=key_id) for key_id, _ in deleted
        ],
        source=source,
    )
    return len(deleted)


async def revoke_api_keys_of_user(user_id: str) -> int:
    """Delete every key that acts as the user, in every project (personal and legacy
    keys). Returns how many keys were deleted."""

    return await _revoke(
        delete_api_keys_of_user,
        source="api_key_service.revoke_api_keys_of_user",
        user_id=uuid.UUID(user_id),
    )


async def revoke_api_keys_of_organization(organization_id: str) -> int:
    """Delete every key of every project of the organization (personal, legacy and
    service keys). Returns how many keys were deleted."""

    return await _revoke(
        delete_api_keys_of_organization,
        source="api_key_service.revoke_api_keys_of_organization",
        organization_id=uuid.UUID(organization_id),
    )


def principal_of_api_key(api_key: APIKeyDB) -> PrincipalRef:
    """The principal a key acts as: its service account, its user (a personal key), or
    the key itself (a legacy key, made before this release or by an old pod during the
    rollout: it acts as its creator, with no private reads and no ownership)."""

    if api_key.service_account_id is not None:
        return PrincipalRef(
            kind=PrincipalKind.SERVICE_ACCOUNT, id=api_key.service_account_id
        )
    if api_key.is_personal:
        return PrincipalRef(kind=PrincipalKind.HUMAN, id=api_key.created_by_id)
    return PrincipalRef(kind=PrincipalKind.API_KEY, id=api_key.id)
