"""The record quota in the agent profile, with the production worker and Postgres.

Each case starts a new interpreter with `AGENTA_API_PROFILE=agent`, because the profile and
the plans are read once at import. The case gets its worker from `entrypoints.worker_streams`
and its quota from the plan overlay that an operator sets. Redis is the only replaced part
(fakeredis).

Requires the migrated core and tracing databases at POSTGRES_URI_CORE and
POSTGRES_URI_TRACING. Both databases must be reachable.
"""

import json
import socket
import subprocess
import sys
import zlib
from contextlib import asynccontextmanager
from uuid import UUID, uuid4

import pytest
from orjson import dumps
from sqlalchemy import text

from ee.src.core.access.entitlements.service import bootstrap_entitlements_services
from ee.src.core.meters.service import MetersService
from ee.src.core.subscriptions.types import SubscriptionDTO
from ee.src.dbs.postgres.meters.dao import MetersDAO
from ee.src.dbs.postgres.subscriptions.dao import SubscriptionsDAO
from oss.src.dbs.postgres.shared.engine import (
    TransactionsEngine,
    get_analytics_engine,
    get_transactions_engine,
)
from oss.src.utils.env import env

from oss.tests.pytest.utils.api_profile import API_DIR, profile_environment
from oss.tests.pytest.utils.postgres import (
    declares_no_database,
    resolve_core_uri,
    resolve_tracing_uri,
    skip_for_declared_absence,
    unreachable,
)
from oss.tests.pytest.utils.membership_seed import (
    delete_seeded_organization,
    fetch_all,
    seed_organization,
)

pytestmark = pytest.mark.integration

PLAN = "self_hosted_community"
LIMIT = 2


class _Organization:
    def __init__(self, seeded):
        self.seeded = seeded
        self.id: UUID = seeded.organization_id
        self.project_id: UUID = seeded.project_ids[0]
        self.session_id = f"record-quota-{uuid4()}"

    async def subscribe(self) -> None:
        await SubscriptionsDAO().create(
            subscription=SubscriptionDTO(
                organization_id=self.id, plan=PLAN, active=True
            )
        )

    async def stored_records(self) -> int:
        async with get_analytics_engine().session() as session:
            result = await session.execute(
                text("SELECT count(*) FROM records WHERE project_id = :project_id"),
                {"project_id": self.project_id},
            )
            return result.scalar_one()

    async def metered_records(self) -> list[int]:
        rows = await fetch_all(
            "SELECT value FROM meters "
            "WHERE organization_id = :id AND key = 'RECORDS_INGESTED'",
            {"id": self.id},
        )
        return [row["value"] for row in rows]

    async def delete(self) -> None:
        async with get_analytics_engine().session() as session:
            for table in ("records", "session_sequence_cursors"):
                await session.execute(
                    text(f"DELETE FROM {table} WHERE project_id = :project_id"),
                    {"project_id": self.project_id},
                )
        await delete_seeded_organization(self.seeded)


@asynccontextmanager
async def _organization(*, subscribed: bool = True):
    organization = _Organization(await seed_organization(members={}))
    try:
        if subscribed:
            await organization.subscribe()
        yield organization
    finally:
        await organization.delete()


class _Ingest:
    """One worker on its own stream, driven one pass at a time as `run()` does."""

    def __init__(self, worker):
        self.worker = worker

    @classmethod
    async def start(cls) -> "_Ingest":
        import fakeredis.aioredis as fakeredis

        from entrypoints import worker_streams

        assert env.agenta.api.profile == "agent"
        assert "spans" not in worker_streams.ALL_STREAMS
        worker = await worker_streams._build_records_worker(fakeredis.FakeRedis())
        await worker.create_consumer_group()
        return cls(worker)

    async def send(self, organization: _Organization, count: int) -> None:
        for _ in range(count):
            message = {
                "organization_id": str(organization.id),
                "project_id": str(organization.project_id),
                "record_event": {
                    "project_id": str(organization.project_id),
                    "session_id": organization.session_id,
                    "record_id": str(uuid4()),
                    "record_type": "message",
                },
            }
            await self.worker.redis.xadd(
                self.worker.stream_name, {"data": zlib.compress(dumps(message))}
            )

    async def process(self, batch=None) -> list:
        batch = batch or await self.worker.read_batch()
        _, acked_ids = await self.worker.process_batch(batch)
        await self.worker.ack_and_delete(acked_ids)
        return batch

    async def pending(self) -> int:
        summary = await self.worker.redis.xpending(
            self.worker.stream_name, self.worker.consumer_group
        )
        return summary["pending"]


async def _exhausted_quota() -> dict:
    bootstrap_entitlements_services()
    ingest = await _Ingest.start()
    async with _organization() as exhausted, _organization() as other:
        await ingest.send(exhausted, LIMIT)
        await ingest.process()
        stored_at_limit = await exhausted.stored_records()

        await ingest.send(exhausted, 1)
        await ingest.send(other, 1)
        await ingest.process()
        return {
            "stored_at_limit": stored_at_limit,
            "stored_after_limit": await exhausted.stored_records(),
            "metered": await exhausted.metered_records(),
            "dropped": ingest.worker.dropped_messages,
            "pending": await ingest.pending(),
            "stored_for_other_organization": await other.stored_records(),
        }


async def _missing_subscription() -> dict:
    bootstrap_entitlements_services()
    ingest = await _Ingest.start()
    async with _organization(subscribed=False) as organization:
        await ingest.send(organization, 1)
        batch = await ingest.process()
        deferred = {
            "stored": await organization.stored_records(),
            "dropped": ingest.worker.dropped_messages,
            "pending": await ingest.pending(),
        }

        await organization.subscribe()
        await ingest.process(batch)
        return {
            "deferred": deferred,
            "stored_after_repair": await organization.stored_records(),
            "pending_after_repair": await ingest.pending(),
        }


async def _meter_outage() -> dict:
    with socket.socket() as unused:
        # Bound but not listening, so Postgres connections to it are refused.
        unused.bind(("127.0.0.1", 0))
        get_transactions_engine()
        uri_core = env.postgres.uri_core
        env.postgres.uri_core = (
            f"postgresql+asyncpg://nobody:nothing@127.0.0.1:{unused.getsockname()[1]}/x"
        )
        unreachable = TransactionsEngine()
        env.postgres.uri_core = uri_core

        bootstrap_entitlements_services()
        ingest = await _Ingest.start()
        async with _organization() as organization:
            await ingest.send(organization, LIMIT)
            await ingest.process()

            bootstrap_entitlements_services(
                meters_service=MetersService(meters_dao=MetersDAO(engine=unreachable))
            )
            await ingest.send(organization, 1)
            await ingest.process()
            return {
                "stored": await organization.stored_records(),
                "metered": await organization.metered_records(),
                "dropped": ingest.worker.dropped_messages,
                "pending": await ingest.pending(),
            }


async def _run(name: str) -> None:
    try:
        result = await globals()[name]()
    finally:
        await get_transactions_engine().close()
        await get_analytics_engine().close()
    print(json.dumps(result))


def _in_agent_profile(scenario) -> dict:
    if declares_no_database():
        skip_for_declared_absence()
    core = resolve_core_uri()
    tracing = resolve_tracing_uri()
    if core is None:
        raise unreachable("core")
    if tracing is None:
        raise unreachable("tracing")

    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "import asyncio; from ee.tests.pytest.integration.agent_profile.test_record_quota import _run; "
            f"asyncio.run(_run({scenario.__name__!r}))",
        ],
        cwd=API_DIR,
        env={
            **profile_environment(),
            "POSTGRES_URI_CORE": core,
            "POSTGRES_URI_TRACING": tracing,
            "AGENTA_API_PROFILE": "agent",
            "AGENTA_API_CACHING_ENABLED": "false",
            "AGENTA_LOG_CONSOLE_ENABLED": "false",
            "AGENTA_ACCESS_DEFAULT_PLAN": PLAN,
            "AGENTA_ACCESS_DEFAULT_PLAN_OVERLAY": json.dumps(
                {"counters": {"records_ingested": {"limit": LIMIT}}}
            ),
        },
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert result.returncode == 0, result.stderr[-4000:]
    return json.loads(result.stdout.strip().splitlines()[-1])


def test_an_exhausted_quota_prevents_persistence_for_that_organization_only():
    assert _in_agent_profile(_exhausted_quota) == {
        "stored_at_limit": LIMIT,
        "stored_after_limit": LIMIT,
        "metered": [LIMIT],
        "dropped": 1,
        "pending": 0,
        "stored_for_other_organization": 1,
    }


def test_a_missing_subscription_leaves_the_record_pending_until_it_is_repaired():
    assert _in_agent_profile(_missing_subscription) == {
        "deferred": {"stored": 0, "dropped": 0, "pending": 1},
        "stored_after_repair": 1,
        "pending_after_repair": 0,
    }


def test_a_meter_outage_stores_a_record_above_the_quota_without_metering_it():
    """`check_entitlements` fails open on every error that is not a configuration error."""
    assert _in_agent_profile(_meter_outage) == {
        "stored": LIMIT + 1,
        "metered": [LIMIT],
        "dropped": 0,
        "pending": 0,
    }
