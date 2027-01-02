"""Project isolation of session reads and renames in the agent profile.

One user owns two projects of one organization and has an API key in each. Only the project
of the key separates the two callers. The requests go through the complete API application,
with its authentication and access checks, to Postgres.

The test starts a new interpreter, because the profile is read once at import. The records
are written with the DAO, because the API only queues them for the records worker.
"""

import json
import subprocess
import sys
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import text

from oss.src.core.sessions.records.dtos import SessionRecordEvent
from oss.src.dbs.postgres.sessions.records.dao import RecordsDAO
from oss.src.dbs.postgres.shared.engine import (
    get_analytics_engine,
    get_transactions_engine,
)
from oss.src.services.api_key_service import create_api_key
from oss.src.utils.env import env

from oss.tests.pytest.utils.api_profile import API_DIR, profile_environment
from oss.tests.pytest.utils.membership_seed import (
    delete_seeded_organization,
    fetch_all,
    seed_organization,
)
from oss.tests.pytest.utils.postgres import (
    declares_no_database,
    resolve_core_uri,
    resolve_tracing_uri,
    skip_for_declared_absence,
    unreachable,
)

pytestmark = pytest.mark.integration


async def _requests(seeded) -> dict:
    from entrypoints.routers import app

    assert env.agenta.api.profile == "agent"
    project_a, project_b = seeded.project_ids
    session_id = f"project-access-{uuid4()}"
    key_a, key_b = [
        await create_api_key(str(seeded.owner_id), str(project))
        for project in (project_a, project_b)
    ]

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://testserver:8000/api"
    ) as client:

        async def rename(key, name):
            # Every call names project A. The project of the key must decide.
            response = await client.put(
                "/sessions/streams/header",
                params={"session_id": session_id, "project_id": str(project_a)},
                headers={"Authorization": f"ApiKey {key}"},
                json={"name": name},
            )
            rows = await fetch_all(
                "SELECT project_id, name FROM session_streams WHERE session_id = :id",
                {"id": session_id},
            )
            names = {row["project_id"]: row["name"] for row in rows}
            return [response.status_code, names.get(project_a), names.get(project_b)]

        async def read(key):
            response = await client.post(
                "/sessions/records/query",
                params={"project_id": str(project_a)},
                headers={"Authorization": f"ApiKey {key}"},
                json={"session_id": session_id},
            )
            records = response.json().get("records", [])
            return [response.status_code, [r["attributes"]["text"] for r in records]]

        created = await rename(key_a, "created by A")
        await RecordsDAO().append(
            event=SessionRecordEvent(
                project_id=project_a,
                session_id=session_id,
                record_id=uuid4(),
                record_type="message",
                attributes={"text": "record of A"},
            )
        )
        return {
            "a_creates": created,
            "a_renames": await rename(key_a, "renamed by A"),
            "a_reads": await read(key_a),
            "b_reads": await read(key_b),
            "b_renames": await rename(key_b, "renamed by B"),
            "b_renames_again": await rename(key_b, "renamed again by B"),
            "b_reads_after_rename": await read(key_b),
            "a_reads_after_rename": await read(key_a),
        }


async def _main() -> None:
    try:
        seeded = await seed_organization(
            members={}, workspaces=0, projects_per_workspace=2
        )
        try:
            result = await _requests(seeded)
        finally:
            async with get_analytics_engine().session() as session:
                for table in ("records", "session_sequence_cursors"):
                    await session.execute(
                        text(f"DELETE FROM {table} WHERE project_id = ANY(:projects)"),
                        {"projects": seeded.project_ids},
                    )
            await delete_seeded_organization(seeded)
    finally:
        await get_transactions_engine().close()
        await get_analytics_engine().close()
    print(json.dumps(result))


def test_a_key_of_another_project_cannot_read_or_rename_a_session():
    if declares_no_database():
        skip_for_declared_absence()
    core, tracing = resolve_core_uri(), resolve_tracing_uri()
    if core is None or tracing is None:
        raise unreachable("core" if core is None else "tracing")

    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "import asyncio; from ee.tests.pytest.integration.agent_profile."
            "test_project_access import _main; asyncio.run(_main())",
        ],
        cwd=API_DIR,
        env={
            **profile_environment(),
            "POSTGRES_URI_CORE": core,
            "POSTGRES_URI_TRACING": tracing,
            "AGENTA_API_PROFILE": "agent",
            "AGENTA_API_CACHING_ENABLED": "false",
            "AGENTA_LOG_CONSOLE_ENABLED": "false",
        },
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert result.returncode == 0, result.stderr[-4000:]

    # A session id belongs to one project. The first rename by B creates a session in B,
    # and the second one updates it.
    assert json.loads(result.stdout.strip().splitlines()[-1]) == {
        "a_creates": [200, "created by A", None],
        "a_renames": [200, "renamed by A", None],
        "a_reads": [200, ["record of A"]],
        "b_reads": [200, []],
        "b_renames": [200, "renamed by A", "renamed by B"],
        "b_renames_again": [200, "renamed by A", "renamed again by B"],
        "b_reads_after_rename": [200, []],
        "a_reads_after_rename": [200, ["record of A"]],
    }
