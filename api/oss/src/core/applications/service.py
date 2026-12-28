from typing import Optional, List, TYPE_CHECKING
from oss.src.core.sharing.dtos import AgentReadScope
from oss.src.core.git.dtos import RevisionGrouping
from uuid import UUID, uuid4

if TYPE_CHECKING:
    from oss.src.core.embeds.service import EmbedsService

from oss.src.utils.logging import get_module_logger
from oss.src.core.events.utils import publish_revision_event
from oss.src.core.workflows.dtos import (
    WorkflowCreate,
    WorkflowEdit,
    WorkflowQuery,
    WorkflowVariantFork,
    #
    WorkflowVariantCreate,
    WorkflowVariantEdit,
    WorkflowVariantQuery,
    #
    WorkflowRevisionCreate,
    WorkflowRevisionEdit,
    WorkflowRevisionCommit,
    WorkflowRevisionQuery,
    WorkflowRevisionsLog,
    #
)
from oss.src.core.shared.dtos import Windowing, Reference
from oss.src.core.git.dtos import RetrievalInfo
from oss.src.core.git.utils import build_retrieval_info
from oss.src.core.git.types import (
    InlineResolveInvalid,
    validate_revision_refs_sufficient,
    validate_variant_refs_sufficient,
    validate_retrieve_refs_consistent,
)
from oss.src.core.secrets.headers import restore_data_header_values
from oss.src.core.workflows.service import (
    WorkflowsService,
    _reject_unrunnable_agent,
    new_agent_policy,
)

# Resolution is now handled by EmbedsService
from oss.src.core.embeds.dtos import ResolutionInfo, ErrorPolicy
from oss.src.core.applications.dtos import (
    SimpleApplicationData,
    SimpleApplication,
    SimpleApplicationCreate,
    SimpleApplicationEdit,
    SimpleApplicationQuery,
    SimpleApplicationFlags,
    SimpleApplicationQueryFlags,
    ApplicationArtifactQueryFlags,
    ApplicationFlags,
    Application,
    ApplicationQuery,
    ApplicationRevisionsLog,
    ApplicationCreate,
    ApplicationEdit,
    ApplicationVariantFork,
    #
    ApplicationVariant,
    ApplicationVariantCreate,
    ApplicationVariantEdit,
    ApplicationVariantQuery,
    #
    ApplicationRevision,
    ApplicationRevisionCreate,
    ApplicationRevisionData,
    ApplicationRevisionEdit,
    ApplicationRevisionCommit,
    ApplicationRevisionQuery,
)


log = get_module_logger(__name__)


def _dump_flags(flags: Optional[object]) -> dict:
    return WorkflowsService._dump_flags(flags)


class ApplicationsService:
    def __init__(
        self,
        workflows_service: WorkflowsService,
    ):
        self.embeds_service: Optional["EmbedsService"] = None  # Will be set later
        self.workflows_service = workflows_service

    # applications -------------------------------------------------------------

    async def create_application(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_create: ApplicationCreate,
        #
        application_id: Optional[UUID] = None,
    ) -> Optional[Application]:
        workflow_create = WorkflowCreate(
            **application_create.model_dump(
                mode="json",
            ),
        )

        workflow = await self.workflows_service.create_workflow(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_create=workflow_create,
            #
            workflow_id=application_id,
        )

        if not workflow:
            return None

        application = Application(
            **workflow.model_dump(
                mode="json",
            )
        )

        return application

    async def fetch_application(
        self,
        *,
        project_id: UUID,
        #
        application_ref: Reference,
        #
        include_archived: Optional[bool] = True,
    ) -> Optional[Application]:
        workflow = await self.workflows_service.fetch_workflow(
            project_id=project_id,
            #
            workflow_ref=application_ref,
            #
            include_archived=include_archived,
        )

        if not workflow:
            return None

        application = Application(
            **workflow.model_dump(
                mode="json",
            )
        )

        return application

    async def edit_application(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_edit: ApplicationEdit,
    ) -> Optional[Application]:
        # Only a folder_id the caller sent may reach the workflow edit, where a null
        # moves the application to the top level.
        workflow_edit = WorkflowEdit(
            **application_edit.model_dump(
                mode="json",
                exclude=(
                    None
                    if "folder_id" in application_edit.model_fields_set
                    else {"folder_id"}
                ),
            ),
        )

        workflow = await self.workflows_service.edit_workflow(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_edit=workflow_edit,
        )

        if not workflow:
            return None

        application = Application(
            **workflow.model_dump(
                mode="json",
            )
        )

        return application

    async def archive_application(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_id: UUID,
    ) -> Optional[Application]:
        workflow = await self.workflows_service.archive_workflow(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_id=application_id,
        )

        if not workflow:
            return None

        application = Application(
            **workflow.model_dump(
                mode="json",
            )
        )

        return application

    async def unarchive_application(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_id: UUID,
    ) -> Optional[Application]:
        workflow = await self.workflows_service.unarchive_workflow(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_id=application_id,
        )

        if not workflow:
            return None

        application = Application(
            **workflow.model_dump(
                mode="json",
            )
        )

        return application

    async def query_applications(
        self,
        *,
        project_id: UUID,
        read_scope: AgentReadScope,
        #
        application_query: Optional[ApplicationQuery] = None,
        #
        application_refs: Optional[List[Reference]] = None,
        #
        include_archived: Optional[bool] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[Application]:
        application_query_flags = ApplicationArtifactQueryFlags(
            **_dump_flags(application_query.flags if application_query else None),
        )

        workflow_query = (
            WorkflowQuery(
                **application_query.model_dump(
                    mode="json",
                    exclude={"flags"},
                ),
                flags=application_query_flags,
            )
            if application_query
            else WorkflowQuery(flags=application_query_flags)
        )

        workflows = await self.workflows_service.query_workflows(
            project_id=project_id,
            read_scope=read_scope,
            #
            workflow_query=workflow_query,
            #
            workflow_refs=application_refs,
            #
            include_archived=include_archived,
            #
            windowing=windowing,
        )

        applications = [
            Application(
                **workflow.model_dump(
                    mode="json",
                ),
            )
            for workflow in workflows
        ]

        return applications

    # application variants -----------------------------------------------------

    async def create_application_variant(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_variant_create: ApplicationVariantCreate,
    ) -> Optional[ApplicationVariant]:
        workflow_variant_create = WorkflowVariantCreate(
            **application_variant_create.model_dump(
                mode="json",
            ),
        )

        workflow_variant = await self.workflows_service.create_workflow_variant(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_variant_create=workflow_variant_create,
        )

        if not workflow_variant:
            return None

        application_variant = ApplicationVariant(
            **workflow_variant.model_dump(
                mode="json",
            )
        )

        return application_variant

    async def fetch_application_variant(
        self,
        *,
        project_id: UUID,
        #
        application_ref: Optional[Reference] = None,
        application_variant_ref: Optional[Reference] = None,
        #
        include_archived: Optional[bool] = True,
    ) -> Optional[ApplicationVariant]:
        workflow_variant = await self.workflows_service.fetch_workflow_variant(
            project_id=project_id,
            #
            workflow_ref=application_ref,
            workflow_variant_ref=application_variant_ref,
            #
            include_archived=include_archived,
        )

        if not workflow_variant:
            return None

        application_variant = ApplicationVariant(
            **workflow_variant.model_dump(
                mode="json",
            )
        )

        return application_variant

    async def edit_application_variant(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_variant_edit: ApplicationVariantEdit,
    ) -> Optional[ApplicationVariant]:
        workflow_variant_edit = WorkflowVariantEdit(
            **application_variant_edit.model_dump(
                mode="json",
            )
        )

        application_variant = await self.workflows_service.edit_workflow_variant(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_variant_edit=workflow_variant_edit,
        )

        if not application_variant:
            return None

        application_variant = ApplicationVariant(
            **application_variant.model_dump(
                mode="json",
            )
        )

        return application_variant

    async def archive_application_variant(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_variant_id: UUID,
    ) -> Optional[ApplicationVariant]:
        workflow_variant = await self.workflows_service.archive_workflow_variant(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_variant_id=application_variant_id,
        )

        if not workflow_variant:
            return None

        application_variant = ApplicationVariant(
            **workflow_variant.model_dump(
                mode="json",
            )
        )

        return application_variant

    async def unarchive_application_variant(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_variant_id: UUID,
    ) -> Optional[ApplicationVariant]:
        workflow_variant = await self.workflows_service.unarchive_workflow_variant(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_variant_id=application_variant_id,
        )

        if not workflow_variant:
            return None

        application_variant = ApplicationVariant(
            **workflow_variant.model_dump(
                mode="json",
            )
        )

        return application_variant

    async def query_application_variants(
        self,
        *,
        project_id: UUID,
        read_scope: AgentReadScope,
        #
        application_variant_query: Optional[ApplicationVariantQuery] = None,
        #
        application_refs: Optional[List[Reference]] = None,
        application_variant_refs: Optional[List[Reference]] = None,
        #
        include_archived: Optional[bool] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[ApplicationVariant]:
        workflow_variant_query = (
            WorkflowVariantQuery(
                **application_variant_query.model_dump(
                    mode="json",
                )
            )
            if application_variant_query
            else WorkflowVariantQuery()
        )

        workflow_variants = await self.workflows_service.query_workflow_variants(
            project_id=project_id,
            read_scope=read_scope,
            #
            workflow_variant_query=workflow_variant_query,
            #
            workflow_refs=application_refs,
            workflow_variant_refs=application_variant_refs,
            #
            include_archived=include_archived,
            #
            windowing=windowing,
        )

        if not workflow_variants:
            return []

        application_variants = [
            ApplicationVariant(
                **workflow_variant.model_dump(
                    mode="json",
                )
            )
            for workflow_variant in workflow_variants
        ]

        return application_variants

    async def fork_application_variant(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_variant_fork: ApplicationVariantFork,
        application_variant_ref: Reference,
        application_revision_ref: Optional[Reference] = None,
    ) -> Optional[ApplicationVariant]:
        workflow_variant_fork = WorkflowVariantFork(
            **application_variant_fork.model_dump(mode="json"),
        )

        workflow_variant = await self.workflows_service.fork_workflow_variant(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_variant_fork=workflow_variant_fork,
            workflow_variant_ref=application_variant_ref,
            workflow_revision_ref=application_revision_ref,
        )

        if not workflow_variant:
            return None

        application_variant = ApplicationVariant(
            **workflow_variant.model_dump(
                mode="json",
            )
        )

        return application_variant

    # application revisions ----------------------------------------------------

    async def create_application_revision(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_revision_create: ApplicationRevisionCreate,
    ) -> Optional[ApplicationRevision]:
        workflow_revision_create = WorkflowRevisionCreate(
            **application_revision_create.model_dump(
                mode="json",
            )
        )

        workflow_revision = await self.workflows_service.create_workflow_revision(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_revision_create=workflow_revision_create,
        )

        if not workflow_revision:
            return None

        application_revision = ApplicationRevision(
            **workflow_revision.model_dump(
                mode="json",
            )
        )

        return application_revision

    async def fetch_application_revision(
        self,
        *,
        project_id: UUID,
        #
        application_ref: Optional[Reference] = None,
        application_variant_ref: Optional[Reference] = None,
        application_revision_ref: Optional[Reference] = None,
        #
        include_archived: Optional[bool] = True,
    ) -> Optional[ApplicationRevision]:
        validate_variant_refs_sufficient(
            variant_ref=application_variant_ref,
            entity_type="application",
        )
        validate_revision_refs_sufficient(
            artifact_ref=application_ref,
            variant_ref=application_variant_ref,
            revision_ref=application_revision_ref,
            entity_type="application",
        )

        workflow_revision = await self.workflows_service.fetch_workflow_revision(
            project_id=project_id,
            #
            workflow_ref=application_ref,
            workflow_variant_ref=application_variant_ref,
            workflow_revision_ref=application_revision_ref,
            #
            include_archived=include_archived,
        )

        if not workflow_revision:
            return None

        application_revision = ApplicationRevision(
            **workflow_revision.model_dump(
                mode="json",
            )
        )

        return application_revision

    async def retrieve_application_revision(
        self,
        *,
        project_id: UUID,
        #
        environment_ref: Optional[Reference] = None,
        environment_variant_ref: Optional[Reference] = None,
        environment_revision_ref: Optional[Reference] = None,
        key: Optional[str] = None,
        #
        application_ref: Optional[Reference] = None,
        application_variant_ref: Optional[Reference] = None,
        application_revision_ref: Optional[Reference] = None,
        #
        resolve: bool = False,
        #
        include_archived: Optional[bool] = True,
    ) -> tuple[
        Optional[ApplicationRevision],
        Optional[ResolutionInfo],
        Optional[RetrievalInfo],
    ]:
        environment_retrieval_info: Optional[RetrievalInfo] = None
        is_environment_backed = bool(
            environment_ref or environment_variant_ref or environment_revision_ref
        )

        if is_environment_backed:
            environments_service = self.workflows_service.environments_service
            if not environments_service:
                return None, None, None

            (
                environment_revision,
                _,
                environment_retrieval_info,
            ) = await environments_service.retrieve_environment_revision(
                project_id=project_id,
                #
                environment_ref=environment_ref,
                environment_variant_ref=environment_variant_ref,
                environment_revision_ref=environment_revision_ref,
            )

            references_by_key = (
                environment_revision.data.references
                if environment_revision and environment_revision.data
                else None
            )
            application_references = (
                references_by_key.get(key) if references_by_key and key else None
            )

            if not application_references:
                return None, None, None

            env_application_ref = application_references.get("application")
            env_application_variant_ref = application_references.get(
                "application_variant"
            )
            env_application_revision_ref = application_references.get(
                "application_revision"
            )

            validate_retrieve_refs_consistent(
                artifact_ref=application_ref,
                variant_ref=application_variant_ref,
                revision_ref=application_revision_ref,
                resolved_artifact_ref=env_application_ref,
                resolved_variant_ref=env_application_variant_ref,
                resolved_revision_ref=env_application_revision_ref,
                entity_type="application",
            )

            application_ref = env_application_ref
            application_variant_ref = env_application_variant_ref
            application_revision_ref = env_application_revision_ref

        if resolve:
            result = await self.resolve_application_revision(
                project_id=project_id,
                #
                application_ref=application_ref,
                application_variant_ref=application_variant_ref,
                application_revision_ref=application_revision_ref,
                #
                include_archived=include_archived,
            )
            application_revision, resolution_info = result if result else (None, None)
        else:
            application_revision = await self.fetch_application_revision(
                project_id=project_id,
                #
                application_ref=application_ref,
                application_variant_ref=application_variant_ref,
                application_revision_ref=application_revision_ref,
                #
                include_archived=include_archived,
            )
            resolution_info = None

        if is_environment_backed:
            environment_references = (
                environment_retrieval_info.references
                if environment_retrieval_info
                else None
            )
            retrieval_info = build_retrieval_info(
                revision=application_revision,
                entity_type="application",
                environment_references=environment_references,
                selector_key=key,
            )
        else:
            retrieval_info = build_retrieval_info(
                revision=application_revision,
                entity_type="application",
            )

        return application_revision, resolution_info, retrieval_info

    async def edit_application_revision(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_revision_edit: ApplicationRevisionEdit,
    ) -> Optional[ApplicationRevision]:
        workflow_revision_edit = WorkflowRevisionEdit(
            **application_revision_edit.model_dump(
                mode="json",
            )
        )

        workflow_revision = await self.workflows_service.edit_workflow_revision(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_revision_edit=workflow_revision_edit,
        )

        if not workflow_revision:
            return None

        application_revision = ApplicationRevision(
            **workflow_revision.model_dump(
                mode="json",
            )
        )

        return application_revision

    async def archive_application_revision(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_revision_id: UUID,
    ) -> Optional[ApplicationRevision]:
        workflow_revision = await self.workflows_service.archive_workflow_revision(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_revision_id=application_revision_id,
        )

        if not workflow_revision:
            return None

        application_revision = ApplicationRevision(
            **workflow_revision.model_dump(
                mode="json",
            )
        )

        return application_revision

    async def unarchive_application_revision(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_revision_id: UUID,
    ) -> Optional[ApplicationRevision]:
        workflow_revision = await self.workflows_service.unarchive_workflow_revision(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_revision_id=application_revision_id,
        )

        if not workflow_revision:
            return None

        application_revision = ApplicationRevision(
            **workflow_revision.model_dump(
                mode="json",
            )
        )

        return application_revision

    async def query_application_revisions(
        self,
        *,
        project_id: UUID,
        read_scope: AgentReadScope,
        #
        application_revision_query: Optional[ApplicationRevisionQuery] = None,
        #
        application_refs: Optional[List[Reference]] = None,
        application_variant_refs: Optional[List[Reference]] = None,
        application_revision_refs: Optional[List[Reference]] = None,
        #
        include_archived: Optional[bool] = None,
        #
        grouping: Optional[RevisionGrouping] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[ApplicationRevision]:
        workflow_revision_query = (
            WorkflowRevisionQuery(
                **application_revision_query.model_dump(
                    mode="json",
                )
            )
            if application_revision_query
            else WorkflowRevisionQuery()
        )

        workflow_revisions = await self.workflows_service.query_workflow_revisions(
            project_id=project_id,
            read_scope=read_scope,
            #
            workflow_revision_query=workflow_revision_query,
            #
            workflow_refs=application_refs,
            workflow_variant_refs=application_variant_refs,
            workflow_revision_refs=application_revision_refs,
            #
            include_archived=include_archived,
            #
            grouping=grouping,
            #
            windowing=windowing,
        )

        if not workflow_revisions:
            return []

        application_revisions = [
            ApplicationRevision(
                **revision.model_dump(
                    mode="json",
                )
            )
            for revision in workflow_revisions
        ]

        return application_revisions

    async def commit_application_revision(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_revision_commit: ApplicationRevisionCommit,
        #
        initial: bool = False,
        #
        first_agent_owner_user_id: Optional[UUID] = None,
    ) -> Optional[ApplicationRevision]:
        workflow_revision_commit = WorkflowRevisionCommit(
            **application_revision_commit.model_dump(
                mode="json",
            )
        )

        workflow_revision = await self.workflows_service.commit_workflow_revision(
            project_id=project_id,
            user_id=user_id,
            #
            workflow_revision_commit=workflow_revision_commit,
            #
            initial=initial,
            #
            emit=False,
            #
            first_agent_owner_user_id=first_agent_owner_user_id,
        )

        if not workflow_revision:
            return None

        application_revision = ApplicationRevision(
            **workflow_revision.model_dump(
                mode="json",
            )
        )

        # Write-action emission lives in the SERVICE layer (read actions live
        # in the router). Every caller of commit_application_revision — direct
        # commit route, simple-service create/edit, deploy paths — therefore
        # emits exactly one `workflows.revisions.committed` event. See
        # core/events/utils.py for the read-vs-write split rationale.
        await publish_revision_event(
            domain="workflow",
            action="commit",
            project_id=project_id,
            user_id=user_id,
            revision=application_revision,
            message=application_revision_commit.message,
        )

        return application_revision

    async def log_application_revisions(
        self,
        *,
        project_id: UUID,
        #
        application_revisions_log: ApplicationRevisionsLog,
        #
        include_archived: Optional[bool] = False,
    ) -> List[ApplicationRevision]:
        workflow_revisions_log = WorkflowRevisionsLog(
            **application_revisions_log.model_dump(
                mode="json",
            )
        )

        workflow_revisions = await self.workflows_service.log_workflow_revisions(
            project_id=project_id,
            #
            workflow_revisions_log=workflow_revisions_log,
            #
            include_archived=include_archived,
        )

        if not workflow_revisions:
            return []

        application_revisions = [
            ApplicationRevision(
                **revision.model_dump(
                    mode="json",
                )
            )
            for revision in workflow_revisions
        ]

        return application_revisions

    async def resolve_application_revision(
        self,
        *,
        project_id: UUID,
        #
        application_ref: Optional[Reference] = None,
        application_variant_ref: Optional[Reference] = None,
        application_revision_ref: Optional[Reference] = None,
        #
        application_revision: Optional["ApplicationRevision"] = None,
        #
        max_depth: int = 10,
        max_embeds: int = 100,
        error_policy: str = "exception",
        #
        include_archived: Optional[bool] = True,
    ) -> Optional[tuple["ApplicationRevision", "ResolutionInfo"]]:
        """
        Fetch and resolve an application revision with embedded references.

        When `application_revision` is provided, resolves its data inline without
        fetching from DB. Only `data` is used; id and metadata are ignored.
        """
        if not self.embeds_service:
            raise RuntimeError("EmbedsService not initialized")

        if application_revision is not None:
            if not application_revision.data:
                raise InlineResolveInvalid(
                    field_name="application_revision",
                )
            (
                resolved_data,
                resolution_info,
            ) = await self.embeds_service.resolve_configuration(
                project_id=project_id,
                configuration=application_revision.data.model_dump(mode="json"),
                max_depth=max_depth,
                max_embeds=max_embeds,
                error_policy=ErrorPolicy(error_policy),
                include_archived=include_archived,
            )
            application_revision.data = ApplicationRevisionData(**resolved_data)
            return (application_revision, resolution_info)

        # Fetch the application revision
        revision = await self.fetch_application_revision(
            project_id=project_id,
            #
            application_ref=application_ref,
            application_variant_ref=application_variant_ref,
            application_revision_ref=application_revision_ref,
            #
            include_archived=include_archived,
        )

        if not revision or not revision.data:
            return None

        # Use embeds service for resolution
        (
            revision_data,
            resolution_info,
        ) = await self.embeds_service.resolve_configuration(
            project_id=project_id,
            configuration=revision.data.model_dump(mode="json"),
            max_depth=max_depth,
            max_embeds=max_embeds,
            error_policy=ErrorPolicy(error_policy),
            include_archived=include_archived,
        )

        revision.data = ApplicationRevisionData(**revision_data)

        return (revision, resolution_info)

    # --------------------------------------------------------------------------


class SimpleApplicationsService:
    def __init__(
        self,
        *,
        applications_service: ApplicationsService,
    ):
        self.applications_service = applications_service

    @staticmethod
    def _build_simple_application_flags(
        *,
        application_revision: Optional[ApplicationRevision],
    ) -> SimpleApplicationFlags:
        return SimpleApplicationFlags(
            **_dump_flags(application_revision.flags if application_revision else None)
        )

    @staticmethod
    def _matches_requested_simple_application_flags(
        *,
        simple_application: SimpleApplication,
        requested_flags: Optional[SimpleApplicationQueryFlags],
    ) -> bool:
        if not requested_flags:
            return True

        actual_flags = _dump_flags(simple_application.flags)
        requested_flag_values = _dump_flags(requested_flags)

        return all(
            actual_flags.get(flag_name) == expected_value
            for flag_name, expected_value in requested_flag_values.items()
        )

    # public -------------------------------------------------------------------

    async def create(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        simple_application_create: SimpleApplicationCreate,
        #
        application_id: Optional[UUID] = None,
        #
        first_agent_owner_user_id: Optional[UUID] = None,
    ) -> Optional[SimpleApplication]:
        # Before the artifact exists: refusing only at the final commit would leave the
        # artifact, variant, and blank revision behind.
        _reject_unrunnable_agent(simple_application_create.data)
        # A new application has no stored value a header mask could stand for.
        restore_data_header_values(simple_application_create, stored=None)
        await self.applications_service.workflows_service.reject_unusable_agent_drives(
            project_id=project_id,
            data=simple_application_create.data,
            new_agent_policy=new_agent_policy(None, is_agent=False),
        )

        simple_application_flags = (
            SimpleApplicationFlags(**_dump_flags(simple_application_create.flags))
            if simple_application_create.flags
            else SimpleApplicationFlags()
        )

        application_flags = ApplicationFlags(
            **_dump_flags(simple_application_flags),
        )

        application_create = ApplicationCreate(
            slug=simple_application_create.slug,
            #
            name=simple_application_create.name,
            description=simple_application_create.description,
            #
            flags=application_flags,
            meta=simple_application_create.meta,
            tags=simple_application_create.tags,
        )

        application: Optional[
            Application
        ] = await self.applications_service.create_application(
            project_id=project_id,
            user_id=user_id,
            #
            application_create=application_create,
            #
            application_id=application_id,
        )

        if application is None:
            return None

        application_variant_slug = uuid4().hex[-12:]

        application_variant_create = ApplicationVariantCreate(
            slug=application_variant_slug,
            #
            name=application_create.name,
            description=application_create.description,
            #
            flags=application_flags,
            tags=application_create.tags,
            meta=application_create.meta,
            #
            application_id=application.id,
        )

        application_variant: Optional[
            ApplicationVariant
        ] = await self.applications_service.create_application_variant(
            project_id=project_id,
            user_id=user_id,
            #
            application_variant_create=application_variant_create,
        )

        if application_variant is None:
            return None

        application_revision_slug = uuid4().hex[-12:]

        application_revision_commit = ApplicationRevisionCommit(
            slug=application_revision_slug,
            #
            name=application_create.name,
            description=application_create.description,
            #
            flags=application_flags,
            tags=application_create.tags,
            meta=application_create.meta,
            #
            data=None,
            #
            message="Initial commit",
            #
            application_id=application.id,
            application_variant_id=application_variant.id,
        )

        application_revision: Optional[
            ApplicationRevision
        ] = await self.applications_service.commit_application_revision(
            project_id=project_id,
            user_id=user_id,
            application_revision_commit=application_revision_commit,
            first_agent_owner_user_id=first_agent_owner_user_id,
        )

        if application_revision is None:
            return None

        application_revision_slug = uuid4().hex[-12:]

        application_revision_commit = ApplicationRevisionCommit(
            slug=application_revision_slug,
            #
            name=application_create.name,
            description=application_create.description,
            #
            flags=application_flags,
            tags=application_create.tags,
            meta=application_create.meta,
            #
            data=simple_application_create.data,
            #
            application_id=application.id,
            application_variant_id=application_variant.id,
        )

        application_revision = (
            await self.applications_service.commit_application_revision(
                project_id=project_id,
                user_id=user_id,
                application_revision_commit=application_revision_commit,
                first_agent_owner_user_id=first_agent_owner_user_id,
            )
        )

        if application_revision is None:
            return None

        simple_application = SimpleApplication(
            id=application.id,
            slug=application.slug,
            #
            name=application.name,
            description=application.description,
            #
            created_at=application.created_at,
            updated_at=application.updated_at,
            deleted_at=application.deleted_at,
            created_by_id=application.created_by_id,
            updated_by_id=application.updated_by_id,
            deleted_by_id=application.deleted_by_id,
            #
            flags=self._build_simple_application_flags(
                application_revision=application_revision,
            ),
            meta=application.meta,
            tags=application.tags,
            #
            variant_id=application_variant.id,
            revision_id=application_revision.id,
            #
            data=SimpleApplicationData(
                **(
                    application_revision.data.model_dump(mode="json")
                    if application_revision.data
                    else {}
                ),
            ),
        )

        return simple_application

    async def fetch(
        self,
        *,
        project_id: UUID,
        #
        application_id: UUID,
    ) -> Optional[SimpleApplication]:
        application = await self.applications_service.fetch_application(
            project_id=project_id,
            #
            application_ref=Reference(id=application_id),
        )

        if application is None:
            return None

        application_variant = await self.applications_service.fetch_application_variant(
            project_id=project_id,
            #
            application_ref=Reference(id=application.id),
        )

        if application_variant is None:
            return None

        application_revision = (
            await self.applications_service.fetch_application_revision(
                project_id=project_id,
                #
                application_variant_ref=Reference(id=application_variant.id),
            )
        )

        if application_revision is None:
            return None

        simple_application = SimpleApplication(
            id=application.id,
            slug=application.slug,
            #
            name=application.name,
            description=application.description,
            #
            created_at=application.created_at,
            updated_at=application.updated_at,
            deleted_at=application.deleted_at,
            created_by_id=application.created_by_id,
            updated_by_id=application.updated_by_id,
            deleted_by_id=application.deleted_by_id,
            #
            flags=self._build_simple_application_flags(
                application_revision=application_revision,
            ),
            meta=application.meta,
            tags=application.tags,
            #
            variant_id=application_variant.id,
            revision_id=application_revision.id,
            #
            data=SimpleApplicationData(
                **(
                    application_revision.data.model_dump(mode="json")
                    if application_revision.data
                    else {}
                ),
            ),
        )

        return simple_application

    async def edit(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        simple_application_edit: SimpleApplicationEdit,
        #
        first_agent_owner_user_id: Optional[UUID] = None,
    ) -> Optional[SimpleApplication]:
        # Before any write: a refusal at the final commit would leave earlier writes behind.
        _reject_unrunnable_agent(simple_application_edit.data)

        application = await self.applications_service.fetch_application(
            project_id=project_id,
            #
            application_ref=Reference(id=simple_application_edit.id),
        )

        if application is None:
            return None

        application_variant = await self.applications_service.fetch_application_variant(
            project_id=project_id,
            #
            application_ref=Reference(id=application.id),
        )

        if application_variant is None:
            return None

        should_commit_revision = bool(simple_application_edit.model_fields_set - {"id"})

        # The data the commit stores, chosen once and checked before the first write.
        application_revision_data: Optional[ApplicationRevisionData] = None
        if should_commit_revision:
            if simple_application_edit.data:
                application_revision_data = ApplicationRevisionData(
                    **simple_application_edit.data.model_dump(mode="json"),
                )
            else:
                latest_application_revision = (
                    await self.applications_service.fetch_application_revision(
                        project_id=project_id,
                        #
                        application_variant_ref=Reference(id=application_variant.id),
                    )
                )

                if latest_application_revision is None:
                    return None

                application_revision_data = latest_application_revision.data

                # The commit below carries the stored data, so it is refused for the same
                # reason. Refuse it here, before the artifact write.
                _reject_unrunnable_agent(application_revision_data)

            workflows_service = self.applications_service.workflows_service
            application_revision_data = (
                await workflows_service.restore_masked_header_values(
                    project_id=project_id,
                    user_id=user_id,
                    data=application_revision_data,
                    artifact_id=application.id,
                    variant_id=application_variant.id,
                )
            )

            await workflows_service.reject_unusable_agent_drives(
                project_id=project_id,
                data=application_revision_data,
                artifact_id=application.id,
            )

        application_edit = ApplicationEdit(
            id=simple_application_edit.id,
            #
            name=simple_application_edit.name,
            description=simple_application_edit.description,
            #
            flags=(
                ApplicationFlags(**_dump_flags(simple_application_edit.flags))
                if simple_application_edit.flags
                else (
                    ApplicationFlags(**_dump_flags(application.flags))
                    if application.flags
                    else None
                )
            ),
            meta=simple_application_edit.meta
            if simple_application_edit.meta is not None
            else application.meta,
            tags=simple_application_edit.tags
            if simple_application_edit.tags is not None
            else application.tags,
        )

        application = await self.applications_service.edit_application(
            project_id=project_id,
            user_id=user_id,
            #
            application_edit=application_edit,
        )

        if application is None:
            return None

        if should_commit_revision:
            application_revision_slug = uuid4().hex[-12:]

            application_revision_commit = ApplicationRevisionCommit(
                slug=application_revision_slug,
                #
                name=application_edit.name,
                description=application_edit.description,
                #
                flags=application_edit.flags,
                tags=application_edit.tags,
                meta=application_edit.meta,
                #
                data=application_revision_data,
                #
                application_id=application.id,
                application_variant_id=application_variant.id,
            )

            application_revision = (
                await self.applications_service.commit_application_revision(
                    project_id=project_id,
                    user_id=user_id,
                    application_revision_commit=application_revision_commit,
                    first_agent_owner_user_id=first_agent_owner_user_id,
                )
            )
        else:
            application_revision = (
                await self.applications_service.fetch_application_revision(
                    project_id=project_id,
                    #
                    application_variant_ref=Reference(id=application_variant.id),
                )
            )

        if application_revision is None:
            return None

        simple_application = SimpleApplication(
            id=application.id,
            slug=application.slug,
            #
            name=application.name,
            description=application.description,
            #
            created_at=application.created_at,
            updated_at=application.updated_at,
            deleted_at=application.deleted_at,
            created_by_id=application.created_by_id,
            updated_by_id=application.updated_by_id,
            deleted_by_id=application.deleted_by_id,
            #
            flags=self._build_simple_application_flags(
                application_revision=application_revision,
            ),
            meta=application.meta,
            tags=application.tags,
            #
            variant_id=application_variant.id,
            revision_id=application_revision.id,
            #
            data=SimpleApplicationData(
                **(
                    application_revision.data.model_dump(mode="json")
                    if application_revision.data
                    else {}
                ),
            ),
        )

        return simple_application

    async def archive(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_id: UUID,
    ) -> Optional[SimpleApplication]:
        application = await self.applications_service.archive_application(
            project_id=project_id,
            user_id=user_id,
            #
            application_id=application_id,
        )

        if application is None:
            return None

        return await self.fetch(
            project_id=project_id,
            application_id=application_id,
        )

    async def unarchive(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        application_id: UUID,
    ) -> Optional[SimpleApplication]:
        application = await self.applications_service.unarchive_application(
            project_id=project_id,
            user_id=user_id,
            #
            application_id=application_id,
        )

        if application is None:
            return None

        return await self.fetch(
            project_id=project_id,
            application_id=application_id,
        )

    async def query(
        self,
        *,
        project_id: UUID,
        read_scope: AgentReadScope,
        #
        simple_application_query: Optional[SimpleApplicationQuery] = None,
        #
        application_refs: Optional[List[Reference]] = None,
        #
        include_archived: Optional[bool] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[SimpleApplication]:
        query_data = (
            simple_application_query.model_dump(
                mode="json",
                exclude_none=True,
                exclude_unset=True,
            )
            if simple_application_query
            else {}
        )
        requested_flags = (
            simple_application_query.flags if simple_application_query else None
        )
        query_data.pop("flags", None)
        application_query = ApplicationQuery(
            **query_data,
            flags=ApplicationArtifactQueryFlags(),
        )

        applications = await self.applications_service.query_applications(
            project_id=project_id,
            read_scope=read_scope,
            #
            application_query=application_query,
            #
            application_refs=application_refs,
            #
            include_archived=include_archived,
            #
            windowing=windowing,
        )

        simple_applications = []

        for application in applications:
            simple_application = await self.fetch(
                project_id=project_id,
                application_id=application.id,  # type: ignore
            )

            if simple_application:
                if not self._matches_requested_simple_application_flags(
                    simple_application=simple_application,
                    requested_flags=requested_flags,
                ):
                    continue

                simple_applications.append(simple_application)

        return simple_applications

    # --------------------------------------------------------------------------
