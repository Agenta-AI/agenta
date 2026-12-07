"""Fakes shared by the agent export tests: one project with one agent, its skills,
connections, MCP servers, automations and home drive, read through a real
`MountsService` over the in-memory store."""

from copy import deepcopy
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any, Optional
from uuid import UUID, uuid4

from oss.src.core.access.dtos import ResourceKind
from oss.src.core.agent_templates.exporter import AgentTemplateExporter
from oss.src.core.mounts.dtos import Mount, MountCreate
from oss.src.core.mounts.service import MountsService, mint_agent_id
from oss.src.core.sharing.dtos import OWNERLESS_PROJECT_POLICY
from oss.src.core.workflows.dtos import WorkflowArtifactFlags, WorkflowRevisionFlags

from unit.mounts.test_agent_drives import InMemoryMountsDAO
from unit.test_mounts_file_ops import _BUCKET, FakeMountStorage

USER_ID = UUID("00000000-0000-0000-0000-0000000000b1")
# The artifact id of the embedded `brand-voice` skill workflow.
BRAND_VOICE_SKILL_ID = UUID("00000000-0000-0000-0000-0000000000c1")

INSTRUCTIONS = (
    "# SEO assistant\n"
    "Ask alice@example.com in Slack channel C01234ABCDE before you publish.\n"
    # Built at run time so secret scanners never see a key-shaped literal in the source.
    "Use the key " + "sk-" + "proj-" + "AbCdEfGh" * 3 + " for drafts.\n"
)

INLINE_SKILL = {
    "name": "article-brief",
    "description": "Use when asked to plan an SEO article.",
    "body": "# Article brief\n\nWrite the target query and an outline.",
    "files": [{"path": "references/outline.md", "content": "1. Intro\n2. Body\n"}],
}

EMBEDDED_SKILL = {
    "name": "brand-voice",
    "description": "Use to match the brand voice.",
    "body": "Write short sentences.",
}


def skill_embed(slug: str, name: str) -> dict:
    return {
        "@ag.embed": {
            "@ag.references": {"workflow": {"slug": slug}},
            "@ag.selector": {"path": "parameters.skill"},
        },
        "name": name,
    }


def agent_config() -> dict:
    return {
        "instructions": {"agents_md": INSTRUCTIONS},
        "llm": {"model": "openai/gpt-5"},
        "skills": [
            INLINE_SKILL,
            skill_embed("brand-voice", "brand-voice"),
            skill_embed("__ag__build_an_agent", "build-an-agent"),
        ],
        "tools": [
            {
                "type": "gateway_connection",
                "connection": {
                    "provider": "composio",
                    "integration": "github",
                    "slug": "github-acme",
                },
                "policy": {"permissions": {"default": "allow", "tools": {"X": "ask"}}},
            },
            {"type": "code", "name": "calculator", "code": "print(1)"},
        ],
        "mcps": [
            {
                "name": "docs-mcp",
                "connection": {"type": "http", "url": "https://docs.example.com/mcp"},
                "policy": {"permission": "ask"},
            },
            {
                "name": "firecrawl",
                "connection": {
                    "type": "gateway",
                    "namespace": "custom",
                    "slug": "firecrawl",
                },
            },
        ],
    }


class FakeAccess:
    """Allows everything except the project actions and resources it is told to deny."""

    def __init__(self, *, denied_actions=(), denied_resources=()) -> None:
        self.denied_actions = set(denied_actions)
        # (kind, id) or (kind, id, action)
        self.denied_resources = set(denied_resources)

    async def allows(self, *, action, resource=None) -> bool:
        if resource is None:
            return action not in self.denied_actions
        kind = resource.kind.value
        return (kind, resource.id) not in self.denied_resources and (
            kind,
            resource.id,
            action,
        ) not in self.denied_resources

    def deny(self, kind: ResourceKind, resource_id: Any, action=None) -> "FakeAccess":
        key = (kind.value, str(resource_id))
        self.denied_resources.add(key if action is None else (*key, action))
        return self


class FakeWorkflows:
    def __init__(self) -> None:
        self.workflows: dict[UUID, SimpleNamespace] = {}
        self.revisions: dict[UUID, SimpleNamespace] = {}
        self.skills: dict[str, SimpleNamespace] = {}
        self.hidden: set[UUID] = set()

    async def fetch_workflow(self, *, project_id, workflow_ref, include_archived=True):
        for workflow in self.workflows.values():
            if workflow.project_id != project_id:
                continue
            if (workflow_ref.id and workflow.id == workflow_ref.id) or (
                workflow_ref.slug and workflow.slug == workflow_ref.slug
            ):
                return workflow
        return None

    async def fetch_workflow_revision(
        self,
        *,
        project_id,
        workflow_ref=None,
        workflow_variant_ref=None,
        workflow_revision_ref=None,
        include_archived=True,
    ):
        if workflow_ref is not None and workflow_ref.slug in self.skills:
            return self.skills[workflow_ref.slug]
        if workflow_ref is not None and workflow_ref.id in self.revisions:
            workflow = self.workflows[workflow_ref.id]
            if workflow.project_id == project_id:
                return self.revisions[workflow_ref.id]
        return None

    async def query_workflows(
        self, *, project_id, read_scope, workflow_refs, include_archived=True
    ):
        return [
            self.workflows[ref.id]
            for ref in workflow_refs
            if ref.id in self.workflows
            and ref.id not in self.hidden
            and self.workflows[ref.id].project_id == project_id
        ]


class FakeTriggers:
    def __init__(self) -> None:
        self.schedules: list[SimpleNamespace] = []
        self.subscriptions: list[SimpleNamespace] = []

    async def query_schedules(self, *, project_id, schedule=None, windowing=None):
        return list(self.schedules)

    async def query_subscriptions(
        self, *, project_id, subscription=None, windowing=None
    ):
        return list(self.subscriptions)


class FakeMCP:
    def __init__(self) -> None:
        self.endpoints: list[SimpleNamespace] = []

    async def query_endpoints(self, *, project_id, endpoint=None, windowing=None):
        return list(self.endpoints)


class FakeConnections:
    def __init__(self) -> None:
        self.connections: list[SimpleNamespace] = []

    async def query_connections(self, *, project_id, is_active=True, **_):
        return list(self.connections)


def schedule(
    *, artifact_id, name, cron, inputs_fields=None, **flags
) -> SimpleNamespace:
    return SimpleNamespace(
        id=uuid4(),
        name=name,
        artifact_id=artifact_id,
        flags=SimpleNamespace(is_hidden=flags.get("is_hidden", False)),
        data=SimpleNamespace(
            schedule=cron,
            run_at=None,
            session_id=None,
            inputs_fields=inputs_fields,
        ),
    )


def subscription(*, artifact_id, name, connection_id, event_key) -> SimpleNamespace:
    return SimpleNamespace(
        id=uuid4(),
        name=name,
        artifact_id=artifact_id,
        connection_id=connection_id,
        data=SimpleNamespace(
            event_key=event_key,
            trigger_config={"repo": "docs"},
            inputs_fields=None,
        ),
    )


@dataclass
class ExportWorld:
    project_id: UUID
    agent_id: UUID
    workflows: FakeWorkflows
    triggers: FakeTriggers
    mcp: FakeMCP
    connections: FakeConnections
    dao: InMemoryMountsDAO
    store: FakeMountStorage
    mounts: MountsService
    drive: Mount
    exporter: AgentTemplateExporter
    suffixes: list[str] = field(default_factory=list)

    def put(self, path: str, body: bytes, *, mount: Optional[Mount] = None) -> None:
        key = self.mounts._storage_key(mount=mount or self.drive, path=path)
        self.store._store.setdefault(_BUCKET, {})[key] = body

    def files(self, mount: Mount, prefix: str = "") -> dict[str, bytes]:
        base = self.mounts._storage_key(mount=mount)
        return {
            key[len(base) :]: body
            for key, body in self.store._store.get(_BUCKET, {}).items()
            if key.startswith(base) and key[len(base) :].startswith(prefix)
        }

    def set_agent(self, agent: dict) -> None:
        self.workflows.revisions[self.agent_id].data.parameters["agent"] = agent

    async def session_mount(self, session_id: str = "session-1") -> Mount:
        return await self.mounts.get_or_create_session_mount(
            project_id=self.project_id, user_id=USER_ID, session_id=session_id
        )


async def build_world(*, agent: Optional[dict] = None) -> ExportWorld:
    project_id = uuid4()
    agent_id = uuid4()
    workflows = FakeWorkflows()
    workflows.workflows[agent_id] = SimpleNamespace(
        id=agent_id,
        project_id=project_id,
        slug="seo-assistant",
        name="SEO assistant",
        description="Plans and reviews SEO articles.",
        deleted_at=None,
        # The real models: `fetch_workflow` returns artifact flags, which have no
        # `is_static`; only revision flags carry it.
        flags=WorkflowArtifactFlags(),
    )
    workflows.revisions[agent_id] = SimpleNamespace(
        workflow_id=agent_id,
        flags=WorkflowRevisionFlags(is_agent=True),
        data=SimpleNamespace(parameters={"agent": deepcopy(agent or agent_config())}),
    )
    workflows.skills["brand-voice"] = SimpleNamespace(
        workflow_id=BRAND_VOICE_SKILL_ID,
        workflow_slug="brand-voice",
        flags=WorkflowRevisionFlags(),
        data=SimpleNamespace(parameters={"skill": EMBEDDED_SKILL}),
    )
    workflows.skills["__ag__build_an_agent"] = SimpleNamespace(
        workflow_id=uuid4(),
        workflow_slug="__ag__build_an_agent",
        flags=WorkflowRevisionFlags(is_static=True),
        data=SimpleNamespace(parameters={"skill": EMBEDDED_SKILL}),
    )

    connections = FakeConnections()
    github = SimpleNamespace(id=uuid4(), integration_key="github")
    slack = SimpleNamespace(id=uuid4(), integration_key="slack")
    connections.connections = [github, slack]

    triggers = FakeTriggers()
    triggers.schedules = [
        schedule(
            artifact_id=agent_id,
            name="Weekly plan",
            cron="0 8 * * 1",
            inputs_fields={"messages": [{"role": "user", "content": "Plan the week."}]},
        ),
        schedule(artifact_id=uuid4(), name="Other agent", cron="0 9 * * *"),
        schedule(artifact_id=agent_id, name="Hidden", cron="* * * * *", is_hidden=True),
    ]
    triggers.subscriptions = [
        subscription(
            artifact_id=agent_id,
            name="New issue",
            connection_id=github.id,
            event_key="GITHUB_ISSUE_ADDED_EVENT",
        ),
        subscription(
            artifact_id=agent_id,
            name="New message",
            connection_id=slack.id,
            event_key="SLACK_RECEIVE_MESSAGE",
        ),
    ]

    mcp = FakeMCP()
    mcp.endpoints = [
        SimpleNamespace(
            slug="firecrawl",
            data=SimpleNamespace(
                route=SimpleNamespace(
                    base_url="https://mcp.firecrawl.dev/{secret}/v2/mcp",
                    credential_binding=SimpleNamespace(kind="url"),
                )
            ),
        )
    ]

    dao = InMemoryMountsDAO()
    store = FakeMountStorage()
    mounts = MountsService(mounts_dao=dao, mounts_store=store, bucket=_BUCKET)
    drive = await dao.create_mount(
        project_id=project_id,
        user_id=USER_ID,
        mount_create=MountCreate(
            slug="seo-assistant-files",
            name="SEO assistant",
            agent_id=mint_agent_id(artifact_id=str(agent_id)),
        ),
        visibility=OWNERLESS_PROJECT_POLICY,
    )
    world = ExportWorld(
        project_id=project_id,
        agent_id=agent_id,
        workflows=workflows,
        triggers=triggers,
        mcp=mcp,
        connections=connections,
        dao=dao,
        store=store,
        mounts=mounts,
        drive=drive,
        exporter=None,  # type: ignore[arg-type]
    )
    world.exporter = AgentTemplateExporter(
        workflows_service=workflows,
        triggers_service=triggers,
        mcp_service=mcp,
        connections_service=connections,
        mounts_service=mounts,
        suffix_factory=lambda: (
            world.suffixes.pop(0) if world.suffixes else uuid4().hex[:8]
        ),
    )
    return world
