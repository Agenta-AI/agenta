"""Postgres integration tests for swapping shared Composio connections to reconnect.

Exercises `ConnectionsDAO.mark_shared_connections_for_reconnect`,
`activate_connection_by_provider_id`, and `update_connection` against real
`gateway_connections` JSON/JSONB columns.
"""

import asyncio

import pytest
from sqlalchemy import text, update

from oss.src.core.gateway.connections.dtos import (
    ConnectionCreate,
    ConnectionProviderKind,
)
from oss.src.core.gateway.scope import PROVIDER_PROJECT_ID_KEY
from oss.src.core.secrets.dtos import SecretOwner
from oss.src.core.triggers.exceptions import SubscriptionBusyError
from oss.src.core.triggers.dtos import (
    TriggerSubscriptionCreate,
    TriggerSubscriptionData,
    TriggerSubscriptionEdit,
    TriggerSubscriptionFlags,
)
from oss.src.dbs.postgres.gateway.connections.dao import ConnectionsDAO
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.src.dbs.postgres.triggers.dao import TriggersDAO
from oss.tests.pytest.utils.principals import any_principal


# The mark updates every shared connection in the database, so these tests must not run
# next to each other: one worker runs the whole file.
pytestmark = [
    pytest.mark.integration,
    pytest.mark.xdist_group("composio_connections_reconnect_postgres"),
]


@pytest.fixture
async def connections_scope(seeded_project):
    yield seeded_project
    engine = get_transactions_engine()
    async with engine.session() as session:
        await session.execute(
            text("DELETE FROM gateway_connections WHERE project_id = :project_id"),
            {"project_id": seeded_project["project_id"]},
        )
        await session.execute(
            text(
                "DELETE FROM gateway_connections "
                "WHERE organization_id = :organization_id AND user_id = :user_id"
            ),
            {
                "organization_id": seeded_project["organization_id"],
                "user_id": seeded_project["user_id"],
            },
        )
        await session.commit()


async def _insert(
    dao: ConnectionsDAO,
    *,
    project_id,
    user_id,
    slug: str,
    provider_key: ConnectionProviderKind = ConnectionProviderKind.COMPOSIO,
    integration_key: str = "gmail",
    data: dict,
    flags: dict,
    owner: SecretOwner | None = None,
):
    create = ConnectionCreate(
        slug=slug,
        provider_key=provider_key,
        integration_key=integration_key,
        flags=flags,
    )
    create.data = data  # type: ignore[assignment]
    conn = await dao.create_connection(
        project_id=None if owner is not None else project_id,
        user_id=user_id,
        connection_create=create,
        owner=owner,
    )
    assert conn is not None
    return conn


async def test_mark_shared_connections_for_reconnect_and_clear_on_activation(
    connections_scope,
):
    dao = ConnectionsDAO()
    project_id = connections_scope["project_id"]
    user_id = connections_scope["user_id"]
    org_id = connections_scope["organization_id"]
    owner = SecretOwner.for_user(organization_id=org_id, user_id=user_id)

    old_project = await _insert(
        dao,
        project_id=project_id,
        user_id=user_id,
        slug="old-shared-project",
        data={"connected_account_id": "ca_old_proj"},
        flags={"is_active": True, "is_valid": True},
    )
    old_personal = await _insert(
        dao,
        project_id=None,
        user_id=user_id,
        slug="old-shared-personal",
        data={"connected_account_id": "ca_old_pers"},
        flags={"is_active": True, "is_valid": True},
        owner=owner,
    )
    no_auth = await _insert(
        dao,
        project_id=project_id,
        user_id=user_id,
        slug="no-auth",
        integration_key="codeinterpreter",
        data={"no_auth": True},
        flags={"is_active": True, "is_valid": True},
    )
    own_project = await _insert(
        dao,
        project_id=project_id,
        user_id=user_id,
        slug="in-own-project",
        data={
            "connected_account_id": "ca_own",
            PROVIDER_PROJECT_ID_KEY: "pr_org_1",
        },
        flags={"is_active": True, "is_valid": True},
    )
    already_invalid = await _insert(
        dao,
        project_id=project_id,
        user_id=user_id,
        slug="already-invalid",
        data={"connected_account_id": "ca_invalid"},
        flags={"is_active": True, "is_valid": False},
    )
    other_provider = await _insert(
        dao,
        project_id=project_id,
        user_id=user_id,
        slug="other-provider",
        provider_key=ConnectionProviderKind.AGENTA,
        data={"connected_account_id": "ca_agenta"},
        flags={"is_active": True, "is_valid": True},
    )

    first_count = await dao.mark_shared_connections_for_reconnect()
    assert first_count >= 3

    second_count = await dao.mark_shared_connections_for_reconnect()
    assert second_count == 0

    # A process of an older version ends a sign-in: it sets only is_valid.
    async with dao.engine.session() as session:
        await session.execute(
            update(dao.ConnectionDBE)
            .where(dao.ConnectionDBE.id == old_project.id)
            .values(
                flags={"is_active": True, "is_valid": True, "needs_reconnect": True}
            )
        )
        await session.commit()
    assert await dao.mark_shared_connections_for_reconnect() == 1

    marked_project = await dao.get_connection(
        project_id=project_id, connection_id=old_project.id
    )
    assert marked_project is not None
    assert marked_project.is_valid is False
    assert marked_project.needs_reconnect is True
    assert marked_project.updated_at is not None

    marked_personal = await dao.get_connection(
        project_id=None, connection_id=old_personal.id, owner=owner
    )
    assert marked_personal is not None
    assert marked_personal.is_valid is False
    assert marked_personal.needs_reconnect is True
    assert marked_personal.updated_at is not None

    # An already invalid connection is marked too, so its automations are restored.
    marked_invalid = await dao.get_connection(
        project_id=project_id, connection_id=already_invalid.id
    )
    assert marked_invalid is not None
    assert marked_invalid.is_valid is False
    assert marked_invalid.needs_reconnect is True

    for untouched, expected_valid in (
        (no_auth, True),
        (own_project, True),
        (other_provider, True),
    ):
        row = await dao.get_connection(
            project_id=project_id, connection_id=untouched.id
        )
        assert row is not None
        assert row.is_valid is expected_valid
        assert row.needs_reconnect is False

    # Refresh keeps needs_reconnect while is_valid is False, then activation removes it.
    refreshed = await dao.update_connection(
        project_id=project_id,
        connection_id=old_project.id,
        is_valid=False,
        provider_connection_id="ca_reconnected",
        data_update={PROVIDER_PROJECT_ID_KEY: "pr_org_1"},
    )
    assert refreshed is not None
    assert refreshed.needs_reconnect is True

    activated = await dao.activate_connection_by_provider_id(
        project_id=project_id, provider_connection_id="ca_reconnected"
    )
    assert activated is not None
    # The mark is reported once: a second callback restores nothing again.
    assert activated.reconnected is True
    repeated = await dao.activate_connection_by_provider_id(
        project_id=project_id, provider_connection_id="ca_reconnected"
    )
    assert repeated is not None
    assert repeated.reconnected is False
    activated = activated.connection
    assert activated.is_valid is True
    assert activated.is_active is True
    assert activated.needs_reconnect is False
    assert "needs_reconnect" not in (activated.flags or {})

    # update_connection with is_valid=True also removes needs_reconnect.
    updated_personal = await dao.update_connection(
        project_id=None,
        connection_id=old_personal.id,
        owner=owner,
        is_valid=True,
    )
    assert updated_personal is not None
    assert updated_personal.is_valid is True
    assert updated_personal.needs_reconnect is False
    assert "needs_reconnect" not in (updated_personal.flags or {})


@pytest.mark.parametrize("personal", [False, True])
async def test_a_sign_in_that_ends_in_the_shared_project_asks_for_a_reconnect(
    connections_scope, personal
):
    dao = ConnectionsDAO()
    project_id = None if personal else connections_scope["project_id"]
    user_id = connections_scope["user_id"]
    owner = (
        SecretOwner.for_user(
            organization_id=connections_scope["organization_id"], user_id=user_id
        )
        if personal
        else None
    )
    await _insert(
        dao,
        project_id=project_id,
        user_id=user_id,
        slug="started-before",
        data={"connected_account_id": "ca_started_before"},
        flags={"is_active": True, "is_valid": False},
        owner=owner,
    )

    refused = await dao.activate_connection_by_provider_id(
        project_id=project_id,
        provider_connection_id="ca_started_before",
        owner=owner,
        require_provider_project=True,
    )
    assert refused is not None
    assert refused.reconnected is False
    refused = refused.connection
    assert refused.is_valid is False
    assert refused.needs_reconnect is True
    assert refused.is_default is False

    # Without the setting the same sign-in activates as before.
    activated = await dao.activate_connection_by_provider_id(
        project_id=project_id,
        provider_connection_id="ca_started_before",
        owner=owner,
    )
    assert activated is not None
    assert activated.connection.is_valid is True


async def test_parallel_personal_sign_ins_for_one_app_both_complete(connections_scope):
    dao = ConnectionsDAO()
    user_id = connections_scope["user_id"]
    owner = SecretOwner.for_user(
        organization_id=connections_scope["organization_id"], user_id=user_id
    )
    accounts = [f"ca_parallel_{number}" for number in range(6)]
    for account in accounts:
        await _insert(
            dao,
            project_id=None,
            user_id=user_id,
            slug=account.replace("_", "-"),
            data={"connected_account_id": account},
            flags={"is_active": True, "is_valid": False},
            owner=owner,
        )

    activations = await asyncio.gather(
        *(
            dao.activate_connection_by_provider_id(
                project_id=None, provider_connection_id=account, owner=owner
            )
            for account in reversed(accounts)
        )
    )

    assert all(activation is not None for activation in activations)
    rows = await dao.query_connections(project_id=None, owner=owner, is_active=None)
    assert sum(row.is_default for row in rows) == 1


async def test_a_move_into_the_organization_project_marks_an_unmarked_connection(
    connections_scope,
):
    dao = ConnectionsDAO()
    connection = await _insert(
        dao,
        project_id=connections_scope["project_id"],
        user_id=connections_scope["user_id"],
        slug="missed-by-the-mark",
        data={"connected_account_id": "ca_missed"},
        flags={"is_active": True, "is_valid": True},
    )
    moved = await dao.update_connection(
        project_id=connections_scope["project_id"],
        connection_id=connection.id,
        is_valid=False,
        provider_connection_id="ca_moved",
        data_update={PROVIDER_PROJECT_ID_KEY: "pr_org_1"},
        needs_reconnect=True,
    )
    assert moved.is_valid is False
    assert moved.needs_reconnect is True


async def test_a_new_trigger_id_never_overwrites_an_edited_automation(
    connections_scope,
):
    project_id = connections_scope["project_id"]
    user_id = connections_scope["user_id"]
    connection = await _insert(
        ConnectionsDAO(),
        project_id=project_id,
        user_id=user_id,
        slug="with-automation",
        data={"connected_account_id": "ca_a", PROVIDER_PROJECT_ID_KEY: "pr_org_1"},
        flags={"is_active": True, "is_valid": True},
    )
    dao = TriggersDAO(engine=get_transactions_engine())
    created = await dao.create_subscription(
        project_id=project_id,
        user_id=user_id,
        subscription=TriggerSubscriptionCreate(
            connection_id=connection.id,
            name="Mail",
            data=TriggerSubscriptionData(event_key="GMAIL_NEW_MESSAGE"),
        ),
        trigger_id="ti_old",
        principal=any_principal(),
        artifact_id=None,
    )
    read = await dao.fetch_subscription(
        project_id=project_id, subscription_id=created.id
    )
    paused = await dao.edit_subscription(
        project_id=project_id,
        user_id=user_id,
        subscription=TriggerSubscriptionEdit(
            id=read.id,
            connection_id=read.connection_id,
            name=read.name,
            data=read.data,
            flags=TriggerSubscriptionFlags(is_active=False),
        ),
    )

    # A change that read the row before the stop does not write its older flags.
    with pytest.raises(SubscriptionBusyError):
        await dao.edit_subscription(
            project_id=project_id,
            user_id=user_id,
            subscription=TriggerSubscriptionEdit(
                id=read.id,
                connection_id=read.connection_id,
                name="Late",
                data=read.data,
                flags=read.flags,
            ),
            unless_stopped_since=read,
        )

    assert not await dao.replace_trigger_id(
        project_id=project_id, expected=read, trigger_id="ti_new"
    )
    assert await dao.replace_trigger_id(
        project_id=project_id, expected=paused, trigger_id="ti_new"
    )

    stored = await dao.fetch_subscription(
        project_id=project_id, subscription_id=created.id
    )
    assert stored.trigger_id == "ti_new"
    assert stored.flags.is_active is False
    assert stored.principal == created.principal
    assert stored.name == "Mail"


async def test_the_account_of_a_trigger_stays_out_of_meta_and_survives_edits(
    connections_scope,
):
    project_id = connections_scope["project_id"]
    user_id = connections_scope["user_id"]
    connection = await _insert(
        ConnectionsDAO(),
        project_id=project_id,
        user_id=user_id,
        slug="with-account",
        data={"connected_account_id": "ca_a", PROVIDER_PROJECT_ID_KEY: "pr_org_1"},
        flags={"is_active": True, "is_valid": True},
    )
    dao = TriggersDAO(engine=get_transactions_engine())
    created = await dao.create_subscription(
        project_id=project_id,
        user_id=user_id,
        subscription=TriggerSubscriptionCreate(
            connection_id=connection.id,
            data=TriggerSubscriptionData(event_key="GMAIL_NEW_MESSAGE"),
            meta={"team": "ops"},
        ),
        trigger_id="ti_account",
        provider_account_id="ca_a",
        principal=any_principal(),
        artifact_id=None,
    )
    assert created.provider_account_id == "ca_a"
    assert created.meta == {"team": "ops"}

    async def _edit(**arguments):
        return await dao.edit_subscription(
            project_id=project_id,
            user_id=user_id,
            subscription=TriggerSubscriptionEdit(
                id=created.id,
                connection_id=created.connection_id,
                data=created.data,
                # A value a client sends is not kept.
                meta={"team": "dev", "provider_account_id": "ca_client"},
            ),
            **arguments,
        )

    edited = await _edit()
    assert edited.provider_account_id == "ca_a"
    assert edited.meta == {"team": "dev"}
    moved = await _edit(trigger_id="ti_moved", provider_account_id="ca_b")
    assert (moved.trigger_id, moved.provider_account_id) == ("ti_moved", "ca_b")
    assert moved.meta == {"team": "dev"}
    shared = await _edit(trigger_id="ti_shared")
    assert shared.provider_account_id is None


async def test_a_late_start_does_not_undo_a_second_stop(connections_scope):
    project_id = connections_scope["project_id"]
    user_id = connections_scope["user_id"]
    connection = await _insert(
        ConnectionsDAO(),
        project_id=project_id,
        user_id=user_id,
        slug="late-start",
        data={"connected_account_id": "ca_a", PROVIDER_PROJECT_ID_KEY: "pr_org_1"},
        flags={"is_active": True, "is_valid": True},
    )
    dao = TriggersDAO(engine=get_transactions_engine())
    created = await dao.create_subscription(
        project_id=project_id,
        user_id=user_id,
        subscription=TriggerSubscriptionCreate(
            connection_id=connection.id,
            data=TriggerSubscriptionData(event_key="GMAIL_NEW_MESSAGE"),
            flags=TriggerSubscriptionFlags(is_active=False),
        ),
        trigger_id="ti_late",
        principal=any_principal(),
        artifact_id=None,
    )

    async def _write(is_active, **arguments):
        return await dao.edit_subscription(
            project_id=project_id,
            user_id=user_id,
            subscription=TriggerSubscriptionEdit(
                id=created.id,
                connection_id=created.connection_id,
                data=created.data,
                flags=TriggerSubscriptionFlags(is_active=is_active),
            ),
            **arguments,
        )

    async def _read():
        return await dao.fetch_subscription(
            project_id=project_id, subscription_id=created.id
        )

    # A start reads the paused row and waits for Composio. Somebody presses stop again.
    # The second stop changes no flag, and it still wins.
    for _ in range(2):
        read = await _read()
        assert read.flags.is_active is False
        await _write(False)
        with pytest.raises(SubscriptionBusyError):
            await _write(True, unless_stopped_since=read)
        assert (await _read()).flags.is_active is False

    # A start with no stop in between, and a pause after a stop, go on.
    read = await _read()
    assert (await _write(True, unless_stopped_since=read)).flags.is_active is True
    read = await _read()
    await _write(False)
    assert (await _write(False, unless_stopped_since=read)).flags.is_active is False
