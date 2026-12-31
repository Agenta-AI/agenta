"""The drive SQL of the sharing and workflows DAOs on the real database: the share write
of an agent's drives, the private write of its own drive, the own drive compare under the
agent lock, and the agents that use a set of drives (the share disclosure).

Every test seeds its own organization; the organization delete in `finally` cascades to
every row written here.
"""

import asyncio
import json
from contextlib import asynccontextmanager
from typing import Optional
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text

import oss.src.models.db_models  # noqa: F401  (the ORM tables the DAOs join)
from oss.src.core.sharing.dtos import AccessPolicy, AgentReadScope, Visibility
from oss.src.core.sharing.types import SharingConflict
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.src.dbs.postgres.sharing.dao import SharingDAO
from oss.src.dbs.postgres.workflows.dao import WorkflowsDAO
from oss.src.dbs.postgres.workflows.dbes import (
    WorkflowArtifactDBE,
    WorkflowRevisionDBE,
    WorkflowVariantDBE,
)
from oss.tests.pytest.utils.membership_seed import (
    delete_seeded_organization,
    execute,
    fetch_all,
    seed_organization,
)


pytestmark = pytest.mark.integration


@asynccontextmanager
async def seeded(*labels: str):
    org = await seed_organization(members={label: "editor" for label in labels})
    try:
        yield org
    finally:
        await delete_seeded_organization(org)


def _private(user_id: UUID) -> AccessPolicy:
    return AccessPolicy(visibility=Visibility.PRIVATE, owner_user_id=user_id)


def _shared(user_id: Optional[UUID] = None) -> AccessPolicy:
    return AccessPolicy(visibility=Visibility.PROJECT, owner_user_id=user_id)


async def _agent(
    project_id: UUID,
    *,
    name: str,
    policy: Optional[AccessPolicy] = None,
    agent_config: Optional[dict] = None,
) -> UUID:
    """An agent artifact with one variant and one revision, whose data holds
    `agent_config` as `parameters.agent`."""

    artifact_id, variant_id = uuid4(), uuid4()
    slug = f"agent-{artifact_id.hex[:12]}"
    await execute(
        "INSERT INTO workflow_artifacts (project_id, id, slug, name) "
        "VALUES (:p, :a, :s, :n)",
        {"p": project_id, "a": artifact_id, "s": slug, "n": name},
    )
    await execute(
        "INSERT INTO workflow_variants (project_id, artifact_id, id, slug) "
        "VALUES (:p, :a, :v, :s)",
        {"p": project_id, "a": artifact_id, "v": variant_id, "s": f"{slug}.default"},
    )
    data = {"parameters": {"agent": agent_config or {}}}
    await execute(
        "INSERT INTO workflow_revisions (project_id, artifact_id, variant_id, id, "
        "slug, author, flags, data) VALUES (:p, :a, :v, :r, :s, :p, "
        "CAST('{\"is_agent\": true}' AS jsonb), CAST(:d AS json))",
        {
            "p": project_id,
            "a": artifact_id,
            "v": variant_id,
            "r": uuid4(),
            "s": f"{slug}.r1",
            "d": json.dumps(data),
        },
    )
    if policy is not None:
        await execute(
            "INSERT INTO agent_access (project_id, artifact_id, visibility, "
            "owner_user_id) VALUES (:p, :a, :v, :o)",
            {
                "p": project_id,
                "a": artifact_id,
                "v": policy.visibility.value,
                "o": policy.owner_user_id,
            },
        )
    return artifact_id


async def _variant(artifact_id: UUID, project_id: UUID, *, agent_config: dict):
    variant_id = uuid4()
    await execute(
        "INSERT INTO workflow_variants (project_id, artifact_id, id, slug) "
        "VALUES (:p, :a, :v, :s)",
        {"p": project_id, "a": artifact_id, "v": variant_id, "s": f"v-{variant_id}"},
    )
    await execute(
        "INSERT INTO workflow_revisions (project_id, artifact_id, variant_id, id, "
        "slug, author, flags, data) VALUES (:p, :a, :v, :r, :s, :p, "
        "CAST('{\"is_agent\": true}' AS jsonb), CAST(:d AS json))",
        {
            "p": project_id,
            "a": artifact_id,
            "v": variant_id,
            "r": uuid4(),
            "s": f"r-{variant_id}",
            "d": json.dumps({"parameters": {"agent": agent_config}}),
        },
    )


async def _drive(
    project_id: UUID,
    *,
    slug: str,
    policy: Optional[AccessPolicy] = None,
    agent_id: Optional[UUID] = None,
) -> UUID:
    mount_id = uuid4()
    await execute(
        "INSERT INTO mounts (project_id, id, slug, name, agent_id, storage_prefix) "
        "VALUES (:p, :id, :s, :s, :a, :prefix)",
        {
            "p": project_id,
            "id": mount_id,
            "s": slug,
            "a": str(agent_id) if agent_id is not None else None,
            "prefix": f"test/{mount_id}",
        },
    )
    if policy is not None:
        await execute(
            "INSERT INTO mount_visibility (project_id, mount_id, visibility, "
            "owner_user_id) VALUES (:p, :m, :v, :o)",
            {
                "p": project_id,
                "m": mount_id,
                "v": policy.visibility.value,
                "o": policy.owner_user_id,
            },
        )
    return mount_id


async def _visibility(project_id: UUID, mount_id: UUID):
    rows = await fetch_all(
        "SELECT visibility, owner_user_id FROM mount_visibility "
        "WHERE project_id = :p AND mount_id = :m",
        {"p": project_id, "m": mount_id},
    )
    return (rows[0]["visibility"], rows[0]["owner_user_id"]) if rows else None


def _sharing() -> SharingDAO:
    return SharingDAO(engine=get_transactions_engine())


def _workflows() -> WorkflowsDAO:
    return WorkflowsDAO(
        engine=get_transactions_engine(),
        ArtifactDBE=WorkflowArtifactDBE,
        VariantDBE=WorkflowVariantDBE,
        RevisionDBE=WorkflowRevisionDBE,
    )


async def test_sharing_writes_a_row_for_a_drive_without_one():
    async with seeded("alice") as org:
        project_id = org.project_ids[0]
        alice = org.user_ids["alice"]
        other = await _agent(project_id, name="Other", policy=_private(alice))
        agent = await _agent(project_id, name="Quote", policy=_private(alice))
        legacy = await _drive(project_id, slug="other-files", agent_id=other)
        notes = await _drive(project_id, slug="notes", policy=_private(alice))
        prices = await _drive(project_id, slug="prices", policy=_shared())

        result = await _sharing().set_agent_policy(
            project_id=project_id,
            artifact_id=agent,
            expected=_private(alice),
            policy=_shared(alice),
            user_id=alice,
            share_mount_ids=[legacy, notes, prices],
        )

        assert result.drives_made_shared == ["notes", "other-files"]
        assert await _visibility(project_id, legacy) == ("project", alice)
        assert await _visibility(project_id, notes) == ("project", alice)
        assert await _visibility(project_id, prices) == ("project", None)


async def test_a_changed_own_drive_row_conflicts_under_the_lock():
    async with seeded("alice") as org:
        project_id = org.project_ids[0]
        alice = org.user_ids["alice"]
        agent = await _agent(project_id, name="Quote", policy=_shared(alice))
        await _drive(project_id, slug="quote-files", agent_id=agent)
        assert (
            await _sharing().fetch_agent_drive_policy(
                project_id=project_id, artifact_id=agent
            )
            is None
        )
        # A concurrent writer (the release 2 migration) gives the own drive its row.
        own = (
            await fetch_all(
                "SELECT id FROM mounts WHERE project_id = :p AND slug = 'quote-files'",
                {"p": project_id},
            )
        )[0]["id"]
        await execute(
            "INSERT INTO mount_visibility (project_id, mount_id, visibility, "
            "owner_user_id) VALUES (:p, :m, 'project', :o)",
            {"p": project_id, "m": own, "o": alice},
        )

        with pytest.raises(SharingConflict):
            await _sharing().set_agent_policy(
                project_id=project_id,
                artifact_id=agent,
                expected=_shared(alice),
                policy=_private(alice),
                user_id=alice,
                check_agent_drive=True,
                expected_agent_drive_policy=None,
            )
        assert await _sharing().fetch_agent_drive_policy(
            project_id=project_id, artifact_id=agent
        ) == _shared(alice)
        policy = await _sharing().fetch_agent_policy(
            project_id=project_id, artifact_id=agent
        )
        assert policy == _shared(alice)


async def test_making_private_makes_the_own_drive_private():
    async with seeded("alice") as org:
        project_id = org.project_ids[0]
        alice = org.user_ids["alice"]
        agent = await _agent(project_id, name="Quote", policy=_shared(alice))
        own = await _drive(
            project_id, slug="quote-files", policy=_shared(alice), agent_id=agent
        )
        prices = await _drive(project_id, slug="prices", policy=_shared())

        result = await _sharing().set_agent_policy(
            project_id=project_id,
            artifact_id=agent,
            expected=_shared(alice),
            policy=_private(alice),
            user_id=alice,
            private_mount_ids=[own],
            check_agent_drive=True,
            expected_agent_drive_policy=_shared(alice),
        )

        assert result.drives_made_shared == []
        assert await _visibility(project_id, own) == ("private", alice)
        assert await _visibility(project_id, prices) == ("project", None)


async def test_other_agents_using_a_drive_include_hidden_ones():
    async with seeded("alice", "bob") as org:
        project_id = org.project_ids[0]
        alice, bob = org.user_ids["alice"], org.user_ids["bob"]
        agent = await _agent(project_id, name="Quote", policy=_shared(alice))
        await _drive(
            project_id, slug="quote-files", policy=_shared(alice), agent_id=agent
        )
        assert not await _workflows().has_other_agents_using_drives(
            project_id=project_id, artifact_id=agent, slugs=["quote-files"]
        )
        await _agent(
            project_id,
            name="Hidden",
            policy=_private(bob),
            agent_config={"drives": [{"slug": "quote-files"}], "home_drive": None},
        )
        assert await _workflows().has_other_agents_using_drives(
            project_id=project_id, artifact_id=agent, slugs=["quote-files"]
        )


async def test_the_agents_that_use_a_drive():
    async with seeded("alice", "bob") as org:
        project_id = org.project_ids[0]
        alice, bob = org.user_ids["alice"], org.user_ids["bob"]
        sharer = await _agent(
            project_id,
            name="Sharer",
            policy=_private(alice),
            agent_config={"drives": [{"slug": "notes"}], "home_drive": "notes"},
        )
        await _agent(
            project_id,
            name="Lister",
            policy=_private(alice),
            agent_config={"drives": [{"slug": "notes"}], "home_drive": None},
        )
        await _drive(project_id, slug="notes", policy=_private(alice))
        legacy = await _agent(project_id, name="Legacy", policy=_private(alice))
        await _drive(project_id, slug="legacy-files", agent_id=legacy)
        # Another variant of it states `drives`; its legacy variant still uses the drive.
        await _variant(legacy, project_id, agent_config={"drives": []})
        # A release 1 revision names the legacy drive by its reserved slug.
        await _agent(
            project_id,
            name="Reserved",
            policy=_private(alice),
            agent_config={
                "drives": [{"slug": f"__ag__agent__{legacy}__default"}],
                "home_drive": None,
            },
        )
        await _agent(
            project_id,
            name="Hidden",
            policy=_private(bob),
            agent_config={"drives": [{"slug": "notes"}], "home_drive": None},
        )
        await _agent(
            project_id,
            name="Unrelated",
            agent_config={"drives": [{"slug": "prices"}], "home_drive": None},
        )
        await _agent(project_id, name="Null", agent_config={"drives": None})

        names = await _workflows().fetch_agents_using_drives(
            project_id=project_id,
            artifact_id=sharer,
            slugs=["notes", "legacy-files"],
            read_scope=AgentReadScope(owner_user_id=alice),
        )

        assert names == ["Legacy", "Lister", "Reserved"]


async def test_the_agents_that_use_each_drive():
    async with seeded("alice", "bob") as org:
        project_id = org.project_ids[0]
        alice, bob = org.user_ids["alice"], org.user_ids["bob"]
        await _drive(project_id, slug="notes", policy=_shared())
        lister = await _agent(
            project_id,
            name="Lister",
            agent_config={"drives": [{"slug": "notes"}], "home_drive": None},
        )
        own = await _agent(project_id, name="Own", policy=_private(alice))
        await _drive(project_id, slug="own-files", agent_id=own)
        reserved = await _agent(
            project_id,
            name="Reserved",
            agent_config={
                "drives": [
                    {"slug": "notes"},
                    {"slug": f"__ag__agent__{own}__default"},
                ],
                "home_drive": None,
            },
        )
        await _agent(
            project_id,
            name="Hidden",
            policy=_private(bob),
            agent_config={"drives": [{"slug": "notes"}], "home_drive": None},
        )
        await _drive(project_id, slug="unused", policy=_shared())

        used_by = await _workflows().fetch_drives_used_by(
            project_id=project_id,
            slugs=["notes", "own-files", "unused"],
            read_scope=AgentReadScope(owner_user_id=alice),
        )

        assert used_by == {
            "notes": [lister, reserved],
            "own-files": [own, reserved],
        }


async def test_sharing_refuses_a_drive_whose_agent_changed_owner():
    """The decision saw the drive's agent private to alice; it was transferred to bob
    before the write. The write locks that agent, sees bob, and conflicts."""
    async with seeded("alice", "bob") as org:
        project_id = org.project_ids[0]
        alice, bob = org.user_ids["alice"], org.user_ids["bob"]
        other = await _agent(project_id, name="Other", policy=_private(bob))
        agent = await _agent(project_id, name="Quote", policy=_private(alice))
        legacy = await _drive(project_id, slug="other-files", agent_id=other)

        with pytest.raises(SharingConflict):
            await _sharing().set_agent_policy(
                project_id=project_id,
                artifact_id=agent,
                expected=_private(alice),
                policy=_shared(alice),
                user_id=alice,
                share_mount_ids=[legacy],
            )
        assert await _visibility(project_id, legacy) is None
        assert await _sharing().fetch_agent_policy(
            project_id=project_id, artifact_id=agent
        ) == _private(alice)


async def test_sharing_waits_for_a_transfer_and_reads_the_new_owner():
    """A transfer of the drive's agent holds its lock when the share write starts. The
    write waits, then reads the owner after the transfer committed, and conflicts."""
    async with seeded("alice", "bob") as org:
        project_id = org.project_ids[0]
        alice, bob = org.user_ids["alice"], org.user_ids["bob"]
        other = await _agent(project_id, name="Other", policy=_private(alice))
        agent = await _agent(project_id, name="Quote", policy=_private(alice))
        legacy = await _drive(project_id, slug="other-files", agent_id=other)

        params = {"p": project_id, "a": other, "o": bob}
        async with get_transactions_engine().transaction() as transfer:
            await transfer.execute(
                text(
                    "SELECT id FROM workflow_artifacts "
                    "WHERE project_id = :p AND id = :a FOR UPDATE"
                ),
                params,
            )
            await transfer.execute(
                text(
                    "UPDATE agent_access SET owner_user_id = :o "
                    "WHERE project_id = :p AND artifact_id = :a"
                ),
                params,
            )
            share = asyncio.create_task(
                _sharing().set_agent_policy(
                    project_id=project_id,
                    artifact_id=agent,
                    expected=_private(alice),
                    policy=_shared(alice),
                    user_id=alice,
                    share_mount_ids=[legacy],
                )
            )
            await asyncio.sleep(1.0)
            assert not share.done()

        with pytest.raises(SharingConflict):
            await share
        assert await _visibility(project_id, legacy) is None


async def _new_revision(artifact_id: UUID, project_id: UUID, *, agent_config: dict):
    """A newer revision on the agent's first variant."""

    variant_id = (
        await fetch_all(
            "SELECT id FROM workflow_variants WHERE project_id = :p "
            "AND artifact_id = :a ORDER BY created_at LIMIT 1",
            {"p": project_id, "a": artifact_id},
        )
    )[0]["id"]
    await execute(
        "INSERT INTO workflow_revisions (project_id, artifact_id, variant_id, id, "
        "slug, author, flags, data, created_at) VALUES (:p, :a, :v, :r, :s, :p, "
        "CAST('{\"is_agent\": true}' AS jsonb), CAST(:d AS json), "
        "now() + interval '1 second')",
        {
            "p": project_id,
            "a": artifact_id,
            "v": variant_id,
            "r": uuid4(),
            "s": f"r-{uuid4()}",
            "d": json.dumps({"parameters": {"agent": agent_config}}),
        },
    )


async def test_the_channel_check_reads_the_drives_the_agent_lists():
    """`agent_lists_drive`: the latest revision of a live variant lists the drive by its
    slug or by its reserved alias, or the drive is the agent's own and that revision
    states no `drives`."""
    async with seeded("alice") as org:
        project_id = org.project_ids[0]
        alice = org.user_ids["alice"]
        sharing = _sharing()

        async def lists(agent: UUID, mount_id: UUID) -> bool:
            mount = await sharing.fetch_mount_visibility(
                project_id=project_id, mount_id=mount_id
            )
            return await sharing.agent_lists_drive(
                project_id=project_id, artifact_id=agent, mount=mount
            )

        notes = await _drive(project_id, slug="notes", policy=_private(alice))
        prices = await _drive(project_id, slug="prices", policy=_private(alice))

        lister = await _agent(
            project_id,
            name="Lister",
            policy=_private(alice),
            agent_config={"drives": [{"slug": "notes"}], "home_drive": None},
        )
        assert await lists(lister, notes) is True
        assert await lists(lister, prices) is False

        # Only the latest revision of a variant counts.
        dropped = await _agent(
            project_id,
            name="Dropped",
            policy=_private(alice),
            agent_config={"drives": [{"slug": "notes"}], "home_drive": None},
        )
        await _new_revision(dropped, project_id, agent_config={"drives": []})
        assert await lists(dropped, notes) is False

        # Another live variant that lists the drive counts; a deleted one does not.
        await _variant(
            dropped, project_id, agent_config={"drives": [{"slug": "prices"}]}
        )
        assert await lists(dropped, prices) is True
        await execute(
            "UPDATE workflow_variants SET deleted_at = now() "
            "WHERE project_id = :p AND artifact_id = :a AND slug LIKE 'v-%'",
            {"p": project_id, "a": dropped},
        )
        assert await lists(dropped, prices) is False

        # The own drive of an agent whose revision states no `drives` (the read fill).
        legacy = await _agent(project_id, name="Legacy", policy=_private(alice))
        own = await _drive(project_id, slug="legacy-files", agent_id=legacy)
        assert await lists(legacy, own) is True
        assert await lists(lister, own) is False
        await _new_revision(legacy, project_id, agent_config={"drives": []})
        assert await lists(legacy, own) is False

        # A revision that names the own drive of another agent by its reserved alias.
        reserved = await _agent(
            project_id,
            name="Reserved",
            policy=_private(alice),
            agent_config={
                "drives": [{"slug": f"__ag__agent__{legacy}__default"}],
                "home_drive": None,
            },
        )
        assert await lists(reserved, own) is True
        assert await lists(reserved, notes) is False
