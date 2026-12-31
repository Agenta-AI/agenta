"""The duplicate-name refusal over real rows, at the service layer that enforces it.

`unit/gateways/test_gateways_mcp_service.py` proves the rule against an in-memory DAO
whose `query_endpoints` ignores `project_id`, so it cannot say whether the scan the check
runs is scoped to one project. That is the half QA could not tell apart from the check
being absent, so it gets a case against Postgres: the same service, the real DAO, two
tenants, and a name that is free in one project and taken in the other.
"""

import uuid

import pytest
from unittest.mock import AsyncMock

from oss.src.core.gateways.mcps.dtos import (
    MCPAuthScheme,
    MCPEndpointCreate,
    MCPEndpointData,
    MCPEndpointEdit,
    MCPEndpointRoute,
)
from oss.src.core.gateways.mcps.registry import MCPUpstreamRegistry
from oss.src.core.gateways.mcps.service import MCPGatewayService
from oss.src.core.gateways.mcps.types import MCPConnectionNameTakenError
from oss.src.core.gateways.policy.service import GatewayPolicyService
from oss.src.dbs.postgres.gateways.mcps.dao import MCPEndpointsDAO
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.src.utils.context import AuthScope

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]

_SERVER_URL = "https://mcp.acme.com/"


class _NoConnections:
    async def query_connections(self, **_kwargs):
        return []


def _service() -> MCPGatewayService:
    return MCPGatewayService(
        mcp_endpoints_dao=MCPEndpointsDAO(engine=get_transactions_engine()),
        policy=GatewayPolicyService(resolver=AsyncMock()),
        resolver=AsyncMock(),
        upstream_registry=MCPUpstreamRegistry(adapters={}),
        connections_service=_NoConnections(),
    )


def _caller(project) -> dict:
    """Who asks, as the service takes it. These connections name no saved secret, so the
    caller needs no right to read one and the organization is never looked at."""
    return dict(
        scope=AuthScope(
            organization_id=project.get("organization_id", uuid.uuid4()),
            project_id=project["project_id"],
            user_id=project["user_id"],
        ),
        can_view_secrets=False,
    )


def _create(*, name: str) -> MCPEndpointCreate:
    return MCPEndpointCreate(
        slug=f"acme-{uuid.uuid4().hex[:12]}",
        name=name,
        auth_mode=MCPAuthScheme.NONE,
        data=MCPEndpointData(route=MCPEndpointRoute(base_url=_SERVER_URL)),
    )


@pytest.mark.parametrize(
    "second_name",
    [
        # The same string, which is what a person retrying a create sends.
        "Acme Notion",
        # A different string rendering the same `mcp__Acme_Notion__<tool>`, which is
        # what the comparison on the prefix exists for.
        "Acme-Notion",
        "Acme.Notion",
        # Trimmed before rendering, so padding does not buy a second connection.
        "  Acme Notion  ",
    ],
)
async def test_a_taken_name_is_refused_however_it_is_spelled(
    seeded_project, second_name
):
    service = _service()
    project_id = seeded_project["project_id"]
    user_id = seeded_project["user_id"]

    first = await service.create_endpoint(
        **_caller(seeded_project),
        project_id=project_id,
        user_id=user_id,
        endpoint=_create(name="Acme Notion"),
    )
    assert first is not None

    with pytest.raises(MCPConnectionNameTakenError):
        await service.create_endpoint(
            **_caller(seeded_project),
            project_id=project_id,
            user_id=user_id,
            endpoint=_create(name=second_name),
        )

    # The refusal left the connection that holds the name exactly as it was, and made
    # no row of its own.
    rows = await service.query_endpoints(project_id=project_id)
    assert [(row.id, row.name) for row in rows] == [(first.id, "Acme Notion")]


async def test_a_rename_onto_a_taken_name_is_refused_and_changes_nothing(
    seeded_project,
):
    service = _service()
    project_id = seeded_project["project_id"]
    user_id = seeded_project["user_id"]

    first = await service.create_endpoint(
        **_caller(seeded_project),
        project_id=project_id,
        user_id=user_id,
        endpoint=_create(name="Acme Notion"),
    )
    second = await service.create_endpoint(
        **_caller(seeded_project),
        project_id=project_id,
        user_id=user_id,
        endpoint=_create(name="Acme Linear"),
    )
    assert first is not None and second is not None

    with pytest.raises(MCPConnectionNameTakenError):
        await service.edit_endpoint(
            **_caller(seeded_project),
            organization_id=uuid.uuid4(),
            project_id=project_id,
            user_id=user_id,
            endpoint=MCPEndpointEdit(
                id=second.id,
                name="Acme-Notion",
                auth_mode=MCPAuthScheme.NONE,
                data=second.data,
            ),
        )

    by_id = {
        row.id: row.name for row in await service.query_endpoints(project_id=project_id)
    }
    assert by_id == {first.id: "Acme Notion", second.id: "Acme Linear"}


async def test_the_same_name_is_free_in_another_project(seeded_project, other_project):
    """Scoped to the project, because the prefix a harness renders is only ambiguous
    among the connections one agent can reach."""
    service = _service()

    mine = await service.create_endpoint(
        **_caller(seeded_project),
        project_id=seeded_project["project_id"],
        user_id=seeded_project["user_id"],
        endpoint=_create(name="Acme Notion"),
    )
    theirs = await service.create_endpoint(
        **_caller(other_project),
        project_id=other_project["project_id"],
        user_id=other_project["user_id"],
        endpoint=_create(name="Acme Notion"),
    )

    assert mine is not None and theirs is not None
    assert mine.id != theirs.id


@pytest.mark.parametrize("brokered_first", [True, False])
async def test_database_refuses_a_shared_prefix_in_either_order(
    seeded_project, brokered_first
):
    """Bypass the service check, as when two callers both saw a free prefix."""
    from oss.src.core.gateway.connections.dtos import ConnectionCreate
    from oss.src.core.shared.exceptions import EntityCreationConflict
    from oss.src.dbs.postgres.gateway.connections.dao import ConnectionsDAO

    caller = dict(
        project_id=seeded_project["project_id"], user_id=seeded_project["user_id"]
    )
    engine = get_transactions_engine()

    async def custom():
        return await MCPEndpointsDAO(engine=engine).create_endpoint(
            **caller, endpoint=_create(name="Acme Notion")
        )

    async def brokered():
        return await ConnectionsDAO(engine=engine).create_connection(
            **caller,
            connection_create=ConnectionCreate(
                slug="brokered-notion",
                name="Acme.Notion",
                provider_key="composio",
                integration_key="notion",
            ),
        )

    if brokered_first:
        assert await brokered() is not None
        with pytest.raises(MCPConnectionNameTakenError):
            await custom()
    else:
        assert await custom() is not None
        with pytest.raises(EntityCreationConflict):
            await brokered()


async def test_prefix_normalization_matches_postgres():
    from sqlalchemy import func, select
    from oss.src.core.gateways.mcps.service import tool_prefix

    async with get_transactions_engine().transaction() as conn:
        for name in ("", " \t", "\u2002Acme.Notion\u00a0", "A-b__9", "é→☃", "a\nb"):
            assert await conn.scalar(select(func.mcp_tool_prefix(name))) == tool_prefix(
                name
            )


@pytest.mark.parametrize("brokered_first", [True, False])
async def test_concurrent_prefix_claims(seeded_project, brokered_first):
    import asyncio
    from sqlalchemy import text
    from oss.src.core.gateway.connections.dtos import ConnectionCreate
    from oss.src.core.shared.exceptions import EntityCreationConflict
    from oss.src.dbs.postgres.gateway.connections.dao import ConnectionsDAO
    from oss.src.dbs.postgres.gateway.connections.mappings import (
        map_connection_create_to_dbe,
    )
    from oss.src.dbs.postgres.gateways.mcps.mappings import (
        map_mcp_endpoint_create_to_dbe,
    )

    engine = get_transactions_engine()
    caller = dict(
        project_id=seeded_project["project_id"], user_id=seeded_project["user_id"]
    )
    custom = _create(name="Concurrent claim")
    brokered = ConnectionCreate(
        slug="brokered",
        name="Concurrent-claim",
        provider_key="composio",
        integration_key="notion",
    )
    async with engine.session() as writer:
        if brokered_first:
            writer.add(map_connection_create_to_dbe(**caller, dto=brokered))
        else:
            writer.add(map_mcp_endpoint_create_to_dbe(**caller, dto=custom))
        await writer.flush()
        if brokered_first:
            attempt = MCPEndpointsDAO(engine=engine).create_endpoint(
                **caller, endpoint=custom
            )
            conflict = MCPConnectionNameTakenError
        else:
            attempt = ConnectionsDAO(engine=engine).create_connection(
                **caller, connection_create=brokered
            )
            conflict = EntityCreationConflict

        pending = asyncio.create_task(attempt)
        try:
            # Wait for the second backend to block on this transaction, not a timer.
            async with asyncio.timeout(5):
                while not await writer.scalar(
                    text(
                        "SELECT EXISTS (SELECT FROM pg_locks WHERE locktype = 'advisory' "
                        "AND NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid)))"
                    )
                ):
                    assert not pending.done()
                    await asyncio.sleep(0.01)
            await writer.commit()
            with pytest.raises(conflict):
                await asyncio.wait_for(pending, timeout=5)
        finally:
            pending.cancel()
            await asyncio.gather(pending, return_exceptions=True)


async def test_taken_prefix_stops_brokered_create_before_provider_call(seeded_project):
    from unittest.mock import Mock
    from oss.src.core.gateway.connections.dtos import ConnectionCreate
    from oss.src.core.gateway.connections.service import ConnectionsService
    from oss.src.core.shared.exceptions import EntityCreationConflict
    from oss.src.dbs.postgres.gateway.connections.dao import ConnectionsDAO

    engine = get_transactions_engine()
    caller = dict(
        project_id=seeded_project["project_id"], user_id=seeded_project["user_id"]
    )
    assert (
        await MCPEndpointsDAO(engine=engine).create_endpoint(
            **caller, endpoint=_create(name="Existing Account")
        )
        is not None
    )
    provider = AsyncMock()
    service = ConnectionsService(
        connections_dao=ConnectionsDAO(engine=engine),
        adapter_registry=Mock(get=Mock(return_value=provider)),
    )
    with pytest.raises(EntityCreationConflict):
        await service.initiate_connection(
            **caller,
            connection_create=ConnectionCreate(
                slug="existing",
                name="Existing.Account",
                provider_key="composio",
                integration_key="notion",
            ),
        )
    provider.initiate_connection.assert_not_called()
