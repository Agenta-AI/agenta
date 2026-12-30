"""The usage report job delivers every counted trace to Stripe once.

Runs `MetersService.report` against an in-memory meter row and a stand-in for Stripe's
meter API that refuses a repeated identifier, as Stripe does.
"""

from types import SimpleNamespace
from uuid import uuid4

import pytest

from ee.src.core.meters import service as service_module
from ee.src.core.meters.service import MetersService
from ee.src.core.meters.types import MeterDTO, Meters
from ee.src.core.subscriptions.types import SubscriptionDTO


class _InvalidRequestError(Exception):
    pass


class _Stripe:
    def __init__(self):
        self.events: dict[str, int] = {}
        self.requests: list[tuple[str, int]] = []
        self.reachable = True
        self.answers = True
        self.error = SimpleNamespace(InvalidRequestError=_InvalidRequestError)
        self.billing = SimpleNamespace(MeterEvent=SimpleNamespace(create=self._create))

    @property
    def total(self) -> int:
        return sum(self.events.values())

    def _create(self, *, event_name, payload, identifier):
        self.requests.append((identifier, payload["delta"]))
        if not self.reachable:
            raise ConnectionError("not delivered")
        duplicate = identifier in self.events
        if not duplicate:
            self.events[identifier] = payload["delta"]
        if not self.answers:
            raise TimeoutError("no response")
        if duplicate:
            raise _InvalidRequestError(
                f"An event already exists with identifier {identifier}"
            )


class _MetersDAO:
    """One meter row, with the compare-and-set rules of the Postgres DAO."""

    def __init__(self, *, value: int, synced: int):
        self.row = MeterDTO(
            organization_id=uuid4(),
            year=2026,
            month=12,
            key=Meters.TRACES_INGESTED,
            value=value,
            synced=synced,
            subscription=SubscriptionDTO(
                organization_id=uuid4(),
                customer_id="cus_test",
                subscription_id="sub_test",
                plan="cloud_v0_pro",
                active=True,
                anchor=1,
            ),
        )
        self.bump_fails = False
        self.claim_fails = False
        self.claim_misses = False

    async def dump(self, limit=None):
        return [self.row.model_copy()] if self.row.synced != self.row.value else []

    async def claim(self, *, meter):
        if self.claim_fails:
            raise RuntimeError("claim failed")
        pending = (self.row.reporting or 0) > self.row.synced
        if self.claim_misses or pending or self.row.synced != meter.synced:
            return False
        self.row.reporting = meter.value
        return True

    async def bump(self, *, meters, synced_read=None):
        if self.bump_fails:
            raise RuntimeError("bump failed")
        for meter in meters:
            if (
                self.row.synced == synced_read[meter.meter_id]
                and self.row.value >= meter.synced
            ):
                self.row.synced = meter.synced
                self.row.reporting = None


@pytest.fixture
def stripe(monkeypatch):
    stand_in = _Stripe()
    monkeypatch.setattr(service_module, "_load_stripe", lambda: stand_in)
    return stand_in


@pytest.fixture
def dao():
    return _MetersDAO(value=44_833, synced=44_472)


async def test_a_run_without_failures_sends_one_event(stripe, dao):
    await MetersService(meters_dao=dao).report()

    assert [delta for _, delta in stripe.requests] == [361]
    assert (dao.row.synced, dao.row.reporting) == (44_833, None)


async def test_usage_that_arrives_after_a_failed_bump_is_reported(stripe, dao):
    service = MetersService(meters_dao=dao)
    dao.bump_fails = True
    await service.report()

    dao.bump_fails = False
    dao.row.value = 45_192
    await service.report()

    assert [delta for _, delta in stripe.requests] == [361, 361, 359]
    assert stripe.total == 45_192 - 44_472
    assert dao.row.synced == 45_192


@pytest.mark.parametrize("delivered", [True, False])
async def test_usage_that_arrives_after_a_failed_call_is_reported(
    stripe, dao, delivered
):
    service = MetersService(meters_dao=dao)
    stripe.reachable = delivered
    stripe.answers = False
    await service.report()

    stripe.reachable = stripe.answers = True
    dao.row.value = 45_192
    await service.report()

    assert stripe.total == 45_192 - 44_472
    assert dao.row.synced == 45_192


@pytest.mark.parametrize("failure", ["claim_fails", "claim_misses"])
async def test_an_amount_that_was_not_saved_is_not_sent(stripe, dao, failure):
    setattr(dao, failure, True)
    await MetersService(meters_dao=dao).report()

    assert stripe.requests == []
    assert dao.row.synced == 44_472


async def test_an_amount_the_previous_release_already_passed_is_not_pending(
    stripe, dao
):
    dao.row.reporting = 44_472
    await MetersService(meters_dao=dao).report()

    assert [delta for _, delta in stripe.requests] == [361]
    assert dao.row.synced == 44_833
