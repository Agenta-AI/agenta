"""The hidden key deletion revision (`oss000000074`), against Postgres.

The revision is global, as it runs in the upgrade hook. The test seeds its own
organization, runs `convert()` of `oss000000073` and then the revision on a connection
that is rolled back, and asserts only on its own rows.

Fixture: an owner with a visible and a hidden key (a mixed account), an editor with
only hidden keys (a hidden-only account), a viewer with a visible key, and a hidden
legacy key made after the conversion. Other cases: a key with `hidden` NULL, an empty
account, a tombstone, and hidden keys and accounts that stored work runs as.
"""

from uuid import UUID, uuid4

import pytest
from sqlalchemy import text

from oss.tests.pytest.utils.membership_seed import (
    delete_seeded_organization,
    load_revision_module,
    rolled_back_connection,
    seed_organization,
)

pytestmark = [
    pytest.mark.integration,
    pytest.mark.xdist_group("service_accounts_conversion"),
]

_CONVERSION = "oss000000073_convert_api_keys_to_service_accounts.py"
_REVISION = "oss000000074_delete_hidden_api_keys.py"


def _insert_key(connection, *, project_id, created_by_id, hidden) -> UUID:
    # `hidden` may be None: the column is nullable, and NULL is a visible key.
    key_id = uuid4()
    connection.execute(
        text(
            "INSERT INTO api_keys (id, prefix, hashed_key, project_id, created_by_id, "
            "rate_limit, hidden, created_at, updated_at) "
            "VALUES (:id, :prefix, :hashed, :project_id, :created_by_id, 0, :hidden, "
            "now(), now())"
        ),
        {
            "id": key_id,
            "prefix": key_id.hex[:8],
            "hashed": f"{key_id.hex[:8]}.{key_id.hex}",
            "project_id": project_id,
            "created_by_id": created_by_id,
            "hidden": hidden,
        },
    )
    return key_id


@pytest.fixture
async def fixture_project():
    seeded = await seed_organization(
        members={"owner": "owner", "editor": "editor", "viewer": "viewer"},
        workspaces=0,
    )
    yield {
        "seeded": seeded,
        "project_id": seeded.project_ids[0],
        "users": seeded.user_ids,
    }
    await delete_seeded_organization(seeded)


def _state(connection, project_id):
    keys = {
        row.id: row.service_account_id
        for row in connection.execute(
            text("SELECT id, service_account_id FROM api_keys WHERE project_id = :p"),
            {"p": project_id},
        )
    }
    accounts = set(
        connection.execute(
            text("SELECT id FROM service_accounts WHERE project_id = :p"),
            {"p": project_id},
        ).scalars()
    )
    return keys, accounts


async def test_hidden_keys_and_hidden_only_accounts_are_deleted(fixture_project):
    conversion = load_revision_module(_CONVERSION)
    module = load_revision_module(_REVISION)
    project_id = fixture_project["project_id"]
    users = fixture_project["users"]
    events = []

    def account_of(label):
        return conversion.converted_account_id(
            project_id=project_id, creator_id=users[label]
        )

    async with rolled_back_connection() as connection:

        def _run(sync_connection):
            keys = {
                "owner": _insert_key(
                    sync_connection,
                    project_id=project_id,
                    created_by_id=users["owner"],
                    hidden=False,
                ),
                "owner_hidden": _insert_key(
                    sync_connection,
                    project_id=project_id,
                    created_by_id=users["owner"],
                    hidden=True,
                ),
                "editor_hidden_1": _insert_key(
                    sync_connection,
                    project_id=project_id,
                    created_by_id=users["editor"],
                    hidden=True,
                ),
                "editor_hidden_2": _insert_key(
                    sync_connection,
                    project_id=project_id,
                    created_by_id=users["editor"],
                    hidden=True,
                ),
                "viewer": _insert_key(
                    sync_connection,
                    project_id=project_id,
                    created_by_id=users["viewer"],
                    hidden=False,
                ),
            }
            conversion.convert(sync_connection, log=lambda line: None)
            converted = _state(sync_connection, project_id)

            # A hidden key that is still a legacy key.
            keys["legacy_hidden"] = _insert_key(
                sync_connection,
                project_id=project_id,
                created_by_id=users["viewer"],
                hidden=True,
            )

            def log(line):
                # The plan is logged before any write.
                events.append((line, _state(sync_connection, project_id)))

            first = module.delete_hidden_keys(sync_connection, log=log)
            after_first = _state(sync_connection, project_id)
            second = module.delete_hidden_keys(sync_connection, log=lambda line: None)
            after_second = _state(sync_connection, project_id)
            return keys, converted, first, after_first, second, after_second

        (
            keys,
            converted,
            first,
            after_first,
            second,
            after_second,
        ) = await connection.run_sync(_run)

    # 073 moved the hidden keys like the others: three accounts.
    converted_keys, converted_accounts = converted
    assert converted_accounts == {
        account_of("owner"),
        account_of("editor"),
        account_of("viewer"),
    }
    assert converted_keys[keys["editor_hidden_1"]] == account_of("editor")

    [(line, before_write)] = events
    assert line.startswith("[service_accounts] hidden_keys_planned=")
    assert keys["legacy_hidden"] in before_write[0]
    assert keys["legacy_hidden"] in first.key_ids
    assert keys["owner_hidden"] in first.key_ids
    assert account_of("editor") in first.account_ids
    assert account_of("owner") not in first.account_ids
    assert account_of("viewer") not in first.account_ids

    keys_after, accounts_after = after_first
    # Visible keys stay in their accounts.
    assert keys_after == {
        keys["owner"]: account_of("owner"),
        keys["viewer"]: account_of("viewer"),
    }
    # The mixed account and the visible account stay; the hidden-only account goes.
    assert accounts_after == {account_of("owner"), account_of("viewer")}

    # A second run finds nothing to delete and changes nothing.
    assert (second.key_ids, second.account_ids) == ([], [])
    assert after_second == after_first


async def test_a_deleted_account_keeps_its_tombstone(fixture_project):
    """An account an admin deleted (a tombstone) is not hard-deleted, so a rerun of
    the conversion keeps refusing to bring it back. Its leftover hidden keys go."""

    conversion = load_revision_module(_CONVERSION)
    module = load_revision_module(_REVISION)
    project_id = fixture_project["project_id"]
    users = fixture_project["users"]
    account_id = conversion.converted_account_id(
        project_id=project_id, creator_id=users["editor"]
    )

    async with rolled_back_connection() as connection:

        def _run(sync_connection):
            hidden_key = _insert_key(
                sync_connection,
                project_id=project_id,
                created_by_id=users["editor"],
                hidden=True,
            )
            conversion.convert(sync_connection, log=lambda line: None)
            sync_connection.execute(
                text("UPDATE service_accounts SET deleted_at = now() WHERE id = :id"),
                {"id": account_id},
            )
            planned = module.delete_hidden_keys(sync_connection, log=lambda line: None)
            return hidden_key, planned, _state(sync_connection, project_id)

        hidden_key, planned, (keys_after, accounts_after) = await connection.run_sync(
            _run
        )

    assert account_id not in planned.account_ids
    assert account_id in accounts_after
    assert hidden_key not in keys_after


async def test_stored_work_keeps_its_principal(fixture_project):
    """A schedule that runs as a hidden key keeps that key and its account. An account
    that a schedule or a channel binding runs as stays, without its hidden keys. A key
    with `hidden` NULL and an empty account are not touched."""

    conversion = load_revision_module(_CONVERSION)
    module = load_revision_module(_REVISION)
    project_id = fixture_project["project_id"]
    users = fixture_project["users"]

    def account_of(label):
        return conversion.converted_account_id(
            project_id=project_id, creator_id=users[label]
        )

    async with rolled_back_connection() as connection:

        def _run(sync_connection):
            keys = {
                "owner_hidden": _insert_key(
                    sync_connection,
                    project_id=project_id,
                    created_by_id=users["owner"],
                    hidden=True,
                ),
                "editor_hidden": _insert_key(
                    sync_connection,
                    project_id=project_id,
                    created_by_id=users["editor"],
                    hidden=True,
                ),
                "viewer_null": _insert_key(
                    sync_connection,
                    project_id=project_id,
                    created_by_id=users["viewer"],
                    hidden=None,
                ),
            }
            conversion.convert(sync_connection, log=lambda line: None)
            empty_account = uuid4()
            sync_connection.execute(
                text(
                    "INSERT INTO service_accounts (project_id, id, name, role) "
                    "VALUES (:p, :id, 'empty', 'viewer')"
                ),
                {"p": project_id, "id": empty_account},
            )
            # A schedule that runs as the owner's hidden key.
            sync_connection.execute(
                text(
                    "INSERT INTO trigger_schedules "
                    "(project_id, id, principal_kind, principal_id) "
                    "VALUES (:p, :id, 'api_key', :k)"
                ),
                {"p": project_id, "id": uuid4(), "k": keys["owner_hidden"]},
            )
            # A schedule that runs as the editor's account.
            sync_connection.execute(
                text(
                    "INSERT INTO trigger_schedules "
                    "(project_id, id, principal_kind, principal_id) "
                    "VALUES (:p, :id, 'service_account', :s)"
                ),
                {"p": project_id, "id": uuid4(), "s": account_of("editor")},
            )
            planned = module.delete_hidden_keys(sync_connection, log=lambda line: None)
            return keys, empty_account, planned, _state(sync_connection, project_id)

        (
            keys,
            empty_account,
            planned,
            (keys_after, accounts_after),
        ) = await connection.run_sync(_run)

    assert keys["owner_hidden"] in planned.kept_key_ids
    assert account_of("owner") in planned.kept_account_ids
    assert account_of("editor") in planned.kept_account_ids
    # The owner's hidden key stays in its account; the editor's account stays empty.
    assert keys_after[keys["owner_hidden"]] == account_of("owner")
    assert keys["editor_hidden"] not in keys_after
    assert keys_after[keys["viewer_null"]] == account_of("viewer")
    assert {
        account_of("owner"),
        account_of("editor"),
        account_of("viewer"),
        empty_account,
    } <= accounts_after
