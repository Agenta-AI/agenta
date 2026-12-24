from uuid import UUID

from fastapi import APIRouter, Query, Request, status
from fastapi.responses import JSONResponse, Response

from oss.src.apis.fastapi.sharing.utils import (
    agent_creation_failed_exception,
    agent_read_scope_for_request,
    allow_resource,
    not_found_exception,
    policy_for_request,
    session_resource,
)
from oss.src.core.sessions.streams.types import SessionIdTombstoned
from oss.src.core.workflows.types import AgentReferenceUnresolved
from oss.src.core.sharing.dtos import SharedItemKind
from oss.src.core.sharing.types import AdmissionDenied, AgentCreationFailed
from oss.src.core.access.principals import access_denied_error
from oss.src.core.access.types import AccessDenied
from oss.src.middlewares.auth import request_run_envelope
from oss.src.apis.fastapi.agent_templates.exceptions import (
    SCAN_UNAVAILABLE_NEXT_STEP,
    template_export_error_response,
    template_load_error_response,
)
from oss.src.apis.fastapi.agent_templates.models import (
    AgentTemplateExportPreviewRequest,
    AgentTemplateExportRequest,
    TemplateLoadRequest,
    TemplateResponse,
    TemplatesQueryRequest,
    TemplateSourceScanRequest,
    TemplatesResponse,
    TemplateValidateRequest,
)
from oss.src.apis.fastapi.shared.exceptions import FORBIDDEN_EXCEPTION
from oss.src.core.access.permissions.service import check_action_access
from oss.src.core.access.permissions.types import Permission
from oss.src.core.agent_templates.catalog import AgentTemplateCatalog
from oss.src.core.agent_templates.dtos import (
    AgentTemplateExportPreviewResult,
    GitHubTemplateSource,
    SessionFileTemplateSource,
    TemplateLoadResult,
    TemplateRepositoryScan,
    TemplateSource,
    TemplateValidationResult,
    UploadTemplateSource,
)
from oss.src.core.agent_templates.exceptions import (
    TemplateExportAgentNotFound,
    TemplatePackageInvalid,
    TemplateSourceNotFound,
)
from oss.src.core.agent_templates.exporter import (
    AgentTemplateExporter,
    RequestExportAccess,
)
from oss.src.core.agent_templates.github import GitHubPackageFetcher
from oss.src.core.agent_templates.loader import AgentTemplateLoader
from oss.src.core.agent_templates.validation import AgentTemplateValidator
from oss.src.core.shared.idempotency import request_key_hash
from oss.src.utils.exceptions import intercept_exceptions
from oss.src.utils.logging import get_module_logger


log = get_module_logger(__name__)
_MAX_IDEMPOTENCY_KEY_CHARACTERS = 255


def _source_permissions(source: TemplateSource) -> list[Permission]:
    """Reading a staged upload or a session file needs access to that session's files."""
    if isinstance(source, UploadTemplateSource):
        return [Permission.VIEW_SESSIONS]
    if isinstance(source, SessionFileTemplateSource):
        return [Permission.VIEW_SESSIONS, Permission.VIEW_MOUNTS]
    return []


async def _hidden_source_error(
    request: Request, source: TemplateSource
) -> Exception | None:
    """The error a session-backed source answers when its session is hidden from the
    caller: the same `TemplateSourceNotFound` an unknown session gives."""
    if isinstance(source, UploadTemplateSource):
        if not await allow_resource(
            request,
            action=Permission.VIEW_SESSIONS,
            resource=session_resource(source.staging_session_id),
        ):
            return TemplateSourceNotFound(f"upload:{source.attachment_id}")
    if isinstance(source, SessionFileTemplateSource):
        if not await allow_resource(
            request,
            action=Permission.VIEW_MOUNTS,
            resource=session_resource(source.session_id),
        ):
            return TemplateSourceNotFound(f"session_file:{source.path}")
    return None


def _source_log(source: TemplateSource) -> dict[str, str]:
    # Session paths and attachment ids stay out of logs; the key is a catalog slug
    # and a GitHub source is a public repository location.
    if isinstance(source, GitHubTemplateSource):
        return {
            "source_kind": source.kind,
            "source_repo_url": source.repo_url,
            "source_commit": source.commit,
            "source_path": source.path,
        }
    return {
        "source_kind": source.kind,
        **({"source_key": source.key} if source.kind == "internal" else {}),
    }


class AgentTemplatesRouter:
    def __init__(
        self,
        *,
        loader: AgentTemplateLoader,
        catalog: AgentTemplateCatalog,
        validator: AgentTemplateValidator | None = None,
        scanner: GitHubPackageFetcher | None = None,
        exporter: AgentTemplateExporter | None = None,
    ) -> None:
        self._loader = loader
        self._catalog = catalog
        self._validator = validator
        self._scanner = scanner or GitHubPackageFetcher()
        self._exporter = exporter
        self.router = APIRouter()
        if exporter is not None:
            self.router.add_api_route(
                "/export/preview",
                self.preview_export,
                methods=["POST"],
                operation_id="preview_agent_template_export",
                status_code=status.HTTP_200_OK,
                response_model=AgentTemplateExportPreviewResult,
                responses={
                    403: {"description": "Forbidden"},
                    404: {"description": "Agent not found"},
                },
            )
            self.router.add_api_route(
                "/export",
                self.export_template,
                methods=["POST"],
                operation_id="export_agent_template",
                status_code=status.HTTP_200_OK,
                response_class=Response,
                responses={
                    200: {
                        "description": "The validated template package",
                        "content": {"application/zip": {}},
                    },
                    403: {"description": "Forbidden"},
                    404: {"description": "Agent not found"},
                    409: {"description": "The agent changed after the pinned preview"},
                    422: {"description": "The selection cannot be exported"},
                },
            )
        if validator is not None:
            self.router.add_api_route(
                "/validate",
                self.validate_template,
                methods=["POST"],
                operation_id="validate_agent_template",
                status_code=status.HTTP_200_OK,
                response_model=TemplateValidationResult,
                responses={
                    403: {"description": "Forbidden"},
                    404: {"description": "Template source not found"},
                    422: {"description": "Invalid request"},
                },
            )
        self.router.add_api_route(
            "/query",
            self.query_templates,
            methods=["POST"],
            operation_id="query_agent_templates",
            status_code=status.HTTP_200_OK,
            response_model=TemplatesResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/sources/scan",
            self.scan_template_source,
            methods=["POST"],
            operation_id="scan_agent_template_source",
            status_code=status.HTTP_200_OK,
            response_model=TemplateRepositoryScan,
            responses={
                403: {"description": "Forbidden"},
                404: {"description": "Repository or ref not found"},
                422: {"description": "Invalid request"},
                503: {"description": "GitHub unavailable"},
            },
        )
        self.router.add_api_route(
            "/load",
            self.load_template,
            methods=["POST"],
            operation_id="load_agent_template",
            status_code=status.HTTP_201_CREATED,
            response_model=TemplateLoadResult,
            responses={
                200: {"description": "Idempotent replay"},
                400: {"description": "Idempotency key required"},
                403: {"description": "Forbidden"},
                404: {"description": "Template source not found"},
                409: {"description": "Idempotency conflict"},
                422: {"description": "Invalid package or request"},
                503: {"description": "Load handoff not durable"},
            },
        )

        self.router.add_api_route(
            "/{key}",
            self.fetch_template,
            methods=["GET"],
            operation_id="fetch_agent_template",
            status_code=status.HTTP_200_OK,
            response_model=TemplateResponse,
            response_model_exclude_none=True,
            responses={404: {"description": "Template not found"}},
        )

    @staticmethod
    async def _require_view(request: Request) -> None:
        if not await check_action_access(  # type: ignore
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_WORKFLOWS,
        ):
            raise FORBIDDEN_EXCEPTION  # type: ignore

    @intercept_exceptions()
    async def query_templates(
        self,
        request: Request,
        *,
        query: TemplatesQueryRequest | None = None,
    ) -> TemplatesResponse:
        await self._require_view(request)
        query = query or TemplatesQueryRequest()
        templates = self._catalog.query(
            search=query.search,
            category=query.category,
            author_id=query.author_id,
        )
        return TemplatesResponse(count=len(templates), templates=templates)

    @intercept_exceptions()
    async def fetch_template(
        self,
        request: Request,
        key: str,
        *,
        version: str | None = Query(default=None, min_length=1, max_length=128),
    ) -> TemplateResponse | JSONResponse:
        await self._require_view(request)
        try:
            template = self._catalog.fetch(key=key, version=version)
        except TemplateSourceNotFound as exc:
            response = template_load_error_response(exc)
            assert response is not None
            return response
        return TemplateResponse(template=template)

    @intercept_exceptions()
    async def scan_template_source(
        self,
        request: Request,
        *,
        payload: TemplateSourceScanRequest,
    ) -> TemplateRepositoryScan | JSONResponse:
        await self._require_view(request)
        try:
            return await self._scanner.scan(repo_url=payload.repo_url)
        except Exception as exc:
            response = template_load_error_response(
                exc, unavailable_next_step=SCAN_UNAVAILABLE_NEXT_STEP
            )
            if response is None:
                raise
            return response

    def _require_exporter(self) -> AgentTemplateExporter:
        if self._exporter is None:
            raise RuntimeError("Template export is not configured.")
        return self._exporter

    async def _export_project(self, request: Request, project_id: UUID | None) -> UUID:
        await self._require_view(request)
        authorized_project_id = UUID(str(request.state.project_id))
        if project_id is not None and project_id != authorized_project_id:
            raise FORBIDDEN_EXCEPTION  # type: ignore
        return authorized_project_id

    @intercept_exceptions()
    async def preview_export(
        self,
        request: Request,
        *,
        payload: AgentTemplateExportPreviewRequest,
        project_id: UUID | None = None,
    ) -> AgentTemplateExportPreviewResult:
        project_id = await self._export_project(request, project_id)
        try:
            return await self._require_exporter().preview(
                project_id=project_id,
                agent_id=payload.agent_id,
                access=RequestExportAccess(project_id=project_id),
            )
        except TemplateExportAgentNotFound as exc:
            raise not_found_exception() from exc

    @intercept_exceptions()
    async def export_template(
        self,
        request: Request,
        *,
        payload: AgentTemplateExportRequest,
        project_id: UUID | None = None,
    ) -> Response:
        project_id = await self._export_project(request, project_id)
        try:
            archive = await self._require_exporter().export_zip(
                project_id=project_id,
                agent_id=payload.agent_id,
                access=RequestExportAccess(project_id=project_id),
                metadata=payload.metadata,
                selection=payload.selection,
                pin=payload.pin,
            )
        except TemplateExportAgentNotFound as exc:
            raise not_found_exception() from exc
        except Exception as exc:
            response = template_export_error_response(exc)
            if response is None:
                raise
            return response
        log.info(
            "agent template exported",
            project_id=str(project_id),
            agent_id=str(payload.agent_id),
            key=archive.key,
            version=archive.version,
            size=len(archive.content),
        )
        return Response(
            content=archive.content,
            media_type="application/zip",
            headers={
                "Content-Disposition": f'attachment; filename="{archive.filename}"',
                "X-Template-Key": archive.key,
                "X-Template-Version": archive.version,
                "X-Template-Digest": archive.digest,
            },
        )

    @staticmethod
    def _idempotency_error(*, code: str, message: str) -> JSONResponse:
        return JSONResponse(
            status_code=(
                status.HTTP_400_BAD_REQUEST
                if code == "idempotency_key_required"
                else status.HTTP_422_UNPROCESSABLE_ENTITY
            ),
            content={
                "code": code,
                "message": message,
                "retryable": False,
                "details": {"field": "Idempotency-Key"},
            },
        )

    async def _authorize(self, request: Request, permissions: list[Permission]) -> None:
        for permission in permissions:
            if not await check_action_access(  # type: ignore
                user_uid=request.state.user_id,
                project_id=request.state.project_id,
                permission=permission,
            ):
                raise FORBIDDEN_EXCEPTION  # type: ignore

    @intercept_exceptions()
    async def validate_template(
        self,
        request: Request,
        *,
        payload: TemplateValidateRequest,
        # Agent tool calls reach this route without a query string; the credential names the project.
        project_id: UUID | None = None,
    ) -> JSONResponse:
        await self._authorize(
            request,
            [Permission.VIEW_WORKFLOWS, *_source_permissions(payload.source)],
        )
        authorized_project_id = UUID(str(request.state.project_id))
        if project_id is not None and project_id != authorized_project_id:
            raise FORBIDDEN_EXCEPTION  # type: ignore
        project_id = authorized_project_id
        if self._validator is None:
            raise RuntimeError("Template validation is not configured.")
        try:
            hidden = await _hidden_source_error(request, payload.source)
            if hidden is not None:
                raise hidden
            result = await self._validator.validate(
                project_id=project_id,
                source=payload.source,
                pin=payload.pin,
            )
        except Exception as exc:
            response = template_load_error_response(exc)
            if response is None:
                raise
            return response

        log.info(
            "agent template validated",
            project_id=str(project_id),
            valid=result.valid,
            issue_codes=[issue.code for issue in result.issues],
            **_source_log(payload.source),
        )
        return JSONResponse(
            status_code=status.HTTP_200_OK,
            content=result.model_dump(mode="json"),
        )

    @intercept_exceptions()
    async def load_template(
        self,
        request: Request,
        project_id: UUID,
        *,
        payload: TemplateLoadRequest,
    ) -> JSONResponse:
        permissions = [Permission.EDIT_WORKFLOWS, Permission.RUN_SESSIONS]
        if payload.attachment_ids:
            permissions.extend([Permission.VIEW_SESSIONS, Permission.EDIT_SESSIONS])
        permissions.extend(
            permission
            for permission in _source_permissions(payload.source)
            if permission not in permissions
        )
        await self._authorize(request, permissions)

        request_key = (request.headers.get("Idempotency-Key") or "").strip()
        if not request_key:
            return self._idempotency_error(
                code="idempotency_key_required",
                message="Idempotency-Key is required.",
            )
        if len(request_key) > _MAX_IDEMPOTENCY_KEY_CHARACTERS:
            return self._idempotency_error(
                code="idempotency_key_invalid",
                message="Idempotency-Key is too long.",
            )

        authorized_project_id = UUID(str(request.state.project_id))
        if project_id != authorized_project_id:
            raise FORBIDDEN_EXCEPTION  # type: ignore
        user_id = UUID(str(request.state.user_id))
        envelope = request_run_envelope(request)
        if envelope is None:
            raise FORBIDDEN_EXCEPTION  # type: ignore
        access = policy_for_request(
            request, kind=SharedItemKind.AGENT, requested=payload.visibility
        )
        try:
            hidden = await _hidden_source_error(request, payload.source)
            if hidden is not None:
                raise hidden
            if (
                payload.attachment_ids
                and payload.staging_session_id
                and not await allow_resource(
                    request,
                    action=Permission.VIEW_SESSIONS,
                    resource=session_resource(payload.staging_session_id),
                )
            ):
                # What the loader answers for attachments of an unknown session.
                raise TemplatePackageInvalid(
                    "attachment_source_invalid",
                    "A staged attachment is unavailable in this project and session.",
                )
            result = await self._loader.load(
                project_id=project_id,
                user_id=user_id,
                command=payload.to_domain(request_key=request_key),
                envelope=envelope,
                access=access,
                first_agent_owner_user_id=access.owner_user_id,
                session_access=policy_for_request(
                    request,
                    kind=SharedItemKind.SESSION,
                    requested=payload.visibility,
                ),
                read_scope=await agent_read_scope_for_request(request),
            )
        except AgentCreationFailed as exc:
            raise agent_creation_failed_exception(exc) from exc
        except AgentReferenceUnresolved as exc:
            # A retry that finds an agent the caller can no longer see.
            raise not_found_exception() from exc
        except SessionIdTombstoned as exc:
            # A reserved session id (a deleted private session's, or a channel thread's):
            # answered as a hidden session, as the session routes do.
            raise not_found_exception() from exc
        except AdmissionDenied as exc:
            if not exc.readable:
                # A hidden session or agent answers like an unknown one.
                raise not_found_exception() from exc
            return JSONResponse(
                status_code=status.HTTP_403_FORBIDDEN,
                content={
                    "detail": access_denied_error(
                        decision=exc.decision,
                        principal_kind=envelope.authority.principal.kind,
                        project_id=project_id,
                    ).model_dump(exclude_none=True)
                },
            )
        except AccessDenied as exc:
            return JSONResponse(
                status_code=status.HTTP_403_FORBIDDEN,
                content={
                    "detail": access_denied_error(
                        decision=exc.decision,
                        principal_kind=envelope.authority.principal.kind,
                        project_id=project_id,
                    ).model_dump(exclude_none=True)
                },
            )
        except Exception as exc:
            response = template_load_error_response(exc)
            if response is None:
                raise
            log.info(
                "agent template load failed",
                project_id=str(project_id),
                request_key_hash=request_key_hash(request_key),
                status_code=response.status_code,
                **_source_log(payload.source),
            )
            return response

        log.info(
            "agent template load complete",
            project_id=str(project_id),
            request_key_hash=request_key_hash(request_key),
            workflow_id=str(result.workflow_id),
            revision_id=str(result.revision_id),
            session_id=result.session_id,
            replayed=result.replayed,
            create_only=payload.create_only,
            **_source_log(payload.source),
        )
        return JSONResponse(
            status_code=(
                status.HTTP_200_OK if result.replayed else status.HTTP_201_CREATED
            ),
            content=result.model_dump(mode="json"),
        )
