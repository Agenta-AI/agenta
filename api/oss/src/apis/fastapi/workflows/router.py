from inspect import isawaitable
from typing import Any, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, Body, Request, status, HTTPException, Depends
from fastapi.encoders import jsonable_encoder
from pydantic import ValidationError

from oss.src.apis.fastapi.shared.headers import HeaderMaskingRoute
from oss.src.utils.env import env
from oss.src.utils.logging import get_module_logger
from oss.src.utils.exceptions import intercept_exceptions, suppress_exceptions
from oss.src.utils.caching import invalidate_cache
from oss.src.core.events.utils import publish_revision_event

from oss.src.core.shared.dtos import (
    Reference,
)
from oss.src.core.git.utils import build_retrieval_info
from oss.src.core.git.types import CommitLockTimeout
from oss.src.core.embeds.exceptions import (
    EmbedReferenceInconsistentError,
    NonEmbeddableWorkflowReferenceError,
)
from oss.src.apis.fastapi.git.exceptions import handle_git_exceptions
from oss.src.apis.fastapi.workflows.exceptions import handle_workflow_exceptions
from oss.src.core.workflows.change_set import ChangeSetError, segment_name
from oss.src.core.workflows.service import (
    RevisionConflictError,
    WorkflowsService,
    SimpleWorkflowsService,
)
from oss.src.core.environments.service import (
    EnvironmentsService,
)
from oss.src.core.workflows.dtos import WorkflowRevisionCommit
from oss.src.core.environments.dtos import (
    EnvironmentRevisionCommit,
    EnvironmentRevisionDelta,
)
from oss.src.core.embeds.dtos import ErrorPolicy

from oss.src.apis.fastapi.workflows.models import (
    WorkflowCreateRequest,
    WorkflowEditRequest,
    WorkflowQueryRequest,
    WorkflowVariantForkRequest,
    WorkflowResponse,
    WorkflowsResponse,
    #
    WorkflowVariantCreateRequest,
    WorkflowVariantEditRequest,
    WorkflowVariantQueryRequest,
    WorkflowVariantResponse,
    WorkflowVariantsResponse,
    #
    WorkflowRevisionCreateRequest,
    WorkflowRevisionEditRequest,
    WorkflowRevisionQueryRequest,
    WorkflowRevisionRequirementsQueryRequest,
    WorkflowRevisionCommitRequest,
    WorkflowRevisionRetrieveRequest,
    WorkflowRevisionDeployRequest,
    WorkflowRevisionsLogRequest,
    WorkflowRevisionResponse,
    WorkflowRevisionsResponse,
    #
    #
    WorkflowRevisionResolveRequest,
    WorkflowRevisionResolveResponse,
    ResolutionInfo,
    #
    WorkflowCatalogTypeResponse,  # noqa: F401
    WorkflowCatalogTypesResponse,
    WorkflowCatalogHarnessResponse,  # noqa: F401
    WorkflowCatalogHarnessesResponse,
    WorkflowCatalogPresetResponse,
    WorkflowCatalogTemplateResponse,
    WorkflowCatalogTemplatesResponse,
    WorkflowCatalogPresetsResponse,
    #
    SimpleWorkflowCreateRequest,
    SimpleWorkflowEditRequest,
    SimpleWorkflowQueryRequest,
    SimpleWorkflowResponse,
    SimpleWorkflowsResponse,
)
from oss.src.apis.fastapi.shared.utils import (
    compute_next_windowing,
)
from oss.src.apis.fastapi.workflows.utils import (
    parse_workflow_query_request_from_params,
    parse_workflow_query_request_from_body,
    merge_workflow_query_requests,
    parse_workflow_variant_query_request_from_params,
    parse_workflow_variant_query_request_from_body,
    merge_workflow_variant_query_requests,
    parse_workflow_revision_query_request_from_params,
    merge_workflow_revision_query_requests,
)
from oss.src.apis.fastapi.environments.utils import (
    ensure_environment_deploy_allowed,
)
from oss.src.resources.workflows.catalog import (
    get_workflow_catalog_types,
    get_workflow_catalog_type,
    get_workflow_catalog_harnesses,
    get_workflow_catalog_harness,
    get_filtered_workflow_catalog_templates,
    get_workflow_catalog_template,
    get_filtered_workflow_catalog_presets,
    get_workflow_catalog_preset,
)


from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.permissions.service import check_action_access
from oss.src.apis.fastapi.shared.exceptions import FORBIDDEN_EXCEPTION
from oss.src.apis.fastapi.sharing.utils import (
    agent_owner_for_request,
    agent_read_scope_for_request,
    allow_agent,
    artifact_id_of,
    policy_for_request,
    visible_by_agent,
)
from oss.src.core.git.types import VariantForkError, VariantNotFound
from oss.src.core.shared.exceptions import EntityCreationConflict
from oss.src.core.sharing.dtos import SharedItemKind
from oss.src.core.agent_requirements.dtos import AgentRequirements
from oss.src.core.agent_requirements.service import AgentRequirementsService
from oss.src.utils.context import get_auth_scope
from oss.src.core.access.context import get_request_access
from oss.src.core.access.organizations import OrganizationAction, decide_organization
from oss.src.core.account_choices.items import run_person_id
from oss.src.middlewares.auth import request_run_envelope


log = get_module_logger(__name__)

_SANDBOX_CREDENTIAL_PATH = ("parameters", "agent", "sandbox", "credentials")


def _overlaps_sandbox_credentials(path: tuple[str, ...]) -> bool:
    if not path:
        return False
    common = min(len(path), len(_SANDBOX_CREDENTIAL_PATH))
    return path[:common] == _SANDBOX_CREDENTIAL_PATH[:common]


def _target_names(target: list) -> tuple[str, ...]:
    """A delta target as names, by the change-set engine's own rule, so an item operation
    on one credential counts as a change of the credentials. The names stop at a segment
    that names nothing."""
    names = []
    for segment in target:
        name = segment_name(segment)
        if not isinstance(name, str):
            break
        names.append(name)
    return tuple(names)


def _changes_sandbox_credentials(value: Any, path: tuple[str, ...] = ()) -> bool:
    if hasattr(value, "model_dump"):
        value = value.model_dump(mode="json", exclude_none=True)
    if isinstance(value, dict):
        for key, child in value.items():
            segments = tuple(
                part for part in str(key).replace("/", ".").split(".") if part
            )
            next_path = (*path, *segments)
            if len(next_path) >= 2 and next_path[-2:] == ("sandbox", "credentials"):
                return True
            if _changes_sandbox_credentials(child, next_path):
                return True
    elif isinstance(value, list):
        if path[-1:] in (("target",), ("path",)) and value:
            if _overlaps_sandbox_credentials(_target_names(value)):
                return True
        if path[-1:] == ("remove",):
            for item in value:
                if not isinstance(item, str):
                    continue
                segments = tuple(
                    part for part in item.replace("/", ".").split(".") if part
                )
                if _overlaps_sandbox_credentials(segments):
                    return True
        return any(_changes_sandbox_credentials(item, path) for item in value)
    return False


async def _require_secret_attachment_access(request: Request, payload: Any) -> None:
    serialized = (
        payload.model_dump(mode="json", exclude_none=True)
        if hasattr(payload, "model_dump")
        else payload
    )
    if not _changes_sandbox_credentials(serialized):
        return
    if not await check_action_access(  # type: ignore
        user_uid=request.state.user_id,
        project_id=request.state.project_id,
        permission=Permission.EDIT_SECRET,  # type: ignore
    ):
        raise FORBIDDEN_EXCEPTION  # type: ignore


async def _require_fork_secret_attachment_access(
    request: Request,
    workflows_service: WorkflowsService,
    workflow_fork_request: WorkflowVariantForkRequest,
) -> None:
    source_revision = await workflows_service.fetch_workflow_revision(
        project_id=UUID(request.state.project_id),
        workflow_variant_ref=workflow_fork_request.workflow_variant_ref,
        workflow_revision_ref=workflow_fork_request.workflow_revision_ref,
    )
    if source_revision is not None:
        await _require_secret_attachment_access(request, source_revision)


class WorkflowsRouter:
    def __init__(
        self,
        workflows_service: WorkflowsService,
        environments_service: EnvironmentsService,
    ):
        self.workflows_service = workflows_service
        self.environments_service = environments_service
        # Set at wiring, after the gateway services it reads exist.
        self.requirements_service: Optional[AgentRequirementsService] = None

        self.router = APIRouter(route_class=HeaderMaskingRoute)

        # WORKFLOW CATALOG -----------------------------------------------------

        self.router.add_api_route(
            "/catalog/types/",
            self.list_workflow_catalog_types,
            methods=["GET"],
            operation_id="list_workflow_catalog_types",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowCatalogTypesResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/catalog/types/{ag_type}",
            self.fetch_workflow_catalog_type,
            methods=["GET"],
            operation_id="fetch_workflow_catalog_type",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowCatalogTypeResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/catalog/harnesses/",
            self.list_workflow_catalog_harnesses,
            methods=["GET"],
            operation_id="list_workflow_catalog_harnesses",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowCatalogHarnessesResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/catalog/harnesses/{ag_harness}",
            self.fetch_workflow_catalog_harness,
            methods=["GET"],
            operation_id="fetch_workflow_catalog_harness",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowCatalogHarnessResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/catalog/templates/",
            self.list_workflow_catalog_templates,
            methods=["GET"],
            operation_id="list_workflow_catalog_templates",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowCatalogTemplatesResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/catalog/templates/{template_key}",
            self.fetch_workflow_catalog_template,
            methods=["GET"],
            operation_id="fetch_workflow_catalog_template",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowCatalogTemplateResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/catalog/templates/{template_key}/presets/",
            self.list_workflow_catalog_presets,
            methods=["GET"],
            operation_id="list_workflow_catalog_presets",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowCatalogPresetsResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/catalog/templates/{template_key}/presets/{preset_key}",
            self.fetch_workflow_catalog_preset,
            methods=["GET"],
            operation_id="fetch_workflow_catalog_preset",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowCatalogPresetResponse,
            response_model_exclude_none=True,
        )

        # WORKFLOWS ------------------------------------------------------------

        self.router.add_api_route(
            "/",
            self.create_workflow,
            methods=["POST"],
            operation_id="create_workflow",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{workflow_id}",
            self.fetch_workflow,
            methods=["GET"],
            operation_id="fetch_workflow",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{workflow_id}",
            self.edit_workflow,
            methods=["PUT"],
            operation_id="edit_workflow",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{workflow_id}/archive",
            self.archive_workflow,
            methods=["POST"],
            operation_id="archive_workflow",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{workflow_id}/unarchive",
            self.unarchive_workflow,
            methods=["POST"],
            operation_id="unarchive_workflow",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/query",
            self.query_workflows,
            methods=["POST"],
            operation_id="query_workflows",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowsResponse,
            response_model_exclude_none=True,
        )

        # WORKFLOW VARIANTS ----------------------------------------------------

        self.router.add_api_route(
            "/variants/",
            self.create_workflow_variant,
            methods=["POST"],
            operation_id="create_workflow_variant",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowVariantResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/variants/{workflow_variant_id}",
            self.fetch_workflow_variant,
            methods=["GET"],
            operation_id="fetch_workflow_variant",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowVariantResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/variants/{workflow_variant_id}",
            self.edit_workflow_variant,
            methods=["PUT"],
            operation_id="edit_workflow_variant",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowVariantResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/variants/{workflow_variant_id}/archive",
            self.archive_workflow_variant,
            methods=["POST"],
            operation_id="archive_workflow_variant",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowVariantResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/variants/{workflow_variant_id}/unarchive",
            self.unarchive_workflow_variant,
            methods=["POST"],
            operation_id="unarchive_workflow_variant",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowVariantResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/variants/query",
            self.query_workflow_variants,
            methods=["POST"],
            operation_id="query_workflow_variants",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowVariantsResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/variants/fork",
            self.fork_workflow_variant,
            methods=["POST"],
            operation_id="fork_workflow_variant",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowVariantResponse,
            response_model_exclude_none=True,
        )

        # WORKFLOW REVISIONS ---------------------------------------------------

        self.router.add_api_route(
            "/revisions/retrieve",
            self.retrieve_workflow_revision,
            methods=["POST"],
            operation_id="retrieve_workflow_revision",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/deploy",
            self.deploy_workflow_revision,
            methods=["POST"],
            operation_id="deploy_workflow_revision",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/",
            self.create_workflow_revision,
            methods=["POST"],
            operation_id="create_workflow_revision",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/{workflow_revision_id}",
            self.fetch_workflow_revision,
            methods=["GET"],
            operation_id="fetch_workflow_revision",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/{workflow_revision_id}",
            self.edit_workflow_revision,
            methods=["PUT"],
            operation_id="edit_workflow_revision",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/{workflow_revision_id}/archive",
            self.archive_workflow_revision,
            methods=["POST"],
            operation_id="archive_workflow_revision",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/{workflow_revision_id}/unarchive",
            self.unarchive_workflow_revision,
            methods=["POST"],
            operation_id="unarchive_workflow_revision",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/requirements/query",
            self.query_workflow_revision_requirements,
            methods=["POST"],
            operation_id="query_workflow_revision_requirements",
            status_code=status.HTTP_200_OK,
            response_model=AgentRequirements,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/query",
            self.query_workflow_revisions,
            methods=["POST"],
            operation_id="query_workflow_revisions",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowRevisionsResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/commit",
            self.commit_workflow_revision,
            methods=["POST"],
            operation_id="commit_workflow_revision",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/log",
            self.log_workflow_revisions,
            methods=["POST"],
            operation_id="log_workflow_revisions",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowRevisionsResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/resolve",
            self.resolve_workflow_revision_endpoint,
            methods=["POST"],
            operation_id="resolve_workflow_revision",
            status_code=status.HTTP_200_OK,
            response_model=WorkflowRevisionResolveResponse,
            response_model_exclude_none=True,
        )

    # SHARING --------------------------------------------------------------------

    async def _allow_variant_agent(
        self,
        request: Request,
        *,
        action: Permission,
        workflow_variant_id: UUID,
        unknown_allowed: bool = True,
    ) -> bool:
        """The policy of the agent a variant belongs to, read from the variant. An
        unknown variant is allowed (the route's own not-found path answers), unless
        `unknown_allowed` is False: a commit then answers `VariantNotFound` for an
        unknown and a hidden variant alike."""
        variant = await self.workflows_service.fetch_workflow_variant(
            project_id=UUID(request.state.project_id),
            workflow_variant_ref=Reference(id=workflow_variant_id),
        )
        if variant is None:
            return unknown_allowed
        return await allow_agent(
            request, action=action, artifact_id=artifact_id_of(variant)
        )

    async def _allow_revision_agent(
        self, request: Request, *, action: Permission, workflow_revision_id: UUID
    ) -> bool:
        """The policy of the agent a revision belongs to, read from the revision."""
        revision = await self.workflows_service.fetch_workflow_revision(
            project_id=UUID(request.state.project_id),
            workflow_revision_ref=Reference(id=workflow_revision_id),
        )
        if revision is None:
            return True
        return await allow_agent(
            request, action=action, artifact_id=artifact_id_of(revision)
        )

    # WORKFLOW CATALOG ---------------------------------------------------------

    @intercept_exceptions()
    async def list_workflow_catalog_types(
        self,
    ) -> WorkflowCatalogTypesResponse:
        """
        List the shared JSON Schema fragments available to workflow schemas.

        Workflow input/output schemas reference these via `x-ag-type-ref` (for
        example, `message` or `prompt`). Use this endpoint to discover what
        type keys exist before building a schema.

        See: [Workflows](/reference/api-guide/workflows).
        """
        types = get_workflow_catalog_types()

        return WorkflowCatalogTypesResponse(
            count=len(types),
            types=types,
        )

    @intercept_exceptions()
    async def fetch_workflow_catalog_type(
        self,
        *,
        ag_type: str,
    ) -> WorkflowCatalogTypeResponse:
        """
        Return the JSON Schema for a single shared type key.

        Returns 404 when the `ag_type` is not part of the shipped catalog.

        See: [Workflows](/reference/api-guide/workflows).
        """
        workflow_type = get_workflow_catalog_type(ag_type=ag_type)

        if workflow_type is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Unknown ag-type: {ag_type}",
            )

        return WorkflowCatalogTypeResponse(
            count=1,
            type=workflow_type,
        )

    @intercept_exceptions()
    async def list_workflow_catalog_harnesses(
        self,
    ) -> WorkflowCatalogHarnessesResponse:
        """
        List the agent harness records shipped with the product.

        Each record carries the harness `capabilities` (providers, deployments, connection
        modes, model selection, models). A workflow's harness field references one via
        `x-ag-harness-ref`, resolved against `/catalog/harnesses/{ag_harness}`.

        See: [Workflows](/reference/api-guide/workflows).
        """
        harnesses = get_workflow_catalog_harnesses()

        return WorkflowCatalogHarnessesResponse(
            count=len(harnesses),
            harnesses=harnesses,
        )

    @intercept_exceptions()
    async def fetch_workflow_catalog_harness(
        self,
        *,
        ag_harness: str,
    ) -> WorkflowCatalogHarnessResponse:
        """
        Return a single harness record (with its `capabilities`).

        Returns 404 when the `ag_harness` is not part of the shipped catalog.

        See: [Workflows](/reference/api-guide/workflows).
        """
        harness = get_workflow_catalog_harness(ag_harness=ag_harness)

        if harness is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Unknown ag-harness: {ag_harness}",
            )

        return WorkflowCatalogHarnessResponse(
            count=1,
            harness=harness,
        )

    @intercept_exceptions()
    @suppress_exceptions(
        default=WorkflowCatalogTemplatesResponse(), exclude=[HTTPException]
    )
    async def list_workflow_catalog_templates(
        self,
        *,
        include_archived: Optional[bool] = None,
        is_application: Optional[bool] = None,
        is_evaluator: Optional[bool] = None,
        is_snippet: Optional[bool] = None,
    ) -> WorkflowCatalogTemplatesResponse:
        """
        List workflow blueprints shipped with the product.

        Filter by domain with `is_application`, `is_evaluator`, or
        `is_snippet`. Archived templates are hidden unless `include_archived`
        is true. Templates are global and read-only.

        See: [Workflows](/reference/api-guide/workflows).
        """
        entries = get_filtered_workflow_catalog_templates(
            is_application=is_application,
            is_evaluator=is_evaluator,
            is_snippet=is_snippet,
        )

        templates = [
            template
            for template in entries
            if include_archived or not (template.flags and template.flags.is_archived)
        ]

        return WorkflowCatalogTemplatesResponse(
            count=len(templates),
            templates=templates,
        )

    @intercept_exceptions()
    @suppress_exceptions(
        default=WorkflowCatalogTemplateResponse(), exclude=[HTTPException]
    )
    async def fetch_workflow_catalog_template(
        self,
        *,
        template_key: str,
    ) -> WorkflowCatalogTemplateResponse:
        """
        Return a single workflow template by its key.

        Returns `count=0` when the template is not found. Templates are global
        metadata and are not scoped to a project.

        See: [Workflows](/reference/api-guide/workflows).
        """
        template = get_workflow_catalog_template(template_key=template_key)

        return WorkflowCatalogTemplateResponse(
            count=1 if template else 0,
            template=template,
        )

    @intercept_exceptions()
    @suppress_exceptions(
        default=WorkflowCatalogPresetsResponse(), exclude=[HTTPException]
    )
    async def list_workflow_catalog_presets(
        self,
        *,
        template_key: str,
        include_archived: Optional[bool] = None,
    ) -> WorkflowCatalogPresetsResponse:
        """
        List presets defined against a template.

        Presets are named parameter sets that can be committed as the first
        revision of a new variant. Returns an empty list when a template has
        no canned presets.

        See: [Workflows](/reference/api-guide/workflows).
        """
        presets = [
            preset
            for preset in get_filtered_workflow_catalog_presets(
                template_key=template_key,
            )
            if include_archived or not (preset.flags and preset.flags.is_archived)
        ]

        return WorkflowCatalogPresetsResponse(
            count=len(presets),
            presets=presets,
        )

    @intercept_exceptions()
    @suppress_exceptions(
        default=WorkflowCatalogPresetResponse(), exclude=[HTTPException]
    )
    async def fetch_workflow_catalog_preset(
        self,
        *,
        template_key: str,
        preset_key: str,
    ) -> WorkflowCatalogPresetResponse:
        """
        Return a single preset for a template by key.

        Returns `count=0` when the preset is not defined.

        See: [Workflows](/reference/api-guide/workflows).
        """
        preset = get_workflow_catalog_preset(
            template_key=template_key,
            preset_key=preset_key,
        )

        return WorkflowCatalogPresetResponse(
            count=1 if preset else 0,
            preset=preset,
        )

    # WORKFLOWS ----------------------------------------------------------------

    @intercept_exceptions()
    @handle_workflow_exceptions()
    async def create_workflow(
        self,
        request: Request,
        *,
        workflow_create_request: WorkflowCreateRequest,
    ) -> WorkflowResponse:
        """
        Create a workflow artifact.

        Creates the top-level container only; commit a revision on a variant
        before the workflow can be retrieved or invoked. Use when you need the
        lower-level primitive — pick `/applications/` for serving logic or
        `/evaluators/` for scoring logic.

        See: [Workflows](/reference/api-guide/workflows),
        [Versioning](/reference/api-guide/versioning).
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        workflow = await self.workflows_service.create_workflow(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            workflow_create=workflow_create_request.workflow,
            #
            access=policy_for_request(
                request,
                kind=SharedItemKind.AGENT,
                requested=workflow_create_request.workflow.visibility,
            ),
        )

        # Invalidate legacy caches so the registry/apps list reflects the new workflow
        await invalidate_cache(project_id=request.state.project_id)

        workflow_response = WorkflowResponse(
            count=1 if workflow else 0,
            workflow=workflow,
        )

        return workflow_response

    @intercept_exceptions()
    @suppress_exceptions(default=WorkflowResponse(), exclude=[HTTPException])
    async def fetch_workflow(
        self,
        request: Request,
        *,
        workflow_id: UUID,
    ) -> WorkflowResponse:
        """
        Fetch a workflow artifact by ID.

        Returns the artifact only — variants and revisions are not included.
        Use `/workflows/variants/query` and `/workflows/revisions/query` for
        the child entities.

        See: [Workflows](/reference/api-guide/workflows).
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        workflow = await self.workflows_service.fetch_workflow(
            project_id=UUID(request.state.project_id),
            #
            workflow_ref=Reference(id=workflow_id),
        )
        if workflow and not await allow_agent(
            request, action=Permission.VIEW_WORKFLOWS, artifact_id=workflow.id
        ):
            workflow = None

        workflow_response = WorkflowResponse(
            count=1 if workflow else 0,
            workflow=workflow,
        )

        return workflow_response

    @intercept_exceptions()
    async def edit_workflow(
        self,
        request: Request,
        *,
        workflow_id: UUID,
        #
        workflow_edit_request: WorkflowEditRequest,
    ) -> WorkflowResponse:
        """
        Update artifact-level fields on a workflow.

        The `id` in the body must match the path parameter. Only supplied
        fields are modified. Configuration (parameters, URL, schemas) lives on
        revisions — commit a new revision to change those.

        See: [Workflows](/reference/api-guide/workflows),
        [Versioning](/reference/api-guide/versioning).
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if str(workflow_id) != str(workflow_edit_request.workflow.id):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Workflow ID in path does not match workflow ID in request body.",
            )

        # A present name must not be empty or whitespace-only: a blank artifact name renders as an
        # unreadable row in every list, and the shared ArtifactEdit shape carries no constraint (an
        # omitted name still means "no change"). The LLM-facing rename_agent schema already rejects
        # this; the check closes the direct-API hole.
        edit_name = workflow_edit_request.workflow.name
        if edit_name is not None and not edit_name.strip():
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="workflow.name must contain a non-whitespace character.",
            )

        workflow = (
            await self.workflows_service.edit_workflow(
                project_id=UUID(request.state.project_id),
                user_id=UUID(request.state.user_id),
                #
                workflow_edit=workflow_edit_request.workflow,
            )
            if await allow_agent(
                request, action=Permission.EDIT_WORKFLOWS, artifact_id=workflow_id
            )
            else None
        )

        if not workflow:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Workflow not found.",
            )

        workflow_response = WorkflowResponse(
            count=1,
            workflow=workflow,
        )

        return workflow_response

    @intercept_exceptions()
    async def archive_workflow(
        self,
        request: Request,
        *,
        workflow_id: UUID,
    ) -> WorkflowResponse:
        """
        Archive a workflow artifact (soft delete).

        Sets `deleted_at` on the workflow and its variants. Archived
        workflows are hidden from queries unless `include_archived=true`.
        Revision IDs remain resolvable so historical traces stay intact.

        See: [Versioning](/reference/api-guide/versioning).
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore
        if not await allow_agent(
            request, action=Permission.EDIT_WORKFLOWS, artifact_id=workflow_id
        ):
            return WorkflowResponse(count=0, workflow=None)

        workflow = await self.workflows_service.archive_workflow(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            workflow_id=workflow_id,
        )

        # Invalidate legacy caches so the registry/apps list reflects the change
        await invalidate_cache(project_id=request.state.project_id)

        workflow_response = WorkflowResponse(
            count=1 if workflow else 0,
            workflow=workflow,
        )

        return workflow_response

    @intercept_exceptions()
    async def unarchive_workflow(
        self,
        request: Request,
        *,
        workflow_id: UUID,
    ) -> WorkflowResponse:
        """
        Restore a previously archived workflow.

        Clears `deleted_at` on the workflow. Archived variants and revisions
        are restored with the workflow.

        See: [Versioning](/reference/api-guide/versioning).
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore
        if not await allow_agent(
            request, action=Permission.EDIT_WORKFLOWS, artifact_id=workflow_id
        ):
            return WorkflowResponse(count=0, workflow=None)

        workflow = await self.workflows_service.unarchive_workflow(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            workflow_id=workflow_id,
        )

        # Invalidate legacy caches so the registry/apps list reflects the change
        await invalidate_cache(project_id=request.state.project_id)

        workflow_response = WorkflowResponse(
            count=1 if workflow else 0,
            workflow=workflow,
        )

        return workflow_response

    @intercept_exceptions()
    @suppress_exceptions(default=WorkflowsResponse(), exclude=[HTTPException])
    async def query_workflows(
        self,
        request: Request,
        *,
        query_request_params: Optional[WorkflowQueryRequest] = Depends(
            parse_workflow_query_request_from_params
        ),
    ) -> WorkflowsResponse:
        """
        Query workflow artifacts with filters and pagination.

        Accepts the same filters as query parameters or in the request body;
        body fields win when both are supplied. Results are ordered by
        creation time; pass `windowing.next` back for the following page.

        See: [Query Pattern](/reference/api-guide/query-pattern).
        """
        body_json = None
        query_request_body = None

        try:
            body_json = await request.json()

            if body_json:
                query_request_body = parse_workflow_query_request_from_body(**body_json)

        except Exception:  # pylint: disable=bare-except
            pass

        workflow_query_request = merge_workflow_query_requests(
            query_request_params,
            query_request_body,
        )

        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        workflows = await self.workflows_service.query_workflows(
            project_id=UUID(request.state.project_id),
            read_scope=await agent_read_scope_for_request(request),
            #
            workflow_query=workflow_query_request.workflow,
            #
            workflow_refs=workflow_query_request.workflow_refs,
            #
            include_archived=workflow_query_request.include_archived,
            #
            windowing=workflow_query_request.windowing,
        )

        next_windowing = compute_next_windowing(
            entities=workflows,
            attribute="id",
            windowing=workflow_query_request.windowing,
            order="descending",
        )

        workflows_response = WorkflowsResponse(
            count=len(workflows),
            workflows=workflows,
            windowing=next_windowing,
        )

        return workflows_response

    # WORKFLOW VARIANTS --------------------------------------------------------

    @intercept_exceptions()
    @handle_workflow_exceptions()
    async def create_workflow_variant(
        self,
        request: Request,
        *,
        workflow_variant_create_request: WorkflowVariantCreateRequest,
    ) -> WorkflowVariantResponse:
        """
        Create a new variant under an existing workflow.

        Variants are branches of an artifact's history; each maintains its own
        revision log. Variant slugs are unique within the project — reuse of a
        slug already in use returns a 409 conflict.

        See: [Versioning](/reference/api-guide/versioning).
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore
        artifact_id = artifact_id_of(workflow_variant_create_request.workflow_variant)
        if not await allow_agent(
            request, action=Permission.EDIT_WORKFLOWS, artifact_id=artifact_id
        ):
            # What a variant of an unknown workflow answers: the foreign key conflict.
            raise EntityCreationConflict(conflict={"artifact_id": str(artifact_id)})

        workflow_variant = await self.workflows_service.create_workflow_variant(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            workflow_variant_create=workflow_variant_create_request.workflow_variant,
        )

        # Invalidate legacy caches so the registry page reflects the new variant
        await invalidate_cache(project_id=request.state.project_id)

        workflow_variant_response = WorkflowVariantResponse(
            count=1 if workflow_variant else 0,
            workflow_variant=workflow_variant,
        )

        return workflow_variant_response

    @intercept_exceptions()
    @suppress_exceptions(default=WorkflowVariantResponse(), exclude=[HTTPException])
    async def fetch_workflow_variant(
        self,
        request: Request,
        *,
        workflow_variant_id: UUID,
    ) -> WorkflowVariantResponse:
        """
        Fetch a workflow variant by ID.

        Returns the variant metadata only — use
        `/workflows/revisions/retrieve` or `/workflows/revisions/log` for the
        variant's revisions.

        See: [Workflows](/reference/api-guide/workflows).
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        workflow_variant = await self.workflows_service.fetch_workflow_variant(
            project_id=UUID(request.state.project_id),
            #
            workflow_variant_ref=Reference(id=workflow_variant_id),
        )
        if workflow_variant and not await allow_agent(
            request,
            action=Permission.VIEW_WORKFLOWS,
            artifact_id=artifact_id_of(workflow_variant),
        ):
            workflow_variant = None

        workflow_variant_response = WorkflowVariantResponse(
            count=1 if workflow_variant else 0,
            workflow_variant=workflow_variant,
        )

        return workflow_variant_response

    @intercept_exceptions()
    async def edit_workflow_variant(
        self,
        request: Request,
        *,
        workflow_variant_id: UUID,
        #
        workflow_variant_edit_request: WorkflowVariantEditRequest,
    ) -> WorkflowVariantResponse:
        """
        Update metadata on a workflow variant.

        The `id` in the body must match the path parameter. Revisions on the
        variant are not affected — commit a new revision to change data.

        See: [Versioning](/reference/api-guide/versioning).
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if str(workflow_variant_id) != str(
            workflow_variant_edit_request.workflow_variant.id
        ):
            return WorkflowVariantResponse()
        if not await self._allow_variant_agent(
            request,
            action=Permission.EDIT_WORKFLOWS,
            workflow_variant_id=workflow_variant_id,
        ):
            return WorkflowVariantResponse(count=0, workflow_variant=None)

        workflow_variant = await self.workflows_service.edit_workflow_variant(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            workflow_variant_edit=workflow_variant_edit_request.workflow_variant,
        )

        workflow_variant_response = WorkflowVariantResponse(
            count=1 if workflow_variant else 0,
            workflow_variant=workflow_variant,
        )

        return workflow_variant_response

    @intercept_exceptions()
    async def archive_workflow_variant(
        self,
        request: Request,
        *,
        workflow_variant_id: UUID,
    ) -> WorkflowVariantResponse:
        """
        Archive a workflow variant.

        Soft-deletes the variant and its revisions. Archived variants are
        hidden from queries unless `include_archived=true`. See
        [Versioning](/reference/api-guide/versioning).
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore
        if not await self._allow_variant_agent(
            request,
            action=Permission.EDIT_WORKFLOWS,
            workflow_variant_id=workflow_variant_id,
        ):
            return WorkflowVariantResponse(count=0, workflow_variant=None)

        workflow_variant = await self.workflows_service.archive_workflow_variant(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            workflow_variant_id=workflow_variant_id,
        )

        # Invalidate legacy caches so the registry/apps list reflects the change
        await invalidate_cache(project_id=request.state.project_id)

        workflow_variant_response = WorkflowVariantResponse(
            count=1 if workflow_variant else 0,
            workflow_variant=workflow_variant,
        )

        return workflow_variant_response

    @intercept_exceptions()
    async def unarchive_workflow_variant(
        self,
        request: Request,
        *,
        workflow_variant_id: UUID,
    ) -> WorkflowVariantResponse:
        """
        Restore a previously archived workflow variant.

        Clears `deleted_at` on the variant and its revisions. See
        [Versioning](/reference/api-guide/versioning).
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore
        if not await self._allow_variant_agent(
            request,
            action=Permission.EDIT_WORKFLOWS,
            workflow_variant_id=workflow_variant_id,
        ):
            return WorkflowVariantResponse(count=0, workflow_variant=None)

        workflow_variant = await self.workflows_service.unarchive_workflow_variant(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            workflow_variant_id=workflow_variant_id,
        )

        # Invalidate legacy caches so the registry/apps list reflects the change
        await invalidate_cache(project_id=request.state.project_id)

        workflow_variant_response = WorkflowVariantResponse(
            count=1 if workflow_variant else 0,
            workflow_variant=workflow_variant,
        )

        return workflow_variant_response

    @intercept_exceptions()
    @suppress_exceptions(default=WorkflowVariantsResponse(), exclude=[HTTPException])
    async def query_workflow_variants(
        self,
        request: Request,
        *,
        query_request_params: Optional[WorkflowVariantQueryRequest] = Depends(
            parse_workflow_variant_query_request_from_params
        ),
    ) -> WorkflowVariantsResponse:
        """
        Query workflow variants with filters and pagination.

        Scope the query by `workflow_refs` (parent artifact) or
        `workflow_variant_refs` (specific variants). Accepts the same fields
        as query parameters or in the request body.

        See: [Query Pattern](/reference/api-guide/query-pattern).
        """
        body_json = None
        query_request_body = None

        try:
            body_json = await request.json()

            if body_json:
                query_request_body = parse_workflow_variant_query_request_from_body(
                    **body_json
                )

        except Exception:  # pylint: disable=bare-except
            pass

        workflow_variant_query_request = merge_workflow_variant_query_requests(
            query_request_params,
            query_request_body,
        )

        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        workflow_variants = await self.workflows_service.query_workflow_variants(
            project_id=UUID(request.state.project_id),
            read_scope=await agent_read_scope_for_request(request),
            #
            workflow_variant_query=workflow_variant_query_request.workflow_variant,
            #
            workflow_refs=workflow_variant_query_request.workflow_refs,
            workflow_variant_refs=workflow_variant_query_request.workflow_variant_refs,
            #
            include_archived=workflow_variant_query_request.include_archived,
            #
            windowing=workflow_variant_query_request.windowing,
        )

        next_windowing = compute_next_windowing(
            entities=workflow_variants,
            attribute="id",
            windowing=workflow_variant_query_request.windowing,
            order="descending",
        )

        workflow_variants_response = WorkflowVariantsResponse(
            count=len(workflow_variants),
            workflow_variants=workflow_variants,
            windowing=next_windowing,
        )

        return workflow_variants_response

    @intercept_exceptions()
    @handle_workflow_exceptions()
    @handle_git_exceptions()
    async def fork_workflow_variant(
        self,
        request: Request,
        *,
        workflow_fork_request: WorkflowVariantForkRequest,
    ) -> WorkflowVariantResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        source = await self.workflows_service.fetch_workflow_revision(
            project_id=UUID(request.state.project_id),
            workflow_variant_ref=workflow_fork_request.workflow_variant_ref,
            workflow_revision_ref=workflow_fork_request.workflow_revision_ref,
        )
        if source and not await allow_agent(
            request,
            action=Permission.EDIT_WORKFLOWS,
            artifact_id=artifact_id_of(source),
        ):
            # What a fork of an unknown source answers.
            raise VariantForkError("Fork source variant could not be resolved.")

        await _require_fork_secret_attachment_access(
            request,
            self.workflows_service,
            workflow_fork_request,
        )

        workflow_variant = await self.workflows_service.fork_workflow_variant(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            workflow_variant_fork=workflow_fork_request.workflow_variant,
            workflow_variant_ref=workflow_fork_request.workflow_variant_ref,
            workflow_revision_ref=workflow_fork_request.workflow_revision_ref,
        )

        # Invalidate legacy caches so the registry page reflects the forked variant
        await invalidate_cache(project_id=request.state.project_id)

        workflow_variant_response = WorkflowVariantResponse(
            count=1 if workflow_variant else 0,
            workflow_variant=workflow_variant,
        )

        return workflow_variant_response

    # WORKFLOW REVISIONS -------------------------------------------------------

    @intercept_exceptions()
    @handle_workflow_exceptions()
    @handle_git_exceptions()
    async def create_workflow_revision(
        self,
        request: Request,
        *,
        workflow_revision_create_request: WorkflowRevisionCreateRequest,
    ) -> WorkflowRevisionResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        create_variant_id = (
            workflow_revision_create_request.workflow_revision.workflow_variant_id
        )
        if create_variant_id and not await self._allow_variant_agent(
            request,
            action=Permission.EDIT_WORKFLOWS,
            workflow_variant_id=create_variant_id,
            unknown_allowed=False,
        ):
            raise VariantNotFound(variant_id=create_variant_id)

        await _require_secret_attachment_access(
            request, workflow_revision_create_request.workflow_revision
        )

        workflow_revision = await self.workflows_service.commit_workflow_revision(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            workflow_revision_commit=WorkflowRevisionCommit(
                **workflow_revision_create_request.workflow_revision.model_dump(
                    mode="json",
                    exclude_none=True,
                ),
                message="Initial revision",
            ),
            #
            initial=True,
            #
            first_agent_owner_user_id=policy_for_request(
                request, kind=SharedItemKind.AGENT
            ).owner_user_id,
        )

        # Invalidate legacy caches so the registry page reflects the new revision
        await invalidate_cache(project_id=request.state.project_id)

        await _emit_committed_revision_data_event(
            request=request,
            workflow_revision=workflow_revision,
        )

        workflow_revision_response = WorkflowRevisionResponse(
            count=1 if workflow_revision else 0,
            workflow_revision=workflow_revision,
        )

        return workflow_revision_response

    @intercept_exceptions()
    async def query_workflow_revision_requirements(
        self,
        request: Request,
        *,
        body: WorkflowRevisionRequirementsQueryRequest,
    ) -> AgentRequirements:
        """The items an agent names that need setup where it runs.

        Reads references only and never changes the agent. Saving never runs this check.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore
        assert self.requirements_service is not None, "wired in entrypoints/routers.py"

        parameters = body.parameters
        artifact_id: Optional[UUID] = body.workflow_id
        if body.workflow_revision_ref is None:
            if artifact_id is not None and not await allow_agent(
                request,
                action=Permission.VIEW_WORKFLOWS,
                artifact_id=artifact_id,
            ):
                raise HTTPException(status_code=404, detail="Workflow not found.")
        else:
            revision = await self.workflows_service.fetch_workflow_revision(
                project_id=UUID(request.state.project_id),
                #
                workflow_revision_ref=body.workflow_revision_ref,
            )
            artifact_id = artifact_id_of(revision) if revision else None
            if (
                revision is None
                # Another agent's revision: the answer an unknown revision gets.
                or (body.workflow_id is not None and body.workflow_id != artifact_id)
                or not await allow_agent(
                    request,
                    action=Permission.VIEW_WORKFLOWS,
                    artifact_id=artifact_id,
                )
            ):
                raise HTTPException(status_code=404, detail="Revision not found.")
            parameters = revision.data.parameters if revision.data else None

        async def _allowed(permission: Permission) -> bool:
            return bool(
                await check_action_access(  # type: ignore
                    user_uid=request.state.user_id,
                    project_id=request.state.project_id,
                    permission=permission,  # type: ignore
                )
            )

        async def _can_edit_agent() -> bool:
            if not await _allowed(Permission.EDIT_WORKFLOWS):
                return False
            if artifact_id is None:
                return True
            return bool(
                await allow_agent(
                    request,
                    action=Permission.EDIT_WORKFLOWS,
                    artifact_id=artifact_id,
                )
            )

        async def _may_run_agent() -> bool:
            if not await _allowed(Permission.RUN_SESSIONS):
                return False
            return bool(
                await allow_agent(
                    request,
                    action=Permission.RUN_SESSIONS,
                    artifact_id=artifact_id,
                )
            )

        async def _manages_organization() -> bool:
            organization_id = getattr(request.state, "organization_id", None)
            if not organization_id:
                return False
            decision = await decide_organization(
                access=get_request_access(),
                organization_id=UUID(str(organization_id)),
                action=OrganizationAction.MANAGE_ORGANIZATION_SECRETS,
            )
            return bool(decision.allowed)

        return await self.requirements_service.check(
            scope=get_auth_scope(),
            parameters=parameters if isinstance(parameters, dict) else None,
            artifact_id=artifact_id,
            run_person_id=run_person_id(request_run_envelope(request)),
            can_edit_agent=_can_edit_agent,
            allowed=_allowed,
            may_run_agent=_may_run_agent,
            manages_organization=_manages_organization,
        )

    @intercept_exceptions()
    @suppress_exceptions(default=WorkflowRevisionResponse(), exclude=[HTTPException])
    async def fetch_workflow_revision(
        self,
        request: Request,
        *,
        workflow_revision_id: UUID,
    ) -> WorkflowRevisionResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        workflow_revision = await self.workflows_service.fetch_workflow_revision(
            project_id=UUID(request.state.project_id),
            #
            workflow_revision_ref=Reference(id=workflow_revision_id),
        )
        if workflow_revision and not await allow_agent(
            request,
            action=Permission.VIEW_WORKFLOWS,
            artifact_id=artifact_id_of(workflow_revision),
        ):
            workflow_revision = None

        await publish_revision_event(
            request=request,
            domain="workflow",
            action="fetch",
            revision=workflow_revision,
            count=1 if workflow_revision else 0,
        )

        workflow_revision_response = WorkflowRevisionResponse(
            count=1 if workflow_revision else 0,
            workflow_revision=workflow_revision,
        )

        return workflow_revision_response

    @intercept_exceptions()
    async def edit_workflow_revision(
        self,
        request: Request,
        *,
        workflow_revision_id: UUID,
        #
        workflow_revision_request: WorkflowRevisionEditRequest,
    ) -> WorkflowRevisionResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if str(workflow_revision_id) != str(
            workflow_revision_request.workflow_revision.id
        ):
            return WorkflowRevisionResponse()
        if not await self._allow_revision_agent(
            request,
            action=Permission.EDIT_WORKFLOWS,
            workflow_revision_id=workflow_revision_id,
        ):
            return WorkflowRevisionResponse(count=0, workflow_revision=None)

        workflow_revision = await self.workflows_service.edit_workflow_revision(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            workflow_revision_edit=workflow_revision_request.workflow_revision,
        )

        workflow_revision_response = WorkflowRevisionResponse(
            count=1 if workflow_revision else 0,
            workflow_revision=workflow_revision,
        )

        return workflow_revision_response

    @intercept_exceptions()
    async def archive_workflow_revision(
        self,
        request: Request,
        *,
        workflow_revision_id: UUID,
    ) -> WorkflowRevisionResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore
        if not await self._allow_revision_agent(
            request,
            action=Permission.EDIT_WORKFLOWS,
            workflow_revision_id=workflow_revision_id,
        ):
            return WorkflowRevisionResponse(count=0, workflow_revision=None)

        workflow_revision = await self.workflows_service.archive_workflow_revision(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            workflow_revision_id=workflow_revision_id,
        )

        # Invalidate legacy caches so the registry page reflects the change
        await invalidate_cache(project_id=request.state.project_id)

        workflow_revision_response = WorkflowRevisionResponse(
            count=1 if workflow_revision else 0,
            workflow_revision=workflow_revision,
        )

        return workflow_revision_response

    @intercept_exceptions()
    async def unarchive_workflow_revision(
        self,
        request: Request,
        *,
        workflow_revision_id: UUID,
    ) -> WorkflowRevisionResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore
        if not await self._allow_revision_agent(
            request,
            action=Permission.EDIT_WORKFLOWS,
            workflow_revision_id=workflow_revision_id,
        ):
            return WorkflowRevisionResponse(count=0, workflow_revision=None)

        workflow_revision = await self.workflows_service.unarchive_workflow_revision(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            workflow_revision_id=workflow_revision_id,
        )

        # Invalidate legacy caches so the registry page reflects the change
        await invalidate_cache(project_id=request.state.project_id)

        workflow_revision_response = WorkflowRevisionResponse(
            count=1 if workflow_revision else 0,
            workflow_revision=workflow_revision,
        )

        return workflow_revision_response

    @intercept_exceptions()
    @suppress_exceptions(default=WorkflowRevisionsResponse(), exclude=[HTTPException])
    async def query_workflow_revisions(
        self,
        request: Request,
        query_request_params: Optional[WorkflowRevisionQueryRequest] = Depends(
            parse_workflow_revision_query_request_from_params
        ),
        query_request_body: Optional[WorkflowRevisionQueryRequest] = Body(None),
    ) -> WorkflowRevisionsResponse:
        try:
            workflow_revision_query_request = merge_workflow_revision_query_requests(
                query_request_params, query_request_body
            )
        except ValidationError as exc:
            # Merging re-runs request validation, so an invalid params/body combination
            # must reach the caller as 422 instead of being suppressed into an empty 200.
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=jsonable_encoder(exc.errors()),
            ) from exc

        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        workflow_revisions = await self.workflows_service.query_workflow_revisions(
            project_id=UUID(request.state.project_id),
            read_scope=await agent_read_scope_for_request(request),
            #
            workflow_revision_query=workflow_revision_query_request.workflow_revision,
            #
            workflow_refs=workflow_revision_query_request.workflow_refs,
            workflow_variant_refs=workflow_revision_query_request.workflow_variant_refs,
            workflow_revision_refs=workflow_revision_query_request.workflow_revision_refs,
            #
            include_archived=workflow_revision_query_request.include_archived,
            #
            grouping=workflow_revision_query_request.grouping,
            #
            windowing=workflow_revision_query_request.windowing,
        )

        next_windowing = (
            None
            if workflow_revision_query_request.grouping
            else compute_next_windowing(
                entities=workflow_revisions,
                attribute="id",
                windowing=workflow_revision_query_request.windowing,
                order="descending",
            )
        )

        await publish_revision_event(
            request=request,
            domain="workflow",
            action="query",
            revisions=workflow_revisions,
            count=len(workflow_revisions),
        )

        if workflow_revision_query_request.include_data is False:
            workflow_revisions = [
                workflow_revision.model_copy(update={"data": None})
                for workflow_revision in workflow_revisions
            ]

        workflow_revisions_response = WorkflowRevisionsResponse(
            count=len(workflow_revisions),
            workflow_revisions=workflow_revisions,
            windowing=next_windowing,
        )

        return workflow_revisions_response

    @intercept_exceptions()
    @handle_workflow_exceptions()
    @handle_git_exceptions()
    async def commit_workflow_revision(
        self,
        request: Request,
        *,
        workflow_variant_id: Optional[UUID] = None,
        #
        workflow_revision_commit_request: WorkflowRevisionCommitRequest,
    ) -> WorkflowRevisionResponse:
        """The human and SDK route: no write scope, the caller owns the whole revision."""
        return await self._commit_workflow_revision(
            request=request,
            workflow_variant_id=workflow_variant_id,
            workflow_revision_commit_request=workflow_revision_commit_request,
            scope_policy=None,
        )

    async def _commit_workflow_revision(
        self,
        *,
        request: Request,
        workflow_variant_id: Optional[UUID],
        workflow_revision_commit_request: WorkflowRevisionCommitRequest,
        scope_policy,
    ) -> WorkflowRevisionResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if workflow_variant_id is not None and str(workflow_variant_id) != str(
            workflow_revision_commit_request.workflow_revision.workflow_variant_id
        ):
            return WorkflowRevisionResponse()

        workflow_revision_commit = workflow_revision_commit_request.workflow_revision

        variant_id = (
            workflow_revision_commit.workflow_variant_id
            or workflow_revision_commit.variant_id
        )
        if variant_id is None:
            raise HTTPException(
                status_code=400,
                detail="workflow_revision.workflow_variant_id is required when committing a workflow revision.",
            )
        # The agent comes from the variant, never from the body's own workflow id. A static
        # workflow with editable fields is visible to the whole project and has no owner,
        # and its variant has no row before the project's first commit.
        if not self.workflows_service.static_editable_paths(
            variant_id
        ) and not await self._allow_variant_agent(
            request,
            action=Permission.EDIT_WORKFLOWS,
            workflow_variant_id=variant_id,
            unknown_allowed=False,
        ):
            raise VariantNotFound(variant_id=variant_id)

        # A commit carries data (full replace) or delta (ops merged onto the latest revision),
        # never both. Empty is allowed only as the v0 seed (intentionally null data/flags/meta);
        # once the variant has a data revision, an empty commit is rejected.
        has_data = bool(
            workflow_revision_commit.data
            and workflow_revision_commit.data.model_dump(mode="json", exclude_none=True)
        )
        has_delta = workflow_revision_commit.delta is not None
        if has_data and has_delta:
            raise HTTPException(
                status_code=400,
                detail="Provide either data or delta for a commit, not both.",
            )

        secret_access_payload: Any = workflow_revision_commit
        if has_data and not _changes_sandbox_credentials(workflow_revision_commit):
            current_revision = await self.workflows_service.fetch_workflow_revision(
                project_id=UUID(request.state.project_id),
                workflow_variant_ref=Reference(id=variant_id),
                include_archived=False,
            )
            if current_revision and _changes_sandbox_credentials(current_revision):
                secret_access_payload = current_revision
        await _require_secret_attachment_access(request, secret_access_payload)
        # A scoped caller states changes, never a whole configuration: a full replacement
        # carries every field the scope exists to protect, so it is refused rather than
        # filtered. The agent's tool only ever sends a delta.
        if scope_policy is not None and not has_delta:
            raise HTTPException(
                status_code=422,
                detail={
                    "code": "full_data_not_committable",
                    "message": (
                        "This route commits a change to the configuration, not a whole "
                        "configuration."
                    ),
                    "next_step": (
                        "Send the change as `delta`, targeting the fields you want to "
                        "alter."
                    ),
                    "retryable": False,
                },
            )
        # `description` on a scoped commit is dropped, never stored. The model never sets the
        # persisted revision description (read-config.md 12.2); the field it does write is the
        # ephemeral per-call note, which shares this name and must not reach the audit trail
        # (12.3). The runner strips that note before dispatch, so one arriving here means the
        # runner did not, and storing it would persist exactly what the contract forbids.
        if (
            scope_policy is not None
            and workflow_revision_commit.description is not None
        ):
            workflow_revision_commit = workflow_revision_commit.model_copy(
                update={"description": None}
            )
            workflow_revision_commit_request = (
                workflow_revision_commit_request.model_copy(
                    update={"workflow_revision": workflow_revision_commit}
                )
            )

        if not has_data and not has_delta:
            current_revision = await self.workflows_service.fetch_workflow_revision(
                project_id=UUID(request.state.project_id),
                workflow_variant_ref=Reference(id=variant_id),
                include_archived=False,
            )
            if current_revision and current_revision.data:
                raise HTTPException(
                    status_code=400,
                    detail="workflow_revision.data is required when committing a workflow revision.",
                )

        try:
            outcome = await self.workflows_service.commit_workflow_revision_checked(
                project_id=UUID(request.state.project_id),
                user_id=UUID(request.state.user_id),
                #
                workflow_revision_commit=workflow_revision_commit_request.workflow_revision,
                #
                scope_policy=scope_policy,
                #
                first_agent_owner_user_id=policy_for_request(
                    request, kind=SharedItemKind.AGENT
                ).owner_user_id,
            )
        except RevisionConflictError as e:
            raise HTTPException(status_code=409, detail=e.to_detail()) from e
        except ChangeSetError as e:
            raise HTTPException(status_code=422, detail=e.to_detail()) from e
        except EmbedReferenceInconsistentError as e:
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "inconsistent_embed_reference",
                    "message": e.message,
                    "retryable": False,
                    "next_step": (
                        "Remove that entry, add it again from the picker, and send the "
                        "commit again."
                    ),
                    "details": {"slug": e.slug} if e.slug else {},
                },
            ) from e
        except NonEmbeddableWorkflowReferenceError as e:
            # One code, one status. This used to answer 422 here and 400 everywhere else
            # the same failure is raised, so a caller had to learn the status per route
            # rather than per cause (audit leak C31).
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "non_embeddable_reference",
                    "message": str(e),
                    "retryable": False,
                    "next_step": (
                        "Remove the embedded reference to that workflow and send the "
                        "commit again."
                    ),
                },
            ) from e
        except CommitLockTimeout as e:
            raise HTTPException(
                status_code=503,
                detail={
                    # The one genuinely retryable failure on this path: the request was
                    # never applied, and the identical bytes can succeed once the commit
                    # in flight releases the variant lock.
                    "code": "commit_lock_timeout",
                    "message": e.message,
                    "retryable": True,
                    "next_step": (
                        "Wait for the commit in flight to finish, then send this commit "
                        "again."
                    ),
                    "details": {
                        "variant_id": str(e.variant_id) if e.variant_id else None,
                        "timeout_ms": env.postgres.commit_lock_timeout_ms,
                    },
                },
            ) from e

        workflow_revision = outcome.revision

        # A commit that reports success with nothing to show for it is a failure the DAO
        # swallowed. Answering 200 here would tell the caller its change landed.
        if outcome.status == "committed" and not workflow_revision:
            raise HTTPException(
                status_code=500,
                detail={
                    # NOT retryable, and no next_step. This fires when the write layer
                    # reported success and produced nothing, which is an invariant failure
                    # inside the server. Telling a caller to retry an unknown-state write
                    # invites a duplicate commit; there is no action it can take.
                    "code": "commit_failed",
                    "message": "The commit did not produce a revision.",
                    "retryable": False,
                },
            )

        # A commit event evicts the warm session, so `no_change` must emit nothing.
        if outcome.status == "committed":
            await invalidate_cache(project_id=request.state.project_id)

            await _emit_committed_revision_data_event(
                request=request,
                workflow_revision=workflow_revision,
            )

        return WorkflowRevisionResponse(
            count=1 if workflow_revision else 0,
            workflow_revision=workflow_revision,
            status=outcome.status,
            warnings=outcome.warnings or None,
        )

    @intercept_exceptions()
    @suppress_exceptions(default=WorkflowRevisionsResponse(), exclude=[HTTPException])
    async def log_workflow_revisions(
        self,
        request: Request,
        *,
        workflow_revisions_log_request: WorkflowRevisionsLogRequest,
    ) -> WorkflowRevisionsResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        workflow_revisions = await self.workflows_service.log_workflow_revisions(
            project_id=UUID(request.state.project_id),
            #
            workflow_revisions_log=workflow_revisions_log_request.workflow_revisions,
        )
        workflow_revisions = await visible_by_agent(
            request, workflow_revisions, action=Permission.VIEW_WORKFLOWS
        )

        await publish_revision_event(
            request=request,
            domain="workflow",
            action="log",
            revisions=workflow_revisions,
            count=len(workflow_revisions),
        )

        workflow_revisions_response = WorkflowRevisionsResponse(
            count=len(workflow_revisions),
            workflow_revisions=workflow_revisions,
        )

        return workflow_revisions_response

    @intercept_exceptions()
    @handle_git_exceptions()
    async def deploy_workflow_revision(
        self,
        request: Request,
        *,
        workflow_deploy_request: WorkflowRevisionDeployRequest,
    ) -> WorkflowRevisionResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_ENVIRONMENTS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if not any(
            (
                workflow_deploy_request.workflow_ref,
                workflow_deploy_request.workflow_variant_ref,
                workflow_deploy_request.workflow_revision_ref,
            )
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Workflow deploy requires workflow refs.",
            )

        if not any(
            (
                workflow_deploy_request.environment_ref,
                workflow_deploy_request.environment_variant_ref,
                workflow_deploy_request.environment_revision_ref,
            )
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Workflow deploy requires environment refs.",
            )

        workflow_revision = await self.workflows_service.fetch_workflow_revision(
            project_id=UUID(request.state.project_id),
            #
            workflow_ref=workflow_deploy_request.workflow_ref,
            workflow_variant_ref=workflow_deploy_request.workflow_variant_ref,
            workflow_revision_ref=workflow_deploy_request.workflow_revision_ref,
        )
        if workflow_revision and not await allow_agent(
            request,
            action=Permission.EDIT_WORKFLOWS,
            artifact_id=artifact_id_of(workflow_revision),
        ):
            workflow_revision = None

        if not workflow_revision:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Workflow revision not found.",
            )

        target_environment_revision = await self.environments_service.fetch_environment_revision(
            project_id=UUID(request.state.project_id),
            #
            environment_ref=workflow_deploy_request.environment_ref,
            environment_variant_ref=workflow_deploy_request.environment_variant_ref,
            environment_revision_ref=workflow_deploy_request.environment_revision_ref,
        )

        if not target_environment_revision:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Environment revision not found.",
            )

        environment_id = (
            target_environment_revision.environment_id
            or target_environment_revision.artifact_id
        )
        environment_variant_id = (
            target_environment_revision.environment_variant_id
            or target_environment_revision.variant_id
        )
        workflow_id = workflow_revision.workflow_id or workflow_revision.artifact_id
        workflow_variant_id = (
            workflow_revision.workflow_variant_id or workflow_revision.variant_id
        )
        key = workflow_deploy_request.key

        if not environment_id or not environment_variant_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Environment revision is missing environment ids.",
            )

        if not workflow_id or not workflow_variant_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Workflow revision is missing workflow ids.",
            )

        if key is None:
            workflow = await self.workflows_service.fetch_workflow(
                project_id=UUID(request.state.project_id),
                workflow_ref=Reference(id=workflow_id),
            )

            if not workflow or not workflow.slug:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Workflow deploy could not derive key from workflow slug.",
                )

            key = f"{workflow.slug}.revision"

        await ensure_environment_deploy_allowed(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            environment_id=environment_id,
            environments_service=self.environments_service,
        )

        await self.environments_service.commit_environment_revision(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            environment_revision_commit=EnvironmentRevisionCommit(
                slug=uuid4().hex[-12:],
                environment_id=environment_id,
                environment_variant_id=environment_variant_id,
                message=workflow_deploy_request.message,
                delta=EnvironmentRevisionDelta(
                    set={
                        key: {
                            "workflow": Reference(id=workflow_id),
                            "workflow_variant": Reference(id=workflow_variant_id),
                            "workflow_revision": Reference(
                                id=workflow_revision.id,
                                slug=workflow_revision.slug,
                                version=workflow_revision.version,
                            ),
                        }
                    }
                ),
            ),
        )

        await invalidate_cache(project_id=request.state.project_id)

        return WorkflowRevisionResponse(
            count=1 if workflow_revision else 0,
            workflow_revision=workflow_revision,
        )

    @intercept_exceptions()
    @suppress_exceptions(default=WorkflowRevisionResponse(), exclude=[HTTPException])
    @handle_workflow_exceptions()
    @handle_git_exceptions()
    async def retrieve_workflow_revision(
        self,
        request: Request,
        *,
        workflow_revision_retrieve_request: WorkflowRevisionRetrieveRequest,
    ) -> WorkflowRevisionResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        workflow_ref = workflow_revision_retrieve_request.workflow_ref
        workflow_variant_ref = workflow_revision_retrieve_request.workflow_variant_ref
        workflow_revision_ref = workflow_revision_retrieve_request.workflow_revision_ref

        workflow_lookup_requested = any(
            (
                workflow_ref,
                workflow_variant_ref,
                workflow_revision_ref,
            )
        )
        environment_ref = workflow_revision_retrieve_request.environment_ref
        environment_variant_ref = (
            workflow_revision_retrieve_request.environment_variant_ref
        )
        environment_revision_ref = (
            workflow_revision_retrieve_request.environment_revision_ref
        )
        key = workflow_revision_retrieve_request.key

        environment_refs_requested = any(
            (
                environment_ref,
                environment_variant_ref,
                environment_revision_ref,
            )
        )
        environment_lookup_requested = environment_refs_requested or key is not None

        if not workflow_lookup_requested and not environment_lookup_requested:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    "Provide workflow refs or environment refs with key to retrieve a workflow revision."
                ),
            )

        if environment_lookup_requested:
            if not environment_refs_requested:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Environment-backed workflow retrieve requires environment refs.",
                )

            if not key:
                if workflow_ref and workflow_ref.slug:
                    key = f"{workflow_ref.slug}.revision"
                elif workflow_ref and workflow_ref.id:
                    workflow = await self.workflows_service.fetch_workflow(
                        project_id=UUID(request.state.project_id),
                        workflow_ref=workflow_ref,
                    )
                    if not workflow or not workflow.slug:
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail="Environment-backed workflow retrieve could not derive key from workflow slug.",
                        )
                    key = f"{workflow.slug}.revision"
                else:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Environment-backed workflow retrieve requires key.",
                    )

        (
            workflow_revision,
            resolution_info,
            retrieval_info,
        ) = await self.workflows_service.retrieve_workflow_revision(
            project_id=UUID(request.state.project_id),
            #
            environment_ref=environment_ref,
            environment_variant_ref=environment_variant_ref,
            environment_revision_ref=environment_revision_ref,
            key=key,
            #
            workflow_ref=workflow_ref,
            workflow_variant_ref=workflow_variant_ref,
            workflow_revision_ref=workflow_revision_ref,
            #
            resolve=workflow_revision_retrieve_request.resolve or False,
            #
            include_archived=(
                workflow_revision_retrieve_request.include_archived
                if workflow_revision_retrieve_request.include_archived is not None
                else True
            ),
        )

        if workflow_revision and not await allow_agent(
            request,
            action=Permission.VIEW_WORKFLOWS,
            artifact_id=artifact_id_of(workflow_revision),
        ):
            # What a retrieve of an unknown reference answers.
            workflow_revision, resolution_info, retrieval_info = None, None, None

        if environment_lookup_requested and not workflow_revision:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Environment revision does not contain workflow references for the requested key.",
            )

        await publish_revision_event(
            request=request,
            domain="workflow",
            action="retrieve",
            revision=workflow_revision,
            count=1 if workflow_revision else 0,
        )

        workflow_revision_response = WorkflowRevisionResponse(
            count=1 if workflow_revision else 0,
            workflow_revision=workflow_revision,
            resolution_info=resolution_info,
            retrieval_info=retrieval_info,
        )

        return workflow_revision_response

    @intercept_exceptions()
    @handle_workflow_exceptions()
    @handle_git_exceptions()
    async def resolve_workflow_revision_endpoint(
        self,
        request: Request,
        *,
        workflow_revision_resolve_request: WorkflowRevisionResolveRequest,
    ) -> WorkflowRevisionResolveResponse:
        """
        Resolve embedded references in a workflow revision configuration.

        This endpoint:
        1. Fetches the workflow revision
        2. Resolves all @ag.references tokens in the configuration
        3. Returns the revision with resolved configuration + metadata
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        # Resolve the workflow revision
        result = await self.workflows_service.resolve_workflow_revision(
            project_id=UUID(request.state.project_id),
            #
            workflow_ref=workflow_revision_resolve_request.workflow_ref,
            workflow_variant_ref=workflow_revision_resolve_request.workflow_variant_ref,
            workflow_revision_ref=workflow_revision_resolve_request.workflow_revision_ref,
            #
            workflow_revision=workflow_revision_resolve_request.workflow_revision,
            #
            max_depth=workflow_revision_resolve_request.max_depth or 10,
            max_embeds=workflow_revision_resolve_request.max_embeds or 100,
            error_policy=workflow_revision_resolve_request.error_policy
            or ErrorPolicy.EXCEPTION,
        )

        if not result:
            return WorkflowRevisionResolveResponse()

        # Unpack the result tuple
        workflow_revision, resolution_info = result
        if workflow_revision and not await allow_agent(
            request,
            action=Permission.VIEW_WORKFLOWS,
            artifact_id=artifact_id_of(workflow_revision),
        ):
            return WorkflowRevisionResolveResponse()

        # Build resolution metadata
        resolution_info = ResolutionInfo(
            references_used=resolution_info.references_used,
            depth_reached=resolution_info.depth_reached,
            embeds_resolved=resolution_info.embeds_resolved,
            errors=resolution_info.errors,
        )

        workflow_revision_resolve_response = WorkflowRevisionResolveResponse(
            count=1 if workflow_revision else 0,
            workflow_revision=workflow_revision,
            resolution_info=resolution_info,
            retrieval_info=build_retrieval_info(
                revision=workflow_revision,
                entity_type="workflow",
            ),
        )

        return workflow_revision_resolve_response


async def _emit_committed_revision_data_event(
    *,
    request: Request,
    workflow_revision,
) -> None:
    if not workflow_revision:
        return

    await _emit_data_event(
        request=request,
        name="committed-revision",
        data={
            "variantId": str(workflow_revision.workflow_variant_id),
            "revisionId": str(workflow_revision.id),
            "version": workflow_revision.version,
        },
    )


async def _emit_data_event(
    *,
    request: Request,
    name: str,
    data: dict,
) -> None:
    emit = getattr(request.state, "emit", None) or getattr(
        request.state, "emit_event", None
    )
    if not callable(emit):
        return

    result = emit({"type": "data", "name": name, "data": data})
    if isawaitable(result):
        await result


class SimpleWorkflowsRouter:
    def __init__(
        self,
        *,
        simple_workflows_service: SimpleWorkflowsService,
    ):
        self.simple_workflows_service = simple_workflows_service

        self.router = APIRouter(route_class=HeaderMaskingRoute)

        self.router.add_api_route(
            "/",
            self.create_simple_workflow,
            methods=["POST"],
            operation_id="create_simple_workflow",
            status_code=status.HTTP_200_OK,
            response_model=SimpleWorkflowResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{workflow_id}",
            self.fetch_simple_workflow,
            methods=["GET"],
            operation_id="fetch_simple_workflow",
            status_code=status.HTTP_200_OK,
            response_model=SimpleWorkflowResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{workflow_id}",
            self.edit_simple_workflow,
            methods=["PUT"],
            operation_id="edit_simple_workflow",
            status_code=status.HTTP_200_OK,
            response_model=SimpleWorkflowResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{workflow_id}/archive",
            self.archive_simple_workflow,
            methods=["POST"],
            operation_id="archive_simple_workflow",
            status_code=status.HTTP_200_OK,
            response_model=SimpleWorkflowResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{workflow_id}/unarchive",
            self.unarchive_simple_workflow,
            methods=["POST"],
            operation_id="unarchive_simple_workflow",
            status_code=status.HTTP_200_OK,
            response_model=SimpleWorkflowResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/query",
            self.query_simple_workflows,
            methods=["POST"],
            operation_id="query_simple_workflows",
            status_code=status.HTTP_200_OK,
            response_model=SimpleWorkflowsResponse,
            response_model_exclude_none=True,
        )

    # SIMPLE WORKFLOWS ---------------------------------------------------------

    @intercept_exceptions()
    @handle_workflow_exceptions()
    async def create_simple_workflow(
        self,
        request: Request,
        *,
        workflow_id: Optional[UUID] = None,
        #
        simple_workflow_create_request: SimpleWorkflowCreateRequest,
    ) -> SimpleWorkflowResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        access = policy_for_request(
            request,
            kind=SharedItemKind.AGENT,
            requested=simple_workflow_create_request.workflow.visibility,
        )
        simple_workflow = await self.simple_workflows_service.create(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            simple_workflow_create=simple_workflow_create_request.workflow,
            #
            workflow_id=workflow_id,
            #
            access=access,
            first_agent_owner_user_id=access.owner_user_id,
        )

        await invalidate_cache(project_id=request.state.project_id)

        return SimpleWorkflowResponse(
            count=1 if simple_workflow else 0,
            workflow=simple_workflow,
        )

    @intercept_exceptions()
    @suppress_exceptions(default=SimpleWorkflowResponse(), exclude=[HTTPException])
    async def fetch_simple_workflow(
        self,
        request: Request,
        *,
        workflow_id: UUID,
    ) -> SimpleWorkflowResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        simple_workflow = await self.simple_workflows_service.fetch(
            project_id=UUID(request.state.project_id),
            #
            workflow_id=workflow_id,
        )
        if simple_workflow and not await allow_agent(
            request, action=Permission.VIEW_WORKFLOWS, artifact_id=workflow_id
        ):
            simple_workflow = None

        return SimpleWorkflowResponse(
            count=1 if simple_workflow else 0,
            workflow=simple_workflow,
        )

    @intercept_exceptions()
    @handle_workflow_exceptions()
    async def edit_simple_workflow(
        self,
        request: Request,
        *,
        workflow_id: UUID,
        #
        simple_workflow_edit_request: SimpleWorkflowEditRequest,
    ) -> SimpleWorkflowResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if str(workflow_id) != str(simple_workflow_edit_request.workflow.id):
            return SimpleWorkflowResponse()
        if not await allow_agent(
            request, action=Permission.EDIT_WORKFLOWS, artifact_id=workflow_id
        ):
            return SimpleWorkflowResponse(count=0, workflow=None)

        simple_workflow = await self.simple_workflows_service.edit(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            simple_workflow_edit=simple_workflow_edit_request.workflow,
            #
            first_agent_owner_user_id=agent_owner_for_request(request),
        )

        return SimpleWorkflowResponse(
            count=1 if simple_workflow else 0,
            workflow=simple_workflow,
        )

    @intercept_exceptions()
    async def archive_simple_workflow(
        self,
        request: Request,
        *,
        workflow_id: UUID,
    ) -> SimpleWorkflowResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore
        if not await allow_agent(
            request, action=Permission.EDIT_WORKFLOWS, artifact_id=workflow_id
        ):
            return SimpleWorkflowResponse(count=0, workflow=None)

        simple_workflow = await self.simple_workflows_service.archive(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            workflow_id=workflow_id,
        )

        await invalidate_cache(project_id=request.state.project_id)

        return SimpleWorkflowResponse(
            count=1 if simple_workflow else 0,
            workflow=simple_workflow,
        )

    @intercept_exceptions()
    async def unarchive_simple_workflow(
        self,
        request: Request,
        *,
        workflow_id: UUID,
    ) -> SimpleWorkflowResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore
        if not await allow_agent(
            request, action=Permission.EDIT_WORKFLOWS, artifact_id=workflow_id
        ):
            return SimpleWorkflowResponse(count=0, workflow=None)

        simple_workflow = await self.simple_workflows_service.unarchive(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            workflow_id=workflow_id,
        )

        await invalidate_cache(project_id=request.state.project_id)

        return SimpleWorkflowResponse(
            count=1 if simple_workflow else 0,
            workflow=simple_workflow,
        )

    @intercept_exceptions()
    @suppress_exceptions(default=SimpleWorkflowsResponse(), exclude=[HTTPException])
    async def query_simple_workflows(
        self,
        request: Request,
        *,
        simple_workflow_query_request: SimpleWorkflowQueryRequest,
    ) -> SimpleWorkflowsResponse:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_WORKFLOWS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        simple_workflows = await self.simple_workflows_service.query(
            project_id=UUID(request.state.project_id),
            read_scope=await agent_read_scope_for_request(request),
            #
            simple_workflow_query=simple_workflow_query_request.workflow,
            #
            workflow_refs=simple_workflow_query_request.workflow_refs,
            #
            include_archived=simple_workflow_query_request.include_archived,
            #
            windowing=simple_workflow_query_request.windowing,
        )

        return SimpleWorkflowsResponse(
            count=len(simple_workflows),
            workflows=simple_workflows,
        )
