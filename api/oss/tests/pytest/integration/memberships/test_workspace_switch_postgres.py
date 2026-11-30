"""Workspace removal step 2 ("switch") against a migrated Postgres.

Revision `oss000000053` repairs projects whose workspace belongs to another organization
and keeps one default project per organization. These cases pin both data changes, their
order, their locks against the step-1 and step-2 default writers, and the rule every
reader uses afterwards.

Global statements run on temp copies of the membership tables
(`rolled_back_connection(organizations=...)`) or are limited to the test's own
organizations (`switch(bind, organization_ids)`), so they never lock rows of tests that run
in parallel.
"""

import asyncio
from uuid import UUID, uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import text

from oss.src.dbs.postgres.memberships.dao import MembershipsDAO
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.tests.pytest.utils.membership_seed import (
    ConnectionEngine,
    SeededOrganization,
    delete_seeded_organization,
    execute,
    fetch_all,
    load_revision_module,
    rolled_back_connection,
    seed_organization,
)


pytestmark = pytest.mark.integration

_REVISION = "oss000000053_switch_projects_to_organization_defaults.py"


def _revision():
    return load_revision_module(_REVISION)


def _dao() -> MembershipsDAO:
    return MembershipsDAO(engine=get_transactions_engine())


# --- shapes ------------------------------------------------------------------ #


async def _multi_default_organization() -> SeededOrganization:
    """Three workspaces, each with a default project. The `default`-type workspace is the
    second one, so the oldest default (project 0) is not the D-11 default (project 1)."""

    seeded = await seed_organization(members={"m": "editor"}, workspaces=3)
    await execute(
        "UPDATE workspaces SET type = NULL WHERE organization_id = :o",
        {"o": seeded.organization_id},
    )
    await execute(
        "UPDATE workspaces SET type = 'default' WHERE id = :w",
        {"w": seeded.workspace_ids[1]},
    )
    return seeded


async def _cross_organization_project(*, foreign_default_type: bool = True):
    """Project P of O1 whose workspace W belongs to O2 (a legacy shape)."""

    cross = await seed_organization(members={"m": "editor"}, workspaces=2)
    other = await seed_organization(members={"owner": "owner"})
    # O1: workspace 0 is not `default`-type, so only P's foreign workspace could rank first.
    await execute(
        "UPDATE workspaces SET type = NULL WHERE organization_id = :o",
        {"o": cross.organization_id},
    )
    await execute(
        "UPDATE workspaces SET type = :t WHERE id = :w",
        {"w": other.workspace_ids[0], "t": "default" if foreign_default_type else None},
    )
    await execute(
        "UPDATE projects SET workspace_id = :ws WHERE id = :p",
        {"ws": other.workspace_ids[0], "p": cross.project_ids[1]},
    )
    cross.extra_organization_ids.append(other.organization_id)
    cross.extra_user_ids.extend(other.user_ids.values())
    return cross, other


async def _no_default_organization() -> SeededOrganization:
    seeded = await seed_organization(members={"m": "editor"}, workspaces=2)
    await execute(
        "UPDATE projects SET is_default = false WHERE organization_id = :o",
        {"o": seeded.organization_id},
    )
    # The seed writes both workspaces in one transaction (same `now()`): make the second
    # one younger so the order does not depend on random ids.
    await execute(
        "UPDATE workspaces SET created_at = created_at + interval '1 second' WHERE id = :w",
        {"w": seeded.workspace_ids[1]},
    )
    return seeded


async def _upgrade(connection):
    def run(sync_connection):
        context = MigrationContext.configure(sync_connection)
        with Operations.context(context):
            _revision().upgrade()

    await connection.run_sync(run)


async def _switch(connection, organization_ids):
    return await connection.run_sync(
        lambda sync_connection: _revision().switch(sync_connection, organization_ids)
    )


async def _rows(connection, sql, params=None):
    return list((await connection.execute(text(sql), params or {})).mappings().all())


async def _defaults(connection, organization_id):
    return [
        row["id"]
        for row in await _rows(
            connection,
            "SELECT id FROM projects WHERE organization_id = :o AND is_default IS TRUE "
            "ORDER BY id",
            {"o": organization_id},
        )
    ]


# --- 053: data changes -------------------------------------------------------- #


async def test_053_repairs_cross_organization_projects():
    cross, other = await _cross_organization_project()
    try:
        async with rolled_back_connection(organizations=[cross]) as connection:
            before = {
                row["id"]: row["workspace_id"]
                for row in await _rows(
                    connection, "SELECT id, workspace_id FROM projects"
                )
            }
            await _upgrade(connection)
            after = {
                row["id"]: (row["workspace_id"], row["organization_id"])
                for row in await _rows(
                    connection, "SELECT id, workspace_id, organization_id FROM projects"
                )
            }
        p = cross.project_ids[1]
        assert after[p] == (None, cross.organization_id)
        for project_id, workspace_id in before.items():
            if project_id != p:
                assert after[project_id][0] == workspace_id
    finally:
        await delete_seeded_organization(cross)


async def test_053_keeps_one_default_per_organization(capsys):
    seeded = await _multi_default_organization()
    try:
        async with rolled_back_connection(organizations=[seeded]) as connection:
            await _upgrade(connection)
            defaults = await _defaults(connection, seeded.organization_id)
        assert defaults == [seeded.project_ids[1]]
        printed = capsys.readouterr().out
        for cleared in (seeded.project_ids[0], seeded.project_ids[2]):
            assert f"cleared default project {cleared}" in printed
        assert str(seeded.project_ids[1]) not in printed
    finally:
        await delete_seeded_organization(seeded)


async def test_053_sets_no_default_where_none_exists():
    seeded = await _no_default_organization()
    try:
        async with rolled_back_connection(organizations=[seeded]) as connection:
            await _upgrade(connection)
            defaults = await _defaults(connection, seeded.organization_id)
        assert defaults == []
    finally:
        await delete_seeded_organization(seeded)


async def test_053_repairs_before_it_consolidates():
    # P's foreign workspace is `default`-type: if the ranking ran first, P would win O1.
    cross, other = await _cross_organization_project(foreign_default_type=True)
    try:
        async with rolled_back_connection(organizations=[cross]) as connection:
            await _upgrade(connection)
            defaults = await _defaults(connection, cross.organization_id)
            foreign = await _defaults(connection, other.organization_id)
        assert defaults == [cross.project_ids[0]]
        assert foreign == [other.project_ids[0]]
    finally:
        await delete_seeded_organization(cross)


async def test_053_is_idempotent():
    seeded = await _multi_default_organization()
    cross, _ = await _cross_organization_project()
    try:
        async with rolled_back_connection(organizations=[seeded, cross]) as connection:
            first = await _switch(connection, None)
            second = await _switch(connection, None)
        assert first["repaired"] == 1 and first["cleared"] >= 2
        assert second == {
            "repaired": 0,
            "organizations_with_several_defaults": 0,
            "cleared": 0,
        }
    finally:
        await delete_seeded_organization(seeded)
        await delete_seeded_organization(cross)


async def test_053_keeps_project_access():
    seeded = await _multi_default_organization()
    cross, _ = await _cross_organization_project()
    try:
        async with rolled_back_connection(organizations=[seeded, cross]) as connection:
            dao = MembershipsDAO(engine=ConnectionEngine(connection))
            pairs = [
                (user_id, project_id)
                for org in (seeded, cross)
                for user_id in org.user_ids.values()
                for project_id in org.project_ids
            ]

            async def answers():
                out = {}
                for user_id, project_id in pairs:
                    row = await dao.fetch_membership_row(
                        user_id=user_id, project_id=project_id
                    )
                    out[(user_id, project_id)] = (
                        None
                        if row is None
                        else (
                            row.summary.organization_id,
                            row.has_organization_row,
                            row.organization_role,
                            row.has_project_row,
                            row.project_role,
                        )
                    )
                return out

            before = await answers()
            await _upgrade(connection)
            after = await answers()
        assert before == after
        assert all(value is not None for value in after.values())
    finally:
        await delete_seeded_organization(seeded)
        await delete_seeded_organization(cross)


async def test_053_downgrade_is_a_noop():
    seeded = await _multi_default_organization()
    try:
        async with rolled_back_connection(organizations=[seeded]) as connection:
            await _upgrade(connection)
            before = await _rows(connection, "SELECT * FROM projects ORDER BY id")

            def run(sync_connection):
                context = MigrationContext.configure(sync_connection)
                with Operations.context(context):
                    _revision().downgrade()

            await connection.run_sync(run)
            after = await _rows(connection, "SELECT * FROM projects ORDER BY id")
        assert before == after
    finally:
        await delete_seeded_organization(seeded)


async def test_053_locks_only_organizations_with_several_defaults():
    several = await _multi_default_organization()
    single = await seed_organization(members={"m": "editor"}, workspaces=1)
    none = await _no_default_organization()
    try:
        async with rolled_back_connection(
            organizations=[several, single, none]
        ) as connection:
            await _upgrade(connection)
            advisory = await _rows(
                connection,
                "SELECT objid FROM pg_locks WHERE locktype = 'advisory' "
                "AND pid = pg_backend_pid()",
            )
        assert len(advisory) == 1
    finally:
        for seeded in (several, single, none):
            await delete_seeded_organization(seeded)


# --- 053 against concurrent default writers ----------------------------------- #
#
# Two connections on the real tables, in an explicit order. The revision's `switch` is
# limited to the test's organization.

_STEP1_CLEAR_ORGANIZATION_SQL = (
    "UPDATE projects SET is_default = false "
    "WHERE organization_id = :o AND is_default = true"
)
_STEP1_CLEAR_WORKSPACE_SQL = (
    "UPDATE projects SET is_default = false "
    "WHERE workspace_id = :w AND is_default = true"
)
_STEP1_SET_SQL = "UPDATE projects SET is_default = true WHERE id = :p"


async def _add_project(*, organization_id, workspace_id, is_default) -> UUID:
    project_id = uuid4()
    await execute(
        "INSERT INTO projects (id, project_name, is_default, organization_id, workspace_id, "
        "created_at, updated_at) VALUES (:id, 'extra', :d, :o, :w, clock_timestamp(), "
        "clock_timestamp())",
        {"id": project_id, "d": is_default, "o": organization_id, "w": workspace_id},
    )
    return project_id


async def _committed_defaults(organization_id) -> list:
    return [
        row["id"]
        for row in await fetch_all(
            "SELECT id FROM projects WHERE organization_id = :o AND is_default IS TRUE "
            "ORDER BY id",
            {"o": organization_id},
        )
    ]


async def _blocked(task, seconds=0.4) -> bool:
    await asyncio.sleep(seconds)
    return not task.done()


async def _migration_task(organization_id):
    engine = get_transactions_engine()._engine

    async def run():
        async with engine.begin() as connection:
            await connection.execute(text("SET LOCAL lock_timeout = '2s'"))
            return await _switch(connection, [organization_id])

    return asyncio.create_task(run())


async def test_053_waits_for_a_step1_null_workspace_promotion():
    seeded = await _multi_default_organization()
    try:
        target = await _add_project(
            organization_id=seeded.organization_id, workspace_id=None, is_default=False
        )
        engine = get_transactions_engine()._engine
        async with engine.connect() as a:
            transaction = await a.begin()
            await a.execute(
                text(_STEP1_CLEAR_ORGANIZATION_SQL), {"o": seeded.organization_id}
            )
            migration = await _migration_task(seeded.organization_id)
            assert await _blocked(migration)
            await a.execute(text(_STEP1_SET_SQL), {"p": target})
            await transaction.commit()
        counts = await migration
        assert counts["cleared"] == 0
        assert await _committed_defaults(seeded.organization_id) == [target]
    finally:
        await delete_seeded_organization(seeded)


async def test_step1_promotion_after_053_waits_and_keeps_one_default():
    seeded = await _multi_default_organization()
    try:
        target = await _add_project(
            organization_id=seeded.organization_id, workspace_id=None, is_default=False
        )
        engine = get_transactions_engine()._engine
        async with engine.connect() as b:
            transaction = await b.begin()
            await _switch(b, [seeded.organization_id])

            async def step1():
                async with engine.begin() as a:
                    await a.execute(
                        text(_STEP1_CLEAR_ORGANIZATION_SQL),
                        {"o": seeded.organization_id},
                    )
                    await a.execute(text(_STEP1_SET_SQL), {"p": target})

            promotion = asyncio.create_task(step1())
            assert await _blocked(promotion)
            await transaction.commit()
        await promotion
        assert await _committed_defaults(seeded.organization_id) == [target]
    finally:
        await delete_seeded_organization(seeded)


async def test_step1_workspace_promotion_after_053_may_leave_two_defaults_never_zero():
    seeded = await _multi_default_organization()
    try:
        secondary = seeded.workspace_ids[2]
        target = await _add_project(
            organization_id=seeded.organization_id,
            workspace_id=secondary,
            is_default=False,
        )
        engine = get_transactions_engine()._engine
        async with engine.connect() as b:
            transaction = await b.begin()
            await _switch(b, [seeded.organization_id])

            async def step1():
                async with engine.begin() as a:
                    await a.execute(text(_STEP1_CLEAR_WORKSPACE_SQL), {"w": secondary})
                    await a.execute(text(_STEP1_SET_SQL), {"p": target})

            promotion = asyncio.create_task(step1())
            await asyncio.sleep(0.3)
            await transaction.commit()
        await promotion
        defaults = await _committed_defaults(seeded.organization_id)
        assert sorted(defaults) == sorted([seeded.project_ids[1], target])
    finally:
        await delete_seeded_organization(seeded)


async def test_step1_stale_project_read_keeps_a_default():
    # Step-1 `set_default_project` reads the target, sees `is_default` true and returns
    # without writing ("already default"). When 053 cleared that project in between, the
    # organization still keeps exactly one default: the D-11 winner.
    seeded = await _multi_default_organization()
    try:
        stale = seeded.project_ids[0]
        read = await fetch_all(
            "SELECT is_default FROM projects WHERE id = :p", {"p": stale}
        )
        assert read[0]["is_default"] is True
        engine = get_transactions_engine()._engine
        async with engine.begin() as b:
            await _switch(b, [seeded.organization_id])
        # The step-1 writer returns here from its stale read; nothing else runs.
        assert await _committed_defaults(seeded.organization_id) == [
            seeded.project_ids[1]
        ]
    finally:
        await delete_seeded_organization(seeded)


# --- one default-project rule (R1, R2, R4) ------------------------------------ #

import oss.src.core.access.permissions.service as permissions_service  # noqa: E402
import oss.src.services.db_manager as db_manager  # noqa: E402
from oss.src.core.access.dtos import RequestCredentialKind  # noqa: E402
from oss.src.core.access.permissions.types import Permission  # noqa: E402
from oss.tests.pytest.utils.statements import count_statements  # noqa: E402


async def _consolidated(seeded: SeededOrganization) -> SeededOrganization:
    """Run 053's switch for this organization only, committed."""

    engine = get_transactions_engine()._engine
    async with engine.begin() as connection:
        await _switch(connection, [seeded.organization_id])
    return seeded


async def _readers(ref) -> tuple:
    """(member-route project, Bearer default project) for an id; step 2b: an id that is
    not an organization id names nothing, (None, None)."""

    try:
        by_workspace = (await db_manager.get_project_by_workspace(str(ref))).id
    except db_manager.NoResultFound:
        by_workspace = None
    default = await db_manager.fetch_default_project(organization_id=str(ref))
    return by_workspace, default.project_id if default else None


async def _oldest(sql_where: str, params: dict):
    rows = await fetch_all(
        f"SELECT id FROM projects WHERE {sql_where} "
        "ORDER BY created_at ASC NULLS LAST, id ASC LIMIT 1",
        params,
    )
    return rows[0]["id"] if rows else None


async def test_default_helpers_agree_for_every_seed_scope():
    # Every organization id of the seed (when the database holds one; not of other tests)
    # that has a default project, plus this test's own organization with several
    # defaults (before any consolidation).
    own = await _multi_default_organization()
    try:
        # (Organizations older than an hour: tests running in parallel create and delete
        # their own.)
        seed = (
            "(o.id = CAST(:own AS uuid) OR (o.name NOT LIKE 'membership-seed-%' AND "
            "o.created_at < now() - interval '1 hour')) AND EXISTS (SELECT 1 FROM "
            "projects p WHERE p.organization_id = o.id AND p.is_default IS TRUE)"
        )
        refs = await fetch_all(
            f"SELECT o.id AS ref FROM organizations o WHERE {seed}",
            {"own": own.organization_id},
        )
        assert len(refs) >= 1
        for row in refs:
            by_workspace, default = await _readers(row["ref"])
            assert by_workspace == default, row["ref"]
    finally:
        await delete_seeded_organization(own)


async def test_member_routes_and_bearer_pick_the_same_project():
    seeded = await _consolidated(await _multi_default_organization())
    try:
        assert await _readers(seeded.organization_id) == (seeded.project_ids[1],) * 2
        # Step 2b: a legacy workspace id names nothing.
        for ref in seeded.workspace_ids:
            assert await _readers(ref) == (None, None)
    finally:
        await delete_seeded_organization(seeded)


async def test_fallback_project_takes_the_default_then_the_oldest():
    # After 053 the organization has one default (project 1). A user who may open only
    # projects 0 and 2 lands on the oldest of them; with project 1, on the default.
    seeded = await _consolidated(await _multi_default_organization())
    try:
        # Seeded projects can share a timestamp: make project 0 the oldest.
        await execute(
            "UPDATE projects SET created_at = created_at - interval '1 day' "
            "WHERE id = :p",
            {"p": seeded.project_ids[0]},
        )
        candidates = [seeded.project_ids[2], seeded.project_ids[0]]
        assert (
            await db_manager.pick_fallback_project(project_ids=candidates)
            == seeded.project_ids[0]
        )
        assert (
            await db_manager.pick_fallback_project(
                project_ids=[*candidates, seeded.project_ids[1]]
            )
            == seeded.project_ids[1]
        )
        assert await db_manager.pick_fallback_project(project_ids=[]) is None
    finally:
        await delete_seeded_organization(seeded)


async def test_readers_pick_the_oldest_default_when_two_remain():
    seeded = await _consolidated(await _multi_default_organization())
    try:
        # A step-1-shaped write after 053 (the step 2b revision clears it again): a
        # second default. Step 2b readers agree on the oldest default.
        await execute(
            "UPDATE projects SET is_default = true WHERE id = :p",
            {"p": seeded.project_ids[2]},
        )
        oldest = await _oldest(
            "organization_id = :o AND is_default IS TRUE",
            {"o": seeded.organization_id},
        )
        assert await _readers(seeded.organization_id) == (oldest, oldest)
    finally:
        await delete_seeded_organization(seeded)


async def test_default_lookups_stay_in_the_ref_organization():
    cross, other = await _cross_organization_project()
    try:
        await _consolidated(cross)
        # The cross-organization shape written again after 053 (a step-1 admin call).
        await execute(
            "UPDATE projects SET workspace_id = :w WHERE id = :p",
            {"w": other.workspace_ids[0], "p": cross.project_ids[1]},
        )
        # Step 2b: the foreign workspace id names nothing; each organization answers
        # its own projects only.
        assert await _readers(other.workspace_ids[0]) == (None, None)
        assert await _readers(other.organization_id) == (other.project_ids[0],) * 2
        first = await db_manager.get_project_by_workspace(
            str(other.organization_id), use_default=False
        )
        assert first.id == other.project_ids[0]
        own_default = await _oldest(
            "organization_id = :o AND is_default IS TRUE",
            {"o": cross.organization_id},
        )
        assert await _readers(cross.organization_id) == (own_default,) * 2
    finally:
        await delete_seeded_organization(cross)


async def test_get_project_by_workspace_falls_back_without_a_default():
    seeded = await _no_default_organization()
    try:
        project = await db_manager.get_project_by_workspace(str(seeded.organization_id))
        # No default: the oldest project of the organization.
        assert project.id == await _oldest(
            "organization_id = :o", {"o": seeded.organization_id}
        )
        assert (
            await db_manager.fetch_default_project(
                organization_id=str(seeded.organization_id)
            )
            is None
        )
        for ref in seeded.workspace_ids:
            assert await _readers(ref) == (None, None)
    finally:
        await delete_seeded_organization(seeded)


async def test_default_lookups_are_one_statement():
    seeded = await _consolidated(await _multi_default_organization())
    try:
        engine = get_transactions_engine()
        with count_statements(engine) as fetched:
            await db_manager.fetch_default_project(
                organization_id=str(seeded.organization_id)
            )
        with count_statements(engine) as found:
            await db_manager.get_project_by_workspace(str(seeded.organization_id))
        assert len(fetched) == 1
        assert len(found) == 1
        # A legacy workspace id: one statement, no answer.
        with count_statements(engine) as fetched:
            await db_manager.fetch_default_project(
                organization_id=str(seeded.workspace_ids[2])
            )
        assert len(fetched) == 1
    finally:
        await delete_seeded_organization(seeded)


# --- check_organization_write follows the organization default (owner question 1,
# option (a): the D-11 default) ------------------------------------------------ #


class _KeyAccess:
    def __init__(self, project_id):
        self.credential_kind = RequestCredentialKind.API_KEY
        self.project_id = project_id


async def _organization_write(monkeypatch, organization_id, key_project_id) -> bool:
    checked = []

    async def check_action_access(*, user_uid, project_id, permission):
        checked.append(project_id)
        return str(project_id) == str(key_project_id)

    monkeypatch.setattr(
        permissions_service, "get_request_access", lambda: _KeyAccess(key_project_id)
    )
    monkeypatch.setattr(permissions_service, "check_action_access", check_action_access)
    allowed = await permissions_service.check_organization_write(
        user_uid="u",
        organization_id=str(organization_id),
        permission=Permission.EDIT_WORKSPACE,
    )
    assert len(checked) == 1
    return allowed


async def test_check_organization_write_uses_the_organization_default(monkeypatch):
    # The oldest default (project 0) is not in the `default`-type workspace (project 1).
    seeded = await _consolidated(await _multi_default_organization())
    try:
        engine = get_transactions_engine()
        with count_statements(engine) as statements:
            kept = await _organization_write(
                monkeypatch, seeded.organization_id, seeded.project_ids[1]
            )
        assert kept is True
        assert len(statements) == 1
        assert (
            await _organization_write(
                monkeypatch, seeded.organization_id, seeded.project_ids[0]
            )
            is False
        )
    finally:
        await delete_seeded_organization(seeded)


async def test_kept_default_key_can_update_organization_settings(monkeypatch):
    seeded = await _consolidated(await _multi_default_organization())
    try:
        # Newly allowed: before step 2 the oldest default (project 0) decided.
        assert await _organization_write(
            monkeypatch, seeded.organization_id, seeded.project_ids[1]
        )
    finally:
        await delete_seeded_organization(seeded)


async def test_cleared_default_key_cannot_update_organization_settings(monkeypatch):
    seeded = await _consolidated(await _multi_default_organization())
    try:
        # Newly refused: the key of the oldest default, which 053 cleared.
        assert not await _organization_write(
            monkeypatch, seeded.organization_id, seeded.project_ids[0]
        )
    finally:
        await delete_seeded_organization(seeded)


def test_organization_write_callers_go_through_check_organization_write():
    # Organization settings, domains, SSO providers and billing all decide through
    # `check_organization_write`, so the two tests above cover them.
    from pathlib import Path

    api = Path(__file__).resolve().parents[5]
    callers = {
        "oss/src/routers/organization_router.py",
        "oss/src/routers/workspace_router.py",
        "ee/src/apis/fastapi/billing/router.py",
        "ee/src/apis/fastapi/organizations/router.py",
    }
    for relative in callers:
        path = api / relative
        if not path.exists():
            continue
        assert "check_organization_write" in path.read_text(), relative


# --- default writers serialize on the organization lock (S-30) ---------------- #

_LOCK_SQL = (
    "SELECT pg_advisory_xact_lock(hashtextextended('agenta:project_default:' "
    "|| CAST(:o AS text), 0))"
)


async def _hold_lock_and_promote(connection, organization_id, project_id):
    await connection.execute(text(_LOCK_SQL), {"o": str(organization_id)})
    await connection.execute(
        text(
            "UPDATE projects SET is_default = (id = :p) WHERE organization_id = :o "
            "AND (is_default IS TRUE OR id = :p)"
        ),
        {"o": organization_id, "p": project_id},
    )


def test_writers_and_053_use_one_lock_key():
    revision = _revision()
    assert "'agenta:project_default:' || o::text" in revision._ADVISORY_LOCKS_SQL
    assert "'agenta:project_default:'" in db_manager._PROJECT_DEFAULT_LOCK_SQL
    from oss.src.dbs.postgres.memberships import dao as memberships_dao

    assert "'agenta:project_default:'" in memberships_dao._LOCK_WITH_PROJECT_DEFAULT_SQL


async def test_default_writers_serialize_on_the_organization_lock():
    seeded = await _consolidated(await _multi_default_organization())
    try:
        p_a, p_b = seeded.project_ids[1], seeded.project_ids[2]
        engine = get_transactions_engine()._engine
        async with engine.connect() as a:
            transaction = await a.begin()
            await _hold_lock_and_promote(a, seeded.organization_id, p_b)
            # B starts while pA is still the committed default.
            b = asyncio.create_task(db_manager.set_default_project(str(p_a)))
            assert await _blocked(b)
            await transaction.commit()
        promoted = await b
        assert promoted.id == p_a and promoted.is_default is True
        assert await _committed_defaults(seeded.organization_id) == [p_a]
    finally:
        await delete_seeded_organization(seeded)


async def test_create_and_admin_create_serialize_with_set_default():
    seeded = await _consolidated(await _multi_default_organization())
    try:
        engine = get_transactions_engine()._engine
        for writer in ("create", "admin"):
            async with engine.connect() as a:
                transaction = await a.begin()
                await _hold_lock_and_promote(
                    a, seeded.organization_id, seeded.project_ids[2]
                )
                if writer == "create":
                    task = asyncio.create_task(
                        _dao().create_project(
                            organization_id=seeded.organization_id,
                            name="made-default",
                            is_default=True,
                        )
                    )
                else:
                    task = asyncio.create_task(
                        db_manager.admin_create_project(
                            name="admin-default",
                            org_id=seeded.organization_id,
                            is_default=True,
                        )
                    )
                assert await _blocked(task)
                await transaction.commit()
            created = await task
            created_id = created.scope.project_id if writer == "create" else created.id
            assert await _committed_defaults(seeded.organization_id) == [created_id]
    finally:
        await delete_seeded_organization(seeded)


async def test_053_waits_for_a_step2_promotion():
    seeded = await _multi_default_organization()
    try:
        p_b = seeded.project_ids[2]
        engine = get_transactions_engine()._engine
        async with engine.connect() as a:
            transaction = await a.begin()
            await _hold_lock_and_promote(a, seeded.organization_id, p_b)
            migration = await _migration_task(seeded.organization_id)
            assert await _blocked(migration)
            await transaction.commit()
        counts = await migration
        assert counts["cleared"] == 0
        assert await _committed_defaults(seeded.organization_id) == [p_b]
    finally:
        await delete_seeded_organization(seeded)


async def test_053_waits_for_a_step2_create_with_make_default():
    seeded = await _multi_default_organization()
    try:
        engine = get_transactions_engine()._engine
        async with engine.connect() as a:
            transaction = await a.begin()
            await a.execute(text(_LOCK_SQL), {"o": str(seeded.organization_id)})
            migration = await _migration_task(seeded.organization_id)
            assert await _blocked(migration)
            await transaction.commit()
        await migration
        created = await _dao().create_project(
            organization_id=seeded.organization_id,
            name="after",
            is_default=True,
        )
        assert await _committed_defaults(seeded.organization_id) == [
            created.scope.project_id
        ]
    finally:
        await delete_seeded_organization(seeded)


async def test_default_writer_statement_counts():
    seeded = await _consolidated(await _multi_default_organization())
    try:
        engine = get_transactions_engine()
        with count_statements(engine) as promoted:
            await db_manager.set_default_project(str(seeded.project_ids[2]))
        with count_statements(engine) as created:
            await _dao().create_project(
                organization_id=seeded.organization_id,
                name="c",
                is_default=True,
            )
        with count_statements(engine) as admin_created:
            await db_manager.admin_create_project(
                name="a", org_id=seeded.organization_id, is_default=False
            )
        assert len(promoted) == 2  # step 1: read, clear, set, refresh
        assert (
            len(created) <= 5
        )  # step 1: 6 (lock, resolve, has-default, unset, insert, seed, owner)
        assert len(admin_created) == 2  # step 1: 1 insert (+1 lock, admin-only)
    finally:
        await delete_seeded_organization(seeded)


async def test_admin_routes_cannot_create_a_second_default():
    seeded = await _consolidated(await _multi_default_organization())
    try:
        first = await db_manager.admin_create_project(
            name="one", org_id=seeded.organization_id, is_default=True
        )
        second = await db_manager.admin_create_project(
            name="two", org_id=seeded.organization_id, is_default=True
        )
        assert await _committed_defaults(seeded.organization_id) == [second.id]
        assert first.id != second.id
    finally:
        await delete_seeded_organization(seeded)


# --- no code path writes workspace rows (R7, S-10, S-11, S-21) ---------------- #

import re  # noqa: E402
from contextlib import contextmanager  # noqa: E402

from sqlalchemy import event  # noqa: E402

from oss.src.core.accounts.dtos import (  # noqa: E402
    AdminAccountsCreate,
    AdminOrganizationCreate,
    AdminOrganizationMembershipCreate,
    AdminProjectCreate,
    AdminSimpleAccountsWorkspacesCreate,
    AdminSimpleAccountsWorkspacesMembershipsCreate,
    AdminWorkspaceCreate,
    AdminWorkspaceMembershipCreate,
    EntityRef,
)
from oss.src.core.accounts.service import PlatformAdminAccountsService  # noqa: E402
from oss.tests.pytest.utils.membership_seed import create_user  # noqa: E402

_WORKSPACE_WRITE = re.compile(
    r"^\s*(INSERT\s+INTO|UPDATE|WITH\b.*?\b(INSERT\s+INTO|UPDATE))\s+workspace(s|_members)\b",
    re.I | re.S,
)


# Step 2b: no statement names the workspace tables or the legacy columns at all.
_WORKSPACE_READ = re.compile(
    r"\b(workspaces|workspace_members)\b|\b(projects|meters|p)\.workspace_id\b", re.I
)


@contextmanager
def _workspace_reads():
    """Every statement that names `workspaces`, `workspace_members`,
    `projects.workspace_id` or `meters.workspace_id`."""

    found = []
    sync_engine = get_transactions_engine()._engine.sync_engine

    def _record(conn, cursor, statement, parameters, context, executemany):
        text_ = " ".join(statement.split())
        if _WORKSPACE_READ.search(text_):
            found.append(text_)

    event.listen(sync_engine, "before_cursor_execute", _record)
    try:
        yield found
    finally:
        event.remove(sync_engine, "before_cursor_execute", _record)


@contextmanager
def _workspace_writes():
    """Every statement that writes `workspaces` or `workspace_members`, or writes
    `projects.workspace_id` with a non-NULL value."""

    found = []
    sync_engine = get_transactions_engine()._engine.sync_engine

    def _record(conn, cursor, statement, parameters, context, executemany):
        text_ = " ".join(statement.split())
        if _WORKSPACE_WRITE.search(text_) or re.search(
            r"\b(INSERT INTO|UPDATE) workspace", text_, re.I
        ):
            found.append(text_)
            return
        if re.search(r"\b(INSERT INTO|UPDATE) projects\b", text_, re.I) and (
            "workspace_id" in text_
        ):
            rows = parameters if executemany else [parameters]
            for row in rows:
                values = row.values() if isinstance(row, dict) else row
                if isinstance(row, dict):
                    if row.get("workspace_id") is not None:
                        found.append(text_)
                elif "workspace_id" in text_ and _positional_workspace(text_, values):
                    found.append(text_)

    event.listen(sync_engine, "before_cursor_execute", _record)
    try:
        yield found
    finally:
        event.remove(sync_engine, "before_cursor_execute", _record)


def _positional_workspace(statement, values) -> bool:
    """For a positional INSERT INTO projects (...) VALUES ($1, ...): the value bound to
    the `workspace_id` column, when it is a parameter."""

    match = re.search(r"INSERT INTO projects \(([^)]*)\) VALUES \(([^)]*)\)", statement)
    if not match:
        return False
    columns = [c.strip() for c in match.group(1).split(",")]
    slots = [v.strip() for v in match.group(2).split(",")]
    if "workspace_id" not in columns:
        return False
    slot = slots[columns.index("workspace_id")]
    if slot.upper() == "NULL":
        return False
    index = re.match(r"\$(\d+)", slot)
    values = list(values)
    return bool(index) and values[int(index.group(1)) - 1] is not None


async def _signup_organization():
    from oss.src.services import commoners

    user_id = await create_user(label="signup")
    user = await db_manager.get_user_with_id(user_id=str(user_id))
    organization = await commoners.create_organization(user=user, name="signup-org")
    seeded = SeededOrganization(
        organization_id=organization.id,
        owner_id=user_id,
        workspace_ids=[],
        project_ids=[],
        user_ids={"owner": user_id},
    )
    return seeded


async def test_no_code_path_writes_workspace_rows():
    legacy = await seed_organization(members={"m": "editor"}, workspaces=2)
    joiner = await create_user(label="joiner")
    legacy.extra_user_ids.append(joiner)
    admin = PlatformAdminAccountsService()
    created = []
    try:
        with _workspace_writes() as writes, _workspace_reads() as reads:
            signup = await _signup_organization()
            created.append(signup)
            dao = _dao()
            await dao.create_project(
                organization_id=legacy.organization_id, name="a", is_default=True
            )
            await dao.create_project(
                organization_id=legacy.organization_id, name="b", is_default=False
            )
            await dao.set_member_role(
                organization_id=legacy.organization_id,
                user_id=legacy.user_ids["m"],
                role="viewer",
                must_exist=True,
            )
            await dao.set_member_role(
                organization_id=legacy.organization_id,
                user_id=joiner,
                role="editor",
                join_all_projects=True,
            )
            await dao.set_member_role(
                organization_id=legacy.organization_id,
                user_id=joiner,
                role="admin",
                join_project_ids=[legacy.project_ids[1]],
            )
            await dao.set_member_role(
                organization_id=legacy.organization_id,
                user_id=joiner,
                role="viewer",
                join_all_projects=True,
                must_be_absent=True,
            )
            await dao.transfer_ownership(
                organization_id=legacy.organization_id,
                new_owner_id=legacy.user_ids["m"],
                current_owner_id=legacy.owner_id,
            )
            await db_manager.set_default_project(str(legacy.project_ids[1]))
            await db_manager.admin_create_project(
                name="admin", org_id=legacy.organization_id, is_default=False
            )
            await admin.create_workspace(
                dto=AdminSimpleAccountsWorkspacesCreate(
                    workspace=AdminWorkspaceCreate(
                        name="w",
                        organization_ref=EntityRef(id=str(legacy.organization_id)),
                    )
                )
            )
            await admin.create_workspace_membership(
                dto=AdminSimpleAccountsWorkspacesMembershipsCreate(
                    membership=AdminWorkspaceMembershipCreate(
                        workspace_ref=EntityRef(id=str(legacy.organization_id)),
                        user_ref=EntityRef(id=str(joiner)),
                        role="editor",
                    )
                )
            )
            graph = await admin.create_accounts(
                dto=AdminAccountsCreate(
                    organizations={
                        "org": AdminOrganizationCreate(
                            name="graph-org", owner_user_ref=EntityRef(id=str(joiner))
                        )
                    },
                    workspaces={
                        "wrk": AdminWorkspaceCreate(
                            name="graph-ws", organization_ref=EntityRef(ref="org")
                        )
                    },
                    projects={
                        "prj": AdminProjectCreate(
                            name="graph-prj",
                            organization_ref=EntityRef(ref="org"),
                            workspace_ref=EntityRef(ref="wrk"),
                            is_default=True,
                        )
                    },
                    organization_memberships={
                        "om": AdminOrganizationMembershipCreate(
                            organization_ref=EntityRef(ref="org"),
                            user_ref=EntityRef(id=str(joiner)),
                            role="owner",
                        )
                    },
                    workspace_memberships={
                        "wm": AdminWorkspaceMembershipCreate(
                            workspace_ref=EntityRef(ref="wrk"),
                            user_ref=EntityRef(id=str(joiner)),
                            role="owner",
                        )
                    },
                )
            )
            graph_org = UUID(graph.accounts[0].organizations["org"].id)
            created.append(
                SeededOrganization(
                    organization_id=graph_org,
                    owner_id=joiner,
                    workspace_ids=[],
                    project_ids=[],
                    user_ids={},
                )
            )
        assert writes == []
        assert reads == []
    finally:
        for seeded in created:
            await delete_seeded_organization(seeded)
        await delete_seeded_organization(legacy)


async def test_remove_member_leaves_legacy_workspace_rows_alone():
    legacy = await seed_organization(members={"m": "editor"}, workspaces=2)
    try:
        email = (
            await fetch_all(
                "SELECT email FROM users WHERE id = :u", {"u": legacy.user_ids["m"]}
            )
        )[0]["email"]
        with _workspace_reads() as reads:
            await _dao().remove_member(
                organization_id=legacy.organization_id, email=email
            )
        assert reads == []
        # Step 2b: the stale legacy row stays; nothing reads it, and step 3 drops it.
        left = await fetch_all(
            "SELECT 1 FROM workspace_members WHERE user_id = :u",
            {"u": legacy.user_ids["m"]},
        )
        assert left != []
        assert (
            await fetch_all(
                "SELECT 1 FROM organization_members WHERE user_id = :u "
                "AND organization_id = :o",
                {"u": legacy.user_ids["m"], "o": legacy.organization_id},
            )
            == []
        )
    finally:
        await delete_seeded_organization(legacy)


async def test_signup_creates_no_workspace_and_a_null_workspace_project():
    seeded = await _signup_organization()
    try:
        workspaces = await fetch_all(
            "SELECT 1 FROM workspaces WHERE organization_id = :o",
            {"o": seeded.organization_id},
        )
        projects = await fetch_all(
            "SELECT workspace_id, is_default FROM projects WHERE organization_id = :o",
            {"o": seeded.organization_id},
        )
        members = await fetch_all(
            "SELECT 1 FROM workspace_members WHERE user_id = :u",
            {"u": seeded.owner_id},
        )
        assert workspaces == [] and members == []
        assert [(p["workspace_id"], p["is_default"]) for p in projects] == [
            (None, True)
        ]
    finally:
        await delete_seeded_organization(seeded)


async def test_create_project_defaults_are_organization_wide():
    seeded = await _multi_default_organization()
    try:
        created = await _dao().create_project(
            organization_id=seeded.organization_id, name="new", is_default=True
        )
        assert await _committed_defaults(seeded.organization_id) == [
            created.scope.project_id
        ]
        assert created.scope.workspace_id == seeded.organization_id
        other = await _dao().create_project(
            organization_id=seeded.organization_id, name="other", is_default=False
        )
        assert other.scope.is_default is False
        rows = await fetch_all(
            "SELECT workspace_id FROM projects WHERE id = ANY(CAST(:p AS uuid[]))",
            {"p": [created.scope.project_id, other.scope.project_id]},
        )
        assert [r["workspace_id"] for r in rows] == [None, None]
    finally:
        await delete_seeded_organization(seeded)


async def test_create_project_is_the_default_of_an_organization_without_one():
    seeded = await _no_default_organization()
    try:
        created = await _dao().create_project(
            organization_id=seeded.organization_id, name="new", is_default=False
        )
        assert created.scope.is_default is True
    finally:
        await delete_seeded_organization(seeded)


async def test_admin_graph_answers_the_organization_for_workspaces():
    legacy = await seed_organization(members={"owner": "owner"})
    try:
        before = await fetch_all(
            "SELECT id FROM workspaces WHERE organization_id = :o",
            {"o": legacy.organization_id},
        )
        response = await PlatformAdminAccountsService().create_workspace(
            dto=AdminSimpleAccountsWorkspacesCreate(
                workspace=AdminWorkspaceCreate(
                    name="w",
                    organization_ref=EntityRef(id=str(legacy.organization_id)),
                )
            )
        )
        workspace = response.accounts[0].workspaces["wrk"]
        assert workspace.id == workspace.organization_id == str(legacy.organization_id)
        after = await fetch_all(
            "SELECT id FROM workspaces WHERE organization_id = :o",
            {"o": legacy.organization_id},
        )
        assert after == before
        projects = await fetch_all(
            "SELECT id FROM projects WHERE organization_id = :o",
            {"o": legacy.organization_id},
        )
        assert [p["id"] for p in projects] == legacy.project_ids  # no project made
    finally:
        await delete_seeded_organization(legacy)


async def test_admin_graph_workspace_membership_answers_the_organization_membership():
    legacy = await seed_organization(members={"m": "editor"})
    outsider = await create_user(label="outsider")
    legacy.extra_user_ids.append(outsider)
    service = PlatformAdminAccountsService()
    try:
        row = (
            await fetch_all(
                "SELECT id FROM organization_members WHERE user_id = :u",
                {"u": legacy.user_ids["m"]},
            )
        )[0]
        from oss.src.core.accounts.errors import AdminWorkspaceNotFoundError

        # Step 2b: a legacy workspace id is unknown.
        with pytest.raises(AdminWorkspaceNotFoundError):
            await service.create_workspace_membership(
                dto=AdminSimpleAccountsWorkspacesMembershipsCreate(
                    membership=AdminWorkspaceMembershipCreate(
                        workspace_ref=EntityRef(id=str(legacy.workspace_ids[0])),
                        user_ref=EntityRef(id=str(legacy.user_ids["m"])),
                        role="viewer",
                    )
                )
            )
        for ref in (legacy.organization_id,):
            response = await service.create_workspace_membership(
                dto=AdminSimpleAccountsWorkspacesMembershipsCreate(
                    membership=AdminWorkspaceMembershipCreate(
                        workspace_ref=EntityRef(id=str(ref)),
                        user_ref=EntityRef(id=str(legacy.user_ids["m"])),
                        role="viewer",
                    )
                )
            )
            membership = response.accounts[0].workspace_memberships["mem"]
            assert membership.id == str(row["id"])
            assert membership.workspace_id == str(legacy.organization_id)
            assert membership.role == "editor"  # the organization role; nothing written
        from oss.src.core.accounts.errors import AdminMembershipNotFoundError

        with pytest.raises(AdminMembershipNotFoundError):
            await service.create_workspace_membership(
                dto=AdminSimpleAccountsWorkspacesMembershipsCreate(
                    membership=AdminWorkspaceMembershipCreate(
                        workspace_ref=EntityRef(id=str(legacy.organization_id)),
                        user_ref=EntityRef(id=str(outsider)),
                        role="viewer",
                    )
                )
            )
    finally:
        await delete_seeded_organization(legacy)


async def test_write_statement_counts_drop():
    legacy = await seed_organization(members={"m": "editor"}, workspaces=2)
    joiner = await create_user(label="joiner")
    legacy.extra_user_ids.append(joiner)
    created = []
    engine = get_transactions_engine()
    try:
        with count_statements(engine) as signup:
            created.append(await _signup_organization())
        with count_statements(engine) as joined:
            await _dao().set_member_role(
                organization_id=legacy.organization_id,
                user_id=joiner,
                role="editor",
                join_all_projects=True,
            )
        with count_statements(engine) as transferred:
            await _dao().transfer_ownership(
                organization_id=legacy.organization_id,
                new_owner_id=legacy.user_ids["m"],
                current_owner_id=legacy.owner_id,
            )
        with count_statements(engine) as made:
            await _dao().create_project(
                organization_id=legacy.organization_id, name="c", is_default=False
            )

        # Step 1 sent, per path: signup 2 more writes (workspace, workspace member);
        # set_member_role(join_all) 8 (lock, owner, row, upsert, update projects,
        # insert projects, update and insert workspace rows) -> 6; transfer 2 more for
        # the two workspace promotions and one read + 2 updates per shared workspace;
        # create_project 6 (lock, resolve workspace, has-default, unset, insert,
        # seed, owner = 7 with make_default) -> 4.
        assert not any(
            re.search(r"\b(INSERT INTO|UPDATE) workspace", s, re.I) for s in signup
        ), signup
        assert len(joined) == 6
        assert not any(
            re.search(r"\b(INSERT INTO|UPDATE) workspace", s, re.I) for s in transferred
        ), transferred
        assert len(made) == 4
    finally:
        for seeded in created:
            await delete_seeded_organization(seeded)
        await delete_seeded_organization(legacy)


# --- responses per D6, links, the admin notice, admin aliases (Task 5) --------- #

import json  # noqa: E402
import os  # noqa: E402
import subprocess  # noqa: E402
import sys  # noqa: E402
from pathlib import Path  # noqa: E402
from types import SimpleNamespace  # noqa: E402

# Optional: the API directory of the step-1 code (feat/m4b-workspace-accept) checked out
# elsewhere; the comparisons with the step-1 helpers skip without it.
_STEP1_API = (
    Path(os.environ["AGENTA_TESTS_STEP1_API"])
    if os.environ.get("AGENTA_TESTS_STEP1_API")
    else None
)


def _step1(code: str):
    """Run `code` against the same database with the step-1 code (captured from
    feat/m4b-workspace-accept); it prints one JSON value."""

    if _STEP1_API is None or not _STEP1_API.exists():
        pytest.skip("AGENTA_TESTS_STEP1_API (the step-1 code) is not set")
    from oss.src.utils.env import env

    environment = {
        **os.environ,
        "PYTHONPATH": str(_STEP1_API),
        "POSTGRES_URI_CORE": env.postgres.uri_core,
    }
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=_STEP1_API,
        env=environment,
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert result.returncode == 0, result.stderr[-3000:]
    return json.loads(result.stdout.strip().splitlines()[-1])


async def _null_type_and_default_type_organization():
    """Two workspaces with different project members: the `default`-type one created
    second, a NULL-type one created first. A NULL type must not sort first."""

    seeded = await seed_organization(
        members={"a": "editor", "b": "viewer"}, workspaces=2
    )
    await execute(
        "UPDATE workspaces SET type = NULL, created_at = now() - interval '1 day' "
        "WHERE id = :w",
        {"w": seeded.workspace_ids[0]},
    )
    await execute(
        "DELETE FROM project_members WHERE project_id = :p AND user_id = :u",
        {"p": seeded.project_ids[1], "u": seeded.user_ids["b"]},
    )
    return seeded


async def _null_defaults_in_the_default_workspace():
    seeded = await seed_organization(members={"a": "editor"}, workspaces=1)
    null_default = await _add_project(
        organization_id=seeded.organization_id,
        workspace_id=seeded.workspace_ids[0],
        is_default=None,
    )
    await execute(
        "INSERT INTO project_members (id, user_id, project_id, role, created_at, "
        "updated_at) VALUES (gen_random_uuid(), :u, :p, 'viewer', now(), now())",
        {"u": seeded.owner_id, "p": null_default},
    )
    return seeded, null_default


async def test_org_details_list_the_members_of_the_organization_default():
    fixtures = [
        await _null_type_and_default_type_organization(),
        (await _null_defaults_in_the_default_workspace())[0],
        await _no_default_organization(),
    ]
    try:
        engine = get_transactions_engine()
        for seeded in fixtures:
            organization_id = str(seeded.organization_id)
            with count_statements(engine) as statements:
                project = await db_manager.fetch_org_details_project(organization_id)
            assert len(statements) == 1
            # Step 2b: the project the member routes use (the organization default,
            # else its oldest project); no workspace row decides.
            expected = await fetch_all(
                "SELECT id FROM projects WHERE organization_id = :o "
                "ORDER BY is_default IS TRUE DESC, created_at ASC NULLS LAST, id ASC "
                "LIMIT 1",
                {"o": seeded.organization_id},
            )
            assert project.id == expected[0]["id"], organization_id
            details = await db_manager.get_org_details(
                await db_manager.get_organization(organization_id)
            )
            listed = {m["user"]["id"] for m in details["default_workspace"]["members"]}
            members = {
                str(row["user_id"])
                for row in await fetch_all(
                    "SELECT user_id FROM project_members WHERE project_id = :p",
                    {"p": project.id},
                )
            }
            # No invitation is pending in these fixtures: exactly the project's members.
            assert members == listed, organization_id
    finally:
        for seeded in fixtures:
            await delete_seeded_organization(seeded)


async def test_org_details_answer_the_organization():
    seeded = await seed_organization(members={"m": "editor"}, workspaces=2)
    try:
        organization = await db_manager.get_organization(str(seeded.organization_id))
        engine = get_transactions_engine()
        with count_statements(engine) as statements:
            details = await db_manager.get_org_details(organization)
        workspace = details["default_workspace"]
        assert details["workspaces"] == [str(seeded.organization_id)]
        assert workspace["id"] == str(seeded.organization_id)
        assert workspace["name"] == organization.name
        assert workspace["type"] == "default"
        roles = {
            m["user"]["id"]: m["roles"][0]["role_name"] for m in workspace["members"]
        }
        assert roles == {
            str(seeded.owner_id): "owner",
            str(seeded.user_ids["m"]): "editor",
        }
        # Step 1: 5 statements for a legacy organization (workspace, workspace project,
        # members, invitations, workspace list); step 2: project, invitations, members.
        assert len(statements) == 3
        empty = await seed_organization(
            members={"owner": "owner"}, workspaces=0, projects_per_workspace=0
        )
        try:
            details = await db_manager.get_org_details(
                await db_manager.get_organization(str(empty.organization_id))
            )
            # Design D6: the organization alias, with no members.
            assert details["default_workspace"]["id"] == str(empty.organization_id)
            assert details["default_workspace"]["members"] == []
            assert details["workspaces"] == [str(empty.organization_id)]
        finally:
            await delete_seeded_organization(empty)
    finally:
        await delete_seeded_organization(seeded)


async def test_org_details_list_an_invitation_of_another_project():
    # The organization's default moved to a new project without a workspace; an
    # invitation stored there is listed although the details list workspace 0's members.
    seeded = await seed_organization(members={"m": "editor"}, workspaces=2)
    try:
        moved = await _add_project(
            organization_id=seeded.organization_id, workspace_id=None, is_default=False
        )
        email = f"pending-{uuid4().hex[:10]}@test.agenta.ai"
        for project_id, used in ((moved, False), (seeded.project_ids[1], True)):
            await execute(
                "INSERT INTO project_invitations (id, token, email, used, role, "
                "project_id, expiration_date, created_at) VALUES (gen_random_uuid(), "
                ":t, :e, :u, 'viewer', :p, now() + interval '1 day', now())",
                {"t": uuid4().hex, "e": email, "u": used, "p": project_id},
            )
        organization = await db_manager.get_organization(str(seeded.organization_id))
        details = await db_manager.get_org_details(organization)
        pending = [
            m["user"]
            for m in details["default_workspace"]["members"]
            if m["user"]["email"] == email
        ]
        assert [user["status"] for user in pending] == ["pending"]
    finally:
        await delete_seeded_organization(seeded)


async def test_project_list_answers_the_organization():
    seeded = await seed_organization(members={"m": "editor"}, workspaces=2)
    try:
        name = (
            await fetch_all(
                "SELECT name FROM organizations WHERE id = :o",
                {"o": seeded.organization_id},
            )
        )[0]["name"]
        engine = get_transactions_engine()
        with count_statements(engine) as statements:
            rows = await _dao().list_membership_rows(user_id=seeded.user_ids["m"])
        mine = [r for r in rows if r.summary.organization_id == seeded.organization_id]
        assert len(mine) == 2 and len(statements) == 1
        for row in mine:
            assert row.summary.workspace_id == seeded.organization_id
            assert row.summary.workspace_name == name
        row = await _dao().fetch_membership_row(
            user_id=seeded.user_ids["m"], project_id=seeded.project_ids[1]
        )
        assert row.summary.workspace_id == seeded.organization_id
        listed = await _dao().list_projects(organization_ids=[seeded.organization_id])
        assert {p.workspace_id for p in listed} == {seeded.organization_id}
    finally:
        await delete_seeded_organization(seeded)


class _Mailer:
    def __init__(self):
        self.sent = []

    async def send_email(self, **kwargs):
        self.sent.append(kwargs)
        return True


async def test_accept_sends_the_admin_notice_to_organization_admins(monkeypatch):
    from oss.src.services import organization_service

    seeded = await seed_organization(
        members={"a1": "admin", "a2": "admin", "e": "editor"}, workspaces=0
    )
    newcomer = await create_user(label="newcomer")
    seeded.extra_user_ids.append(newcomer)
    mailer = _Mailer()
    monkeypatch.setattr(organization_service, "emailing", mailer)
    try:
        await execute(
            "INSERT INTO organization_members (id, user_id, organization_id, role, "
            "created_at, updated_at) VALUES (gen_random_uuid(), :u, :o, 'viewer', now(), "
            "now())",
            {"u": newcomer, "o": seeded.organization_id},
        )
        user = await db_manager.get_user_with_id(user_id=str(newcomer))
        engine = get_transactions_engine()
        with count_statements(engine) as statements:
            await organization_service.notify_org_admin_invitation(
                organization_id=seeded.organization_id,
                project_id=seeded.project_ids[0],
                user=user,
            )
        emails = {
            (await fetch_all("SELECT email FROM users WHERE id = :u", {"u": u}))[0][
                "email"
            ]
            for u in (seeded.owner_id, seeded.user_ids["a1"], seeded.user_ids["a2"])
        }
        assert {m["to_email"] for m in mailer.sent} == emails
        assert len(mailer.sent) == 3 and len(statements) == 1
        link = f"/m/w/{seeded.organization_id}/p/{seeded.project_ids[0]}/settings?tab=workspace"
        assert all(link in m["call_to_action"] for m in mailer.sent)
    finally:
        await delete_seeded_organization(seeded)


async def test_admin_delete_of_a_workspace_alias_deletes_nothing():
    from oss.src.core.accounts.dtos import (
        AdminAccountsDelete,
        AdminAccountsDeleteTarget,
    )
    from oss.src.core.accounts.errors import AdminWorkspaceIsOrganizationError

    seeded = await seed_organization(members={"m": "editor"}, workspaces=0)
    service = PlatformAdminAccountsService()
    try:
        with pytest.raises(AdminWorkspaceIsOrganizationError):
            await service.delete_workspace(workspace_id=str(seeded.organization_id))
        with pytest.raises(AdminWorkspaceIsOrganizationError):
            await service.delete_accounts(
                dto=AdminAccountsDelete(
                    target=AdminAccountsDeleteTarget(
                        workspace_ids=[str(seeded.organization_id)]
                    ),
                    dry_run=False,
                )
            )
        assert await fetch_all(
            "SELECT 1 FROM organizations WHERE id = :o", {"o": seeded.organization_id}
        )
        projects = await fetch_all(
            "SELECT id FROM projects WHERE organization_id = :o",
            {"o": seeded.organization_id},
        )
        assert [p["id"] for p in projects] == seeded.project_ids
    finally:
        await delete_seeded_organization(seeded)


async def test_admin_delete_of_a_membership_alias_removes_the_member(monkeypatch):
    from oss.src.core.accounts.errors import AdminOwnerProtectedError
    from oss.src.core.accounts import service as accounts_module

    import oss.src.core.memberships.service as memberships_module
    from oss.src.core.memberships.dtos import MembershipPolicy
    from oss.src.core.memberships.service import MembershipsService

    monkeypatch.setattr(accounts_module, "is_ee", lambda: True)
    monkeypatch.setattr(
        memberships_module,
        "_memberships_service",
        MembershipsService(
            memberships_dao=_dao(), policy=MembershipPolicy.PROJECT_ROWS
        ),
    )
    seeded = await seed_organization(members={"m": "editor"}, workspaces=0)
    service = PlatformAdminAccountsService()
    try:
        rows = {
            row["user_id"]: row["id"]
            for row in await fetch_all(
                "SELECT id, user_id FROM organization_members WHERE organization_id = :o",
                {"o": seeded.organization_id},
            )
        }
        with pytest.raises(AdminOwnerProtectedError):
            await service.delete_workspace_membership(
                workspace_id=str(seeded.organization_id),
                membership_id=str(rows[seeded.owner_id]),
            )
        response = await service.delete_workspace_membership(
            workspace_id=str(seeded.organization_id),
            membership_id=str(rows[seeded.user_ids["m"]]),
        )
        assert response.deleted.workspace_memberships[0].id == str(
            rows[seeded.user_ids["m"]]
        )
        left = await fetch_all(
            "SELECT 1 FROM organization_members WHERE user_id = :u",
            {"u": seeded.user_ids["m"]},
        )
        assert left == []
    finally:
        await delete_seeded_organization(seeded)


async def test_admin_alias_deletes_on_step1_code_change_nothing():
    seeded = await seed_organization(members={"m": "editor"}, workspaces=0)
    try:
        membership = (
            await fetch_all(
                "SELECT id FROM organization_members WHERE user_id = :u",
                {"u": seeded.user_ids["m"]},
            )
        )[0]["id"]
        code = f"""
import asyncio, json
from oss.src.core.accounts.service import PlatformAdminAccountsService
from oss.src.core.accounts import service as accounts_module
accounts_module.is_ee = lambda: True

async def main():
    service = PlatformAdminAccountsService()
    out = []
    for call in (
        lambda: service.delete_workspace(workspace_id="{seeded.organization_id}"),
        lambda: service.delete_workspace_membership(
            workspace_id="{seeded.organization_id}", membership_id="{membership}"
        ),
    ):
        try:
            await call()
            out.append("deleted")
        except Exception as exc:
            out.append(type(exc).__name__)
    print(json.dumps(out))

asyncio.run(main())
"""
        assert _step1(code) == [
            "AdminWorkspaceNotFoundError",
            "AdminMembershipNotFoundError",
        ]
        assert await fetch_all(
            "SELECT 1 FROM organization_members WHERE id = :m", {"m": membership}
        )
    finally:
        await delete_seeded_organization(seeded)


async def test_admin_delete_of_a_legacy_workspace_deletes_nothing():
    from oss.src.core.accounts.errors import AdminWorkspaceNotFoundError

    seeded = await seed_organization(members={"m": "editor"}, workspaces=2)
    try:
        # Step 2b: a legacy workspace id is unknown; its row and projects stay.
        with pytest.raises(AdminWorkspaceNotFoundError):
            await PlatformAdminAccountsService().delete_workspace(
                workspace_id=str(seeded.workspace_ids[1])
            )
        assert await fetch_all(
            "SELECT 1 FROM workspaces WHERE id = :w", {"w": seeded.workspace_ids[1]}
        )
        for project_id in seeded.project_ids:
            assert await fetch_all(
                "SELECT 1 FROM projects WHERE id = :p", {"p": project_id}
            )
    finally:
        await delete_seeded_organization(seeded)


def test_session_link_uses_the_organization_id():
    from oss.src.apis.fastapi.sessions.utils import current_session_response

    organization_id, project_id, session_id = uuid4(), uuid4(), str(uuid4())
    stream = SimpleNamespace(
        session_id=session_id,
        name="s",
        project_id=project_id,
        references=[SimpleNamespace(key="workflow", id=uuid4())],
    )
    # request.state.workspace_id is the organization id in every auth branch (S-7).
    response = current_session_response(
        stream=stream, workspace_id=organization_id, web_url="https://app.example.com"
    )
    assert (
        f"/m/w/{organization_id}/p/{project_id}/sessions/{session_id}" in response.url
    )
