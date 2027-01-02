"""The trace cleanup of the agent profile deletes only expired traces.

An operator can switch to the agent profile while the database still holds traces. The
cleanup must continue to apply the retention period of each organization's plan.

The test starts a new interpreter, because the profile and the plans are read once at
import. It calls the service behind `/admin/spans/flush` directly. The HTTP route, its
Redis lock and the scheduled job have their own tests.
"""

import json
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from sqlalchemy import delete, select

from ee.src.core.access.controls import get_plans
from ee.src.core.access.entitlements.types import (
    Counter,
    DefaultPlan,
    Retention,
    Tracker,
)
from ee.src.core.subscriptions.types import SubscriptionDTO
from ee.src.dbs.postgres.subscriptions.dao import SubscriptionsDAO
from oss.src.dbs.postgres.shared.engine import (
    get_analytics_engine,
    get_transactions_engine,
)
from oss.src.dbs.postgres.tracing.dbes import SpanDBE
from oss.src.utils.env import env
from oss.tests.pytest.utils.api_profile import API_DIR, profile_environment
from oss.tests.pytest.utils.membership_seed import (
    delete_seeded_organization,
    seed_organization,
)
from oss.tests.pytest.utils.postgres import (
    declares_no_database,
    resolve_core_uri,
    resolve_tracing_uri,
    skip_for_declared_absence,
    unreachable,
)

pytestmark = pytest.mark.integration

AGES_IN_DAYS = (1, 60, 120)


def _trace(project_id, age: int) -> SpanDBE:
    created_at = datetime.now(timezone.utc) - timedelta(days=age)
    return SpanDBE(
        project_id=project_id,
        trace_id=uuid4(),
        span_id=uuid4(),
        span_kind="SPAN_KIND_INTERNAL",
        span_name=str(age),
        start_time=created_at,
        end_time=created_at,
        status_code="STATUS_CODE_UNSET",
        created_at=created_at,
    )


async def _clean_up(plans: list[str]) -> dict:
    """Run the cleanup for one organization per plan, and return the ages that remain."""
    import ee.src.main as ee_main

    assert env.agenta.api.profile == "agent"
    # The cleanup covers every plan with a retention period. Any other plan here would
    # delete the traces of organizations that this test does not own.
    assert plans == [
        slug
        for slug, entry in get_plans().items()
        if (quota := (entry.get(Tracker.COUNTERS) or {}).get(Counter.TRACES_INGESTED))
        and quota.retention is not None
    ]

    seeded = {}
    try:
        for plan in plans:
            seeded[plan] = await seed_organization(members={})
            await SubscriptionsDAO().create(
                subscription=SubscriptionDTO(
                    organization_id=seeded[plan].organization_id, plan=plan, active=True
                )
            )
        async with get_analytics_engine().session() as session:
            session.add_all(
                _trace(organization.project_ids[0], age)
                for organization in seeded.values()
                for age in AGES_IN_DAYS
            )
            await session.commit()

        await ee_main.spans_retention_router.tracing_service.flush_spans()

        remaining = {}
        async with get_analytics_engine().session() as session:
            for plan, organization in seeded.items():
                names = await session.scalars(
                    select(SpanDBE.span_name).where(
                        SpanDBE.project_id == organization.project_ids[0]
                    )
                )
                remaining[plan] = sorted(int(name) for name in names)
        return remaining
    finally:
        for organization in seeded.values():
            async with get_analytics_engine().session() as session:
                await session.execute(
                    delete(SpanDBE).where(
                        SpanDBE.project_id == organization.project_ids[0]
                    )
                )
                await session.commit()
            await delete_seeded_organization(organization)


async def _main(plans: list[str]) -> None:
    try:
        result = await _clean_up(plans)
    finally:
        await get_transactions_engine().close()
        await get_analytics_engine().close()
    print(json.dumps(result))


def test_the_cleanup_applies_the_retention_period_of_each_organization():
    if declares_no_database():
        skip_for_declared_absence()
    core, tracing = resolve_core_uri(), resolve_tracing_uri()
    if core is None or tracing is None:
        raise unreachable("core" if core is None else "tracing")

    # New names for each run, so that the cleanup finds only the organizations of this run.
    # Startup needs the built-in plans. Without a retention period, the cleanup skips them.
    monthly, quarterly = [f"retention-{uuid4()}" for _ in range(2)]
    plans = {plan.value: {} for plan in DefaultPlan}
    for slug, retention in (
        (monthly, Retention.MONTHLY),
        (quarterly, Retention.QUARTERLY),
    ):
        plans[slug] = {
            "counters": {Counter.TRACES_INGESTED.value: {"retention": retention.value}}
        }

    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "import asyncio, sys; from ee.tests.pytest.integration.agent_profile."
            "test_retention import _main; asyncio.run(_main(sys.argv[1:]))",
            monthly,
            quarterly,
        ],
        cwd=API_DIR,
        env={
            **profile_environment(),
            "POSTGRES_URI_CORE": core,
            "POSTGRES_URI_TRACING": tracing,
            "AGENTA_API_PROFILE": "agent",
            "AGENTA_API_CACHING_ENABLED": "false",
            "AGENTA_LOG_CONSOLE_ENABLED": "false",
            "AGENTA_ACCESS_PLANS": json.dumps(plans),
        },
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert result.returncode == 0, result.stderr[-4000:]
    assert json.loads(result.stdout.strip().splitlines()[-1]) == {
        monthly: [1],
        quarterly: [1, 60],
    }
