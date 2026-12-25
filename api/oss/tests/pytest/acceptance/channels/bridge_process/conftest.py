"""Shared scope for the bridge acceptance suite: a real project and however
many channel_connections rows a test needs, against real Postgres. Mirrors
integration/channels/conftest.py's channels_scope, generalised to N
connections since the point of this suite is two bridges at once.
"""

import uuid
from typing import Any, Dict, Optional

import pytest
from sqlalchemy import text

import oss.src.dbs.postgres.shared.engine as engine_module
import oss.src.models.db_models  # noqa: F401
from oss.src.core.channels.adapters.bridge.adapter import _DEFAULT_CAPABILITIES
from oss.src.core.channels.dtos import ChannelKeyGrain
from oss.src.core.channels.utils import compose_external_key
from oss.src.dbs.postgres.channels.dbes import ChannelConnectionDBE
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.tests.pytest.utils.postgres import require_core_uri

pytestmark = pytest.mark.integration


@pytest.fixture(autouse=True)
def _skip_without_postgres():
    require_core_uri()


@pytest.fixture(autouse=True)
def _allow_local_bridge_subprocesses(monkeypatch):
    """This acceptance suite spawns local bridge HTTP subprocesses on
    127.0.0.1:<ephemeral-port>; opt in to insecure egress for the harness."""
    monkeypatch.setattr(
        "oss.src.core.gateways.egress.env.gateway_egress.insecure_allowed", True
    )


@pytest.fixture(autouse=True)
async def _fresh_engine_per_test():
    if engine_module._transactions_engine is not None:
        await engine_module._transactions_engine.close()
    engine_module._transactions_engine = None
    yield
    if engine_module._transactions_engine is not None:
        await engine_module._transactions_engine.close()
        engine_module._transactions_engine = None


@pytest.fixture
async def bridge_scope():
    """A project, cleaned up after the test. Connections are created per-test
    via `make_connection` so each test controls exactly how many bridges (and
    which credentials) exist."""

    engine = get_transactions_engine()
    user_id = uuid.uuid4()
    organization_id = uuid.uuid4()
    workspace_id = uuid.uuid4()
    project_id = uuid.uuid4()

    async with engine.session() as session:
        await session.execute(
            text(
                "INSERT INTO users (id, uid, username, email) "
                "VALUES (:id, :uid, :username, :email)"
            ),
            {
                "id": user_id,
                "uid": str(user_id),
                "username": "bridge-acceptance-test",
                "email": f"bridge-acceptance-{user_id.hex[:8]}@example.com",
            },
        )
        await session.execute(
            text(
                "INSERT INTO organizations (id, name, owner_id) "
                "VALUES (:id, :name, :owner_id)"
            ),
            {
                "id": organization_id,
                "name": "bridge-acceptance-test-org",
                "owner_id": user_id,
            },
        )
        await session.execute(
            text(
                "INSERT INTO workspaces (id, name, organization_id) "
                "VALUES (:id, :name, :organization_id)"
            ),
            {
                "id": workspace_id,
                "name": "bridge-acceptance-test-workspace",
                "organization_id": organization_id,
            },
        )
        await session.execute(
            text(
                "INSERT INTO projects "
                "(id, project_name, workspace_id, organization_id) "
                "VALUES (:id, :project_name, :workspace_id, :organization_id)"
            ),
            {
                "id": project_id,
                "project_name": "bridge-acceptance-test-project",
                "workspace_id": workspace_id,
                "organization_id": organization_id,
            },
        )
        await session.commit()

    connection_ids = []

    async def make_connection(
        *,
        integration_key: str,
        secret: str,
        delivery_url: str,
        capabilities: Optional[Dict[str, Any]] = None,
    ):
        connection_id = uuid.uuid4()
        data = {
            "signing_secret": secret,
            "delivery_url": delivery_url,
            "connection_locator": {"source": integration_key},
        }
        if capabilities is not None:
            data["capabilities"] = capabilities
        external_key = compose_external_key(
            _DEFAULT_CAPABILITIES,
            ChannelKeyGrain.CONNECTION,
            {"source": integration_key},
        )
        async with engine.session() as session:
            session.add(
                ChannelConnectionDBE(
                    id=connection_id,
                    project_id=project_id,
                    slug=f"bridge-channel-{connection_id.hex[:8]}",
                    channel="bridge",
                    external_key=external_key,
                    created_by_id=user_id,
                    data=data,
                    # a registered bridge: routing refuses an unverified row
                    flags={"is_active": True, "is_verified": True},
                )
            )
            await session.commit()
        connection_ids.append(connection_id)
        return connection_id

    yield {
        "engine": engine,
        "project_id": project_id,
        "user_id": user_id,
        "make_connection": make_connection,
    }

    async with engine.session() as session:
        for table in (
            "channel_identity_links",
            "channel_outbox_events",
            "channel_inbox_triggers",
            "channel_inbox_events",
            "channel_threads",
            "channel_grants",
            "channel_spaces",
            "channel_agents",
            "channel_connections",
        ):
            await session.execute(
                text(f"DELETE FROM {table} WHERE project_id = :project_id"),
                {"project_id": project_id},
            )
        await session.execute(
            text("DELETE FROM projects WHERE id = :id"), {"id": project_id}
        )
        await session.execute(
            text("DELETE FROM workspaces WHERE id = :id"), {"id": workspace_id}
        )
        await session.execute(
            text("DELETE FROM organizations WHERE id = :id"),
            {"id": organization_id},
        )
        await session.execute(text("DELETE FROM users WHERE id = :id"), {"id": user_id})
        await session.commit()
