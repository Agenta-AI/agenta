from __future__ import annotations

import uuid
from typing import List, Union
from datetime import datetime, timezone

from sqlalchemy.future import select
from sqlalchemy.exc import NoResultFound
from sqlalchemy.orm import joinedload

from oss.src.utils.logging import get_module_logger
from oss.src.models.db_models import APIKeyDB, UserDB
from oss.src.core.access.api_keys import (
    hashed_key_of_token,
    invalidate_api_key_states,
    new_api_key,
    new_api_key_prefix,
)
from oss.src.core.access.dtos import PrincipalKind, PrincipalRef
from oss.src.core.access.service import invalidate_principals_after_write
from oss.src.dbs.postgres.shared.engine import get_transactions_engine

log = get_module_logger(__name__)


async def _generate_unique_prefix():
    """A random 8-character prefix that no stored key uses."""

    engine = get_transactions_engine()

    async with engine.session() as session:
        while True:
            prefix = new_api_key_prefix()
            result = await session.execute(select(APIKeyDB).filter_by(prefix=prefix))
            existing_key = result.scalars().first()
            if not existing_key:
                return prefix


async def create_api_key(
    user_id: str, project_id: str, expiration_date=None, hidden=False
):
    """
    Creates a personal API key of a user in a project.

    Args:
        user_id (str): The ID of the user for whom the API key is being created.
        project_Id (str): The ID of the project.
        expiration_date (datetime, optional): The date and time when the API key will expire. Defaults to None.
        hidden: hidden api keys are not shown in the UI. No caller sets it.

    Returns:
        str: The raw API key with the prefix for user display.
    """

    prefix = await _generate_unique_prefix()
    prefix_hashed_api_key, raw_api_key_with_prefix = new_api_key(prefix=prefix)

    engine = get_transactions_engine()

    async with engine.session() as session:
        api_key = APIKeyDB(
            prefix=prefix,
            hashed_key=prefix_hashed_api_key,
            created_by_id=uuid.UUID(user_id),
            project_id=uuid.UUID(project_id),
            rate_limit=0,
            expiration_date=expiration_date if expiration_date else None,
            hidden=bool(hidden),
            created_at=datetime.now(timezone.utc),
        )

        session.add(api_key)
        await session.commit()

    # Return the raw API key (only once) for user display
    return raw_api_key_with_prefix


async def is_valid_api_key(key: str):
    """
    Checks if an API key is valid by verifying that it is not blacklisted and not expired.

    Args:
    - key: The API key to be checked.

    Returns:
    - The API Key object if the API key is valid, False otherwise.
    """

    engine = get_transactions_engine()

    async with engine.session() as session:
        # Check if the API key is valid (not blacklisted and not expired)
        result = await session.execute(
            select(APIKeyDB)
            .options(joinedload(APIKeyDB.user).load_only(UserDB.id, UserDB.email))
            .filter_by(hashed_key=key)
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
    Lists all API keys associated with a user.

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
        KeyError: If the API key does not exist or does not belong to the user.
    """

    engine = get_transactions_engine()

    async with engine.session() as session:
        result = await session.execute(
            select(APIKeyDB).filter_by(
                created_by_id=uuid.UUID(user_id),
                prefix=key_prefix,
                service_account_id=None,
            )
        )
        existing_key = result.scalars().first()
        if not existing_key:
            raise NoResultFound("API key not found or does not belong to the user.")

        key_id = existing_key.id
        hashed_key = existing_key.hashed_key
        await session.delete(existing_key)
        await session.commit()

    await invalidate_api_key_states(hashed_keys=[hashed_key])

    # The key's cached principal record would let `decide` allow it for up to
    # AGENTA_CACHE_TTL; clear it after the commit.
    await invalidate_principals_after_write(
        principals=[PrincipalRef(kind=PrincipalKind.API_KEY, id=key_id)],
        source="api_key_service.delete_api_key",
    )


def principal_of_api_key(api_key: APIKeyDB) -> PrincipalRef:
    """The principal a key acts as: its service account, else its creator."""

    if api_key.service_account_id is not None:
        return PrincipalRef(
            kind=PrincipalKind.SERVICE_ACCOUNT, id=api_key.service_account_id
        )
    return PrincipalRef(kind=PrincipalKind.HUMAN, id=api_key.created_by_id)
