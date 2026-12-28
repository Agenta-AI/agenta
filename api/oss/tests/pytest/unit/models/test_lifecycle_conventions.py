"""Convention tests for the lifecycle/FK standard.

Every table with lifecycle columns has all six, fully nullable, and the
actor (*_by_id) columns never carry FKs. See
docs/design/oss-ee-convergence/db-integrity-audit.md.
"""

import importlib

import pytest

from oss.src.dbs.postgres.shared.base import Base

MODULES = [
    "oss.src.models.db_models",
    "oss.src.dbs.postgres.users.dbes",
    "oss.src.dbs.postgres.folders.dbes",
    "oss.src.dbs.postgres.secrets.dbes",
    "oss.src.dbs.postgres.gateway.connections.dbes",
    "oss.src.dbs.postgres.events.dbes",
    "oss.src.dbs.postgres.webhooks.dbes",
    "oss.src.dbs.postgres.tracing.dbes",
    "oss.src.dbs.postgres.testcases.dbes",
    "oss.src.dbs.postgres.testsets.dbes",
    "oss.src.dbs.postgres.queries.dbes",
    "oss.src.dbs.postgres.workflows.dbes",
    "oss.src.dbs.postgres.environments.dbes",
    "oss.src.dbs.postgres.evaluations.dbes",
    "oss.src.dbs.postgres.sharing.dbes",
]

# Tables whose spec gives them only part of the lifecycle set, on purpose.
# `session_grants` (M3): a grant is created or deleted, never edited in place except
# its role, so it carries `created_at` and `created_by_id` only (interfaces 1.3).
# `session_trace_tombstones` (M3, defined by the session-trace-privacy design): a
# tombstone records when its session was deleted, and nothing else changes on it.
# `secret_data_keys`: a data key is created or replaced by a new row, never edited, and no
# person creates it.
PARTIAL_LIFECYCLE = {
    "session_grants": {"created_at", "created_by_id"},
    "session_trace_tombstones": {"deleted_at"},
    "secret_data_keys": {"created_at"},
}

# Single-row instance tables, not scoped rows: `instances` (the installation id, written
# by its migration) and `licenses` (the license key, replaced by the instance admin). Rows
# are never edited by a user or soft-deleted, so they keep only the columns they need.
INSTANCE_TABLES = {"instances", "licenses"}

LIFECYCLE = (
    "created_at",
    "updated_at",
    "deleted_at",
    "created_by_id",
    "updated_by_id",
    "deleted_by_id",
)
ACTORS = ("created_by_id", "updated_by_id", "deleted_by_id")


@pytest.fixture(scope="module", autouse=True)
def _register_tables():
    for module in MODULES:
        importlib.import_module(module)


def test_lifecycle_columns_complete_and_nullable():
    for table in Base.metadata.tables.values():
        if table.name in INSTANCE_TABLES:
            continue
        columns = set(table.columns.keys())
        if not columns & set(LIFECYCLE):
            continue
        expected = PARTIAL_LIFECYCLE.get(table.name, set(LIFECYCLE))
        missing = expected - columns
        assert not missing, f"{table.name} is missing lifecycle columns: {missing}"
        for name in expected:
            assert table.columns[name].nullable, f"{table.name}.{name} must be nullable"


def test_lifecycle_actor_columns_carry_no_fks():
    for table in Base.metadata.tables.values():
        for name in ACTORS:
            if name in table.columns:
                assert not table.columns[name].foreign_keys, (
                    f"{table.name}.{name} must not have a foreign key"
                )
