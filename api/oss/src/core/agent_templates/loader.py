from typing import Any, Optional
from uuid import UUID

from agenta.sdk.agents import ContentBlock, Message
from agenta.sdk.agents.requirements import AGENT_NEEDS_SETUP, AGENT_NEEDS_SETUP_MESSAGE

from oss.src.core.access.dtos import RunEnvelope
from oss.src.core.sharing.dtos import AccessPolicy, AgentReadScope
from oss.src.core.agent_templates.bindings import TemplateBindingResolver
from oss.src.core.agent_templates.compiler import TemplateCompiler
from oss.src.core.agent_templates.dtos import (
    GitHubTemplateSource,
    InternalTemplateSource,
    SessionFileTemplateSource,
    TemplateFirstMessage,
    TemplateLoadCommand,
    TemplateLoadResult,
    TemplateSourcePin,
)
from oss.src.core.agent_templates.exceptions import (
    TemplateAgentNeedsSetup,
    TemplateCreateConflict,
    TemplatePackageInvalid,
    TemplateSkillCreationFailed,
    TemplateSourceInvalid,
    TemplateWorkflowCreationFailed,
)
from oss.src.core.agent_templates.interfaces import TemplateSourceResolver
from oss.src.core.agent_templates.message import compose_first_message
from oss.src.core.agent_templates.models import PreparedTemplateLoad
from oss.src.core.agent_templates.parser import TemplatePackageParser
from oss.src.core.agent_templates.provenance import (
    read_create_request,
    read_template_origin,
    template_origin_meta,
)
from oss.src.core.mounts.dtos import MountFileSeed
from oss.src.core.mounts.service import MountsService
from oss.src.core.sessions.attachments.service import SessionAttachmentsService
from oss.src.core.sessions.attachments.types import AttachmentError
from oss.src.core.sessions.inputs.types import (
    SessionInputKeyReserved,
    is_reserved_input_key,
)
from oss.src.core.sessions.starts.service import SessionStartsService
from oss.src.core.sessions.starts.types import SessionStartRejected
from oss.src.core.shared.exceptions import EntityCreationIdempotencyConflict
from oss.src.core.shared.idempotency import request_fingerprint, request_key_hash
from oss.src.core.skills.dtos import InstalledSkillRef
from oss.src.core.skills.service import SkillsService
from oss.src.core.workflows.build_kit import apply_ui_build_kit
from oss.src.core.workflows.dtos import (
    SimpleWorkflow,
    SimpleWorkflowCreate,
    SimpleWorkflowData,
    SimpleWorkflowFlags,
    Workflow,
)
from oss.src.core.workflows.service import SimpleWorkflowsService

_TEMPLATE_LOAD_NAMESPACE = "agent-template-load"
_AGENT_COMPONENT = "agent"


def template_request_fingerprint(command: TemplateLoadCommand) -> str:
    choices = sorted(
        (
            choice.model_dump(mode="json", exclude_none=True)
            for choice in command.connection_choices
        ),
        key=lambda choice: (
            choice.get("connection_key", ""),
            choice.get("kind", ""),
        ),
    )
    return request_fingerprint(
        {
            "ui_build_kit_enabled": command.ui_build_kit_enabled,
            "ui_disabled_ops": sorted(set(command.ui_disabled_ops)),
            # Preserve fingerprints of retryable requests made before this field existed.
            **(
                {"ui_op_permissions": command.ui_op_permissions}
                if command.ui_op_permissions
                else {}
            ),
            "source": command.source.model_dump(mode="json", exclude_none=True),
            "base_revision": command.base_revision.model_dump(
                mode="json", exclude_none=True
            ),
            "initial_message": command.initial_message.strip(),
            "connection_choices": choices,
            **({"create_only": True} if command.create_only else {}),
            **(
                {
                    "staging_session_id": command.staging_session_id,
                    "attachment_ids": [str(item) for item in command.attachment_ids],
                }
                if command.attachment_ids
                else {}
            ),
        }
    )


class AgentTemplateLoader:
    """Preflight and create one ordinary agent from one verified package.

    Workspace materialization and the durable session handoff extend this service
    in later phases. The deterministic agent is the recovery root for every
    resource written after preflight.
    """

    def __init__(
        self,
        *,
        source_resolver: TemplateSourceResolver,
        package_parser: TemplatePackageParser,
        binding_resolver: TemplateBindingResolver,
        compiler: TemplateCompiler,
        skills_service: SkillsService,
        simple_workflows_service: SimpleWorkflowsService,
        mounts_service: MountsService | None = None,
        session_starts_service: SessionStartsService | None = None,
        attachments_service: SessionAttachmentsService | None = None,
    ) -> None:
        self._source_resolver = source_resolver
        self._package_parser = package_parser
        self._binding_resolver = binding_resolver
        self._compiler = compiler
        self._skills_service = skills_service
        self._simple_workflows_service = simple_workflows_service
        self._mounts_service = mounts_service
        self._session_starts_service = session_starts_service
        self._attachments_service = attachments_service

    @staticmethod
    def _request_key(command: TemplateLoadCommand) -> str:
        request_key = command.request_key.strip()
        if not request_key:
            raise ValueError("request_key must not be empty")
        # The first message is a session input keyed by this request key, and `ag:`
        # keys are server keys.
        if is_reserved_input_key(request_key):
            raise SessionInputKeyReserved()
        return request_key

    @staticmethod
    def _stored_origin_for_replay(
        *,
        workflow: Workflow | SimpleWorkflow,
        command: TemplateLoadCommand,
        request_key: str,
        request_fingerprint: str,
    ) -> dict[str, Any]:
        create_request = read_create_request(workflow.meta)
        origin = read_template_origin(workflow.meta)
        if (
            create_request is None
            or create_request["key_hash"] != request_key_hash(request_key)
            or create_request["request_fingerprint"] != request_fingerprint
            or origin is None
            or origin["kind"] != command.source.kind
            or (
                isinstance(command.source, InternalTemplateSource)
                and origin["key"] != command.source.key
            )
            or (
                isinstance(command.source, GitHubTemplateSource)
                and (origin["repo_url"], origin["commit"], origin["path"])
                != (
                    command.source.repo_url,
                    command.source.commit,
                    command.source.path,
                )
            )
        ):
            raise TemplateCreateConflict()
        return origin

    @staticmethod
    def _require_mutable_source_pin(command: TemplateLoadCommand) -> None:
        # A session file can change after validation; only the validated bytes may load.
        if (
            isinstance(command.source, SessionFileTemplateSource)
            and command.source.pin is None
        ):
            raise TemplateSourceInvalid(
                "template_source_pin_required",
                "Loading a session file needs the version and digest that validation returned.",
                details={"field": "source.pin"},
            )

    @staticmethod
    def _start_key(*, request_key: str, digest: str) -> str:
        return f"{request_key}:first-message:{digest}"

    async def _completed_replay(
        self,
        *,
        project_id: UUID,
        command: TemplateLoadCommand,
        request_key: str,
        request_fingerprint: str,
        envelope: RunEnvelope,
    ) -> TemplateLoadResult | None:
        """Replay a finished load from stored records, without reading its source.

        An upload can expire and a session file can change after a load completes;
        neither may turn a completed retry into a failure or new bytes.

        The records are found by project and request key, not by caller, so the replay
        is admitted first (the session and the agent, as a start would be): another
        member with the same key, or a former owner after a transfer, gets the refusal
        and never the stored ids.
        """
        if self._session_starts_service is None:
            return None
        workflow = await self._simple_workflows_service.fetch_idempotent_created(
            project_id=project_id,
            namespace=_TEMPLATE_LOAD_NAMESPACE,
            request_key=request_key,
            component=_AGENT_COMPONENT,
        )
        if workflow is None:
            return None
        origin = self._stored_origin_for_replay(
            workflow=workflow,
            command=command,
            request_key=request_key,
            request_fingerprint=request_fingerprint,
        )
        start = await self._session_starts_service.fetch_started(
            project_id=project_id,
            request_key=self._start_key(
                request_key=request_key,
                digest=origin["digest"],
            ),
        )
        if start is None:
            return None
        if not all(
            (workflow.id, workflow.slug, workflow.variant_id, workflow.revision_id)
        ):
            raise TemplateWorkflowCreationFailed()
        await self._session_starts_service.admit_replay(
            envelope=envelope,
            session_id=start.session_id,
            workflow_id=workflow.id,
        )
        return TemplateLoadResult(
            workflow_id=workflow.id,
            workflow_slug=workflow.slug,
            variant_id=workflow.variant_id,
            revision_id=workflow.revision_id,
            session_id=start.session_id,
            execution_id=start.execution_id,
            input_id=start.input_id,
            replayed=True,
        )

    @staticmethod
    def _verify_origin(
        *,
        workflow: SimpleWorkflow,
        expected_origin: dict[str, Any],
    ) -> None:
        if read_template_origin(workflow.meta) != expected_origin:
            raise TemplateCreateConflict()

    @staticmethod
    def _prepared(
        *,
        workflow: SimpleWorkflow,
        resolved,
        workspace,
        first_message: str,
        runtime_parameters: dict[str, Any] | None = None,
        replayed: bool,
    ) -> PreparedTemplateLoad:
        if not all(
            (
                workflow.id,
                workflow.slug,
                workflow.variant_id,
                workflow.revision_id,
            )
        ):
            raise TemplateWorkflowCreationFailed()
        return PreparedTemplateLoad(
            runtime_parameters=runtime_parameters,
            workflow_id=workflow.id,
            workflow_slug=workflow.slug,
            variant_id=workflow.variant_id,
            revision_id=workflow.revision_id,
            resolved_source=resolved,
            workspace=workspace,
            first_message=first_message,
            replayed=replayed,
        )

    async def prepare(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        command: TemplateLoadCommand,
        access: Optional[AccessPolicy] = None,
        first_agent_owner_user_id: Optional[UUID] = None,
        read_scope: Optional[AgentReadScope] = None,
    ) -> PreparedTemplateLoad:
        """`access` and `first_agent_owner_user_id` come from the route's ownership
        rule and are passed to the agent's create. With `read_scope`, a retry that finds
        an agent the caller can no longer see is refused before any write."""
        request_key = self._request_key(command)
        self._require_mutable_source_pin(command)
        fingerprint = template_request_fingerprint(command)

        root = await self._simple_workflows_service.fetch_idempotent_root(
            project_id=project_id,
            namespace=_TEMPLATE_LOAD_NAMESPACE,
            request_key=request_key,
            component=_AGENT_COMPONENT,
        )
        pin = None
        if root is not None:
            stored_origin = self._stored_origin_for_replay(
                workflow=root,
                command=command,
                request_key=request_key,
                request_fingerprint=fingerprint,
            )
            pin = TemplateSourcePin(
                version=stored_origin["version"],
                digest=stored_origin["digest"],
            )

        async with self._source_resolver.open(
            project_id=project_id,
            source=command.source,
            pin=pin,
        ) as resolved:
            package = self._package_parser.parse(resolved)
        bindings = await self._binding_resolver.resolve(
            project_id=project_id,
            package=package,
            choices=command.connection_choices,
        )
        first_message = compose_first_message(
            initial_message=command.initial_message,
            package=package,
            bindings=bindings,
            choices=command.connection_choices,
            created_agent_name=package.agent.name if command.create_only else None,
        )

        planned_skills = [
            self._skills_service.plan_idempotent_skill_ref(
                project_id=project_id,
                namespace=_TEMPLATE_LOAD_NAMESPACE,
                request_key=request_key,
                skill_name=skill.name,
            )
            for skill in package.skills
        ]
        compiled = self._compiler.compile(
            package=package,
            base_revision=command.base_revision,
            bindings=bindings,
            installed_skills=planned_skills,
            first_message=first_message,
        )
        origin_meta = template_origin_meta(resolved)
        expected_origin = origin_meta["_ag"]["template_origin"]

        try:
            outcome = await self._simple_workflows_service.create_idempotent(
                project_id=project_id,
                user_id=user_id,
                namespace=_TEMPLATE_LOAD_NAMESPACE,
                request_key=request_key,
                request_fingerprint=fingerprint,
                component=_AGENT_COMPONENT,
                simple_workflow_create=SimpleWorkflowCreate(
                    slug=resolved.key,
                    name=compiled.workflow_name,
                    description=compiled.workflow_description,
                    flags=SimpleWorkflowFlags(is_application=True, is_agent=True),
                    data=SimpleWorkflowData(
                        **compiled.revision_data.model_dump(
                            mode="json", exclude_none=True
                        )
                    ),
                ),
                trusted_meta=origin_meta,
                access=access,
                first_agent_owner_user_id=first_agent_owner_user_id,
                read_scope=read_scope,
            )
        except EntityCreationIdempotencyConflict as exc:
            raise TemplateCreateConflict() from exc

        workflow = outcome.workflow
        self._stored_origin_for_replay(
            workflow=workflow,
            command=command,
            request_key=request_key,
            request_fingerprint=fingerprint,
        )
        self._verify_origin(
            workflow=workflow,
            expected_origin=expected_origin,
        )

        planned_by_name = {skill.name: skill for skill in planned_skills}
        for skill in sorted(package.skills, key=lambda item: item.name):
            try:
                created = await self._skills_service.create_skill_idempotent(
                    project_id=project_id,
                    user_id=user_id,
                    namespace=_TEMPLATE_LOAD_NAMESPACE,
                    request_key=request_key,
                    request_fingerprint=fingerprint,
                    skill=skill.model_dump(mode="json", exclude_none=True),
                )
            except EntityCreationIdempotencyConflict as exc:
                raise TemplateCreateConflict() from exc
            planned: InstalledSkillRef = planned_by_name[skill.name]
            if (
                not created.workflow_id
                or not created.slug
                or UUID(created.workflow_id) != planned.workflow_id
                or created.slug != planned.workflow_slug
            ):
                raise TemplateSkillCreationFailed(skill.name)

        return self._prepared(
            workflow=workflow,
            resolved=resolved,
            workspace=compiled.workspace,
            first_message=compiled.first_message,
            runtime_parameters=(
                apply_ui_build_kit(
                    compiled.revision_data.parameters or {},
                    command.ui_disabled_ops,
                    command.ui_op_permissions,
                )
                if command.ui_build_kit_enabled
                else None
            ),
            replayed=outcome.replayed,
        )

    async def load(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        command: TemplateLoadCommand,
        envelope: RunEnvelope,
        access: Optional[AccessPolicy] = None,
        first_agent_owner_user_id: Optional[UUID] = None,
        session_access: Optional[AccessPolicy] = None,
        read_scope: Optional[AgentReadScope] = None,
    ) -> TemplateLoadResult:
        """Create every declared resource before handing off the first turn.

        `access` is the agent's initial policy and `session_access` the first
        session's, both from the load's requested visibility."""
        if self._mounts_service is None or self._session_starts_service is None:
            raise RuntimeError("Template loader runtime services are not configured.")

        request_key = self._request_key(command)
        self._require_mutable_source_pin(command)
        if command.create_only and command.attachment_ids:
            raise TemplatePackageInvalid(
                "attachments_need_session",
                "Attachments need a session; a create-only load starts none.",
            )
        # A create-only load has no session start to replay from. Its retry goes
        # through `prepare`: the agent replays by the same request key (refused when
        # `read_scope` hides it), and the source is read again to compose a fresh first
        # message. So the retry fails if that source is gone (an expired upload).
        if not command.create_only:
            completed = await self._completed_replay(
                project_id=project_id,
                command=command,
                request_key=request_key,
                request_fingerprint=template_request_fingerprint(command),
                envelope=envelope,
            )
            if completed is not None:
                return completed

        attachment_contents = []
        if command.attachment_ids:
            if not command.staging_session_id or self._attachments_service is None:
                raise TemplatePackageInvalid(
                    "attachment_source_invalid",
                    "A staging session is required for attachments.",
                )
            try:
                for attachment_id in command.attachment_ids:
                    attachment_contents.append(
                        await self._attachments_service.fetch_attachment_content(
                            project_id=project_id,
                            session_id=command.staging_session_id,
                            attachment_id=attachment_id,
                        )
                    )
            except AttachmentError as exc:
                raise TemplatePackageInvalid(
                    "attachment_source_invalid",
                    "A staged attachment is unavailable in this project and session.",
                ) from exc

        prepared = await self.prepare(
            project_id=project_id,
            user_id=user_id,
            command=command,
            access=access,
            first_agent_owner_user_id=first_agent_owner_user_id,
            read_scope=read_scope,
        )
        # The workflow is new in this load, so a drive created with it was created by
        # this load's first commit. A template that names an existing home or null
        # gets none, and its files are skipped: it never writes into a used drive.
        drive = await self._mounts_service.fetch_agent_drive(
            project_id=project_id, artifact_id=str(prepared.workflow_id)
        )
        skipped_files: list[str] = []
        if drive is not None:
            await self._mounts_service.materialize_entries_if_absent(
                project_id=project_id,
                user_id=user_id,
                workflow_id=prepared.workflow_id,
                mount=drive,
                directories=prepared.workspace.directories,
                files=[
                    MountFileSeed(path=item.path, content=item.content)
                    for item in prepared.workspace.files
                ],
            )
        else:
            skipped_files = [item.path for item in prepared.workspace.files]
        if command.create_only:
            return TemplateLoadResult(
                workflow_id=prepared.workflow_id,
                workflow_slug=prepared.workflow_slug,
                variant_id=prepared.variant_id,
                revision_id=prepared.revision_id,
                replayed=prepared.replayed,
                skipped_files=skipped_files,
                first_message=TemplateFirstMessage(
                    content=prepared.first_message,
                    display_content=command.initial_message,
                ),
            )
        start_key = self._start_key(
            request_key=request_key,
            digest=prepared.resolved_source.digest,
        )
        message_content: str | list[ContentBlock] = prepared.first_message
        if attachment_contents:
            target_session = SessionStartsService.session_id_for(
                project_id=project_id,
                request_key=start_key,
            )
            blocks = [ContentBlock(type="text", text=prepared.first_message)]
            for source in attachment_contents:
                copied = await self._attachments_service.create_attachment(
                    project_id=project_id,
                    user_id=user_id,
                    session_id=target_session,
                    idempotency_key=f"template-copy:{source.attachment.id}",
                    filename=source.attachment.filename,
                    declared_media_type=source.attachment.media_type,
                    data=source.data,
                )
                blocks.append(
                    ContentBlock(
                        type="attachment",
                        attachment_id=str(copied.id),
                        filename=copied.filename,
                        mime_type=copied.media_type,
                        size=copied.size,
                    )
                )
            await self._attachments_service.reference_attachments(
                project_id=project_id,
                session_id=command.staging_session_id,
                attachment_ids=command.attachment_ids,
            )
            message_content = blocks

        try:
            start = await self._session_starts_service.start_once(
                project_id=project_id,
                user_id=user_id,
                workflow_id=prepared.workflow_id,
                revision_id=prepared.revision_id,
                message=Message(
                    role="user",
                    content=message_content,
                    display_content=command.initial_message,
                ),
                parameters=prepared.runtime_parameters,
                request_key=start_key,
                envelope=envelope,
                access=session_access,
            )
        except SessionStartRejected as exc:
            if exc.failure_code != AGENT_NEEDS_SETUP:
                raise
            raise TemplateAgentNeedsSetup(
                AGENT_NEEDS_SETUP_MESSAGE,
                workflow_id=prepared.workflow_id,
                workflow_slug=prepared.workflow_slug,
                revision_id=prepared.revision_id,
                session_id=exc.session_id,
                failure_details=exc.failure_details,
            ) from exc
        return TemplateLoadResult(
            workflow_id=prepared.workflow_id,
            workflow_slug=prepared.workflow_slug,
            variant_id=prepared.variant_id,
            revision_id=prepared.revision_id,
            session_id=start.session_id,
            execution_id=start.execution_id,
            input_id=start.input_id,
            replayed=prepared.replayed or start.replayed,
            skipped_files=skipped_files,
        )
