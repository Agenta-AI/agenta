from sqlalchemy.future import select
from sqlalchemy.exc import NoResultFound, IntegrityError
from supertokens_python.recipe.emailpassword.asyncio import create_reset_password_link

from typing import Optional

from oss.src.utils.env import env
from oss.src.core.auth.helper import email_log_ref, is_sso_required_email
from oss.src.models.db_models import UserDB
from oss.src.utils.logging import get_module_logger
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.src.models.api.user_models import UserUpdate
from oss.src.services import db_manager
from oss.src.utils import emailing
from oss.src.core.access.service import (
    invalidate_user_after_delete,
    read_user_principals_before_delete,
)

log = get_module_logger(__name__)


async def check_user_exists(email: str) -> bool:
    """
    Check if a user with the given email already exists.

    Args:
        email (str): The email to check.

    Returns:
        bool: True if user exists, False otherwise.
    """
    user = await db_manager.get_user_with_email(email)
    return user is not None


async def delete_user(user_id: str) -> None:
    """
    Delete a user by their ID.

    Args:
        user_id (str): The ID of the user to delete.

    Raises:
        NoResultFound: If user with the given ID is not found.
    """
    engine = get_transactions_engine()

    async with engine.session() as session:
        result = await session.execute(select(UserDB).filter_by(id=user_id))
        user = result.scalars().first()

        if not user:
            raise NoResultFound(f"User with id {user_id} not found.")

        # Read before the delete: the user's keys, bindings and projects, whose cached
        # principals and memberships are cleared after the commit.
        principals_snapshot = await read_user_principals_before_delete(user_id=user.id)

        await session.delete(user)
        await session.commit()

    await invalidate_user_after_delete(snapshot=principals_snapshot)


async def create_new_user(payload: dict) -> UserDB:
    """
    Create a new user or return existing user if already exists (idempotent).

    This function is safe to call multiple times in parallel with the same email.
    It implements check-before-create with error fallback to handle race conditions.

    Args:
        payload (dict): The payload data to create the user (must include 'email').

    Returns:
        UserDB: The created or existing user object.
    """

    # Check if user already exists (happy path optimization)
    existing_user = await db_manager.get_user_with_email(payload["email"])
    if existing_user:
        return existing_user

    # Attempt to create new user
    try:
        engine = get_transactions_engine()

        async with engine.session() as session:
            user = UserDB(**payload)

            session.add(user)

            await session.commit()

            await session.refresh(user)

            log.info(
                "[scopes] user created",
                user_id=user.id,
            )

            return user

    except IntegrityError:
        # Race condition: another request created user between check and create
        # Fetch and return the existing user
        existing_user = await db_manager.get_user_with_email(payload["email"])
        if existing_user:
            return existing_user
        else:
            # Should never happen, but re-raise if user still doesn't exist
            raise


async def update_user(user_uid: str, payload: UserUpdate) -> UserDB:
    """
    This function updates the user.

    Args:
        user_uid (str): The supertokens session id of the user
        payload (UserUpdate): The payload to update the user information with

    Returns:
        UserDB: The updated user object

    Raises:
        NoResultFound: User with session id xxxx not found.
    """

    engine = get_transactions_engine()

    async with engine.session() as session:
        result = await session.execute(select(UserDB).filter_by(uid=user_uid))
        user = result.scalars().first()

        if not user:
            raise NoResultFound(f"User with session id {user_uid} not found.")

        for key, value in payload.dict(exclude_unset=True).items():
            if hasattr(user, key):
                setattr(user, key, value)

        await session.commit()
        await session.refresh(user)

        return user


class PasswordResetNotAllowedError(Exception):
    """The user's e-mail domain must sign in with SSO, so the user has no password."""


async def generate_user_password_reset_link(
    user_id: str,
    admin_user_id: str,
    project_id: Optional[str] = None,
    organization_id: Optional[str] = None,
    client_ip: Optional[str] = None,
):
    """
    This function generates a password reset link for a user.

    Args:
        user_id (str): The id of the user for whom the password reset link needs to be generated.
        admin_user_id (str): The id of the admin user who requested the password reset link.
        project_id, organization_id, client_ip: Where the request came from, for the log
            line of a refusal.

    Returns:
        str: The password reset link if successful, otherwise None.

    Raises:
        PasswordResetNotAllowedError: The user's e-mail domain must sign in with SSO.
    """

    user = await db_manager.get_user_with_id(user_id=user_id)
    if is_sso_required_email(user.email):
        log.info(
            "[AUTH] Password reset link refused, the domain requires SSO",
            actor_user_id=str(admin_user_id),
            target_user_id=str(user_id),
            project_id=project_id,
            organization_id=organization_id,
            client_ip=client_ip,
            email_ref=email_log_ref(user.email),
        )
        raise PasswordResetNotAllowedError()

    admin_user = await db_manager.get_user_with_id(user_id=admin_user_id)

    password_reset_link = await create_reset_password_link(
        tenant_id="public",
        user_id=str(user.uid),
        email=user.email,
    )

    if not (env.smtp.enabled or env.sendgrid.enabled):
        return password_reset_link

    await emailing.send_email(
        to_email=user.email,
        subject=f"{admin_user.username} requested a password reset for you in their workspace",
        username=admin_user.username,
        action="requested a password reset for you in their workspace",
        workspace="",
        call_to_action=f"""<p>Click the link below to reset your password:</p><br><a href="{password_reset_link}">Reset Password</a>""",
    )
