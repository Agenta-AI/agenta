"""Stored header values are kept over reads and saves, on a real database.

The saves go through the API under test and the stored rows are read back on another
connection. The runs use the harness of `unit/secrets/test_header_values_on_run.py`, with
the real `WorkflowsDAO` in place of its faked storage.
"""

import copy
import json
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text

from oss.src.core.mounts.service import MountsService
from oss.src.core.secrets.headers import mask_header_values
from oss.src.core.workflows.dtos import WorkflowRevisionCommit, WorkflowRevisionData
from oss.src.core.workflows.service import WorkflowsService
from oss.src.dbs.postgres.mounts.dao import MountsDAO
from oss.src.dbs.postgres.shared.engine import TransactionsEngine
from oss.src.dbs.postgres.workflows.dao import WorkflowsDAO
from oss.src.dbs.postgres.workflows.dbes import (
    WorkflowArtifactDBE,
    WorkflowRevisionDBE,
    WorkflowVariantDBE,
)
from oss.tests.pytest.unit.secrets.test_header_values_on_run import (
    AGENT_URI,
    KEY,
    SHOWN,
    WAYS,
    _headers,
    _Platform,
    _saved,
    _with_address,
    _with_name,
)
from oss.tests.pytest.unit.sharing.test_route_checks import world  # noqa: F401

pytestmark = pytest.mark.integration


@pytest.fixture
async def engine():
    instance = TransactionsEngine()
    try:
        yield instance
    finally:
        await instance.close()


async def _exec(engine, sql, **params):
    async with engine.session() as session:
        return await session.execute(text(sql), params)


async def _stored(engine, table, row_id):
    row = await _exec(
        engine, f"SELECT data::text FROM {table} WHERE id = :id", id=UUID(row_id)
    )
    return json.loads(row.scalar_one())


def _ok(response):
    assert response.status_code == 200, response.text
    assert KEY not in response.text
    return response.json()


def _refused(response, header):
    assert response.status_code == 400, response.text
    assert header in response.text
    assert "Enter the header value again" in response.text
    assert KEY not in response.text


# --- the saves of a workflow ------------------------------------------------------------ #


class _Agent:
    """One saved agent, through the API."""

    def __init__(self, api) -> None:
        self.api = api
        self.workflow_id = _ok(
            api(
                "POST",
                "/workflows/",
                json={"workflow": {"slug": _slug(), "name": "Agent"}},
            )
        )["workflow"]["id"]
        self.variant_id = self.variant()
        self.saved = _ok(self.commit(self.variant_id, _saved()))["workflow_revision"]
        # What a browser holds after a read.
        self.shown = _ok(
            api(
                "POST",
                "/workflows/revisions/retrieve",
                json={"workflow_revision_ref": {"id": self.saved["id"]}},
            )
        )["workflow_revision"]["data"]["parameters"]
        assert "****" in _headers(self.shown)["X-Api-Key"]

    def variant(self):
        variant = {"slug": _slug(), "name": "V", "workflow_id": self.workflow_id}
        return _ok(
            self.api("POST", "/workflows/variants/", json={"workflow_variant": variant})
        )["workflow_variant"]["id"]

    def commit(self, variant_id, parameters):
        return self.api(
            "POST",
            "/workflows/revisions/commit",
            json={
                "workflow_revision": {
                    "slug": _slug(),
                    "name": "R",
                    "workflow_id": self.workflow_id,
                    "workflow_variant_id": variant_id,
                    "data": {"uri": AGENT_URI, "parameters": parameters},
                }
            },
        )

    def changed(self, change=None):
        parameters = copy.deepcopy(self.shown)
        parameters["agent"]["instructions"] = {"agents_md": "changed"}
        if change is not None:
            change(parameters)
        return parameters


def _slug():
    return f"headers-{uuid4().hex[:12]}"


@pytest.fixture
def agent(authed_api):
    return _Agent(authed_api)


async def _assert_kept(engine, response):
    revision = _ok(response)["workflow_revision"]
    stored = await _stored(engine, "workflow_revisions", revision["id"])
    assert _headers(stored["parameters"]) == {"X-Api-Key": KEY}
    return stored


async def test_a_save_on_the_same_variant_keeps_the_value(engine, agent):
    stored = await _assert_kept(engine, agent.commit(agent.variant_id, agent.changed()))
    assert stored["parameters"]["agent"]["instructions"] == {"agents_md": "changed"}


async def test_an_unchanged_first_save_of_a_new_variant_keeps_the_value(engine, agent):
    await _assert_kept(engine, agent.commit(agent.variant(), agent.shown))


async def test_a_new_variant_from_the_web_app_keeps_the_value(engine, authed_api):
    """The web app's order: the variant, a first version with only the address, then the
    edited version. The head of the new variant holds no header, so the value comes from
    the other revisions of the workflow."""
    workflow_id = _ok(
        authed_api(
            "POST",
            "/workflows/",
            json={
                "workflow": {
                    "slug": _slug(),
                    "name": "App",
                    "flags": {"is_custom": True, "is_application": True},
                }
            },
        )
    )["workflow"]["id"]

    def _variant():
        variant = {"slug": _slug(), "name": "V", "workflow_id": workflow_id}
        return _ok(
            authed_api(
                "POST", "/workflows/variants/", json={"workflow_variant": variant}
            )
        )["workflow_variant"]["id"]

    def _commit(variant_id, data):
        revision = {
            "slug": _slug(),
            "name": "R",
            "workflow_id": workflow_id,
            "workflow_variant_id": variant_id,
            "data": {**address, **data},
        }
        return authed_api(
            "POST", "/workflows/revisions/commit", json={"workflow_revision": revision}
        )

    address = {"uri": "agenta:custom:hook:v0", "url": "https://app.example.com/run"}
    source = _variant()
    first = {"headers": {"X-Api-Key": KEY}, "parameters": {"prompt": "one"}}
    _ok(_commit(source, {}))
    shown = _ok(_commit(source, first))["workflow_revision"]["data"]
    assert "****" in shown["headers"]["X-Api-Key"]

    new = _variant()
    _ok(_commit(new, {}))
    edited = {"headers": shown["headers"], "parameters": {"prompt": "two"}}
    saved = _ok(_commit(new, edited))["workflow_revision"]

    stored = await _stored(engine, "workflow_revisions", saved["id"])
    assert stored["headers"] == {"X-Api-Key": KEY}
    assert stored["parameters"] == {"prompt": "two"}


async def test_a_save_on_a_fork_keeps_the_value(engine, agent):
    fork = _ok(
        agent.api(
            "POST",
            "/workflows/variants/fork",
            json={
                "workflow_variant_ref": {"id": agent.variant_id},
                "workflow_variant": {"slug": _slug(), "name": "Fork"},
            },
        )
    )["workflow_variant"]["id"]

    await _assert_kept(engine, agent.commit(fork, agent.changed()))


@pytest.mark.parametrize(
    "change, header", [(_with_address, "X-Api-Key"), (_with_name, "X-Api-Key-2")]
)
@pytest.mark.parametrize("new_variant", [False, True])
async def test_a_changed_address_or_name_asks_for_the_value(
    engine, agent, change, header, new_variant
):
    variant_id = agent.variant() if new_variant else agent.variant_id
    count = "SELECT count(*) FROM workflow_revisions WHERE artifact_id = :id"
    before = (await _exec(engine, count, id=UUID(agent.workflow_id))).scalar_one()

    _refused(agent.commit(variant_id, agent.changed(change)), header)

    after = (await _exec(engine, count, id=UUID(agent.workflow_id))).scalar_one()
    assert after == before


@pytest.mark.parametrize("kind", ["workflow", "application"])
async def test_the_simple_edit_keeps_the_value_or_asks_for_it(engine, authed_api, kind):
    path, key = f"/simple/{kind}s/", kind
    data = {"uri": AGENT_URI, "parameters": _saved()}
    created = _ok(
        authed_api(
            "POST", path, json={key: {"slug": _slug(), "name": "S", "data": data}}
        )
    )[key]

    def _edit(change):
        parameters = copy.deepcopy(created["data"]["parameters"])
        change(parameters)
        body = {"id": created["id"], "name": "S", "data": {**data}}
        body["data"]["parameters"] = parameters
        return authed_api("PUT", f"{path}{created['id']}", json={key: body})

    def _with_text(parameters):
        parameters["agent"]["instructions"] = {"agents_md": "changed"}

    revision_id = _ok(_edit(_with_text))[key]["revision_id"]
    stored = await _stored(engine, "workflow_revisions", revision_id)
    assert _headers(stored["parameters"]) == {"X-Api-Key": KEY}

    _refused(_edit(_with_address), "X-Api-Key")


# --- the saves of a webhook and of the endpoints ---------------------------------------- #


def _webhook(url, headers):
    data = {
        "url": url,
        "headers": headers,
        "event_types": ["environments.revisions.committed"],
    }
    return "/webhooks/subscriptions/", "subscription", {"name": "W", "data": data}


def _llm_endpoint(url, headers):
    data = {"route": {"base_url": url, "headers": headers}}
    endpoint = {
        "slug": _slug(),
        "provider_key": "openai",
        "deployment_kind": "custom",
        "data": data,
    }
    return "/gateways/llms/endpoints/", "endpoint", endpoint


def _mcp_endpoint(url, headers):
    data = {"route": {"base_url": url, "headers": headers}}
    endpoint = {"slug": _slug(), "name": "M", "auth_mode": "none", "data": data}
    return "/gateways/mcps/endpoints/", "endpoint", endpoint


def _row_headers(data):
    return (data.get("route") or data)["headers"]


@pytest.mark.parametrize(
    "build, table",
    [
        (_webhook, "webhook_subscriptions"),
        (_llm_endpoint, "llms_endpoints"),
        (_mcp_endpoint, "mcps_endpoints"),
    ],
)
async def test_an_edit_keeps_the_value_or_asks_for_it(engine, authed_api, build, table):
    path, key, row = build("https://one.example.com/v1", {"X-Api-Key": KEY})
    created = _ok(authed_api("POST", path, json={key: row}))[key]
    row_path = f"{path}{created['id']}"
    shown = _row_headers(_ok(authed_api("GET", row_path))[key]["data"])
    assert "****" in shown["X-Api-Key"]

    def _edit(url, headers):
        edited = {**build(url, headers)[2], "id": created["id"], "description": "new"}
        edited["slug"] = row.get("slug")
        if edited["slug"] is None:
            del edited["slug"]
        return authed_api("PUT", row_path, json={key: edited})

    _ok(_edit("https://one.example.com/v1", shown))
    stored = await _stored(engine, table, created["id"])
    assert _row_headers(stored) == {"X-Api-Key": KEY}

    _refused(_edit("https://two.example.com/v1", shown), "X-Api-Key")
    renamed = {"X-Api-Key-2": shown["X-Api-Key"]}
    _refused(_edit("https://one.example.com/v1", renamed), "X-Api-Key-2")
    assert await _stored(engine, table, created["id"]) == stored


# --- the run of an editor --------------------------------------------------------------- #


@pytest.fixture
async def platform(world, monkeypatch, engine):  # noqa: F811
    """The API and the agent service in one process, on stored revisions."""
    platform = _Platform(world, monkeypatch)
    service: WorkflowsService = platform.service
    service.workflows_dao = WorkflowsDAO(
        ArtifactDBE=WorkflowArtifactDBE,
        VariantDBE=WorkflowVariantDBE,
        RevisionDBE=WorkflowRevisionDBE,
        engine=engine,
    )
    service.set_mount_lookup(MountsService(mounts_dao=MountsDAO(engine=engine)))
    for faked in (
        "retrieve_workflow_revision",
        "fetch_workflow_revision",
        "resolve_agent_artifact_id",
    ):
        delattr(service, faked)

    organization_id, workspace_id = uuid4(), uuid4()
    names = {"project_id": platform.project_id, "user_id": platform.editor}
    names |= {"organization_id": organization_id, "workspace_id": workspace_id}
    names |= {"artifact_id": platform.agent_id, "variant_id": platform.variant_id}
    names["name"] = _slug()
    for table, columns in (
        ("users", "(id, uid, username, email) VALUES (:user_id, :name, :name, :name)"),
        (
            "organizations",
            "(id, name, owner_id) VALUES (:organization_id, :name, :user_id)",
        ),
        (
            "workspaces",
            "(id, name, organization_id) "
            "VALUES (:workspace_id, :name, :organization_id)",
        ),
        (
            "projects",
            "(id, project_name, workspace_id, organization_id) "
            "VALUES (:project_id, :name, :workspace_id, :organization_id)",
        ),
        (
            "workflow_artifacts",
            "(id, project_id, slug, created_at) "
            "VALUES (:artifact_id, :project_id, :name, now())",
        ),
        (
            "workflow_variants",
            "(id, project_id, artifact_id, slug, created_at) "
            "VALUES (:variant_id, :project_id, :artifact_id, :name, now())",
        ),
    ):
        await _exec(engine, f"INSERT INTO {table} {columns}", **names)

    async def save(parameters):
        revision = await service.commit_workflow_revision(
            project_id=platform.project_id,
            user_id=platform.editor,
            workflow_revision_commit=WorkflowRevisionCommit(
                slug=_slug(),
                workflow_id=platform.agent_id,
                workflow_variant_id=platform.variant_id,
                data=WorkflowRevisionData(uri=AGENT_URI, parameters=parameters),
            ),
            emit=False,
        )
        platform.revision_id = revision.id

    platform.save = save
    # The harness names version 1; the first revision of a variant is version 0.
    await save(_saved())
    await save(_saved())
    yield platform

    for table, column, target in (
        ("projects", "id", platform.project_id),
        ("workspaces", "id", workspace_id),
        ("organizations", "id", organization_id),
        ("users", "id", platform.editor),
    ):
        await _exec(engine, f"DELETE FROM {table} WHERE {column} = :id", id=target)


@pytest.mark.parametrize("way", WAYS)
@pytest.mark.parametrize("dirty", [False, True])
async def test_a_run_of_an_editor_uses_the_stored_value(platform, way, dirty):
    parameters = copy.deepcopy(SHOWN)
    if dirty:
        parameters["agent"]["instructions"] = {"agents_md": "changed"}

    status = await platform.send(way, platform.body(parameters, dirty=dirty))

    assert status == 200, platform.answers
    (ran,) = platform.ran
    assert _headers(ran) == {"X-Api-Key": KEY}
    assert KEY not in str(platform.answers)


@pytest.mark.parametrize("way", WAYS)
@pytest.mark.parametrize("change", [_with_address, _with_name])
async def test_a_run_with_a_changed_address_or_name_is_refused(platform, way, change):
    parameters = copy.deepcopy(SHOWN)
    change(parameters)

    platform.assert_refused(await platform.send(way, platform.body(parameters)))


@pytest.mark.parametrize("way", WAYS)
async def test_a_run_uses_the_value_of_the_newest_saved_revision(platform, way):
    saved = _saved()
    _headers(saved)["X-Api-Key"] = "another value of the header, long"
    await platform.save(saved)
    shown = mask_header_values({"data": {"parameters": saved}})["data"]["parameters"]

    status = await platform.send(way, platform.body(shown, dirty=True))

    assert status == 200, platform.answers
    (ran,) = platform.ran
    assert _headers(ran) == _headers(saved)
