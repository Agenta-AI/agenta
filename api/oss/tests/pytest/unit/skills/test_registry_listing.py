"""Registry listing: DB skills + the static built-ins block (WP-A2, Option C)."""

from uuid import uuid4

import pytest

from oss.src.core.sharing.dtos import AgentReadScope
from oss.src.core.skills.dtos import SkillRegistryQuery
from oss.src.core.skills.service import SkillsService, _skill_payload
from oss.src.core.workflows.dtos import (
    Workflow,
    WorkflowRevision,
    WorkflowRevisionData,
)
from oss.src.core.workflows.static_catalog import StaticWorkflowCatalog


def _head_revision(*, name: str, description: str, files: int) -> WorkflowRevision:
    return WorkflowRevision(
        id=uuid4(),
        workflow_id=uuid4(),
        workflow_variant_id=uuid4(),
        slug=name,
        version="3",
        message=f"update {name}",
        data=WorkflowRevisionData(
            uri="agenta:builtin:skill:v0",
            parameters={
                "skill": {
                    "name": name,
                    "description": description,
                    "body": "body",
                    "files": [
                        {"path": f"f{i}.md", "content": "x"} for i in range(files)
                    ],
                }
            },
        ),
    )


class _StubWorkflowsService:
    def __init__(self, *, revisions, workflows_by_id):
        self.static_catalog = StaticWorkflowCatalog()
        self._revisions = revisions
        self._workflows_by_id = workflows_by_id
        self.head_query_kwargs = None
        self.head_query_calls = []

    async def query_workflow_head_revisions(self, **kwargs):
        self.head_query_kwargs = kwargs
        self.head_query_calls.append(kwargs)
        return self._revisions

    async def fetch_workflow(self, *, project_id, workflow_ref, include_archived=None):
        return self._workflows_by_id.get(workflow_ref.id)

    async def query_workflows(
        self, *, project_id, workflow_refs=None, include_archived=None, **_
    ):
        ids = {ref.id for ref in (workflow_refs or [])}
        return [w for wid, w in self._workflows_by_id.items() if wid in ids]


@pytest.mark.asyncio
async def test_registry_lists_db_skills_with_artifact_identity():
    revision = _head_revision(name="pdf-tools", description="fills PDFs", files=2)
    workflow = Workflow(
        id=revision.workflow_id,
        slug="pdf-tools",
        name="pdf-tools",
        description="Extract, split and fill PDF forms.",
    )
    revision.artifact_id = workflow.id

    service = SkillsService(
        workflows_service=_StubWorkflowsService(
            revisions=[revision],
            workflows_by_id={workflow.id: workflow},
        )
    )

    registry = await service.list_registry_skills(
        project_id=uuid4(),
        read_scope=AgentReadScope(owner_user_id=None),
        query=SkillRegistryQuery(search="pdf"),
    )

    assert len(registry.skills) == 1
    item = registry.skills[0]
    # artifact identity is authoritative for display
    assert item.name == "pdf-tools"
    assert item.description == "Extract, split and fill PDF forms."
    assert item.version == "3"
    assert item.files_count == 2
    assert item.id == revision.id  # pagination cursor rides the head revision
    assert item.is_static is False

    # the search term reaches the SQL-side artifact filter
    stub = service.workflows_service
    # The list makes two head queries (skills, then agent usage counts); the
    # SKILLS call carries the search + the is_skill flag.
    skills_call = next(
        c for c in stub.head_query_calls if c["workflow_revision_query"].flags.is_skill
    )
    assert skills_call["artifact_search"] == "pdf"


@pytest.mark.asyncio
async def test_registry_builtin_block_holds_only_skill_entries():
    service = SkillsService(
        workflows_service=_StubWorkflowsService(revisions=[], workflows_by_id={})
    )

    registry = await service.list_registry_skills(
        project_id=uuid4(), read_scope=AgentReadScope(owner_user_id=None)
    )

    slugs = {item.workflow_slug for item in registry.builtin}
    # the two skill entries, and none of the tool / agent-config statics
    assert slugs == {
        "__ag__getting_started_with_agenta",
        "__ag__build_an_agent",
        "__ag__agenta_apps",
        "__ag__create_template",
    }
    assert all(item.is_static for item in registry.builtin)
    assert all(item.skill_description for item in registry.builtin)


def test_skill_payload_tolerates_non_skill_data():
    assert _skill_payload(None) == {}
    revision = WorkflowRevision(
        id=uuid4(),
        workflow_id=uuid4(),
        workflow_variant_id=uuid4(),
        slug="not-a-skill",
        data=WorkflowRevisionData(parameters={"agent": {}}),
    )
    assert _skill_payload(revision) == {}


def _agent_head(*, slug: str, skills: list) -> WorkflowRevision:
    revision = WorkflowRevision(
        id=uuid4(),
        workflow_id=uuid4(),
        workflow_variant_id=uuid4(),
        slug=slug,
        data=WorkflowRevisionData(parameters={"agent": {"skills": skills}}),
    )
    revision.artifact_id = revision.workflow_id
    revision.artifact_slug = slug
    return revision


def _embed(references: dict, name: str = "pdf-tools") -> dict:
    return {
        "name": name,
        "@ag.embed": {
            "@ag.references": references,
            "@ag.selector": {"path": "parameters.skill"},
        },
    }


@pytest.mark.asyncio
async def test_skill_usage_classifies_latest_and_pinned():
    from oss.src.core.skills.dtos import SkillUsageQuery

    follower = _agent_head(
        slug="agent-x",
        skills=[_embed({"workflow": {"slug": "pdf-tools"}})],
    )
    pinner = _agent_head(
        slug="docs-writer",
        skills=[_embed({"workflow_revision": {"slug": "pdf-tools", "version": "2"}})],
    )
    bystander = _agent_head(
        slug="unrelated",
        skills=[_embed({"workflow": {"slug": "brand-voice"}}, name="brand-voice")],
    )
    inline_only = _agent_head(slug="inline", skills=[{"name": "inline-skill"}])

    workflows_by_id = {
        head.artifact_id: Workflow(
            id=head.artifact_id, slug=head.artifact_slug, name=head.artifact_slug
        )
        for head in (follower, pinner, bystander, inline_only)
    }

    service = SkillsService(
        workflows_service=_StubWorkflowsService(
            revisions=[follower, pinner, bystander, inline_only],
            workflows_by_id=workflows_by_id,
        )
    )

    usage = await service.get_skill_usage(
        project_id=uuid4(),
        read_scope=AgentReadScope(owner_user_id=None),
        query=SkillUsageQuery(workflow_slug="pdf-tools"),
    )

    by_slug = {item.agent_slug: item for item in usage}
    assert set(by_slug) == {"agent-x", "docs-writer"}
    assert by_slug["agent-x"].mode == "latest"
    assert by_slug["docs-writer"].mode == "pinned"
    assert by_slug["docs-writer"].pinned_version == "2"
    assert by_slug["agent-x"].agent_name == "agent-x"

    # the head query asked for agents, not skills
    stub = service.workflows_service
    assert stub.head_query_kwargs["workflow_revision_query"].flags.is_agent is True


class _ScopedStubWorkflowsService(_StubWorkflowsService):
    """Mirrors the DAO's agent read filter: a private agent is hidden unless the
    scope's owner is the agent's owner."""

    def __init__(self, *, private_owners, **kwargs):
        super().__init__(**kwargs)
        self._private_owners = private_owners  # artifact_id -> owner user id

    async def query_workflow_head_revisions(self, *, read_scope, **kwargs):
        heads = await super().query_workflow_head_revisions(
            read_scope=read_scope, **kwargs
        )
        return [
            h
            for h in heads
            if self._private_owners.get(h.artifact_id)
            in (None, read_scope.owner_user_id)
        ]


@pytest.mark.asyncio
async def test_skill_usage_counts_the_viewers_private_agent_but_not_others():
    from oss.src.core.skills.dtos import SkillUsageQuery

    me, someone_else = uuid4(), uuid4()
    skill_id = uuid4()
    skills = [_embed({"workflow": {"slug": "pdf-tools", "id": str(skill_id)}})]
    mine = _agent_head(slug="my-agent", skills=skills)
    theirs = _agent_head(slug="their-agent", skills=skills)
    skill = Workflow(id=skill_id, slug="pdf-tools", name="pdf-tools")
    skill_head = _head_revision(name="pdf-tools", description="d", files=0)
    skill_head.artifact_id = skill_id
    skill_head.artifact_slug = "pdf-tools"

    class _Stub(_ScopedStubWorkflowsService):
        async def query_workflow_head_revisions(self, **kwargs):
            flags = kwargs["workflow_revision_query"].flags
            self._revisions = [skill_head] if flags.is_skill else [mine, theirs]
            return await super().query_workflow_head_revisions(**kwargs)

    service = SkillsService(
        workflows_service=_Stub(
            revisions=[],
            workflows_by_id={
                skill_id: skill,
                mine.artifact_id: Workflow(
                    id=mine.artifact_id, slug="my-agent", name="my-agent"
                ),
            },
            # Agents are private to their creator by default.
            private_owners={mine.artifact_id: me, theirs.artifact_id: someone_else},
        )
    )
    scope = AgentReadScope(owner_user_id=me)

    usage = await service.get_skill_usage(
        project_id=uuid4(),
        read_scope=scope,
        query=SkillUsageQuery(workflow_id=skill_id),
    )
    assert [u.agent_slug for u in usage] == ["my-agent"]

    registry = await service.list_registry_skills(project_id=uuid4(), read_scope=scope)
    assert registry.skills[0].used_by_count == 1
