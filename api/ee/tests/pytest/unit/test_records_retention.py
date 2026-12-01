"""Unit tests for the records retention service and the records entitlements.

Session records are kept for every plan for now: no default plan sets a
``retention`` on ``Counter.RECORDS_INGESTED``, so the ``records`` cron job runs
and deletes nothing. The service keeps the delete path so retention can be
turned on later by setting the entitlement again.
"""

from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from ee.src.core.access.entitlements.types import (
    DEFAULT_ENTITLEMENTS,
    Counter,
    Period,
    Quota,
    Retention,
    Tracker,
)
from ee.src.core.sessions.records.service import RecordsRetentionService


def _plan_with_retention(retention: Retention | None) -> dict:
    return {
        Tracker.COUNTERS: {
            Counter.RECORDS_INGESTED: Quota(period=Period.MONTHLY, retention=retention),
        }
    }


def _dao(**overrides) -> SimpleNamespace:
    return SimpleNamespace(
        fetch_projects_with_plan=overrides.get(
            "fetch_projects_with_plan", AsyncMock(return_value=[])
        ),
        delete_records_before_cutoff=overrides.get(
            "delete_records_before_cutoff", AsyncMock(return_value=0)
        ),
    )


def test_default_plans_keep_all_records():
    for plan, entitlements in DEFAULT_ENTITLEMENTS.items():
        quota = entitlements[Tracker.COUNTERS][Counter.RECORDS_INGESTED]
        assert quota.retention is None, plan


@pytest.mark.asyncio
async def test_flush_with_default_plans_deletes_nothing(monkeypatch):
    monkeypatch.setattr(
        "ee.src.core.sessions.records.service.get_plans",
        lambda: {plan.value: ents for plan, ents in DEFAULT_ENTITLEMENTS.items()},
    )
    dao = _dao()
    service = RecordsRetentionService(records_retention_dao=dao)

    await service.flush_records()

    dao.fetch_projects_with_plan.assert_not_called()
    dao.delete_records_before_cutoff.assert_not_called()


@pytest.mark.asyncio
async def test_flush_skips_plans_without_records_retention(monkeypatch):
    plans = {
        "unlimited": _plan_with_retention(None),
        "no_records_counter": {
            Tracker.COUNTERS: {Counter.TRACES_INGESTED: Quota(period=Period.MONTHLY)}
        },
        "display_only": {},
    }
    monkeypatch.setattr("ee.src.core.sessions.records.service.get_plans", lambda: plans)
    dao = _dao()
    service = RecordsRetentionService(records_retention_dao=dao)

    await service.flush_records()

    dao.fetch_projects_with_plan.assert_not_called()
    dao.delete_records_before_cutoff.assert_not_called()


@pytest.mark.asyncio
async def test_flush_deletes_when_retention_is_set(monkeypatch):
    plans = {"plan_a": _plan_with_retention(Retention.HOURLY)}
    monkeypatch.setattr("ee.src.core.sessions.records.service.get_plans", lambda: plans)

    project_a = uuid4()
    project_b = uuid4()
    dao = _dao(
        fetch_projects_with_plan=AsyncMock(side_effect=[[project_a, project_b], []]),
        delete_records_before_cutoff=AsyncMock(return_value=3),
    )
    service = RecordsRetentionService(records_retention_dao=dao)

    await service.flush_records()

    assert dao.fetch_projects_with_plan.await_count == 2
    second_call_kwargs = dao.fetch_projects_with_plan.await_args_list[1].kwargs
    assert second_call_kwargs["project_id"] == project_b

    dao.delete_records_before_cutoff.assert_awaited_once()
    delete_kwargs = dao.delete_records_before_cutoff.await_args.kwargs
    assert delete_kwargs["project_ids"] == [project_a, project_b]
    assert delete_kwargs["cutoff"] < datetime.now(timezone.utc)
