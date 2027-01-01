import asyncio
from typing import Optional
from uuid import UUID

import uuid_utils.compat as uuid
from pydantic import SecretStr
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from oss.src.core.auth.helper import is_auth_info_blocked, parse_auth_info
from oss.src.core.memberships.service import invalidate_access_caches
from oss.src.core.organizations.exceptions import (
    OrganizationCreationNotAllowedError,
    OrganizationLimitReachedError,
)
from oss.src.core.telemetry.service import schedule_install_ping
from oss.src.dbs.postgres.access.api_keys import insert_api_key
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.src.models.db_models import (
    OrganizationDB,
    OrganizationMemberDB,
    ProjectDB,
    ProjectMemberDB,
    UserDB,
)
from oss.src.services import db_manager
from oss.src.services.user_service import create_new_user, delete_user
from oss.src.utils.env import env
from oss.src.utils.locking import acquire_lock, release_lock
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)


def can_create_organization(email: str) -> bool:
    """Check if a user is allowed to create organizations.

    When AGENTA_ACCESS_ALLOWED_OWNER_EMAILS is set, only listed emails can create orgs.
    When not set (None), anyone can create orgs (default behavior).
    """

    allowlist = env.agenta.access.allowed_owner_emails

    if allowlist is None:
        return True

    return email.strip().lower() in allowlist


async def _insert_organization(
    session: AsyncSession,
    *,
    user: UserDB,
    name: str | None,
    description: str | None = None,
) -> tuple[OrganizationDB, ProjectDB]:
    """Insert a new organization and its first owner in the caller's transaction."""
    organization_db = OrganizationDB(
        name=name,
        description=description,
        flags={
            "is_demo": False,
            "allow_email": env.auth.email_enabled,
            "allow_social": env.auth.oidc_enabled,
            "allow_sso": False,
            "allow_root": False,
            "domains_only": False,
            "auto_join": False,
        },
        owner_id=user.id,
        created_by_id=user.id,
    )
    session.add(organization_db)
    await session.flush()

    organization_member = OrganizationMemberDB(
        user_id=user.id,
        organization_id=organization_db.id,
        role="owner",
    )
    session.add(organization_member)
    await session.flush()

    await session.execute(
        text(db_manager._PROJECT_DEFAULT_LOCK_SQL),
        {"organization_id": str(organization_db.id)},
    )
    project_db = ProjectDB(
        project_name="Default",
        is_default=True,
        organization_id=organization_db.id,
    )
    session.add(project_db)
    await session.flush()

    project_member = ProjectMemberDB(
        user_id=user.id,
        project_id=project_db.id,
        role="owner",
    )
    session.add(project_member)
    await session.flush()

    return organization_db, project_db


class LocalInstallationNotEmptyError(Exception):
    """Setup cannot issue a credential for an existing installation."""


async def create_local_owner() -> SecretStr:
    """Trusted installer only, before serving traffic on an isolated local database.

    Save the personal key securely. Subsequent requests authenticate with that
    key. Repeating setup cannot recover a lost key or reverse a revocation.
    """
    async with (
        get_transactions_engine().transaction() as connection,
        AsyncSession(bind=connection, expire_on_commit=False) as session,
    ):
        await session.execute(
            text(
                "LOCK TABLE users, organizations, projects IN SHARE ROW EXCLUSIVE MODE"
            )
        )
        for model in (UserDB, OrganizationDB, ProjectDB):
            if await session.scalar(select(model.id).limit(1)) is not None:
                log.warning(
                    "[scopes] local owner setup refused",
                    reason="installation_not_empty",
                )
                raise LocalInstallationNotEmptyError()
        user_id = uuid.uuid7()
        # SuperTokens resolves users by email. This cannot be a login address.
        identifier = f"local:{user_id}"
        user = UserDB(id=user_id, uid=identifier, email=identifier)
        session.add(user)
        await session.flush()
        organization, project = await _insert_organization(
            session, user=user, name=None
        )
        _, key = await insert_api_key(
            session, project_id=project.id, created_by_id=user_id
        )
    log.info(
        "[scopes] local owner created",
        user_id=user_id,
        organization_id=organization.id,
        project_id=project.id,
        role="owner",
    )
    await invalidate_access_caches(user_ids=[user_id], project_ids=[project.id])
    return SecretStr(key)


async def create_organization(
    *,
    user: UserDB,
    name: str | None = None,
    description: str | None = None,
) -> OrganizationDB:
    """Create an organization with its owner membership, default project (no
    workspace: workspace removal step 2), and seeded defaults.

    This is the shared creation core: OSS uses it directly; EE wraps it with
    subscription/entitlement setup.
    """

    async with get_transactions_engine().session() as session:
        organization_db, project_db = await _insert_organization(
            session, user=user, name=name, description=description
        )

    log.info(
        "[scopes] organization created",
        user_id=user.id,
        organization_id=organization_db.id,
        project_id=project_db.id,
        role="owner",
    )
    await invalidate_access_caches(user_ids=[user.id], project_ids=[project_db.id])
    await db_manager.add_default_simple_testsets(
        project_id=str(project_db.id),
        user_id=str(user.id),
    )

    from oss.src.core.environments.defaults import create_default_environments
    from oss.src.core.evaluators.defaults import create_default_evaluators

    await create_default_evaluators(
        project_id=project_db.id,
        user_id=user.id,
    )
    await create_default_environments(
        project_id=project_db.id,
        user_id=user.id,
    )

    return organization_db


async def create_organization_for_signup(
    user_id: UUID,
    organization_email: str,
    organization_name: Optional[str] = None,
    organization_description: Optional[str] = None,
) -> OrganizationDB:
    """Create an organization for a newly signed-up user.

    EE provisions the signup subscription + seeds the user gauge.
    """

    user = await db_manager.get_user(str(user_id))
    if not user:
        raise ValueError(f"User {user_id} not found")

    organization = await create_organization(
        user=user,
        name=organization_name,
        description=organization_description,
    )

    log.info("[scopes] Organization [%s] created", organization.id)

    from ee.src.core.organizations.service import (  # noqa: PLC0415
        provision_signup_subscription,
    )

    await provision_signup_subscription(
        organization,
        organization_email=organization_email,
    )

    schedule_install_ping()

    return organization


async def create_organization_for_user(
    user_id: UUID,
    organization_name: Optional[str] = None,
    organization_description: Optional[str] = None,
) -> OrganizationDB:
    """Create an organization for an existing user (POST /organizations/).

    EE starts the default plan + seeds the user gauge.
    """

    user = await db_manager.get_user(str(user_id))
    if not user:
        raise ValueError(f"User {user_id} not found")

    if not can_create_organization(user.email):
        raise OrganizationCreationNotAllowedError(email=user.email)

    # A session issued before its domain was blocked still reaches this endpoint.
    auth_info = parse_auth_info(user.email)
    if auth_info is not None and await is_auth_info_blocked(auth_info):
        raise OrganizationCreationNotAllowedError(email=user.email)

    max_owned = env.agenta.access.max_owned_organizations
    if (
        max_owned is not None
        and await db_manager.count_organizations_by_owner(str(user.id)) >= max_owned
    ):
        raise OrganizationLimitReachedError(email=user.email, limit=max_owned)

    from ee.src.core.access.entitlements.service import (  # noqa: PLC0415
        check_instance_organization_limit,
    )

    await check_instance_organization_limit()

    organization = await create_organization(
        user=user,
        name=organization_name,
        description=organization_description,
    )

    log.info("[scopes] Organization [%s] created", organization.id)

    from ee.src.core.organizations.service import (  # noqa: PLC0415
        provision_user_subscription,
    )

    await provision_user_subscription(organization, organization_email=user.email)

    schedule_install_ping()

    return organization


async def _instance_has_room_for_an_organization(user_id) -> bool:
    """False when the instance is at its organization limit; sign-up then skips the
    personal organization instead of failing (a raise below deletes the new user)."""
    from ee.src.core.access.entitlements.service import (  # noqa: PLC0415
        check_instance_organization_limit,
    )
    from ee.src.core.access.entitlements.types import (  # noqa: PLC0415
        InstanceOrganizationLimitReachedError,
    )

    try:
        await check_instance_organization_limit()
    except InstanceOrganizationLimitReachedError:
        log.info(
            "[scopes] Instance at its organization limit, skipping org creation for user [%s]",
            user_id,
        )
        return False
    return True


class AccountAlreadyExistsError(Exception):
    """Raised when a sign-up needs a new account but one already exists."""


_LOCK_WAIT_ATTEMPTS = 20
_LOCK_WAIT_SECONDS = 0.25


def _created_for_login(user: Optional[UserDB], uid: str) -> bool:
    return user is not None and str(user.uid) == str(uid)


async def create_accounts(
    payload: dict,
    organization_name: Optional[str] = None,
    *,
    allow_existing: bool = True,
    email_verified: bool = False,
    create_personal_organization: bool = True,
) -> UserDB:
    """Create a user account and, when allowed, a personal organization.

    With `allow_existing=False`, an existing user for the email raises
    AccountAlreadyExistsError, unless that user was created for this same
    SuperTokens login (`uid`), for example by a parallel request of the same
    sign-in. The check runs under the account-creation lock, so a user created
    by a concurrent sign-up is refused too.

    Subscription-backed org creation and the Loops marketing contact come from
    the `ee` code, called inside the org-creation flow and below.
    """

    user_dict = {
        "uid": payload["uid"],
        "email": payload["email"],
        "username": payload["email"].split("@")[0],
    }

    email = user_dict["email"]

    lock_owner = await acquire_lock(
        namespace="account-creation",
        key=email,
    )

    if not lock_owner:
        log.info("[scopes] account creation lock already taken")
        user = await db_manager.get_user_with_email(email=email)
        if allow_existing:
            return user
        # Another request is creating an account for this email. Wait for its
        # row, so a parallel request of the same sign-in reuses it, or for the
        # lock, when that request ended without a row. If neither happens in
        # time (or the lock store is down), refuse: an account this request
        # cannot check must never be reused.
        for _ in range(_LOCK_WAIT_ATTEMPTS):
            if user is not None:
                break
            await asyncio.sleep(_LOCK_WAIT_SECONDS)
            lock_owner = await acquire_lock(namespace="account-creation", key=email)
            if lock_owner:
                break
            user = await db_manager.get_user_with_email(email=email)
        if not lock_owner:
            if not _created_for_login(user, payload["uid"]):
                raise AccountAlreadyExistsError(
                    "An account already exists for this email."
                )
            return user

    log.info("[scopes] account creation lock acquired")

    try:
        user = await db_manager.get_user_with_email(email=email)
        user_is_new = user is None

        if (
            not user_is_new
            and not allow_existing
            and not _created_for_login(user, payload["uid"])
        ):
            raise AccountAlreadyExistsError("An account already exists for this email.")

        if user is None:
            user = await create_new_user(user_dict)
            # create_new_user returns the row of a parallel insert for the same
            # email. Treat only a row of this login as new, and refuse another.
            if not _created_for_login(user, payload["uid"]):
                user_is_new = False
                if not allow_existing:
                    raise AccountAlreadyExistsError(
                        "An account already exists for this email."
                    )
            log.info("[scopes] User [%s] created", user.id)

        user_organizations = await db_manager.get_user_organizations(str(user.id))
        user_has_organization = len(user_organizations) > 0

        if user_is_new and not user_has_organization:
            # If setup fails, delete the user to avoid orphaned records.
            try:
                if not create_personal_organization:
                    log.info(
                        "[scopes] Personal organization not created for user [%s]",
                        user.id,
                    )
                elif can_create_organization(email):
                    if await _instance_has_room_for_an_organization(user.id):
                        resolved_org_name = organization_name or user_dict["username"]
                        await create_organization_for_signup(
                            user_id=UUID(str(user.id)),
                            organization_email=email,
                            organization_name=resolved_org_name,
                            organization_description="Default Organization",
                        )
                else:
                    log.info(
                        "[scopes] User [%s] not in org creation allowlist, skipping org creation",
                        user.id,
                    )
            except Exception:
                log.error(
                    "[scopes] setup failed for user [%s], deleting user",
                    user.id,
                    exc_info=True,
                )
                try:
                    await delete_user(str(user.id))
                except Exception as delete_error:
                    log.error(
                        "[scopes] failed to delete user [%s]: %s",
                        user.id,
                        str(delete_error),
                    )
                raise
        elif user_has_organization:
            log.info(
                "[scopes] User [%s] already has organization, skipping setup",
                user.id,
            )

        log.info("[scopes] User [%s] authenticated", user.id)

        if email_verified:
            from oss.src.core.auth.service import AuthService

            try:
                await AuthService().enforce_domain_policies(
                    email=email,
                    user_id=user.id,
                )
            except Exception:
                log.error(
                    "Error enforcing domain policies after signup",
                    exc_info=True,
                )

        try:
            # Adds the contact to Loops for marketing emails.
            from oss.src.utils import emailing  # noqa: PLC0415

            await emailing.add_contact(email)
        except Exception:
            # A Loops failure must never fail sign-up.
            log.warn("error adding contact to loops", exc_info=True)

        return user

    finally:
        released = await release_lock(
            namespace="account-creation",
            key=email,
            owner=lock_owner,
        )
        if released:
            log.info("[scopes] account creation lock released")
        else:
            log.warn("[scopes] account creation lock already expired")
