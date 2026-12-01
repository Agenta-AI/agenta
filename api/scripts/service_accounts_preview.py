#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["sqlalchemy[asyncio]>=2", "asyncpg", "uuid-utils", "alembic"]
# ///
"""Preview the API key conversion of `service-identity`, read only.

Prints the report that revision `oss000000073` prints before it writes: per project,
the service accounts it will create (name, role, number of keys) and the keys it will
delete (prefix, creator, last use). It runs the revision's own `plan()`, so it reads
with the same query, in a transaction that is rolled back.

Run it on a copy of production before the release and have the owner review it:

    uv run api/scripts/service_accounts_preview.py --postgres-uri \
        postgresql+asyncpg://user:password@host:5432/agenta_ee_core

`--postgres-uri` defaults to `POSTGRES_URI_CORE`. The database must be at revision
`oss000000071` or later (the table and the columns exist). Before `oss000000073` it
shows the whole conversion; after it, the legacy keys that old pods made during the
rollout, which the next release converts.
"""

import argparse
import asyncio
import importlib.util
import os
import sys
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

_REVISION = (
    Path(__file__).resolve().parents[1]
    / "oss/databases/postgres/migrations/core_oss/versions"
    / "oss000000073_convert_api_keys_to_service_accounts.py"
)


def _load_revision():
    # The revision imports `alembic.op` at module level; `plan()` does not use it.
    spec = importlib.util.spec_from_file_location("_service_accounts_rev", _REVISION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


async def _preview(uri: str) -> int:
    revision = _load_revision()
    engine = create_async_engine(uri)
    try:
        async with engine.connect() as connection:
            await connection.execute(text("SET TRANSACTION READ ONLY"))
            reports = await connection.run_sync(revision.plan)
            await connection.rollback()
    finally:
        await engine.dispose()

    for report in reports:
        print(report.line())
        for account in report.accounts:
            print(
                f"  {'reuse' if account.existing_id else 'create'} "
                f"{account.name!r} role={account.role} "
                f"creator={account.created_by_id} keys={account.key_count}"
            )
    print(
        "[service_accounts] total "
        f"projects={len(reports)} "
        f"accounts_created={sum(r.accounts_created for r in reports)} "
        f"keys_moved={sum(r.keys_moved for r in reports)} "
        f"keys_deleted={sum(len(r.deleted_keys) for r in reports)}"
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--postgres-uri",
        default=os.getenv("POSTGRES_URI_CORE"),
        help="async SQLAlchemy URI of the core database (default: POSTGRES_URI_CORE)",
    )
    args = parser.parse_args()
    if not args.postgres_uri:
        parser.error("--postgres-uri or POSTGRES_URI_CORE is required")
    return asyncio.run(_preview(args.postgres_uri))


if __name__ == "__main__":
    sys.exit(main())
