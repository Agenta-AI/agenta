#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = ["asyncpg==0.31.0"]
# ///
"""Clear the stored response body and error text of old webhook deliveries in
authorization mode. One time per database, after the upgrade to the new row form.

A delivery in authorization mode has no response body, and its error is a type name only.
This script gives older rows the same form. It changes nothing else.

Which rows (all three must hold):

- `created_at` is before `--cutoff`;
- the row's own stored request headers (`data.headers`) have an `Authorization` key and no
  `X-Agenta-Signature` key, in any letter case. The subscription is not read: it can
  change mode later;
- `data.response.body` is present, or `data.error` is present and is more than an
  exception type name (with or without `Timeout: ` in front).

What a cleared row keeps: every column but `data`, and in `data` every key but two.
`data.response.body` is removed. `data.error` is removed, or becomes `Timeout` when the
old text started with the `Timeout: ` prefix that the delivery code itself wrote. The other
values of `data` are copied as raw JSON text, so they stay byte for byte.

    # Details: counts per month, projects, organizations. Reads only.
    uv run api/scripts/clear_old_webhook_delivery_bodies.py --cutoff 2026-01-31T10:00:00Z \
        --details

    # Plan: the count and the list hash. Changes nothing.
    uv run api/scripts/clear_old_webhook_delivery_bodies.py --cutoff 2026-01-31T10:00:00Z

    # Clear: only the list that was planned and approved.
    uv run api/scripts/clear_old_webhook_delivery_bodies.py --cutoff 2026-01-31T10:00:00Z \
        --execute --expect-count 1234 --expect-sha256 <hash from the plan> \
        --proof-file proof.json

`--postgres-uri` defaults to `POSTGRES_URI_CORE`. The script never prints it, and it prints
no row id, no name and no stored text: only counts, times and hashes. It needs Postgres 16
or later.

`--execute` clears in batches, one short transaction each. It first takes a snapshot of
every delivery before the cutoff in a temporary table (ids and checksums, no text), clears
only the rows of that snapshot, then compares every other row with its checksum. A second
run finds nothing to clear. The process exits 0 only when every check of the record holds.

Exit codes: 0 done, 1 a check of the record is false, 2 refused (nothing changed),
3 stopped by an error (batches that finished stay committed; run the plan again).
"""

import argparse
import asyncio
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import asyncpg

TABLE = "webhook_deliveries"

# A column the script does not know would escape the "nothing else changed" check, so the
# script stops when the table differs.
COLUMNS = {
    "project_id": "uuid",
    "id": "uuid",
    "subscription_id": "uuid",
    "event_id": "uuid",
    "status": "jsonb",
    "data": "json",
    "created_at": "timestamp with time zone",
    "updated_at": "timestamp with time zone",
    "deleted_at": "timestamp with time zone",
    "created_by_id": "uuid",
    "updated_by_id": "uuid",
    "deleted_by_id": "uuid",
}

# `data` is a `json` column. Its text can hold the escape for a zero byte (backslash,
# `u0000`), and then every JSON function of Postgres fails on the row. So the conditions
# read a copy, `d.safe`, in which that escape is a marker (backslash, `uE000`, upper case),
# and the script puts the escape back into what it writes. The API writes its escapes in
# lower case, and the script stops when a row holds the marker. In all three patterns an
# escape counts only after an even number of backslashes.
#
# `d.safe` is NULL for a row that `jsonb` cannot parse (a broken surrogate pair or a
# number out of range, for example). Such a row is never cleared; it is counted, and
# counted again when its raw text names an Authorization header.
NAMES_AUTHORIZATION = r"""d.data::text ~* '"authorization"\s*:'"""
_MARKED = r"regexp_replace(t.data::text, '(?<!\\)((?:\\\\)*)\\u0000', '\1\\uE000', 'g')"
SAFE = f"""
CASE WHEN pg_input_is_valid({_MARKED}, 'jsonb') THEN ({_MARKED})::json END
""".strip()
HOLDS_MARKER = r"t.data::text ~ '(?<!\\)(?:\\\\)*\\uE000'"
UNSAFE = (
    r"regexp_replace(({})::text, '(?<!\\)((?:\\\\)*)\\uE000', '\1\\u0000', 'g')::json"
)

DELIVERIES = f"(SELECT t.*, {SAFE} AS safe FROM {TABLE} t) AS d"

# The names compare in the "C" collation: only A to Z fold, as in the delivery code.
AUTHORIZATION_MODE = """
CASE
    WHEN json_typeof(d.safe) = 'object'
        AND json_typeof(d.safe -> 'headers') = 'object'
    THEN coalesce(
        (
            SELECT bool_or(lower(h.name COLLATE "C") = 'authorization')
                AND NOT bool_or(lower(h.name COLLATE "C") = 'x-agenta-signature')
            FROM json_object_keys(d.safe -> 'headers') AS h(name)
        ),
        false
    )
    ELSE false
END
""".strip()

# `{0}` is a JSON value: an error that is more than an exception type name. Matched on
# the raw JSON string, quotes included.
ERROR_TEXT = """
(
    coalesce(json_typeof({0}), 'null') <> 'null'
    AND ({0})::text !~ '^"(Timeout: )?[A-Za-z_][A-Za-z0-9_]*"$'
)
""".strip()

HOLDS_TEXT = f"""
(
    coalesce(json_typeof(d.safe -> 'response' -> 'body'), 'null') <> 'null'
    OR {ERROR_TEXT.format("d.safe -> 'error'")}
)
""".strip()

# Every value but the two is copied as raw JSON, in the stored key order.
CLEARED_DATA = f"""
coalesce(
    (
        SELECT json_object_agg(
            e.key,
            CASE
                WHEN e.key = 'response' AND json_typeof(e.value) = 'object'
                THEN coalesce(
                    (
                        SELECT json_object_agg(r.key, r.value ORDER BY r.position)
                        FROM json_each(e.value)
                            WITH ORDINALITY AS r(key, value, position)
                        WHERE r.key <> 'body'
                    ),
                    '{{}}'::json
                )
                WHEN e.key = 'error'
                    AND {ERROR_TEXT.format("e.value")}
                    AND e.value::text LIKE '"Timeout: %'
                THEN '"Timeout"'::json
                ELSE e.value
            END
            ORDER BY e.position
        )
        FROM json_each(d.safe) WITH ORDINALITY AS e(key, value, position)
        WHERE NOT (
            e.key = 'error'
            AND {ERROR_TEXT.format("e.value")}
            AND e.value::text NOT LIKE '"Timeout: %'
        )
    ),
    '{{}}'::json
)
""".strip()

REST_MD5 = """
md5(ROW(
    d.project_id, d.id, d.subscription_id, d.event_id, d.status,
    d.created_at, d.updated_at, d.deleted_at,
    d.created_by_id, d.updated_by_id, d.deleted_by_id
)::text)
""".strip()

# One hash for a list of rows: the sorted `project_id:id` lines, SHA-256. `{}` is the
# condition that picks the rows. The dry-run SQL file computes the same value.
LIST_SHA256 = """
encode(sha256(convert_to(coalesce(string_agg(
    s.project_id::text || ':' || s.id::text, E'\\n'
    ORDER BY (s.project_id::text || ':' || s.id::text) COLLATE "C"
) FILTER (WHERE {}), ''), 'UTF8')), 'hex')
""".strip()

LOCK_TIMEOUT = "5s"
# The dry run stops by itself instead of holding a long read on a busy database.
DETAILS_TIMEOUT = "10min"

_DETAILS_SQL = Path(__file__).with_name("clear_old_webhook_delivery_bodies_dry_run.sql")


class Refused(Exception):
    """The script stops before it changes anything."""


def _dsn(uri: str) -> str:
    """The API's address as asyncpg reads it: the API writes the driver in the scheme and
    names the TLS setting `ssl`, which asyncpg would send on as a server setting."""
    base, mark, query = uri.replace(
        "postgresql+asyncpg://", "postgresql://", 1
    ).partition("?")
    return base + mark + re.sub(r"(^|&)ssl=", r"\1sslmode=", query)


def _parse_cutoff(value: str) -> datetime:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise argparse.ArgumentTypeError("write it as 2026-01-31T10:00:00Z") from None
    if parsed.tzinfo is None:
        raise argparse.ArgumentTypeError("the cutoff needs a time zone, for example Z")
    return parsed.astimezone(timezone.utc)


def _iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat()


async def _check_database(conn: asyncpg.Connection, cutoff: datetime) -> datetime:
    """Refuse a database the script was not written for. Returns the server time."""
    now = await conn.fetchval("SELECT now()")
    if cutoff > now:
        raise Refused("The cutoff is in the future.")
    if conn.get_server_version().major < 16:
        raise Refused("This script needs Postgres 16 or later.")
    rows = await conn.fetch(
        "SELECT column_name, data_type FROM information_schema.columns "
        "WHERE table_schema = current_schema() AND table_name = $1",
        TABLE,
    )
    found = {row["column_name"]: row["data_type"] for row in rows}
    if found != COLUMNS:
        raise Refused(
            f"The table {TABLE} does not have the columns this script was written for. "
            f"Different: {sorted(set(found.items()) ^ set(COLUMNS.items()))}"
        )
    if await conn.fetchval(
        f"SELECT count(*) FROM {TABLE} t WHERE t.created_at < $1 AND {HOLDS_MARKER}",
        cutoff,
    ):
        raise Refused(
            "A delivery holds the escape that this script uses as its marker."
        )
    return now


async def _take_snapshot(
    conn: asyncpg.Connection, cutoff: datetime, *, read_only: bool
) -> None:
    """Every delivery before the cutoff: its key, whether it is to clear, and checksums."""
    await conn.execute(
        """
        CREATE TEMP TABLE delivery_snapshot (
            project_id uuid NOT NULL,
            id uuid NOT NULL,
            to_clear boolean NOT NULL,
            unreadable boolean NOT NULL,
            unreadable_authorization boolean NOT NULL,
            cleared boolean NOT NULL DEFAULT false,
            rest_md5 text NOT NULL,
            data_md5 text,
            PRIMARY KEY (project_id, id)
        )
        """
    )
    if read_only:
        # A read-only session can still fill its own temporary table.
        await conn.execute("SET default_transaction_read_only = on")
    await conn.execute(
        f"""
        INSERT INTO delivery_snapshot
            (project_id, id, to_clear, unreadable, unreadable_authorization,
             rest_md5, data_md5)
        SELECT
            d.project_id,
            d.id,
            ({AUTHORIZATION_MODE}) AND ({HOLDS_TEXT}),
            d.data IS NOT NULL AND d.safe IS NULL,
            d.data IS NOT NULL AND d.safe IS NULL AND {NAMES_AUTHORIZATION},
            {REST_MD5},
            md5(d.data::text)
        FROM {DELIVERIES}
        WHERE d.created_at < $1
        """,
        cutoff,
    )
    await conn.execute("ANALYZE delivery_snapshot")


async def _before(conn: asyncpg.Connection) -> dict[str, Any]:
    row = await conn.fetchrow(
        f"""
        SELECT
            count(*) AS deliveries_before_cutoff,
            count(*) FILTER (WHERE s.to_clear) AS rows_to_clear,
            {LIST_SHA256.format("s.to_clear")} AS list_sha256,
            count(*) FILTER (WHERE s.unreadable) AS unreadable_rows_not_cleared,
            count(*) FILTER (WHERE s.unreadable_authorization)
                AS unreadable_rows_that_name_an_authorization_header
        FROM delivery_snapshot s
        """
    )
    return dict(row)


async def _clear(
    conn: asyncpg.Connection,
    *,
    cutoff: datetime,
    batch_size: int,
    pause: float,
) -> None:
    """Clear the snapshot's rows, one transaction per batch."""
    batches = 0
    last = (None, None)
    while True:
        batch = await conn.fetch(
            """
            SELECT s.project_id, s.id
            FROM delivery_snapshot s
            WHERE s.to_clear
                AND ($1::uuid IS NULL OR (s.project_id, s.id) > ($1::uuid, $2::uuid))
            ORDER BY s.project_id, s.id
            LIMIT $3
            """,
            *last,
            batch_size,
        )
        if not batch:
            return
        project_ids = [row["project_id"] for row in batch]
        ids = [row["id"] for row in batch]
        async with conn.transaction():
            # Each row is locked first and checked again in its locked state: only a row
            # that is still before the cutoff, still in authorization mode, still holds
            # text and still has no marker is written.
            status = await conn.execute(
                f"""
                WITH locked AS (
                    SELECT t.project_id, t.id, t.created_at, {SAFE} AS safe,
                        {HOLDS_MARKER} AS holds_marker
                    FROM {TABLE} t
                    JOIN unnest($1::uuid[], $2::uuid[]) AS b(project_id, id)
                        ON t.project_id = b.project_id AND t.id = b.id
                    FOR UPDATE OF t
                ),
                written AS (
                    UPDATE {TABLE} t
                    SET data = {UNSAFE.format(CLEARED_DATA)}
                    FROM locked d
                    WHERE t.project_id = d.project_id
                        AND t.id = d.id
                        AND d.created_at < $3
                        AND NOT d.holds_marker
                        AND ({AUTHORIZATION_MODE})
                        AND ({HOLDS_TEXT})
                    RETURNING t.project_id, t.id
                )
                UPDATE delivery_snapshot s
                SET cleared = true
                FROM written w
                WHERE s.project_id = w.project_id AND s.id = w.id
                """,
                project_ids,
                ids,
                cutoff,
            )
        batches += 1
        last = (project_ids[-1], ids[-1])
        cleared = status.rpartition(" ")[2]
        print(f"batch {batches}: {cleared} rows cleared", file=sys.stderr, flush=True)
        if pause:
            await asyncio.sleep(pause)


async def _after(conn: asyncpg.Connection, cutoff: datetime) -> dict[str, Any]:
    present = "d.id IS NOT NULL"
    compared = await conn.fetchrow(
        f"""
        SELECT
            count(*) FILTER (WHERE s.cleared) AS rows_cleared,
            {LIST_SHA256.format("s.cleared")} AS cleared_list_sha256,
            {LIST_SHA256.format(f"s.to_clear AND (s.cleared OR {present})")}
                AS planned_list_without_deleted_rows_sha256,
            count(*) FILTER (WHERE s.to_clear AND NOT s.cleared AND NOT {present})
                AS rows_to_clear_deleted_before_their_batch,
            count(*) FILTER (WHERE s.to_clear AND NOT s.cleared AND {present})
                AS rows_to_clear_not_cleared,
            count(*) FILTER (WHERE s.cleared AND NOT {present})
                AS cleared_rows_deleted_later,
            count(*) FILTER (WHERE NOT s.to_clear AND NOT {present})
                AS other_rows_deleted_meanwhile,
            count(*) FILTER (WHERE {present} AND {REST_MD5} <> s.rest_md5)
                AS rows_with_another_column_changed,
            count(*) FILTER (
                WHERE {present} AND NOT s.cleared
                    AND md5(d.data::text) IS DISTINCT FROM s.data_md5
            ) AS other_rows_with_data_changed,
            count(*) FILTER (WHERE {present} AND NOT s.cleared) AS other_rows_compared
        FROM delivery_snapshot s
        LEFT JOIN {TABLE} d ON d.project_id = s.project_id AND d.id = s.id
        """
    )
    remaining = await conn.fetchval(
        f"""
        SELECT count(*) FROM {DELIVERIES}
        WHERE d.created_at < $1 AND ({AUTHORIZATION_MODE}) AND ({HOLDS_TEXT})
        """,
        cutoff,
    )
    return {**dict(compared), "rows_to_clear_remaining": remaining}


def _checks(before: dict[str, Any], after: dict[str, Any]) -> dict[str, bool]:
    return {
        "every planned row was cleared, or was deleted before its batch": (
            after["rows_cleared"] + after["rows_to_clear_deleted_before_their_batch"]
            == before["rows_to_clear"]
            and after["rows_to_clear_not_cleared"] == 0
        ),
        "the cleared list is the planned list without the deleted rows": (
            after["cleared_list_sha256"]
            == after["planned_list_without_deleted_rows_sha256"]
        ),
        "no row before the cutoff is left to clear": (
            after["rows_to_clear_remaining"] == 0
        ),
        "no other column of any row changed": (
            after["rows_with_another_column_changed"] == 0
        ),
        "no other row that still exists changed": (
            after["other_rows_with_data_changed"] == 0
        ),
    }


def _create_proof(proof_file: Path, record: dict[str, Any]) -> None:
    """Create the proof file. It must be new: an existing path, also a link, is refused."""
    try:
        with proof_file.open("x") as file:
            file.write(json.dumps(record, indent=2) + "\n")
    except FileExistsError:
        raise Refused(
            f"{proof_file} exists; a proof file is never overwritten."
        ) from None


def _replace_proof(proof_file: Path, record: dict[str, Any]) -> None:
    """Put the final record in place in one step, so the file is never half written."""
    partial = proof_file.with_name(proof_file.name + ".partial")
    with partial.open("x") as file:
        file.write(json.dumps(record, indent=2) + "\n")
        file.flush()
        os.fsync(file.fileno())
    os.replace(partial, proof_file)


async def run(
    *,
    postgres_uri: str,
    cutoff: datetime,
    execute: bool = False,
    expect_count: Optional[int] = None,
    expect_sha256: Optional[str] = None,
    batch_size: int = 500,
    pause: float = 0.2,
    proof_file: Optional[Path] = None,
) -> dict[str, Any]:
    """Plan, or clear and prove. Returns the record; `ok` says whether every check held."""
    if execute and (expect_count is None or not expect_sha256 or not proof_file):
        raise Refused(
            "--execute needs --expect-count and --expect-sha256 from the plan, "
            "and --proof-file."
        )

    conn = await asyncpg.connect(_dsn(postgres_uri))
    try:
        started_at = await _check_database(conn, cutoff)
        await conn.execute(f"SET lock_timeout = '{LOCK_TIMEOUT}'")
        await _take_snapshot(conn, cutoff, read_only=not execute)

        before = await _before(conn)
        record: dict[str, Any] = {
            "mode": "execute" if execute else "plan",
            "cutoff": _iso(cutoff),
            "started_at": _iso(started_at),
            "before": before,
        }
        if not execute:
            return {**record, "ok": True}

        if (before["rows_to_clear"], before["list_sha256"]) != (
            expect_count,
            expect_sha256,
        ):
            raise Refused(
                "The rows to clear are not the approved list: found "
                f"{before['rows_to_clear']} rows with list hash {before['list_sha256']}. "
                "Run the plan again and get the new numbers approved."
            )

        # On disk before the first write, so a run that dies still leaves its plan.
        _create_proof(
            proof_file, {**record, "state": "started, not finished", "ok": False}
        )

        # A batch that fails (a lock wait, for example) stops the run. The record still
        # says what was cleared up to there, and the checks then fail.
        interrupted_by = None
        try:
            await _clear(conn, cutoff=cutoff, batch_size=batch_size, pause=pause)
        except asyncpg.PostgresError as error:
            interrupted_by = type(error).__name__
        after = await _after(conn, cutoff)
        checks = _checks(before, after)
        record = {
            **record,
            "batch_size": batch_size,
            "interrupted_by": interrupted_by,
            "after": after,
            "finished_at": _iso(await conn.fetchval("SELECT now()")),
            "checks": checks,
            "ok": all(checks.values()),
        }
        try:
            _replace_proof(proof_file, record)
        except OSError as error:
            # The clearing is done. The record still goes to stdout.
            record["proof_file_not_written"] = type(error).__name__
        return record
    finally:
        await conn.close()


async def details(*, postgres_uri: str, cutoff: datetime) -> dict[str, str]:
    """Run the dry-run SQL file: its three statements, with the cutoff as a parameter."""
    lines = _DETAILS_SQL.read_text().splitlines()
    sql = "\n".join(
        line for line in lines if not line.lstrip().startswith(("--", "\\"))
    )
    begin, select, rollback = (part.strip() for part in sql.split(";") if part.strip())
    conn = await asyncpg.connect(_dsn(postgres_uri))
    try:
        await conn.execute(f"SET statement_timeout = '{DETAILS_TIMEOUT}'")
        await conn.execute(begin)
        await _check_database(conn, cutoff)
        rows = await conn.fetch(select.replace(":'cutoff'", "$1"), cutoff)
        await conn.execute(rollback)
        return {row["measure"]: row["value"] for row in rows}
    finally:
        await conn.close()


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--postgres-uri", default=os.getenv("POSTGRES_URI_CORE"))
    parser.add_argument(
        "--cutoff",
        required=True,
        type=_parse_cutoff,
        help="Only deliveries created before this time. Use a time after the last pod "
        "of the old version stopped, for example 2026-01-31T10:00:00Z.",
    )
    parser.add_argument("--details", action="store_true", help="Run the dry-run file.")
    parser.add_argument("--execute", action="store_true", help="Clear. Default: plan.")
    parser.add_argument("--expect-count", type=int)
    parser.add_argument("--expect-sha256")
    parser.add_argument("--batch-size", type=int, default=500)
    parser.add_argument("--pause", type=float, default=0.2, help="Seconds per batch.")
    parser.add_argument("--proof-file", type=Path, help="With --execute: the record.")
    args = parser.parse_args(argv)

    if not args.postgres_uri:
        parser.error("no database: pass --postgres-uri or set POSTGRES_URI_CORE")
    if args.batch_size < 1:
        parser.error("--batch-size must be at least 1")
    if args.details and args.execute:
        parser.error("--details reads only; it does not go with --execute")
    if args.proof_file and not args.execute:
        parser.error("--proof-file goes with --execute only")
    if args.proof_file and args.proof_file.exists():
        parser.error(f"{args.proof_file} exists; a proof file is never overwritten")

    try:
        if args.details:
            found = asyncio.run(
                details(postgres_uri=args.postgres_uri, cutoff=args.cutoff)
            )
            print("\n".join(f"{measure}\t{value}" for measure, value in found.items()))
            return 0
        record = asyncio.run(
            run(
                postgres_uri=args.postgres_uri,
                cutoff=args.cutoff,
                execute=args.execute,
                expect_count=args.expect_count,
                expect_sha256=args.expect_sha256,
                batch_size=args.batch_size,
                pause=args.pause,
                proof_file=args.proof_file,
            )
        )
    except Refused as refusal:
        now = _iso(datetime.now(timezone.utc))
        print(f"{now} Refused, nothing was changed: {refusal}", file=sys.stderr)
        return 2
    except Exception as error:
        # Report only the error type and the SQLSTATE.
        state = getattr(error, "sqlstate", None)
        print(
            f"{_iso(datetime.now(timezone.utc))} Stopped by {type(error).__name__}"
            + (f" (SQLSTATE {state})." if state else ".")
            + (
                " Batches that finished stay committed. Run the plan again."
                if args.execute
                else ""
            ),
            file=sys.stderr,
        )
        return 3

    print(json.dumps(record, indent=2))
    return 0 if record["ok"] and "proof_file_not_written" not in record else 1


if __name__ == "__main__":
    sys.exit(main())
