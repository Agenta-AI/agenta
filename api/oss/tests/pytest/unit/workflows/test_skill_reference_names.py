"""A commit names each `@ag.embed` skill reference that has no `name`.

The app labels a skill reference by its sibling `name` and shows the registry slug
(`write-docs-67490baf`) without it. The builder wrote references without one. Pins:

- an unnamed reference gets the skill's name and description;
- a reference that has a name, or does not resolve to a skill, is kept as sent;
- a description the caller sent is kept;
- a configuration with nothing to name is returned as is, without a lookup.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from oss.src.core.embeds.exceptions import EmbedError
from oss.src.core.workflows.service import WorkflowsService

REF = {
    "@ag.embed": {
        "@ag.references": {"workflow": {"slug": "write-docs-67490baf"}},
        "@ag.selector": {"path": "parameters.skill"},
    }
}
SKILL = {
    "flags": {"is_skill": True},
    "data": {
        "parameters": {
            "skill": {"name": "write-docs", "description": "How to write docs."}
        }
    },
}


@pytest.fixture
def service() -> WorkflowsService:
    return WorkflowsService(workflows_dao=MagicMock())


def _resolver_answering(monkeypatch, answer) -> AsyncMock:
    resolve = AsyncMock(
        side_effect=answer if isinstance(answer, Exception) else None,
        return_value=answer,
    )
    monkeypatch.setattr(
        "oss.src.core.workflows.service.create_universal_resolver",
        lambda **_kwargs: resolve,
    )
    return resolve


def _data(*skills) -> dict:
    return {"parameters": {"agent": {"skills": list(skills)}}}


async def _fill(service, data) -> list:
    filled = await service.fill_skill_reference_names(project_id=uuid4(), data=data)
    return filled["parameters"]["agent"]["skills"]


@pytest.mark.asyncio
async def test_an_unnamed_reference_gets_the_skill_name_and_description(
    service, monkeypatch
):
    _resolver_answering(monkeypatch, SKILL)

    assert await _fill(service, _data(REF)) == [
        {**REF, "name": "write-docs", "description": "How to write docs."}
    ]


@pytest.mark.asyncio
async def test_the_caller_description_is_kept(service, monkeypatch):
    _resolver_answering(monkeypatch, SKILL)

    [entry] = await _fill(service, _data({**REF, "description": "Mine."}))

    assert entry["name"] == "write-docs"
    assert entry["description"] == "Mine."


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "answer",
    [
        {"flags": {}, "data": SKILL["data"]},
        {"flags": {"is_skill": True}, "data": {"parameters": {}}},
        EmbedError("missing"),
    ],
    ids=["not-a-skill", "no-skill-payload", "does-not-resolve"],
)
async def test_a_reference_that_names_no_skill_is_kept_as_sent(
    service, monkeypatch, answer
):
    _resolver_answering(monkeypatch, answer)

    assert await _fill(service, _data(REF)) == [REF]


@pytest.mark.asyncio
async def test_named_references_and_inline_skills_need_no_lookup(service, monkeypatch):
    resolve = _resolver_answering(monkeypatch, SKILL)
    named = {**REF, "name": "docs"}
    inline = {"name": "inline", "description": "d", "body": "b"}
    data = _data(named, inline)

    assert (
        await service.fill_skill_reference_names(project_id=uuid4(), data=data) is data
    )
    resolve.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("visible", [True, False], ids=["visible", "hidden"])
async def test_a_skill_the_committer_may_not_read_names_nothing(
    service, monkeypatch, visible
):
    def resolver(*, entity_visible, **_kwargs):
        async def resolve(_references):
            if not await entity_visible(SimpleNamespace(workflow_id=uuid4())):
                raise EmbedError("not found")
            return SKILL

        return resolve

    monkeypatch.setattr(
        "oss.src.core.workflows.service.create_universal_resolver", resolver
    )
    monkeypatch.setattr(
        "oss.src.core.workflows.service.embedded_agent_visible",
        AsyncMock(return_value=visible),
    )

    [entry] = await _fill(service, _data(REF))

    assert entry.get("name") == ("write-docs" if visible else None)
