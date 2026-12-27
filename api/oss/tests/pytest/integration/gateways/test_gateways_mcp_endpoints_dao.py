"""MCPEndpointsDAO against real Postgres (entities.md §7, WP1 exit condition).

Needs a live deployment_kind — write, do not run without one.
"""

from datetime import datetime, timezone

import pytest
from sqlalchemy import text

from oss.src.core.gateways.mcps.dtos import MCPAuthScheme, GatewayEndpointNamespace
from oss.src.core.gateways.mcps.dtos import (
    MCPEndpointCheck,
    MCPEndpointSettings,
    MCPEndpointCreate,
    MCPEndpointData,
    MCPEndpointEdit,
    MCPEndpointQuery,
    MCPEndpointRoute,
    MCPOAuthData,
    MCPToolFilter,
)
from oss.src.core.gateways.policy.types import SecretInvalidError
from oss.src.core.shared.dtos import Windowing
from oss.src.core.shared.exceptions import EntityCreationConflict
from oss.src.dbs.postgres.gateways.mcps.dao import MCPEndpointsDAO
from oss.src.dbs.postgres.shared.engine import get_transactions_engine

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]


def _create_dto(*, slug: str, name: str = "Acme Notion") -> MCPEndpointCreate:
    return MCPEndpointCreate(
        slug=slug,
        name=name,
        auth_mode=MCPAuthScheme.OAUTH,
        data=MCPEndpointData(
            route=MCPEndpointRoute(base_url="https://mcp.acme.com"),
            tools=MCPToolFilter(allowlist=["search"]),
            settings=MCPEndpointSettings(timeout_seconds=10.0),
        ),
    )


async def test_create_then_fetch_round_trips_field_for_field(seeded_project):
    dao = MCPEndpointsDAO(engine=get_transactions_engine())
    project_id = seeded_project["project_id"]
    user_id = seeded_project["user_id"]
    secret_id = seeded_project["secret_id"]

    create = _create_dto(slug="acme-notion")
    create.secret_id = secret_id

    created = await dao.create_endpoint(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint=create,
    )
    assert created is not None
    assert created.namespace == GatewayEndpointNamespace.CUSTOM
    assert created.connection_id is None
    assert created.provider_key is None
    assert created.integration_key is None

    fetched = await dao.fetch_endpoint(
        project_id=project_id,
        #
        endpoint_id=created.id,
    )
    assert fetched is not None
    assert fetched.slug == create.slug
    assert fetched.auth_mode == MCPAuthScheme.OAUTH
    assert fetched.secret_id == secret_id
    assert fetched.data.route.base_url == create.data.route.base_url
    assert fetched.data.tools.allowlist == ["search"]

    by_slug = await dao.fetch_endpoint_by_slug(
        project_id=project_id,
        #
        slug=create.slug,
    )
    assert by_slug is not None
    assert by_slug.id == created.id


async def test_duplicate_slug_raises_entity_creation_conflict(seeded_project):
    dao = MCPEndpointsDAO(engine=get_transactions_engine())
    project_id = seeded_project["project_id"]
    user_id = seeded_project["user_id"]

    await dao.create_endpoint(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint=_create_dto(slug="acme-notion-dup"),
    )

    with pytest.raises(EntityCreationConflict) as excinfo:
        await dao.create_endpoint(
            project_id=project_id,
            user_id=user_id,
            #
            endpoint=_create_dto(slug="acme-notion-dup"),
        )
    assert excinfo.value.conflict == {"slug": "acme-notion-dup"}


async def test_edit_endpoint_replaces_data_and_flags_wholesale(seeded_project):
    dao = MCPEndpointsDAO(engine=get_transactions_engine())
    project_id = seeded_project["project_id"]
    user_id = seeded_project["user_id"]

    created = await dao.create_endpoint(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint=_create_dto(slug="acme-notion-edit"),
    )
    assert created.data.route.headers is None

    edit = MCPEndpointEdit(
        id=created.id,
        auth_mode=MCPAuthScheme.NONE,
        data=MCPEndpointData(
            route=MCPEndpointRoute(base_url="https://mcp2.acme.com"),
            # tools omitted from the new document -> reverts to unconstrained, not
            # preserved from the original INCLUDE — this is a PUT, not a PATCH.
        ),
    )

    edited = await dao.edit_endpoint(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint=edit,
    )
    assert edited is not None
    assert edited.auth_mode == MCPAuthScheme.NONE
    assert edited.data.route.base_url == "https://mcp2.acme.com"
    assert edited.data.tools.allowlist is None
    assert edited.updated_by_id == user_id

    refetched = await dao.fetch_endpoint(
        project_id=project_id,
        #
        endpoint_id=created.id,
    )
    assert refetched.data.tools.allowlist is None


async def test_delete_endpoint_is_idempotent(seeded_project):
    dao = MCPEndpointsDAO(engine=get_transactions_engine())
    project_id = seeded_project["project_id"]
    user_id = seeded_project["user_id"]

    created = await dao.create_endpoint(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint=_create_dto(slug="acme-notion-delete"),
    )

    first = await dao.delete_endpoint(
        project_id=project_id,
        #
        endpoint_id=created.id,
    )
    assert first is True

    second = await dao.delete_endpoint(
        project_id=project_id,
        #
        endpoint_id=created.id,
    )
    assert second is False

    assert (
        await dao.fetch_endpoint(project_id=project_id, endpoint_id=created.id) is None
    )


async def test_query_skips_invalid_rows_within_project_filters_and_windows(
    seeded_project, other_project, caplog
):
    engine = get_transactions_engine()
    dao = MCPEndpointsDAO(engine=engine)
    project_id = seeded_project["project_id"]
    endpoints = []
    for slug in ["first", "invalid", "last"]:
        created = await dao.create_endpoint(
            project_id=project_id,
            user_id=seeded_project["user_id"],
            endpoint=_create_dto(slug=slug, name=f"Acme {slug}"),
        )
        assert created is not None
        endpoints.append(created)
    first, invalid, last = endpoints
    foreign = await dao.create_endpoint(
        project_id=other_project["project_id"],
        user_id=other_project["user_id"],
        endpoint=_create_dto(slug="foreign"),
    )
    assert foreign is not None
    async with engine.session() as session:
        await session.execute(
            text(
                'UPDATE mcps_endpoints SET data = \'{"route": "invalid-route"}\'::jsonb '
                "WHERE (project_id = :project_id AND id = :endpoint_id) "
                "OR (project_id = :foreign_project_id AND id = :foreign_endpoint_id)"
            ),
            {
                "project_id": project_id,
                "endpoint_id": invalid.id,
                "foreign_project_id": other_project["project_id"],
                "foreign_endpoint_id": foreign.id,
            },
        )
        await session.commit()

    queried = await dao.query_endpoints(project_id=project_id)
    assert [endpoint.id for endpoint in queried] == [last.id, first.id]
    assert str(foreign.id) not in caplog.text

    filtered = await dao.query_endpoints(
        project_id=project_id,
        endpoint=MCPEndpointQuery(auth_mode=MCPAuthScheme.OAUTH, slug=first.slug),
    )
    assert [endpoint.id for endpoint in filtered] == [first.id]

    page = await dao.query_endpoints(
        project_id=project_id, windowing=Windowing(limit=2)
    )
    assert [endpoint.id for endpoint in page] == [last.id]
    next_page = await dao.query_endpoints(
        project_id=project_id, windowing=Windowing(limit=2, next=invalid.id)
    )
    assert [endpoint.id for endpoint in next_page] == [first.id]


async def test_query_endpoints_filters_by_auth_mode_and_slug(seeded_project):
    dao = MCPEndpointsDAO(engine=get_transactions_engine())
    project_id = seeded_project["project_id"]
    user_id = seeded_project["user_id"]

    oauth_endpoint = await dao.create_endpoint(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint=_create_dto(slug="acme-notion-query-oauth"),
    )
    none_endpoint = await dao.create_endpoint(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint=MCPEndpointCreate(
            slug="acme-notion-query-none",
            auth_mode=MCPAuthScheme.NONE,
            data=MCPEndpointData(
                route=MCPEndpointRoute(base_url="https://open.acme.com")
            ),
        ),
    )

    by_auth_mode = await dao.query_endpoints(
        project_id=project_id,
        #
        endpoint=MCPEndpointQuery(auth_mode=MCPAuthScheme.NONE),
    )
    assert {e.id for e in by_auth_mode} == {none_endpoint.id}

    by_slug = await dao.query_endpoints(
        project_id=project_id,
        #
        endpoint=MCPEndpointQuery(slug="acme-notion-query-oauth"),
    )
    assert {e.id for e in by_slug} == {oauth_endpoint.id}


async def test_deleting_secret_sets_endpoint_secret_id_null(seeded_project):
    """D18/§2.1: a dead secret must not silently delete configuration."""
    dao = MCPEndpointsDAO(engine=get_transactions_engine())
    project_id = seeded_project["project_id"]
    user_id = seeded_project["user_id"]
    secret_id = seeded_project["secret_id"]

    create = _create_dto(slug="acme-notion-fk-set-null")
    create.secret_id = secret_id
    created = await dao.create_endpoint(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint=create,
    )
    assert created.secret_id == secret_id

    engine = get_transactions_engine()
    async with engine.session() as session:
        await session.execute(
            text("DELETE FROM secrets WHERE id = :id"), {"id": secret_id}
        )
        await session.commit()

    survivor = await dao.fetch_endpoint(
        project_id=project_id,
        #
        endpoint_id=created.id,
    )
    assert survivor is not None
    assert survivor.secret_id is None


async def test_create_refuses_a_credential_from_another_project(
    seeded_project, other_project
):
    """OR62 on the MCP plane: same foreign key, same gap, same check."""
    dao = MCPEndpointsDAO(engine=get_transactions_engine())
    project_id = seeded_project["project_id"]
    user_id = seeded_project["user_id"]

    create = _create_dto(slug="acme-foreign-create")
    create.secret_id = other_project["secret_id"]

    with pytest.raises(SecretInvalidError):
        await dao.create_endpoint(
            project_id=project_id,
            user_id=user_id,
            #
            endpoint=create,
        )

    assert (
        await dao.fetch_endpoint_by_slug(
            project_id=project_id,
            #
            slug="acme-foreign-create",
        )
        is None
    )


async def test_edit_refuses_rebinding_to_another_projects_credential(
    seeded_project, other_project
):
    """The MCP edit path re-binds the credential on every call (OAuth connect, invalidate)."""
    dao = MCPEndpointsDAO(engine=get_transactions_engine())
    project_id = seeded_project["project_id"]
    user_id = seeded_project["user_id"]

    created = await dao.create_endpoint(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint=_create_dto(slug="acme-foreign-edit"),
    )
    assert created.secret_id is None

    with pytest.raises(SecretInvalidError):
        await dao.edit_endpoint(
            project_id=project_id,
            user_id=user_id,
            #
            endpoint=MCPEndpointEdit(
                id=created.id,
                auth_mode=MCPAuthScheme.OAUTH,
                secret_id=other_project["secret_id"],
                data=MCPEndpointData(
                    route=MCPEndpointRoute(base_url="https://mcp.acme.com"),
                ),
            ),
        )

    refetched = await dao.fetch_endpoint(project_id=project_id, endpoint_id=created.id)
    assert refetched.secret_id is None


async def test_a_create_with_no_slug_is_given_one_rather_than_silently_failing(
    seeded_project,
):
    """`slug` is NOT NULL, and a create without one used to raise a not-null violation
    that the DAO's suppress decorator swallowed: the route answered `200 {"count": 0}`
    and wrote nothing. The service derives the slug now, so the row exists and is
    reachable by it."""
    from oss.src.core.gateways.mcps.service import derive_endpoint_slug

    dao = MCPEndpointsDAO(engine=get_transactions_engine())
    project_id = seeded_project["project_id"]
    user_id = seeded_project["user_id"]

    create = MCPEndpointCreate(
        name="Acme, personal",
        auth_mode=MCPAuthScheme.NONE,
        data=MCPEndpointData(route=MCPEndpointRoute(base_url="https://mcp.acme.com")),
    )
    assert create.slug is None
    create.slug = derive_endpoint_slug(create)

    created = await dao.create_endpoint(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint=create,
    )

    assert created is not None
    assert created.slug.startswith("acme-personal-")
    fetched = await dao.fetch_endpoint_by_slug(
        project_id=project_id,
        #
        slug=created.slug,
    )
    assert fetched is not None and fetched.id == created.id


async def test_a_create_the_database_refuses_reaches_the_caller(seeded_project):
    """The other half: whatever the derivation does not cover must not be swallowed
    into a `None` the route reports as a zero-count success."""
    from sqlalchemy.exc import IntegrityError

    dao = MCPEndpointsDAO(engine=get_transactions_engine())

    with pytest.raises(IntegrityError):
        await dao.create_endpoint(
            project_id=seeded_project["project_id"],
            user_id=seeded_project["user_id"],
            #
            endpoint=_create_dto(slug=None),
        )


@pytest.mark.asyncio
async def test_bind_refuses_a_credential_from_another_project_out_loud(
    seeded_project, other_project
):
    """D20. The credential write carried a bare exception suppressor, so the tenant
    refusal was swallowed and the method answered `None`. Tenant isolation held either
    way — the exception aborts the transaction before the commit — but the connect route
    turned that `None` into a reported success that had bound nothing."""
    dao = MCPEndpointsDAO(engine=get_transactions_engine())
    project_id = seeded_project["project_id"]
    user_id = seeded_project["user_id"]

    created = await dao.create_endpoint(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint=_create_dto(slug="acme-foreign-bind"),
    )

    with pytest.raises(SecretInvalidError):
        await dao.bind_endpoint_secret(
            project_id=project_id,
            user_id=user_id,
            #
            endpoint_id=created.id,
            secret_id=other_project["secret_id"],
        )

    refetched = await dao.fetch_endpoint(project_id=project_id, endpoint_id=created.id)
    assert refetched.secret_id is None


@pytest.mark.asyncio
async def test_caching_discovery_keeps_the_credential_the_connection_holds(
    seeded_project,
):
    """D31, against the database rather than a stand-in.

    The connect route reads the connection, makes an outbound call, and only then writes
    what discovery found. The write used to replay the row from that pre-call snapshot,
    so a callback that bound a grant in the meantime had its handle overwritten with the
    `None` the snapshot carried.

    The unit cases for this merge by construction, because their store is a dictionary
    that only assigns the key it was given. This one asserts the property the real column
    has to have: two writers, one row, and the second must not carry the first away.
    """
    dao = MCPEndpointsDAO(engine=get_transactions_engine())
    project_id = seeded_project["project_id"]
    user_id = seeded_project["user_id"]

    created = await dao.create_endpoint(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint=_create_dto(slug="acme-discovery-keeps-handle"),
    )
    assert created.secret_id is None

    # What the route is holding: the connection as it was before it dialled out.
    snapshot = await dao.fetch_endpoint(project_id=project_id, endpoint_id=created.id)
    assert snapshot.secret_id is None

    # Meanwhile the callback binds the grant this consent produced.
    await dao.bind_endpoint_secret(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint_id=created.id,
        secret_id=seeded_project["secret_id"],
    )

    # Now discovery's write lands, built from the snapshot above.
    cached = await dao.cache_endpoint_discovery(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint_id=snapshot.id,
        oauth=MCPOAuthData(
            resource="https://mcp.acme.com/",
            authorization_server="https://auth.acme.com/",
            scopes_offered=["read", "write"],
        ),
    )

    assert cached is not None
    stored = await dao.fetch_endpoint(project_id=project_id, endpoint_id=created.id)
    # The handle the callback wrote is still there.
    assert stored.secret_id == seeded_project["secret_id"]
    assert stored.flags.is_valid is True
    # And discovery's own metadata landed.
    assert stored.data.oauth is not None
    assert stored.data.oauth.scopes_offered == ["read", "write"]
    assert stored.data.oauth.authorization_server == "https://auth.acme.com/"
    # Everything else the connection was created with is untouched.
    assert stored.data.route.base_url == "https://mcp.acme.com"
    assert stored.data.tools.allowlist == ["search"]
    assert stored.data.settings.timeout_seconds == 10.0
    assert stored.name == "Acme Notion"


async def test_a_recorded_check_keeps_the_rest_of_the_connection(seeded_project):
    dao = MCPEndpointsDAO(engine=get_transactions_engine())
    project_id = seeded_project["project_id"]
    user_id = seeded_project["user_id"]
    created = await dao.create_endpoint(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint=_create_dto(slug="acme-check"),
    )
    checked_at = datetime.now(timezone.utc)

    await dao.record_endpoint_check(
        project_id=project_id,
        user_id=user_id,
        #
        endpoint_id=created.id,
        check=MCPEndpointCheck(
            ok=False, reason="The server did not answer.", checked_at=checked_at
        ),
    )

    stored = await dao.fetch_endpoint(project_id=project_id, endpoint_id=created.id)
    assert stored.data.check == MCPEndpointCheck(
        ok=False, reason="The server did not answer.", checked_at=checked_at
    )
    assert stored.data.route.base_url == "https://mcp.acme.com"
    assert stored.data.tools.allowlist == ["search"]
