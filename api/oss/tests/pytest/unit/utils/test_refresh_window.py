"""The two refresh routes of the scheduled jobs take their window from the server clock,
and run each minute at most once."""

from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from oss.src.apis.fastapi.evaluations.router import EvaluationsRouter
from oss.src.apis.fastapi.triggers.router import TriggersRouter
from oss.src.utils import locking, refresh_window

_NOW = datetime(2026, 6, 22, 10, 30, 41, 123456, tzinfo=timezone.utc)
_WINDOW_START = datetime(2026, 6, 22, 10, 29, tzinfo=timezone.utc)


class _Redis:
    """The one command the claim uses: SET NX with an expiry."""

    def __init__(self):
        self.keys = {}

    async def set(self, key, value, *, nx, ex):
        assert nx is True
        if key in self.keys:
            return None
        self.keys[key] = ex
        return True


@pytest.fixture
def redis(monkeypatch):
    fake = _Redis()
    monkeypatch.setattr(locking, "_lock_engine", fake)
    return fake


@pytest.fixture
def clock(monkeypatch):
    now = MagicMock(return_value=_NOW)
    monkeypatch.setattr(refresh_window, "_now", now)
    return now


def _triggers():
    service = MagicMock()
    service.refresh_schedules = AsyncMock(return_value=True)
    router = TriggersRouter(triggers_service=service)
    return router, "/schedules/refresh", service.refresh_schedules


def _evaluations():
    service = MagicMock()
    service.refresh_runs = AsyncMock(return_value=True)
    router = EvaluationsRouter(
        evaluations_service=service,
        queries_service=MagicMock(),
    )
    return router, "/runs/refresh", service.refresh_runs


@pytest.fixture(params=[_triggers, _evaluations], ids=["schedules", "runs"])
def route(request, redis, clock):
    router, path, refresh = request.param()
    app = FastAPI()
    app.include_router(router.maintenance_router)
    client = TestClient(app, raise_server_exceptions=False)
    return lambda query="": client.post(path + query), refresh


def test_the_window_is_the_minute_that_just_ended(route):
    call, refresh = route

    response = call()

    assert response.status_code == 200
    assert response.json() == {"status": "success"}
    refresh.assert_awaited_once_with(timestamp=_WINDOW_START, interval=1)


@pytest.mark.parametrize(
    "query",
    [
        "?trigger_interval=60&trigger_datetime=2031-01-01T00:00:00Z",
        "?trigger_interval=0&trigger_datetime=not-a-date",
    ],
)
def test_the_parameters_of_the_caller_are_ignored(route, query):
    call, refresh = route

    response = call(query)

    assert response.json() == {"status": "success"}
    refresh.assert_awaited_once_with(timestamp=_WINDOW_START, interval=1)


def test_a_second_call_in_the_same_minute_does_nothing(route, clock):
    call, refresh = route
    call()
    clock.return_value = _NOW.replace(second=59)

    response = call("?trigger_datetime=2031-01-01T00:00:00Z")

    assert response.status_code == 200
    assert response.json() == {"status": "skipped"}
    refresh.assert_awaited_once()


def test_the_next_minute_runs(route, clock):
    call, refresh = route
    call()
    clock.return_value = _NOW + timedelta(minutes=1)

    assert call().json() == {"status": "success"}

    assert [c.kwargs["timestamp"] for c in refresh.await_args_list] == [
        _WINDOW_START,
        _WINDOW_START + timedelta(minutes=1),
    ]


def test_a_failed_run_keeps_its_claim(route, redis):
    call, refresh = route
    refresh.return_value = False

    assert call().json() == {"status": "failure"}
    assert call().json() == {"status": "skipped"}
    assert list(redis.keys.values()) == [120]


def test_without_redis_the_route_does_not_run_and_logs_an_error(route, monkeypatch):
    call, refresh = route
    engine = MagicMock()
    engine.set = AsyncMock(side_effect=ConnectionError("redis is down"))
    log = MagicMock()
    monkeypatch.setattr(locking, "_lock_engine", engine)
    monkeypatch.setattr(locking, "log", log)

    assert call().status_code == 500

    refresh.assert_not_awaited()
    log.error.assert_called_once()


@pytest.mark.asyncio
async def test_each_job_has_its_own_claim_and_a_refusal_is_logged(
    redis, clock, monkeypatch
):
    log = MagicMock()
    monkeypatch.setattr(refresh_window, "log", log)

    assert (
        await refresh_window.claim_refresh_window("schedules:refresh") == _WINDOW_START
    )
    assert await refresh_window.claim_refresh_window("runs:refresh") == _WINDOW_START
    log.info.assert_not_called()

    assert await refresh_window.claim_refresh_window("schedules:refresh") is None
    log.info.assert_called_once()
    assert log.info.call_args.kwargs == {
        "job": "schedules:refresh",
        "minute": "2026-06-22T10:30:00+00:00",
    }
