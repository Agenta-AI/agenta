"""An edit names what changes; an omitted field keeps its stored value.

A plain rename once nulled a connection's whole data blob, credential
reference included, and bricked it for good (F98). A policy-only agent edit
reset the default flag and muted the connection (F91). Both edit paths now
layer the caller's fields over the stored row before the write.
"""

from datetime import datetime, timezone
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from oss.src.core.channels.adapters.registry import ChannelAdapterRegistry
from oss.src.core.channels.dtos import (
    ChannelAgent,
    ChannelAgentData,
    ChannelAgentEdit,
    ChannelAgentFlags,
    ChannelConnection,
    ChannelConnectionEdit,
    ChannelConnectionFlags,
    ChannelPolicy,
)
from oss.src.core.channels.service import ChannelsService
from oss.tests.pytest.utils.sharing import ProjectAgentResolver

pytestmark = pytest.mark.asyncio


def _stored_connection() -> ChannelConnection:
    return ChannelConnection(
        id=uuid4(),
        channel="slack",
        external_key=uuid4(),
        slug="agenta-1a2b3c",
        name="Agenta",
        description="the QA workspace",
        data={
            "connection_locator": {
                "team_id": "T1",
                "api_app_id": "A1",
                "enterprise_id": "",
            },
            "bot_user_id": "UBOT",
            "credential_secret_id": "11111111-1111-4111-8111-111111111111",
        },
        flags=ChannelConnectionFlags(is_active=True, is_verified=True),
    )


def _service_for_connection(existing: ChannelConnection):
    dao = MagicMock()
    dao.fetch_connection = AsyncMock(return_value=existing)
    dao.edit_connection = AsyncMock(side_effect=lambda **kw: kw["connection"])
    service = ChannelsService(
        channels_dao=dao,
        adapter_registry=ChannelAdapterRegistry(adapters={}),
        workflows_service=ProjectAgentResolver(),
    )
    return service, dao


async def test_a_rename_keeps_the_credential_reference_and_the_locator():
    existing = _stored_connection()
    service, dao = _service_for_connection(existing)

    await service.edit_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        connection=ChannelConnectionEdit(id=existing.id, name="Agenta (prod)"),
    )

    written = dao.edit_connection.call_args.kwargs["connection"]
    assert written.name == "Agenta (prod)"
    assert written.description == existing.description
    assert written.slug == existing.slug
    assert written.data == existing.data
    assert written.flags == existing.flags


async def test_a_partial_data_edit_merges_instead_of_replacing():
    existing = _stored_connection()
    service, dao = _service_for_connection(existing)

    await service.edit_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        connection=ChannelConnectionEdit(id=existing.id, data={"note": "hello"}),
    )

    written = dao.edit_connection.call_args.kwargs["connection"]
    assert written.data["note"] == "hello"
    assert written.data["credential_secret_id"] == existing.data["credential_secret_id"]
    assert written.data["connection_locator"] == existing.data["connection_locator"]


async def test_an_edit_cannot_point_the_connection_at_another_credential():
    existing = _stored_connection()
    service, dao = _service_for_connection(existing)

    await service.edit_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        connection=ChannelConnectionEdit(
            id=existing.id,
            data={"credential_secret_id": "22222222-2222-4222-8222-222222222222"},
        ),
    )

    written = dao.edit_connection.call_args.kwargs["connection"]
    assert written.data["credential_secret_id"] == existing.data["credential_secret_id"]


async def test_an_edit_cannot_add_a_credential_to_a_connection_without_one():
    existing = _stored_connection()
    existing.data.pop("credential_secret_id")
    service, dao = _service_for_connection(existing)

    await service.edit_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        connection=ChannelConnectionEdit(
            id=existing.id,
            data={"credential_secret_id": "22222222-2222-4222-8222-222222222222"},
        ),
    )

    written = dao.edit_connection.call_args.kwargs["connection"]
    assert "credential_secret_id" not in written.data


async def test_a_flags_edit_changes_only_the_flag_it_names():
    existing = _stored_connection()
    service, dao = _service_for_connection(existing)

    await service.edit_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        connection=ChannelConnectionEdit(
            id=existing.id, flags=ChannelConnectionFlags(is_active=False)
        ),
    )

    written = dao.edit_connection.call_args.kwargs["connection"]
    assert written.flags.is_active is False
    # verification is a fact about the row, not something a caller resets by omission
    assert written.flags.is_verified is True


def _stored_agent() -> ChannelAgent:
    return ChannelAgent(
        id=uuid4(),
        slug="qa",
        name="QA",
        connection_id=uuid4(),
        created_by_id=uuid4(),
        data=ChannelAgentData(
            references={"workflow_variant": {"id": str(uuid4())}},
            policy=ChannelPolicy(forwardfill=True),
        ),
        flags=ChannelAgentFlags(is_active=True, is_default=True),
    )


def _service_for_agent(existing: ChannelAgent):
    dao = MagicMock()
    dao.fetch_agent = AsyncMock(return_value=existing)
    dao.edit_agent = AsyncMock(side_effect=lambda **kw: kw["agent"])
    service = ChannelsService(
        channels_dao=dao,
        adapter_registry=ChannelAdapterRegistry(adapters={}),
        workflows_service=ProjectAgentResolver(),
    )
    return service, dao


async def test_a_policy_only_edit_keeps_the_agent_the_default():
    existing = _stored_agent()
    service, dao = _service_for_agent(existing)

    await service.edit_agent(
        project_id=uuid4(),
        user_id=uuid4(),
        guard_user_id=None,
        agent=ChannelAgentEdit(
            id=existing.id,
            data={"policy": {"forwardfill": False}},
        ),
    )

    written = dao.edit_agent.call_args.kwargs["agent"]
    assert written.flags.is_default is True
    assert written.data.policy.forwardfill is False
    assert written.data.references == existing.data.references
    assert written.name == existing.name


async def test_a_rename_keeps_the_agent_references_and_policy():
    existing = _stored_agent()
    service, dao = _service_for_agent(existing)

    await service.edit_agent(
        project_id=uuid4(),
        user_id=uuid4(),
        guard_user_id=None,
        agent=ChannelAgentEdit(id=existing.id, name="Triage"),
    )

    written = dao.edit_agent.call_args.kwargs["agent"]
    assert written.name == "Triage"
    assert written.data.model_dump() == existing.data.model_dump()
    assert written.flags == existing.flags


async def test_editing_an_unknown_agent_returns_none():
    service, dao = _service_for_agent(_stored_agent())
    dao.fetch_agent = AsyncMock(return_value=None)

    result = await service.edit_agent(
        project_id=uuid4(),
        user_id=uuid4(),
        guard_user_id=None,
        agent=ChannelAgentEdit(id=uuid4(), name="x"),
    )

    assert result is None
    dao.edit_agent.assert_not_awaited()


async def test_an_explicit_null_policy_clears_it():
    existing = _stored_agent()
    service, dao = _service_for_agent(existing)

    await service.edit_agent(
        project_id=uuid4(),
        user_id=uuid4(),
        guard_user_id=None,
        agent=ChannelAgentEdit(id=existing.id, data={"policy": None}),
    )

    written = dao.edit_agent.call_args.kwargs["agent"]
    assert written.data.policy is None
    assert written.data.references == existing.data.references


async def test_explicit_null_references_is_refused_on_an_edit():
    from pydantic import ValidationError

    from oss.src.core.channels.dtos import ChannelAgentDataEdit

    with pytest.raises(ValidationError):
        ChannelAgentDataEdit(references=None)

    # omitting references is fine (keep-unchanged), and policy: null still clears
    assert ChannelAgentDataEdit(policy=None).references is None


# --- credential rotation re-registers with the platform (CodeRabbit) --------- #


def _stored_telegram_connection() -> ChannelConnection:
    return ChannelConnection(
        id=uuid4(),
        channel="telegram",
        external_key=uuid4(),
        slug="telegram-1a2b3c",
        name="Agenta bot",
        data={
            "connection_locator": {"bot_id": "4242"},
            "bot_username": "agenta_bot",
            "credential_secret_id": "22222222-2222-4222-8222-222222222222",
        },
        flags=ChannelConnectionFlags(is_active=True, is_verified=True),
    )


def _telegram_service(existing: ChannelConnection):
    adapter = MagicMock()
    adapter.verify_connection = AsyncMock(return_value={})
    adapter.activate_connection = AsyncMock(return_value=None)

    dao = MagicMock()
    dao.fetch_connection = AsyncMock(return_value=existing)
    dao.edit_connection = AsyncMock(side_effect=lambda **kw: kw["connection"])

    service = ChannelsService(
        channels_dao=dao,
        adapter_registry=ChannelAdapterRegistry(adapters={"telegram": adapter}),
        workflows_service=ProjectAgentResolver(),
    )

    # Isolate the reactivation logic: the secret rotation and hydration are
    # covered elsewhere. The rotated secret is a stub; the hydrated connection
    # carries the new token and the carried-over webhook secret as flat fields.
    rotated = MagicMock()
    rotated.id = uuid4()
    service._rotate_credential_secret = AsyncMock(return_value=rotated)

    hydrated = existing.model_copy(
        update={
            "data": {
                **existing.data,
                "bot_token": "new-token",
                "webhook_secret": "whk-keep",
            }
        }
    )
    service._hydrate_connection = AsyncMock(return_value=hydrated)
    return service, adapter


async def test_a_telegram_token_rotation_reactivates_the_webhook():
    existing = _stored_telegram_connection()
    service, adapter = _telegram_service(existing)

    await service.edit_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        connection=ChannelConnectionEdit(
            id=existing.id, credentials={"bot_token": "new-token"}
        ),
    )

    adapter.activate_connection.assert_awaited_once()
    creds = adapter.activate_connection.await_args.kwargs["credentials"]
    assert creds["bot_token"] == "new-token"
    # the omitted webhook secret is carried over, so setWebhook keeps the same
    # secret token
    assert creds["webhook_secret"] == "whk-keep"


async def test_a_rename_without_credentials_does_not_reactivate():
    existing = _stored_telegram_connection()
    service, adapter = _telegram_service(existing)

    await service.edit_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        connection=ChannelConnectionEdit(id=existing.id, name="Agenta bot (prod)"),
    )

    adapter.activate_connection.assert_not_awaited()


async def test_a_failed_reactivation_raises_and_does_not_hide_the_break():
    from oss.src.core.channels.types import ChannelConnectionVerificationFailed

    existing = _stored_telegram_connection()
    service, adapter = _telegram_service(existing)
    adapter.activate_connection = AsyncMock(side_effect=RuntimeError("setWebhook 500"))

    with pytest.raises(ChannelConnectionVerificationFailed):
        await service.edit_connection(
            project_id=uuid4(),
            user_id=uuid4(),
            connection=ChannelConnectionEdit(
                id=existing.id, credentials={"bot_token": "new-token"}
            ),
        )


# --- ensure_hosted_telegram_connection retargets by agent (Option 1) --------- #


def _hosted_conn():
    return ChannelConnection(
        id=uuid4(),
        channel="telegram_hosted",
        external_key=uuid4(),
        slug="agenta-telegram",
        data={"connection_locator": {"project": str(uuid4())}},
        flags=ChannelConnectionFlags(is_active=True, is_verified=True, is_hosted=True),
    )


def _agent_with_ref(connection_id, app_id):
    return ChannelAgent(
        id=uuid4(),
        slug="default",
        name="Default agent",
        connection_id=connection_id,
        created_by_id=uuid4(),
        data=ChannelAgentData(references={"application": {"id": app_id}}),
        flags=ChannelAgentFlags(is_default=True),
    )


def _ensure_service(connection, agent):
    dao = MagicMock()
    dao.query_connections = AsyncMock(return_value=[connection])
    dao.query_agents = AsyncMock(return_value=[agent])
    dao.fetch_agent = AsyncMock(return_value=agent)
    dao.edit_agent = AsyncMock(side_effect=lambda **kw: kw["agent"])
    dao.create_agent = AsyncMock()
    service = ChannelsService(
        channels_dao=dao,
        adapter_registry=ChannelAdapterRegistry(adapters={}),
        workflows_service=ProjectAgentResolver(),
    )
    return service, dao


async def test_connect_here_retargets_the_answering_agent_to_this_app():
    conn = _hosted_conn()
    app_a, app_b = uuid4(), uuid4()
    agent = _agent_with_ref(conn.id, str(app_a))
    service, dao = _ensure_service(conn, agent)

    await service.ensure_hosted_telegram_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        guard_user_id=None,
        references={"application": {"id": str(app_b)}},
    )

    dao.edit_agent.assert_awaited_once()
    written = dao.edit_agent.await_args.kwargs["agent"]
    assert written.id == agent.id
    assert str(written.data.references["application"].id) == str(app_b)
    dao.create_agent.assert_not_awaited()


async def test_connect_here_is_guarded_when_this_agent_already_answers():
    """The answering agent already matches: the write still runs, because it is the
    guarded write. A bind link for a private agent's connection is issued only to its
    owner as a person: the guard user is the one the route passes (None for an API
    key), so the DAO refuses a private agent that is not theirs."""

    conn = _hosted_conn()
    app_a = uuid4()
    agent = _agent_with_ref(conn.id, str(app_a))

    service, dao = _ensure_service(conn, agent)
    await service.ensure_hosted_telegram_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        guard_user_id=None,
        references={"application": {"id": str(app_a)}},
    )
    dao.edit_agent.assert_awaited_once()
    kwargs = dao.edit_agent.await_args.kwargs
    assert kwargs["guard_artifact_id"] is not None
    assert kwargs["guard_user_id"] is None
    dao.create_agent.assert_not_awaited()

    alice = uuid4()
    service, dao = _ensure_service(conn, agent)
    await service.ensure_hosted_telegram_connection(
        project_id=uuid4(),
        user_id=alice,
        guard_user_id=alice,
        references={"application": {"id": str(app_a)}},
    )
    assert dao.edit_agent.await_args.kwargs["guard_user_id"] == alice

    # An inactive answering binding is guarded too: a link issued now would reach
    # the private agent once the binding is on again.
    off = agent.model_copy(
        update={"flags": agent.flags.model_copy(update={"is_active": False})}
    )
    service, dao = _ensure_service(conn, off)
    await service.ensure_hosted_telegram_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        guard_user_id=None,
        references={"application": {"id": str(app_a)}},
    )
    assert dao.edit_agent.await_args.kwargs["guard_artifact_id"] is not None


async def test_reconnect_after_disconnect_reuses_the_restored_agent():
    # disconnect archives the connection AND its agents; the unarchive on
    # reconnect brings both back, so ensure retargets the restored agent
    # instead of creating a second "default" one (which would trip the
    # (connection, slug) unique key on the archived row).
    conn = _hosted_conn()
    conn.deleted_at = datetime.now(timezone.utc)
    app_a, app_b = uuid4(), uuid4()
    archived_agent = _agent_with_ref(conn.id, str(app_a))
    archived_agent.deleted_at = conn.deleted_at
    restored_conn = conn.model_copy(update={"deleted_at": None})
    restored_agent = archived_agent.model_copy(update={"deleted_at": None})

    dao = MagicMock()
    dao.query_connections = AsyncMock(return_value=[conn])
    dao.unarchive_connection = AsyncMock(return_value=restored_conn)
    dao.fetch_connection = AsyncMock(return_value=conn)
    # before the unarchive the agent is archived; after it, active
    dao.query_agents = AsyncMock(return_value=[restored_agent])
    dao.fetch_agent = AsyncMock(return_value=restored_agent)
    dao.edit_agent = AsyncMock(side_effect=lambda **kw: kw["agent"])
    dao.create_agent = AsyncMock()
    service = ChannelsService(
        channels_dao=dao,
        adapter_registry=ChannelAdapterRegistry(adapters={}),
        workflows_service=ProjectAgentResolver(),
    )

    result = await service.ensure_hosted_telegram_connection(
        project_id=uuid4(),
        user_id=uuid4(),
        guard_user_id=None,
        references={"application": {"id": str(app_b)}},
    )

    assert result.deleted_at is None
    dao.unarchive_connection.assert_awaited_once()
    dao.create_agent.assert_not_awaited()
    written = dao.edit_agent.await_args.kwargs["agent"]
    assert written.id == archived_agent.id
    assert str(written.data.references["application"].id) == str(app_b)


async def test_a_restore_passes_what_it_read_to_the_locked_restore():
    """The restore reads the bindings once and hands the DAO each active binding
    archived with the connection, with its references and resolved agent, and the
    person the route names. The DAO checks the rows it locks against them."""
    from datetime import datetime, timezone

    from oss.src.core.channels.dtos import ChannelBindingRestore

    archived_at = datetime.now(timezone.utc)
    conn = _hosted_conn().model_copy(update={"deleted_at": archived_at})
    app = uuid4()
    binding = _agent_with_ref(conn.id, str(app)).model_copy(
        update={"deleted_at": archived_at}
    )
    earlier = _agent_with_ref(conn.id, str(app)).model_copy(
        update={"deleted_at": datetime(2020, 1, 1, tzinfo=timezone.utc)}
    )
    dao = MagicMock()
    dao.query_agents = AsyncMock(return_value=[binding, earlier])
    dao.fetch_connection = AsyncMock(return_value=conn)
    restored = conn.model_copy(update={"deleted_at": None})
    dao.unarchive_connection = AsyncMock(return_value=restored)
    resolver = ProjectAgentResolver()
    service = ChannelsService(
        channels_dao=dao,
        adapter_registry=ChannelAdapterRegistry(adapters={}),
        workflows_service=resolver,
    )
    alice = uuid4()

    result = await service.unarchive_connection(
        project_id=uuid4(), user_id=alice, guard_user_id=alice, connection_id=conn.id
    )

    assert result == restored
    dao.query_agents.assert_awaited_once()
    call = dao.unarchive_connection.await_args.kwargs
    assert call["guard_bindings"] == {
        binding.id: ChannelBindingRestore(
            references=binding.data.references, artifact_id=resolver.artifact_id
        )
    }
    assert call["guard_user_id"] == alice
