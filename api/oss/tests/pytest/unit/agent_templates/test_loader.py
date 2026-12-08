from contextlib import asynccontextmanager
from pathlib import Path
from uuid import uuid4

from types import SimpleNamespace

import pytest

from agenta.sdk.agents import SkillTemplate

from oss.src.core.agent_templates.compiler import TemplateCompiler
from oss.src.core.agent_templates.dtos import (
    InternalTemplateSource,
    ResolvedTemplateSource,
    SessionFileTemplateSource,
    SkipTemplateChoice,
    TemplateLoadCommand,
    TemplateSourcePin,
)
from oss.src.core.agent_templates.exceptions import (
    TemplateAgentNeedsSetup,
    TemplateCreateConflict,
    TemplatePackageInvalid,
    TemplateSkillCreationFailed,
    TemplateSourceDigestMismatch,
    TemplateSourceInvalid,
    TemplateSourceNotFound,
)
from oss.src.core.sessions.starts.types import SessionStartRejected
from oss.src.core.agent_templates.loader import (
    AgentTemplateLoader,
    template_request_fingerprint,
)
from oss.src.core.agent_templates.models import (
    ParsedTemplateAgent,
    ParsedTemplatePackage,
    ParsedWorkspace,
    ParsedWorkspaceFile,
    TemplateBindingPlan,
)
from oss.src.core.agent_templates.provenance import (
    create_request_meta,
    merge_platform_meta,
    read_create_request,
    read_template_origin,
)
from oss.src.core.sessions.starts.dtos import SessionStartResult
from oss.src.core.sharing.dtos import AgentReadScope
from oss.src.core.shared.idempotency import resource_identity, request_key_hash
from oss.src.core.skills.dtos import InstalledSkillRef, SkillCreated
from oss.src.core.workflows.dtos import (
    SimpleWorkflow,
    SimpleWorkflowCreateResult,
    WorkflowRevisionData,
)
from oss.src.core.workflows.types import AgentReferenceUnresolved
from oss.tests.pytest.utils.principals import make_envelope


PROJECT_ID = uuid4()
USER_ID = uuid4()


def _base_revision() -> WorkflowRevisionData:
    return WorkflowRevisionData(
        uri="agenta:workflow:agent:v0",
        parameters={
            "agent": {
                "instructions": {"agents_md": "Old instructions"},
                "llm": {"model": "openai/gpt-5"},
                "harness": {"kind": "pi_core"},
                "runner": {"kind": "sidecar", "permissions": {"default": "allow"}},
                "sandbox": {"kind": "local"},
                "tools": [],
                "skills": [],
                "mcps": [],
            }
        },
    )


def _command(*, request_key="request-1", initial_message="Please set yourself up."):
    return TemplateLoadCommand(
        source=InternalTemplateSource(key="sample"),
        base_revision=_base_revision(),
        initial_message=initial_message,
        request_key=request_key,
    )


def _resolved() -> ResolvedTemplateSource:
    return ResolvedTemplateSource(
        source=InternalTemplateSource(key="sample"),
        root=Path("/tmp/sample"),
        version="1.0.0",
        digest="sha256:" + "1" * 64,
    )


def _package() -> ParsedTemplatePackage:
    return ParsedTemplatePackage(
        source=InternalTemplateSource(key="sample"),
        version="1.0.0",
        digest="sha256:" + "1" * 64,
        agent=ParsedTemplateAgent(
            key="sample",
            name="Sample agent",
            description="Does sample work.",
            instructions="# Sample agent\n\nFollow the saved rules.",
            setup="Ask for the target profile.",
        ),
        skills=[
            SkillTemplate(
                name="prospect-research",
                description="Research one prospect.",
                body="Find public evidence and cite it.",
            )
        ],
        workspace=ParsedWorkspace(
            directories=["reports"],
            files=[
                ParsedWorkspaceFile(
                    source="files/target-profile.md",
                    path="target-profile.md",
                    content=b"# Target profile\n",
                )
            ],
        ),
    )


class _Resolver:
    def __init__(self, events):
        self.events = events
        self.current = _resolved()
        self.snapshots = {
            (self.current.version, self.current.digest): self.current,
        }
        self.pins = []
        self.unavailable = False

    async def resolve(self, *, source, pin=None):
        self.events.append("source")
        self.pins.append(pin)
        if self.unavailable:
            raise TemplateSourceNotFound("unavailable")
        if pin is None:
            return self.current
        if (pin.version, pin.digest) not in self.snapshots:
            raise TemplateSourceDigestMismatch(self.current.key, pin.version)
        return self.snapshots[(pin.version, pin.digest)]

    @asynccontextmanager
    async def open(self, *, project_id, source, pin=None):
        yield await self.resolve(source=source, pin=pin)


class _Parser:
    def __init__(self, events, *, error=None):
        self.events = events
        self.error = error

    def parse(self, resolved):
        self.events.append("parse")
        if self.error:
            raise self.error
        return _package()


class _Bindings:
    def __init__(self, events, *, error=None):
        self.events = events
        self.error = error

    async def resolve(self, *, project_id, package, choices):
        self.events.append("bindings")
        if self.error:
            raise self.error
        return TemplateBindingPlan()


class _Skills:
    def __init__(self, events, *, fail=False):
        self.events = events
        self.fail = fail
        self.records = {}

    def plan_idempotent_skill_ref(
        self, *, project_id, namespace, request_key, skill_name
    ):
        self.events.append("plan-skill")
        workflow_id = resource_identity(
            project_id, namespace, request_key, f"skill:{skill_name}"
        )
        return InstalledSkillRef(
            name=skill_name,
            workflow_id=workflow_id,
            workflow_slug=f"{skill_name}-{workflow_id.hex[:8]}",
        )

    async def create_skill_idempotent(
        self,
        *,
        project_id,
        user_id,
        namespace,
        request_key,
        request_fingerprint,
        skill,
    ):
        self.events.append("skill")
        if self.fail:
            return SkillCreated()
        workflow_id = resource_identity(
            project_id, namespace, request_key, f"skill:{skill['name']}"
        )
        planned = InstalledSkillRef(
            name=skill["name"],
            workflow_id=workflow_id,
            workflow_slug=f"{skill['name']}-{workflow_id.hex[:8]}",
        )
        key = (project_id, namespace, request_key, skill["name"])
        if key not in self.records:
            self.records[key] = SkillCreated(
                workflow_id=str(planned.workflow_id),
                slug=planned.workflow_slug,
                revision_id=str(uuid4()),
            )
        return self.records[key]


class _SimpleWorkflows:
    def __init__(self, events):
        self.events = events
        self.records = {}
        self.create_calls = 0
        self.access_calls = []
        # Agents the caller's read scope hides (on a retry).
        self.hidden = set()

    async def fetch_idempotent_root(
        self, *, project_id, namespace, request_key, component
    ):
        workflow_id = resource_identity(project_id, namespace, request_key, component)
        return self.records.get(workflow_id)

    async def fetch_idempotent_created(
        self, *, project_id, namespace, request_key, component
    ):
        return await self.fetch_idempotent_root(
            project_id=project_id,
            namespace=namespace,
            request_key=request_key,
            component=component,
        )

    async def create_idempotent(
        self,
        *,
        project_id,
        user_id,
        namespace,
        request_key,
        request_fingerprint,
        component,
        simple_workflow_create,
        trusted_meta=None,
        access=None,
        first_agent_owner_user_id=None,
        read_scope=None,
    ):
        self.events.append("workflow")
        self.create_calls += 1
        self.access_calls.append((access, first_agent_owner_user_id))
        workflow_id = resource_identity(project_id, namespace, request_key, component)
        replayed = workflow_id in self.records
        if replayed and read_scope is not None and workflow_id in self.hidden:
            raise AgentReferenceUnresolved()
        if not replayed:
            metadata = merge_platform_meta(
                None,
                trusted_meta,
                create_request_meta(
                    key_hash=request_key_hash(request_key),
                    request_fingerprint=request_fingerprint,
                ),
            )
            self.records[workflow_id] = SimpleWorkflow(
                id=workflow_id,
                slug=f"{simple_workflow_create.slug}-{workflow_id.hex[:8]}",
                name=simple_workflow_create.name,
                description=simple_workflow_create.description,
                flags=simple_workflow_create.flags,
                meta=metadata,
                data=simple_workflow_create.data,
                variant_id=uuid4(),
                revision_id=uuid4(),
            )
        return SimpleWorkflowCreateResult(
            workflow=self.records[workflow_id],
            replayed=replayed,
        )


class _Mounts:
    def __init__(self, events, *, fail_once=False):
        self.events = events
        self.fail_once = fail_once
        self.calls = []
        # The drive the load's first commit created; None when the template opted out.
        self.created_drive = SimpleNamespace(id=uuid4())

    async def fetch_agent_drive(self, *, project_id, artifact_id):
        return self.created_drive

    async def materialize_entries_if_absent(self, **kwargs):
        self.events.append("workspace")
        self.calls.append(kwargs)
        if self.fail_once:
            self.fail_once = False
            raise RuntimeError("injected workspace failure")


class _Starts:
    def __init__(self, events, *, fail_once=False):
        self.events = events
        self.fail_once = bool(fail_once)
        self.fail_once_with = fail_once
        self.calls = []
        self.result = None
        self.started = {}

    async def fetch_started(self, *, project_id, request_key):
        started = self.started.get((project_id, request_key))
        return started.model_copy(update={"replayed": True}) if started else None

    # Who may resume a completed start: (envelope, session_id, workflow_id) -> raise.
    refuse_replay = None
    replay_checks: list = []

    async def admit_replay(self, *, envelope, session_id, workflow_id):
        self.replay_checks.append((envelope, session_id, workflow_id))
        if self.refuse_replay is not None:
            self.refuse_replay(envelope, session_id, workflow_id)

    async def start_once(self, **kwargs):
        self.events.append("session")
        self.calls.append(kwargs)
        if self.fail_once:
            self.fail_once = False
            if isinstance(self.fail_once_with, Exception):
                raise self.fail_once_with
            raise RuntimeError("injected session failure")
        if self.result is None:
            self.result = SessionStartResult(
                session_id=str(uuid4()),
                execution_id=str(uuid4()),
                input_id=uuid4(),
                replayed=False,
            )
        else:
            self.result = self.result.model_copy(update={"replayed": True})
        self.started[(kwargs["project_id"], kwargs["request_key"])] = self.result
        return self.result


def _loader(
    *,
    parser_error=None,
    binding_error=None,
    skill_fail=False,
    mount_fail_once=False,
    start_fail_once=False,
):
    events = []
    skills = _Skills(events, fail=skill_fail)
    workflows = _SimpleWorkflows(events)
    resolver = _Resolver(events)
    mounts = _Mounts(events, fail_once=mount_fail_once)
    starts = _Starts(events, fail_once=start_fail_once)
    loader = AgentTemplateLoader(
        source_resolver=resolver,
        package_parser=_Parser(events, error=parser_error),
        binding_resolver=_Bindings(events, error=binding_error),
        compiler=TemplateCompiler(),
        skills_service=skills,
        simple_workflows_service=workflows,
        mounts_service=mounts,
        session_starts_service=starts,
    )
    return loader, events, skills, workflows, resolver, mounts, starts


@pytest.mark.asyncio
async def test_prepare_finishes_preflight_then_creates_agent_before_skills():
    loader, events, skills, workflows, _, _, _ = _loader()

    result = await loader.prepare(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_command(),
    )

    assert events == [
        "source",
        "parse",
        "bindings",
        "plan-skill",
        "workflow",
        "skill",
    ]
    assert result.workflow_id
    assert result.variant_id
    assert result.revision_id
    assert result.replayed is False
    assert "Template-supplied setup guidance" in result.first_message
    assert len(skills.records) == 1
    workflow = next(iter(workflows.records.values()))
    assert workflow.flags.is_application is True
    assert workflow.flags.is_evaluator is False
    assert workflow.flags.is_snippet is False
    agent = workflow.data.parameters["agent"]
    assert agent["instructions"]["agents_md"].startswith("# Sample agent")
    assert agent["skills"][0]["@ag.embed"]["@ag.references"]["workflow"]["slug"]
    assert read_template_origin(workflow.meta)["key"] == "sample"
    assert read_create_request(workflow.meta)["request_fingerprint"].startswith(
        "sha256:"
    )


@pytest.mark.asyncio
async def test_source_or_package_failure_leaves_no_resources():
    error = TemplatePackageInvalid("bad_package", "bad package")
    loader, events, skills, workflows, _, _, _ = _loader(parser_error=error)

    with pytest.raises(TemplatePackageInvalid):
        await loader.prepare(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=_command(),
        )

    assert events == ["source", "parse"]
    assert not skills.records
    assert not workflows.records


@pytest.mark.asyncio
async def test_binding_validation_failure_happens_before_skill_or_agent_writes():
    error = TemplatePackageInvalid("bad_choice", "bad choice")
    loader, events, skills, workflows, _, _, _ = _loader(binding_error=error)

    with pytest.raises(TemplatePackageInvalid):
        await loader.prepare(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=_command(),
        )

    assert events == ["source", "parse", "bindings"]
    assert not skills.records
    assert not workflows.records


@pytest.mark.asyncio
async def test_native_configuration_validation_happens_before_resource_writes():
    loader, events, skills, workflows, _, _, _ = _loader()
    command = _command().model_copy(
        update={"base_revision": WorkflowRevisionData(parameters={})}
    )

    with pytest.raises(TemplatePackageInvalid, match="ordinary agent configuration"):
        await loader.prepare(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=command,
        )

    assert events == ["source", "parse", "bindings", "plan-skill"]
    assert not skills.records
    assert not workflows.records


@pytest.mark.asyncio
async def test_skill_failure_leaves_only_the_recoverable_agent_root():
    loader, events, _, workflows, _, _, _ = _loader(skill_fail=True)

    with pytest.raises(TemplateSkillCreationFailed):
        await loader.prepare(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=_command(),
        )

    assert events == [
        "source",
        "parse",
        "bindings",
        "plan-skill",
        "workflow",
        "skill",
    ]
    assert len(workflows.records) == 1


@pytest.mark.asyncio
async def test_same_key_replay_uses_stored_source_pin_without_duplicates():
    loader, _, skills, workflows, resolver, _, _ = _loader()
    command = _command()

    first = await loader.prepare(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=command,
    )
    resolver.current = ResolvedTemplateSource(
        source=InternalTemplateSource(key="sample"),
        root=Path("/tmp/sample-v2"),
        version="2.0.0",
        digest="sha256:" + "2" * 64,
    )
    second = await loader.prepare(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=command,
    )

    assert first.workflow_id == second.workflow_id
    assert second.replayed is True
    assert second.resolved_source.digest == "sha256:" + "1" * 64
    assert resolver.pins[-1].digest == "sha256:" + "1" * 64
    assert len(skills.records) == 1
    assert len(workflows.records) == 1
    assert workflows.create_calls == 2


@pytest.mark.asyncio
async def test_same_key_with_changed_payload_conflicts_before_new_writes():
    loader, _, skills, workflows, resolver, _, _ = _loader()

    await loader.prepare(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_command(),
    )
    with pytest.raises(TemplateCreateConflict):
        await loader.prepare(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=_command(initial_message="Use different setup text."),
        )

    assert len(skills.records) == 1
    assert len(workflows.records) == 1
    assert workflows.create_calls == 1
    assert len(resolver.pins) == 1


@pytest.mark.asyncio
async def test_different_request_keys_create_distinct_agents():
    loader, _, skills, workflows, _, _, _ = _loader()

    first = await loader.prepare(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_command(request_key="request-1"),
    )
    second = await loader.prepare(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_command(request_key="request-2"),
    )

    assert first.workflow_id != second.workflow_id
    assert len(workflows.records) == 2
    assert len(skills.records) == 2


@pytest.mark.asyncio
async def test_load_materializes_workspace_before_starting_the_session():
    loader, events, _, _, _, mounts, starts = _loader()

    result = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_command(),
        envelope=make_envelope(),
    )

    assert events == [
        "source",
        "parse",
        "bindings",
        "plan-skill",
        "workflow",
        "skill",
        "workspace",
        "session",
    ]
    assert mounts.calls[0]["directories"] == ["reports"]
    assert mounts.calls[0]["files"][0].path == "target-profile.md"
    assert mounts.calls[0]["files"][0].content == b"# Target profile\n"
    assert starts.calls[0]["workflow_id"] == result.workflow_id
    assert starts.calls[0]["revision_id"] == result.revision_id
    assert starts.calls[0]["request_key"].endswith(":first-message:sha256:" + "1" * 64)
    assert result.replayed is False


@pytest.mark.asyncio
async def test_workspace_failure_prevents_handoff_and_retry_recovers():
    loader, _, skills, workflows, _, mounts, starts = _loader(mount_fail_once=True)

    with pytest.raises(RuntimeError, match="workspace failure"):
        await loader.load(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=_command(),
            envelope=make_envelope(),
        )
    assert starts.calls == []

    result = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_command(),
        envelope=make_envelope(),
    )

    assert result.replayed is True
    assert len(workflows.records) == 1
    assert len(skills.records) == 1
    assert len(mounts.calls) == 2
    assert len(starts.calls) == 1


@pytest.mark.asyncio
async def test_session_failure_retries_after_all_resources_without_duplicates():
    loader, _, skills, workflows, _, mounts, starts = _loader(start_fail_once=True)

    with pytest.raises(RuntimeError, match="session failure"):
        await loader.load(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=_command(),
            envelope=make_envelope(),
        )
    result = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_command(),
        envelope=make_envelope(),
    )

    assert result.replayed is True
    assert len(workflows.records) == 1
    assert len(skills.records) == 1
    assert len(mounts.calls) == 2
    assert len(starts.calls) == 2


@pytest.mark.asyncio
async def test_a_model_that_needs_setup_names_the_created_agent_and_a_retry_starts_it():
    """#8758: the first turn is refused because the model needs setup. The load answers
    that, with the agent it created, and the same request starts the turn afterwards."""
    rejected = SessionStartRejected(
        session_id="session-1",
        failure_code="agent_needs_setup",
        failure_details={"requirements": [{"kind": "model"}]},
    )
    loader, _, skills, workflows, _, _, starts = _loader(start_fail_once=rejected)

    with pytest.raises(TemplateAgentNeedsSetup) as raised:
        await loader.load(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=_command(),
            envelope=make_envelope(),
        )
    result = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_command(),
        envelope=make_envelope(),
    )

    assert raised.value.code == "agent_needs_setup"
    assert raised.value.details["requirements"] == [{"kind": "model"}]
    assert raised.value.details["workflow_id"] == str(result.workflow_id)
    assert raised.value.details["revision_id"] == str(result.revision_id)
    assert raised.value.details["session_id"] == "session-1"
    assert len(workflows.records) == 1
    assert len(skills.records) == 1
    assert len(starts.calls) == 2


@pytest.mark.asyncio
async def test_any_other_refused_start_keeps_its_start_error():
    rejected = SessionStartRejected(session_id="session-1", failure_code="other")
    loader, *_ = _loader(start_fail_once=rejected)

    with pytest.raises(SessionStartRejected):
        await loader.load(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=_command(),
            envelope=make_envelope(),
        )


@pytest.mark.asyncio
async def test_load_replay_pins_source_and_returns_same_public_ids():
    loader, _, _, _, resolver, _, _ = _loader()
    command = _command()

    first = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=command,
        envelope=make_envelope(),
    )
    resolver.current = ResolvedTemplateSource(
        source=InternalTemplateSource(key="sample"),
        root=Path("/tmp/sample-v2"),
        version="2.0.0",
        digest="sha256:" + "2" * 64,
    )
    replay = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=command,
        envelope=make_envelope(),
    )

    assert replay.replayed is True
    assert replay.model_dump(exclude={"replayed"}) == first.model_dump(
        exclude={"replayed"}
    )
    # A completed load replays from stored records and never rereads its source.
    assert resolver.pins == [None]


def test_request_fingerprint_normalizes_choice_order():
    choices = [
        SkipTemplateChoice(connection_key="b", kind="skip"),
        SkipTemplateChoice(connection_key="a", kind="skip"),
    ]
    left = _command().model_copy(update={"connection_choices": choices})
    right = _command().model_copy(
        update={"connection_choices": list(reversed(choices))}
    )

    assert template_request_fingerprint(left) == template_request_fingerprint(right)
    padded = _command(initial_message="  Please set yourself up.  ")
    assert template_request_fingerprint(padded) == template_request_fingerprint(
        _command()
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("enabled", [False, True])
async def test_first_message_display_and_run_only_build_kit(enabled):
    loader, _, _, workflows, _, _, starts = _loader()
    command = _command(initial_message="Create my checklist.").model_copy(
        update={
            "ui_build_kit_enabled": enabled,
            "ui_disabled_ops": ["create_schedule"],
            "ui_op_permissions": {"remove_schedule": "ask"},
        }
    )
    await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=command,
        envelope=make_envelope(),
    )
    saved = next(iter(workflows.records.values())).data.parameters["agent"]
    assert len(saved["skills"]) == 1
    assert not any(t.get("name") == "Request input" for t in saved["tools"])
    call = starts.calls[0]
    assert call["message"].display_content == "Create my checklist."
    assert "Ask for the target profile." in call["message"].content
    assert "Template-supplied setup guidance" in call["message"].content
    if enabled:
        agent = call["parameters"]["agent"]
        ops = {t.get("op") for t in agent["tools"]}
        assert any(t.get("name") == "Request input" for t in agent["tools"])
        assert "create_schedule" not in ops
        assert (
            next(t for t in agent["tools"] if t.get("op") == "remove_schedule")[
                "permission"
            ]
            == "ask"
        )
        assert all(t.get("op") != "remove_schedule" for t in saved["tools"])
        skill_names = [
            skill.get("name")
            or skill["@ag.embed"]["@ag.references"]["workflow"]["slug"]
            for skill in agent["skills"]
        ]
        assert len(skill_names) == 4
        assert skill_names[-3:] == ["build-an-agent", "agenta-apps", "create-template"]
    else:
        assert call["parameters"] is None


@pytest.mark.asyncio
async def test_staged_attachment_is_copied_to_started_session_before_dispatch():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from oss.src.core.sessions.starts.service import SessionStartsService

    loader, _, _, _, _, _, starts = _loader()
    source_id, copied_id = uuid4(), uuid4()
    attachments = AsyncMock()
    attachments.fetch_attachment_content.return_value = SimpleNamespace(
        attachment=SimpleNamespace(
            id=source_id, filename="brief.txt", media_type="text/plain"
        ),
        data=b"Source facts",
    )
    attachments.create_attachment.return_value = SimpleNamespace(
        id=copied_id,
        filename="brief.txt",
        media_type="text/plain",
        size=12,
    )
    loader._attachments_service = attachments
    command = _command().model_copy(
        update={"staging_session_id": "staging", "attachment_ids": [source_id]}
    )
    await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=command,
        envelope=make_envelope(),
    )
    attachments.fetch_attachment_content.assert_awaited_once_with(
        project_id=PROJECT_ID,
        session_id="staging",
        attachment_id=source_id,
    )
    start = starts.calls[0]
    assert attachments.create_attachment.await_args.kwargs[
        "session_id"
    ] == SessionStartsService.session_id_for(
        project_id=PROJECT_ID,
        request_key=start["request_key"],
    )
    assert start["message"].to_wire()["content"][-1]["attachmentId"] == str(copied_id)
    assert start["message"].display_content == command.initial_message


@pytest.mark.asyncio
async def test_foreign_or_missing_staged_attachment_fails_before_resource_creation():
    from unittest.mock import AsyncMock
    from oss.src.core.sessions.attachments.types import AttachmentNotFound

    loader, events, _, _, _, _, starts = _loader()
    attachment_id = uuid4()
    loader._attachments_service = AsyncMock()
    loader._attachments_service.fetch_attachment_content.side_effect = (
        AttachmentNotFound(attachment_id=attachment_id)
    )
    command = _command().model_copy(
        update={"staging_session_id": "foreign", "attachment_ids": [attachment_id]}
    )
    with pytest.raises(TemplatePackageInvalid, match="unavailable"):
        await loader.load(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=command,
            envelope=make_envelope(),
        )
    assert events == []
    assert starts.calls == []


def test_permission_fingerprint_preserves_legacy_retries(monkeypatch):
    from oss.src.core.agent_templates import loader as module

    captured = []

    def capture(data):
        captured.append(data)
        return "fingerprint"

    monkeypatch.setattr(module, "request_fingerprint", capture)
    command = _command()
    module.template_request_fingerprint(command)
    assert "ui_op_permissions" not in captured[-1]
    module.template_request_fingerprint(
        command.model_copy(update={"ui_op_permissions": {"create_schedule": "ask"}})
    )
    assert captured[-1]["ui_op_permissions"] == {"create_schedule": "ask"}


def _session_file_command(*, pin=True, initial_message="Please set yourself up."):
    return TemplateLoadCommand(
        source=SessionFileTemplateSource(
            session_id="chat-session",
            path="templates/sample.zip",
            pin=(
                TemplateSourcePin(version="1.0.0", digest="sha256:" + "1" * 64)
                if pin
                else None
            ),
        ),
        base_revision=_base_revision(),
        initial_message=initial_message,
        request_key="archive-request",
    )


def _archive_loader(**kwargs):
    loader, events, skills, workflows, resolver, mounts, starts = _loader(**kwargs)
    resolver.current = ResolvedTemplateSource(
        source=_session_file_command().source,
        root=Path("/tmp/staged"),
        version="1.0.0",
        digest="sha256:" + "1" * 64,
        package_key="shared-seo",
    )
    resolver.snapshots = {
        (resolver.current.version, resolver.current.digest): resolver.current
    }
    return loader, events, skills, workflows, resolver, mounts, starts


@pytest.mark.asyncio
async def test_session_file_load_requires_the_validation_pin_before_any_write():
    loader, events, _, workflows, _, _, _ = _archive_loader()

    with pytest.raises(TemplateSourceInvalid) as error:
        await loader.load(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=_session_file_command(pin=False),
            envelope=make_envelope(),
        )

    assert error.value.code == "template_source_pin_required"
    assert events == []
    assert workflows.records == {}


@pytest.mark.asyncio
async def test_archive_load_records_package_origin_and_uses_its_key():
    loader, _, _, workflows, _, _, _ = _archive_loader()

    result = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_session_file_command(),
        envelope=make_envelope(),
    )

    [workflow] = workflows.records.values()
    assert workflow.slug.startswith("shared-seo-")
    assert result.workflow_slug == workflow.slug
    assert read_template_origin(workflow.meta) == {
        "kind": "session_file",
        "key": "shared-seo",
        "version": "1.0.0",
        "digest": "sha256:" + "1" * 64,
    }


@pytest.mark.asyncio
async def test_completed_archive_replay_needs_no_source():
    loader, _, skills, workflows, resolver, mounts, starts = _archive_loader()
    command = _session_file_command()
    first = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=command,
        envelope=make_envelope(),
    )

    resolver.unavailable = True
    replay = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=command,
        envelope=make_envelope(),
    )

    assert replay.replayed is True
    assert replay.model_dump(exclude={"replayed"}) == first.model_dump(
        exclude={"replayed"}
    )
    assert len(resolver.pins) == 1
    assert len(workflows.records) == 1
    assert len(skills.records) == 1
    assert len(mounts.calls) == 1
    assert len(starts.calls) == 1


@pytest.mark.asyncio
async def test_completed_request_with_changed_payload_conflicts_without_source():
    loader, _, _, workflows, resolver, _, starts = _archive_loader()
    await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_session_file_command(),
        envelope=make_envelope(),
    )

    for changed in (
        _session_file_command(initial_message="Something else."),
        _session_file_command().model_copy(
            update={
                "source": SessionFileTemplateSource(
                    session_id="chat-session",
                    path="templates/sample.zip",
                    pin=TemplateSourcePin(version="1.0.0", digest="sha256:" + "3" * 64),
                )
            }
        ),
        _session_file_command().model_copy(
            update={
                "connection_choices": [
                    SkipTemplateChoice(connection_key="mail", kind="skip")
                ]
            }
        ),
    ):
        with pytest.raises(TemplateCreateConflict):
            await loader.load(
                project_id=PROJECT_ID,
                user_id=USER_ID,
                command=changed,
                envelope=make_envelope(),
            )

    assert len(resolver.pins) == 1
    assert len(workflows.records) == 1
    assert len(starts.calls) == 1


@pytest.mark.asyncio
async def test_interrupted_archive_load_recovers_only_with_the_stored_bytes():
    loader, _, skills, workflows, resolver, mounts, starts = _archive_loader(
        start_fail_once=True
    )
    command = _session_file_command()
    with pytest.raises(RuntimeError, match="session failure"):
        await loader.load(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=command,
            envelope=make_envelope(),
        )

    # The file changed after the interruption: recovery refuses the new bytes.
    stored = resolver.snapshots
    resolver.snapshots = {}
    with pytest.raises(TemplateSourceDigestMismatch):
        await loader.load(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=command,
            envelope=make_envelope(),
        )
    assert resolver.pins[-1].digest == "sha256:" + "1" * 64

    # With the pinned bytes back, the same key finishes without duplicates.
    resolver.snapshots = stored
    result = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=command,
        envelope=make_envelope(),
    )

    assert result.replayed is True
    assert len(workflows.records) == 1
    assert len(skills.records) == 1
    assert len(starts.calls) == 2


@pytest.mark.asyncio
async def test_load_forwards_the_route_policy_to_the_agent_create():
    from oss.src.core.sharing.dtos import AccessPolicy, Visibility

    loader, _, _, workflows, _, _, _ = _loader()
    policy = AccessPolicy(visibility=Visibility.PROJECT, owner_user_id=USER_ID)

    await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_command(),
        envelope=make_envelope(),
        access=policy,
        first_agent_owner_user_id=USER_ID,
    )

    assert workflows.access_calls == [(policy, USER_ID)]


@pytest.mark.asyncio
async def test_load_forwards_the_session_policy_to_the_session_start():
    from oss.src.core.sharing.dtos import AccessPolicy, Visibility

    loader, _, _, _, _, _, starts = _loader()
    session_access = AccessPolicy(visibility=Visibility.PROJECT, owner_user_id=USER_ID)

    await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_command(),
        envelope=make_envelope(),
        session_access=session_access,
    )

    assert starts.calls[0]["access"] == session_access


def _hidden_refusal():
    from oss.src.core.access.dtos import Decision, DecisionReason
    from oss.src.core.sharing.types import AdmissionDenied

    return AdmissionDenied(
        decision=Decision(allowed=False, reason=DecisionReason.RESOURCE_DENIED),
        readable=False,
        boundary="template_start",
    )


@pytest.mark.asyncio
async def test_a_completed_replay_is_checked_before_it_returns_stored_ids():
    """Codex spec check finding 2: a completed load replays from stored records keyed
    by project and request key only. Another member with the same key and payload, or a
    former owner after a transfer made the agent private to someone else, must not get
    the stored workflow and session ids: the replay is admitted (session and agent)
    before it returns."""
    from oss.src.core.sharing.types import AdmissionDenied

    loader, _, _, workflows, _, _, starts = _loader()
    starts.replay_checks = []
    command = _command()
    alice = make_envelope()
    first = await loader.load(
        project_id=PROJECT_ID, user_id=USER_ID, command=command, envelope=alice
    )

    # The owner's own replay is admitted and returns the stored ids.
    replay = await loader.load(
        project_id=PROJECT_ID, user_id=USER_ID, command=command, envelope=alice
    )
    assert replay.replayed is True
    assert starts.replay_checks[-1] == (alice, first.session_id, first.workflow_id)

    # Another caller (or the former owner after the transfer) is refused: nothing of
    # the stored load comes back, and nothing new is created.
    def refuse(envelope, session_id, workflow_id):
        raise _hidden_refusal()

    starts.refuse_replay = refuse
    created_before = len(workflows.records)
    with pytest.raises(AdmissionDenied):
        await loader.load(
            project_id=PROJECT_ID,
            user_id=uuid4(),
            command=command,
            envelope=make_envelope(),
        )
    assert len(workflows.records) == created_before


@pytest.mark.asyncio
async def test_load_writes_files_only_into_a_drive_created_by_the_load():
    loader, _, _, _, _, mounts, starts = _loader()
    result = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_command(),
        envelope=make_envelope(),
    )
    assert mounts.calls[0]["mount"] is mounts.created_drive
    assert result.skipped_files == []


@pytest.mark.asyncio
async def test_load_skips_the_files_when_the_template_names_its_home():
    loader, events, _, _, _, mounts, starts = _loader()
    mounts.created_drive = None
    result = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_command(),
        envelope=make_envelope(),
    )
    assert mounts.calls == []
    assert "workspace" not in events
    assert result.skipped_files == ["target-profile.md"]
    assert len(starts.calls) == 1


def _create_only_command(**kwargs):
    return _command(**kwargs).model_copy(update={"create_only": True})


@pytest.mark.asyncio
async def test_create_only_creates_agent_and_files_without_a_session():
    loader, events, skills, workflows, _, mounts, starts = _loader()

    result = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_create_only_command(),
        envelope=make_envelope(),
    )

    assert events == [
        "source",
        "parse",
        "bindings",
        "plan-skill",
        "workflow",
        "skill",
        "workspace",
    ]
    assert starts.calls == []
    assert len(workflows.records) == 1
    assert len(skills.records) == 1
    assert mounts.calls[0]["files"][0].path == "target-profile.md"
    assert result.workflow_id in workflows.records
    assert result.session_id is None
    assert result.execution_id is None
    assert result.input_id is None
    assert result.replayed is False
    assert result.first_message is not None
    assert result.first_message.display_content == "Please set yourself up."
    sections = result.first_message.content.split("\n\n")
    assert sections[0] == "Please set yourself up."
    assert sections[1].startswith('Agenta created the agent "Sample agent"')
    assert sections[2].startswith("Template-supplied setup guidance:")


@pytest.mark.asyncio
async def test_create_only_message_is_not_stored_in_the_agent():
    # The builder gets the "created the agent" line; the agent's own config does not.
    loader, _, _, workflows, _, _, _ = _loader()

    await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_create_only_command(),
        envelope=make_envelope(),
    )

    (workflow,) = workflows.records.values()
    assert "Agenta created the agent" not in workflow.data.model_dump_json()


@pytest.mark.asyncio
async def test_create_only_retry_replays_the_same_agent():
    loader, _, skills, workflows, _, _, starts = _loader()

    first = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_create_only_command(),
        envelope=make_envelope(),
    )
    replay = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_create_only_command(),
        envelope=make_envelope(),
    )

    assert replay.replayed is True
    assert replay.workflow_id == first.workflow_id
    assert replay.revision_id == first.revision_id
    assert replay.first_message == first.first_message
    assert len(workflows.records) == 1
    assert len(skills.records) == 1
    assert starts.calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize("first_create_only", [True, False])
async def test_retry_that_flips_create_only_conflicts(first_create_only):
    loader, _, _, workflows, _, _, starts = _loader()
    first = _create_only_command() if first_create_only else _command()
    retry = _command() if first_create_only else _create_only_command()

    await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=first,
        envelope=make_envelope(),
    )
    session_calls = len(starts.calls)
    with pytest.raises(TemplateCreateConflict):
        await loader.load(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=retry,
            envelope=make_envelope(),
        )

    assert len(workflows.records) == 1
    assert len(starts.calls) == session_calls


@pytest.mark.asyncio
async def test_create_only_refuses_attachments_before_any_write():
    loader, events, _, _, _, _, starts = _loader()
    command = _create_only_command().model_copy(
        update={"staging_session_id": "staging", "attachment_ids": [uuid4()]}
    )

    with pytest.raises(TemplatePackageInvalid) as error:
        await loader.load(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=command,
            envelope=make_envelope(),
        )

    assert error.value.code == "attachments_need_session"
    assert events == []
    assert starts.calls == []


def test_create_only_fingerprint_keeps_old_requests_and_changes_when_set(
    monkeypatch,
):
    from oss.src.core.agent_templates import loader as module

    captured = []

    def capture(data):
        captured.append(data)
        return "fingerprint"

    monkeypatch.setattr(module, "request_fingerprint", capture)
    module.template_request_fingerprint(_command())
    assert "create_only" not in captured[-1]
    module.template_request_fingerprint(_create_only_command())
    assert captured[-1]["create_only"] is True


@pytest.mark.asyncio
async def test_create_only_retry_of_a_hidden_agent_is_refused_before_any_write():
    loader, events, _, workflows, _, mounts, _ = _loader()
    first = await loader.load(
        project_id=PROJECT_ID,
        user_id=USER_ID,
        command=_create_only_command(),
        envelope=make_envelope(),
    )
    # The agent became private to another owner after the load.
    workflows.hidden.add(first.workflow_id)
    events.clear()

    with pytest.raises(AgentReferenceUnresolved):
        await loader.load(
            project_id=PROJECT_ID,
            user_id=USER_ID,
            command=_create_only_command(),
            envelope=make_envelope(),
            read_scope=AgentReadScope(owner_user_id=USER_ID),
        )

    assert "workspace" not in events
    assert len(mounts.calls) == 1
