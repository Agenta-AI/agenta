"""The runner adopts an open source database (membership step, then core_ee) only
when automatic migrations are on, because the membership step needs the core_oss
head. The replay against real databases is `ee/tests/replay/migrations_replay.py`."""

from types import SimpleNamespace

import pytest

from ee.databases.postgres.migrations import runner


def _async(value=None):
    async def call(*args, **kwargs):
        return value

    return call


@pytest.fixture
def steps(monkeypatch):
    calls = []
    monkeypatch.setattr(runner, "_legacy_core_chain_needed", lambda: False)
    monkeypatch.setattr(runner, "split_core_and_tracing", _async())
    monkeypatch.setattr(runner, "copy_nodes_from_core_to_tracing", _async())
    for name in (
        "migrate_core_oss",
        "migrate_core_ee",
        "migrate_tracing",
        "migrate_tracing_oss",
        "migrate_tracing_ee",
    ):
        monkeypatch.setattr(runner, name, lambda name=name: calls.append(name))

    async def materialize():
        calls.append("memberships")

    monkeypatch.setattr(runner, "_materialize_memberships", materialize)

    async def check(*, workload):
        calls.append(f"check {workload}")

    async def move(*, ring, engine):
        calls.append("move secrets")

    monkeypatch.setattr(runner, "check_data_keys", check)
    monkeypatch.setattr(runner, "move_old_format", move)
    monkeypatch.setattr(
        runner, "get_transactions_engine", lambda: SimpleNamespace(close=_async())
    )
    return calls


def _run(monkeypatch, *, open_source: bool, auto_migrations: bool) -> None:
    monkeypatch.setattr(runner, "is_open_source_database", _async(open_source))
    monkeypatch.setattr(runner.env.alembic, "auto_migrations", auto_migrations)
    runner.main()


def test_open_source_database_is_adopted(monkeypatch, steps):
    _run(monkeypatch, open_source=True, auto_migrations=True)
    assert steps.index("memberships") < steps.index("migrate_core_ee")


def test_open_source_database_stays_open_source_with_migrations_off(
    monkeypatch, steps, capsys
):
    _run(monkeypatch, open_source=True, auto_migrations=False)
    assert "memberships" not in steps
    assert "migrate_core_ee" not in steps
    assert "migrate_tracing_ee" in steps
    assert "skipping the membership step" in capsys.readouterr().out


@pytest.mark.parametrize("auto_migrations", [True, False])
def test_ee_database_runs_core_ee_without_the_membership_step(
    monkeypatch, steps, auto_migrations
):
    _run(monkeypatch, open_source=False, auto_migrations=auto_migrations)
    assert "memberships" not in steps
    assert "migrate_core_ee" in steps


@pytest.mark.parametrize("open_source", [True, False])
def test_the_data_key_check_runs_after_the_core_schema(monkeypatch, steps, open_source):
    _run(monkeypatch, open_source=open_source, auto_migrations=True)
    check = steps.index("check alembic")
    assert steps.index("migrate_core_oss") < check
    assert steps.index("migrate_core_ee") < check
    # No secret moves before the settings are known to fit.
    assert steps[check + 1] == "move secrets"


def test_no_secret_moves_with_migrations_off(monkeypatch, steps):
    _run(monkeypatch, open_source=False, auto_migrations=False)
    assert "check alembic" in steps
    assert "move secrets" not in steps


def test_a_failed_data_key_check_stops_the_job(monkeypatch, steps):
    async def refuse(*, workload):
        raise RuntimeError(workload)

    monkeypatch.setattr(runner, "check_data_keys", refuse)
    with pytest.raises(RuntimeError, match="alembic"):
        _run(monkeypatch, open_source=False, auto_migrations=True)
    assert "move secrets" not in steps
    assert "migrate_tracing" not in steps
