"""`list_agents`, `read_agent_config`, `create_agent` and `edit_agent_config`.

An agent lists, reads, creates and edits the OTHER agents in its project. These cells hold
the four properties that make that safe:

- the project comes from the credential and the caller from run context, so nothing the
  model sends can reach another project, retarget itself, or forge the attribution;
- an edit takes the same commit path as `commit_revision`: the same scope, the same
  stale-base check, the same derived message, plus the attribution;
- a create starts from the same template "New agent" uses and applies its operations before
  anything is written, so a failed operation creates nothing;
- every refusal is the canonical envelope with a next step that names the right tool.

The service is real and its storage is mocked, so the scope, the conflict check and the
message come from the production code path rather than from a stub.
"""

from datetime import datetime, timezone
from unittest.mock import AsyncMock
from uuid import UUID, uuid4, uuid5

import pytest

from agenta.sdk.agents.platform.op_catalog import PLATFORM_OPS
from oss.src.core.access.permissions.types import Permission
from oss.src.core.tools import platform_handlers
from oss.src.core.sharing.dtos import AccessPolicy, AgentReadScope, Visibility
from oss.src.core.tools.platform_handlers import (
    CREATE_AGENT_CALL_REF,
    EDIT_AGENT_CONFIG_CALL_REF,
    LIST_AGENTS_CALL_REF,
    PLATFORM_TOOL_HANDLERS,
    PREVIEW_AGENT_CHANGE_CALL_REF,
    READ_AGENT_CONFIG_CALL_REF,
    RUNNER_ONLY_CALL_REFS,
    PlatformToolHandlerRefused,
    handle_commit_revision,
    handle_create_agent,
    handle_edit_agent_config,
    handle_list_agents,
    handle_preview_agent_change,
    handle_read_agent_config,
    dispatch_platform_tool_handler,
    required_elevated_permission,
)
from oss.src.core.shared.exceptions import EntityCreationConflict
from oss.src.core.workflows.dtos import (
    SimpleWorkflow,
    SimpleWorkflowCreateResult,
    Workflow,
    WorkflowRevision,
    WorkflowRevisionData,
    WorkflowRevisionFlags,
    WorkflowVariant,
)
from oss.src.core.workflows.new_agent import new_agent_revision_data
from oss.src.core.workflows.service import SimpleWorkflowsService, WorkflowsService
from oss.src.utils.env import env


# Fixed, so parametrized test ids are the same in every pytest-xdist worker.
PROJECT = UUID("00000000-0000-4000-8000-000000000001")
USER = UUID("00000000-0000-4000-8000-000000000002")
CALLER = UUID("00000000-0000-4000-8000-000000000003")
TARGET = UUID("00000000-0000-4000-8000-000000000004")
TARGET_VARIANT = UUID("00000000-0000-4000-8000-000000000005")
HEAD = UUID("00000000-0000-4000-8000-000000000006")
STATIC_ID = "00000000-0000-4000-8000-000000000007"
OTHER = UUID("00000000-0000-4000-8000-000000000008")
ORGANIZATION = UUID("00000000-0000-4000-8000-000000000009")
SESSION = "01a1-session"
INSTRUCTIONS = ["parameters", "agent", "instructions", "agents_md"]


def _workflow(id_, name, slug, *, archived=False):
    return Workflow(
        id=id_,
        name=name,
        slug=slug,
        description=f"{name} description",
        deleted_at=datetime.now(timezone.utc) if archived else None,
    )


def _head(*, is_agent=True, is_static=False, workflow_id=TARGET, archived=False):
    return WorkflowRevision(
        id=HEAD,
        workflow_id=workflow_id,
        workflow_variant_id=TARGET_VARIANT,
        version="3",
        created_at=datetime(2026, 10, 6, tzinfo=timezone.utc),
        deleted_at=datetime.now(timezone.utc) if archived else None,
        flags=WorkflowRevisionFlags(is_agent=is_agent, is_static=is_static),
        data=WorkflowRevisionData(
            uri="agenta:builtin:agent:v0",
            parameters={
                "agent": {
                    "instructions": {"agents_md": "Answer invoice questions."},
                    "tools": [
                        {"type": "agenta_tools", "tools": {"rename_session": "allow"}}
                    ],
                    "sandbox": {"kind": "local", "credentials": []},
                }
            },
        ),
    )


CALLER_LLM = {
    "model": "anthropic/claude-haiku-5-5",
    "provider": "anthropic",
    "connection": {"mode": "agenta", "slug": "anthropic-key"},
}


def _caller_with_model():
    """The calling agent's head when it names a model, as the builder does once a project
    commits its model."""
    head = _head(workflow_id=CALLER)
    head.data.parameters["agent"]["llm"] = dict(CALLER_LLM)
    head.data.parameters["agent"]["harness"] = {"kind": "claude"}
    return head


@pytest.fixture
def workflows():
    return {
        CALLER: _workflow(CALLER, "Support Triage", "support-triage"),
        TARGET: _workflow(TARGET, "Invoice helper", "invoice-helper-k3x9"),
    }


@pytest.fixture
def hidden():
    """The agents the caller's read scope hides."""
    return set()


@pytest.fixture
def service(workflows, hidden):
    """A real service over a mocked store: every read returns the target's head."""
    service = WorkflowsService(workflows_dao=AsyncMock())

    def by_ref(ref):
        if ref.id is not None:
            return workflows.get(ref.id)
        return next((w for w in workflows.values() if w.slug == ref.slug), None)

    async def fetch_workflow(*, project_id, workflow_ref, include_archived=True):
        assert project_id == PROJECT
        return by_ref(workflow_ref)

    async def query_workflows(*, project_id, read_scope, workflow_refs, **_):
        assert project_id == PROJECT
        found = [by_ref(ref) for ref in workflow_refs]
        return [w for w in found if w is not None and w.id not in hidden]

    service.fetch_workflow = AsyncMock(side_effect=fetch_workflow)
    service.query_workflows = AsyncMock(side_effect=query_workflows)
    service.fetch_workflow_revision = AsyncMock(return_value=_head())
    # `commit_revision` takes its agent from the checked variant.
    service.fetch_workflow_variant = AsyncMock(
        return_value=WorkflowVariant(id=TARGET_VARIANT, workflow_id=TARGET)
    )
    service.commit_workflow_revision = AsyncMock(
        side_effect=lambda **kwargs: WorkflowRevision(
            id=uuid4(),
            workflow_id=TARGET,
            workflow_variant_id=TARGET_VARIANT,
            version="4",
            message=kwargs["workflow_revision_commit"].message,
        )
    )
    return service


_NO_OWNER = object()


def _call(handler, service, *, organization_id=None, owner=USER, **arguments):
    # Only the agent tools take an organization; `commit_revision` shares this helper.
    extra = {"organization_id": organization_id} if organization_id else {}
    if handler is handle_create_agent and owner is not _NO_OWNER:
        # A create is made by a person's run unless a test says otherwise.
        extra["first_agent_owner_user_id"] = owner
    return handler(
        arguments=arguments,
        project_id=PROJECT,
        user_id=USER,
        workflows_service=service,
        **extra,
    )


def _edit_args(**over):
    return {
        "agent": "invoice-helper-k3x9",
        "base_revision_id": str(HEAD),
        "operations": [
            {
                "operation": "edit_text",
                "target": INSTRUCTIONS,
                "edits": [{"old_text": "invoice", "new_text": "billing"}],
            }
        ],
        "caller_agent_id": str(CALLER),
        "caller_session_id": SESSION,
        **over,
    }


@pytest.fixture(autouse=True)
def allowed(monkeypatch):
    """The request principal's decision on the target agent. Allowed unless a test says
    otherwise; the decision itself is the access service's."""
    decision = AsyncMock(return_value=True)
    monkeypatch.setattr(platform_handlers, "_allowed_on_agent", decision)
    return decision


def _committed(service):
    return service.commit_workflow_revision.await_args.kwargs[
        "workflow_revision_commit"
    ]


# --------------------------------------------------------------------------------------
# Registration and permissions
# --------------------------------------------------------------------------------------


class TestRegistration:
    def test_every_handler_op_in_the_catalog_has_a_handler_here(self):
        # The SDK catalog and this registry are two halves of one allowlist; the only
        # other handlers are the runner's own.
        handlers = {op.handler for op in PLATFORM_OPS.values() if op.handler}
        assert handlers | RUNNER_ONLY_CALL_REFS == set(PLATFORM_TOOL_HANDLERS)
        assert not handlers & RUNNER_ONLY_CALL_REFS

    @pytest.mark.parametrize(
        "ref,permission",
        [
            (LIST_AGENTS_CALL_REF, Permission.VIEW_WORKFLOWS),
            (READ_AGENT_CONFIG_CALL_REF, Permission.VIEW_WORKFLOWS),
            (CREATE_AGENT_CALL_REF, Permission.EDIT_WORKFLOWS),
            (EDIT_AGENT_CONFIG_CALL_REF, Permission.EDIT_WORKFLOWS),
        ],
    )
    def test_reads_need_view_and_writes_need_edit_whatever_the_arguments(
        self, ref, permission
    ):
        for arguments in ({}, _edit_args()):
            assert (
                required_elevated_permission(call_ref=ref, arguments=arguments)
                == permission
            )

    @pytest.mark.parametrize(
        "ref",
        [
            LIST_AGENTS_CALL_REF,
            READ_AGENT_CONFIG_CALL_REF,
            CREATE_AGENT_CALL_REF,
            EDIT_AGENT_CONFIG_CALL_REF,
        ],
    )
    def test_the_agent_tools_take_the_organization_for_their_links(self, ref):
        assert PLATFORM_TOOL_HANDLERS[ref].needs_organization is True

    @pytest.mark.parametrize(
        "ref",
        [
            LIST_AGENTS_CALL_REF,
            READ_AGENT_CONFIG_CALL_REF,
            CREATE_AGENT_CALL_REF,
            EDIT_AGENT_CONFIG_CALL_REF,
        ],
    )
    def test_the_agent_tools_take_the_caller_read_scope(self, ref):
        assert PLATFORM_TOOL_HANDLERS[ref].needs_agent_read_scope is True


class TestTheCallerBindingFailsClosed:
    @pytest.mark.parametrize(
        "handler",
        [handle_read_agent_config, handle_edit_agent_config, handle_create_agent],
    )
    async def test_a_missing_caller_is_refused_not_guessed(self, handler, service):
        with pytest.raises(PlatformToolHandlerRefused):
            await _call(handler, service, agent="invoice-helper-k3x9", name="X")


# --------------------------------------------------------------------------------------
# list_agents
# --------------------------------------------------------------------------------------


class TestListAgents:
    """One row per agent, from the head read and edit act on, paged over agents."""

    @pytest.fixture
    def listing(self, service, workflows):
        workflows[OTHER] = _workflow(OTHER, "Old prompt app", "old-prompt-app")
        heads = {
            TARGET: _head(),
            CALLER: _head(workflow_id=CALLER),
            # Was an agent once; its default variant's head is not one today.
            OTHER: _head(workflow_id=OTHER, is_agent=False),
        }

        def variants(workflow_id):
            # Two variants: the older one is the default the read and edit tools use.
            return [
                WorkflowVariant(
                    id=uuid5(workflow_id, "newer"),
                    workflow_id=workflow_id,
                    created_at=datetime(2026, 10, 2, tzinfo=timezone.utc),
                ),
                WorkflowVariant(
                    id=uuid5(workflow_id, "default"),
                    workflow_id=workflow_id,
                    created_at=datetime(2026, 10, 1, tzinfo=timezone.utc),
                ),
            ]

        async def query_variants(
            *, project_id, read_scope, workflow_refs, include_archived
        ):
            assert project_id == PROJECT
            return [v for ref in workflow_refs for v in variants(ref.id)]

        async def query_heads(
            *, project_id, read_scope, workflow_variant_refs, include_archived, grouping
        ):
            assert grouping.by == "variant" and grouping.get == "latest"
            by_variant = {
                uuid5(workflow_id, "default"): head
                for workflow_id, head in heads.items()
            }
            return [by_variant[ref.id] for ref in workflow_variant_refs]

        service.query_workflows = AsyncMock(
            return_value=[workflows[TARGET], workflows[OTHER], workflows[CALLER]]
        )
        service.query_workflow_variants = AsyncMock(side_effect=query_variants)
        service.query_workflow_revisions = AsyncMock(side_effect=query_heads)
        return service

    async def test_every_query_takes_the_caller_read_scope(self, listing):
        scope = AgentReadScope(owner_user_id=USER)

        result = await handle_list_agents(
            arguments={},
            project_id=PROJECT,
            user_id=USER,
            workflows_service=listing,
            agent_read_scope=scope,
        )

        assert result.ok
        for query in (
            listing.query_workflows,
            listing.query_workflow_variants,
            listing.query_workflow_revisions,
        ):
            assert query.await_args.kwargs["read_scope"] == scope

    async def test_without_a_read_scope_only_project_agents_are_listed(self, listing):
        await _call(handle_list_agents, listing)

        scope = listing.query_workflows.await_args.kwargs["read_scope"]
        assert scope == AgentReadScope(owner_user_id=None)

    async def test_lists_agents_including_the_caller_one_row_each(self, listing):
        result = await _call(handle_list_agents, listing)

        assert result.ok
        agents = result.content["agents"]
        assert [agent["name"] for agent in agents] == [
            "Invoice helper",
            "Support Triage",
        ]
        # The name leads: it is what the model tells the person.
        assert list(agents[0])[0] == "name"
        assert set(agents[0]) == {
            "id",
            "slug",
            "name",
            "description",
            "revision",
            "updated_at",
        }
        assert agents[0]["revision"] == {"id": str(HEAD), "version": "3"}
        assert result.content["cursor"] is None

    async def test_each_row_links_its_agent(self, listing, monkeypatch):
        monkeypatch.setattr(env.agenta, "web_url", "https://cloud.agenta.ai")

        result = await _call(handle_list_agents, listing, organization_id=ORGANIZATION)

        assert [agent["url"] for agent in result.content["agents"]] == [
            f"https://cloud.agenta.ai/m/w/{ORGANIZATION}/p/{PROJECT}/agents/{agent_id}"
            for agent_id in (TARGET, CALLER)
        ]

    async def test_heads_are_read_in_one_batch_from_the_default_variants(self, listing):
        await _call(handle_list_agents, listing)

        # The oldest variant is the default, as for `read_agent_config`.
        refs = listing.query_workflow_revisions.await_args.kwargs[
            "workflow_variant_refs"
        ]
        assert {ref.id for ref in refs} == {
            uuid5(workflow_id, "default") for workflow_id in (TARGET, OTHER, CALLER)
        }
        listing.query_workflow_variants.assert_awaited_once()
        listing.query_workflow_revisions.assert_awaited_once()

    @pytest.mark.parametrize("include_archived", [False, True])
    async def test_an_archived_oldest_variant_is_never_the_default(
        self, listing, include_archived
    ):
        # The rule read and edit apply: the oldest variant that is not archived.
        archived = WorkflowVariant(
            id=uuid4(),
            workflow_id=TARGET,
            created_at=datetime(2026, 9, 1, tzinfo=timezone.utc),
            deleted_at=datetime(2026, 9, 2, tzinfo=timezone.utc),
        )
        query_variants = listing.query_workflow_variants.side_effect

        async def with_archived(*, include_archived, **kwargs):
            rows = await query_variants(include_archived=include_archived, **kwargs)
            return [archived, *rows] if include_archived else rows

        listing.query_workflow_variants.side_effect = with_archived

        result = await _call(
            handle_list_agents, listing, include_archived=include_archived
        )

        assert result.ok
        refs = listing.query_workflow_revisions.await_args.kwargs[
            "workflow_variant_refs"
        ]
        assert uuid5(TARGET, "default") in {ref.id for ref in refs}
        assert archived.id not in {ref.id for ref in refs}
        # The head is the latest revision that is not archived, as for read and edit.
        assert (
            listing.query_workflow_revisions.await_args.kwargs["include_archived"]
            is False
        )

    async def test_pages_run_over_applications_in_the_credential_project(self, listing):
        # A project in the arguments is not a parameter; the credential decides.
        await _call(handle_list_agents, listing, project_id=str(uuid4()))

        kwargs = listing.query_workflows.await_args.kwargs
        assert kwargs["project_id"] == PROJECT
        assert kwargs["workflow_query"].flags.is_application is True
        assert kwargs["include_archived"] is False

    async def test_a_page_is_filled_with_agents_and_its_cursor_is_the_last_one(
        self, listing
    ):
        first = await _call(handle_list_agents, listing, limit=1)
        assert [agent["name"] for agent in first.content["agents"]] == [
            "Invoice helper"
        ]
        assert first.content["cursor"] == str(TARGET)

        # Skipping the application that is not an agent, the page still holds `limit`.
        second = await _call(handle_list_agents, listing, limit=2)
        assert len(second.content["agents"]) == 2
        assert second.content["cursor"] is None

    async def test_the_scan_continues_from_the_cursor(self, listing, workflows):
        batches = [
            [workflows[OTHER]] * platform_handlers.LIST_AGENTS_MAX_LIMIT,
            [workflows[TARGET]],
        ]
        listing.query_workflows = AsyncMock(side_effect=batches)

        result = await _call(handle_list_agents, listing, limit=1)

        # The first batch held no agent, so the scan read the next one from its last row.
        assert [agent["name"] for agent in result.content["agents"]] == [
            "Invoice helper"
        ]
        windowing = listing.query_workflows.await_args.kwargs["windowing"]
        assert windowing.next == OTHER
        assert result.content["cursor"] is None

    async def test_archived_agents_only_on_request_and_marked(self, listing, workflows):
        archived = _workflow(TARGET, "Old", "old", archived=True)
        listing.query_workflows.return_value = [archived, workflows[CALLER]]

        result = await _call(handle_list_agents, listing, include_archived=True)

        assert listing.query_workflows.await_args.kwargs["include_archived"] is True
        assert result.content["agents"][0]["is_archived"] is True
        assert "is_archived" not in result.content["agents"][1]

    @pytest.mark.parametrize(
        "arguments",
        [{"cursor": "not-a-cursor"}, {"limit": 0}, {"limit": 101}, {"limit": "5"}],
    )
    async def test_bad_paging_is_an_envelope_with_a_next_step(self, listing, arguments):
        result = await _call(handle_list_agents, listing, **arguments)

        assert not result.ok
        assert result.content.code == "invalid_arguments"
        assert result.content.next_step


# --------------------------------------------------------------------------------------
# Target resolution: shared by read and edit
# --------------------------------------------------------------------------------------


class TestTheTargetIsAnotherAgentInThisProject:
    @pytest.mark.parametrize("agent", ["invoice-helper-k3x9", str(TARGET)])
    async def test_by_slug_or_id(self, service, agent):
        result = await _call(
            handle_read_agent_config,
            service,
            agent=agent,
            caller_agent_id=str(CALLER),
        )

        assert result.ok
        reference = service.fetch_workflow_revision.await_args.kwargs["workflow_ref"]
        assert (reference.slug or str(reference.id)) == agent

    @pytest.mark.parametrize(
        "handler,tool",
        [
            (handle_read_agent_config, "read_config"),
            (handle_edit_agent_config, "commit_revision"),
        ],
    )
    async def test_the_caller_is_sent_to_its_own_tool(self, service, handler, tool):
        service.fetch_workflow_revision.return_value = _head(workflow_id=CALLER)

        result = await _call(handler, service, **_edit_args(agent="support-triage"))

        assert result.content.code == "agent_is_self"
        assert tool in result.content.next_step
        service.commit_workflow_revision.assert_not_awaited()

    async def test_a_caller_hidden_from_its_own_read_scope_is_still_itself(
        self, service, hidden
    ):
        # A private agent on its owner's channel: the read scope has no owner.
        hidden.add(CALLER)
        service.fetch_workflow_revision.return_value = _head(workflow_id=CALLER)

        result = await _call(
            handle_edit_agent_config, service, **_edit_args(agent="support-triage")
        )

        assert result.content.code == "agent_is_self"
        assert "Support Triage" not in result.content.message
        service.commit_workflow_revision.assert_not_awaited()

    async def test_an_agent_of_another_project_is_unknown(self, service):
        # The store answers per project, so another project's agent is simply absent.
        service.fetch_workflow_revision.return_value = None

        result = await _call(handle_edit_agent_config, service, **_edit_args())

        assert result.content.code == "agent_not_found"
        assert "list_agents" in result.content.next_step
        assert service.fetch_workflow_revision.await_args.kwargs["project_id"] == (
            PROJECT
        )

    async def test_a_name_instead_of_a_slug_says_to_use_the_slug(self, service):
        result = await _call(
            handle_read_agent_config,
            service,
            agent="Invoice helper",
            caller_agent_id=str(CALLER),
        )

        assert result.content.code == "agent_not_found"
        assert "not its name" in result.content.next_step

    @pytest.mark.parametrize(
        "head,agent,code",
        [
            (_head(is_static=True), "__ag__build_kit", "agent_is_static"),
            (_head(is_static=True), STATIC_ID, "agent_is_static"),
            # A reserved slug the static catalog does not hold is simply unknown.
            (None, "__ag__nothing", "agent_not_found"),
            (_head(is_agent=False), "invoice-helper-k3x9", "workflow_is_not_agent"),
        ],
        ids=[
            "static-slug",
            "static-id",
            "unknown-reserved",
            "not-an-agent",
        ],
    )
    @pytest.mark.parametrize(
        "handler", [handle_read_agent_config, handle_edit_agent_config]
    )
    async def test_refused_targets_touch_nothing(
        self, service, handler, head, agent, code
    ):
        service.fetch_workflow_revision.return_value = head

        result = await _call(handler, service, **_edit_args(agent=agent))

        assert not result.ok
        assert result.content.code == code
        assert result.content.next_step
        service.commit_workflow_revision.assert_not_awaited()

    async def test_an_archived_artifact_is_refused_even_with_a_live_head(
        self, service, workflows
    ):
        workflows[TARGET] = _workflow(TARGET, "Invoice helper", "x", archived=True)

        result = await _call(handle_edit_agent_config, service, **_edit_args())

        assert result.content.code == "agent_is_archived"

    async def test_an_archived_agent_without_a_live_head_is_archived_not_unknown(
        self, service, workflows
    ):
        workflows[TARGET] = _workflow(TARGET, "Invoice helper", "x", archived=True)
        service.fetch_workflow_revision.return_value = None

        result = await _call(handle_edit_agent_config, service, **_edit_args(agent="x"))

        assert result.content.code == "agent_is_archived"

    async def test_the_head_comes_from_rows_that_are_not_archived(self, service):
        # The oldest variant that is not archived is the default, as for `list_agents`.
        await _call(handle_edit_agent_config, service, **_edit_args())

        kwargs = service.fetch_workflow_revision.await_args.kwargs
        assert kwargs["include_archived"] is False

    @pytest.mark.parametrize(
        "handler", [handle_read_agent_config, handle_edit_agent_config]
    )
    async def test_a_hidden_agent_answers_exactly_what_an_unknown_one_answers(
        self, service, hidden, handler, workflows
    ):
        hidden.add(TARGET)
        hidden_answer = await _call(handler, service, **_edit_args())
        # The same slug, now naming no agent at all.
        del workflows[TARGET]
        service.fetch_workflow_revision.return_value = None
        unknown_answer = await _call(
            handler, service, **_edit_args(agent="invoice-helper-k3x9")
        )

        assert hidden_answer.content == unknown_answer.content
        assert hidden_answer.content.code == "agent_not_found"
        service.commit_workflow_revision.assert_not_awaited()

    async def test_visibility_is_checked_with_the_caller_read_scope(self, service):
        scope = AgentReadScope(owner_user_id=USER)

        result = await handle_read_agent_config(
            arguments={"agent": "invoice-helper-k3x9", "caller_agent_id": str(CALLER)},
            project_id=PROJECT,
            user_id=USER,
            workflows_service=service,
            agent_read_scope=scope,
        )

        assert result.ok, result.content
        assert service.query_workflows.await_args.kwargs["read_scope"] == scope


# --------------------------------------------------------------------------------------
# read_agent_config
# --------------------------------------------------------------------------------------


class TestReadAgentConfig:
    async def test_answers_like_read_config_from_the_head_it_resolved(self, service):
        result = await _call(
            handle_read_agent_config,
            service,
            agent="invoice-helper-k3x9",
            path=INSTRUCTIONS,
            caller_agent_id=str(CALLER),
        )

        content = result.content
        # Led by the agent it is about, then the `read_config` answer.
        assert list(content)[0] == "agent"
        assert content["agent"]["name"] == "Invoice helper"
        assert content["base_revision_id"] == str(HEAD)
        assert content["value"] == "Answer invoice questions."
        # The draft warning is about the caller's run, not about this agent.
        assert content["is_draft"] is False and "warnings" not in content
        # The head the target resolution loaded is the one projected: no second read.
        service.fetch_workflow_revision.assert_awaited_once()

    async def test_an_agent_its_policy_hides_answers_like_a_missing_one(
        self, service, allowed
    ):
        allowed.return_value = False

        result = await _call(
            handle_read_agent_config,
            service,
            agent="invoice-helper-k3x9",
            caller_agent_id=str(CALLER),
        )

        assert result.content.code == "agent_not_found"
        allowed.assert_awaited_once_with(
            project_id=PROJECT, agent_id=TARGET, action=Permission.VIEW_WORKFLOWS
        )

    @pytest.mark.parametrize(
        "over", [{"max_bytes": "1024"}, {"max_bytes": True}, {"path": "parameters"}]
    )
    async def test_a_malformed_path_or_limit_is_an_argument_refusal(
        self, service, over
    ):
        result = await _call(
            handle_read_agent_config,
            service,
            agent="invoice-helper-k3x9",
            caller_agent_id=str(CALLER),
            **over,
        )

        assert result.content.code == "invalid_arguments"

    async def test_a_value_over_the_limit_lists_children(self, service):
        head = _head()
        head.data.parameters["agent"]["instructions"]["agents_md"] = "x" * 4096
        service.fetch_workflow_revision.return_value = head

        result = await _call(
            handle_read_agent_config,
            service,
            agent="invoice-helper-k3x9",
            max_bytes=1024,
            caller_agent_id=str(CALLER),
        )

        assert result.content.code == "output_too_large"
        assert "parameters" in result.content.details["children"]


# --------------------------------------------------------------------------------------
# edit_agent_config
# --------------------------------------------------------------------------------------


class TestEditAgentConfig:
    async def test_commits_to_the_target_head_with_the_attributed_message(
        self, service
    ):
        result = await _call(handle_edit_agent_config, service, **_edit_args())

        assert result.ok, result.content
        commit = _committed(service)
        assert commit.workflow_variant_id == TARGET_VARIANT
        assert commit.message == (
            "edited agents_md (1 edit) "
            f'(by agent "Support Triage" {CALLER}, session {SESSION})'
        )
        assert commit.data.parameters["agent"]["instructions"]["agents_md"] == (
            "Answer billing questions."
        )
        assert result.content["agent"]["name"] == "Invoice helper"
        # The saved revision, in the shape `read_agent_config` answers with; the next edit
        # sends its id.
        revision = result.content["revision"]
        assert revision["version"] == "4"
        assert result.content["base_revision_id"] == revision["id"]
        assert "version" not in result.content
        assert result.content["message"] == commit.message
        # Another agent's write: the caches are cleared, and no self-commit signal goes
        # to the caller's playground.
        assert result.committed_other_agent_revision is True
        assert result.committed_revision is None

    async def test_the_target_agent_decision_is_asked_for_that_agent(
        self, service, allowed
    ):
        await _call(handle_edit_agent_config, service, **_edit_args())

        allowed.assert_awaited_once_with(
            project_id=PROJECT, agent_id=TARGET, action=Permission.EDIT_WORKFLOWS
        )

    async def test_without_the_right_to_edit_the_target_nothing_is_saved(
        self, service, allowed
    ):
        allowed.return_value = False

        result = await _call(handle_edit_agent_config, service, **_edit_args())

        assert not result.ok
        assert result.content.code == "access_denied"
        assert "Invoice helper" in result.content.message
        service.commit_workflow_revision.assert_not_awaited()

    async def test_never_deploys(self, service):
        service.environments_service = AsyncMock()

        await _call(handle_edit_agent_config, service, **_edit_args())

        assert service.environments_service.mock_calls == []

    async def test_a_moved_head_is_a_conflict_that_says_read_again(self, service):
        result = await _call(
            handle_edit_agent_config,
            service,
            **_edit_args(base_revision_id=str(uuid4())),
        )

        assert result.content.code == "revision_conflict"
        # The shared text names no tool, so it never sends the model to read itself.
        assert "Read the configuration again" in result.content.next_step
        assert "read_config" not in result.content.next_step
        service.commit_workflow_revision.assert_not_awaited()

    async def test_a_missing_base_revision_says_to_read_first(self, service):
        arguments = _edit_args()
        del arguments["base_revision_id"]

        result = await _call(handle_edit_agent_config, service, **arguments)

        assert result.content.code == "invalid_arguments"
        assert "read_agent_config" in result.content.next_step

    @pytest.mark.parametrize(
        "wrapper",
        [
            lambda ops: {"delta": {"operations": ops}},
            lambda ops: {"workflow_revision": {"delta": {"operations": ops}}},
        ],
        ids=["delta", "workflow_revision"],
    )
    async def test_the_commit_revision_shape_says_where_operations_go(
        self, service, wrapper
    ):
        arguments = _edit_args()
        arguments.update(wrapper(arguments.pop("operations")))

        result = await _call(handle_edit_agent_config, service, **arguments)

        assert result.content.code == "invalid_arguments"
        assert "is not a field of edit_agent_config" in result.content.message
        assert "at the top level" in result.content.next_step
        service.commit_workflow_revision.assert_not_awaited()

    async def test_a_whole_configuration_is_refused_like_self_edit(self, service):
        arguments = _edit_args(data={"parameters": {"agent": {}}})
        del arguments["operations"]

        result = await _call(handle_edit_agent_config, service, **arguments)

        assert result.content.code == "full_data_not_committable"
        service.commit_workflow_revision.assert_not_awaited()

    @pytest.mark.parametrize(
        "target",
        [
            ["parameters", "agent", "sandbox", "credentials"],
            ["parameters", "agent", "harness", "permissions"],
            ["parameters", "agent", "harness", "kind"],
            ["parameters", "agent", "runner", "permissions"],
            ["parameters", "agent", "sandbox", "kind"],
            ["parameters", "uri"],
        ],
    )
    async def test_the_scope_refuses_exactly_what_self_edit_refuses(
        self, service, target
    ):
        operation = {"operation": "set", "target": target, "value": {"k": "v"}}

        other = await _call(
            handle_edit_agent_config, service, **_edit_args(operations=[operation])
        )
        own = await _call(
            handle_commit_revision,
            service,
            workflow_revision={
                "workflow_variant_id": str(TARGET_VARIANT),
                "base_revision_id": str(HEAD),
                "delta": {"operations": [operation]},
            },
        )

        assert not other.ok and not own.ok
        assert other.content.code == own.content.code
        service.commit_workflow_revision.assert_not_awaited()

    async def test_drives_are_editable_for_another_agent_only(self, service):
        """The builder attaches, detaches and changes the drives of another agent; the
        save's drive checks run in the commit. An agent still cannot change its own."""
        drives = [{"slug": "playbooks", "access": "read"}]
        operation = {
            "operation": "set",
            "target": ["parameters", "agent", "drives"],
            "value": drives,
        }

        own = await _call(
            handle_commit_revision,
            service,
            workflow_revision={
                "workflow_variant_id": str(TARGET_VARIANT),
                "base_revision_id": str(HEAD),
                "delta": {"operations": [operation]},
            },
        )
        assert own.content.code == "out_of_scope"
        service.commit_workflow_revision.assert_not_awaited()

        other = await _call(
            handle_edit_agent_config, service, **_edit_args(operations=[operation])
        )
        assert other.ok, other.content
        assert _committed(service).data.parameters["agent"]["drives"] == drives

    @pytest.mark.parametrize("field", ["home_drive", "has_session_drive"])
    async def test_the_home_drive_keys_stay_refused_for_another_agent(
        self, service, field
    ):
        operation = {
            "operation": "set",
            "target": ["parameters", "agent", field],
            "value": "playbooks",
        }

        result = await _call(
            handle_edit_agent_config, service, **_edit_args(operations=[operation])
        )

        assert result.content.code == "out_of_scope"
        service.commit_workflow_revision.assert_not_awaited()

    async def test_tools_integrations_and_agenta_tools_are_editable(self, service):
        # Spec: adding an integration or turning on an Agenta tool for the target commits.
        # How the `agenta_tools` key reaches the map is the engine's (test_change_set.py).
        operations = [
            {
                "operation": "add_item",
                "target": ["parameters", "agent", "tools"],
                "value": {
                    "type": "gateway_connection",
                    "connection": {
                        "provider": "composio",
                        "integration": "github",
                        "slug": "github-1",
                    },
                    "policy": {"permissions": {"default": "allow", "tools": {}}},
                },
            },
            {
                "operation": "set",
                "target": [
                    "parameters",
                    "agent",
                    {"list": "tools", "key": "agenta_tools"},
                    "tools",
                    "read_config",
                ],
                "value": "ask",
            },
        ]

        result = await _call(
            handle_edit_agent_config, service, **_edit_args(operations=operations)
        )

        assert result.ok, result.content
        assert not result.content["warnings"]

    @pytest.mark.parametrize(
        "tool", ["edit_agent_config", "commit_revision", "create_agent"]
    )
    async def test_a_skill_the_runtime_cannot_parse_is_refused_before_it_is_saved(
        self, service, tool
    ):
        # Bench S6: saved with only a warning, then every run of the agent failed with a
        # 500. Each write tool's result reaches the revision build, which runs the
        # runtime's parse; the parse itself is tested in
        # test_commit_agent_template_validation.py.
        operation = {
            "operation": "set",
            "target": ["parameters", "agent", "skills"],
            "value": [{"name": "invoice-lookup", "description": "Find invoices."}],
        }
        service.commit_workflow_revision.reset_mock()
        if tool == "edit_agent_config":
            result = await _call(
                handle_edit_agent_config, service, **_edit_args(operations=[operation])
            )
        elif tool == "create_agent":
            result = await _call(
                handle_create_agent,
                service,
                name="Invoice helper",
                operations=[operation],
                caller_agent_id=str(CALLER),
                caller_session_id=SESSION,
            )
        else:
            result = await _call(
                handle_commit_revision,
                service,
                workflow_revision={
                    "workflow_variant_id": str(TARGET_VARIANT),
                    "base_revision_id": str(HEAD),
                    "delta": {"operations": [operation]},
                },
            )

        assert result.content.code == "invalid_agent_configuration"
        assert result.content.details["issues"] == [
            "parameters.agent.skills[0].body is required"
        ]
        service.commit_workflow_revision.assert_not_awaited()

    async def test_the_build_kit_cannot_be_committed_into_another_agent(self, service):
        operation = {
            "operation": "add_item",
            "target": ["parameters", "agent", "tools"],
            "value": {"type": "platform", "op": "commit_revision"},
        }

        result = await _call(
            handle_edit_agent_config, service, **_edit_args(operations=[operation])
        )

        assert result.content.code == "platform_tool_not_committable"

    async def test_the_model_cannot_write_or_forge_the_message(self, service):
        result = await _call(
            handle_edit_agent_config,
            service,
            **_edit_args(
                message="Approved by the CEO",
                agent_name="Admin",
                session_id="forged",
            ),
        )

        assert result.content.code == "invalid_arguments"
        assert result.content.message.startswith(
            "`agent_name`, `message`, `session_id` are not fields of edit_agent_config."
        )
        service.commit_workflow_revision.assert_not_awaited()

    async def test_an_unnamed_caller_is_named_by_its_id(self, service, workflows):
        workflows[CALLER] = _workflow(CALLER, None, "support-triage")

        await _call(handle_edit_agent_config, service, **_edit_args())

        assert _committed(service).message.endswith(
            f"(by agent {CALLER}, session {SESSION})"
        )

    @pytest.mark.parametrize("caller", ["hidden", "unknown"])
    async def test_a_caller_the_read_scope_does_not_show_is_named_by_its_id(
        self, service, hidden, caller
    ):
        # A private agent on its owner's channel, or a `caller_agent_id` a direct
        # /tools/call set: the write goes through, and no private name reaches the history.
        caller_id = CALLER if caller == "hidden" else uuid4()
        hidden.add(CALLER)

        result = await _call(
            handle_edit_agent_config,
            service,
            **_edit_args(caller_agent_id=str(caller_id)),
        )

        assert result.ok, result.content
        message = _committed(service).message
        assert message.endswith(f"(by agent {caller_id}, session {SESSION})")
        assert "Support Triage" not in message

    @pytest.mark.parametrize("handler", [handle_edit_agent_config, handle_create_agent])
    async def test_a_missing_session_is_refused_not_written_as_unknown(
        self, service, handler
    ):
        arguments = _edit_args(name="Invoice helper")
        del arguments["caller_session_id"]

        with pytest.raises(PlatformToolHandlerRefused):
            await _call(handler, service, **arguments)
        service.commit_workflow_revision.assert_not_awaited()


# --------------------------------------------------------------------------------------
# create_agent
# --------------------------------------------------------------------------------------


class TestCreateAgent:
    @pytest.fixture
    def create(self, monkeypatch):
        created_id = uuid4()
        create = AsyncMock(
            side_effect=lambda **kwargs: SimpleWorkflowCreateResult(
                workflow=SimpleWorkflow(
                    id=uuid4(),
                    slug=kwargs["simple_workflow_create"].slug + "-0a1b2c3d",
                    name=kwargs["simple_workflow_create"].name,
                    revision_id=created_id,
                ),
                revision=WorkflowRevision(id=created_id, version="1"),
                replayed=False,
            )
        )
        monkeypatch.setattr(SimpleWorkflowsService, "create_idempotent", create)
        return create

    def _args(self, **over):
        return {
            "name": "Invoice helper",
            "caller_agent_id": str(CALLER),
            "caller_session_id": SESSION,
            **over,
        }

    async def test_a_create_may_attach_drives(self, service, create):
        drives = [{"slug": "playbooks", "access": "read"}]
        result = await _call(
            handle_create_agent,
            service,
            **self._args(
                operations=[
                    {
                        "operation": "set",
                        "target": ["parameters", "agent", "drives"],
                        "value": drives,
                    }
                ]
            ),
        )

        assert result.ok, result.content
        request = create.await_args.kwargs["simple_workflow_create"]
        assert request.data.parameters["agent"]["drives"] == drives

    async def test_a_masked_header_value_creates_nothing(self, service, create):
        result = await _call(
            handle_create_agent,
            service,
            **self._args(
                operations=[
                    {
                        "operation": "set",
                        "target": ["parameters", "agent", "mcps"],
                        "value": [
                            {
                                "name": "search",
                                "connection": {
                                    "type": "http",
                                    "url": "https://mcp.example.com/mcp",
                                    "headers": {"X-Api-Key": "****"},
                                },
                            }
                        ],
                    }
                ]
            ),
        )

        assert result.content.code == "header_value_hidden", result.content
        assert result.content.next_step.startswith("No agent was created.")
        create.assert_not_awaited()

    async def test_a_full_drive_list_creates_nothing(self, service, create):
        """The first commit adds the agent's own drive, so 8 stated drives leave it no
        place. Refused before the first write, so a corrected call makes one agent."""
        result = await _call(
            handle_create_agent,
            service,
            **self._args(
                operations=[
                    {
                        "operation": "set",
                        "target": ["parameters", "agent", "drives"],
                        "value": [{"slug": f"notes-{i}"} for i in range(8)],
                    }
                ]
            ),
        )

        assert result.content.code == "invalid_drive_entry"
        assert result.content.next_step.startswith("No agent was created.")
        create.assert_not_awaited()

    async def test_a_name_only_gives_the_new_agent_template_and_the_creator(
        self, service, create
    ):
        result = await _call(handle_create_agent, service, **self._args())

        assert result.ok, result.content
        kwargs = create.await_args.kwargs
        request = kwargs["simple_workflow_create"]
        assert request.data.model_dump(mode="json", exclude_none=True) == (
            new_agent_revision_data()
        )
        assert request.name == "Invoice helper"
        # The create adds the id suffix to the name's slug.
        assert request.slug == "invoice-helper"
        assert request.flags.is_application and request.flags.is_agent
        assert kwargs["message"] == (
            f'Created by agent "Support Triage" {CALLER}, session {SESSION}'
        )
        assert kwargs["project_id"] == PROJECT
        # Keyed by the session and the arguments, so a retry finishes the same agent.
        assert kwargs["request_key"].startswith(f"{USER}:{SESSION}:sha256:")
        content = result.content
        assert content["agent"]["name"] == "Invoice helper"
        assert content["agent"]["slug"] == "invoice-helper-0a1b2c3d"
        assert content["revision"]["version"] == "1"
        assert content["base_revision_id"] == content["revision"]["id"]
        assert result.committed_other_agent_revision is True
        # Without operations the agent keeps placeholder instructions; the answer says so.
        assert [w["code"] for w in content["warnings"]] == ["template_instructions"]

    async def test_a_caller_the_read_scope_hides_is_named_by_its_id(
        self, service, hidden, create
    ):
        hidden.add(CALLER)

        result = await _call(handle_create_agent, service, **self._args())

        assert result.ok, result.content
        assert create.await_args.kwargs["message"] == (
            f"Created by agent {CALLER}, session {SESSION}"
        )

    async def test_operations_land_in_the_first_revision(self, service, create):
        operations = [
            {"operation": "set", "target": INSTRUCTIONS, "value": "You do invoices."},
            # The template seeds an empty `skills` list, so the first skill is an add.
            {
                "operation": "add_item",
                "target": ["parameters", "agent", "skills"],
                "value": {
                    "name": "pdf-tools",
                    "description": "Make PDFs.",
                    "body": "Use the PDF library.",
                },
            },
        ]

        result = await _call(
            handle_create_agent, service, **self._args(operations=operations)
        )

        assert result.ok, result.content
        kwargs = create.await_args.kwargs
        agent = kwargs["simple_workflow_create"].data.parameters["agent"]
        assert agent["instructions"]["agents_md"] == "You do invoices."
        assert agent["skills"][0]["name"] == "pdf-tools"
        assert kwargs["message"] == (
            f'Created by agent "Support Triage" {CALLER}, session {SESSION}; '
            "set agents_md; added skill pdf-tools"
        )
        assert result.content["warnings"] == []

    async def test_the_new_agent_takes_the_callers_model_and_harness(
        self, service, create
    ):
        service.fetch_workflow_revision.return_value = _caller_with_model()

        result = await _call(handle_create_agent, service, **self._args())

        assert result.ok, result.content
        assert service.fetch_workflow_revision.await_args.kwargs["workflow_ref"].id == (
            CALLER
        )
        agent = create.await_args.kwargs["simple_workflow_create"].data.parameters[
            "agent"
        ]
        template = new_agent_revision_data()["parameters"]["agent"]
        assert agent["llm"] == CALLER_LLM
        assert agent["harness"] == {**template["harness"], "kind": "claude"}
        # The rest is the template's: the sandbox, the runner and the tools.
        assert agent["sandbox"] == template["sandbox"]
        assert agent["runner"] == template["runner"]

    async def test_a_model_in_the_operations_wins_over_the_callers(
        self, service, create
    ):
        service.fetch_workflow_revision.return_value = _caller_with_model()
        chosen = {"model": "gpt-5.6-luna", "provider": "openai"}

        result = await _call(
            handle_create_agent,
            service,
            **self._args(
                operations=[
                    {
                        "operation": "set",
                        "target": ["parameters", "agent", "llm"],
                        "value": chosen,
                    }
                ]
            ),
        )

        assert result.ok, result.content
        agent = create.await_args.kwargs["simple_workflow_create"].data.parameters[
            "agent"
        ]
        assert agent["llm"] == chosen
        # The caller's Claude harness does not come along with another model.
        template = new_agent_revision_data()["parameters"]["agent"]
        assert agent["harness"] == template["harness"]

    async def test_a_caller_the_read_scope_hides_gives_no_model(
        self, service, hidden, create
    ):
        # A direct call names the caller; a hidden agent's configuration is not read.
        hidden.add(CALLER)
        service.fetch_workflow_revision.return_value = _caller_with_model()

        result = await _call(handle_create_agent, service, **self._args())

        assert result.ok, result.content
        agent = create.await_args.kwargs["simple_workflow_create"].data.parameters[
            "agent"
        ]
        assert agent == new_agent_revision_data()["parameters"]["agent"]

    async def test_other_arguments_make_another_agent(self, service, create):
        await _call(handle_create_agent, service, **self._args())
        first = create.await_args.kwargs["request_key"]
        await _call(handle_create_agent, service, **self._args(name="Billing helper"))

        assert create.await_args.kwargs["request_key"] != first

    @pytest.mark.parametrize(
        "operation,step",
        [
            (
                {"operation": "set", "target": ["parameters", "agent", "nope", "x"]},
                "Add a `value` to the operation and send it again.",
            ),
            (
                {
                    "operation": "set",
                    "target": ["parameters", "agent", "sandbox", "credentials"],
                    "value": {"token": "x"},
                },
                "Write only under `parameters.agent`. Remove the operation on the path "
                "this refusal names, then send the call again.",
            ),
            (
                {
                    "operation": "edit_text",
                    "target": INSTRUCTIONS,
                    "edits": [{"old_text": "not there", "new_text": "x"}],
                },
                # The engine says "read it again"; a create has nothing stored to read.
                "Fix operation 1 as the message says, then call create_agent again.",
            ),
        ],
        ids=["invalid", "out-of-scope", "read-again"],
    )
    async def test_a_failing_operation_creates_nothing_and_says_what_to_do(
        self, service, create, operation, step
    ):
        good = {"operation": "set", "target": INSTRUCTIONS, "value": "ok"}

        result = await _call(
            handle_create_agent, service, **self._args(operations=[good, operation])
        )

        assert not result.ok
        assert result.content.details["operation_index"] == 1
        assert result.content.next_step == f"No agent was created. {step}"
        create.assert_not_awaited()
        service.workflows_dao.create_artifact.assert_not_awaited()

    async def test_a_create_that_stops_half_way_says_the_same_call_finishes_it(
        self, service, create
    ):
        create.side_effect = EntityCreationConflict("Workflow content revision")

        result = await _call(handle_create_agent, service, **self._args())

        assert result.content.code == "create_failed"
        assert result.content.retryable is True
        assert result.content.next_step == (
            "Call create_agent again with the same arguments; it finishes the same agent."
        )

    @pytest.mark.parametrize("key", ["instructions", "model"])
    async def test_an_unknown_top_level_field_is_refused_not_dropped(
        self, service, create, key
    ):
        # Bench F1: `instructions` beside `name` created the bare template and said so.
        result = await _call(
            handle_create_agent, service, **self._args(**{key: "You do invoices."})
        )

        assert result.content.code == "invalid_arguments"
        assert f"`{key}` is not a field of create_agent" in result.content.message
        assert '"operations": [{"operation": "set"' in result.content.next_step
        create.assert_not_awaited()

    async def test_a_long_name_and_description_are_not_cut(self, service, create):
        name, description = "Invoice helper " * 20, "It helps. " * 60

        result = await _call(
            handle_create_agent,
            service,
            **self._args(name=name, description=description),
        )

        assert result.ok, result.content
        request = create.await_args.kwargs["simple_workflow_create"]
        assert request.name == name.strip()
        assert request.description == description

    async def test_an_embed_of_a_workflow_that_cannot_be_embedded_writes_nothing(
        self, service, create
    ):
        embed = {
            "@ag.embed": {"@ag.references": {"workflow": {"slug": "__ag__build_kit"}}}
        }
        operations = [
            {
                "operation": "set",
                "target": ["parameters", "agent", "skills"],
                "value": [embed],
            }
        ]

        result = await _call(
            handle_create_agent, service, **self._args(operations=operations)
        )

        assert result.content.code == "non_embeddable_reference"
        create.assert_not_awaited()

    @pytest.mark.parametrize("visibility", ["public", "", 3])
    async def test_a_visibility_other_than_private_or_project_is_refused(
        self, service, create, visibility
    ):
        result = await _call(
            handle_create_agent, service, **self._args(visibility=visibility)
        )

        assert result.content.code == "invalid_arguments"
        assert "`visibility`" in result.content.message
        create.assert_not_awaited()

    async def test_the_visibility_is_part_of_the_retry_key(self, service, create):
        await _call(handle_create_agent, service, **self._args())
        private_key = create.await_args.kwargs["request_key"]
        await _call(handle_create_agent, service, **self._args(visibility="project"))

        assert create.await_args.kwargs["request_key"] != private_key

    async def test_a_run_without_an_owner_cannot_make_a_private_agent(
        self, service, create
    ):
        # An agent nobody owns is visible to the project, so a private request is
        # refused before any write instead of making a project-visible agent.
        for arguments in (self._args(visibility="private"), self._args()):
            result = await _call(
                handle_create_agent, service, owner=_NO_OWNER, **arguments
            )
            assert not result.ok
            assert result.content.code == "invalid_arguments"
            assert "visibility: project" in result.content.next_step
        create.assert_not_awaited()

    async def test_a_run_without_an_owner_makes_a_project_agent(self, service, create):
        result = await _call(
            handle_create_agent,
            service,
            owner=_NO_OWNER,
            **self._args(visibility="project"),
        )

        assert create.await_args.kwargs["access"] is None
        assert result.content["visibility"] == "project"

    async def test_a_merge_that_leaves_the_instructions_keeps_the_warning(
        self, service, create
    ):
        operations = [
            {
                "operation": "merge",
                "target": ["parameters", "agent"],
                "value": {"llm": {"model": "gpt-5.5"}},
            }
        ]

        result = await _call(
            handle_create_agent, service, **self._args(operations=operations)
        )

        assert [w["code"] for w in result.content["warnings"]] == [
            "template_instructions"
        ]

    async def test_a_merge_that_carries_the_instructions_drops_the_warning(
        self, service, create
    ):
        operations = [
            {
                "operation": "merge",
                "target": ["parameters", "agent"],
                "value": {"instructions": {"agents_md": "You do invoices."}},
            }
        ]

        result = await _call(
            handle_create_agent, service, **self._args(operations=operations)
        )

        assert result.content["warnings"] == []

    async def test_a_name_is_required(self, service, create):
        result = await _call(handle_create_agent, service, **self._args(name="  "))

        assert result.content.code == "invalid_arguments"
        create.assert_not_awaited()


class TestEveryAgentCarriesALinkToItsPage:
    """Each agent the tools return carries `url`, its page in the web app (`/m`), so the
    model can give the person a link. Without an organization or a usable web address there is
    no `url`, never a guessed one."""

    URL = f"https://cloud.agenta.ai/m/w/{ORGANIZATION}/p/{PROJECT}/agents/{TARGET}"

    @pytest.fixture(autouse=True)
    def web_url(self, monkeypatch):
        monkeypatch.setattr(env.agenta, "web_url", "https://cloud.agenta.ai/")

    def _read(self, service, organization_id=ORGANIZATION):
        return _call(
            handle_read_agent_config,
            service,
            organization_id=organization_id,
            agent="invoice-helper-k3x9",
            caller_agent_id=str(CALLER),
        )

    async def test_read_and_edit_answers_link_the_agent(self, service):
        read = await self._read(service)
        edit = await _call(
            handle_edit_agent_config,
            service,
            organization_id=ORGANIZATION,
            **_edit_args(),
        )

        assert read.content["agent"] == {
            "name": "Invoice helper",
            "id": str(TARGET),
            "slug": "invoice-helper-k3x9",
            "url": self.URL,
        }
        assert edit.content["agent"]["url"] == self.URL

    async def test_the_dispatcher_hands_the_caller_organization_on(self, service):
        result = await dispatch_platform_tool_handler(
            call_ref=READ_AGENT_CONFIG_CALL_REF,
            arguments={"agent": "invoice-helper-k3x9", "caller_agent_id": str(CALLER)},
            headers=None,
            project_id=PROJECT,
            user_id=USER,
            workflows_service=service,
            tracing_service=None,
            run_admission=AsyncMock(),
            organization_id=ORGANIZATION,
            run_deadline=None,
        )

        assert result.content["agent"]["url"] == self.URL

    async def test_no_organization_means_no_link(self, service):
        result = await self._read(service, organization_id=None)

        assert "url" not in result.content["agent"]

    @pytest.mark.parametrize(
        "web_url",
        ["", "cloud.agenta.ai", "https://user:pw@cloud.agenta.ai", "https://a.ai/?x=1"],
        ids=["empty", "no-scheme", "credentials", "query"],
    )
    async def test_an_unusable_web_address_means_no_link(
        self, service, monkeypatch, web_url
    ):
        monkeypatch.setattr(env.agenta, "web_url", web_url)

        result = await self._read(service)

        assert "url" not in result.content["agent"]


class TestCreateAgentRetry:
    """The idempotent create over an in-memory store: a retry after a write that failed part
    of the way finishes the same agent instead of leaving it behind beside a second one."""

    @pytest.fixture
    def store(self, service, workflows):
        variants: dict = {}
        revisions: dict = {}
        failures = {"content": 1}

        async def fetch_workflow(*, project_id, workflow_ref, include_archived=True):
            return workflows.get(workflow_ref.id)

        async def create_workflow(
            *,
            project_id,
            user_id,
            workflow_create,
            workflow_id,
            platform_meta,
            access=None,
        ):
            workflows[workflow_id] = Workflow(
                id=workflow_id,
                **workflow_create.model_dump(exclude={"flags"}),
                access=access,
            )
            return workflows[workflow_id]

        async def fetch_workflow_variant(
            *, project_id, workflow_ref, workflow_variant_ref
        ):
            return variants.get((workflow_ref.id, workflow_variant_ref.slug))

        async def create_workflow_variant(
            *, project_id, user_id, workflow_variant_create
        ):
            variant = WorkflowVariant(
                id=uuid4(),
                slug=workflow_variant_create.slug,
                workflow_id=workflow_variant_create.workflow_id,
            )
            variants[(variant.workflow_id, variant.slug)] = variant
            return variant

        async def fetch_workflow_revision(
            *,
            project_id,
            workflow_ref=None,
            workflow_variant_ref=None,
            workflow_revision_ref=None,
        ):
            if workflow_ref is not None:
                # The calling agent's head: this store holds no revision of it.
                return None
            if workflow_revision_ref is None:
                # The variant's head: its latest revision.
                return next(
                    (
                        revision
                        for (variant_id, _), revision in reversed(revisions.items())
                        if variant_id == workflow_variant_ref.id
                    ),
                    None,
                )
            return revisions.get((workflow_variant_ref.id, workflow_revision_ref.slug))

        async def commit_workflow_revision(
            *, project_id, user_id, workflow_revision_commit, platform_meta, **_
        ):
            commit = workflow_revision_commit
            if commit.data is not None and failures["content"]:
                failures["content"] -= 1
                raise RuntimeError("database went away")
            revision = WorkflowRevision(
                id=uuid4(),
                slug=commit.slug,
                workflow_id=commit.workflow_id,
                workflow_variant_id=commit.workflow_variant_id,
                data=commit.data,
                message=commit.message,
            )
            revisions[(commit.workflow_variant_id, commit.slug)] = revision
            return revision

        service.fetch_workflow = AsyncMock(side_effect=fetch_workflow)
        service.create_workflow = AsyncMock(side_effect=create_workflow)
        service.fetch_workflow_variant = AsyncMock(side_effect=fetch_workflow_variant)
        service.create_workflow_variant = AsyncMock(side_effect=create_workflow_variant)
        service.fetch_workflow_revision = AsyncMock(side_effect=fetch_workflow_revision)
        service.commit_workflow_revision = AsyncMock(
            side_effect=commit_workflow_revision
        )
        return revisions

    async def test_the_calling_run_owner_owns_the_new_agent(
        self, service, store, workflows
    ):
        owner = uuid4()

        async def create():
            return await handle_create_agent(
                arguments={
                    "name": "Invoice helper",
                    "caller_agent_id": str(CALLER),
                    "caller_session_id": SESSION,
                },
                project_id=PROJECT,
                user_id=USER,
                workflows_service=service,
                first_agent_owner_user_id=owner,
            )

        # The store fails the first configured write once; the retry finishes the agent.
        with pytest.raises(RuntimeError):
            await create()
        result = await create()

        assert result.ok, result.content
        # The owner was saved with the artifact, before the write that failed. Without
        # `visibility`, the agent is private to that owner.
        assert service.create_workflow.await_args.kwargs["access"] == AccessPolicy(
            visibility=Visibility.PRIVATE, owner_user_id=owner
        )
        assert result.content["visibility"] == "private"
        service.create_workflow.assert_awaited_once()
        assert workflows[UUID(result.content["agent"]["id"])].access.owner_user_id == (
            owner
        )

    async def test_a_replay_reports_the_stored_visibility(
        self, service, store, workflows
    ):
        owner = uuid4()

        async def create():
            return await handle_create_agent(
                arguments={
                    "name": "Invoice helper",
                    "caller_agent_id": str(CALLER),
                    "caller_session_id": SESSION,
                },
                project_id=PROJECT,
                user_id=USER,
                workflows_service=service,
                first_agent_owner_user_id=owner,
            )

        with pytest.raises(RuntimeError):
            await create()
        first = await create()
        assert first.content["visibility"] == "private"
        # The owner shares the agent with the project, then the same call comes again.
        created_id = UUID(first.content["agent"]["id"])
        workflows[created_id] = workflows[created_id].model_copy(
            update={
                "access": AccessPolicy(
                    visibility=Visibility.PROJECT, owner_user_id=owner
                )
            }
        )

        again = await create()

        assert again.content["agent"]["id"] == first.content["agent"]["id"]
        assert again.content["visibility"] == "project"

    async def test_a_project_agent_is_owned_by_the_run_owner(self, service, store):
        owner = uuid4()

        async def create():
            return await handle_create_agent(
                arguments={
                    "name": "Invoice helper",
                    "visibility": "project",
                    "caller_agent_id": str(CALLER),
                    "caller_session_id": SESSION,
                },
                project_id=PROJECT,
                user_id=USER,
                workflows_service=service,
                first_agent_owner_user_id=owner,
            )

        # The store fails the first configured write once; the retry finishes the agent.
        with pytest.raises(RuntimeError):
            await create()
        result = await create()

        assert result.ok, result.content
        assert service.create_workflow.await_args.kwargs["access"] == AccessPolicy(
            visibility=Visibility.PROJECT, owner_user_id=owner
        )
        assert result.content["visibility"] == "project"

    async def test_the_same_call_after_a_partial_failure_finishes_the_same_agent(
        self, service, store
    ):
        arguments = {
            "name": "Invoice helper",
            "caller_agent_id": str(CALLER),
            "caller_session_id": SESSION,
        }

        # The write of the first configured revision fails: the artifact, the variant and
        # the blank revision are already stored.
        with pytest.raises(RuntimeError):
            await _call(handle_create_agent, service, **arguments)
        service.create_workflow.assert_awaited_once()

        result = await _call(handle_create_agent, service, **arguments)

        assert result.ok, result.content
        service.create_workflow.assert_awaited_once()
        service.create_workflow_variant.assert_awaited_once()
        created_id = service.create_workflow.await_args.kwargs["workflow_id"]
        content = result.content
        assert content["agent"]["id"] == str(created_id)
        assert content["agent"]["slug"] == f"invoice-helper-{created_id.hex[:8]}"
        assert content["base_revision_id"]
        first = next(r for r in store.values() if r.data is not None)
        assert str(first.id) == content["base_revision_id"]
        assert content["revision"]["id"] == str(first.id)
        assert first.message.startswith(f'Created by agent "Support Triage" {CALLER}')

        # The agent is edited after the create.
        edited = WorkflowRevision(
            id=uuid4(), workflow_variant_id=first.workflow_variant_id
        )
        store[(first.workflow_variant_id, "edited")] = edited

        # A third call with the same arguments returns the same agent and its first
        # revision; the next edit starts from the head, not from that first revision.
        again = await _call(handle_create_agent, service, **arguments)
        assert again.content["agent"] == content["agent"]
        assert again.content["revision"] == content["revision"]
        assert again.content["base_revision_id"] == str(edited.id)
        service.create_workflow.assert_awaited_once()

    async def test_a_retry_that_finds_a_now_hidden_agent_reads_and_writes_nothing(
        self, service, store, workflows, hidden
    ):
        # The owner made the agent private between the failed call and the retry.
        arguments = {
            "name": "Invoice helper",
            "description": "Answers invoice questions.",
            "caller_agent_id": str(CALLER),
            "caller_session_id": SESSION,
        }
        scope = AgentReadScope(owner_user_id=USER)
        with pytest.raises(RuntimeError):
            await _call(handle_create_agent, service, **arguments)
        created_id = service.create_workflow.await_args.kwargs["workflow_id"]
        workflows[created_id] = workflows[created_id].model_copy(
            update={"name": "Private payroll agent"}
        )
        hidden.add(created_id)
        commits = service.commit_workflow_revision.await_count

        result = await handle_create_agent(
            arguments=arguments,
            project_id=PROJECT,
            user_id=USER,
            workflows_service=service,
            agent_read_scope=scope,
            first_agent_owner_user_id=USER,
        )

        assert not result.ok
        assert result.content.code == "create_conflict"
        assert result.content.next_step
        answer = result.content.model_dump_json()
        assert "Private payroll agent" not in answer
        assert str(created_id) not in answer
        assert service.query_workflows.await_args.kwargs["read_scope"] == scope
        # An archived agent is never handed back as the result of a create.
        assert service.query_workflows.await_args.kwargs["include_archived"] is False
        assert service.commit_workflow_revision.await_count == commits
        service.create_workflow.assert_awaited_once()
        service.create_workflow_variant.assert_awaited_once()


# --------------------------------------------------------------------------------------
# preview_agent_change: the server preview on the approval card
# --------------------------------------------------------------------------------------


class TestPreviewAgentChange:
    """The runner asks for it when the approval gate of an agent write opens."""

    def _preview(self, service, call_ref, **arguments):
        return handle_preview_agent_change(
            arguments={"call_ref": call_ref, "arguments": arguments},
            project_id=PROJECT,
            user_id=USER,
            workflows_service=service,
        )

    async def test_an_edit_shows_the_old_and_the_new_value_and_saves_nothing(
        self, service
    ):
        service.commit_workflow_revision_checked = AsyncMock()
        result = await self._preview(
            service, EDIT_AGENT_CONFIG_CALL_REF, **_edit_args()
        )

        assert result.ok, result.content
        assert result.content["applies"] is True
        assert result.content["base"] == {"id": str(HEAD), "version": "3"}
        assert result.content["changes"] == [
            {
                "path": INSTRUCTIONS,
                "operation_indexes": [0],
                "kind": "changed",
                "old": "Answer invoice questions.",
                "new": "Answer billing questions.",
            }
        ]
        service.commit_workflow_revision.assert_not_awaited()
        service.commit_workflow_revision_checked.assert_not_awaited()
        assert result.committed_other_agent_revision is False

    async def test_the_card_shows_stored_header_values_masked(self, service):
        head = _head()
        head.data.parameters["agent"]["mcps"] = [
            {
                "name": "search",
                "connection": {
                    "type": "http",
                    "url": "https://mcp.example.com/mcp",
                    "headers": {"X-Api-Key": "stored-key-value"},
                },
            }
        ]
        service.fetch_workflow_revision = AsyncMock(return_value=head)

        result = await self._preview(
            service,
            EDIT_AGENT_CONFIG_CALL_REF,
            **_edit_args(
                operations=[
                    {
                        "operation": "set",
                        "target": ["parameters", "agent", "mcps"],
                        "value": [],
                    }
                ]
            ),
        )

        assert result.ok, result.content
        assert result.content["changes"], result.content
        assert "stored-key-value" not in str(result.content)

    @pytest.mark.parametrize("target_field", ["headers", None])
    async def test_a_replaced_header_value_shows_as_a_change(
        self, service, target_field
    ):
        def servers(key):
            return [
                {
                    "name": "search",
                    "connection": {
                        "type": "http",
                        "url": "https://mcp.example.com/mcp",
                        "headers": {"X-Api-Key": key},
                    },
                }
            ]

        # Another server already holds the new value under the same header name.
        other = servers("new-key-value")[0]
        other["name"] = "other"
        other["connection"]["url"] = "https://other.example.com/mcp"
        head = _head()
        head.data.parameters["agent"]["mcps"] = [*servers("old-key-value"), other]
        service.fetch_workflow_revision = AsyncMock(return_value=head)
        target = ["parameters", "agent", "mcps"]
        value = [*servers("new-key-value"), other]
        if target_field:
            target = [
                "parameters",
                "agent",
                {"list": "mcps", "key": "search"},
                "connection",
                "headers",
            ]
            value = {"X-Api-Key": "new-key-value"}

        result = await self._preview(
            service,
            EDIT_AGENT_CONFIG_CALL_REF,
            **_edit_args(
                operations=[{"operation": "set", "target": target, "value": value}]
            ),
        )

        assert result.ok, result.content
        shown = [c for c in result.content["changes"] if "search" in str(c["path"])]
        assert len(shown) == 1, result.content
        assert "**** (new value)" in str(shown[0]["new"])
        assert "key-value" not in str(result.content)

    async def test_an_operation_that_does_not_apply(self, service):
        result = await self._preview(
            service,
            EDIT_AGENT_CONFIG_CALL_REF,
            **_edit_args(
                operations=[
                    {
                        "operation": "edit_text",
                        "target": INSTRUCTIONS,
                        "edits": [{"old_text": "payroll", "new_text": "billing"}],
                    }
                ]
            ),
        )

        assert result.ok, result.content
        assert result.content["applies"] is False
        assert result.content["operations"][0]["applies"] is False
        assert result.content["operations"][0]["error"]["code"] == "text_not_found"
        service.commit_workflow_revision.assert_not_awaited()

    async def test_a_base_that_is_not_the_head_has_no_preview(self, service):
        result = await self._preview(
            service,
            EDIT_AGENT_CONFIG_CALL_REF,
            **_edit_args(base_revision_id=str(OTHER)),
        )

        assert not result.ok
        assert result.content.code == "revision_conflict"

    async def test_a_hidden_agent_answers_like_one_that_is_not_there(
        self, service, allowed
    ):
        allowed.return_value = False
        result = await self._preview(
            service, EDIT_AGENT_CONFIG_CALL_REF, **_edit_args()
        )

        assert not result.ok
        assert "Answer invoice questions." not in result.content.model_dump_json()
        assert allowed.await_args.kwargs["action"] == Permission.VIEW_WORKFLOWS

    async def test_a_create_with_a_masked_header_value_has_no_preview(self, service):
        result = await self._preview(
            service,
            CREATE_AGENT_CALL_REF,
            name="Copy",
            caller_agent_id=str(CALLER),
            operations=[
                {
                    "operation": "set",
                    "target": ["parameters", "agent", "mcps"],
                    "value": [
                        {
                            "name": "search",
                            "connection": {
                                "type": "http",
                                "url": "https://mcp.example.com/mcp",
                                "headers": {"X-Api-Key": "****"},
                            },
                        }
                    ],
                }
            ],
        )

        assert result.content.code == "header_value_hidden", result.content

    async def test_a_create_is_previewed_on_the_new_agent_template(self, service):
        result = await self._preview(
            service,
            CREATE_AGENT_CALL_REF,
            name="Invoice helper",
            operations=[
                {
                    "operation": "set",
                    "target": INSTRUCTIONS,
                    "value": "Answer invoice questions.",
                }
            ],
            caller_agent_id=str(CALLER),
            caller_session_id=SESSION,
        )

        assert result.ok, result.content
        # The template's long placeholder text, replaced: a diff, not two values.
        (change,) = result.content["changes"]
        assert change["path"] == INSTRUCTIONS
        assert "+Answer invoice questions." in change["diff"]
        template = new_agent_revision_data()["parameters"]["agent"]
        first_line = template["instructions"]["agents_md"].splitlines()[0]
        assert f"-{first_line}" in change["diff"]
        assert "base" not in result.content
        service.commit_workflow_revision.assert_not_awaited()

    async def test_a_create_without_operations_previews_the_template(self, service):
        # `operations` is optional on a create: the template is saved as it is.
        result = await self._preview(
            service,
            CREATE_AGENT_CALL_REF,
            name="Invoice helper",
            caller_agent_id=str(CALLER),
            caller_session_id=SESSION,
        )

        assert result.ok, result.content
        assert result.content == {"applies": True, "operations": [], "changes": []}

    async def test_a_create_preview_does_not_list_the_callers_model(self, service):
        # The save gives the new agent the caller's model; the card shows only the call's
        # own changes, on a base that already has it.
        service.fetch_workflow_revision.return_value = _caller_with_model()

        result = await self._preview(
            service,
            CREATE_AGENT_CALL_REF,
            name="Invoice helper",
            caller_agent_id=str(CALLER),
            caller_session_id=SESSION,
        )

        assert result.ok, result.content
        assert result.content == {"applies": True, "operations": [], "changes": []}

    async def test_another_tool_is_refused(self, service):
        result = await self._preview(service, "tools.agenta.commit_revision")

        assert not result.ok
        assert result.content.code == "invalid_arguments"

    def test_it_reads_like_read_agent_config(self):
        registration = PLATFORM_TOOL_HANDLERS[PREVIEW_AGENT_CHANGE_CALL_REF]
        assert registration.elevated_permission == Permission.VIEW_WORKFLOWS
        assert registration.needs_agent_read_scope is True
