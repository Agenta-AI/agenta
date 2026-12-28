from typing import Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, Request, status, Depends, HTTPException

from oss.src.apis.fastapi.shared.headers import HeaderMaskingRoute
from oss.src.utils.logging import get_module_logger
from oss.src.utils.exceptions import intercept_exceptions, suppress_exceptions
from oss.src.utils.caching import invalidate_cache

from oss.src.core.events.utils import publish_revision_event

from oss.src.core.git.utils import build_retrieval_info
from oss.src.apis.fastapi.git.exceptions import handle_git_exceptions
from oss.src.apis.fastapi.workflows.exceptions import handle_workflow_exceptions
from oss.src.core.shared.dtos import (
    Reference,
)
from oss.src.core.evaluators.dtos import (
    EvaluatorRevisionCommit,
    SimpleEvaluatorQuery,
    SimpleEvaluatorQueryFlags,
)
from oss.src.core.evaluators.service import (
    SimpleEvaluatorsService,
    EvaluatorsService,
)
from oss.src.core.environments.service import (
    EnvironmentsService,
)
from oss.src.core.environments.dtos import (
    EnvironmentRevisionCommit,
    EnvironmentRevisionDelta,
)

from oss.src.apis.fastapi.evaluators.models import (
    EvaluatorCreateRequest,
    EvaluatorEditRequest,
    EvaluatorQueryRequest,
    EvaluatorVariantForkRequest,
    EvaluatorRevisionsLogRequest,
    EvaluatorResponse,
    EvaluatorsResponse,
    #
    EvaluatorVariantCreateRequest,
    EvaluatorVariantEditRequest,
    EvaluatorVariantQueryRequest,
    EvaluatorVariantResponse,
    EvaluatorVariantsResponse,
    #
    EvaluatorRevisionCreateRequest,
    EvaluatorRevisionEditRequest,
    EvaluatorRevisionQueryRequest,
    EvaluatorRevisionCommitRequest,
    EvaluatorRevisionRetrieveRequest,
    EvaluatorRevisionDeployRequest,
    EvaluatorRevisionResponse,
    EvaluatorRevisionsResponse,
    EvaluatorRevisionResolveRequest,
    EvaluatorRevisionResolveResponse,
    #
    SimpleEvaluatorCreateRequest,
    SimpleEvaluatorEditRequest,
    SimpleEvaluatorQueryRequest,
    SimpleEvaluatorResponse,
    SimpleEvaluatorsResponse,
    #
    EvaluatorTemplate,
    EvaluatorTemplatesResponse,
    #
    EvaluatorCatalogTypeResponse,  # noqa: F401
    EvaluatorCatalogTypesResponse,
    EvaluatorCatalogTemplateResponse,
    EvaluatorCatalogTemplatesResponse,
    EvaluatorCatalogPresetResponse,
    EvaluatorCatalogPresetsResponse,
)
from oss.src.core.evaluators.dtos import (
    EvaluatorCatalogType,
    EvaluatorCatalogTemplate,
    EvaluatorCatalogPreset,
)
from oss.src.core.workflows.dtos import WorkflowCatalogTemplate
from oss.src.apis.fastapi.evaluators.utils import (
    parse_evaluator_variant_query_request_from_params,
    parse_evaluator_variant_query_request_from_body,
    merge_evaluator_variant_query_requests,
)
from oss.src.apis.fastapi.environments.utils import (
    ensure_environment_deploy_allowed,
)
from oss.src.resources.workflows.catalog import (
    get_workflow_catalog_types,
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
    visible_by_agent,
)
from oss.src.core.git.types import VariantForkError, VariantNotFound
from oss.src.core.shared.exceptions import EntityCreationConflict


def _variant_id_of(entity) -> Optional[UUID]:
    return (
        getattr(entity, "evaluator_variant_id", None)
        or getattr(entity, "workflow_variant_id", None)
        or getattr(entity, "variant_id", None)
    )


log = get_module_logger(__name__)
# TEMPORARY: Disabling name editing
RENAME_EVALUATORS_DISABLED_MESSAGE = "Renaming evaluators is temporarily disabled."


def _build_rename_evaluators_disabled_detail(*, existing_name: Optional[str]) -> str:
    if existing_name:
        return (
            f"{RENAME_EVALUATORS_DISABLED_MESSAGE} "
            f"Current evaluator name is '{existing_name}'."
        )

    return RENAME_EVALUATORS_DISABLED_MESSAGE


def _registry_entry_to_catalog_template(
    entry: "WorkflowCatalogTemplate",
) -> "EvaluatorCatalogTemplate":
    return EvaluatorCatalogTemplate(**entry.model_dump())


class EvaluatorsRouter:
    # `evaluators.revisions.{retrieved,fetched,queried,logged}` READ events
    # are emitted from this router after each handler materializes its
    # response. `evaluators.revisions.committed` is a WRITE event and is
    # emitted from `EvaluatorsService.commit_evaluator_revision`, not from
    # this router. See core/events/utils.py module docstring for the
    # read-vs-write split rationale.
    def __init__(
        self,
        *,
        evaluators_service: EvaluatorsService,
        environments_service: EnvironmentsService,
    ):
        self.evaluators_service = evaluators_service
        self.environments_service = environments_service

        self.router = APIRouter(route_class=HeaderMaskingRoute)

        # EVALUATOR CATALOG ----------------------------------------------------
        # NOTE: Must be registered BEFORE /{evaluator_id} routes

        self.router.add_api_route(
            "/catalog/types/",
            self.list_evaluator_catalog_types,
            methods=["GET"],
            operation_id="list_evaluator_catalog_types",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorCatalogTypesResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/catalog/templates/",
            self.list_evaluator_catalog_templates,
            methods=["GET"],
            operation_id="list_evaluator_catalog_templates",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorCatalogTemplatesResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/catalog/templates/{template_key}",
            self.fetch_evaluator_catalog_template,
            methods=["GET"],
            operation_id="fetch_evaluator_catalog_template",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorCatalogTemplateResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/catalog/templates/{template_key}/presets/",
            self.list_evaluator_catalog_presets,
            methods=["GET"],
            operation_id="list_evaluator_catalog_presets",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorCatalogPresetsResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/catalog/templates/{template_key}/presets/{preset_key}",
            self.fetch_evaluator_catalog_preset,
            methods=["GET"],
            operation_id="fetch_evaluator_catalog_preset",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorCatalogPresetResponse,
            response_model_exclude_none=True,
        )

        # EVALUATORS -----------------------------------------------------------

        self.router.add_api_route(
            "/",
            self.create_evaluator,
            methods=["POST"],
            operation_id="create_evaluator",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{evaluator_id}",
            self.fetch_evaluator,
            methods=["GET"],
            operation_id="fetch_evaluator",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{evaluator_id}",
            self.edit_evaluator,
            methods=["PUT"],
            operation_id="edit_evaluator",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{evaluator_id}/archive",
            self.archive_evaluator,
            methods=["POST"],
            operation_id="archive_evaluator",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{evaluator_id}/unarchive",
            self.unarchive_evaluator,
            methods=["POST"],
            operation_id="unarchive_evaluator",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/query",
            self.query_evaluators,
            methods=["POST"],
            operation_id="query_evaluators",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorsResponse,
            response_model_exclude_none=True,
        )

        # EVALUATOR VARIANTS ---------------------------------------------------

        self.router.add_api_route(
            "/variants/",
            self.create_evaluator_variant,
            methods=["POST"],
            operation_id="create_evaluator_variant",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorVariantResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/variants/{evaluator_variant_id}",
            self.fetch_evaluator_variant,
            methods=["GET"],
            operation_id="fetch_evaluator_variant",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorVariantResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/variants/{evaluator_variant_id}",
            self.edit_evaluator_variant,
            methods=["PUT"],
            operation_id="edit_evaluator_variant",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorVariantResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/variants/{evaluator_variant_id}/archive",
            self.archive_evaluator_variant,
            methods=["POST"],
            operation_id="archive_evaluator_variant",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorVariantResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/variants/{evaluator_variant_id}/unarchive",
            self.unarchive_evaluator_variant,
            methods=["POST"],
            operation_id="unarchive_evaluator_variant",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorVariantResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/variants/query",
            self.query_evaluator_variants,
            methods=["POST"],
            operation_id="query_evaluator_variants",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorVariantsResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/variants/fork",
            self.fork_evaluator_variant,
            methods=["POST"],
            operation_id="fork_evaluator_variant",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorVariantResponse,
            response_model_exclude_none=True,
        )

        # EVALUATOR REVISIONS --------------------------------------------------

        self.router.add_api_route(
            "/revisions/retrieve",
            self.retrieve_evaluator_revision,
            methods=["POST"],
            operation_id="retrieve_evaluator_revision",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/deploy",
            self.deploy_evaluator_revision,
            methods=["POST"],
            operation_id="deploy_evaluator_revision",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/",
            self.create_evaluator_revision,
            methods=["POST"],
            operation_id="create_evaluator_revision",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/{evaluator_revision_id}",
            self.fetch_evaluator_revision,
            methods=["GET"],
            operation_id="fetch_evaluator_revision",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/{evaluator_revision_id}",
            self.edit_evaluator_revision,
            methods=["PUT"],
            operation_id="edit_evaluator_revision",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/{evaluator_revision_id}/archive",
            self.archive_evaluator_revision,
            methods=["POST"],
            operation_id="archive_evaluator_revision",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/{evaluator_revision_id}/unarchive",
            self.unarchive_evaluator_revision,
            methods=["POST"],
            operation_id="unarchive_evaluator_revision",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/query",
            self.query_evaluator_revisions,
            methods=["POST"],
            operation_id="query_evaluator_revisions",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorRevisionsResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/commit",
            self.commit_evaluator_revision,
            methods=["POST"],
            operation_id="commit_evaluator_revision",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorRevisionResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/log",
            self.log_evaluator_revisions,
            methods=["POST"],
            operation_id="log_evaluator_revisions",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorRevisionsResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/revisions/resolve",
            self.resolve_evaluator_revision,
            methods=["POST"],
            operation_id="resolve_evaluator_revision",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorRevisionResolveResponse,
            response_model_exclude_none=True,
        )

    # EVALUATOR CATALOG --------------------------------------------------------

    async def _allow_variant_agent(
        self,
        request: Request,
        *,
        action: Permission,
        evaluator_variant_id: UUID,
        unknown_allowed: bool = True,
    ) -> bool:
        """The policy of the agent a variant belongs to, read from the variant. An
        unknown variant is allowed (the route's own not-found path answers), unless
        `unknown_allowed` is False: a commit then answers `VariantNotFound` for an
        unknown and a hidden variant alike."""
        variant = await self.evaluators_service.fetch_evaluator_variant(
            project_id=UUID(request.state.project_id),
            evaluator_variant_ref=Reference(id=evaluator_variant_id),
        )
        if variant is None:
            return unknown_allowed
        return await allow_agent(
            request, action=action, artifact_id=artifact_id_of(variant)
        )

    async def _allow_revision_agent(
        self, request: Request, *, action: Permission, evaluator_revision_id: UUID
    ) -> bool:
        """The policy of the agent a revision belongs to, read from the revision."""
        revision = await self.evaluators_service.fetch_evaluator_revision(
            project_id=UUID(request.state.project_id),
            evaluator_revision_ref=Reference(id=evaluator_revision_id),
        )
        if revision is None:
            return True
        return await allow_agent(
            request, action=action, artifact_id=artifact_id_of(revision)
        )

    @intercept_exceptions()
    async def list_evaluator_catalog_types(
        self,
    ) -> EvaluatorCatalogTypesResponse:
        """List the JSON schema types the evaluator catalog understands.

        Types are static metadata shipped with the product. Use this when
        rendering a catalog UI or validating that a template's schema is
        supported. See the Evaluators guide for how the catalog relates
        to user-owned evaluator artifacts.
        """
        types = [
            EvaluatorCatalogType(**type_data.model_dump())
            for type_data in get_workflow_catalog_types()
        ]

        return EvaluatorCatalogTypesResponse(
            count=len(types),
            types=types,
        )

    @intercept_exceptions()
    @suppress_exceptions(
        default=EvaluatorCatalogTemplatesResponse(), exclude=[HTTPException]
    )
    async def list_evaluator_catalog_templates(
        self,
        *,
        include_archived: Optional[bool] = None,
    ) -> EvaluatorCatalogTemplatesResponse:
        """List evaluator templates from the catalog.

        Templates are blueprints that describe an evaluator's handler
        URI, JSON schemas, and default configuration. Pass
        `include_archived=true` to include deprecated templates. Use the
        returned `key` with `/catalog/templates/{template_key}/presets/`
        to list its presets.
        """
        templates = [
            _registry_entry_to_catalog_template(entry)
            for entry in get_filtered_workflow_catalog_templates(is_evaluator=True)
            if include_archived or not (entry.flags and entry.flags.is_archived)
        ]

        return EvaluatorCatalogTemplatesResponse(
            count=len(templates),
            templates=templates,
        )

    @intercept_exceptions()
    @suppress_exceptions(
        default=EvaluatorCatalogTemplateResponse(), exclude=[HTTPException]
    )
    async def fetch_evaluator_catalog_template(
        self,
        *,
        template_key: str,
    ) -> EvaluatorCatalogTemplateResponse:
        """Fetch one evaluator template by key.

        Returns an empty envelope (`count: 0`) when no template matches
        the key. Template keys come from
        `GET /catalog/templates/`.
        """
        entry = get_workflow_catalog_template(
            template_key=template_key,
            is_evaluator=True,
        )
        template = _registry_entry_to_catalog_template(entry) if entry else None

        return EvaluatorCatalogTemplateResponse(
            count=1 if template else 0,
            template=template,
        )

    @intercept_exceptions()
    @suppress_exceptions(
        default=EvaluatorCatalogPresetsResponse(), exclude=[HTTPException]
    )
    async def list_evaluator_catalog_presets(
        self,
        *,
        template_key: str,
        include_archived: Optional[bool] = None,
    ) -> EvaluatorCatalogPresetsResponse:
        """List presets defined against one evaluator template.

        A preset is a named set of parameter values pre-filled against
        the template. Use the returned `key` to fetch a specific preset
        via `GET /catalog/templates/{template_key}/presets/{preset_key}`.
        """
        presets = [
            EvaluatorCatalogPreset(**preset.model_dump())
            for preset in get_filtered_workflow_catalog_presets(
                template_key=template_key,
                is_evaluator=True,
            )
            if include_archived or not (preset.flags and preset.flags.is_archived)
        ]

        return EvaluatorCatalogPresetsResponse(
            count=len(presets),
            presets=presets,
        )

    @intercept_exceptions()
    @suppress_exceptions(
        default=EvaluatorCatalogPresetResponse(), exclude=[HTTPException]
    )
    async def fetch_evaluator_catalog_preset(
        self,
        *,
        template_key: str,
        preset_key: str,
    ) -> EvaluatorCatalogPresetResponse:
        """Fetch one evaluator preset by template and preset key.

        Presets are not separate entities; they are metadata. Use the
        returned preset payload as the starting point when creating a
        new evaluator from a template. See the Evaluators guide.
        """
        preset_data = get_workflow_catalog_preset(
            template_key=template_key,
            preset_key=preset_key,
            is_evaluator=True,
        )
        preset = (
            EvaluatorCatalogPreset(**preset_data.model_dump()) if preset_data else None
        )

        return EvaluatorCatalogPresetResponse(
            count=1 if preset else 0,
            preset=preset,
        )

    # EVALUATORS ---------------------------------------------------------------

    @intercept_exceptions()
    async def create_evaluator(
        self,
        request: Request,
        *,
        evaluator_id: Optional[UUID] = None,
        #
        evaluator_create_request: EvaluatorCreateRequest,
    ) -> EvaluatorResponse:
        """Create an evaluator artifact, its first variant, and its initial revision.

        Use this endpoint when you already know you want to manage the
        artifact / variant / revision layers independently. For a
        one-shot "create and forget" call that returns a flat record,
        see `POST /simple/evaluators/`. See the Versioning guide for
        commit semantics.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        evaluator = await self.evaluators_service.create_evaluator(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_id=evaluator_id,
            #
            evaluator_create=evaluator_create_request.evaluator,
        )

        return EvaluatorResponse(
            count=1 if evaluator else 0,
            evaluator=evaluator,
        )

    @intercept_exceptions()
    @suppress_exceptions(default=EvaluatorResponse(), exclude=[HTTPException])
    async def fetch_evaluator(
        self,
        request: Request,
        *,
        evaluator_id: UUID,
    ) -> EvaluatorResponse:
        """Fetch an evaluator artifact by id.

        Returns the artifact-level record (slug, name, flags, lifecycle)
        without variant or revision data. Use the variant and revision
        endpoints to retrieve those layers.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        evaluator = await self.evaluators_service.fetch_evaluator(
            project_id=UUID(request.state.project_id),
            #
            evaluator_ref=Reference(id=evaluator_id),
        )
        if evaluator and not await allow_agent(
            request, action=Permission.VIEW_EVALUATORS, artifact_id=evaluator.id
        ):
            evaluator = None

        return EvaluatorResponse(
            count=1 if evaluator else 0,
            evaluator=evaluator,
        )

    @intercept_exceptions()
    @handle_workflow_exceptions()
    async def edit_evaluator(
        self,
        request: Request,
        *,
        evaluator_id: UUID,
        #
        evaluator_edit_request: EvaluatorEditRequest,
    ) -> EvaluatorResponse:
        """Edit an evaluator artifact's metadata.

        Edits are limited to metadata fields (description, tags, meta).
        Renaming is temporarily disabled and returns 400. To change
        evaluator behavior, commit a new revision on the variant — see
        `/evaluators/revisions/commit`.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if str(evaluator_id) != str(evaluator_edit_request.evaluator.id):
            return EvaluatorResponse()

        if not await allow_agent(
            request, action=Permission.EDIT_EVALUATORS, artifact_id=evaluator_id
        ):
            return EvaluatorResponse()

        # TEMPORARY: Disabling name editing
        existing_evaluator = await self.evaluators_service.fetch_evaluator(
            project_id=UUID(request.state.project_id),
            evaluator_ref=Reference(id=evaluator_id),
        )
        if existing_evaluator is None:
            return EvaluatorResponse()

        edit_model = evaluator_edit_request.evaluator
        if (
            "name" in edit_model.model_fields_set
            and edit_model.name is not None
            and edit_model.name != existing_evaluator.name
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=_build_rename_evaluators_disabled_detail(
                    existing_name=existing_evaluator.name
                ),
            )

        evaluator = await self.evaluators_service.edit_evaluator(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_edit=evaluator_edit_request.evaluator,
        )

        return EvaluatorResponse(
            count=1 if evaluator else 0,
            evaluator=evaluator,
        )

    @intercept_exceptions()
    async def archive_evaluator(
        self,
        request: Request,
        *,
        evaluator_id: UUID,
    ) -> EvaluatorResponse:
        """Soft-delete an evaluator artifact.

        Sets `deleted_at` on the evaluator and hides it from subsequent
        `/query` responses unless `include_archived=true`. Revision IDs
        remain resolvable so historical traces stay intact.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if not await allow_agent(
            request, action=Permission.EDIT_EVALUATORS, artifact_id=evaluator_id
        ):
            return EvaluatorResponse(count=0, evaluator=None)
        evaluator = await self.evaluators_service.archive_evaluator(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_id=evaluator_id,
        )

        return EvaluatorResponse(
            count=1 if evaluator else 0,
            evaluator=evaluator,
        )

    @intercept_exceptions()
    async def unarchive_evaluator(
        self,
        request: Request,
        *,
        evaluator_id: UUID,
    ) -> EvaluatorResponse:
        """Restore a soft-deleted evaluator artifact.

        Clears `deleted_at` on the evaluator so it re-appears in `/query`
        responses.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if not await allow_agent(
            request, action=Permission.EDIT_EVALUATORS, artifact_id=evaluator_id
        ):
            return EvaluatorResponse(count=0, evaluator=None)
        evaluator = await self.evaluators_service.unarchive_evaluator(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_id=evaluator_id,
        )

        return EvaluatorResponse(
            count=1 if evaluator else 0,
            evaluator=evaluator,
        )

    @intercept_exceptions()
    @suppress_exceptions(default=EvaluatorsResponse(), exclude=[HTTPException])
    async def query_evaluators(
        self,
        request: Request,
        *,
        evaluator_query_request: EvaluatorQueryRequest,
    ) -> EvaluatorsResponse:
        """Query evaluator artifacts with filters and pagination.

        Returns artifact-level records only. The request body follows
        the shared query pattern (filter + refs + windowing). Send `{}`
        to list all evaluators in the project. See the Query Pattern
        guide.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        evaluators = await self.evaluators_service.query_evaluators(
            project_id=UUID(request.state.project_id),
            read_scope=await agent_read_scope_for_request(request),
            #
            evaluator_query=evaluator_query_request.evaluator,
            #
            evaluator_refs=evaluator_query_request.evaluator_refs,
            #
            include_archived=evaluator_query_request.include_archived,
            #
            windowing=evaluator_query_request.windowing,
        )

        evaluators_response = EvaluatorsResponse(
            count=len(evaluators),
            evaluators=evaluators,
        )

        return evaluators_response

    # EVALUATOR VARIANTS -------------------------------------------------------

    @intercept_exceptions()
    @handle_workflow_exceptions()
    async def create_evaluator_variant(
        self,
        request: Request,
        *,
        evaluator_variant_create_request: EvaluatorVariantCreateRequest,
    ) -> EvaluatorVariantResponse:
        """Create a new variant on an existing evaluator.

        A variant is a named branch of the evaluator's history. New
        revisions committed to this variant do not touch other variants.
        See the Versioning guide.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        artifact_id = artifact_id_of(evaluator_variant_create_request.evaluator_variant)
        if not await allow_agent(
            request, action=Permission.EDIT_EVALUATORS, artifact_id=artifact_id
        ):
            # What a variant of an unknown evaluator answers.
            raise EntityCreationConflict(conflict={"artifact_id": str(artifact_id)})
        evaluator_variant = await self.evaluators_service.create_evaluator_variant(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_variant_create=evaluator_variant_create_request.evaluator_variant,
        )

        evaluator_variant_response = EvaluatorVariantResponse(
            count=1 if evaluator_variant else 0,
            evaluator_variant=evaluator_variant,
        )

        return evaluator_variant_response

    @intercept_exceptions()
    async def fetch_evaluator_variant(
        self,
        request: Request,
        *,
        evaluator_variant_id: UUID,
    ) -> EvaluatorVariantResponse:
        """Fetch an evaluator variant by id.

        Returns the variant record (slug, flags, lifecycle) without the
        committed revisions. Use `/evaluators/revisions/retrieve` to
        read the variant's current revision payload.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        evaluator_variant = await self.evaluators_service.fetch_evaluator_variant(
            project_id=UUID(request.state.project_id),
            #
            evaluator_variant_ref=Reference(id=evaluator_variant_id),
        )
        if evaluator_variant and not await allow_agent(
            request,
            action=Permission.VIEW_EVALUATORS,
            artifact_id=artifact_id_of(evaluator_variant),
        ):
            evaluator_variant = None

        evaluator_variant_response = EvaluatorVariantResponse(
            count=1 if evaluator_variant else 0,
            evaluator_variant=evaluator_variant,
        )

        return evaluator_variant_response

    @intercept_exceptions()
    @handle_workflow_exceptions()
    async def edit_evaluator_variant(
        self,
        request: Request,
        *,
        evaluator_variant_id: UUID,
        #
        evaluator_variant_edit_request: EvaluatorVariantEditRequest,
    ) -> EvaluatorVariantResponse:
        """Edit a variant's metadata.

        Edits only touch variant-level metadata. To change evaluator
        behavior commit a new revision via
        `/evaluators/revisions/commit`.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if str(evaluator_variant_id) != str(
            evaluator_variant_edit_request.evaluator_variant.id
        ):
            return EvaluatorVariantResponse()

        if not await self._allow_variant_agent(
            request,
            action=Permission.EDIT_EVALUATORS,
            evaluator_variant_id=evaluator_variant_id,
        ):
            return EvaluatorVariantResponse(count=0, evaluator_variant=None)
        evaluator_variant = await self.evaluators_service.edit_evaluator_variant(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_variant_edit=evaluator_variant_edit_request.evaluator_variant,
        )

        evaluator_variant_response = EvaluatorVariantResponse(
            count=1 if evaluator_variant else 0,
            evaluator_variant=evaluator_variant,
        )

        return evaluator_variant_response

    @intercept_exceptions()
    async def archive_evaluator_variant(
        self,
        request: Request,
        *,
        evaluator_variant_id: UUID,
    ) -> EvaluatorVariantResponse:
        """Soft-delete an evaluator variant.

        Sets `deleted_at` on the variant. Its revisions stay resolvable
        by id; they are hidden from `/query` unless the caller sets
        `include_archived=true`.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if not await self._allow_variant_agent(
            request,
            action=Permission.EDIT_EVALUATORS,
            evaluator_variant_id=evaluator_variant_id,
        ):
            return EvaluatorVariantResponse(count=0, evaluator_variant=None)
        evaluator_variant = await self.evaluators_service.archive_evaluator_variant(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_variant_id=evaluator_variant_id,
        )

        evaluator_variant_response = EvaluatorVariantResponse(
            count=1 if evaluator_variant else 0,
            evaluator_variant=evaluator_variant,
        )

        return evaluator_variant_response

    @intercept_exceptions()
    async def unarchive_evaluator_variant(
        self,
        request: Request,
        *,
        evaluator_variant_id: UUID,
    ) -> EvaluatorVariantResponse:
        """Restore a soft-deleted evaluator variant."""
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if not await self._allow_variant_agent(
            request,
            action=Permission.EDIT_EVALUATORS,
            evaluator_variant_id=evaluator_variant_id,
        ):
            return EvaluatorVariantResponse(count=0, evaluator_variant=None)
        evaluator_variant = await self.evaluators_service.unarchive_evaluator_variant(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_variant_id=evaluator_variant_id,
        )

        evaluator_variant_response = EvaluatorVariantResponse(
            count=1 if evaluator_variant else 0,
            evaluator_variant=evaluator_variant,
        )

        return evaluator_variant_response

    @intercept_exceptions()
    async def query_evaluator_variants(
        self,
        request: Request,
        *,
        query_request_params: Optional[EvaluatorVariantQueryRequest] = Depends(
            parse_evaluator_variant_query_request_from_params
        ),
    ) -> EvaluatorVariantsResponse:
        """Query evaluator variants with filters, reference scoping, and pagination.

        Accepts parameters from both the query string and a JSON body;
        the two are merged. Use `evaluator_refs` to scope to one or more
        evaluators, or `evaluator_variant_refs` for specific variants.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        body_json = None
        query_request_body = None

        try:
            body_json = await request.json()

            if body_json:
                query_request_body = parse_evaluator_variant_query_request_from_body(
                    **body_json
                )

        except Exception:
            pass

        workflow_variant_query_request = merge_evaluator_variant_query_requests(
            query_request_params,
            query_request_body,
        )

        evaluator_variants = await self.evaluators_service.query_evaluator_variants(
            project_id=UUID(request.state.project_id),
            read_scope=await agent_read_scope_for_request(request),
            #
            evaluator_variant_query=workflow_variant_query_request.evaluator_variant,
            #
            evaluator_refs=workflow_variant_query_request.evaluator_refs,
            evaluator_variant_refs=workflow_variant_query_request.evaluator_variant_refs,
            #
            include_archived=workflow_variant_query_request.include_archived,
            #
            windowing=workflow_variant_query_request.windowing,
        )

        evaluator_variants_response = EvaluatorVariantsResponse(
            count=len(evaluator_variants),
            evaluator_variants=evaluator_variants,
        )

        return evaluator_variants_response

    @intercept_exceptions()  # TODO: FIX ME
    @handle_git_exceptions()
    @handle_workflow_exceptions()
    async def fork_evaluator_variant(
        self,
        request: Request,
        *,
        evaluator_variant_id: Optional[UUID] = None,
        #
        evaluator_variant_fork_request: EvaluatorVariantForkRequest,
    ):
        """Fork an evaluator variant into a new variant.

        Creates a new branch whose initial revision is copied from the
        source. Use this to experiment without touching the original.
        The returned variant has a fresh id and slug but inherits
        lineage metadata from its source.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        evaluator_variant_ref = evaluator_variant_fork_request.evaluator_variant_ref
        if evaluator_variant_id:
            if (
                evaluator_variant_ref.id
                and evaluator_variant_ref.id != evaluator_variant_id
            ):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Evaluator variant ID in path does not match evaluator_variant_ref.id in request body.",
                )
            if not evaluator_variant_ref.id:
                evaluator_variant_ref = Reference(id=evaluator_variant_id)

        source = await self.evaluators_service.fetch_evaluator_revision(
            project_id=UUID(request.state.project_id),
            evaluator_variant_ref=evaluator_variant_ref,
            evaluator_revision_ref=evaluator_variant_fork_request.evaluator_revision_ref,
        )
        if source and not await allow_agent(
            request,
            action=Permission.EDIT_EVALUATORS,
            artifact_id=artifact_id_of(source),
        ):
            # What a fork of an unknown source answers.
            raise VariantForkError("Fork source variant could not be resolved.")
        evaluator_variant = await self.evaluators_service.fork_evaluator_variant(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_variant_fork=evaluator_variant_fork_request.evaluator_variant,
            evaluator_variant_ref=evaluator_variant_ref,
            evaluator_revision_ref=evaluator_variant_fork_request.evaluator_revision_ref,
        )

        evaluator_variant_response = EvaluatorVariantResponse(
            count=1 if evaluator_variant else 0,
            evaluator_variant=evaluator_variant,
        )

        return evaluator_variant_response

    # EVALUATOR REVISIONS ------------------------------------------------------

    @intercept_exceptions()
    @handle_git_exceptions()
    async def deploy_evaluator_revision(
        self,
        request: Request,
        *,
        evaluator_deploy_request: EvaluatorRevisionDeployRequest,
    ) -> EvaluatorRevisionResponse:
        """Pin an evaluator revision into an environment revision under a key.

        Requires an evaluator ref (`evaluator_ref`,
        `evaluator_variant_ref`, or `evaluator_revision_ref`) and an
        environment ref. When `key` is omitted it defaults to
        `<evaluator_slug>.revision`. The deployment is recorded as a
        new commit on the environment revision. See the Evaluators
        guide for the deployment model.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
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
                evaluator_deploy_request.evaluator_ref,
                evaluator_deploy_request.evaluator_variant_ref,
                evaluator_deploy_request.evaluator_revision_ref,
            )
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Evaluator deploy requires evaluator refs.",
            )

        if not any(
            (
                evaluator_deploy_request.environment_ref,
                evaluator_deploy_request.environment_variant_ref,
                evaluator_deploy_request.environment_revision_ref,
            )
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Evaluator deploy requires environment refs.",
            )

        evaluator_revision = await self.evaluators_service.fetch_evaluator_revision(
            project_id=UUID(request.state.project_id),
            #
            evaluator_ref=evaluator_deploy_request.evaluator_ref,
            evaluator_variant_ref=evaluator_deploy_request.evaluator_variant_ref,
            evaluator_revision_ref=evaluator_deploy_request.evaluator_revision_ref,
        )
        if evaluator_revision and not await allow_agent(
            request,
            action=Permission.EDIT_EVALUATORS,
            artifact_id=artifact_id_of(evaluator_revision),
        ):
            evaluator_revision = None

        if not evaluator_revision:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Evaluator revision not found.",
            )

        target_environment_revision = await self.environments_service.fetch_environment_revision(
            project_id=UUID(request.state.project_id),
            #
            environment_ref=evaluator_deploy_request.environment_ref,
            environment_variant_ref=evaluator_deploy_request.environment_variant_ref,
            environment_revision_ref=evaluator_deploy_request.environment_revision_ref,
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
        evaluator_id = evaluator_revision.evaluator_id or evaluator_revision.artifact_id
        evaluator_variant_id = (
            evaluator_revision.evaluator_variant_id or evaluator_revision.variant_id
        )
        key = evaluator_deploy_request.key

        if not environment_id or not environment_variant_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Environment revision is missing environment ids.",
            )

        if not evaluator_id or not evaluator_variant_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Evaluator revision is missing evaluator ids.",
            )

        if key is None:
            evaluator = await self.evaluators_service.fetch_evaluator(
                project_id=UUID(request.state.project_id),
                evaluator_ref=Reference(id=evaluator_id),
            )

            if not evaluator or not evaluator.slug:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Evaluator deploy could not derive key from evaluator slug.",
                )

            key = f"{evaluator.slug}.revision"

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
                message=evaluator_deploy_request.message,
                delta=EnvironmentRevisionDelta(
                    set={
                        key: {
                            "evaluator": Reference(id=evaluator_id),
                            "evaluator_variant": Reference(id=evaluator_variant_id),
                            "evaluator_revision": Reference(
                                id=evaluator_revision.id,
                                slug=evaluator_revision.slug,
                                version=evaluator_revision.version,
                            ),
                        }
                    }
                ),
            ),
        )

        await invalidate_cache(project_id=request.state.project_id)

        return EvaluatorRevisionResponse(
            count=1 if evaluator_revision else 0,
            evaluator_revision=evaluator_revision,
        )

    @intercept_exceptions()
    @handle_git_exceptions()
    async def retrieve_evaluator_revision(
        self,
        request: Request,
        *,
        evaluator_revision_retrieve_request: EvaluatorRevisionRetrieveRequest,
    ) -> EvaluatorRevisionResponse:
        """Retrieve one evaluator revision, either directly or via an environment key.

        Provide one of:
        an evaluator / variant / revision reference (returns that
        revision, or the latest revision on the variant or evaluator),
        or an environment reference plus `key` (returns the revision
        currently pinned to that key). Supplying both forms returns 400.
        Pass `resolve=true` to expand embedded references on the
        returned payload.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        evaluator_ref = evaluator_revision_retrieve_request.evaluator_ref
        evaluator_variant_ref = (
            evaluator_revision_retrieve_request.evaluator_variant_ref
        )
        evaluator_revision_ref = (
            evaluator_revision_retrieve_request.evaluator_revision_ref
        )

        evaluator_lookup_requested = any(
            (
                evaluator_ref,
                evaluator_variant_ref,
                evaluator_revision_ref,
            )
        )
        environment_ref = evaluator_revision_retrieve_request.environment_ref
        environment_variant_ref = (
            evaluator_revision_retrieve_request.environment_variant_ref
        )
        environment_revision_ref = (
            evaluator_revision_retrieve_request.environment_revision_ref
        )
        key = evaluator_revision_retrieve_request.key

        environment_refs_requested = any(
            (
                environment_ref,
                environment_variant_ref,
                environment_revision_ref,
            )
        )
        environment_lookup_requested = environment_refs_requested or key is not None

        if not evaluator_lookup_requested and not environment_lookup_requested:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    "Provide evaluator refs or environment refs with key to retrieve an evaluator revision."
                ),
            )

        if environment_lookup_requested:
            if not environment_refs_requested:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Environment-backed evaluator retrieve requires environment refs.",
                )

            if not key:
                if evaluator_ref and evaluator_ref.slug:
                    key = f"{evaluator_ref.slug}.revision"
                elif evaluator_ref and evaluator_ref.id:
                    evaluator = await self.evaluators_service.fetch_evaluator(
                        project_id=UUID(request.state.project_id),
                        evaluator_ref=evaluator_ref,
                    )
                    if not evaluator or not evaluator.slug:
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail="Environment-backed evaluator retrieve could not derive key from evaluator slug.",
                        )
                    key = f"{evaluator.slug}.revision"
                else:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Environment-backed evaluator retrieve requires key.",
                    )

        (
            evaluator_revision,
            resolution_info,
            retrieval_info,
        ) = await self.evaluators_service.retrieve_evaluator_revision(
            project_id=UUID(request.state.project_id),
            #
            environment_ref=environment_ref,
            environment_variant_ref=environment_variant_ref,
            environment_revision_ref=environment_revision_ref,
            key=key,
            #
            evaluator_ref=evaluator_ref,
            evaluator_variant_ref=evaluator_variant_ref,
            evaluator_revision_ref=evaluator_revision_ref,
            #
            resolve=evaluator_revision_retrieve_request.resolve or False,
            #
            include_archived=(
                evaluator_revision_retrieve_request.include_archived
                if evaluator_revision_retrieve_request.include_archived is not None
                else True
            ),
        )
        if evaluator_revision and not await allow_agent(
            request,
            action=Permission.VIEW_EVALUATORS,
            artifact_id=artifact_id_of(evaluator_revision),
        ):
            # What a retrieve of an unknown reference answers.
            evaluator_revision, resolution_info, retrieval_info = None, None, None

        if environment_lookup_requested and not evaluator_revision:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Environment revision does not contain evaluator references for the requested key.",
            )

        evaluator_revision_response = EvaluatorRevisionResponse(
            count=1 if evaluator_revision else 0,
            evaluator_revision=evaluator_revision,
            resolution_info=resolution_info,
            retrieval_info=retrieval_info,
        )

        await publish_revision_event(
            request=request,
            domain="workflow",
            action="retrieve",
            revision=evaluator_revision_response.evaluator_revision,
            count=evaluator_revision_response.count,
        )

        return evaluator_revision_response

    @intercept_exceptions()
    @handle_git_exceptions()
    @handle_workflow_exceptions()
    async def create_evaluator_revision(
        self,
        request: Request,
        *,
        evaluator_revision_create_request: EvaluatorRevisionCreateRequest,
    ) -> EvaluatorRevisionResponse:
        """Create and commit the initial revision for an evaluator variant.

        Prefer `/evaluators/revisions/commit` for the standard commit
        flow. This endpoint commits an initial revision with the `initial`
        guard, preventing duplicate initial revisions for the same variant.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        create_variant_id = _variant_id_of(
            evaluator_revision_create_request.evaluator_revision
        )
        if create_variant_id and not await self._allow_variant_agent(
            request,
            action=Permission.EDIT_EVALUATORS,
            evaluator_variant_id=create_variant_id,
            unknown_allowed=False,
        ):
            raise VariantNotFound(variant_id=create_variant_id)
        evaluator_revision = await self.evaluators_service.commit_evaluator_revision(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_revision_commit=EvaluatorRevisionCommit(
                **evaluator_revision_create_request.evaluator_revision.model_dump(
                    mode="json",
                    exclude_none=True,
                ),
                message="Initial revision",
            ),
            #
            initial=True,
            #
            first_agent_owner_user_id=agent_owner_for_request(request),
        )

        return EvaluatorRevisionResponse(
            count=1 if evaluator_revision else 0,
            evaluator_revision=evaluator_revision,
        )

    @intercept_exceptions()
    @suppress_exceptions(default=EvaluatorRevisionResponse(), exclude=[HTTPException])
    async def fetch_evaluator_revision(
        self,
        request: Request,
        *,
        evaluator_revision_id: UUID,
    ) -> EvaluatorRevisionResponse:
        """Fetch a specific evaluator revision by id.

        Returns the full revision including `data` (handler uri,
        schemas, and parameters). To pick the latest revision on a
        variant without knowing its id, use
        `/evaluators/revisions/retrieve`.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        evaluator_revision = await self.evaluators_service.fetch_evaluator_revision(
            project_id=UUID(request.state.project_id),
            #
            evaluator_revision_ref=Reference(id=evaluator_revision_id),
        )
        if evaluator_revision and not await allow_agent(
            request,
            action=Permission.VIEW_EVALUATORS,
            artifact_id=artifact_id_of(evaluator_revision),
        ):
            evaluator_revision = None

        response = EvaluatorRevisionResponse(
            count=1 if evaluator_revision else 0,
            evaluator_revision=evaluator_revision,
        )

        await publish_revision_event(
            request=request,
            domain="workflow",
            action="fetch",
            revision=response.evaluator_revision,
            count=response.count,
        )

        return response

    @intercept_exceptions()
    @handle_workflow_exceptions()
    async def edit_evaluator_revision(
        self,
        request: Request,
        *,
        evaluator_revision_id: UUID,
        #
        evaluator_revision_edit_request: EvaluatorRevisionEditRequest,
    ) -> EvaluatorRevisionResponse:
        """Edit a revision's metadata.

        Revision `data` is immutable once committed. This endpoint is
        for metadata fields only (description, tags, meta). To change
        evaluator behavior, commit a new revision instead.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if str(evaluator_revision_id) != str(
            evaluator_revision_edit_request.evaluator_revision.id
        ):
            return EvaluatorRevisionResponse()

        if not await self._allow_revision_agent(
            request,
            action=Permission.EDIT_EVALUATORS,
            evaluator_revision_id=evaluator_revision_id,
        ):
            return EvaluatorRevisionResponse(count=0, evaluator_revision=None)
        evaluator_revision = await self.evaluators_service.edit_evaluator_revision(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_revision_edit=evaluator_revision_edit_request.evaluator_revision,
        )

        return EvaluatorRevisionResponse(
            count=1 if evaluator_revision else 0,
            evaluator_revision=evaluator_revision,
        )

    @intercept_exceptions()
    async def archive_evaluator_revision(
        self,
        request: Request,
        *,
        evaluator_revision_id: UUID,
    ) -> EvaluatorRevisionResponse:
        """Soft-delete an evaluator revision.

        Archived revisions remain resolvable by id but are excluded from
        revision logs and queries unless `include_archived=true`.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if not await self._allow_revision_agent(
            request,
            action=Permission.EDIT_EVALUATORS,
            evaluator_revision_id=evaluator_revision_id,
        ):
            return EvaluatorRevisionResponse(count=0, evaluator_revision=None)
        evaluator_revision = await self.evaluators_service.archive_evaluator_revision(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_revision_id=evaluator_revision_id,
        )

        return EvaluatorRevisionResponse(
            count=1 if evaluator_revision else 0,
            evaluator_revision=evaluator_revision,
        )

    @intercept_exceptions()
    async def unarchive_evaluator_revision(
        self,
        request: Request,
        *,
        evaluator_revision_id: UUID,
    ) -> EvaluatorRevisionResponse:
        """Restore a soft-deleted evaluator revision."""
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if not await self._allow_revision_agent(
            request,
            action=Permission.EDIT_EVALUATORS,
            evaluator_revision_id=evaluator_revision_id,
        ):
            return EvaluatorRevisionResponse(count=0, evaluator_revision=None)
        evaluator_revision = await self.evaluators_service.unarchive_evaluator_revision(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_revision_id=evaluator_revision_id,
        )

        return EvaluatorRevisionResponse(
            count=1 if evaluator_revision else 0,
            evaluator_revision=evaluator_revision,
        )

    @intercept_exceptions()
    @suppress_exceptions(default=EvaluatorRevisionsResponse(), exclude=[HTTPException])
    async def query_evaluator_revisions(
        self,
        request: Request,
        *,
        evaluator_revision_query_request: EvaluatorRevisionQueryRequest,
    ) -> EvaluatorRevisionsResponse:
        """Query evaluator revisions with filters, reference scoping, and pagination.

        Returns revision payloads. Use `evaluator_refs`,
        `evaluator_variant_refs`, or `evaluator_revision_refs` to scope
        the query.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        evaluator_revisions = await self.evaluators_service.query_evaluator_revisions(
            project_id=UUID(request.state.project_id),
            read_scope=await agent_read_scope_for_request(request),
            #
            evaluator_revision_query=evaluator_revision_query_request.evaluator_revision,
            #
            evaluator_refs=evaluator_revision_query_request.evaluator_refs,
            evaluator_variant_refs=evaluator_revision_query_request.evaluator_variant_refs,
            evaluator_revision_refs=evaluator_revision_query_request.evaluator_revision_refs,
            #
            include_archived=evaluator_revision_query_request.include_archived,
            #
            grouping=evaluator_revision_query_request.grouping,
            #
            windowing=evaluator_revision_query_request.windowing,
        )

        response = EvaluatorRevisionsResponse(
            count=len(evaluator_revisions),
            evaluator_revisions=evaluator_revisions,
        )

        await publish_revision_event(
            request=request,
            domain="workflow",
            action="query",
            revisions=response.evaluator_revisions or [],
            count=response.count,
        )

        return response

    @intercept_exceptions()
    @handle_workflow_exceptions()
    async def commit_evaluator_revision(
        self,
        request: Request,
        *,
        evaluator_revision_commit_request: EvaluatorRevisionCommitRequest,
    ) -> EvaluatorRevisionResponse:
        """Commit a new revision on an evaluator variant.

        The commit body carries the target `evaluator_variant_id`, an
        optional `message`, and the revision `data` (handler uri,
        schemas, parameters). A committed revision is immutable.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        commit_variant_id = _variant_id_of(
            evaluator_revision_commit_request.evaluator_revision
        )
        # The agent comes from the variant, never from the body's own evaluator id.
        if commit_variant_id and not await self._allow_variant_agent(
            request,
            action=Permission.EDIT_EVALUATORS,
            evaluator_variant_id=commit_variant_id,
            unknown_allowed=False,
        ):
            raise VariantNotFound(variant_id=commit_variant_id)
        evaluator_revision = await self.evaluators_service.commit_evaluator_revision(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_revision_commit=evaluator_revision_commit_request.evaluator_revision,
            #
            first_agent_owner_user_id=agent_owner_for_request(request),
        )

        response = EvaluatorRevisionResponse(
            count=1 if evaluator_revision else 0,
            evaluator_revision=evaluator_revision,
        )

        # commit emission lives in EvaluatorsService.commit_evaluator_revision

        return response

    @intercept_exceptions()
    async def log_evaluator_revisions(
        self,
        request: Request,
        *,
        evaluator_revisions_log_request: EvaluatorRevisionsLogRequest,
    ):
        """List the revision log of an evaluator variant.

        Returns revisions in commit order. Scope the log by supplying
        an evaluator, variant, or revision reference. Use the retrieve
        endpoint to fetch a specific revision's full payload.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        evaluator_revisions = await self.evaluators_service.log_evaluator_revisions(
            project_id=UUID(request.state.project_id),
            #
            evaluator_revisions_log=evaluator_revisions_log_request.evaluator_revisions,
        )
        evaluator_revisions = await visible_by_agent(
            request, evaluator_revisions, action=Permission.VIEW_EVALUATORS
        )

        revisions_response = EvaluatorRevisionsResponse(
            count=len(evaluator_revisions),
            evaluator_revisions=evaluator_revisions,
        )

        await publish_revision_event(
            request=request,
            domain="workflow",
            action="log",
            revisions=revisions_response.evaluator_revisions or [],
            count=revisions_response.count,
        )

        return revisions_response

    @intercept_exceptions()
    @handle_git_exceptions()
    async def resolve_evaluator_revision(
        self,
        request: Request,
        *,
        evaluator_revision_resolve_request: EvaluatorRevisionResolveRequest,
    ) -> EvaluatorRevisionResolveResponse:
        """Resolve embedded references on an evaluator revision's `data`.

        Walks embedded references (for example, references to other
        revisions or to secrets) up to `max_depth` and `max_embeds`.
        The response includes a `resolution_info` block with counts,
        depth reached, and errors according to `error_policy`.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        result = await self.evaluators_service.resolve_evaluator_revision(
            project_id=UUID(request.state.project_id),
            #
            evaluator_ref=evaluator_revision_resolve_request.evaluator_ref,
            evaluator_variant_ref=evaluator_revision_resolve_request.evaluator_variant_ref,
            evaluator_revision_ref=evaluator_revision_resolve_request.evaluator_revision_ref,
            #
            evaluator_revision=evaluator_revision_resolve_request.evaluator_revision,
            #
            max_depth=evaluator_revision_resolve_request.max_depth or 10,
            max_embeds=evaluator_revision_resolve_request.max_embeds or 100,
            error_policy=evaluator_revision_resolve_request.error_policy.value
            if evaluator_revision_resolve_request.error_policy
            else "exception",
        )
        if result and not await allow_agent(
            request,
            action=Permission.VIEW_EVALUATORS,
            artifact_id=artifact_id_of(result[0]),
        ):
            return EvaluatorRevisionResolveResponse()

        if not result:
            return EvaluatorRevisionResolveResponse()

        evaluator_revision, resolution_info = result
        retrieval_info = None
        if evaluator_revision_resolve_request.evaluator_revision is None:
            retrieval_info = build_retrieval_info(
                revision=evaluator_revision,
                entity_type="evaluator",
            )

        return EvaluatorRevisionResolveResponse(
            count=1,
            evaluator_revision=evaluator_revision,
            resolution_info=resolution_info,
            retrieval_info=retrieval_info,
        )


class SimpleEvaluatorsRouter:
    def __init__(
        self,
        *,
        simple_evaluators_service: SimpleEvaluatorsService,
    ):
        self.simple_evaluators_service = simple_evaluators_service
        self.evaluators_service = self.simple_evaluators_service.evaluators_service

        self.router = APIRouter(route_class=HeaderMaskingRoute)

        # SIMPLE EVALUATORS ----------------------------------------------------

        self.router.add_api_route(
            "/",
            self.create_simple_evaluator,
            methods=["POST"],
            operation_id="create_simple_evaluator",
            status_code=status.HTTP_200_OK,
            response_model=SimpleEvaluatorResponse,
            response_model_exclude_none=True,
        )

        # EVALUATOR TEMPLATES --------------------------------------------------
        # NOTE: This must be registered BEFORE /{evaluator_id} routes to avoid
        # FastAPI matching "templates" as a UUID path parameter

        self.router.add_api_route(
            "/templates",
            self.list_evaluator_templates,
            methods=["GET"],
            operation_id="list_evaluator_templates",
            status_code=status.HTTP_200_OK,
            response_model=EvaluatorTemplatesResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{evaluator_id}",
            self.fetch_simple_evaluator,
            methods=["GET"],
            operation_id="fetch_simple_evaluator",
            status_code=status.HTTP_200_OK,
            response_model=SimpleEvaluatorResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{evaluator_id}",
            self.edit_simple_evaluator,
            methods=["PUT"],
            operation_id="edit_simple_evaluator",
            status_code=status.HTTP_200_OK,
            response_model=SimpleEvaluatorResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{evaluator_id}/archive",
            self.archive_simple_evaluator,
            methods=["POST"],
            operation_id="archive_simple_evaluator",
            status_code=status.HTTP_200_OK,
            response_model=SimpleEvaluatorResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/{evaluator_id}/unarchive",
            self.unarchive_simple_evaluator,
            methods=["POST"],
            operation_id="unarchive_simple_evaluator",
            status_code=status.HTTP_200_OK,
            response_model=SimpleEvaluatorResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/query",
            self.query_simple_evaluators,
            methods=["POST"],
            operation_id="query_simple_evaluators",
            status_code=status.HTTP_200_OK,
            response_model=SimpleEvaluatorsResponse,
            response_model_exclude_none=True,
        )

    # SIMPLE EVALUATORS --------------------------------------------------------

    @intercept_exceptions()
    @handle_workflow_exceptions()
    async def create_simple_evaluator(
        self,
        request: Request,
        *,
        evaluator_id: Optional[UUID] = None,
        #
        simple_evaluator_create_request: SimpleEvaluatorCreateRequest,
    ) -> SimpleEvaluatorResponse:
        """Create an evaluator via the simple surface.

        Creates the artifact, its first variant, and its initial
        revision in one call. Returns the flat evaluator record
        (latest revision merged into `data`). Use this when you do not
        need to manage variants or revisions directly.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        simple_evaluator = await self.simple_evaluators_service.create(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_id=evaluator_id,
            #
            simple_evaluator_create=simple_evaluator_create_request.evaluator,
            #
            first_agent_owner_user_id=agent_owner_for_request(request),
        )

        simple_evaluator_response = SimpleEvaluatorResponse(
            count=1 if simple_evaluator else 0,
            evaluator=simple_evaluator,
        )

        return simple_evaluator_response

    @intercept_exceptions()
    @suppress_exceptions(default=SimpleEvaluatorResponse(), exclude=[HTTPException])
    async def fetch_simple_evaluator(
        self,
        request: Request,
        *,
        evaluator_id: UUID,
    ) -> SimpleEvaluatorResponse:
        """Fetch one evaluator via the simple surface.

        Returns the flat evaluator record including its current variant
        and revision ids and the merged `data` payload.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        simple_evaluator = await self.simple_evaluators_service.fetch(
            project_id=UUID(request.state.project_id),
            #
            evaluator_id=evaluator_id,
        )
        if simple_evaluator and not await allow_agent(
            request, action=Permission.VIEW_EVALUATORS, artifact_id=evaluator_id
        ):
            simple_evaluator = None

        simple_evaluator_response = SimpleEvaluatorResponse(
            count=1 if simple_evaluator else 0,
            evaluator=simple_evaluator,
        )

        return simple_evaluator_response

    @intercept_exceptions()
    @handle_workflow_exceptions()
    async def edit_simple_evaluator(
        self,
        request: Request,
        *,
        evaluator_id: UUID,
        #
        simple_evaluator_edit_request: SimpleEvaluatorEditRequest,
    ) -> SimpleEvaluatorResponse:
        """Edit an evaluator via the simple surface.

        Touches metadata and (when `data` is supplied) commits a new
        revision on the evaluator's variant. Renaming is temporarily
        disabled and returns 400.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if str(evaluator_id) != str(simple_evaluator_edit_request.evaluator.id):
            return SimpleEvaluatorResponse()

        if not await allow_agent(
            request, action=Permission.EDIT_EVALUATORS, artifact_id=evaluator_id
        ):
            return SimpleEvaluatorResponse()

        # TEMPORARY: Disabling name editing
        existing_simple_evaluator = await self.simple_evaluators_service.fetch(
            project_id=UUID(request.state.project_id),
            evaluator_id=evaluator_id,
        )
        if existing_simple_evaluator is None:
            return SimpleEvaluatorResponse()

        edit_model = simple_evaluator_edit_request.evaluator
        if (
            "name" in edit_model.model_fields_set
            and edit_model.name is not None
            and edit_model.name != existing_simple_evaluator.name
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=_build_rename_evaluators_disabled_detail(
                    existing_name=existing_simple_evaluator.name
                ),
            )

        simple_evaluator = await self.simple_evaluators_service.edit(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            simple_evaluator_edit=simple_evaluator_edit_request.evaluator,
            #
            first_agent_owner_user_id=agent_owner_for_request(request),
        )

        simple_evaluator_response = SimpleEvaluatorResponse(
            count=1 if simple_evaluator else 0,
            evaluator=simple_evaluator,
        )

        return simple_evaluator_response

    @intercept_exceptions()
    async def archive_simple_evaluator(  # TODO: FIX ME
        self,
        request: Request,
        *,
        evaluator_id: UUID,
    ) -> SimpleEvaluatorResponse:
        """Soft-delete an evaluator via the simple surface.

        Archives the underlying artifact. Historical traces that
        reference specific revision ids remain resolvable.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if not await allow_agent(
            request, action=Permission.EDIT_EVALUATORS, artifact_id=evaluator_id
        ):
            return SimpleEvaluatorResponse(count=0, evaluator=None)
        simple_evaluator = await self.simple_evaluators_service.archive(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_id=evaluator_id,
        )

        simple_evaluator_response = SimpleEvaluatorResponse(
            count=1 if simple_evaluator else 0,
            evaluator=simple_evaluator,
        )

        return simple_evaluator_response

    @intercept_exceptions()
    async def unarchive_simple_evaluator(  # TODO: FIX ME
        self,
        *,
        request: Request,
        evaluator_id: UUID,
    ) -> SimpleEvaluatorResponse:
        """Restore a soft-deleted evaluator via the simple surface."""
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.EDIT_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        if not await allow_agent(
            request, action=Permission.EDIT_EVALUATORS, artifact_id=evaluator_id
        ):
            return SimpleEvaluatorResponse(count=0, evaluator=None)
        simple_evaluator = await self.simple_evaluators_service.unarchive(
            project_id=UUID(request.state.project_id),
            user_id=UUID(request.state.user_id),
            #
            evaluator_id=evaluator_id,
        )

        simple_evaluator_response = SimpleEvaluatorResponse(
            count=1 if simple_evaluator else 0,
            evaluator=simple_evaluator,
        )

        return simple_evaluator_response

    @intercept_exceptions()
    @suppress_exceptions(default=SimpleEvaluatorsResponse(), exclude=[HTTPException])
    async def list_simple_evaluators(
        self,
        request: Request,
    ) -> SimpleEvaluatorsResponse:
        """List evaluators via the simple surface.

        Convenience wrapper that calls `query_simple_evaluators` with
        the default evaluator flag filter. Prefer the query endpoint for
        pagination and filtering.
        """
        simple_evaluator_query_request = SimpleEvaluatorQueryRequest(
            evaluator=SimpleEvaluatorQuery(
                flags=SimpleEvaluatorQueryFlags(
                    is_evaluator=True,
                )
            )
        )

        return await self.query_simple_evaluators(
            request=request,
            #
            simple_evaluator_query_request=simple_evaluator_query_request,
        )

    @intercept_exceptions()
    @suppress_exceptions(default=SimpleEvaluatorsResponse(), exclude=[HTTPException])
    async def query_simple_evaluators(  # TODO: FIX ME
        self,
        request: Request,
        *,
        simple_evaluator_query_request: SimpleEvaluatorQueryRequest,
    ) -> SimpleEvaluatorsResponse:
        """Query evaluators via the simple surface with filters and pagination.

        Returns flat evaluator records (one per artifact with its
        latest variant and revision merged into `data`). Send `{}` to
        list all evaluators in the project. See the Query Pattern
        guide.
        """
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_EVALUATORS,  # type: ignore
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

        simple_evaluators = await self.simple_evaluators_service.query(
            project_id=UUID(request.state.project_id),
            read_scope=await agent_read_scope_for_request(request),
            #
            simple_evaluator_query=simple_evaluator_query_request.evaluator,
            simple_evaluator_refs=simple_evaluator_query_request.evaluator_refs,
            #
            include_archived=simple_evaluator_query_request.include_archived,
            #
            windowing=simple_evaluator_query_request.windowing,
        )

        simple_evaluators_response = SimpleEvaluatorsResponse(
            count=len(simple_evaluators),
            evaluators=simple_evaluators,
        )

        return simple_evaluators_response

    # EVALUATOR TEMPLATES ------------------------------------------------------

    @intercept_exceptions()
    async def list_evaluator_templates(
        self,
        request: Request,
        *,
        include_archived: Optional[bool] = False,
    ) -> EvaluatorTemplatesResponse:
        """List the legacy built-in evaluator templates.

        Returns static evaluator-type definitions shipped with the
        product. Prefer the `/evaluators/catalog/*` endpoints for new
        integrations; this endpoint is kept for older clients. Pass
        `include_archived=true` to include deprecated templates.
        """
        from oss.src.resources.evaluators.evaluators import get_all_evaluators

        all_templates = get_all_evaluators()

        # Filter templates based on include_archived flag
        templates = [
            EvaluatorTemplate(**template)
            for template in all_templates
            if include_archived or not template.get("archived", False)
        ]

        return EvaluatorTemplatesResponse(
            count=len(templates),
            templates=templates,
        )
