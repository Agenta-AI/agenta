"""The options of the database engines that the application and the migrations make."""

from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import event
from sqlalchemy.engine import Engine

from oss.src.dbs.postgres.shared.engine import AnalyticsEngine, TransactionsEngine
from oss.tests.pytest.utils.postgres import use_reachable_tracing_uri

pytestmark = pytest.mark.integration

_API_ROOT = Path(__file__).resolve().parents[5]


@pytest.fixture
def opened():
    """The engines that open a connection during the test."""
    engines = []

    def record(connection):
        engines.append(connection.engine)

    event.listen(Engine, "engine_connect", record)
    yield engines
    event.remove(Engine, "engine_connect", record)


@pytest.mark.parametrize("engine_class", [TransactionsEngine, AnalyticsEngine])
async def test_the_option_of_both_engines(engine_class, opened):
    use_reachable_tracing_uri()
    engine = engine_class()
    try:
        async with engine.session() as session:
            await session.connection()
    finally:
        await engine.close()
    assert opened and all(engine.hide_parameters for engine in opened)


@pytest.mark.parametrize("chain", ["oss/core", "oss/core_oss", "ee/core", "ee/core_ee"])
def test_the_option_of_the_core_migrations(chain, opened):
    """Alembic reads the current revision on the engine that the chain's env.py makes."""
    edition, name = chain.split("/")
    config = Config()
    config.set_main_option(
        "script_location",
        str(_API_ROOT / edition / "databases/postgres/migrations" / name),
    )
    command.current(config)
    assert opened and all(engine.hide_parameters for engine in opened)
