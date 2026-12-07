"""A project commits the builder's editable fields (`__ag__builder`).

The builder is a static workflow: it is defined in code. Its catalogue entry maps each
editable field to a merge mode: the model and the harness kind are replaced, the tool
permissions in its `agenta_tools` entry are overridden key by key, and the project's own
integrations, MCP servers, skills and secrets extend the code's lists. The server stores
only the project's changes, under the builder's fixed ids, and every read applies them on
the current code version. Pins:

- a commit of the model and of the harness kind is accepted;
- a delta that changes another field (the instructions, the harness permissions, the
  drives) is refused with `static_field_not_editable`, and a delta that changes a
  code-owned item with `static_item_not_editable`;
- a full-data commit keeps only the project-owned parts and ignores the code-owned parts,
  so a client that read an older code version still saves;
- a project item with the reserved prefix is refused with `static_item_name_reserved`,
  and so is a skill embed whose skill resolves to such a name;
- a tool permission change stores only that key, and survives a release that adds or
  removes a builder tool;
- the read merges by slug, by fixed artifact id and by stored revision id;
- one project's commit does not reach another project;
- without a commit the builder has no model;
- the builder's rows are not listed as a workflow.
"""

from contextlib import asynccontextmanager
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Dict, List, Optional
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest

from sqlalchemy.dialects import postgresql

from oss.src.core.git.dtos import ArtifactQuery, Revision, RevisionQuery, VariantQuery
from oss.src.core.git.types import InitialRevisionConflict, RevisionUnchanged
from oss.src.core.sharing.dtos import AgentReadScope
from oss.src.core.sessions.types import SessionReference
from oss.src.core.shared.dtos import Reference, Windowing
from oss.src.core.workflows.builder_agent import BUILDER_AGENT_SLUG, BUILDER_AGENT_TOOLS
from oss.src.core.workflows.dtos import (
    WorkflowRevision,
    WorkflowRevisionCommit,
    WorkflowRevisionData,
    WorkflowServiceRequest,
)
from oss.src.core.workflows.service import RevisionConflictError, WorkflowsService
from oss.src.core.workflows.static_catalog import StaticWorkflowCatalog
from oss.src.core.workflows.types import (
    AgentReferenceUnresolved,
    InvalidAgentConfigurationError,
    InvalidAgentHarnessError,
    StaticFieldNotEditableError,
    StaticItemNameReservedError,
    StaticItemNotAllowedError,
    StaticItemNotEditableError,
    StaticWorkflowReadOnly,
)
from oss.src.dbs.postgres.workflows.dao import WorkflowsDAO
from oss.src.dbs.postgres.workflows.dbes import (
    WorkflowArtifactDBE,
    WorkflowRevisionDBE,
    WorkflowVariantDBE,
)


CODE = StaticWorkflowCatalog().retrieve_revision(slug=BUILDER_AGENT_SLUG)
LLM = {
    "model": "openrouter/some-model",
    "provider": "openrouter",
    "connection": {"mode": "agenta", "slug": "openrouter"},
}
GATEWAY = {
    "type": "gateway_connection",
    "connection": {"provider": "composio", "integration": "github", "slug": "github"},
    "policy": {"permissions": {"default": "ask", "tools": {}}},
}
GATEWAY_KEY = "gateway_connection:composio:github"
SKILL = {"name": "release-notes", "description": "Write notes.", "body": "Write."}
MCP = {
    "name": "files",
    "connection": {"type": "http", "url": "https://mcp.example/sse"},
    "policy": {"permission": "ask"},
}
DRIVE = {"slug": "team-notes"}
CREDENTIAL = {
    "secret": {"slug": "github-token"},
    "binding": {"type": "env", "name": "GITHUB_TOKEN"},
}


class _Store:
    """The builder's stored revisions, per project, as the workflows DAO would hold them."""

    def __init__(self) -> None:
        self.revisions: Dict[UUID, List[Revision]] = {}
        self.rows: List[dict] = []

    def dao(self) -> AsyncMock:
        dao = AsyncMock()
        dao.fetch_revision.side_effect = self.fetch_revision
        dao.commit_revision.side_effect = self.commit_revision
        dao.ensure_static_workflow_rows.side_effect = self.ensure_rows
        return dao

    async def ensure_rows(self, **kwargs) -> None:
        self.rows.append(kwargs)

    async def fetch_revision(
        self,
        *,
        project_id: UUID,
        variant_ref: Optional[Reference] = None,
        revision_ref: Optional[Reference] = None,
        include_archived: Optional[bool] = True,
        **_,
    ) -> Optional[Revision]:
        stored = self.revisions.get(project_id, [])
        if revision_ref is not None and revision_ref.id is not None:
            return next((r for r in stored if r.id == revision_ref.id), None)
        if variant_ref is not None:
            matching = [r for r in stored if r.variant_id == variant_ref.id]
            if revision_ref is not None and revision_ref.version is not None:
                matching = [r for r in matching if r.version == revision_ref.version]
            return matching[-1] if matching else None
        return None

    async def commit_revision(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        revision_commit,
        initial: bool = False,
        expected_head_revision_id: Optional[UUID] = None,
        no_change_check=None,
        **_,
    ) -> Revision:
        stored = self.revisions.setdefault(project_id, [])
        if initial and stored:
            raise InitialRevisionConflict("An initial revision already exists.")
        if no_change_check is not None and no_change_check(
            stored[-1] if stored else None
        ):
            raise RevisionUnchanged(head_revision_id=stored[-1].id)
        revision = Revision(
            id=uuid4(),
            slug=revision_commit.slug,
            version=str(len(stored)),
            artifact_id=revision_commit.artifact_id,
            artifact_slug=BUILDER_AGENT_SLUG,
            variant_id=revision_commit.variant_id,
            variant_slug=BUILDER_AGENT_SLUG,
            data=revision_commit.data,
            flags=revision_commit.flags,
            message=revision_commit.message,
            created_at=datetime.now(timezone.utc),
            created_by_id=user_id,
        )
        stored.append(revision)
        return revision


@pytest.fixture
def store() -> _Store:
    return _Store()


@pytest.fixture
def service(store, monkeypatch) -> WorkflowsService:
    monkeypatch.setattr(
        "oss.src.core.workflows.service.publish_revision_event", AsyncMock()
    )
    return WorkflowsService(
        workflows_dao=store.dao(), static_catalog=StaticWorkflowCatalog()
    )


def _full_commit(agent: dict, base_revision_id=None) -> WorkflowRevisionCommit:
    """What the web app sends: the whole configuration it read, with its changes."""
    data = CODE.data.model_dump(mode="json", exclude_none=True)
    data["parameters"]["agent"] = {**data["parameters"]["agent"], **agent}
    return WorkflowRevisionCommit(
        workflow_id=CODE.workflow_id,
        workflow_variant_id=CODE.workflow_variant_id,
        slug=uuid4().hex[-12:],
        base_revision_id=base_revision_id,
        data=data,
    )


def _delta_commit(target: list, value, base_revision_id) -> WorkflowRevisionCommit:
    from oss.src.apis.fastapi.workflows.models import WorkflowRevisionCommitRequest

    return WorkflowRevisionCommitRequest.model_validate(
        {
            "workflow_revision": {
                "workflow_id": str(CODE.workflow_id),
                "workflow_variant_id": str(CODE.workflow_variant_id),
                "base_revision_id": str(base_revision_id),
                "delta": {
                    "operations": [
                        {"operation": "set", "target": target, "value": value}
                    ]
                },
            }
        }
    ).workflow_revision


async def _commit(service, project_id, commit):
    return await service.commit_workflow_revision_checked(
        project_id=project_id,
        user_id=uuid4(),
        workflow_revision_commit=commit,
    )


async def _read(service, project_id, **refs):
    return await service.fetch_workflow_revision(project_id=project_id, **refs)


# ---------------------------------------------------------------------------
# The catalogue entry
# ---------------------------------------------------------------------------


EDITABLE = {
    "parameters.agent.llm": "replace",
    "parameters.agent.harness.kind": "replace",
    "parameters.agent.tools": "extend",
    "parameters.agent.tools.agenta_tools.tools": "override",
    "parameters.agent.mcps": "extend",
    "parameters.agent.skills": "extend",
    "parameters.agent.sandbox.credentials": "extend",
    "parameters.agent.drives": "extend",
}


def test_the_builder_lists_its_editable_fields_and_other_entries_none():
    catalog = StaticWorkflowCatalog()

    assert catalog.editable_paths(slug=BUILDER_AGENT_SLUG) == EDITABLE
    assert catalog.editable_paths(id=CODE.workflow_variant_id) == EDITABLE
    for slug in catalog.list_slugs():
        if slug != BUILDER_AGENT_SLUG:
            assert catalog.editable_paths(slug=slug) == {}


@pytest.mark.parametrize(
    "editable",
    [
        {},
        ["parameters.agent.llm"],
        {"agent.llm": "replace"},
        {"parameters": "replace"},
        {"parameters..llm": "replace"},
        {"parameters.agent.llm": "merge"},
        {"parameters.agent": "replace", "parameters.agent.llm": "replace"},
        # An override sits inside an item of an extend list, never elsewhere.
        {"parameters.agent.tools.agenta_tools.tools": "override"},
        {
            "parameters.agent.tools": "replace",
            "parameters.agent.tools.agenta_tools.tools": "override",
        },
        {
            "parameters.agent.tools": "extend",
            "parameters.agent.tools.agenta_tools": "override",
        },
        {
            "parameters.agent.tools": "extend",
            "parameters.agent.tools.agenta_tools.tools": "extend",
        },
    ],
)
def test_a_malformed_editable_map_fails_at_catalogue_load(editable):
    entry = {
        "kind": "agent",
        "latest": "v1",
        "versions": {"v1": CODE},
        "editable": editable,
    }

    with pytest.raises(ValueError):
        StaticWorkflowCatalog(catalog={"__ag__test": entry})


def _code_with(**agent) -> object:
    data = CODE.data.model_copy(
        update={"parameters": {"agent": {**CODE.data.parameters["agent"], **agent}}}
    )
    return CODE.model_copy(update={"data": data})


@pytest.mark.parametrize(
    "agent",
    [
        # Code holds no entry of a type a project adds.
        {"tools": [*CODE.data.parameters["agent"]["tools"], GATEWAY]},
        # Code items of the other lists carry the reserved prefix.
        {"skills": [*CODE.data.parameters["agent"]["skills"], SKILL]},
        {"mcps": [MCP]},
        {"sandbox": {"kind": "local", "credentials": [CREDENTIAL]}},
    ],
)
def test_a_code_item_a_project_could_add_fails_when_the_version_is_built(agent):
    built = []

    def version():
        built.append(True)
        return _code_with(**agent)

    entry = {
        "kind": "agent",
        "latest": "v1",
        "versions": {"v1": version},
        "editable": EDITABLE,
    }

    # A lazy version stays lazy: the catalogue loads without building it.
    catalog = StaticWorkflowCatalog(catalog={"__ag__test": entry})
    assert built == []

    with pytest.raises(ValueError):
        catalog.retrieve_revision(slug="__ag__test")


def test_a_malformed_version_of_an_editable_entry_fails_at_load_with_a_clear_error():
    entry = {
        "kind": "agent",
        "latest": "v1",
        "versions": {"v1": {"not": "a revision"}},
        "editable": EDITABLE,
    }

    with pytest.raises(ValueError, match="must be a WorkflowRevision"):
        StaticWorkflowCatalog(catalog={"__ag__test": entry})


def test_the_builder_code_version_passes_the_ownership_check():
    assert StaticWorkflowCatalog().retrieve_revision(slug=BUILDER_AGENT_SLUG)


def test_without_a_commit_the_builder_has_no_model():
    agent = CODE.data.parameters["agent"]

    assert "llm" not in agent
    assert agent["harness"]["kind"]


# ---------------------------------------------------------------------------
# Commit
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_full_commit_stores_only_the_editable_fields(service, store):
    project_id = uuid4()
    commit = _full_commit(
        {
            "llm": LLM,
            "harness": {**CODE.data.parameters["agent"]["harness"], "kind": "pi_core"},
        },
        base_revision_id=CODE.id,
    )

    outcome = await _commit(service, project_id, commit)

    assert outcome.status == "committed"
    (stored,) = store.revisions[project_id]
    assert stored.data == {
        "parameters": {"agent": {"llm": LLM, "harness": {"kind": "pi_core"}}}
    }
    # The server picks the revision slug; the catalogue one is reserved.
    assert stored.slug != commit.slug
    assert not stored.slug.startswith("__ag__")

    merged = outcome.revision
    agent = merged.data.parameters["agent"]
    assert agent["llm"] == LLM
    assert agent["harness"]["kind"] == "pi_core"
    assert agent["instructions"] == CODE.data.parameters["agent"]["instructions"]
    assert agent["tools"] == CODE.data.parameters["agent"]["tools"]
    assert merged.id == stored.id
    assert merged.version == stored.version
    assert merged.workflow_id == CODE.workflow_id
    assert merged.workflow_variant_id == CODE.workflow_variant_id
    assert merged.slug == BUILDER_AGENT_SLUG
    assert merged.flags.is_static is True


@pytest.mark.asyncio
async def test_a_full_commit_ignores_the_fields_outside_the_editable_map(
    service, store
):
    """The web saves the builder with the whole configuration it read; the fields
    outside the editable map are dropped, whatever they hold."""
    project_id = uuid4()

    outcome = await _commit(
        service,
        project_id,
        _full_commit(
            {
                "llm": LLM,
                "instructions": {"agents_md": "Something else."},
                "harness": {"kind": "pi_core", "permissions": {"default": "allow"}},
                "drives": [],
            },
            CODE.id,
        ),
    )

    assert outcome.status == "committed"
    (stored,) = store.revisions[project_id]
    assert stored.data == {
        "parameters": {"agent": {"llm": LLM, "harness": {"kind": "pi_core"}}}
    }
    agent = outcome.revision.data.parameters["agent"]
    assert agent["instructions"] == CODE.data.parameters["agent"]["instructions"]
    assert agent["drives"] == CODE.data.parameters["agent"]["drives"]


@pytest.mark.asyncio
async def test_the_first_commit_creates_the_rows_under_the_fixed_ids(service, store):
    project_id = uuid4()

    await _commit(service, project_id, _full_commit({"llm": LLM}, CODE.id))

    (rows,) = store.rows
    assert rows["project_id"] == project_id
    assert rows["artifact_id"] == CODE.workflow_id
    assert rows["variant_id"] == CODE.workflow_variant_id
    assert rows["slug"] == BUILDER_AGENT_SLUG


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("target", "value"),
    [
        (["parameters", "agent", "llm"], LLM),
        (["parameters", "agent", "llm", "model"], "openrouter/other-model"),
        (["parameters", "agent", "harness", "kind"], "claude"),
    ],
)
async def test_a_delta_on_an_editable_field_is_accepted(service, store, target, value):
    project_id = uuid4()

    outcome = await _commit(service, project_id, _delta_commit(target, value, CODE.id))

    assert outcome.status == "committed"
    node = outcome.revision.data.model_dump(mode="json")
    for key in target:
        node = node[key]
    assert node == value


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "target",
    [
        ["parameters", "agent", "instructions", "agents_md"],
        ["parameters", "agent", "harness", "permissions"],
        ["parameters", "agent", "harness"],
        ["parameters", "agent", "sandbox"],
    ],
)
async def test_a_delta_on_another_field_is_refused(service, store, target):
    project_id = uuid4()

    with pytest.raises(StaticFieldNotEditableError) as caught:
        await _commit(service, project_id, _delta_commit(target, "x", CODE.id))

    detail = caught.value.to_detail()
    assert detail["code"] == "static_field_not_editable"
    assert detail["retryable"] is False
    assert detail["details"] == {
        "field": ".".join(target),
        "editable": list(EDITABLE),
    }
    assert project_id not in store.revisions


@pytest.mark.asyncio
async def test_a_scoped_commit_on_the_builder_is_refused(service, store):
    with pytest.raises(StaticWorkflowReadOnly) as caught:
        await service.commit_workflow_revision_checked(
            project_id=uuid4(),
            user_id=uuid4(),
            workflow_revision_commit=_full_commit({"llm": LLM}, CODE.id),
            scope_policy=lambda target: None,
        )

    assert "agent's tools" in caught.value.to_detail()["next_step"]


@pytest.mark.asyncio
async def test_the_agent_commit_tool_answers_the_coded_refusal(service, store):
    from oss.src.core.tools import platform_handlers

    with pytest.raises(platform_handlers._Refusal) as caught:
        await platform_handlers._commit_as_agent(
            workflows_service=service,
            project_id=uuid4(),
            user_id=uuid4(),
            commit=_delta_commit(["parameters", "agent", "llm"], LLM, CODE.id),
        )

    assert caught.value.error.code == "static_workflow_read_only"
    assert caught.value.error.details == {"slug": BUILDER_AGENT_SLUG}
    assert caught.value.error.next_step == StaticWorkflowReadOnly.AGENT_NEXT_STEP


@pytest.mark.asyncio
async def test_an_edit_of_another_agent_cannot_reach_the_builders_drives(
    service, store
):
    """The scope of another agent's edit writes `drives`; the builder stays read-only
    to an agent's commit all the same."""
    from oss.src.core.tools import platform_handlers
    from oss.src.core.workflows.change_set import OTHER_AGENT_COMMIT_SCOPE

    with pytest.raises(platform_handlers._Refusal) as caught:
        await platform_handlers._commit_as_agent(
            workflows_service=service,
            project_id=uuid4(),
            user_id=uuid4(),
            commit=_delta_commit(["parameters", "agent", "drives"], [], CODE.id),
            scope_policy=OTHER_AGENT_COMMIT_SCOPE,
        )

    assert caught.value.error.code == "static_workflow_read_only"


@pytest.mark.asyncio
async def test_a_commit_on_the_code_version_after_a_commit_is_a_conflict(
    service, store
):
    project_id = uuid4()
    await _commit(service, project_id, _full_commit({"llm": LLM}, CODE.id))

    with pytest.raises(RevisionConflictError):
        await _commit(
            service,
            project_id,
            _full_commit({"llm": {**LLM, "model": "other"}}, CODE.id),
        )


@pytest.mark.asyncio
async def test_the_second_of_two_first_commits_is_a_conflict(service, store):
    """Both read the code version; the first one stores, the second one conflicts."""
    project_id = uuid4()
    first = _full_commit({"llm": LLM}, CODE.id)
    second = _full_commit({"llm": {**LLM, "model": "other"}}, CODE.id)
    await _commit(service, project_id, first)

    # The second commit read its head before the first one landed: no stored revision.
    reads = []

    async def head_read_before_the_first_commit(**kwargs):
        reads.append(kwargs)
        if len(reads) == 1:
            return None
        return await store.fetch_revision(**kwargs)

    service.workflows_dao.fetch_revision.side_effect = head_read_before_the_first_commit

    with pytest.raises(RevisionConflictError):
        await _commit(service, project_id, second)
    assert len(store.revisions[project_id]) == 1


@pytest.mark.asyncio
async def test_a_commit_that_changes_no_editable_field_stores_nothing(service, store):
    project_id = uuid4()

    outcome = await _commit(
        service,
        project_id,
        _full_commit({}, CODE.id),
    )

    assert outcome.status == "no_change"
    assert project_id not in store.revisions
    assert store.rows == []


@pytest.mark.asyncio
async def test_other_writes_on_the_builder_stay_refused(service):
    with pytest.raises(StaticWorkflowReadOnly):
        await service.archive_workflow(
            project_id=uuid4(), user_id=uuid4(), workflow_id=CODE.workflow_id
        )
    with pytest.raises(StaticWorkflowReadOnly):
        await service.archive_workflow_variant(
            project_id=uuid4(),
            user_id=uuid4(),
            workflow_variant_id=CODE.workflow_variant_id,
        )
    with pytest.raises(StaticWorkflowReadOnly):
        await service.commit_workflow_revision(
            project_id=uuid4(),
            user_id=uuid4(),
            workflow_revision_commit=_full_commit({"llm": LLM}),
        )


@pytest.mark.asyncio
async def test_a_stored_builder_revision_cannot_be_archived(service, store):
    project_id = uuid4()
    outcome = await _commit(service, project_id, _full_commit({"llm": LLM}, CODE.id))

    with pytest.raises(StaticWorkflowReadOnly):
        await service.archive_workflow_revision(
            project_id=project_id,
            user_id=uuid4(),
            workflow_revision_id=outcome.revision.id,
        )


# ---------------------------------------------------------------------------
# Project changes: tool permissions and the project's own items
# ---------------------------------------------------------------------------

AGENTA_TOOLS_PATH = ["parameters", "agent", {"list": "tools", "key": "agenta_tools"}]


def _delta(operations: list, base_revision_id) -> WorkflowRevisionCommit:
    from oss.src.apis.fastapi.workflows.models import WorkflowRevisionCommitRequest

    return WorkflowRevisionCommitRequest.model_validate(
        {
            "workflow_revision": {
                "workflow_id": str(CODE.workflow_id),
                "workflow_variant_id": str(CODE.workflow_variant_id),
                "base_revision_id": str(base_revision_id),
                "delta": {"operations": operations},
            }
        }
    ).workflow_revision


def _set_tool(op: str, permission: str) -> dict:
    return {
        "operation": "set",
        "target": [*AGENTA_TOOLS_PATH, "tools", op],
        "value": permission,
    }


def _add(list_path: list, value) -> dict:
    if list_path == CREDENTIALS:
        # The builder's code has no credentials list, and `add_item` needs the list.
        return {"operation": "set", "target": list_path, "value": [value]}
    return {"operation": "add_item", "target": list_path, "value": value}


def _remove(list_path: list, key: str) -> dict:
    return {
        "operation": "remove_item",
        "target": [*list_path[:-1], {"list": list_path[-1], "key": key}],
    }


TOOLS = ["parameters", "agent", "tools"]
SKILLS = ["parameters", "agent", "skills"]
MCPS = ["parameters", "agent", "mcps"]
CREDENTIALS = ["parameters", "agent", "sandbox", "credentials"]
DRIVES = ["parameters", "agent", "drives"]


def _code_tools(**changes) -> dict:
    return {**BUILDER_AGENT_TOOLS, **changes}


def _with_tools(tools: dict) -> list:
    return [
        {"type": "agenta_tools", "tools": tools}
        if tool["type"] == "agenta_tools"
        else tool
        for tool in CODE.data.parameters["agent"]["tools"]
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["delta", "full"])
async def test_a_tool_permission_change_stores_only_that_key(service, store, mode):
    project_id = uuid4()
    commit = (
        _delta([_set_tool("write_drive", "allow")], CODE.id)
        if mode == "delta"
        else _full_commit(
            {"tools": _with_tools(_code_tools(write_drive="allow"))}, CODE.id
        )
    )

    outcome = await _commit(service, project_id, commit)

    assert outcome.status == "committed"
    (stored,) = store.revisions[project_id]
    assert stored.data["parameters"]["agent"] == {
        "harness": {"kind": CODE.data.parameters["agent"]["harness"]["kind"]},
        "tools": [{"type": "agenta_tools", "tools": {"write_drive": "allow"}}],
    }
    read = await _read(
        service, project_id, workflow_ref=Reference(slug=BUILDER_AGENT_SLUG)
    )
    assert read.data.parameters["agent"]["tools"] == _with_tools(
        _code_tools(write_drive="allow")
    )


@pytest.mark.asyncio
async def test_every_run_of_the_builder_gets_the_changed_permission(service, store):
    from agenta.sdk.agents.dtos import AgentTemplate
    from agenta.sdk.agents.platform import (
        AgentaPlatformToolResolver,
        PlatformConnection,
    )
    from agenta.sdk.agents.tools import ToolResolver

    project_id = uuid4()
    await _commit(
        service, project_id, _delta([_set_tool("write_drive", "allow")], CODE.id)
    )
    read = await _read(
        service, project_id, workflow_ref=Reference(slug=BUILDER_AGENT_SLUG)
    )

    resolved = await ToolResolver(
        platform_resolver=AgentaPlatformToolResolver(
            connection=PlatformConnection(
                base_url="https://api.example/api", authorization="Access tok"
            )
        )
    ).resolve(
        AgentTemplate.from_params(read.data.parameters).tools,
        permission_default="ask",
        session_id="s-1",
    )

    permissions = {spec.name: spec.permission for spec in resolved.tool_specs}
    assert permissions["write_drive"] == "allow"
    assert permissions["create_drive"] == "ask"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("list_path", "item", "key"),
    [
        (TOOLS, GATEWAY, GATEWAY_KEY),
        (SKILLS, SKILL, SKILL["name"]),
        (MCPS, MCP, MCP["name"]),
        (CREDENTIALS, CREDENTIAL, "GITHUB_TOKEN"),
    ],
)
async def test_a_project_adds_and_removes_its_own_items(
    service, store, list_path, item, key
):
    project_id = uuid4()

    added = await _commit(service, project_id, _delta([_add(list_path, item)], CODE.id))

    (stored,) = store.revisions[project_id]
    node = stored.data
    for segment in list_path:
        node = node[segment]
    assert node == [item]
    merged = added.revision.data.model_dump(mode="json")
    for segment in list_path:
        merged = merged[segment]
    assert merged[-1] == item
    assert len(merged) == 1 + len(
        _value(CODE.data.model_dump(mode="json"), list_path) or []
    )

    removed = await _commit(
        service, project_id, _delta([_remove(list_path, key)], added.revision.id)
    )

    assert removed.status == "committed"
    assert _value(store.revisions[project_id][-1].data, list_path) is None
    assert item not in (
        _value(removed.revision.data.model_dump(mode="json"), list_path) or []
    )


def _value(tree, path):
    for segment in path:
        if not isinstance(tree, dict) or segment not in tree:
            return None
        tree = tree[segment]
    return tree


@pytest.mark.asyncio
async def test_an_added_integration_reaches_the_run(service, store):
    from agenta.sdk.agents.dtos import AgentTemplate
    from agenta.sdk.agents.tools.models import GatewayConnectionToolConfig

    project_id = uuid4()
    await _commit(service, project_id, _delta([_add(TOOLS, GATEWAY)], CODE.id))

    read = await _read(
        service, project_id, workflow_ref=Reference(slug=BUILDER_AGENT_SLUG)
    )
    template = AgentTemplate.from_params(read.data.parameters)

    (entry,) = [
        tool for tool in template.tools if isinstance(tool, GatewayConnectionToolConfig)
    ]
    assert entry.connection.integration == "github"


def _skill_key(index: int) -> str:
    return CODE.data.parameters["agent"]["skills"][index]["name"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("operations", "field", "item_key"),
    [
        # Remove one of the builder's own skills.
        (
            lambda: [_remove(SKILLS, _skill_key(0))],
            "parameters.agent.skills",
            "builder-manage-project-agents",
        ),
        # Change one of them.
        (
            lambda: [
                {
                    "operation": "set",
                    "target": [
                        "parameters",
                        "agent",
                        {"list": "skills", "key": "builder-learning"},
                        "body",
                    ],
                    "value": "x",
                }
            ],
            "parameters.agent.skills",
            "builder-learning",
        ),
        # Turn a tool off.
        (
            lambda: [
                {
                    "operation": "remove",
                    "target": [*AGENTA_TOOLS_PATH, "tools", "write_drive"],
                }
            ],
            "parameters.agent.tools.agenta_tools.tools",
            "write_drive",
        ),
        # Add a tool the builder does not have.
        (
            lambda: [_set_tool("commit_revision", "allow")],
            "parameters.agent.tools.agenta_tools.tools",
            "commit_revision",
        ),
        # Remove a client tool.
        (
            lambda: [_remove(TOOLS, "request_input")],
            "parameters.agent.tools",
            "request_input",
        ),
    ],
)
async def test_a_change_to_a_code_owned_item_is_refused(
    service, store, operations, field, item_key
):
    project_id = uuid4()

    with pytest.raises(StaticItemNotEditableError) as caught:
        await _commit(service, project_id, _delta(operations(), CODE.id))

    detail = caught.value.to_detail()
    assert detail["code"] == "static_item_not_editable"
    assert detail["retryable"] is False
    assert detail["details"] == {"field": field, "item_key": item_key}
    assert project_id not in store.revisions


@pytest.mark.asyncio
async def test_a_delta_that_adds_a_tool_entry_of_another_type_is_refused(
    service, store
):
    project_id = uuid4()

    with pytest.raises(StaticItemNotEditableError) as caught:
        await _commit(
            service,
            project_id,
            _delta(
                [_add(TOOLS, {"type": "platform", "op": "commit_revision"})], CODE.id
            ),
        )

    detail = caught.value.to_detail()
    assert detail["code"] == "static_item_not_editable"
    assert detail["details"] == {
        "field": "parameters.agent.tools",
        "item_key": "commit_revision",
        "entry_type": "platform",
    }
    assert detail["next_step"] == (
        "Remove this entry, add only `gateway_connection` entries to this list, and "
        "send the commit again."
    )
    assert project_id not in store.revisions


def _stale_full_commit(**tools) -> WorkflowRevisionCommit:
    """What a tab that read the builder before a release sends: older instructions and an
    older text of a builder skill, with the person's change of tool permissions."""
    skills = [
        {**skill, "body": "An older text."}
        if skill["name"] == "builder-learning"
        else skill
        for skill in CODE.data.parameters["agent"]["skills"]
    ]
    return _full_commit(
        {
            "instructions": {"agents_md": "Older instructions."},
            "skills": skills,
            "tools": _with_tools(_code_tools(**tools)),
        },
        CODE.id,
    )


@pytest.mark.asyncio
async def test_a_full_commit_from_an_older_code_version_stores_only_the_permission(
    service, store
):
    project_id = uuid4()

    outcome = await _commit(
        service, project_id, _stale_full_commit(write_drive="allow")
    )

    assert outcome.status == "committed"
    (stored,) = store.revisions[project_id]
    assert stored.data["parameters"]["agent"] == {
        "harness": {"kind": CODE.data.parameters["agent"]["harness"]["kind"]},
        "tools": [{"type": "agenta_tools", "tools": {"write_drive": "allow"}}],
    }
    agent = outcome.revision.data.parameters["agent"]
    assert agent["instructions"] == CODE.data.parameters["agent"]["instructions"]
    assert agent["skills"] == CODE.data.parameters["agent"]["skills"]
    assert agent["tools"] == _with_tools(_code_tools(write_drive="allow"))


@pytest.mark.asyncio
async def test_a_full_commit_ignores_tool_keys_that_code_does_not_have(service, store):
    """A tab that read a builder tool a release removed still saves; the key is ignored."""
    project_id = uuid4()

    await _commit(
        service,
        project_id,
        _stale_full_commit(write_drive="allow", removed_tool="ask"),
    )

    (stored,) = store.revisions[project_id]
    assert stored.data["parameters"]["agent"]["tools"] == [
        {"type": "agenta_tools", "tools": {"write_drive": "allow"}}
    ]


@pytest.mark.asyncio
async def test_a_full_commit_that_omits_a_builder_skill_keeps_the_skill(service, store):
    project_id = uuid4()

    outcome = await _commit(
        service,
        project_id,
        _full_commit(
            {"llm": LLM, "skills": CODE.data.parameters["agent"]["skills"][1:]}, CODE.id
        ),
    )

    assert outcome.status == "committed"
    assert "skills" not in store.revisions[project_id][0].data["parameters"]["agent"]
    assert (
        outcome.revision.data.parameters["agent"]["skills"]
        == CODE.data.parameters["agent"]["skills"]
    )


@pytest.mark.asyncio
async def test_a_full_commit_still_refuses_a_project_item_with_the_reserved_prefix(
    service, store
):
    project_id = uuid4()
    skills = [
        *CODE.data.parameters["agent"]["skills"],
        {**SKILL, "name": "builder-notes"},
    ]

    with pytest.raises(StaticItemNameReservedError):
        await _commit(service, project_id, _full_commit({"skills": skills}, CODE.id))

    assert project_id not in store.revisions


@pytest.mark.asyncio
async def test_a_full_commit_with_the_old_platform_entries_succeeds(service, store):
    """A tab opened before this release holds the builder's tools as one `type: platform`
    entry per op, and the person changed one permission and added an integration. The
    save succeeds: every tool entry of a type the project does not own is ignored, so the
    old-shape permission is dropped and the integration is stored."""
    project_id = uuid4()
    old_tools = [
        *(
            {
                "type": "platform",
                "op": op,
                "permission": "allow" if op == "write_drive" else permission,
            }
            for op, permission in BUILDER_AGENT_TOOLS.items()
        ),
        *(t for t in CODE.data.parameters["agent"]["tools"] if t["type"] == "client"),
        GATEWAY,
    ]

    outcome = await _commit(
        service, project_id, _full_commit({"tools": old_tools}, CODE.id)
    )

    assert outcome.status == "committed"
    (stored,) = store.revisions[project_id]
    assert stored.data["parameters"]["agent"]["tools"] == [GATEWAY]
    assert outcome.revision.data.parameters["agent"]["tools"] == [
        *CODE.data.parameters["agent"]["tools"],
        GATEWAY,
    ]


@pytest.mark.asyncio
async def test_a_full_commit_with_a_new_permission_and_stray_entries_stores_it(
    service, store
):
    """The current shape with one changed permission, next to a stray platform entry:
    the permission is stored and the stray entry is ignored."""
    project_id = uuid4()
    tools = [
        *_with_tools(_code_tools(write_drive="allow")),
        {"type": "platform", "op": "commit_revision", "permission": "allow"},
    ]

    await _commit(service, project_id, _full_commit({"tools": tools}, CODE.id))

    (stored,) = store.revisions[project_id]
    assert stored.data["parameters"]["agent"]["tools"] == [
        {"type": "agenta_tools", "tools": {"write_drive": "allow"}}
    ]


@pytest.mark.asyncio
async def test_a_tool_permission_outside_allow_and_ask_is_refused(service, store):
    project_id = uuid4()

    with pytest.raises(InvalidAgentConfigurationError):
        await _commit(
            service, project_id, _delta([_set_tool("write_drive", "deny")], CODE.id)
        )

    assert project_id not in store.revisions


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("list_path", "item", "key", "prefix"),
    [
        (SKILLS, {**SKILL, "name": "builder-notes"}, "builder-notes", "builder-"),
        (MCPS, {**MCP, "name": "builder-files"}, "builder-files", "builder-"),
        (
            CREDENTIALS,
            {**CREDENTIAL, "binding": {"type": "env", "name": "BUILDER_TOKEN"}},
            "BUILDER_TOKEN",
            "BUILDER_",
        ),
    ],
)
async def test_a_project_item_with_the_reserved_prefix_is_refused(
    service, store, list_path, item, key, prefix
):
    project_id = uuid4()

    with pytest.raises(StaticItemNameReservedError) as caught:
        await _commit(service, project_id, _delta([_add(list_path, item)], CODE.id))

    detail = caught.value.to_detail()
    assert detail["code"] == "static_item_name_reserved"
    assert detail["details"] == {
        "field": ".".join(list_path),
        "item_key": key,
        "reserved_prefix": prefix,
    }
    assert project_id not in store.revisions


# The skill workflows the registry holds, by slug: what a project's skill embed resolves to.
REGISTRY_SKILLS = {
    "a1b2c3d4e5f6": {**SKILL, "name": "builder-notes"},
    "0f9e8d7c6b5a": SKILL,
    "5a6b7c8d9e0f": {"name": "triage", "description": "Sort issues.", "body": "Sort."},
}


def _skill_embed(slug: str, name: str) -> dict:
    """The entry the web app writes for a registry skill (`buildSkillEmbedEntry`): the
    reference to the skill workflow, plus its name next to it for display."""
    return {
        "@ag.embed": {
            "@ag.references": {"workflow": {"slug": slug, "id": str(uuid4())}},
            "@ag.selector": {"path": "parameters.skill"},
        },
        "name": name,
    }


# Another member's private skill workflows: the committing caller may not read them.
PRIVATE_SKILLS = {"9e8f7a6b5c4d": {**SKILL, "name": "builder-zq7-private-plan"}}
_ARTIFACT_IDS: Dict[str, UUID] = {}


class _Registry:
    """The skill workflows a project's skill embeds resolve to, by slug."""

    async def fetch_workflow_revision(self, *, workflow_ref=None, **_):
        slug = workflow_ref.slug if workflow_ref else None
        skill = REGISTRY_SKILLS.get(slug) or PRIVATE_SKILLS.get(slug)
        if skill is None:
            return None
        artifact_id = _ARTIFACT_IDS.setdefault(slug, uuid4())
        return WorkflowRevision(
            id=uuid4(),
            slug=slug,
            version="1",
            workflow_id=artifact_id,
            workflow_variant_id=uuid4(),
            data=WorkflowRevisionData(parameters={"skill": skill}),
        )


@pytest.fixture
def registry(service, monkeypatch):
    """The real `EmbedsService` over the registry. The caller may not read the private
    skills, as `embedded_agent_visible` decides for the request's principal."""
    from oss.src.core.embeds.service import EmbedsService
    from oss.src.core.embeds.utils import create_universal_resolver

    workflows = _Registry()
    service.embeds_service = EmbedsService(workflows_service=workflows)
    private = {_ARTIFACT_IDS.setdefault(slug, uuid4()) for slug in PRIVATE_SKILLS}

    async def visible(*, project_id, artifact_id):
        return artifact_id not in private

    monkeypatch.setattr("oss.src.core.embeds.service.embedded_agent_visible", visible)
    # The commit's reference-consistency check resolves through the same registry.
    monkeypatch.setattr(
        "oss.src.core.workflows.service.create_universal_resolver",
        lambda **kwargs: create_universal_resolver(
            **{**kwargs, "workflows_service": workflows}
        ),
    )


def _skills_commit(mode: str, skills: list, base_revision_id) -> WorkflowRevisionCommit:
    if mode == "full":
        return _full_commit(
            {"skills": [*CODE.data.parameters["agent"]["skills"], *skills]},
            base_revision_id,
        )
    return _delta(
        [
            {
                "operation": "set",
                "target": SKILLS,
                "value": [*CODE.data.parameters["agent"]["skills"], *skills],
            }
        ],
        base_revision_id,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["delta", "full"])
@pytest.mark.parametrize("display_name", ["builder-notes", "notes"])
async def test_a_skill_embed_that_resolves_to_the_reserved_prefix_is_refused(
    service, store, registry, mode, display_name
):
    """The run uses the name the embed resolves to, whatever name rides next to it."""
    project_id = uuid4()

    with pytest.raises(StaticItemNameReservedError) as caught:
        await _commit(
            service,
            project_id,
            _skills_commit(mode, [_skill_embed("a1b2c3d4e5f6", display_name)], CODE.id),
        )

    assert caught.value.to_detail()["details"] == {
        "field": "parameters.agent.skills",
        "item_key": "builder-notes",
        "reserved_prefix": "builder-",
    }
    assert project_id not in store.revisions


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["delta", "full"])
async def test_an_embed_of_a_private_skill_is_not_resolved_and_leaks_nothing(
    service, store, registry, mode
):
    """The check resolves as the caller: a workflow the caller may not read is treated
    like a missing one, so its name never reaches a refusal."""
    project_id = uuid4()
    private = _skill_embed("9e8f7a6b5c4d", "notes")

    outcome = await _commit(
        service, project_id, _skills_commit(mode, [private], CODE.id)
    )

    assert outcome.status == "committed"
    assert store.revisions[project_id][-1].data["parameters"]["agent"]["skills"] == [
        private
    ]
    assert "zq7" not in outcome.revision.data.model_dump_json()


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["delta", "full"])
async def test_a_nested_string_embed_of_a_private_skill_leaks_nothing(
    service, store, registry, monkeypatch, mode
):
    """A readable skill whose name pulls in a private skill's name through a string
    embed: the nested reference is checked too, so the refusal names only the caller's
    own text."""
    token = (
        "@ag.embed[@ag.references[workflow.slug=9e8f7a6b5c4d], "
        "@ag.selector[path=parameters.skill.name]]"
    )
    monkeypatch.setitem(
        REGISTRY_SKILLS, "7d6c5b4a3f2e", {**SKILL, "name": f"builder-{token}"}
    )

    with pytest.raises(StaticItemNameReservedError) as caught:
        await _commit(
            service,
            uuid4(),
            _skills_commit(mode, [_skill_embed("7d6c5b4a3f2e", "notes")], CODE.id),
        )

    detail = caught.value.to_detail()
    assert detail["details"]["item_key"] == f"builder-{token}"
    assert "zq7" not in str(detail)


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["delta", "full"])
async def test_a_project_stores_reads_and_removes_its_skill_embeds(
    service, store, registry, mode
):
    project_id = uuid4()
    notes = _skill_embed("0f9e8d7c6b5a", "release-notes")
    triage = _skill_embed("5a6b7c8d9e0f", "triage")
    # A skill the registry no longer holds runs under no name, so it is stored as sent.
    gone = _skill_embed("ffffffffffff", "gone")

    added = await _commit(
        service, project_id, _skills_commit(mode, [notes, triage, gone], CODE.id)
    )

    assert store.revisions[project_id][-1].data["parameters"]["agent"]["skills"] == [
        notes,
        triage,
        gone,
    ]
    read = await _read(
        service, project_id, workflow_ref=Reference(slug=BUILDER_AGENT_SLUG)
    )
    for revision in (added.revision, read):
        assert revision.data.parameters["agent"]["skills"] == [
            *CODE.data.parameters["agent"]["skills"],
            notes,
            triage,
            gone,
        ]

    removed = await _commit(
        service, project_id, _skills_commit(mode, [triage], added.revision.id)
    )

    assert removed.status == "committed"
    assert store.revisions[project_id][-1].data["parameters"]["agent"]["skills"] == [
        triage
    ]
    assert removed.revision.data.parameters["agent"]["skills"] == [
        *CODE.data.parameters["agent"]["skills"],
        triage,
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["delta", "full"])
async def test_a_stored_embed_whose_skill_is_renamed_to_the_prefix_keeps_saving(
    service, store, registry, monkeypatch, mode
):
    """Only a new embed is checked: a registry rename after the fact must not block
    every later save of the project."""
    project_id = uuid4()
    monkeypatch.setitem(REGISTRY_SKILLS, "1c2d3e4f5a6b", {**SKILL, "name": "notes"})
    notes = _skill_embed("1c2d3e4f5a6b", "notes")
    added = await _commit(service, project_id, _skills_commit(mode, [notes], CODE.id))
    monkeypatch.setitem(
        REGISTRY_SKILLS, "1c2d3e4f5a6b", {**SKILL, "name": "builder-notes"}
    )

    if mode == "delta":
        commit = _delta(
            [
                {
                    "operation": "set",
                    "target": ["parameters", "agent", "llm"],
                    "value": LLM,
                }
            ],
            added.revision.id,
        )
    else:
        data = added.revision.data.model_dump(mode="json", exclude_none=True)
        data["parameters"]["agent"]["llm"] = LLM
        commit = WorkflowRevisionCommit(
            workflow_id=CODE.workflow_id,
            workflow_variant_id=CODE.workflow_variant_id,
            base_revision_id=added.revision.id,
            data=data,
        )
    outcome = await _commit(service, project_id, commit)

    assert outcome.status == "committed"
    stored = store.revisions[project_id][-1].data["parameters"]["agent"]
    assert stored["llm"] == LLM
    assert stored["skills"] == [notes]
    assert outcome.revision.data.parameters["agent"]["skills"][-1] == notes


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["delta", "full"])
async def test_a_model_change_keeps_the_projects_items(service, store, mode):
    project_id = uuid4()
    first = await _commit(
        service,
        project_id,
        _delta([_add(SKILLS, SKILL), _set_tool("write_drive", "allow")], CODE.id),
    )

    if mode == "delta":
        commit = _delta(
            [
                {
                    "operation": "set",
                    "target": ["parameters", "agent", "llm"],
                    "value": LLM,
                }
            ],
            first.revision.id,
        )
    else:
        data = first.revision.data.model_dump(mode="json", exclude_none=True)
        data["parameters"]["agent"]["llm"] = LLM
        commit = WorkflowRevisionCommit(
            workflow_id=CODE.workflow_id,
            workflow_variant_id=CODE.workflow_variant_id,
            base_revision_id=first.revision.id,
            data=data,
        )
    outcome = await _commit(service, project_id, commit)

    assert outcome.status == "committed"
    stored = store.revisions[project_id][-1].data["parameters"]["agent"]
    assert stored["llm"] == LLM
    assert stored["skills"] == [SKILL]
    assert stored["tools"] == [
        {"type": "agenta_tools", "tools": {"write_drive": "allow"}}
    ]
    agent = outcome.revision.data.parameters["agent"]
    assert agent["skills"][-1] == SKILL
    assert agent["tools"] == _with_tools(_code_tools(write_drive="allow"))


def _release(monkeypatch, service, tools: dict) -> None:
    """The catalogue answers a later code version whose builder holds ``tools``."""
    newer = CODE.data.model_copy(
        update={
            "parameters": {
                "agent": {**CODE.data.parameters["agent"], "tools": _with_tools(tools)}
            }
        }
    )
    catalog = service.static_catalog
    original = catalog.retrieve_revision

    def retrieve(**kwargs):
        revision = original(**kwargs)
        return revision.model_copy(update={"data": newer}) if revision else None

    monkeypatch.setattr(catalog, "retrieve_revision", retrieve)


def _release_tools(monkeypatch, service, tools: list) -> None:
    """The catalogue answers a later code version whose builder holds the tool list
    ``tools``."""
    newer = CODE.data.model_copy(
        update={
            "parameters": {"agent": {**CODE.data.parameters["agent"], "tools": tools}}
        }
    )
    catalog = service.static_catalog
    original = catalog.retrieve_revision

    def retrieve(**kwargs):
        revision = original(**kwargs)
        return revision.model_copy(update={"data": newer}) if revision else None

    monkeypatch.setattr(catalog, "retrieve_revision", retrieve)


@pytest.mark.asyncio
async def test_a_stored_override_survives_a_release_that_makes_code_equal_to_it(
    service, store, monkeypatch
):
    """Release 2 makes the code default equal to the project's choice, an unrelated save
    follows, and release 3 changes the default back: the project's choice still holds."""
    project_id = uuid4()
    first = await _commit(
        service, project_id, _delta([_set_tool("write_drive", "allow")], CODE.id)
    )
    _release(monkeypatch, service, _code_tools(write_drive="allow"))

    saved = await _commit(
        service,
        project_id,
        _delta(
            [
                {
                    "operation": "set",
                    "target": ["parameters", "agent", "llm"],
                    "value": LLM,
                }
            ],
            first.revision.id,
        ),
    )

    assert saved.status == "committed"
    assert store.revisions[project_id][-1].data["parameters"]["agent"]["tools"] == [
        {"type": "agenta_tools", "tools": {"write_drive": "allow"}}
    ]
    monkeypatch.undo()
    read = await _read(
        service, project_id, workflow_ref=Reference(slug=BUILDER_AGENT_SLUG)
    )
    assert read.data.parameters["agent"]["tools"] == _with_tools(
        _code_tools(write_drive="allow")
    )


@pytest.mark.asyncio
async def test_a_release_that_removes_the_agenta_tools_entry_does_not_bring_it_back(
    service, store, monkeypatch
):
    project_id = uuid4()
    await _commit(
        service,
        project_id,
        _delta([_set_tool("write_drive", "allow"), _add(TOOLS, GATEWAY)], CODE.id),
    )
    client_tools = [
        tool
        for tool in CODE.data.parameters["agent"]["tools"]
        if tool["type"] == "client"
    ]
    _release_tools(monkeypatch, service, client_tools)

    read = await _read(
        service, project_id, workflow_ref=Reference(slug=BUILDER_AGENT_SLUG)
    )

    assert read.data.parameters["agent"]["tools"] == [*client_tools, GATEWAY]


@pytest.mark.asyncio
async def test_a_release_that_adds_a_tool_keeps_the_projects_permissions(
    service, store, monkeypatch
):
    project_id = uuid4()
    await _commit(
        service, project_id, _delta([_set_tool("write_drive", "allow")], CODE.id)
    )
    _release(monkeypatch, service, _code_tools(commit_revision="ask"))

    read = await _read(
        service, project_id, workflow_ref=Reference(slug=BUILDER_AGENT_SLUG)
    )

    assert read.data.parameters["agent"]["tools"] == _with_tools(
        _code_tools(commit_revision="ask", write_drive="allow")
    )


@pytest.mark.asyncio
async def test_a_release_that_removes_a_tool_ignores_its_stored_permission(
    service, store, monkeypatch
):
    project_id = uuid4()
    await _commit(
        service, project_id, _delta([_set_tool("write_drive", "allow")], CODE.id)
    )
    without = {op: p for op, p in BUILDER_AGENT_TOOLS.items() if op != "write_drive"}
    _release(monkeypatch, service, without)

    read = await _read(
        service, project_id, workflow_ref=Reference(slug=BUILDER_AGENT_SLUG)
    )

    assert read.data.parameters["agent"]["tools"] == _with_tools(without)


@pytest.mark.asyncio
async def test_a_secret_on_the_builder_still_needs_edit_secret():
    """The commit route asks for `EDIT_SECRET` when a commit touches the credentials."""
    from oss.src.apis.fastapi.workflows.router import _changes_sandbox_credentials

    assert _changes_sandbox_credentials(
        _delta([_add(CREDENTIALS, CREDENTIAL)], CODE.id).model_dump(
            mode="json", exclude_none=True
        )
    )


# ---------------------------------------------------------------------------
# Read
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "refs",
    [
        {"workflow_ref": Reference(slug=BUILDER_AGENT_SLUG)},
        {"workflow_ref": Reference(id=CODE.workflow_id)},
        {"workflow_variant_ref": Reference(id=CODE.workflow_variant_id)},
        {"workflow_revision_ref": Reference(id=CODE.id)},
        "stored",
    ],
)
async def test_every_lookup_reads_the_merged_revision(service, store, refs):
    project_id = uuid4()
    outcome = await _commit(service, project_id, _full_commit({"llm": LLM}, CODE.id))
    if refs == "stored":
        refs = {"workflow_revision_ref": Reference(id=outcome.revision.id)}

    revision = await _read(service, project_id, **refs)

    assert revision.id == outcome.revision.id
    assert revision.data.parameters["agent"]["llm"] == LLM
    assert revision.workflow_id == CODE.workflow_id
    assert revision.flags.is_static is True


@pytest.mark.asyncio
async def test_a_commit_does_not_reach_another_project(service, store):
    await _commit(service, uuid4(), _full_commit({"llm": LLM}, CODE.id))

    revision = await _read(
        service, uuid4(), workflow_ref=Reference(slug=BUILDER_AGENT_SLUG)
    )

    assert revision.id == CODE.id
    assert "llm" not in revision.data.parameters["agent"]


@pytest.mark.asyncio
async def test_a_later_release_changes_the_code_fields_under_a_commit(
    service, store, monkeypatch
):
    """Only the editable fields are stored, so new instructions in code reach every
    project, including one that committed a model."""
    project_id = uuid4()
    await _commit(service, project_id, _full_commit({"llm": LLM}, CODE.id))
    newer = CODE.data.model_copy(
        update={
            "parameters": {
                "agent": {
                    **CODE.data.parameters["agent"],
                    "instructions": {"agents_md": "Newer instructions."},
                }
            }
        }
    )
    catalog = service.static_catalog
    original = catalog.retrieve_revision

    def retrieve(**kwargs):
        revision = original(**kwargs)
        return revision.model_copy(update={"data": newer}) if revision else None

    monkeypatch.setattr(catalog, "retrieve_revision", retrieve)

    revision = await _read(
        service, project_id, workflow_ref=Reference(slug=BUILDER_AGENT_SLUG)
    )

    agent = revision.data.parameters["agent"]
    assert agent["instructions"] == {"agents_md": "Newer instructions."}
    assert agent["llm"] == LLM


class _CapturingEngine:
    """An engine whose session records the statement it runs and returns no rows."""

    def __init__(self) -> None:
        self.statements = []

    @asynccontextmanager
    async def session(self):
        engine = self

        class _Session:
            async def execute(self, stmt):
                engine.statements.append(stmt)
                return SimpleNamespace(
                    all=lambda: [], scalars=lambda: SimpleNamespace(all=lambda: [])
                )

        yield _Session()


def _sql(stmt) -> str:
    return str(stmt.compile(dialect=postgresql.dialect()))


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("method", "kwargs"),
    [
        ("query_artifacts", {"artifact_query": ArtifactQuery()}),
        ("query_variants", {"variant_query": VariantQuery()}),
        ("query_revisions", {"revision_query": RevisionQuery()}),
        ("query_head_revisions", {"revision_query": RevisionQuery()}),
    ],
)
async def test_listings_leave_out_static_rows_before_windowing(method, kwargs):
    engine = _CapturingEngine()
    dao = WorkflowsDAO(
        ArtifactDBE=WorkflowArtifactDBE,
        VariantDBE=WorkflowVariantDBE,
        RevisionDBE=WorkflowRevisionDBE,
        engine=engine,
    )

    await getattr(dao, method)(
        project_id=uuid4(),
        read_scope=AgentReadScope(owner_user_id=None),
        windowing=Windowing(limit=10),
        **kwargs,
    )

    (stmt,) = engine.statements
    sql = _sql(stmt)
    assert "slug NOT LIKE" in sql or "slug LIKE" in sql


@pytest.mark.asyncio
async def test_a_listing_that_names_the_builder_keeps_its_rows():
    engine = _CapturingEngine()
    dao = WorkflowsDAO(
        ArtifactDBE=WorkflowArtifactDBE,
        VariantDBE=WorkflowVariantDBE,
        RevisionDBE=WorkflowRevisionDBE,
        engine=engine,
    )

    await dao.query_revisions(
        project_id=uuid4(),
        revision_query=RevisionQuery(),
        variant_refs=[Reference(id=CODE.workflow_variant_id)],
        read_scope=AgentReadScope(owner_user_id=None),
    )

    (stmt,) = engine.statements
    assert "slug LIKE" not in _sql(stmt) and "slug NOT LIKE" not in _sql(stmt)


# ---------------------------------------------------------------------------
# The reference shapes a run carries after a commit
# ---------------------------------------------------------------------------


async def _committed(service, project_id):
    outcome = await _commit(service, project_id, _full_commit({"llm": LLM}, CODE.id))
    return outcome.revision.id


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "shape",
    ["revision_id_and_slug", "artifact_and_revision", "variant_and_revision"],
)
async def test_a_stored_revision_id_with_a_static_ref_resolves(service, store, shape):
    project_id = uuid4()
    stored_id = await _committed(service, project_id)
    refs = {
        "revision_id_and_slug": {
            "workflow_revision_ref": Reference(id=stored_id, slug=BUILDER_AGENT_SLUG)
        },
        "artifact_and_revision": {
            "workflow_ref": Reference(id=CODE.workflow_id, slug=BUILDER_AGENT_SLUG),
            "workflow_revision_ref": Reference(id=stored_id),
        },
        "variant_and_revision": {
            "workflow_variant_ref": Reference(id=CODE.workflow_variant_id),
            "workflow_revision_ref": Reference(id=stored_id),
        },
    }[shape]

    revision = await _read(service, project_id, **refs)

    assert revision is not None
    assert revision.id == stored_id
    assert revision.data.parameters["agent"]["llm"] == LLM


@pytest.mark.asyncio
async def test_a_stored_revision_id_resolves_to_the_builder_agent(service, store):
    project_id = uuid4()
    stored_id = await _committed(service, project_id)

    artifact_id = await service.resolve_agent_artifact_id(
        project_id=project_id,
        references=[
            SessionReference(
                key="workflow_revision", id=stored_id, slug=BUILDER_AGENT_SLUG
            )
        ],
    )

    assert artifact_id == CODE.workflow_id


@pytest.mark.asyncio
async def test_another_projects_revision_id_does_not_resolve_as_the_builder(
    service, store
):
    stored_id = await _committed(service, uuid4())
    other_project = uuid4()

    assert (
        await _read(
            service,
            other_project,
            workflow_revision_ref=Reference(id=stored_id, slug=BUILDER_AGENT_SLUG),
        )
        is None
    )
    with pytest.raises(AgentReferenceUnresolved):
        await service.resolve_agent_artifact_id(
            project_id=other_project,
            references=[
                SessionReference(
                    key="workflow_revision", id=stored_id, slug=BUILDER_AGENT_SLUG
                )
            ],
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "references",
    [
        "revision_id_only",
        {"workflow": {"slug": BUILDER_AGENT_SLUG}},
    ],
)
async def test_an_invoke_by_reference_writes_back_references_that_resolve(
    service, store, references
):
    """The invoke prelude writes the resolved references onto the request; the runner
    sends them back on every heartbeat, so they must resolve again."""
    project_id = uuid4()
    stored_id = await _committed(service, project_id)
    if references == "revision_id_only":
        references = {"workflow_revision": {"id": str(stored_id)}}
    request = WorkflowServiceRequest(references=references)

    await service._ensure_request_revision(project_id=project_id, request=request)

    written = request.references
    assert written["workflow_revision"].id == stored_id
    session_refs = [
        SessionReference(key=key, id=ref.id, slug=ref.slug)
        for key, ref in written.items()
    ]
    assert (
        await service.resolve_agent_artifact_id(
            project_id=project_id, references=session_refs
        )
        == CODE.workflow_id
    )
    revision = await _read(
        service,
        project_id,
        workflow_ref=written.get("workflow"),
        workflow_variant_ref=written.get("workflow_variant"),
        workflow_revision_ref=written.get("workflow_revision"),
    )
    assert revision.id == stored_id
    assert revision.data.parameters["agent"]["llm"] == LLM


@pytest.mark.asyncio
async def test_a_version_reads_the_projects_commit(service, store):
    project_id = uuid4()
    first = await _committed(service, project_id)
    second = (
        await _commit(
            service,
            project_id,
            _full_commit({"llm": {**LLM, "model": "other"}}, first),
        )
    ).revision.id

    by_version = {
        version: await _read(
            service,
            project_id,
            workflow_ref=Reference(slug=BUILDER_AGENT_SLUG),
            workflow_revision_ref=Reference(slug=BUILDER_AGENT_SLUG, version=version),
        )
        for version in ("0", "1", "v1", "7")
    }

    assert by_version["0"].id == first
    assert by_version["1"].id == second
    assert by_version["1"].version == "1"
    # A catalogue version names no commit.
    assert by_version["v1"] is None
    assert by_version["7"] is None


@pytest.mark.asyncio
async def test_a_version_without_a_commit_reads_nothing(service, store):
    refs = {"workflow_revision_ref": Reference(slug=BUILDER_AGENT_SLUG, version="v1")}

    assert await _read(service, uuid4(), **refs) is None


@pytest.mark.asyncio
async def test_another_workflows_revision_with_the_builder_slug_does_not_resolve(
    service, store
):
    """The security check of the resolver: a stored id is the builder's only when its
    row belongs to the builder's artifact."""
    project_id = uuid4()
    other = Revision(
        id=uuid4(),
        slug="other",
        version="0",
        artifact_id=uuid4(),
        variant_id=uuid4(),
        data={"parameters": {"agent": {"llm": LLM}}},
    )
    store.revisions[project_id] = [other]
    ref = Reference(id=other.id, slug=BUILDER_AGENT_SLUG)

    assert await _read(service, project_id, workflow_revision_ref=ref) is None
    with pytest.raises(AgentReferenceUnresolved):
        await service.resolve_agent_artifact_id(
            project_id=project_id,
            references=[
                SessionReference(
                    key="workflow_revision", id=other.id, slug=BUILDER_AGENT_SLUG
                )
            ],
        )


@pytest.mark.asyncio
async def test_a_fork_of_the_builder_by_slug_is_refused(service, store):
    from oss.src.core.workflows.dtos import WorkflowVariantFork

    project_id = uuid4()
    await _committed(service, project_id)
    service.workflows_dao.fetch_variant = AsyncMock(
        return_value=SimpleNamespace(
            model_dump=lambda **_: {
                "id": str(CODE.workflow_variant_id),
                "artifact_id": str(CODE.workflow_id),
                "slug": BUILDER_AGENT_SLUG,
            }
        )
    )
    service._inject_artifact_flags_into_variant = AsyncMock(
        side_effect=lambda **kwargs: kwargs["variant"]
    )

    with pytest.raises(StaticWorkflowReadOnly):
        await service.fork_workflow_variant(
            project_id=project_id,
            user_id=uuid4(),
            workflow_variant_fork=WorkflowVariantFork(slug="mine"),
            workflow_variant_ref=Reference(slug=BUILDER_AGENT_SLUG),
        )
    service.workflows_dao.fork_variant.assert_not_awaited()


@pytest.mark.asyncio
async def test_the_merged_revision_carries_the_inferred_flags(service, store):
    project_id = uuid4()
    await _committed(service, project_id)

    revision = await _read(
        service, project_id, workflow_ref=Reference(slug=BUILDER_AGENT_SLUG)
    )

    assert revision.flags.is_static is True
    assert revision.flags.is_agent is True
    (stored,) = store.revisions[project_id]
    assert stored.flags["is_agent"] is True


# ---------------------------------------------------------------------------
# The normal commit checks
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_commit_the_runtime_cannot_run_is_refused(service, store):
    project_id = uuid4()

    with pytest.raises(InvalidAgentHarnessError):
        await _commit(
            service,
            project_id,
            _full_commit({"llm": LLM, "harness": {"kind": "pi"}}, CODE.id),
        )
    assert project_id not in store.revisions


@pytest.mark.asyncio
async def test_a_repeated_commit_is_no_change_under_the_lock(service, store):
    project_id = uuid4()
    first = await _committed(service, project_id)

    outcome = await _commit(service, project_id, _full_commit({"llm": LLM}, first))

    assert outcome.status == "no_change"
    assert outcome.revision.id == first
    assert len(store.revisions[project_id]) == 1


@pytest.mark.asyncio
async def test_a_variant_on_the_builder_is_refused_with_a_coded_error(service):
    from oss.src.core.workflows.dtos import WorkflowVariantCreate

    with pytest.raises(StaticWorkflowReadOnly) as caught:
        await service.create_workflow_variant(
            project_id=uuid4(),
            user_id=uuid4(),
            workflow_variant_create=WorkflowVariantCreate(
                workflow_id=CODE.workflow_id, slug="mine"
            ),
        )

    detail = caught.value.to_detail()
    assert detail["code"] == "static_workflow_read_only"
    assert detail["details"] == {"slug": BUILDER_AGENT_SLUG}
    assert "Choose a different slug" not in detail["message"]


@pytest.mark.asyncio
async def test_a_stored_id_with_a_version_that_disagrees_is_refused(service, store):
    """As for any revision (`validate_retrieve_refs_consistent`)."""
    from oss.src.core.git.types import RetrieveRefsInconsistent

    project_id = uuid4()
    stored_id = await _committed(service, project_id)

    matching = await _read(
        service,
        project_id,
        workflow_revision_ref=Reference(
            id=stored_id, slug=BUILDER_AGENT_SLUG, version="0"
        ),
    )
    assert matching.id == stored_id
    with pytest.raises(RetrieveRefsInconsistent):
        await _read(
            service,
            project_id,
            workflow_revision_ref=Reference(
                id=stored_id, slug=BUILDER_AGENT_SLUG, version="3"
            ),
        )


@pytest.mark.asyncio
async def test_an_agent_commit_with_mixed_builder_ids_gets_the_agent_hint(service):
    from oss.src.core.tools import platform_handlers

    commit = _delta_commit(["parameters", "agent", "llm"], LLM, CODE.id).model_copy(
        update={"workflow_variant_id": uuid4()}
    )

    with pytest.raises(platform_handlers._Refusal) as caught:
        await platform_handlers._commit_as_agent(
            workflows_service=service,
            project_id=uuid4(),
            user_id=uuid4(),
            commit=commit,
        )

    assert caught.value.error.code == "static_workflow_read_only"
    assert caught.value.error.next_step == StaticWorkflowReadOnly.AGENT_NEXT_STEP


# ---------------------------------------------------------------------------
# The rules of a project's items: ask or deny, no repeats, skills only, drives
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("list_path", "item"),
    [
        (TOOLS, {**GATEWAY, "policy": {"permissions": {"default": "allow"}}}),
        (TOOLS, {k: v for k, v in GATEWAY.items() if k != "policy"}),
        (
            TOOLS,
            {
                **GATEWAY,
                "policy": {
                    "permissions": {
                        "default": "ask",
                        "tools": {"CREATE_ISSUE": "allow"},
                    }
                },
            },
        ),
        (MCPS, {k: v for k, v in MCP.items() if k != "policy"}),
        (MCPS, {**MCP, "policy": {"permission": "allow"}}),
        (
            MCPS,
            {
                **MCP,
                "policy": {"permission": "ask", "tool_permissions": {"read": "allow"}},
            },
        ),
        (
            MCPS,
            {**MCP, "policy": {"permission": "deny", "new_tool_permission": "allow"}},
        ),
        # A malformed MCP policy is refused the same way, not with an unhandled error.
        (MCPS, {**MCP, "policy": "ask"}),
        (MCPS, {**MCP, "policy": {"permission": "ask", "tool_permissions": "ask"}}),
        (MCPS, {**MCP, "policy": {"permission": ["ask"]}}),
        # An empty value of the wrong type is not an absent map.
        (MCPS, {**MCP, "policy": []}),
        (MCPS, {**MCP, "policy": {"permission": "ask", "tool_permissions": []}}),
        (MCPS, {**MCP, "policy": {"permission": "ask", "tool_permissions": None}}),
    ],
)
async def test_an_integration_or_mcp_server_that_may_allow_is_refused(
    service, store, list_path, item
):
    """The builder runs for every member, so no project item runs a tool unasked. An
    unset permission falls back to the run's default, which may allow."""
    project_id = uuid4()

    with pytest.raises(StaticItemNotAllowedError) as caught:
        await _commit(service, project_id, _delta([_add(list_path, item)], CODE.id))

    detail = caught.value.to_detail()
    assert detail["code"] == "static_item_not_allowed"
    assert detail["details"]["reason"] == "permission_not_allowed"
    assert detail["details"]["field"] == ".".join(list_path)
    assert project_id not in store.revisions


@pytest.mark.asyncio
async def test_a_stored_item_keeps_saving_after_the_rule(service, store):
    """An item stored before is not checked again, so a project whose integration was
    saved before the rule can still change its model."""
    project_id = uuid4()
    allowed = {**GATEWAY, "policy": {"permissions": {"default": "allow"}}}
    first = await _commit(service, project_id, _delta([_add(TOOLS, GATEWAY)], CODE.id))
    store.revisions[project_id][-1].data["parameters"]["agent"]["tools"] = [allowed]

    outcome = await _commit(
        service,
        project_id,
        _delta(
            [
                {
                    "operation": "set",
                    "target": ["parameters", "agent", "llm"],
                    "value": LLM,
                }
            ],
            first.revision.id,
        ),
    )

    assert outcome.status == "committed"
    assert store.revisions[project_id][-1].data["parameters"]["agent"]["tools"] == [
        allowed
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("list_path", "item"),
    [(TOOLS, GATEWAY), (SKILLS, SKILL), (MCPS, MCP), (DRIVES, DRIVE)],
)
async def test_an_item_the_list_already_has_is_refused(
    service, store, monkeypatch, list_path, item
):
    project_id = uuid4()
    monkeypatch.setattr(service, "reject_unusable_agent_drives", AsyncMock())
    added = await _commit(service, project_id, _delta([_add(list_path, item)], CODE.id))
    data = added.revision.data.model_dump(mode="json", exclude_none=True)
    node = data
    for segment in list_path[:-1]:
        node = node[segment]
    node[list_path[-1]] = [*node[list_path[-1]], item]

    with pytest.raises(StaticItemNotAllowedError) as caught:
        await _commit(
            service,
            project_id,
            WorkflowRevisionCommit(
                workflow_id=CODE.workflow_id,
                workflow_variant_id=CODE.workflow_variant_id,
                base_revision_id=added.revision.id,
                data=data,
            ),
        )

    assert caught.value.reason == "duplicate"
    assert len(store.revisions[project_id]) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["delta", "full"])
async def test_two_embeds_of_one_skill_are_refused(service, store, registry, mode):
    notes = _skill_embed("0f9e8d7c6b5a", "release-notes")

    with pytest.raises(StaticItemNotAllowedError) as caught:
        await _commit(service, uuid4(), _skills_commit(mode, [notes, notes], CODE.id))

    assert caught.value.reason == "duplicate"


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["delta", "full"])
async def test_an_embed_named_like_an_inline_skill_is_refused(
    service, store, registry, mode
):
    """The embed resolves to `release-notes`, the name of the inline skill beside it."""
    notes = _skill_embed("0f9e8d7c6b5a", "notes")

    with pytest.raises(StaticItemNotAllowedError) as caught:
        await _commit(service, uuid4(), _skills_commit(mode, [SKILL, notes], CODE.id))

    assert caught.value.reason == "duplicate"
    assert caught.value.item_key == SKILL["name"]


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["delta", "full"])
async def test_an_embed_that_resolves_to_no_skill_is_refused(
    service, store, registry, monkeypatch, mode
):
    monkeypatch.setitem(REGISTRY_SKILLS, "2b3c4d5e6f7a", {"description": "No name."})

    with pytest.raises(StaticItemNotAllowedError) as caught:
        await _commit(
            service,
            uuid4(),
            _skills_commit(mode, [_skill_embed("2b3c4d5e6f7a", "notes")], CODE.id),
        )

    assert caught.value.reason == "not_a_skill"


@pytest.mark.asyncio
async def test_a_project_drive_is_checked_stored_and_read_after_the_builders_own(
    service, store, monkeypatch
):
    project_id = uuid4()
    checked = AsyncMock()
    monkeypatch.setattr(service, "reject_unusable_agent_drives", checked)

    added = await _commit(service, project_id, _delta([_add(DRIVES, DRIVE)], CODE.id))

    # Only the project's drives: the builder's own drive is created at its first run.
    checked.assert_awaited_once()
    assert checked.await_args.kwargs["data"] == {
        "parameters": {"agent": {"drives": [DRIVE]}}
    }
    assert checked.await_args.kwargs["artifact_id"] == CODE.workflow_id
    assert store.revisions[project_id][-1].data["parameters"]["agent"]["drives"] == [
        DRIVE
    ]
    assert added.revision.data.parameters["agent"]["drives"] == [
        *CODE.data.parameters["agent"]["drives"],
        DRIVE,
    ]


@pytest.mark.asyncio
async def test_a_refused_drive_stores_nothing(service, store, monkeypatch):
    from oss.src.core.workflows.types import AgentDriveNotSharedError

    project_id = uuid4()
    refusal = AgentDriveNotSharedError(
        field="drives[0].slug",
        value="mine",
        message="The drive 'mine' is private.",
        next_step="Share the drive first.",
    )
    monkeypatch.setattr(
        service, "reject_unusable_agent_drives", AsyncMock(side_effect=refusal)
    )

    with pytest.raises(AgentDriveNotSharedError):
        await _commit(
            service, project_id, _delta([_add(DRIVES, {"slug": "mine"})], CODE.id)
        )

    assert project_id not in store.revisions


@pytest.mark.asyncio
async def test_the_builders_own_drive_cannot_be_removed(service, store):
    (own,) = CODE.data.parameters["agent"]["drives"]

    with pytest.raises(StaticItemNotEditableError):
        await _commit(service, uuid4(), _delta([_remove(DRIVES, own["slug"])], CODE.id))


@pytest.mark.asyncio
async def test_a_project_drive_with_the_reserved_prefix_is_refused(service, store):
    with pytest.raises(StaticItemNameReservedError) as caught:
        await _commit(
            service, uuid4(), _delta([_add(DRIVES, {"slug": "__ag__mine"})], CODE.id)
        )

    assert caught.value.reserved_prefix == "__ag__"
