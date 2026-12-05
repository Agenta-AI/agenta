"""A project adds integrations, MCP servers and skills to the builder (`__ag__builder`).

The builder's catalogue entry marks three lists as extendable. A project's items are read
after the builder's own items, and a commit stores only the project's items. Pins:

- the read puts the project's items after the own items and ignores stray stored items;
- a full-data commit drops own items by key, keeps the model, and stores nothing for an
  empty list;
- a commit that adds an item a project may not add is refused with
  `static_item_not_allowed` and stores nothing; a stored item sent back unchanged is not
  checked again; a delta on an extendable list is refused;
- every permission of a project item is ask or deny;
- the catalogue refuses a malformed `extendable` map, and no own item passes the kind rule.
"""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from oss.src.core.embeds.exceptions import EmbedError
from oss.src.core.workflows.builder_agent import BUILDER_AGENT_SLUG
from oss.src.core.workflows.static_catalog import StaticWorkflowCatalog
from oss.src.core.workflows.types import (
    StaticFieldNotEditableError,
    StaticItemNotAllowedError,
    is_project_item,
)

from oss.src.core.workflows.service import WorkflowsService
from oss.tests.pytest.unit.workflows.test_builder_editable_fields import (
    CODE,
    LLM,
    _commit,
    _delta_commit,
    _full_commit,
    _Store,
)


OWN = CODE.data.parameters["agent"]
GMAIL = {
    "type": "gateway_connection",
    "connection": {
        "provider": "composio",
        "integration": "gmail",
        "slug": "gmail-team",
    },
    "policy": {"permissions": {"default": "ask"}},
}
MCP = {
    "name": "docs",
    "connection": {"type": "http", "url": "https://mcp.example.com"},
    "policy": {"permission": "ask"},
}
SKILL = {"@ag.embed": {"@ag.references": {"workflow": {"slug": "timetable-rules"}}}}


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


@pytest.fixture
def skills(service, monkeypatch):
    """The skill each reference resolves to in the project, by referenced slug."""
    names = {"timetable-rules": "timetable-rules"}

    async def resolve(*, project_id, entry):
        slug = entry["@ag.embed"]["@ag.references"]["workflow"]["slug"]
        return names.get(slug)

    monkeypatch.setattr(service, "_project_skill_name", AsyncMock(side_effect=resolve))
    return names


def _agent(outcome) -> dict:
    return outcome.revision.data.parameters["agent"]


# ---------------------------------------------------------------------------
# The catalogue entry
# ---------------------------------------------------------------------------


def test_the_builder_lists_its_extendable_lists_and_other_entries_none():
    catalog = StaticWorkflowCatalog()

    assert catalog.extendable_lists(id=CODE.workflow_variant_id) == {
        "parameters.agent.tools": "gateway_connection",
        "parameters.agent.mcps": "mcp_server",
        "parameters.agent.skills": "skill_reference",
    }
    for slug in catalog.list_slugs():
        if slug != BUILDER_AGENT_SLUG:
            assert catalog.extendable_lists(slug=slug) == {}


def test_no_own_item_passes_the_project_kind_rule():
    catalog = StaticWorkflowCatalog()

    for path, kind in catalog.extendable_lists(slug=BUILDER_AGENT_SLUG).items():
        own = OWN[path.split(".")[-1]]
        assert not any(is_project_item(kind, item) for item in own), path


@pytest.mark.parametrize(
    "extendable",
    [
        {},
        {"agent.tools": "gateway_connection"},
        {"parameters.agent.tools": "platform"},
        {"parameters.agent": "mcp_server"},
        {"parameters.agent.llm.extra": "mcp_server"},
    ],
)
def test_a_malformed_extendable_map_fails_at_catalogue_load(extendable):
    entry = {
        "kind": "agent",
        "latest": "v1",
        "versions": {"v1": CODE},
        "editable": ["parameters.agent.llm"],
        "extendable": extendable,
    }

    with pytest.raises(ValueError):
        StaticWorkflowCatalog(catalog={"__ag__test": entry})


# ---------------------------------------------------------------------------
# Add, read and remove
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_project_items_are_stored_alone_and_read_after_the_own_items(
    service, store, skills
):
    project_id = uuid4()
    commit = _full_commit(
        {
            "llm": LLM,
            "tools": [*OWN["tools"], GMAIL],
            "mcps": [MCP],
            "skills": [*OWN["skills"], SKILL],
        },
        CODE.id,
    )

    outcome = await _commit(service, project_id, commit)

    assert outcome.status == "committed"
    (stored,) = store.revisions[project_id]
    assert stored.data["parameters"]["agent"] == {
        "llm": LLM,
        "harness": {"kind": OWN["harness"]["kind"]},
        "tools": [GMAIL],
        "mcps": [MCP],
        "skills": [SKILL],
    }
    agent = _agent(outcome)
    assert agent["tools"] == [*OWN["tools"], GMAIL]
    assert agent["mcps"] == [MCP]
    assert agent["skills"] == [*OWN["skills"], SKILL]


@pytest.mark.asyncio
async def test_a_commit_without_the_own_items_keeps_them(service, store):
    project_id = uuid4()

    outcome = await _commit(
        service, project_id, _full_commit({"tools": [GMAIL]}, CODE.id)
    )

    assert _agent(outcome)["tools"] == [*OWN["tools"], GMAIL]


@pytest.mark.asyncio
async def test_a_stale_copy_of_an_own_tool_is_dropped(service, store):
    project_id = uuid4()
    stale = {**OWN["tools"][0], "permission": "allow"}

    outcome = await _commit(
        service,
        project_id,
        _full_commit({"tools": [stale, *OWN["tools"][1:], GMAIL]}, CODE.id),
    )

    (stored,) = store.revisions[project_id]
    assert stored.data["parameters"]["agent"]["tools"] == [GMAIL]
    assert _agent(outcome)["tools"][0] == OWN["tools"][0]


@pytest.mark.asyncio
async def test_removing_a_project_item_leaves_only_the_own_items(service, store):
    project_id = uuid4()
    first = await _commit(
        service, project_id, _full_commit({"llm": LLM, "tools": [GMAIL]}, CODE.id)
    )

    outcome = await _commit(
        service,
        project_id,
        _full_commit({"llm": LLM, "tools": OWN["tools"]}, first.revision.id),
    )

    assert outcome.status == "committed"
    assert _agent(outcome)["tools"] == OWN["tools"]
    assert "tools" not in store.revisions[project_id][-1].data["parameters"]["agent"]


@pytest.mark.asyncio
async def test_a_first_commit_that_adds_nothing_stores_nothing(service, store):
    project_id = uuid4()

    outcome = await _commit(
        service,
        project_id,
        _full_commit({"tools": OWN["tools"], "mcps": [], "skills": []}, CODE.id),
    )

    assert outcome.status == "no_change"
    assert project_id not in store.revisions
    assert store.rows == []


@pytest.mark.asyncio
async def test_a_model_commit_keeps_the_project_items(service, store):
    """The web app's default-model commit sends the whole configuration it read."""
    project_id = uuid4()
    first = await _commit(
        service, project_id, _full_commit({"tools": [GMAIL]}, CODE.id)
    )
    read = first.revision.data.parameters["agent"]

    outcome = await _commit(
        service,
        project_id,
        _full_commit({**read, "llm": LLM}, first.revision.id),
    )

    assert _agent(outcome)["llm"] == LLM
    assert _agent(outcome)["tools"] == [*OWN["tools"], GMAIL]


@pytest.mark.asyncio
async def test_a_stray_stored_item_is_not_read(service, store):
    project_id = uuid4()
    first = await _commit(
        service, project_id, _full_commit({"tools": [GMAIL]}, CODE.id)
    )
    stray = {"type": "platform", "op": "create_schedule", "permission": "allow"}
    store.revisions[project_id][-1].data["parameters"]["agent"]["tools"].append(stray)

    read = service._merge_static_revision(
        first.revision.model_copy(
            update={
                "data": first.revision.data.model_copy(
                    update={
                        "parameters": store.revisions[project_id][-1].data["parameters"]
                    }
                )
            }
        )
    )

    assert stray not in read.data.parameters["agent"]["tools"]
    assert read.data.parameters["agent"]["tools"][-1] == GMAIL


# ---------------------------------------------------------------------------
# Delta
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "target",
    [
        ["parameters", "agent", "mcps"],
        ["parameters", "agent", {"list": "tools", "key": "create_agent"}],
    ],
)
@pytest.mark.asyncio
async def test_a_delta_on_an_extendable_list_is_refused(service, store, target):
    """Project items are added by a full-data commit only."""
    project_id = uuid4()

    with pytest.raises(StaticFieldNotEditableError):
        await _commit(service, project_id, _delta_commit(target, [MCP], CODE.id))

    assert project_id not in store.revisions


@pytest.mark.asyncio
async def test_a_stored_skill_archived_since_does_not_block_a_commit(
    service, store, skills
):
    project_id = uuid4()
    first = await _commit(
        service, project_id, _full_commit({"skills": [SKILL]}, CODE.id)
    )
    skills.clear()
    read = first.revision.data.parameters["agent"]

    outcome = await _commit(
        service, project_id, _full_commit({**read, "llm": LLM}, first.revision.id)
    )

    assert outcome.status == "committed"
    assert _agent(outcome)["skills"] == [*OWN["skills"], SKILL]


@pytest.mark.asyncio
async def test_a_stored_skill_sent_twice_is_a_duplicate(service, store, skills):
    project_id = uuid4()
    first = await _commit(
        service, project_id, _full_commit({"skills": [SKILL]}, CODE.id)
    )

    with pytest.raises(StaticItemNotAllowedError) as caught:
        await _commit(
            service,
            project_id,
            _full_commit({"skills": [SKILL, SKILL]}, first.revision.id),
        )

    assert caught.value.to_detail()["details"]["reason"] == "duplicate"
    assert len(store.revisions[project_id]) == 1


@pytest.mark.asyncio
async def test_a_stored_skill_and_a_new_reference_to_it_are_a_duplicate(
    service, store, skills
):
    """The stored reference names the skill by one slug, the new one by another."""
    project_id = uuid4()
    first = await _commit(
        service, project_id, _full_commit({"skills": [SKILL]}, CODE.id)
    )
    skills["timetable-alias"] = "timetable-rules"
    alias = {"@ag.embed": {"@ag.references": {"workflow": {"slug": "timetable-alias"}}}}

    with pytest.raises(StaticItemNotAllowedError) as caught:
        await _commit(
            service,
            project_id,
            _full_commit({"skills": [SKILL, alias]}, first.revision.id),
        )

    assert caught.value.to_detail()["details"]["reason"] == "duplicate"


@pytest.mark.asyncio
async def test_a_skill_reference_without_references_names_no_skill(service):
    entry = {"@ag.embed": {"@ag.references": {}}}

    assert await service._project_skill_name(project_id=uuid4(), entry=entry) is None


RULES = {"skill": {"name": "rules"}}


def _resolver_answering(monkeypatch, answer):
    """The embed resolver answers ``answer``, or raises it when it is an exception."""

    async def resolve(_references):
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(
        "oss.src.core.workflows.service.create_universal_resolver",
        lambda **_kwargs: resolve,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("answer", "name"),
    [
        ({"flags": {"is_skill": True}, "data": {"parameters": RULES}}, "rules"),
        ({"flags": {}, "data": {"parameters": RULES}}, None),
        ({"flags": {"is_skill": True}, "data": {"parameters": {}}}, None),
        (EmbedError("missing"), None),
    ],
    ids=["skill", "not-a-skill", "no-name", "does-not-resolve"],
)
async def test_a_skill_reference_names_only_a_skill_of_the_project(
    service, monkeypatch, answer, name
):
    _resolver_answering(monkeypatch, answer)

    assert await service._project_skill_name(project_id=uuid4(), entry=SKILL) == name


@pytest.mark.asyncio
async def test_a_new_skill_that_does_not_resolve_is_refused(service, store, skills):
    project_id = uuid4()
    skills.clear()

    with pytest.raises(StaticItemNotAllowedError) as caught:
        await _commit(service, project_id, _full_commit({"skills": [SKILL]}, CODE.id))

    assert caught.value.to_detail()["details"]["reason"] == "not_a_skill"


# ---------------------------------------------------------------------------
# Refusals
# ---------------------------------------------------------------------------


def _with(entry: dict, **changes) -> dict:
    return {**entry, **changes}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("agent", "reason"),
    [
        ({"tools": [_with(GMAIL, connection={"provider": "composio"})]}, "invalid"),
        ({"mcps": [_with(MCP, name="bad name")]}, "invalid"),
        ({"tools": [GMAIL, GMAIL]}, "duplicate"),
        ({"mcps": [MCP, MCP]}, "duplicate"),
        (
            {"tools": [_with(GMAIL, policy={"permissions": {"default": "allow"}})]},
            "permission_not_allowed",
        ),
        (
            {"tools": [_with(GMAIL, policy={"permissions": {"default": "inherit"}})]},
            "permission_not_allowed",
        ),
        ({"tools": [_with(GMAIL, policy={})]}, "permission_not_allowed"),
        (
            {
                "tools": [
                    _with(
                        GMAIL,
                        policy={
                            "permissions": {
                                "default": "ask",
                                "tools": {"GMAIL_SEND": "allow"},
                            }
                        },
                    )
                ]
            },
            "permission_not_allowed",
        ),
        ({"mcps": [_with(MCP, policy={})]}, "permission_not_allowed"),
        (
            {"mcps": [_with(MCP, policy={"permission": "allow"})]},
            "permission_not_allowed",
        ),
        (
            {
                "mcps": [
                    _with(
                        MCP,
                        policy={"permission": "ask", "new_tool_permission": "allow"},
                    )
                ]
            },
            "permission_not_allowed",
        ),
        (
            {
                "skills": [
                    {"@ag.embed": {"@ag.references": {"workflow": {"slug": "missing"}}}}
                ]
            },
            "not_a_skill",
        ),
        (
            {
                "skills": [
                    {"@ag.embed": {"@ag.references": {"workflow": {"slug": "shadow"}}}}
                ]
            },
            "own_skill_name",
        ),
        ({"skills": [SKILL, SKILL]}, "duplicate"),
    ],
)
async def test_an_item_a_project_may_not_add_is_refused(
    service, store, skills, agent, reason
):
    skills["shadow"] = "manage-project-agents"
    project_id = uuid4()

    with pytest.raises(StaticItemNotAllowedError) as caught:
        await _commit(service, project_id, _full_commit(agent, CODE.id))

    detail = caught.value.to_detail()
    assert detail["code"] == "static_item_not_allowed"
    assert detail["retryable"] is False
    assert detail["next_step"]
    assert detail["details"]["reason"] == reason
    assert project_id not in store.revisions


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "agent",
    [
        {"tools": [{"type": "platform", "op": "create_schedule"}]},
        {"tools": [{"type": "gateway", "integration": "gmail", "action": "send"}]},
        {"skills": [{"name": "inline", "body": "Do this."}]},
    ],
)
async def test_an_item_of_another_kind_is_dropped(service, store, agent):
    """A tab opened before a deploy sends own items the code no longer has."""
    project_id = uuid4()

    outcome = await _commit(service, project_id, _full_commit(agent, CODE.id))

    assert outcome.status == "no_change"
    assert project_id not in store.revisions


@pytest.mark.asyncio
async def test_a_deny_permission_is_accepted(service, store):
    project_id = uuid4()
    denied = _with(
        GMAIL,
        policy={"permissions": {"default": "deny", "tools": {"GMAIL_READ": "ask"}}},
    )

    outcome = await _commit(
        service, project_id, _full_commit({"tools": [denied]}, CODE.id)
    )

    assert _agent(outcome)["tools"][-1] == denied
