"""Exercise first use in a private schema, even when the test API has users."""

import asyncio
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from sqlalchemy import text

from oss.src.core.access.api_keys import hashed_key_of_token
from oss.src.services import commoners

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

    @asynccontextmanager
    async def isolated_transaction():
        async with transaction() as connection:
            await connection.execute(text(f"SET LOCAL search_path TO {schema}"))
            yield connection

    monkeypatch.setattr(engine, "transaction", isolated_transaction)
    monkeypatch.setattr(commoners, "invalidate_access_caches", AsyncMock())
    try:
        yield isolated_transaction
    finally:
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
