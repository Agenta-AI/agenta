"""The fraud check holds the right wallet in the agent profile.

The agent profile registers no wallet service. The fraud service builds one on first use,
for credits that an earlier full-profile deployment granted. Only the verdict of the
fraud model and its settings are replaced here: both come from outside services.
"""

import subprocess
import sys
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, insert, select
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

from oss.src.models.db_models import OrganizationDB, ProjectDB, UserDB

from oss.tests.pytest.utils.api_profile import API_DIR, profile_environment
from oss.tests.pytest.utils.postgres import (
    declares_no_database,
    resolve_core_uri,
    skip_for_declared_absence,
    unreachable,
)

from ee.src.core.fraud.types import NO_GRANTS_FLAG
from ee.src.core.subscriptions.settings import get_free_plan
from ee.src.dbs.postgres.subscriptions.dbes import SubscriptionDBE
from ee.src.dbs.postgres.wallets.dbes import WalletBalanceDBE, WalletCreditDBE

pytestmark = pytest.mark.integration


# The profile is read once at import, so the check needs a new interpreter.
_SCRIPT = """
import asyncio, sys
from uuid import UUID
from sqlalchemy import insert
import ee.src.main as ee
from ee.src.core.fraud import service as fraud
from ee.src.core.fraud.types import FraudCheckConfig

user_id, project_id, purchase_id = sys.argv[1:]
assert ee.wallets_service is None
assert "ee.src.dbs.postgres.wallets.dao" not in sys.modules


async def read_config():
    return FraudCheckConfig()


async def flag_every_account(**_):
    return 1.0


fraud.read_fraud_check_config = read_config
fraud.ask_noul = flag_every_account
mark_no_grants = ee.fraud_dao.mark_no_grants


async def mark_then_purchase(**kwargs):
    # A payment that lands after the last payment check and before the hold.
    from ee.src.dbs.postgres.wallets.dbes import WalletCreditDBE

    await mark_no_grants(**kwargs)
    async with ee.fraud_dao.engine.session() as session:
        await session.execute(
            insert(WalletCreditDBE).values(
                id=UUID(purchase_id),
                organization_id=kwargs["organization_id"],
                credit_kind="purchase",
                amount_musd=1000,
                priority=100,
            )
        )


ee.fraud_dao.mark_no_grants = mark_then_purchase


async def main():
    await fraud.check_api_key_creation(user_id=user_id, project_id=project_id)
    await ee.fraud_dao.engine.close()


asyncio.run(main())
"""


@pytest.fixture
async def core_engine():
    if declares_no_database():
        skip_for_declared_absence()
    uri = resolve_core_uri()
    if uri is None:
        raise unreachable("core")
    engine = create_async_engine(uri, poolclass=NullPool)
    yield engine
    await engine.dispose()


def _credit(organization_id: UUID, kind: str, **values) -> dict:
    return {
        "id": uuid4(),
        "organization_id": organization_id,
        "credit_kind": kind,
        "amount_musd": 1000,
        "priority": 100,
        "end_time": datetime.now(timezone.utc) + timedelta(days=1),
        "deleted_at": None,
        **values,
    }


@pytest.fixture
async def account(core_engine):
    """One user who owns two free organizations with live credits. The selected
    organization also has an expired credit and a deleted credit."""
    user_id, selected, other, project_id = (uuid4() for _ in range(4))
    now = datetime.now(timezone.utc)
    eligible = [_credit(selected, "signup_grant"), _credit(selected, "daily_free")]
    credits = [
        *eligible,
        _credit(selected, "daily_free", end_time=now - timedelta(days=1)),
        _credit(selected, "daily_free", deleted_at=now),
        _credit(other, "signup_grant"),
        _credit(other, "daily_free"),
    ]
    organizations = (selected, other)
    try:
        async with core_engine.begin() as connection:
            await connection.execute(
                insert(UserDB).values(
                    id=user_id,
                    uid=str(user_id),
                    username="wallet-hold-test",
                    email=f"{user_id.hex}@{user_id.hex}.example",
                )
            )
            await connection.execute(
                insert(OrganizationDB),
                [{"id": id_, "owner_id": user_id} for id_ in organizations],
            )
            await connection.execute(
                insert(ProjectDB).values(
                    id=project_id,
                    project_name="wallet-hold-test",
                    organization_id=selected,
                )
            )
            await connection.execute(
                insert(SubscriptionDBE),
                [
                    {"organization_id": id_, "plan": get_free_plan(), "active": True}
                    for id_ in organizations
                ],
            )
            await connection.execute(insert(WalletCreditDBE), credits)
        yield {
            "user_id": user_id,
            "project_id": project_id,
            "selected": selected,
            "other": other,
            "eligible": {credit["id"] for credit in eligible},
        }
    finally:
        async with core_engine.begin() as connection:
            for table in (WalletBalanceDBE, WalletCreditDBE):
                await connection.execute(
                    delete(table).where(table.organization_id.in_(organizations))
                )
            # The project and the subscriptions go with their organization.
            await connection.execute(
                delete(OrganizationDB).where(OrganizationDB.id.in_(organizations))
            )
            await connection.execute(delete(UserDB).where(UserDB.id == user_id))


async def _read_credits(engine, organizations) -> dict:
    async with engine.connect() as connection:
        rows = await connection.execute(
            select(WalletCreditDBE.__table__).where(
                WalletCreditDBE.organization_id.in_(organizations)
            )
        )
        return {row.id: dict(row._mapping) for row in rows}


async def test_agent_profile_hold_expires_only_the_grants_of_the_selected_organization(
    core_engine, account
):
    organizations = (account["selected"], account["other"])
    purchase_id = uuid4()
    before = await _read_credits(core_engine, organizations)

    ids = (account["user_id"], account["project_id"], purchase_id)
    started_at = datetime.now(timezone.utc)
    result = subprocess.run(
        [sys.executable, "-c", _SCRIPT, *map(str, ids)],
        cwd=API_DIR,
        env={
            **profile_environment(),
            "AGENTA_API_PROFILE": "agent",
            "POSTGRES_URI_CORE": resolve_core_uri(),
        },
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert result.returncode == 0, result.stderr[-4000:]

    after = await _read_credits(core_engine, organizations)
    assert purchase_id in after, (result.stdout + result.stderr)[-4000:]
    purchase = after.pop(purchase_id)
    assert purchase["organization_id"] == account["selected"]
    assert purchase["end_time"] is None

    changed = {id_ for id_, credit in after.items() if credit != before[id_]}
    assert changed == account["eligible"]
    for id_ in changed:
        assert started_at <= after[id_]["end_time"] <= datetime.now(timezone.utc)
        previous = datetime.fromisoformat(
            after[id_]["data"]["revoked"]["previous_end_time"]
        )
        assert previous == before[id_]["end_time"]

    async with core_engine.connect() as connection:
        rows = await connection.execute(
            select(OrganizationDB.id, OrganizationDB.flags).where(
                OrganizationDB.id.in_(organizations)
            )
        )
        flags = {row.id: row.flags for row in rows}
    assert flags[account["selected"]][NO_GRANTS_FLAG] is True
    assert flags[account["other"]] is None
