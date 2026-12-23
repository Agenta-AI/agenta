"""The one-time script that clears old webhook delivery texts, run against Postgres.

`api/scripts/clear_old_webhook_delivery_bodies.py` deletes stored data, so these cases
check each row and each column: a delivery in authorization mode loses its response body
and its error text and nothing else, every other delivery stays byte for byte, a second
run changes nothing, the dry-run SQL file counts exactly the rows the script clears, and
each refusal and each check of the record fails when it should.

Needs the scratch Postgres the migration cases use (`localhost:5444`); skipped without it.
"""

import asyncio
import importlib.util
import json
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID, uuid4

import asyncpg
import pytest

from oss.src.core.webhooks.types import WebhookDeliveryData
from oss.src.dbs.postgres.webhooks.dbes import WebhookDeliveryDBE

_SCRIPTS = Path(__file__).resolve().parents[6] / "api" / "scripts"
_SCRIPT = _SCRIPTS / "clear_old_webhook_delivery_bodies.py"
_DRY_RUN = _SCRIPTS / "clear_old_webhook_delivery_bodies_dry_run.sql"

# One database per test process: the suite runs its workers in parallel.
DATABASE_NAME = f"agenta_clear_delivery_bodies_{os.getpid()}"
ADMIN_DSN = "postgresql://username:password@localhost:5444/postgres"
DATABASE_DSN = f"postgresql://username:password@localhost:5444/{DATABASE_NAME}"

CUTOFF = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
TEXT = "stored-text-7f3a"
EMPTY_LIST_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

# Mirrors revision f0a1b2c3d4e5 (the foreign keys are left out).
_SCHEMA = """
CREATE TABLE projects (id uuid PRIMARY KEY, organization_id uuid NOT NULL);
CREATE TABLE webhook_deliveries (
    project_id uuid NOT NULL,
    id uuid NOT NULL,
    subscription_id uuid NOT NULL,
    event_id uuid NOT NULL,
    status jsonb,
    data json,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz,
    deleted_at timestamptz,
    created_by_id uuid,
    updated_by_id uuid,
    deleted_by_id uuid,
    PRIMARY KEY (project_id, id)
);
"""


def _load():
    spec = importlib.util.spec_from_file_location("_clear_delivery_bodies", _SCRIPT)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


script = _load()

_AUTHORIZATION = {"Content-Type": "application/json", "Authorization": "[REDACTED]"}
_SIGNATURE = {"Content-Type": "application/json", "X-Agenta-Signature": "[REDACTED]"}
_RAW_AUTHORIZATION = (
    '{"url": "https://example.com/", "headers": {"Authorization": "[REDACTED]"}, '
)
_RAW_SIGNATURE = (
    '{"url": "https://example.com/", "headers": {"X-Agenta-Signature": "[REDACTED]"}, '
)


def _data(headers, **more) -> str:
    """`data` as the API stores it: the delivery DTO, dumped the way the mapping does."""
    return json.dumps(
        WebhookDeliveryData(
            event_type="webhooks.subscriptions.tested",
            url="https://example.com/",
            headers=headers,
            payload={"n": 1},
            **more,
        ).model_dump(mode="json", exclude_none=True)
    )


# name -> (stored `data` text, created before the cutoff, expected to be cleared)
_ROWS: dict[str, tuple[str | None, bool, bool]] = {
    # Authorization mode, holds text: cleared.
    "authorization_body": (
        _data(_AUTHORIZATION, response={"status_code": 200, "body": f"pong {TEXT}"}),
        True,
        True,
    ),
    "authorization_body_only": (
        _data(_AUTHORIZATION, response={"body": TEXT}),
        True,
        True,
    ),
    "authorization_error_lowercase_header": (
        _data({"authorization": "[REDACTED]"}, error=f"Illegal header value {TEXT}"),
        True,
        True,
    ),
    "authorization_timeout_text": (
        _data(_AUTHORIZATION, error=f"Timeout: gave up on {TEXT}"),
        True,
        True,
    ),
    "authorization_empty_error": (_data(_AUTHORIZATION, error=""), True, True),
    "authorization_body_and_type_only_error": (
        _data(
            _AUTHORIZATION,
            response={"status_code": 502, "body": TEXT},
            error="ConnectError",
        ),
        True,
        True,
    ),
    # A header value that is not the placeholder stays as stored; the body is cleared.
    "authorization_other_header_value": (
        _data({"Authorization": TEXT}, response={"status_code": 200, "body": TEXT}),
        True,
        True,
    ),
    # The escape for a zero byte in stored text (the JSON functions of Postgres fail on
    # it), the same six characters as plain text after an escaped backslash, and numbers
    # written in unusual forms.
    "authorization_nul_and_raw_numbers": (
        _RAW_AUTHORIZATION
        + '"payload": {"text": "a\\u0000b", "twice": "\\u0000\\u0000",'
        ' "plain": "c\\\\u0000d", "n": 1.50, "big": 1E2,'
        ' "long": 0.12345678901234567890, "body": "kept", "error": "kept too"},'
        ' "response": {"status_code": 200, "body": "x\\u0000' + TEXT + '"},'
        ' "error": "bad\\u0000' + TEXT + '"}',
        True,
        True,
    ),
    # Authorization mode, already in the form new deliveries store: kept.
    "authorization_no_body": (
        _data(_AUTHORIZATION, response={"status_code": 200}),
        True,
        False,
    ),
    "authorization_null_body": (
        _RAW_AUTHORIZATION + '"response": {"status_code": 200, "body": null}}',
        True,
        False,
    ),
    "authorization_type_only_error": (
        _data(_AUTHORIZATION, error="ConnectError"),
        True,
        False,
    ),
    "authorization_type_only_timeout": (
        _data(_AUTHORIZATION, error="Timeout: ReadTimeout"),
        True,
        False,
    ),
    # Authorization mode and holds text, but created at the cutoff: kept.
    "authorization_body_at_cutoff": (
        _data(_AUTHORIZATION, response={"status_code": 200, "body": TEXT}),
        False,
        False,
    ),
    # Signature mode: kept, whatever it holds.
    "signature_body": (
        _data(_SIGNATURE, response={"status_code": 200, "body": "pong"}),
        True,
        False,
    ),
    "signature_error": (
        _data(_SIGNATURE, error="All connection attempts failed"),
        True,
        False,
    ),
    "signature_authorization_as_a_value": (
        _data(
            {**_SIGNATURE, "X-Note": "authorization"},
            response={"status_code": 200, "body": "Authorization"},
        ),
        True,
        False,
    ),
    # Signature mode with an Authorization header among the custom headers.
    "signature_with_own_authorization_header": (
        _data(
            {**_SIGNATURE, "Authorization": "Basic abc"},
            response={"status_code": 200, "body": "pong"},
        ),
        True,
        False,
    ),
    # Postgres lower-cases this name to `authorization` in most collations; Python and
    # the delivery code do not.
    "signature_free_header_name_with_dotted_capital_i": (
        _data(
            {"AUTHORİZATION": "x", "Content-Type": "application/json"},
            response={"status_code": 200, "body": "pong"},
        ),
        True,
        False,
    ),
    "signature_nul_body": (
        _RAW_SIGNATURE + '"response": {"status_code": 200, "body": "x\\u0000y"}}',
        True,
        False,
    ),
    "never_sent_no_headers": (
        _data(None, error="Webhook URL is not allowed"),
        True,
        False,
    ),
    "headers_null": (
        '{"url": "https://example.com/", "headers": null, "error": "x y"}',
        True,
        False,
    ),
    "headers_empty": (
        '{"url": "https://example.com/", "headers": {}, "error": "x y"}',
        True,
        False,
    ),
    "data_not_an_object": ('"text"', True, False),
    "data_null": (None, True, False),
    # A row the JSON functions cannot read is never cleared, and it stops nothing.
    "unreadable_broken_surrogate": (
        _RAW_AUTHORIZATION + '"response": {"status_code": 200, "body": "\\ud800"}}',
        True,
        False,
    ),
}

_TO_CLEAR = sorted(name for name, (_, _, cleared) in _ROWS.items() if cleared)
_BEFORE_CUTOFF = sum(1 for _, before, _ in _ROWS.values() if before)


def _expected(stored: str) -> dict:
    """The clearing rule, written a second time in Python."""
    data = json.loads(stored)
    if isinstance(data.get("response"), dict):
        data["response"].pop("body", None)
    error = data.get("error")
    if error is not None and not re.fullmatch(
        r"(Timeout: )?[A-Za-z_][A-Za-z0-9_]*", error
    ):
        if error.startswith("Timeout: "):
            data["error"] = "Timeout"
        else:
            del data["error"]
    return data


async def _admin(statement: str) -> None:
    admin = await asyncpg.connect(ADMIN_DSN)
    try:
        await admin.execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
            "WHERE datname = $1 AND pid <> pg_backend_pid()",
            DATABASE_NAME,
        )
        await admin.execute(statement)
    finally:
        await admin.close()


async def _sql(statement: str, *arguments) -> None:
    connection = await asyncpg.connect(DATABASE_DSN)
    try:
        await connection.execute(statement, *arguments)
    finally:
        await connection.close()


_INSERT = (
    "INSERT INTO webhook_deliveries VALUES "
    "($1, $2, $3, $4, $5::jsonb, $6::json, $7, $8, NULL, $9, NULL, NULL)"
)


async def _seed() -> dict[str, tuple[UUID, UUID]]:
    """Two projects in one organization, one more in another; every row of `_ROWS`."""
    connection = await asyncpg.connect(DATABASE_DSN)
    try:
        await connection.execute(_SCHEMA)
        organizations = [uuid4(), uuid4()]
        projects = [uuid4(), uuid4(), uuid4()]
        for index, project in enumerate(projects):
            await connection.execute(
                "INSERT INTO projects VALUES ($1, $2)",
                project,
                organizations[index // 2],
            )
        keys = {}
        # Two rows share one delivery id in two projects: one is to clear and one is
        # not, so a join on the id alone would show.
        shared_id = uuid4()
        for index, (name, (data, before, _)) in enumerate(_ROWS.items()):
            shared = name in ("authorization_body", "signature_body")
            key = (projects[index % 3], shared_id if shared else uuid4())
            # Two months, so the dry run has more than one month to report.
            created_at = (
                CUTOFF - timedelta(days=1 + 40 * (index % 2)) if before else CUTOFF
            )
            await connection.execute(
                _INSERT,
                *key,
                uuid4(),
                uuid4(),
                '{"code": "200", "message": "success"}',
                data,
                created_at,
                created_at + timedelta(seconds=3),
                uuid4(),
            )
            keys[name] = key
        assert keys["authorization_body"][0] != keys["signature_body"][0]
        return keys
    finally:
        await connection.close()


async def _table() -> dict[tuple[UUID, UUID], dict]:
    """Every row, with `data` as its stored text and the other columns as one text."""
    connection = await asyncpg.connect(DATABASE_DSN)
    try:
        rows = await connection.fetch(
            "SELECT project_id, id, data::text AS data, ROW(subscription_id, event_id, "
            "status, created_at, updated_at, deleted_at, created_by_id, updated_by_id, "
            "deleted_by_id)::text AS rest FROM webhook_deliveries"
        )
        return {(row["project_id"], row["id"]): dict(row) for row in rows}
    finally:
        await connection.close()


def _run(**arguments) -> dict:
    return asyncio.run(
        script.run(
            postgres_uri=DATABASE_DSN.replace("postgresql://", "postgresql+asyncpg://"),
            cutoff=CUTOFF,
            pause=0,
            **arguments,
        )
    )


def _execute(plan: dict, proof_file: Path, **arguments) -> dict:
    return _run(
        execute=True,
        expect_count=plan["before"]["rows_to_clear"],
        expect_sha256=plan["before"]["list_sha256"],
        proof_file=proof_file,
        **arguments,
    )


def _details() -> dict[str, str]:
    return asyncio.run(script.details(postgres_uri=DATABASE_DSN, cutoff=CUTOFF))


def _during(monkeypatch, step: str, statement: str, *arguments) -> None:
    """Run one statement from another session right after a step of the script."""
    original = getattr(script, step)

    async def then_change(*args, **kwargs):
        result = await original(*args, **kwargs)
        await _sql(statement, *arguments)
        return result

    monkeypatch.setattr(script, step, then_change)


@pytest.fixture
def keys():
    try:
        asyncio.run(_admin(f'DROP DATABASE IF EXISTS "{DATABASE_NAME}"'))
    except (OSError, asyncpg.PostgresConnectionError) as exc:
        pytest.skip(f"scratch Postgres is unavailable: {exc}")
    asyncio.run(_admin(f'CREATE DATABASE "{DATABASE_NAME}"'))
    try:
        yield asyncio.run(_seed())
    finally:
        asyncio.run(_admin(f'DROP DATABASE IF EXISTS "{DATABASE_NAME}"'))


@pytest.fixture
def proof(tmp_path) -> Path:
    return tmp_path / "proof.json"


# --- the rule ---------------------------------------------------------------------- #


def test_the_plan_counts_the_rows_and_changes_nothing(keys):
    stored = asyncio.run(_table())

    plan = _run()

    assert plan["mode"] == "plan" and plan["ok"] is True
    assert plan["before"]["rows_to_clear"] == len(_TO_CLEAR) == 8
    assert plan["before"]["deliveries_before_cutoff"] == _BEFORE_CUTOFF
    assert plan["before"]["unreadable_rows_not_cleared"] == 1
    assert plan["before"]["unreadable_rows_that_name_an_authorization_header"] == 1
    assert asyncio.run(_table()) == stored


def test_only_authorization_mode_deliveries_lose_their_texts(keys, proof):
    stored = asyncio.run(_table())

    record = _execute(_run(), proof, batch_size=3)

    assert record["ok"] is True and all(record["checks"].values())
    assert record["interrupted_by"] is None
    assert record["after"]["rows_cleared"] == len(_TO_CLEAR)
    assert record["after"]["cleared_list_sha256"] == record["before"]["list_sha256"]
    assert record["after"]["rows_to_clear_remaining"] == 0
    assert record["after"]["other_rows_compared"] == _BEFORE_CUTOFF - len(_TO_CLEAR)
    assert json.loads(proof.read_text()) == record

    after = asyncio.run(_table())
    assert after.keys() == stored.keys()
    for name, (data, _, cleared) in _ROWS.items():
        was, now = stored[keys[name]], after[keys[name]]
        assert now["rest"] == was["rest"], name
        if not cleared:
            assert now["data"] == was["data"], name
            continue
        assert json.loads(now["data"]) == _expected(data), name
        assert TEXT not in json.dumps(json.loads(now["data"]).get("response")), name
        assert TEXT not in (json.loads(now["data"]).get("error") or ""), name

    # The cleared forms, spelled out.
    cleared = {name: json.loads(after[keys[name]]["data"]) for name in _TO_CLEAR}
    assert cleared["authorization_body"]["response"] == {"status_code": 200}
    assert cleared["authorization_body_only"]["response"] == {}
    assert "error" not in cleared["authorization_error_lowercase_header"]
    assert cleared["authorization_timeout_text"]["error"] == "Timeout"
    assert "error" not in cleared["authorization_empty_error"]
    assert cleared["authorization_body_and_type_only_error"]["error"] == "ConnectError"
    # Stored headers are not part of this change.
    assert cleared["authorization_other_header_value"]["headers"] == {
        "Authorization": TEXT
    }
    # Values that are not cleared keep their stored text, not a re-encoded form, also
    # keys named `body` and `error` deeper in the document.
    raw = after[keys["authorization_nul_and_raw_numbers"]]["data"]
    assert '"a\\u0000b"' in raw and "1.50" in raw and "1E2" in raw
    assert '"\\u0000\\u0000"' in raw and '"c\\\\u0000d"' in raw
    assert "0.12345678901234567890" in raw
    assert '"body": "kept", "error": "kept too"' in raw
    assert TEXT not in raw and raw.count("body") == 1 and raw.count("error") == 1


def test_a_second_run_changes_nothing(keys, proof, tmp_path):
    _execute(_run(), proof)
    once = asyncio.run(_table())

    plan = _run()
    assert plan["before"]["rows_to_clear"] == 0
    assert plan["before"]["list_sha256"] == EMPTY_LIST_SHA256

    record = _execute(plan, tmp_path / "second.json")
    assert record["ok"] is True and record["after"]["rows_cleared"] == 0
    assert asyncio.run(_table()) == once


# --- the dry-run file ------------------------------------------------------------- #


def test_the_dry_run_file_counts_what_the_script_clears(keys, proof):
    stored = asyncio.run(_table())
    dry_run = _details()
    assert asyncio.run(_table()) == stored

    record = _execute(_run(), proof)

    assert int(dry_run["rows_to_clear"]) == record["after"]["rows_cleared"]
    assert dry_run["list_sha256"] == record["after"]["cleared_list_sha256"]
    assert int(dry_run["deliveries_before_cutoff"]) == _BEFORE_CUTOFF
    assert dry_run["distinct_projects"] == "3"
    assert dry_run["distinct_organizations"] == "2"
    months = {k: int(v) for k, v in dry_run.items() if k.startswith("month_")}
    assert sum(months.values()) == len(_TO_CLEAR) and len(months) == 2
    assert dry_run["oldest_created_at_utc"] < dry_run["newest_created_at_utc"]
    assert dry_run["newest_created_at_utc"] < "2026-12-01T10:00:00Z"
    assert dry_run["unreadable_rows_not_cleared"] == "1"
    assert dry_run["rows_with_authorization_and_signature_headers_untouched"] == "1"
    assert dry_run["unreadable_rows_that_name_an_authorization_header"] == "1"
    assert (
        dry_run[
            "authorization_mode_rows_with_a_header_value_other_than_the_placeholder_untouched"
        ]
        == "1"
    )

    assert _details()["rows_to_clear"] == "0"


def test_the_plan_and_the_dry_run_cannot_write(keys, monkeypatch, tmp_path):
    write = "UPDATE webhook_deliveries SET deleted_at = now()"
    before = script._before

    async def try_to_write(conn):
        with pytest.raises(asyncpg.ReadOnlySQLTransactionError):
            await conn.execute(write)
        return await before(conn)

    monkeypatch.setattr(script, "_before", try_to_write)
    assert _run()["ok"] is True

    begin, _, rest = _DRY_RUN.read_text().partition("WITH scoped")
    writing = tmp_path / "writing.sql"
    writing.write_text(f"{begin}{write} RETURNING :'cutoff'::timestamptz;\nROLLBACK;\n")
    monkeypatch.setattr(script, "_DETAILS_SQL", writing)
    with pytest.raises(asyncpg.ReadOnlySQLTransactionError):
        _details()


def test_the_dry_run_file_uses_the_scripts_conditions():
    def squeezed(text: str) -> str:
        return " ".join(text.split())

    dry_run = squeezed(_DRY_RUN.read_text())
    assert squeezed(script.SAFE) in dry_run
    assert squeezed(script.AUTHORIZATION_MODE) in dry_run
    assert squeezed(script.HOLDS_TEXT) in dry_run
    assert squeezed(script.NAMES_AUTHORIZATION) in dry_run
    assert squeezed(script.LIST_SHA256.format("s.to_clear")) in dry_run
    assert not re.search(r"\b(update|delete|insert|alter|drop|create)\b", dry_run, re.I)


def test_the_script_names_every_column_of_the_real_table():
    columns = WebhookDeliveryDBE.__table__.columns
    assert {column.name for column in columns} == set(script.COLUMNS)
    assert type(columns["data"].type).__name__ == "JSON"


@pytest.mark.parametrize(
    "uri, expected",
    [
        (
            "postgresql+asyncpg://user:a@db:5432/core?ssl=require",
            "postgresql://user:a@db:5432/core?sslmode=require",
        ),
        (
            "postgresql+asyncpg://user:a@db/core?application_name=x&ssl=prefer",
            "postgresql://user:a@db/core?application_name=x&sslmode=prefer",
        ),
        (
            "postgresql://db/core?sslmode=require",
            "postgresql://db/core?sslmode=require",
        ),
        # Only the settings after the question mark are renamed, never the password.
        (
            "postgresql+asyncpg://user:a&ssl=b@db/core?ssl=require",
            "postgresql://user:a&ssl=b@db/core?sslmode=require",
        ),
    ],
)
def test_the_address_of_the_api_is_read_by_the_driver(uri, expected):
    assert script._dsn(uri) == expected


# --- refusals ---------------------------------------------------------------------- #


def test_another_list_than_the_approved_one_is_refused(keys, proof):
    stored = asyncio.run(_table())
    plan = _run()
    count, sha256 = plan["before"]["rows_to_clear"], plan["before"]["list_sha256"]

    with pytest.raises(script.Refused, match="needs --expect-count"):
        _run(execute=True)
    with pytest.raises(script.Refused, match="needs --expect-count"):
        _run(execute=True, expect_count=count, expect_sha256=sha256)
    with pytest.raises(script.Refused, match="not the approved list"):
        _run(
            execute=True, expect_count=count + 1, expect_sha256=sha256, proof_file=proof
        )
    with pytest.raises(script.Refused, match="not the approved list"):
        _run(
            execute=True,
            expect_count=count,
            expect_sha256=EMPTY_LIST_SHA256,
            proof_file=proof,
        )

    assert asyncio.run(_table()) == stored and not proof.exists()


def test_a_table_with_an_unknown_column_is_refused(keys):
    asyncio.run(_sql("ALTER TABLE webhook_deliveries ADD COLUMN x text"))
    with pytest.raises(script.Refused, match="columns"):
        _run()


def test_a_stored_marker_escape_is_refused(keys):
    asyncio.run(
        _sql(
            "INSERT INTO webhook_deliveries (project_id, id, subscription_id, event_id, "
            "data, created_at) VALUES ($1, $2, $3, $4, $5::json, $6)",
            uuid4(),
            uuid4(),
            uuid4(),
            uuid4(),
            '{"payload": "\\uE000"}',
            CUTOFF - timedelta(days=1),
        )
    )
    with pytest.raises(script.Refused, match="marker"):
        _run()
    with pytest.raises(script.Refused, match="marker"):
        _details()


def test_a_cutoff_in_the_future_is_refused(keys):
    future = datetime.now(timezone.utc) + timedelta(hours=1)
    for read in (script.run, script.details):
        with pytest.raises(script.Refused, match="future"):
            asyncio.run(read(postgres_uri=DATABASE_DSN, cutoff=future))


def test_a_server_older_than_postgres_16_is_refused(keys, monkeypatch):
    stored = asyncio.run(_table())
    version = type("Version", (), {"major": 15})()
    monkeypatch.setattr(
        asyncpg.Connection, "get_server_version", lambda connection: version
    )
    with pytest.raises(script.Refused, match="Postgres 16"):
        _execute({"before": {"rows_to_clear": 8, "list_sha256": "x"}}, Path("unused"))
    assert asyncio.run(_table()) == stored


def test_an_existing_proof_file_is_refused_before_any_write(keys, proof):
    stored = asyncio.run(_table())
    plan = _run()
    proof.write_text("an earlier proof")

    with pytest.raises(script.Refused, match="never overwritten"):
        _execute(plan, proof)

    assert proof.read_text() == "an earlier proof"
    assert asyncio.run(_table()) == stored


def test_a_final_record_that_cannot_be_saved_keeps_the_plan_on_disk(
    keys, proof, monkeypatch
):
    plan = _run()

    def full_disk(*_):
        raise OSError("No space left on device")

    monkeypatch.setattr(script.os, "replace", full_disk)
    record = _execute(plan, proof)

    assert record["ok"] is True and record["proof_file_not_written"] == "OSError"
    left = json.loads(proof.read_text())
    assert left["state"] == "started, not finished" and left["before"] == plan["before"]


def test_the_command_line_exits_1_when_the_final_record_cannot_be_saved(
    keys, proof, monkeypatch, capsys
):
    plan = _run()

    def full_disk(*_):
        raise OSError("No space left on device")

    monkeypatch.setattr(script.os, "replace", full_disk)
    code = script.main(
        [
            "--postgres-uri",
            DATABASE_DSN,
            "--cutoff",
            "2026-12-01T10:00:00Z",
            "--execute",
            "--expect-count",
            str(plan["before"]["rows_to_clear"]),
            "--expect-sha256",
            plan["before"]["list_sha256"],
            "--proof-file",
            str(proof),
            "--pause",
            "0",
        ]
    )

    printed = json.loads(capsys.readouterr().out)
    assert code == 1
    assert printed["ok"] is True and printed["proof_file_not_written"] == "OSError"
    assert printed["after"]["rows_cleared"] == len(_TO_CLEAR)
    assert json.loads(proof.read_text())["state"] == "started, not finished"


# --- the record says so when a run did not go as planned --------------------------- #


def test_a_row_that_left_authorization_mode_before_its_batch_is_not_written(
    keys, proof, monkeypatch
):
    plan = _run()
    rewritten = _data(_SIGNATURE, response={"status_code": 200, "body": "new pong"})
    _during(
        monkeypatch,
        "_take_snapshot",
        "UPDATE webhook_deliveries SET data = $3::json WHERE project_id = $1 AND id = $2",
        *keys["authorization_body"],
        rewritten,
    )

    record = _execute(plan, proof)

    after = asyncio.run(_table())[keys["authorization_body"]]
    assert after["data"] == rewritten
    assert record["ok"] is False
    assert record["after"]["rows_cleared"] == len(_TO_CLEAR) - 1
    assert record["after"]["rows_to_clear_not_cleared"] == 1
    failed = {name for name, held in record["checks"].items() if not held}
    assert failed == {
        "every planned row was cleared, or was deleted before its batch",
        "the cleared list is the planned list without the deleted rows",
        "no other row that still exists changed",
    }


def test_a_row_rewritten_while_its_batch_waits_for_the_lock_keeps_the_new_data(
    keys, proof
):
    plan = _run()
    rewritten = _data(_SIGNATURE, response={"status_code": 200, "body": "new pong"})

    async def run_while_another_session_rewrites_the_row() -> dict:
        writer = await asyncpg.connect(DATABASE_DSN)
        try:
            await writer.execute("BEGIN")
            await writer.execute(
                "UPDATE webhook_deliveries SET data = $3::json "
                "WHERE project_id = $1 AND id = $2",
                *keys["authorization_body"],
                rewritten,
            )
            running = asyncio.ensure_future(
                script.run(
                    postgres_uri=DATABASE_DSN,
                    cutoff=CUTOFF,
                    pause=0,
                    execute=True,
                    expect_count=plan["before"]["rows_to_clear"],
                    expect_sha256=plan["before"]["list_sha256"],
                    proof_file=proof,
                )
            )
            # The batch now waits for the row. The other session commits before the
            # lock wait ends.
            await asyncio.sleep(1.5)
            assert not running.done()
            await writer.execute("COMMIT")
            return await running
        finally:
            await writer.close()

    record = asyncio.run(run_while_another_session_rewrites_the_row())

    assert asyncio.run(_table())[keys["authorization_body"]]["data"] == rewritten
    assert record["interrupted_by"] is None
    assert record["after"]["rows_cleared"] == len(_TO_CLEAR) - 1
    assert record["after"]["rows_to_clear_not_cleared"] == 1
    assert record["ok"] is False


def test_a_row_that_gets_the_marker_during_the_run_keeps_its_data(
    keys, proof, monkeypatch
):
    plan = _run()
    rewritten = _RAW_AUTHORIZATION + '"payload": "\\uE000", "response": {"body": "x"}}'
    _during(
        monkeypatch,
        "_take_snapshot",
        "UPDATE webhook_deliveries SET data = $3::json "
        "WHERE project_id = $1 AND id = $2",
        *keys["authorization_body"],
        rewritten,
    )

    record = _execute(plan, proof)

    assert asyncio.run(_table())[keys["authorization_body"]]["data"] == rewritten
    assert record["ok"] is False
    assert record["after"]["rows_to_clear_not_cleared"] == 1


def test_a_change_to_another_row_during_the_run_fails_the_record(
    keys, proof, monkeypatch
):
    plan = _run()
    _during(
        monkeypatch,
        "_clear",
        "UPDATE webhook_deliveries SET data = $3::json, updated_at = now() "
        "WHERE project_id = $1 AND id = $2",
        *keys["signature_body"],
        _data(_SIGNATURE, response={"status_code": 200, "body": "pong again"}),
    )

    record = _execute(plan, proof)

    assert record["ok"] is False
    assert record["after"]["other_rows_with_data_changed"] == 1
    assert record["after"]["rows_with_another_column_changed"] == 1
    failed = {name for name, held in record["checks"].items() if not held}
    assert failed == {
        "no other column of any row changed",
        "no other row that still exists changed",
    }


def test_rows_deleted_during_the_run_are_counted_and_do_not_fail_it(
    keys, proof, monkeypatch
):
    plan = _run()
    delete = (
        "DELETE FROM webhook_deliveries WHERE (project_id, id) IN (($1, $2), ($3, $4))"
    )
    # One planned row goes before its batch; a cleared row and another row go after.
    _during(
        monkeypatch,
        "_take_snapshot",
        delete,
        *keys["authorization_body"],
        *keys["authorization_body"],
    )
    _during(
        monkeypatch,
        "_clear",
        delete,
        *keys["authorization_body_only"],
        *keys["signature_body"],
    )

    record = _execute(plan, proof)

    assert record["ok"] is True
    assert record["after"]["rows_cleared"] == len(_TO_CLEAR) - 1
    assert record["after"]["rows_to_clear_deleted_before_their_batch"] == 1
    assert record["after"]["cleared_rows_deleted_later"] == 1
    assert record["after"]["other_rows_deleted_meanwhile"] == 1
    assert record["after"]["cleared_list_sha256"] != record["before"]["list_sha256"]


def test_a_run_stopped_by_a_locked_row_says_so_and_the_next_run_finishes(
    keys, proof, tmp_path, monkeypatch
):
    monkeypatch.setattr(script, "LOCK_TIMEOUT", "300ms")
    plan = _run()

    async def stopped_run() -> dict:
        blocker = await asyncpg.connect(DATABASE_DSN)
        try:
            await blocker.execute("BEGIN")
            await blocker.execute(
                "SELECT 1 FROM webhook_deliveries WHERE project_id = $1 AND id = $2 "
                "FOR UPDATE",
                *keys["authorization_body"],
            )
            return await script.run(
                postgres_uri=DATABASE_DSN,
                cutoff=CUTOFF,
                pause=0,
                execute=True,
                expect_count=plan["before"]["rows_to_clear"],
                expect_sha256=plan["before"]["list_sha256"],
                batch_size=1,
                proof_file=proof,
            )
        finally:
            await blocker.execute("ROLLBACK")
            await blocker.close()

    stopped = asyncio.run(stopped_run())
    assert stopped["ok"] is False
    assert stopped["interrupted_by"] == "LockNotAvailableError"
    assert stopped["after"]["rows_cleared"] < plan["before"]["rows_to_clear"]
    assert stopped["after"]["rows_to_clear_remaining"] == (
        plan["before"]["rows_to_clear"] - stopped["after"]["rows_cleared"]
    )

    rest = _run()
    assert (
        rest["before"]["rows_to_clear"] == stopped["after"]["rows_to_clear_remaining"]
    )
    finished = _execute(rest, tmp_path / "rest.json")
    assert finished["ok"] is True
    assert (
        stopped["after"]["rows_cleared"] + finished["after"]["rows_cleared"]
        == plan["before"]["rows_to_clear"]
    )
    assert _run()["before"]["rows_to_clear"] == 0


def test_a_run_that_dies_leaves_its_plan_on_disk(keys, proof, monkeypatch):
    plan = _run()

    async def lost_connection(*args, **kwargs):
        raise asyncpg.InterfaceError("connection is closed")

    monkeypatch.setattr(script, "_clear", lost_connection)
    with pytest.raises(asyncpg.InterfaceError):
        _execute(plan, proof)

    left = json.loads(proof.read_text())
    assert left["ok"] is False and left["state"] == "started, not finished"
    assert left["before"] == plan["before"]


# --- the command line -------------------------------------------------------------- #


def _main(*arguments: str) -> int:
    return script.main(["--postgres-uri", DATABASE_DSN, *arguments])


def test_the_command_line_plans_clears_and_never_overwrites_a_proof(
    keys, proof, capsys
):
    cutoff = ["--cutoff", "2026-12-01T10:00:00Z"]

    assert _main(*cutoff) == 0
    plan = json.loads(capsys.readouterr().out)
    assert plan["mode"] == "plan" and plan["before"]["rows_to_clear"] == len(_TO_CLEAR)

    count = ["--execute", "--expect-count", str(plan["before"]["rows_to_clear"])]
    sha256 = ["--expect-sha256", plan["before"]["list_sha256"]]
    file = ["--proof-file", str(proof), "--pause", "0"]
    assert _main(*cutoff, *count, *sha256) == 2
    assert _main(*cutoff, *count, "--expect-sha256", EMPTY_LIST_SHA256, *file) == 2
    refusals = capsys.readouterr()
    assert refusals.out == "" and not proof.exists()
    assert refusals.err.count("Refused, nothing was changed") == 2

    assert _main(*cutoff, *count, *sha256, *file) == 0
    done = capsys.readouterr()
    assert json.loads(done.out) == json.loads(proof.read_text())
    assert "rows cleared" in done.err

    with pytest.raises(SystemExit):
        _main(*cutoff, *count, *sha256, *file)
    with pytest.raises(SystemExit):
        _main(*cutoff, "--proof-file", str(proof) + ".plan")
    with pytest.raises(SystemExit):
        _main("--cutoff", "2026-12-01 10:00")
    with pytest.raises(SystemExit):
        _main("--cutoff", "Wed Dec 16 21:26:16 UTC 2026")
    capsys.readouterr()

    assert _main(*cutoff, "--details") == 0
    assert "rows_to_clear\t0" in capsys.readouterr().out


def test_the_command_line_exits_1_when_a_check_fails(keys, proof, monkeypatch, capsys):
    plan = _run()
    _during(
        monkeypatch,
        "_clear",
        "UPDATE webhook_deliveries SET updated_at = now() "
        "WHERE project_id = $1 AND id = $2",
        *keys["signature_body"],
    )

    code = _main(
        "--cutoff",
        "2026-12-01T10:00:00Z",
        "--execute",
        "--expect-count",
        str(plan["before"]["rows_to_clear"]),
        "--expect-sha256",
        plan["before"]["list_sha256"],
        "--proof-file",
        str(proof),
    )

    assert code == 1 and json.loads(capsys.readouterr().out)["ok"] is False


@pytest.mark.parametrize(
    "error",
    [
        asyncpg.InvalidTextRepresentationError(f"invalid input: {TEXT}"),
        asyncpg.InterfaceError(f"connection to db.internal.example lost {TEXT}"),
        OSError(f"connect call failed ('db.internal.example', 5432) {TEXT}"),
    ],
)
def test_an_error_is_reported_by_its_type_only(error, monkeypatch, capsys):
    async def fail(**_):
        raise error

    monkeypatch.setattr(script, "run", fail)

    code = script.main(
        [
            "--postgres-uri",
            "postgresql://user:pw-value@db.internal.example/x",
            "--cutoff",
            "2026-12-01T10:00:00Z",
        ]
    )

    output = capsys.readouterr()
    assert code == 3 and output.out == ""
    assert type(error).__name__ in output.err
    for private in (TEXT, "db.internal.example", "pw-value", "Traceback", "Batches"):
        assert private not in output.err


def test_the_record_holds_no_row_id_no_name_and_no_stored_text(keys, proof, capsys):
    plan = _run()
    assert _main("--cutoff", "2026-12-01T10:00:00Z", "--details") == 0
    record = json.dumps(_execute(plan, proof)) + capsys.readouterr().out

    for private in (TEXT, "example.com", DATABASE_NAME, "username"):
        assert private not in record
    for project_id, delivery_id in keys.values():
        assert str(project_id) not in record and str(delivery_id) not in record
