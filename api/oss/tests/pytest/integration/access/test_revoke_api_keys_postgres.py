"""The key deletes behind "revoke all API keys" and behind a project or organization
delete, against Postgres.

Two organizations. The owner of the first has a personal and a legacy key in its project
and a personal key in the second organization's project; the first project also holds an
editor's key and a service key. Each statement runs on a connection that is rolled back.
"""

from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from oss.src.dbs.postgres.access.api_keys import (
    delete_api_keys_of_organization,
    delete_api_keys_of_scopes,
    delete_api_keys_of_user,
)
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.src.services import db_manager
from oss.tests.pytest.utils.membership_seed import (
    delete_seeded_organization,
    rolled_back_connection,
    seed_organization,
)

pytestmark = [pytest.mark.integration]


async def _insert_key(
    connection, *, project_id, created_by_id, is_personal, service_account_id=None
):
    key_id = uuid4()
    await connection.execute(
        text(
            "INSERT INTO api_keys (id, prefix, hashed_key, project_id, created_by_id, "
            "service_account_id, is_personal, rate_limit, hidden, created_at, "
            "updated_at) VALUES (:id, :prefix, :hashed, :project_id, :created_by_id, "
            ":service_account_id, :is_personal, 0, false, now(), now())"
        ),
        {
            "id": key_id,
            "prefix": key_id.hex[:8],
            "hashed": f"{key_id.hex[:8]}.{key_id.hex}",
            "project_id": project_id,
            "created_by_id": created_by_id,
            "service_account_id": service_account_id,
            "is_personal": is_personal,
        },
    )
    return key_id


@pytest.fixture
async def organizations():
    first = await seed_organization(members={"editor": "editor"}, workspaces=0)
    second = await seed_organization(members={}, workspaces=0)
    yield first, second
    await delete_seeded_organization(first)
    await delete_seeded_organization(second)


async def _seed_keys(connection, first, second):
    project = first.project_ids[0]
    owner = first.owner_id
    service_account_id = uuid4()
    await connection.execute(
        text(
            "INSERT INTO service_accounts (project_id, id, name, role) "
            "VALUES (:project_id, :id, 'bot', 'editor')"
        ),
        {"project_id": project, "id": service_account_id},
    )
    keys = {
        "owner_personal": await _insert_key(
            connection, project_id=project, created_by_id=owner, is_personal=True
        ),
        "owner_legacy": await _insert_key(
            connection, project_id=project, created_by_id=owner, is_personal=False
        ),
        "owner_elsewhere": await _insert_key(
            connection,
            project_id=second.project_ids[0],
            created_by_id=owner,
            is_personal=True,
        ),
        "editor": await _insert_key(
            connection,
            project_id=project,
            created_by_id=first.user_ids["editor"],
            is_personal=True,
        ),
        "service": await _insert_key(
            connection,
            project_id=project,
            created_by_id=service_account_id,
            is_personal=False,
            service_account_id=service_account_id,
        ),
        "second_owner": await _insert_key(
            connection,
            project_id=second.project_ids[0],
            created_by_id=second.owner_id,
            is_personal=True,
        ),
    }
    return keys


async def _remaining(connection, keys):
    rows = await connection.execute(
        text("SELECT id FROM api_keys WHERE id = ANY(CAST(:ids AS uuid[]))"),
        {"ids": list(keys.values())},
    )
    found = set(rows.scalars())
    return {label for label, key_id in keys.items() if key_id in found}


async def test_revoke_of_a_user_deletes_every_key_that_acts_as_them(organizations):
    first, second = organizations
    async with rolled_back_connection() as connection:
        keys = await _seed_keys(connection, first, second)
        session = AsyncSession(bind=connection)

        deleted = await delete_api_keys_of_user(session, user_id=first.owner_id)

        assert {key_id for key_id, _ in deleted} == {
            keys["owner_personal"],
            keys["owner_legacy"],
            keys["owner_elsewhere"],
        }
        assert all(hashed for _, hashed in deleted)
        assert await _remaining(connection, keys) == {
            "editor",
            "service",
            "second_owner",
        }


async def test_revoke_of_an_organization_deletes_only_its_keys(organizations):
    first, second = organizations
    async with rolled_back_connection() as connection:
        keys = await _seed_keys(connection, first, second)
        session = AsyncSession(bind=connection)

        deleted = await delete_api_keys_of_organization(
            session, organization_id=first.organization_id
        )

        assert {key_id for key_id, _ in deleted} == {
            keys["owner_personal"],
            keys["owner_legacy"],
            keys["editor"],
            keys["service"],
        }
        assert await _remaining(connection, keys) == {
            "owner_elsewhere",
            "second_owner",
        }
        # The service account stays, without keys.
        accounts = await connection.execute(
            text("SELECT count(*) FROM service_accounts WHERE project_id = :p"),
            {"p": first.project_ids[0]},
        )
        assert accounts.scalar() == 1


async def test_a_project_delete_takes_only_the_keys_of_that_project(organizations):
    first, second = organizations
    async with rolled_back_connection() as connection:
        keys = await _seed_keys(connection, first, second)
        session = AsyncSession(bind=connection)

        hashed_keys = await delete_api_keys_of_scopes(
            session, project_ids=[first.project_ids[0]]
        )

        assert len(hashed_keys) == 4 and all(hashed_keys)
        assert await _remaining(connection, keys) == {
            "owner_elsewhere",
            "second_owner",
        }


async def test_an_organization_delete_takes_only_the_keys_of_that_organization(
    organizations,
):
    first, second = organizations
    async with rolled_back_connection() as connection:
        keys = await _seed_keys(connection, first, second)
        session = AsyncSession(bind=connection)

        hashed_keys = await delete_api_keys_of_scopes(
            session, organization_ids=[second.organization_id]
        )

        assert len(hashed_keys) == 2
        assert await _remaining(connection, keys) == {
            "owner_personal",
            "owner_legacy",
            "editor",
            "service",
        }


async def test_no_key_can_be_added_to_a_scope_until_its_delete_commits(organizations):
    """The scope rows are locked: a key insert into the project waits for the delete
    transaction (here it gives up after its lock timeout)."""

    first, _ = organizations
    async with rolled_back_connection() as deleting:
        await delete_api_keys_of_scopes(
            AsyncSession(bind=deleting), organization_ids=[first.organization_id]
        )
        async with rolled_back_connection() as adding:
            await adding.execute(text("SET LOCAL lock_timeout = '300ms'"))
            with pytest.raises(Exception, match="lock timeout"):
                await _insert_key(
                    adding,
                    project_id=first.project_ids[0],
                    created_by_id=first.owner_id,
                    is_personal=True,
                )


async def test_an_account_delete_refuses_the_keys_of_its_scopes_and_its_user(
    organizations, monkeypatch
):
    first, second = organizations
    async with get_transactions_engine().transaction() as connection:
        keys = await _seed_keys(connection, first, second)
    refused = []

    async def _deny(*, hashed_keys):
        refused.extend(hashed_keys)
        return True

    monkeypatch.setattr(db_manager, "deny_api_key_states", _deny)

    await db_manager.admin_delete_accounts_batch(
        org_ids=[first.organization_id], project_ids=[], user_ids=[first.owner_id]
    )

    async with get_transactions_engine().transaction() as connection:
        assert await _remaining(connection, keys) == {"owner_elsewhere", "second_owner"}
    expected = {key_id.hex for label, key_id in keys.items() if label != "second_owner"}
    assert {hashed_key.split(".")[1] for hashed_key in refused} == expected
