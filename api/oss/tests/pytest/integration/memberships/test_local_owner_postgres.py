"""Exercise first use in a private schema, even when the test API has users."""

import asyncio
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from oss.src.core.access import api_keys
from oss.src.core.access import service as access
from oss.src.core.access.api_keys import hashed_key_of_token
from oss.src.core.access.dtos import PrincipalKind, PrincipalRef
from oss.src.core.access.permissions.service import check_action_access
from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.rbac import NoRbacEntitlement
from oss.src.core.memberships import service as memberships
from oss.src.core.memberships.dtos import MembershipPolicy
from oss.src.dbs.postgres.access import dao as principals
from oss.src.dbs.postgres.memberships.dao import MembershipsDAO
from oss.src.middlewares import auth
from oss.src.services import api_key_service, commoners, db_manager
from oss.src.utils.env import env
from oss.tests.pytest.utils.cache import FakeCache
from oss.tests.pytest.utils.membership_seed import (
    create_user,
    execute,
    fetch_all,
    user_email,
)
from oss.tests.pytest.utils.sharing import AllowAllResourcePolicy
from sqlalchemy import event, text
from sqlalchemy.exc import IntegrityError
from starlette.requests import Request
from starlette.responses import Response

pytestmark = pytest.mark.integration


@pytest.fixture
async def installation(monkeypatch):
    engine = commoners.get_transactions_engine()
    transaction = engine.transaction
    schema = f"installation_{uuid4().hex}"
    tables = (
        "users",
        "organizations",
        "organization_members",
        "projects",
        "project_members",
        "api_keys",
    )
    async with transaction() as connection:
        await connection.execute(text(f"CREATE SCHEMA {schema}"))
        for table in tables:
            await connection.execute(
                text(f"CREATE TABLE {schema}.{table} (LIKE {table} INCLUDING ALL)")
            )

    # Authentication opens its own sessions on the same connection pool.
    def set_search_path(connection):
        connection.exec_driver_sql(f"SET LOCAL search_path TO {schema}")

    monkeypatch.setattr(commoners, "invalidate_access_caches", AsyncMock())
    sync_engine = engine._engine.sync_engine
    event.listen(sync_engine, "begin", set_search_path)
    try:
        yield transaction
    finally:
        event.remove(sync_engine, "begin", set_search_path)
        async with transaction() as connection:
            await connection.execute(text(f"DROP SCHEMA {schema} CASCADE"))


async def test_only_one_installer_receives_a_key(installation):
    results = await asyncio.gather(
        commoners.create_local_owner(),
        commoners.create_local_owner(),
        return_exceptions=True,
    )
    keys = [result for result in results if not isinstance(result, Exception)]
    assert len(keys) == 1
    assert any(isinstance(r, commoners.LocalInstallationNotEmptyError) for r in results)
    key = keys[0].get_secret_value()
    assert key not in repr(keys)
    async with installation() as connection:
        row = (
            await connection.execute(
                text("""
            SELECT u.id, u.uid, u.email, p.id AS project_id, k.hashed_key
            FROM users u
            JOIN organizations o ON o.owner_id = u.id
            JOIN organization_members m ON m.organization_id = o.id AND m.user_id = u.id
            JOIN projects p ON p.organization_id = o.id
            JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = u.id
            JOIN api_keys k ON k.project_id = p.id AND k.created_by_id = u.id
            WHERE m.role = 'owner' AND pm.role = 'owner' AND p.is_default AND k.is_personal
        """)
            )
        ).one()
        assert row.email == row.uid == f"local:{row.id}"
        assert "@" not in row.email
        assert row.hashed_key == hashed_key_of_token(key)
        commoners.invalidate_access_caches.assert_awaited_once_with(
            user_ids=[row.id], project_ids=[row.project_id]
        )
        await connection.execute(text("DELETE FROM api_keys"))

    with pytest.raises(commoners.LocalInstallationNotEmptyError):
        await commoners.create_local_owner()


async def test_failure_does_not_leave_partial_ownership(installation, monkeypatch):
    with monkeypatch.context() as patch:
        patch.setattr(
            commoners, "insert_api_key", AsyncMock(side_effect=RuntimeError("failed"))
        )
        with pytest.raises(RuntimeError, match="failed"):
            await commoners.create_local_owner()
    commoners.invalidate_access_caches.assert_not_awaited()
    await commoners.create_local_owner()


@pytest.fixture
def access_cache(monkeypatch):
    engine = commoners.get_transactions_engine()
    service = access.AccessService(
        memberships=memberships.MembershipsService(
            memberships_dao=MembershipsDAO(engine=engine),
            policy=MembershipPolicy.PROJECT_ROWS,
        ),
        principals=principals.PrincipalsDAO(engine=engine),
        rbac_entitlement=NoRbacEntitlement(),
        resource_policy=AllowAllResourcePolicy(),
    )
    monkeypatch.setattr(access, "_access_service", service)
    monkeypatch.setattr(env.agenta.api_key_refusal_limit, "enabled", False)
    return FakeCache().install(monkeypatch, auth, api_keys, principals, memberships)


async def test_local_key_access_after_membership_removal_and_revocation(
    installation, access_cache
):
    key = await commoners.create_local_owner()
    (owner,) = await fetch_all("""
        SELECT u.id AS user_id, p.id AS project_id, p.organization_id,
               k.id AS key_id, k.prefix
        FROM users u
        JOIN api_keys k ON k.created_by_id = u.id
        JOIN projects p ON p.id = k.project_id
    """)

    decisions = []

    async def run_session(request):
        envelope = auth.request_run_envelope(request)
        assert envelope.authority.principal == PrincipalRef(
            kind=PrincipalKind.HUMAN, id=owner.user_id
        )
        assert envelope.sender.user_id == owner.user_id
        assert envelope.authority.project_id == owner.project_id
        assert envelope.authority.organization_id == owner.organization_id
        assert envelope.context.origin_id == str(owner.key_id)
        allowed = await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.RUN_SESSIONS,
        )
        decisions.append(allowed)
        return Response(status_code=200 if allowed else 403)

    async def request_status():
        request = Request(
            {
                "type": "http",
                "method": "POST",
                "path": "/sessions/",
                "query_string": b"",
                "headers": [
                    (b"authorization", f"ApiKey {key.get_secret_value()}".encode())
                ],
                "client": ("127.0.0.1", 1234),
            }
        )
        response = await auth.auth_middleware(request, run_session)
        return response.status_code

    assert await request_status() == 200
    access_cache.store.clear()
    assert await request_status() == 200

    await execute(
        "DELETE FROM project_members WHERE project_id = :project_id AND user_id = :user_id",
        {"project_id": owner.project_id, "user_id": owner.user_id},
    )
    await memberships.invalidate_access_caches(
        user_ids=[owner.user_id], project_ids=[owner.project_id]
    )
    assert await request_status() == 403
    assert decisions == [True, True, False]

    assert access_cache.names(api_keys.API_KEY_STATE_NAMESPACE)
    await api_key_service.delete_api_key(
        user_id=str(owner.user_id), key_prefix=owner.prefix
    )
    assert access_cache.names(api_keys.API_KEY_STATE_NAMESPACE)
    assert await request_status() == 401
    access_cache.store.clear()
    assert await request_status() == 401
    assert len(decisions) == 3


async def test_local_owner_identifier_cannot_be_used_for_email_login(installation):
    await commoners.create_local_owner()
    (owner,) = await fetch_all("SELECT email FROM users")
    with pytest.raises(Exception, match="Please provide a valid email address"):
        await db_manager.get_user_with_email(owner.email)


@pytest.mark.parametrize("table", ["users", "organizations", "projects"])
async def test_setup_refuses_each_nonempty_table(installation, table):
    # LIKE does not copy foreign keys, so each table can be populated alone.
    if table == "users":
        await create_user()
    elif table == "organizations":
        await execute(
            "INSERT INTO organizations (id, owner_id, created_at, updated_at) "
            "VALUES (:id, :owner, now(), now())",
            {"id": uuid4(), "owner": uuid4()},
        )
    else:
        await execute(
            "INSERT INTO projects (id, organization_id, project_name, "
            "is_default, created_at, updated_at) "
            "VALUES (:id, :org, 'Existing', true, now(), now())",
            {"id": uuid4(), "org": uuid4()},
        )

    with pytest.raises(commoners.LocalInstallationNotEmptyError):
        await commoners.create_local_owner()
    assert not await fetch_all("SELECT id FROM api_keys")


async def test_create_organization_rolls_back_if_project_membership_fails(installation):
    user_id = await create_user()
    user = await db_manager.get_user_with_email(await user_email(user_id))
    await execute(
        "ALTER TABLE project_members ADD CONSTRAINT reject_membership CHECK (false)"
    )

    with pytest.raises(IntegrityError, match="reject_membership"):
        await commoners.create_organization(user=user, name="Existing user")

    for table in (
        "organizations",
        "organization_members",
        "projects",
        "project_members",
    ):
        assert not await fetch_all(f"SELECT 1 FROM {table}")
    commoners.invalidate_access_caches.assert_not_awaited()
