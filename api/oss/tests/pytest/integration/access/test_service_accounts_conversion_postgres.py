"""The API key conversion revision (`oss000000073`) and its preview, against Postgres.

The revision is global (every legacy key), as it runs in the upgrade hook. The test seeds its own organization, runs the revision's `convert()` on a
connection that is rolled back, and asserts only on its own keys.

Fixture (task 5.2): an owner, an editor, an organization admin who is `editor` in the
project, an organization member with no project row, a removed member, a deleted user,
a key with no creator, and a hidden key.
"""

from uuid import UUID, uuid4

import pytest
from sqlalchemy import text

from oss.tests.pytest.utils.membership_seed import (
    delete_seeded_organization,
    execute,
    load_revision_module,
    rolled_back_connection,
    seed_organization,
)

pytestmark = [
    pytest.mark.integration,
    pytest.mark.xdist_group("service_accounts_conversion"),
]

_REVISION = "oss000000073_convert_api_keys_to_service_accounts.py"


async def _insert_key(*, project_id: UUID, created_by_id, hidden=False) -> dict:
    key_id = uuid4()
    prefix = key_id.hex[:8]
    await execute(
        "INSERT INTO api_keys (id, prefix, hashed_key, project_id, created_by_id, "
        "rate_limit, hidden, created_at, updated_at) "
        "VALUES (:id, :prefix, :hashed, :project_id, :created_by_id, 0, :hidden, "
        "now(), now())",
        {
            "id": key_id,
            "prefix": prefix,
            "hashed": f"{prefix}.{key_id.hex}",
            "project_id": project_id,
            "created_by_id": created_by_id,
            "hidden": hidden,
        },
    )
    return {"id": key_id, "prefix": prefix}


@pytest.fixture
async def fixture_project():
    seeded = await seed_organization(
        members={
            "owner": "owner",
            "editor": "editor",
            "orgadmin": "admin",
            "orgmember": "viewer",
            "removed": "editor",
            "deleted": "editor",
        },
        workspaces=0,
    )
    project_id = seeded.project_ids[0]
    users = seeded.user_ids

    # An organization admin who is `editor` in the project.
    await execute(
        "UPDATE project_members SET role = 'editor' "
        "WHERE project_id = :p AND user_id = :u",
        {"p": project_id, "u": users["orgadmin"]},
    )
    # An organization member with no project row.
    await execute(
        "DELETE FROM project_members WHERE project_id = :p AND user_id = :u",
        {"p": project_id, "u": users["orgmember"]},
    )

    keys = {
        "owner": await _insert_key(project_id=project_id, created_by_id=users["owner"]),
        "owner_hidden": await _insert_key(
            project_id=project_id, created_by_id=users["owner"], hidden=True
        ),
        "editor": await _insert_key(
            project_id=project_id, created_by_id=users["editor"]
        ),
        "orgadmin": await _insert_key(
            project_id=project_id, created_by_id=users["orgadmin"]
        ),
        "orgmember": await _insert_key(
            project_id=project_id, created_by_id=users["orgmember"]
        ),
        "removed": await _insert_key(
            project_id=project_id, created_by_id=users["removed"]
        ),
        "deleted": await _insert_key(
            project_id=project_id, created_by_id=users["deleted"]
        ),
        "no_creator": await _insert_key(project_id=project_id, created_by_id=None),
    }

    # A removed member: no organization row and no project row.
    await execute(
        "DELETE FROM project_members WHERE user_id = :u", {"u": users["removed"]}
    )
    await execute(
        "DELETE FROM organization_members WHERE user_id = :u", {"u": users["removed"]}
    )
    # A deleted user: no member rows and no `users` row.
    await execute(
        "DELETE FROM project_members WHERE user_id = :u", {"u": users["deleted"]}
    )
    await execute(
        "DELETE FROM organization_members WHERE user_id = :u", {"u": users["deleted"]}
    )
    await execute("DELETE FROM users WHERE id = :u", {"u": users["deleted"]})

    emails = {
        row["id"]: row["email"]
        for row in await _rows(
            "SELECT id, email FROM users WHERE id = ANY(CAST(:ids AS uuid[]))",
            {"ids": list(users.values())},
        )
    }

    yield {
        "seeded": seeded,
        "project_id": project_id,
        "users": users,
        "emails": emails,
        "keys": keys,
    }
    await delete_seeded_organization(seeded)


async def _rows(sql, params):
    from oss.tests.pytest.utils.membership_seed import fetch_all

    return await fetch_all(sql, params)


async def _key_accounts(connection, project_id):
    result = await connection.execute(
        text(
            "SELECT k.id, k.service_account_id, s.name, s.description, s.role, "
            "s.created_by_id "
            "FROM api_keys k "
            "LEFT JOIN service_accounts s ON s.id = k.service_account_id "
            "WHERE k.project_id = :p"
        ),
        {"p": project_id},
    )
    return {row.id: row for row in result}


async def test_conversion_on_the_fixture(fixture_project):
    module = load_revision_module(_REVISION)
    project_id = fixture_project["project_id"]
    keys = fixture_project["keys"]
    users = fixture_project["users"]
    emails = fixture_project["emails"]
    events = []

    async with rolled_back_connection() as connection:

        def _convert(sync_connection):
            def log(line):
                remaining = sync_connection.execute(
                    text("SELECT count(*) FROM api_keys WHERE project_id = :p"),
                    {"p": project_id},
                ).scalar_one()
                events.append((line, remaining))

            return module.convert(sync_connection, log=log)

        reports = await connection.run_sync(_convert)
        after = await _key_accounts(connection, project_id)

    # The report is logged before any write: every seeded key still exists then.
    [(line, remaining)] = [e for e in events if str(project_id) in e[0]]
    assert remaining == len(keys)
    assert "accounts_created=3 accounts_reused=0 keys_moved=4 keys_deleted=4" in line
    for label in ("orgmember", "removed", "deleted", "no_creator"):
        assert keys[label]["prefix"] in line

    [report] = [r for r in reports if r.project_id == project_id]
    assert {account.created_by_id for account in report.accounts} == {
        users["owner"],
        users["editor"],
        users["orgadmin"],
    }

    owner_key = after[keys["owner"]["id"]]
    hidden_key = after[keys["owner_hidden"]["id"]]
    editor_key = after[keys["editor"]["id"]]
    orgadmin_key = after[keys["orgadmin"]["id"]]

    # The owner becomes admin; the hidden key joins the same account.
    assert owner_key.role == "admin"
    assert hidden_key.service_account_id == owner_key.service_account_id
    assert owner_key.name == f"API keys of {emails[users['owner']]}"
    assert owner_key.description == "Made from old API keys"
    assert editor_key.name == f"API keys of {emails[users['editor']]}"
    assert owner_key.created_by_id == users["owner"]
    assert editor_key.role == "editor"
    # The project role counts, not the organization role.
    assert orgadmin_key.role == "editor"
    assert len({owner_key.service_account_id, editor_key.service_account_id}) == 2

    for label in ("orgmember", "removed", "deleted", "no_creator"):
        assert keys[label]["id"] not in after

    # Nobody gets a personal key from the conversion.
    assert all(row.service_account_id is not None for row in after.values())


async def test_preview_plans_what_the_revision_writes(fixture_project):
    module = load_revision_module(_REVISION)
    project_id = fixture_project["project_id"]

    async with rolled_back_connection() as connection:
        planned = await connection.run_sync(module.plan)
        unchanged = await _key_accounts(connection, project_id)

    [report] = [r for r in planned if r.project_id == project_id]
    assert (len(report.accounts), report.keys_moved, len(report.deleted_keys)) == (
        3,
        4,
        4,
    )
    # `plan` writes nothing.
    assert len(unchanged) == len(fixture_project["keys"])
    assert all(row.service_account_id is None for row in unchanged.values())


def _insert_key_sync(connection, *, project_id, created_by_id, is_personal) -> UUID:
    key_id = uuid4()
    connection.execute(
        text(
            "INSERT INTO api_keys (id, prefix, hashed_key, project_id, created_by_id, "
            "rate_limit, hidden, is_personal, created_at, updated_at) "
            "VALUES (:id, :prefix, :hashed, :project_id, :created_by_id, 0, false, "
            ":is_personal, now(), now())"
        ),
        {
            "id": key_id,
            "prefix": key_id.hex[:8],
            "hashed": f"{key_id.hex[:8]}.{key_id.hex}",
            "project_id": project_id,
            "created_by_id": created_by_id,
            "is_personal": is_personal,
        },
    )
    return key_id


async def test_a_key_made_in_the_rollout_window_stays_legacy_and_converts_on_rerun(
    fixture_project,
):
    """An old pod inserts a key after the conversion ran: it has no `is_personal`, so it
    is a legacy key (it acts as its creator, never as a personal key). Running the
    conversion again moves it to the pair's existing account and leaves personal keys
    alone."""

    module = load_revision_module(_REVISION)
    project_id = fixture_project["project_id"]
    users = fixture_project["users"]
    keys = fixture_project["keys"]

    async with rolled_back_connection() as connection:

        def _run(sync_connection):
            module.convert(sync_connection, log=lambda line: None)
            window_key = _insert_key_sync(
                sync_connection,
                project_id=project_id,
                created_by_id=users["owner"],
                is_personal=False,
            )
            personal_key = _insert_key_sync(
                sync_connection,
                project_id=project_id,
                created_by_id=users["editor"],
                is_personal=True,
            )
            rerun = module.convert(sync_connection, log=lambda line: None)
            return window_key, personal_key, rerun

        window_key, personal_key, rerun = await connection.run_sync(_run)
        after = await _key_accounts(connection, project_id)
        accounts = (
            await connection.execute(
                text("SELECT count(*) FROM service_accounts WHERE project_id = :p"),
                {"p": project_id},
            )
        ).scalar_one()

    [report] = [r for r in rerun if r.project_id == project_id]
    assert (report.accounts_created, report.keys_moved) == (0, 1)
    assert after[window_key].service_account_id == (
        after[keys["owner"]["id"]].service_account_id
    )
    assert after[personal_key].service_account_id is None
    assert accounts == 3


async def test_a_rerun_finds_the_account_by_its_derived_id(fixture_project):
    """After the first run an admin renames the owner's account and lowers its role,
    and the owner changes their email. A key made in the rollout window then moves to
    that same account on the rerun: no second account, and the lowered role stays."""

    module = load_revision_module(_REVISION)
    project_id = fixture_project["project_id"]
    users = fixture_project["users"]
    keys = fixture_project["keys"]
    account_id = module.converted_account_id(
        project_id=project_id, creator_id=users["owner"]
    )

    async with rolled_back_connection() as connection:

        def _run(sync_connection):
            module.convert(sync_connection, log=lambda line: None)
            sync_connection.execute(
                text(
                    "UPDATE service_accounts SET name = 'CI bot', role = 'viewer' "
                    "WHERE id = :id"
                ),
                {"id": account_id},
            )
            sync_connection.execute(
                text("UPDATE users SET email = :email WHERE id = :id"),
                {
                    "email": f"renamed-{uuid4().hex}@test.agenta.ai",
                    "id": users["owner"],
                },
            )
            window_key = _insert_key_sync(
                sync_connection,
                project_id=project_id,
                created_by_id=users["owner"],
                is_personal=False,
            )
            rerun = module.convert(sync_connection, log=lambda line: None)
            return window_key, rerun

        window_key, rerun = await connection.run_sync(_run)
        after = await _key_accounts(connection, project_id)
        accounts = (
            await connection.execute(
                text("SELECT count(*) FROM service_accounts WHERE project_id = :p"),
                {"p": project_id},
            )
        ).scalar_one()

    [report] = [r for r in rerun if r.project_id == project_id]
    assert (report.accounts_created, report.keys_moved) == (0, 1)
    assert after[keys["owner"]["id"]].service_account_id == account_id
    assert after[window_key].service_account_id == account_id
    assert (after[window_key].name, after[window_key].role) == ("CI bot", "viewer")
    # The report shows the reused account as it is stored.
    [account] = [a for a in report.accounts if a.id == account_id]
    assert (account.exists, account.name, account.role) == (True, "CI bot", "viewer")
    assert accounts == 3


async def test_a_rerun_does_not_bring_back_a_deleted_account(fixture_project):
    module = load_revision_module(_REVISION)
    project_id = fixture_project["project_id"]
    users = fixture_project["users"]
    account_id = module.converted_account_id(
        project_id=project_id, creator_id=users["editor"]
    )

    async with rolled_back_connection() as connection:

        def _run(sync_connection):
            module.convert(sync_connection, log=lambda line: None)
            sync_connection.execute(
                text("UPDATE service_accounts SET deleted_at = now() WHERE id = :id"),
                {"id": account_id},
            )
            window_key = _insert_key_sync(
                sync_connection,
                project_id=project_id,
                created_by_id=users["editor"],
                is_personal=False,
            )
            rerun = module.convert(sync_connection, log=lambda line: None)
            return window_key, rerun

        window_key, rerun = await connection.run_sync(_run)
        after = await _key_accounts(connection, project_id)

    [report] = [r for r in rerun if r.project_id == project_id]
    assert [key.key_id for key in report.deleted_keys] == [window_key]
    assert window_key not in after
