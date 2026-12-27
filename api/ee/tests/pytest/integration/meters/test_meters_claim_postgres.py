"""`claim` saves the amount being reported and `bump` clears it, against Postgres."""

import pytest

from ee.src.core.meters.types import MeterDTO
from ee.src.dbs.postgres.meters.dao import MetersDAO
from ee.tests.pytest.integration.meters.test_meters_rekey_postgres import _insert
from oss.tests.pytest.utils.membership_seed import (
    delete_seeded_organization,
    execute,
    seed_organization,
)

pytestmark = pytest.mark.integration


@pytest.fixture
async def organization_id():
    seeded = await seed_organization(members={})
    yield seeded.organization_id
    await delete_seeded_organization(seeded)


async def _seed(organization_id):
    await _insert(
        org=organization_id,
        wrk=None,
        prj=None,
        usr=None,
        key="TRACES_INGESTED",
        value=361,
        synced=0,
    )


async def _read(organization_id) -> MeterDTO:
    (meter,) = [
        meter
        for meter in await MetersDAO().dump()
        if meter.organization_id == organization_id
    ]
    return meter


async def test_a_claimed_amount_survives_later_usage_until_the_bump(organization_id):
    dao = MetersDAO()
    await _seed(organization_id)
    assert await dao.claim(meter=await _read(organization_id))
    await execute(
        "UPDATE meters SET value = 720 WHERE organization_id = :o",
        {"o": organization_id},
    )

    meter = await _read(organization_id)
    assert (meter.value, meter.synced, meter.reporting) == (720, 0, 361)
    assert not await dao.claim(meter=meter)
    assert (await _read(organization_id)).reporting == 361

    meter.synced = meter.reporting
    await dao.bump(meters=[meter], synced_read={meter.meter_id: 0})

    meter = await _read(organization_id)
    assert (meter.value, meter.synced, meter.reporting) == (720, 361, None)


async def test_a_row_that_moved_since_the_dump_is_not_claimed(organization_id):
    dao = MetersDAO()
    await _seed(organization_id)
    meter = await _read(organization_id)
    await execute(
        "UPDATE meters SET synced = 100 WHERE organization_id = :o",
        {"o": organization_id},
    )

    assert not await dao.claim(meter=meter)
    assert (await _read(organization_id)).reporting is None
