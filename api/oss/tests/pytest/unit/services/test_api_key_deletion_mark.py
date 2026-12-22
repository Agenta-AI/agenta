"""An API key marked deleted (`deleted_at` set) is refused like a removed key.

The lookup runs against a real database (SQLite in memory) with the `users` and
`api_keys` tables, so the test checks the query itself, not a mock of it.
"""

import asyncio
import uuid
from datetime import datetime, timezone

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import (
    async_scoped_session,
    async_sessionmaker,
    create_async_engine,
)

from oss.src.core.access.api_keys import hashed_key_of_token
from oss.src.dbs.postgres.shared.engine import TransactionsEngine
from oss.src.models.db_models import APIKeyDB, UserDB
from oss.src.services import api_key_service

# Test-only keys in the `<prefix>.<secret>` shape.
LIVE_TOKEN = ".".join(["livekey0", "x" * 16])
MARKED_TOKEN = ".".join(["markedk0", "y" * 16])


@pytest_asyncio.fixture
async def keys(monkeypatch):
    db = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with db.begin() as connection:
        await connection.run_sync(
            lambda sync: APIKeyDB.metadata.create_all(
                sync, tables=[UserDB.__table__, APIKeyDB.__table__]
            )
        )

    engine = object.__new__(TransactionsEngine)
    engine._session = async_scoped_session(
        async_sessionmaker(db, expire_on_commit=False),
        scopefunc=asyncio.current_task,
    )
    monkeypatch.setattr(api_key_service, "get_transactions_engine", lambda: engine)

    user_id = uuid.uuid4()
    project_id = uuid.uuid4()
    async with engine.session() as session:
        session.add(UserDB(id=user_id, uid="uid-1", username="user", email="u@x.test"))
        for token, deleted_at in (
            (LIVE_TOKEN, None),
            (MARKED_TOKEN, datetime.now(timezone.utc)),
        ):
            session.add(
                APIKeyDB(
                    prefix=token.split(".")[0],
                    hashed_key=hashed_key_of_token(token),
                    project_id=project_id,
                    created_by_id=user_id,
                    is_personal=True,
                    deleted_at=deleted_at,
                )
            )

    yield

    await db.dispose()


@pytest.mark.asyncio
async def test_a_live_key_is_accepted(keys):
    api_key = await api_key_service.use_api_key(LIVE_TOKEN)

    assert api_key


@pytest.mark.asyncio
async def test_a_key_marked_deleted_is_refused(keys):
    assert await api_key_service.use_api_key(MARKED_TOKEN) is False
