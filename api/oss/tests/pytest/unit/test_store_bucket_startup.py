"""The API prepares the store bucket in the background, whatever state the store is in."""

import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest
from miniopy_async.error import S3Error

import entrypoints.routers as routers


@pytest.fixture
def prepare(monkeypatch):
    async def run(*outcomes):
        store = MagicMock()
        store.ensure_bucket = AsyncMock(side_effect=outcomes)
        store.ensure_version_retention = AsyncMock(return_value=True)
        log = MagicMock()
        monkeypatch.setattr(routers, "store", store)
        monkeypatch.setattr(routers, "log", log)
        monkeypatch.setattr(routers, "_STORE_BUCKET_RETRY_SECONDS", 0)
        await asyncio.wait_for(routers._prepare_store_bucket(), timeout=5)
        return store, log

    return run


async def test_a_store_that_comes_up_late_still_gets_its_bucket(prepare):
    down = ConnectionRefusedError("store is down")
    store, log = await prepare(down, down, down, None)

    assert store.ensure_bucket.await_count == 4
    store.ensure_version_retention.assert_awaited_once()
    # One line for the outage, not one per attempt.
    assert log.warning.call_count == 1


async def test_a_key_that_may_not_manage_buckets_is_not_retried(prepare):
    denied = S3Error("AccessDenied", "denied", "bucket", None, None, None)
    store, log = await prepare(denied)

    assert store.ensure_bucket.await_count == 1
    assert log.warning.call_count == 1
