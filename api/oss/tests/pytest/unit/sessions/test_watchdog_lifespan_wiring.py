import asyncio
import importlib
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest


@pytest.mark.asyncio
async def test_lifespan_starts_the_watchdog_and_the_store_bucket_task(monkeypatch):
    with patch("alembic.script.ScriptDirectory.from_config", return_value=object()):
        routers = importlib.import_module("entrypoints.routers")

    transactions_engine = SimpleNamespace(close=AsyncMock())
    monkeypatch.setattr(routers, "_transactions_engine", transactions_engine)
    monkeypatch.setattr(
        routers, "_analytics_engine", SimpleNamespace(close=AsyncMock())
    )
    monkeypatch.setattr(routers, "_streams_engine", SimpleNamespace(close=AsyncMock()))
    monkeypatch.setattr(routers, "_lock_engine", object())
    for name in ("_triggers_broker", "_channels_inbox_broker"):
        monkeypatch.setattr(
            routers, name, SimpleNamespace(startup=AsyncMock(), shutdown=AsyncMock())
        )
    monkeypatch.setattr(routers, "_composio_adapters", {})
    monkeypatch.setattr(routers, "_composio_connections_adapters", {})
    monkeypatch.setattr(routers, "_composio_triggers_adapters", {})
    # The store never answers: the start must not wait for it.
    monkeypatch.setattr(routers.env.store, "bucket", "bucket")
    bucket_task = {}

    async def ensure_bucket(*, bucket):
        bucket_task["task"] = asyncio.current_task()
        await asyncio.Event().wait()

    monkeypatch.setattr(
        routers, "store", SimpleNamespace(enabled=True, ensure_bucket=ensure_bucket)
    )
    monkeypatch.setattr(routers.env, "composio", SimpleNamespace(enabled=False))
    monkeypatch.setattr(routers, "check_for_new_core_migrations", AsyncMock())
    monkeypatch.setattr(routers, "check_for_new_tracing_migrations", AsyncMock())
    monkeypatch.setattr(routers, "check_data_keys", AsyncMock())
    monkeypatch.setattr(routers, "warn_deprecated_env_vars", lambda: None)
    monkeypatch.setattr(routers, "validate_required_env_vars", lambda: None)
    monkeypatch.setattr(routers, "validate_platform_runtime_key", lambda: None)
    monkeypatch.setattr(routers, "validate_private_port_keys", lambda: None)

    watchdog = AsyncMock()
    monkeypatch.setattr(routers, "orphan_sweep_loop", watchdog)
    monkeypatch.setattr(routers, "attachment_sweep_loop", AsyncMock())

    async with asyncio.timeout(5), routers.lifespan():
        await asyncio.sleep(0)
        watchdog.assert_awaited_once_with(
            transactions_engine,
            routers._lock_engine,
            records_service=routers.records_service,
            watch_publisher=routers._sessions_watch_publisher,
            commands_service=routers.session_commands_service,
        )
        assert routers.session_commands_service is not None
        assert not bucket_task["task"].done()

    assert bucket_task["task"].cancelled()
    for broker in (routers._triggers_broker, routers._channels_inbox_broker):
        broker.startup.assert_awaited_once()
        broker.shutdown.assert_awaited_once()
    transactions_engine.close.assert_awaited_once()
    routers._analytics_engine.close.assert_awaited_once()
    routers._streams_engine.close.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "check",
    [
        "validate_required_env_vars",
        "validate_platform_runtime_key",
        "validate_private_port_keys",
    ],
)
async def test_lifespan_stops_before_any_other_work_when_a_start_check_fails(
    monkeypatch, check
):
    with patch("alembic.script.ScriptDirectory.from_config", return_value=object()):
        routers = importlib.import_module("entrypoints.routers")

    for name in (
        "warn_deprecated_env_vars",
        "validate_required_env_vars",
        "validate_platform_runtime_key",
        "validate_private_port_keys",
    ):
        monkeypatch.setattr(routers, name, lambda: None)

    def refuse():
        raise RuntimeError(f"{check} refused")

    monkeypatch.setattr(routers, check, refuse)
    migrations = AsyncMock()
    monkeypatch.setattr(routers, "check_for_new_core_migrations", migrations)

    with pytest.raises(RuntimeError, match=f"{check} refused"):
        async with routers.lifespan():
            pass

    migrations.assert_not_awaited()


@pytest.mark.asyncio
async def test_lifespan_runs_the_real_private_port_key_check(monkeypatch):
    with patch("alembic.script.ScriptDirectory.from_config", return_value=object()):
        routers = importlib.import_module("entrypoints.routers")

    for name in (
        "warn_deprecated_env_vars",
        "validate_required_env_vars",
        "validate_platform_runtime_key",
    ):
        monkeypatch.setattr(routers, name, lambda: None)
    monkeypatch.setattr(routers.env.agenta, "admin_key", "")
    migrations = AsyncMock()
    monkeypatch.setattr(routers, "check_for_new_core_migrations", migrations)

    with pytest.raises(RuntimeError, match="AGENTA_ADMIN_KEY is required"):
        async with routers.lifespan():
            pass

    migrations.assert_not_awaited()
