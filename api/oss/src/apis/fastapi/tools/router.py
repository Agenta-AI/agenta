import html as html_lib
from inspect import isawaitable
import asyncio
import json
import re
from datetime import datetime, timezone
from functools import wraps
from typing import Any, Dict, List, Literal, Optional, Tuple
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import httpx
from pydantic import BaseModel
from fastapi import APIRouter, HTTPException, Query, Request, status
from fastapi.responses import HTMLResponse, JSONResponse

from agenta.sdk.agents.platform.workflow import REFERENCE_TOOL_TIMEOUT_MS

from oss.src.core.access.principals import access_denied_error
from oss.src.core.secrets.dtos import SecretOwner
from oss.src.core.gateway.scope import (
    ProviderScope,
    ProviderScopeRefused,
    log_scope_refusal,
    log_setup_failure,
    organization_of,
)
from oss.src.core.gateway.providers.composio.projects import ComposioProjectSetupError
from oss.src.apis.fastapi.shared.personal import require_person, signed_in_person
from oss.src.core.account_choices.policy import personal_accounts_enabled
from oss.src.core.access.service import get_access_service
from oss.src.core.access.types import AccessDenied
from oss.src.core.access.context import get_request_access
from oss.src.core.access.dtos import RunEnvelope
from oss.src.core.access.principals import child_envelope
from oss.src.core.sharing.admission import CHILD_RUN_BOUNDARY, RunAdmission
from oss.src.core.sharing.types import AdmissionDenied
from oss.src.middlewares.auth import (
    request_run_envelope,
    run_deadline_at_of_request,
)
from oss.src.utils.exceptions import UnauthorizedException, intercept_exceptions
from oss.src.utils.logging import get_module_logger
from oss.src.utils.caching import get_cache, invalidate_cache, set_cache

from oss.src.apis.fastapi.tools.models import (
    ToolCatalogActionResponse,
    ToolCatalogActionsResponse,
    ToolCatalogCategoriesResponse,
    ToolCatalogIntegrationResponse,
    ToolCatalogIntegrationsResponse,
    ToolCatalogProviderResponse,
    ToolCatalogProvidersResponse,
    #
    ToolConnectionCreateRequest,
    ToolConnectionResponse,
    ToolConnectionsResponse,
    #
    ToolCallResponse,
    #
    ToolResolveRequest,
    ToolResolveResponse,
    #
    CapabilitiesQuery,
)

from oss.src.core.shared.dtos import Status
from oss.src.core.tools.dtos import (
    ToolCatalogActionDetails,  # noqa: F401
    ToolCatalogProviderDetails,  # noqa: F401
    ToolCatalogIntegrationDetails,  # noqa: F401
    #
    ToolCall,
    ToolConnection,
    ToolResult,
    ToolResultData,
    #
    AgentError,
    GatewaySearchResults,
    #
    CapabilitiesResult,
)
from oss.src.core.tools.exceptions import (
    ActionNotFoundError,
    AdapterError,
    ConnectionInactiveError,
    ConnectionInvalidError,
    ConnectionNotFoundError,
    DiscoveryUnsupportedError,
    ProviderNotConfiguredError,
    ProviderNotFoundError,
    ToolKeyNotFoundError,
    ToolNotInIntegrationError,
    ToolSlugInvalidError,
)
from oss.src.core.tools.service import (
    ToolsService,
)
from oss.src.core.gateway.connections.exceptions import (
    AdapterError as ConnectionAdapterError,
)
from oss.src.core.gateway.connections.utils import decode_oauth_state
from oss.src.core.workflows.types import (
    WorkflowDetachedStartNeverSent,
    WorkflowSandboxRefused,
)
from oss.src.core.workflows.service import WorkflowsService
from oss.src.core.mounts.service import MountsService
from oss.src.core.sessions.service import SessionsService
from oss.src.core.tracing.service import TracingService
from oss.src.core.tools.gate import GateReader
from oss.src.core.tools.session_writes import SessionWriteServices
from oss.src.core.tools.exceptions import PlatformToolHandlerError
from oss.src.core.tools.platform_handlers import (
    COMMIT_REVISION_CALL_REF,
    CREATE_APP_CALL_REF,
    LIST_STARTERS_CALL_REF,
    READ_CONFIG_CALL_REF,
    required_agent_owner,
    required_agent_read_scope,
    required_envelope,
    dispatch_platform_tool_handler,
    is_reserved_agenta_call_ref,
    required_elevated_permission,
)
from oss.src.core.workflows.dtos import (
    WorkflowServiceRequest,
    WorkflowServiceRequestData,
)
from oss.src.core.shared.dtos import Reference
from oss.src.utils.env import env

from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.permissions.service import check_action_access
from oss.src.apis.fastapi.shared.exceptions import FORBIDDEN_EXCEPTION
from oss.src.apis.fastapi.sharing.utils import (
    agent_owner_for_request,
    agent_read_scope_for_request,
    allow_agent,
    allow_resource,
    artifact_id_of,
    not_found_exception,
    session_resource,
)
from oss.src.core.access.permissions.types import Permission as _Permission

# A workflow referenced as an agent tool (a ``type:"reference"`` tool) carries this call_ref
# prefix. Distinct from the Composio 5-segment grammar (``tools.{provider}.{integration}.
# {action}.{connection}``): the callback encodes the targeting axis + identity —
# ``workflow.variant.{slug}[.{version}]`` or ``workflow.environment.{environment}.{slug}``.
_WORKFLOW_CALL_REF_PREFIX = "workflow."

# The two runtime gateway tools. The names carry no integration, connection, action or
# policy: the caller sends resource identity in ``context`` instead (contracts §6).
_GATEWAY_SEARCH_CALL_REF = "gateway.search"
_GATEWAY_RUN_CALL_REF = "gateway.run"

_SLUG_SEGMENT_RE = re.compile(r"[a-zA-Z0-9_-]+")


# Whose connections a create or a query acts on: the project's, or the caller's own.
ConnectionScope = Literal["project", "user"]

log = get_module_logger(__name__)


def _upstream_status(error: AdapterError) -> Optional[int]:
    """The provider's own HTTP status, when the failure carries one."""
    cause = error.__cause__
    if isinstance(cause, httpx.HTTPStatusError) and cause.response is not None:
        return cause.response.status_code
    return None


def _is_retryable_upstream(error: AdapterError) -> bool:
    """A provider 4xx means the request itself was wrong, so repeating it cannot work."""
    upstream_status = _upstream_status(error)
    return upstream_status is None or upstream_status >= 500


def handle_adapter_exceptions():
    """Map provider/adapter failures to HTTP, surfacing the upstream detail.

    Unknown providers, and tool keys the integration's catalog does not hold → 404.
    A recognized provider missing required configuration (e.g. composio without
    COMPOSIO_API_KEY) → 503, naming the env var, so a self-hoster can tell
    "not set up" from "endpoint missing".
    Any upstream failure (Composio 4xx such as a rejected argument set, or a
    malformed response) → 424 carrying the provider's own message so the
    client can show it instead of a generic 500. A true upstream 5xx → 502.
    """

    def decorator(func):
        @wraps(func)
        async def wrapper(*args, **kwargs):
            try:
                return await func(*args, **kwargs)
            except ProviderNotConfiguredError as e:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail=str(e),
                ) from e
            except ProviderNotFoundError as e:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=str(e),
                ) from e
            except ProviderScopeRefused as e:
                # The caller learns only that it was refused; the log says who and why.
                log_scope_refusal(
                    operation=func.__name__,
                    request=kwargs.get("request")
                    or next((a for a in args if hasattr(a, "state")), None),
                    reason=e.reason,
                )
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="The request was refused for this organization.",
                ) from e
            except ComposioProjectSetupError as e:
                log_setup_failure(
                    operation=func.__name__,
                    request=kwargs.get("request")
                    or next((a for a in args if hasattr(a, "state")), None),
                    reason=str(e),
                )
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="Integrations are not available right now. Try again later.",
                ) from e
            except ActionNotFoundError as e:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=str(e),
                ) from e
            except AdapterError as e:
                detail = e.detail or e.message
                upstream_status = _upstream_status(e)
                if upstream_status is not None and upstream_status >= 500:
                    raise HTTPException(
                        status_code=status.HTTP_502_BAD_GATEWAY,
                        detail=detail,
                    ) from e
                raise HTTPException(
                    status_code=status.HTTP_424_FAILED_DEPENDENCY,
                    detail=detail,
                ) from e

        return wrapper

    return decorator


def _tool_result(
    *,
    body: ToolCall,
    content: str,
    successful: bool,
    message: Optional[str] = None,
) -> ToolCallResponse:
    """Wrap a tool result for the caller, echoing the call id it must be matched to."""
    return ToolCallResponse(
        call=ToolResult(
            id=uuid4(),
            data=ToolResultData(
                tool_call_id=body.data.id,
                content=content,
            ),
            status=Status(
                timestamp=datetime.now(timezone.utc),
                code="STATUS_CODE_OK" if successful else "STATUS_CODE_ERROR",
                message=message,
            ),
        )
    )


def _invalid_arguments(
    *,
    body: ToolCall,
    message: str,
    next_step: str,
) -> ToolCallResponse:
    """Refuse a malformed argument payload. Never repaired, never coerced to ``{}``."""
    return _agent_error_result(
        body=body,
        error=AgentError(
            code="invalid_arguments",
            message=message,
            retryable=False,
            next_step=next_step,
        ),
    )


def _agent_error_result(*, body: ToolCall, error: AgentError) -> ToolCallResponse:
    """An expected failure the model can act on, over HTTP 200.

    The runner hides a non-2xx body from the model, so an error that must reach the
    model rides a 200 with ``STATUS_CODE_ERROR`` and the envelope as the content.
    """
    return _tool_result(
        body=body,
        content=error.model_dump_json(exclude_none=True),
        successful=False,
        message=error.message,
    )


async def _deny_child_run(
    *,
    body: ToolCall,
    child: RunEnvelope,
) -> Optional[ToolCallResponse]:
    """A child run is rechecked as the parent's principal (`RUN_WORKFLOWS`). A refusal
    is a tool result the model can read, not an HTTP error."""

    try:
        await get_access_service().require(
            envelope=child, action=Permission.RUN_WORKFLOWS
        )
        return None
    except AccessDenied as denied:
        return _agent_error_result(
            body=body,
            error=access_denied_error(
                decision=denied.decision,
                principal_kind=child.authority.principal.kind,
                project_id=child.authority.project_id,
            ),
        )


def _admission_error_result(
    *,
    body: ToolCall,
    child: RunEnvelope,
    refusal: AdmissionDenied,
) -> ToolCallResponse:
    """A child run into an agent its principal may not run: a tool result the model
    can read (`access_denied`), not an HTTP error."""

    return _agent_error_result(
        body=body,
        error=access_denied_error(
            decision=refusal.decision,
            principal_kind=child.authority.principal.kind,
            project_id=child.authority.project_id,
        ),
    )


# The reserved tools that act on an agent the arguments name (by its variant), with the
# argument key that carries it, those that read an agent's drive by its artifact id, and
# those that act on a session's drive. The ids are
# "bound from the run" by the runner, but a direct caller of /tools/call sets them: each
# is checked against the item's policy before the handler runs.
_AGENT_TARGET_KEYS = {
    READ_CONFIG_CALL_REF: "target",
    COMMIT_REVISION_CALL_REF: "workflow_revision",
}
_SESSION_TARGET_ACTIONS = {
    CREATE_APP_CALL_REF: _Permission.RUN_SESSIONS,
}
# The reserved tools that read an agent's drive by its artifact id.
_AGENT_ARTIFACT_TARGETS = {LIST_STARTERS_CALL_REF}


def _arguments_dict(arguments: Any) -> Optional[dict]:
    if isinstance(arguments, dict):
        return dict(arguments)
    if isinstance(arguments, str):
        try:
            parsed = json.loads(arguments)
        except ValueError:
            return None
        return parsed if isinstance(parsed, dict) else None
    return None


async def _checked_reserved_arguments(
    request: Request,
    *,
    call_ref: str,
    arguments: Any,
    workflows_service: Any,
) -> Any:
    """The arguments the handler runs with, after the policy of the agent or session they
    name. A hidden agent's variant becomes an id that names nothing, so the handler
    answers exactly what it answers for an unknown variant. A hidden session answers the
    canonical not-found body: an unknown id creates its drive, a hidden one must not.
    Arguments the handler would refuse anyway (not an object, no id) pass unchanged."""

    if call_ref in _AGENT_TARGET_KEYS:
        parsed = _arguments_dict(arguments)
        key = _AGENT_TARGET_KEYS[call_ref]
        target = parsed.get(key) if parsed is not None else None
        raw = target.get("workflow_variant_id") if isinstance(target, dict) else None
        try:
            variant_id = UUID(str(raw)) if raw else None
        except ValueError:
            variant_id = None
        if variant_id is None or workflows_service is None:
            return arguments
        variant = await workflows_service.fetch_workflow_variant(
            project_id=UUID(str(request.state.project_id)),
            workflow_variant_ref=Reference(id=variant_id),
        )
        if variant is None or await allow_agent(
            request,
            action=_Permission.VIEW_WORKFLOWS,
            artifact_id=artifact_id_of(variant),
        ):
            return arguments
        parsed[key] = {**target, "workflow_variant_id": str(uuid4())}
        return parsed

    if call_ref in _AGENT_ARTIFACT_TARGETS:
        parsed = _arguments_dict(arguments)
        raw = parsed.get("artifact_id") if parsed is not None else None
        if not isinstance(raw, str) or not raw.strip():
            return arguments
        try:
            artifact_id = UUID(raw.strip())
        except ValueError:
            return arguments
        if await allow_agent(
            request, action=_Permission.VIEW_WORKFLOWS, artifact_id=artifact_id
        ):
            return arguments
        # A hidden agent answers what an agent with no drive answers: the bundle only.
        parsed.pop("artifact_id", None)
        return parsed

    if call_ref in _SESSION_TARGET_ACTIONS:
        parsed = _arguments_dict(arguments)
        session_id = parsed.get("session_id") if parsed is not None else None
        if not isinstance(session_id, str) or not session_id.strip():
            return arguments
        if not await allow_resource(
            request,
            action=_SESSION_TARGET_ACTIONS[call_ref],
            resource=session_resource(session_id.strip()),
        ):
            raise not_found_exception()
        return arguments

    return arguments


def _child_run_envelope(request: Request) -> Optional[RunEnvelope]:
    """The envelope of a run this request starts as a tool call: the parent's
    principal, authority and sender; origin `child`; the parent's run id."""

    parent = request_run_envelope(request)
    return child_envelope(parent=parent) if parent is not None else None


class CallerDisconnectWatch:
    """Whether the caller closed its request, for the session waits.

    Starlette's `Request.is_disconnected()` reads `receive` inside an already cancelled
    scope. Behind a `BaseHTTPMiddleware` (the auth middleware is one), that `receive`
    always yields first, so the check never sees the disconnect. One background task
    that awaits `receive` sees it as soon as the server reports it. The task starts on
    the first check, so a call that never waits starts none, and `close()` stops it
    when the call returns."""

    def __init__(self, request: Any) -> None:
        self._receive = getattr(request, "receive", None)
        self._gone = asyncio.Event()
        self._task: Optional[asyncio.Task] = None

    async def __call__(self) -> bool:
        if self._receive is None:
            return False
        if self._task is None:
            self._task = asyncio.create_task(self._listen())
            await asyncio.sleep(0)
        return self._gone.is_set()

    async def _listen(self) -> None:
        try:
            while True:
                message = await self._receive()
                if message.get("type") == "http.disconnect":
                    self._gone.set()
                    return
        except Exception:  # noqa: BLE001 - an unreadable transport reads as connected
            return

    def close(self) -> None:
        if self._task is not None and not self._task.done():
            self._task.cancel()


class ToolsRouter:
    def __init__(
        self,
        *,
        tools_service: ToolsService,
        run_admission: RunAdmission,
        workflows_service: Optional[WorkflowsService] = None,
        tracing_service: Optional[TracingService] = None,
        mounts_service: Optional[MountsService] = None,
        sessions_service: Optional[SessionsService] = None,
        gate_reader: Optional[GateReader] = None,
        session_writes: Optional[SessionWriteServices] = None,
    ):
        self.tools_service = tools_service
        # Admits each child run (the parent's principal and the child's agent).
        self.run_admission = run_admission
        # Used to execute a referenced-workflow (@ag.reference) agent tool server-side: a
        # ``workflow.{slug}[.{version}]`` call_ref routes here instead of the Composio adapter.
        # Optional so a deployment that wires only the tools service still serves gateway tools.
        self.workflows_service = workflows_service
        self.tracing_service = tracing_service
        # Drive-backed platform handlers (create_app, list_starters) write through it.
        self.mounts_service = mounts_service
        # The session read handlers (list_sessions, read_session, read_session_spans).
        self.sessions_service = sessions_service
        # Reads the session facts `resolve_gate` answers from.
        self.gate_reader = gate_reader
        # The session write handlers (start_session, send_session_message,
        # wait_for_sessions, cancel_session). The composition sets it once the session
        # starts service exists.
        self.session_writes = session_writes
        # `export_agent_package`. The composition sets it once the exporter exists.
        self.agent_template_exporter = None

        self.router = APIRouter()

        # --- Tool Catalog ---
        self.router.add_api_route(
            "/catalog/providers/",
            self.list_providers,
            methods=["GET"],
            operation_id="list_tool_providers",
            response_model=ToolCatalogProvidersResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/catalog/providers/{provider_key}",
            self.get_provider,
            methods=["GET"],
            operation_id="fetch_tool_provider",
            response_model=ToolCatalogProviderResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/catalog/providers/{provider_key}/integrations/",
            self.list_integrations,
            methods=["GET"],
            operation_id="list_tool_integrations",
            response_model=ToolCatalogIntegrationsResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/catalog/providers/{provider_key}/categories/",
            self.list_categories,
            methods=["GET"],
            operation_id="list_tool_categories",
            response_model=ToolCatalogCategoriesResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/catalog/providers/{provider_key}/integrations/{integration_key}",
            self.get_integration,
            methods=["GET"],
            operation_id="fetch_tool_integration",
            response_model=ToolCatalogIntegrationResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/catalog/providers/{provider_key}/integrations/{integration_key}/actions/",
            self.list_actions,
            methods=["GET"],
            operation_id="list_tool_actions",
            response_model=ToolCatalogActionsResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/catalog/providers/{provider_key}/integrations/{integration_key}/actions/{action_key}",
            self.get_action,
            methods=["GET"],
            operation_id="fetch_tool_action",
            response_model=ToolCatalogActionResponse,
            response_model_exclude_none=True,
        )

        # --- Tool Connections ---
        self.router.add_api_route(
            "/connections/query",
            self.query_connections,
            methods=["POST"],
            operation_id="query_tool_connections",
            response_model=ToolConnectionsResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/connections/",
            self.create_connection,
            methods=["POST"],
            operation_id="create_tool_connection",
            response_model=ToolConnectionResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/connections/callback",
            self.callback_connection,
            methods=["GET"],
            operation_id="callback_tool_connection",
            include_in_schema=False,
        )
        self.router.add_api_route(
            "/connections/{connection_id}",
            self.get_connection,
            methods=["GET"],
            operation_id="fetch_tool_connection",
            response_model=ToolConnectionResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/connections/{connection_id}",
            self.delete_connection,
            methods=["DELETE"],
            operation_id="delete_tool_connection",
            status_code=status.HTTP_204_NO_CONTENT,
        )
        self.router.add_api_route(
            "/connections/{connection_id}/refresh",
            self.refresh_connection,
            methods=["POST"],
            operation_id="refresh_tool_connection",
            response_model=ToolConnectionResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/connections/{connection_id}/revoke",
            self.revoke_connection,
            methods=["POST"],
            operation_id="revoke_tool_connection",
            response_model=ToolConnectionResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/connections/{connection_id}/make-default",
            self.make_default_connection,
            methods=["POST"],
            operation_id="make_default_tool_connection",
            response_model=ToolConnectionResponse,
            response_model_exclude_none=True,
        )

        # --- Tool operations ---
        self.router.add_api_route(
            "/resolve",
            self.resolve_tools,
            methods=["POST"],
            operation_id="resolve_tools",
            response_model=ToolResolveResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/discover",
            self.discover_capabilities,
            methods=["POST"],
            operation_id="discover_tool_capabilities",
            response_model=CapabilitiesResult,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/call",
            self.call_tool,
            methods=["POST"],
            operation_id="call_tool",
            response_model=ToolCallResponse,
            response_model_exclude_none=True,
        )

    # -----------------------------------------------------------------------
    # Tool Catalog
    # -----------------------------------------------------------------------

    @intercept_exceptions()
    @handle_adapter_exceptions()
    async def list_providers(
        self,
        request: Request,
        *,
        full_details: bool = Query(default=False),
    ) -> ToolCatalogProvidersResponse:
        has_permission = await check_action_access(
            project_id=request.state.project_id,
            user_uid=request.state.user_id,
            permission=Permission.VIEW_TOOLS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION

        cache_key = {
            "full_details": full_details,
        }
        cached = await get_cache(
            project_id=None,  # catalog is global; not per-project
            namespace="tools:catalog:providers",
            key=cache_key,
            model=ToolCatalogProvidersResponse,
        )
        if cached:
            return cached

        providers = await self.tools_service.list_providers()
        items = list(providers)

        response = ToolCatalogProvidersResponse(
            count=len(items),
            providers=items,
        )

        await set_cache(
            project_id=None,  # catalog is global; not per-project
            namespace="tools:catalog:providers",
            key=cache_key,
            value=response,
            ttl=5 * 60,  # 5 minutes
        )

        return response

    @intercept_exceptions()
    @handle_adapter_exceptions()
    async def get_provider(
        self,
        request: Request,
        provider_key: str,
        *,
        full_details: bool = Query(default=True),
    ) -> ToolCatalogProviderResponse:
        has_permission = await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_TOOLS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION

        cache_key = {
            "provider_key": provider_key,
            "full_details": full_details,
        }
        cached = await get_cache(
            project_id=None,  # catalog is global; not per-project
            namespace="tools:catalog:provider",
            key=cache_key,
            model=ToolCatalogProviderResponse,
        )
        if cached:
            return cached

        provider = await self.tools_service.get_provider(
            provider_key=provider_key,
        )
        if not provider:
            return JSONResponse(
                status_code=404,
                content={"detail": "Provider not found"},
            )

        response = ToolCatalogProviderResponse(
            count=1,
            provider=provider,
        )

        await set_cache(
            project_id=None,  # catalog is global; not per-project
            namespace="tools:catalog:provider",
            key=cache_key,
            value=response,
            ttl=5 * 60,  # 5 minutes
        )

        return response

    @intercept_exceptions()
    @handle_adapter_exceptions()
    async def list_integrations(
        self,
        request: Request,
        provider_key: str,
        *,
        search: Optional[str] = Query(default=None),
        sort_by: Optional[str] = Query(default=None),
        category: Optional[str] = Query(default=None),
        limit: Optional[int] = Query(default=None),
        cursor: Optional[str] = Query(default=None),
        full_details: bool = Query(default=False),
    ) -> ToolCatalogIntegrationsResponse:
        has_permission = await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_TOOLS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION

        cache_key = {
            "provider_key": provider_key,
            "search": search,
            "sort_by": sort_by,
            "category": category,
            "limit": limit,
            "cursor": cursor,
            "full_details": full_details,
        }
        cached = await get_cache(
            project_id=None,  # catalog is global; not per-project
            namespace="tools:catalog:integrations",
            key=cache_key,
            model=ToolCatalogIntegrationsResponse,
        )
        if cached:
            return cached

        page = await self.tools_service.list_integrations(
            provider_key=provider_key,
            search=search,
            sort_by=sort_by,
            category=category,
            limit=limit,
            cursor=cursor,
        )
        items = list(page.integrations)

        response = ToolCatalogIntegrationsResponse(
            count=len(items),
            total=page.total,
            cursor=page.next_cursor,
            integrations=items,
        )

        await set_cache(
            project_id=None,  # catalog is global; not per-project
            namespace="tools:catalog:integrations",
            key=cache_key,
            value=response,
            ttl=5 * 60,  # 5 minutes
        )

        return response

    @intercept_exceptions()
    @handle_adapter_exceptions()
    async def list_categories(
        self,
        request: Request,
        provider_key: str,
    ) -> ToolCatalogCategoriesResponse:
        has_permission = await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_TOOLS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION

        cache_key = {"provider_key": provider_key}
        cached = await get_cache(
            project_id=None,  # catalog is global; not per-project
            namespace="tools:catalog:categories",
            key=cache_key,
            model=ToolCatalogCategoriesResponse,
        )
        if cached:
            return cached

        categories = await self.tools_service.list_categories(
            provider_key=provider_key,
        )
        response = ToolCatalogCategoriesResponse(
            count=len(categories),
            categories=categories,
        )

        await set_cache(
            project_id=None,  # catalog is global; not per-project
            namespace="tools:catalog:categories",
            key=cache_key,
            value=response,
            ttl=30 * 60,  # 30 minutes — categories change rarely
        )

        return response

    @intercept_exceptions()
    @handle_adapter_exceptions()
    async def get_integration(
        self,
        request: Request,
        provider_key: str,
        integration_key: str,
        *,
        full_details: bool = Query(default=True),
    ) -> ToolCatalogIntegrationResponse:
        has_permission = await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_TOOLS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION

        cache_key = {
            "provider_key": provider_key,
            "integration_key": integration_key,
            "full_details": full_details,
        }
        cached = await get_cache(
            project_id=None,  # catalog is global; not per-project
            namespace="tools:catalog:integration",
            key=cache_key,
            model=ToolCatalogIntegrationResponse,
        )
        if cached:
            return cached

        integration = await self.tools_service.get_integration(
            provider_key=provider_key,
            integration_key=integration_key,
        )
        if not integration:
            return JSONResponse(
                status_code=404,
                content={"detail": "Integration not found"},
            )

        response = ToolCatalogIntegrationResponse(
            count=1,
            integration=integration,
        )

        await set_cache(
            project_id=None,  # catalog is global; not per-project
            namespace="tools:catalog:integration",
            key=cache_key,
            value=response,
            ttl=5 * 60,  # 5 minutes
        )

        return response

    @intercept_exceptions()
    @handle_adapter_exceptions()
    async def list_actions(
        self,
        request: Request,
        provider_key: str,
        integration_key: str,
        *,
        query: Optional[str] = Query(default=None),
        categories: Optional[List[str]] = Query(default=None),
        limit: Optional[int] = Query(default=None),
        cursor: Optional[str] = Query(default=None),
        full_details: bool = Query(default=False),
    ) -> ToolCatalogActionsResponse:
        has_permission = await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_TOOLS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION

        cache_key = {
            "provider_key": provider_key,
            "integration_key": integration_key,
            "query": query,
            "categories": categories,
            "limit": limit,
            "cursor": cursor,
            "full_details": full_details,
        }
        cached = await get_cache(
            project_id=None,  # catalog is global; not per-project
            namespace="tools:catalog:actions",
            key=cache_key,
            model=ToolCatalogActionsResponse,
        )
        if cached:
            return cached

        page = await self.tools_service.list_actions(
            provider_key=provider_key,
            integration_key=integration_key,
            query=query,
            categories=categories,
            limit=limit,
            cursor=cursor,
        )
        items = []

        for action in page.actions:
            if full_details:
                # Call route handler to benefit from cache reuse
                action_response = await self.get_action(
                    request=request,
                    provider_key=provider_key,
                    integration_key=integration_key,
                    action_key=action.key,
                    full_details=full_details,
                )
                if (
                    isinstance(action_response, ToolCatalogActionResponse)
                    and action_response.action
                ):
                    items.append(action_response.action)
                    continue

            items.append(action)

        response = ToolCatalogActionsResponse(
            count=len(items),
            total=page.total,
            cursor=page.next_cursor,
            actions=items,
        )

        await set_cache(
            project_id=None,  # catalog is global; not per-project
            namespace="tools:catalog:actions",
            key=cache_key,
            value=response,
            ttl=5 * 60,  # 5 minutes
        )

        return response

    @intercept_exceptions()
    @handle_adapter_exceptions()
    async def get_action(
        self,
        request: Request,
        provider_key: str,
        integration_key: str,
        action_key: str,
        *,
        full_details: bool = Query(default=True),
    ) -> ToolCatalogActionResponse:
        has_permission = await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_TOOLS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION

        cache_key = {
            "provider_key": provider_key,
            "integration_key": integration_key,
            "action_key": action_key,
            "full_details": full_details,
        }
        cached = await get_cache(
            project_id=None,  # catalog is global; not per-project
            namespace="tools:catalog:action",
            key=cache_key,
            model=ToolCatalogActionResponse,
        )
        if cached:
            return cached

        action = await self.tools_service.get_action(
            provider_key=provider_key,
            integration_key=integration_key,
            action_key=action_key,
        )
        if not action:
            return JSONResponse(
                status_code=404,
                content={"detail": "Action not found"},
            )

        response = ToolCatalogActionResponse(
            count=1,
            action=action,
        )

        await set_cache(
            project_id=None,  # catalog is global; not per-project
            namespace="tools:catalog:action",
            key=cache_key,
            value=response,
            ttl=5 * 60,  # 5 minutes
        )

        return response

    # -----------------------------------------------------------------------
    # Tool Connections
    # -----------------------------------------------------------------------

    @intercept_exceptions()
    async def query_connections(
        self,
        request: Request,
        *,
        provider_key: Optional[str] = Query(default=None),
        integration_key: Optional[str] = Query(default=None),
        scope: ConnectionScope = Query(default="project"),
    ) -> ToolConnectionsResponse:
        """Query connections with optional filtering. `scope=user`: the caller's own
        connections in the request's organization."""
        if scope == "user":
            organization_id, user_id = require_person(request)
            connections = await self.tools_service.query_personal_connections(
                organization_id=organization_id,
                user_id=user_id,
                provider_key=provider_key,
                integration_key=integration_key,
            )
            return ToolConnectionsResponse(
                count=len(connections), connections=connections
            )

        has_permission = await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_TOOLS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION

        connections = await self.tools_service.query_connections(
            project_id=UUID(request.state.project_id),
            provider_key=provider_key,
            integration_key=integration_key,
        )
        return ToolConnectionsResponse(
            count=len(connections),
            connections=connections,
        )

    @intercept_exceptions()
    @handle_adapter_exceptions()
    async def create_connection(
        self,
        request: Request,
        *,
        body: ToolConnectionCreateRequest,
        scope: ConnectionScope = Query(default="project"),
    ) -> ToolConnectionResponse:
        """Create a new tool connection. `scope=user`: the caller's own connection, in
        the request's organization. A person's first connection for an integration
        becomes their default."""
        owner: Optional[SecretOwner] = None
        if scope == "user":
            organization_id, user_id = require_person(request)
            owner = SecretOwner.for_user(
                organization_id=organization_id, user_id=user_id
            )
        else:
            has_permission = await check_action_access(
                user_uid=request.state.user_id,
                project_id=request.state.project_id,
                permission=Permission.EDIT_TOOLS,
            )
            if not has_permission:
                raise FORBIDDEN_EXCEPTION

        slug = body.connection.slug
        if "." in slug or "__" in slug:
            return JSONResponse(
                status_code=422,
                content={
                    "detail": (
                        "Connection slug must not contain dots or "
                        "consecutive underscores. "
                        "Use single hyphens or underscores as separators."
                    )
                },
            )

        try:
            connection = await self.tools_service.create_connection(
                project_id=UUID(request.state.project_id),
                user_id=UUID(request.state.user_id),
                #
                connection_create=body.connection,
                owner=owner,
            )
        except ConnectionAdapterError as e:
            # Composio has no managed ("use_composio_managed_auth") auth config for
            # this toolkit in this environment — it only offers use_custom_auth.
            # Surface an actionable 422 instead of letting this fall through to
            # @intercept_exceptions' bare 500.
            if e.operation == "initiate_connection.create_auth_config":
                raise HTTPException(
                    status_code=422,
                    detail=(
                        f"The '{body.connection.integration_key}' integration has no "
                        "managed OAuth configuration available in this environment. "
                        "It requires custom OAuth credentials (use_custom_auth) to "
                        "be configured for this provider before it can be connected."
                    ),
                ) from e
            raise HTTPException(
                status_code=422,
                detail=e.detail or e.message,
            ) from e

        return ToolConnectionResponse(
            count=1,
            connection=connection,
        )

    @intercept_exceptions()
    async def get_connection(
        self,
        request: Request,
        connection_id: UUID,
    ) -> ToolConnectionResponse:
        """Get a connection by ID: the caller's own, or one of the project's."""
        owner, connection = await self._connection_owner(
            request, connection_id, permission=Permission.VIEW_TOOLS
        )

        if connection is None:
            connection = await self.tools_service.get_connection(
                project_id=UUID(request.state.project_id),
                connection_id=connection_id,
            )
        if not connection:
            return JSONResponse(
                status_code=404,
                content={"detail": "Connection not found"},
            )

        return ToolConnectionResponse(
            count=1,
            connection=connection,
        )

    @intercept_exceptions()
    @handle_adapter_exceptions()
    async def delete_connection(
        self,
        request: Request,
        connection_id: UUID,
    ) -> None:
        """Delete a connection by ID: the caller's own, or one of the project's."""
        owner, _ = await self._connection_owner(
            request, connection_id, permission=Permission.EDIT_TOOLS
        )

        await self.tools_service.delete_connection(
            project_id=UUID(request.state.project_id),
            connection_id=connection_id,
            owner=owner,
        )

    @intercept_exceptions()
    @handle_adapter_exceptions()
    async def refresh_connection(
        self,
        request: Request,
        connection_id: UUID,
        *,
        force: bool = Query(default=False),
    ) -> ToolConnectionResponse:
        """Refresh a connection's credentials."""
        owner, _ = await self._connection_owner(
            request, connection_id, permission=Permission.EDIT_TOOLS
        )

        connection = await self.tools_service.refresh_connection(
            project_id=UUID(request.state.project_id),
            connection_id=connection_id,
            force=force,
            owner=owner,
        )

        return ToolConnectionResponse(
            count=1,
            connection=connection,
        )

    @intercept_exceptions()
    async def revoke_connection(
        self,
        request: Request,
        connection_id: UUID,
    ) -> ToolConnectionResponse:
        """Mark a connection invalid locally (does not revoke at the provider)."""
        owner, _ = await self._connection_owner(
            request, connection_id, permission=Permission.EDIT_TOOLS
        )

        connection = await self.tools_service.revoke_connection(
            project_id=UUID(request.state.project_id),
            connection_id=connection_id,
            owner=owner,
        )

        return ToolConnectionResponse(
            count=1,
            connection=connection,
        )

    @intercept_exceptions()
    async def make_default_connection(
        self,
        request: Request,
        connection_id: UUID,
    ) -> ToolConnectionResponse:
        """Make one of the caller's own connections their default for its integration.
        Only a person has a default."""
        organization_id, user_id = require_person(request)
        connection = await self.tools_service.make_default(
            organization_id=organization_id,
            user_id=user_id,
            connection_id=connection_id,
        )
        if connection is None:
            raise HTTPException(
                status_code=404,
                detail={"code": "not_found", "message": "Connection not found."},
            )
        return ToolConnectionResponse(count=1, connection=connection)

    async def _connection_owner(
        self, request: Request, connection_id: UUID, *, permission: Permission
    ) -> Tuple[Optional[SecretOwner], Optional[ToolConnection]]:
        """Who a by-id route acts for, and the caller's own row when it is one. An id
        names one row: the caller's own row (a signed-in person; with the switch off that
        answers 403 `personal_accounts_disabled`), or else a row of the request's project
        with today's permission (owner None). A row of neither answers 404 in the route."""
        person = signed_in_person(request)
        if person is not None:
            owner = SecretOwner.for_user(organization_id=person[0], user_id=person[1])
            connection = await self.tools_service.get_connection(
                project_id=None, connection_id=connection_id, owner=owner
            )
            if connection is not None:
                require_person(request)
                return owner, connection

        has_permission = await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=permission,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION
        return None, None

    async def callback_connection(
        self,
        request: Request,
        *,
        connected_account_id: Optional[str] = Query(default=None),
        status: Optional[str] = Query(default=None),
        error_message: Optional[str] = Query(default=None),
        state: Optional[str] = Query(default=None),
    ) -> HTMLResponse:
        """Handle OAuth callback from Composio."""
        # Decode the HMAC-signed state up front to recover BOTH the project scope and the
        # connection identity. The identity tags every card (success or failure) so the
        # opener can tell WHICH connect flow finished — the playground can have several
        # live at once (see ConnectToolWidget), and an untagged completion would settle
        # all of them.
        state_payload = (
            decode_oauth_state(state, secret_key=env.agenta.crypt_key)
            if state
            else None
        )
        if not state:
            log.warning("OAuth callback received without state token")
        elif state_payload is None:
            log.warning("OAuth callback: invalid or expired state token")
        state_slug = state_payload.get("slug") if state_payload else None
        state_integration = state_payload.get("integration") if state_payload else None

        if error_message or status == "failed":
            log.error("OAuth callback failed: status=%s", status)
            return HTMLResponse(
                status_code=400,
                content=_oauth_card(
                    success=False,
                    error=error_message or "Authorization failed. Please try again.",
                    slug=state_slug,
                    integration_key=state_integration,
                ),
            )

        if not connected_account_id:
            return HTMLResponse(
                status_code=400,
                content=_oauth_card(
                    success=False,
                    error="Missing connection identifier. Please try again.",
                    slug=state_slug,
                    integration_key=state_integration,
                ),
            )

        # Activation is project-scoped, so a missing/invalid state is fatal — we never
        # activate without a resolved project_id.
        project_id: Optional[UUID] = None
        if state_payload is not None:
            try:
                project_id = UUID(state_payload["project_id"])
            except (KeyError, ValueError):
                log.warning("OAuth callback state missing or invalid project_id")

        if project_id is None:
            return HTMLResponse(
                status_code=400,
                content=_oauth_card(
                    success=False,
                    error="Connection could not be activated. Please try again.",
                    slug=state_slug,
                    integration_key=state_integration,
                ),
            )

        # Activate the connection — this is the critical path.
        conn = None
        try:
            if state_payload.get("owner") == "user":
                # A person's own connection: the signed state names the person and their
                # organization; never a project row. Nothing activates while the
                # deployment switch is off.
                if not personal_accounts_enabled():
                    return HTMLResponse(
                        status_code=403,
                        content=_oauth_card(
                            success=False,
                            error="Personal accounts are not available here.",
                            slug=state_slug,
                            integration_key=state_integration,
                        ),
                    )
                conn = await self.tools_service.activate_personal_connection(
                    organization_id=UUID(state_payload["organization_id"]),
                    user_id=UUID(state_payload["user_id"]),
                    provider_connection_id=connected_account_id,
                )
            else:
                conn = await self.tools_service.activate_connection_by_provider_connection_id(
                    provider_connection_id=connected_account_id,
                    project_id=project_id,
                )
            if not conn:
                log.error("OAuth callback: connection not found for provider ID")
                return HTMLResponse(
                    status_code=400,
                    content=_oauth_card(
                        success=False,
                        error="Connection could not be activated. Please try again.",
                        slug=state_slug,
                        integration_key=state_integration,
                    ),
                )
            if conn.needs_reconnect:
                return HTMLResponse(
                    status_code=400,
                    content=_oauth_card(
                        success=False,
                        error="This app must be connected again. Open the integration and choose Reconnect.",
                        slug=state_slug,
                        integration_key=state_integration,
                    ),
                )
        except Exception:
            log.error("OAuth callback: failed to activate connection", exc_info=True)
            return HTMLResponse(
                status_code=500,
                content=_oauth_card(
                    success=False,
                    error="An internal error occurred. Please try again.",
                    slug=state_slug,
                    integration_key=state_integration,
                ),
            )

        # Fetch integration metadata for the success card (best-effort decoration).
        # Shares the catalog cache keyed identically to get_integration() below so a
        # burst of OAuth callbacks doesn't re-fetch Composio live on every redirect.
        integration_label = conn.integration_key.replace("_", " ").title()
        integration_logo = None
        integration_url = None
        try:
            integration_cache_key = {
                "provider_key": conn.provider_key.value,
                "integration_key": conn.integration_key,
                "full_details": True,
            }
            cached_integration = await get_cache(
                project_id=None,  # catalog is global; not per-project
                namespace="tools:catalog:integration",
                key=integration_cache_key,
                model=ToolCatalogIntegrationResponse,
            )
            if cached_integration:
                integration = cached_integration.integration
            else:
                integration = await self.tools_service.get_integration(
                    provider_key=conn.provider_key.value,
                    integration_key=conn.integration_key,
                )
                if integration:
                    await set_cache(
                        project_id=None,  # catalog is global; not per-project
                        namespace="tools:catalog:integration",
                        key=integration_cache_key,
                        value=ToolCatalogIntegrationResponse(
                            count=1,
                            integration=integration,
                        ),
                        ttl=5 * 60,  # 5 minutes
                    )
            if integration:
                integration_logo = integration.logo
                integration_url = integration.url
        except Exception:
            log.warning(
                "OAuth callback: could not fetch integration metadata",
                exc_info=True,
            )

        return HTMLResponse(
            status_code=200,
            content=_oauth_card(
                success=True,
                integration_label=integration_label,
                integration_logo=integration_logo,
                integration_url=integration_url,
                agenta_url=env.agenta.web_url,
                slug=conn.slug,
                integration_key=conn.integration_key,
            ),
        )

    # -----------------------------------------------------------------------
    # Tool Calls
    # -----------------------------------------------------------------------

    @intercept_exceptions()
    @handle_adapter_exceptions()
    async def resolve_tools(
        self,
        request: Request,
        *,
        body: ToolResolveRequest,
    ) -> ToolResolveResponse:
        """Resolve an agent's tool references into model-ready specs.

        Validates Composio connections up front and enriches each action from the
        catalog, so a running agent (e.g. Pi) gets ``customTools`` whose ``execute``
        routes back through ``POST /tools/call`` — provider keys stay server-side.
        """
        has_permission = await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_TOOLS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION

        try:
            resolution = await self.tools_service.resolve_tools(
                project_id=UUID(request.state.project_id),
                tools=body.tools,
                omit_unavailable=body.omit_unavailable,
            )
        except ConnectionNotFoundError as e:
            raise HTTPException(status_code=404, detail=e.message) from e
        except ConnectionInactiveError as e:
            raise HTTPException(status_code=400, detail=e.message) from e
        except ConnectionInvalidError as e:
            raise HTTPException(status_code=400, detail=e.message) from e
        except ToolSlugInvalidError as e:
            raise HTTPException(status_code=400, detail=e.message) from e

        return ToolResolveResponse(
            # ``count`` keeps its original meaning: the model-ready tools resolved.
            # A connection group is one policy input, not a tool the model can call.
            count=len(resolution.builtins) + len(resolution.custom),
            builtins=resolution.builtins,
            custom=resolution.custom,
            gateway_connections=resolution.gateway_connections,
            unavailable_connections=resolution.unavailable_connections,
        )

    @intercept_exceptions()
    @handle_adapter_exceptions()
    async def discover_capabilities(
        self,
        request: Request,
        *,
        body: CapabilitiesQuery,
    ) -> CapabilitiesResult:
        """Discover the tools that fit a set of use cases, translated to Agenta terms.

        Wraps the provider's semantic search and reports each integration's connection
        state for the calling project. Read-only; project scope comes from caller auth.
        See ``docs/design/agent-workflows/projects/tool-discovery/design.md``.
        """
        has_permission = await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.VIEW_TOOLS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION

        try:
            return await self.tools_service.discover_capabilities(
                project_id=UUID(request.state.project_id),
                use_cases=body.use_cases,
                provider_key=body.provider,
                limit_alternatives=body.limit_alternatives,
            )
        except DiscoveryUnsupportedError as e:
            raise HTTPException(status_code=422, detail=e.message) from e

    @intercept_exceptions()
    @handle_adapter_exceptions()
    async def call_tool(
        self,
        request: Request,
        *,
        body: ToolCall,
    ) -> ToolCallResponse:
        """Call a tool action with a connection."""
        has_permission = await check_action_access(
            user_uid=request.state.user_id,
            project_id=request.state.project_id,
            permission=Permission.RUN_TOOLS,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION

        # Route by the call_ref prefix: a referenced-workflow (@ag.reference) tool carries a
        # ``workflow.{slug}[.{version}]`` call_ref and runs a workflow revision server-side; a
        # Composio gateway tool carries the 5-segment ``tools.*`` slug and runs via the adapter.
        call_ref = body.data.function.name.replace("__", ".")
        if is_reserved_agenta_call_ref(call_ref):
            return await self._call_reserved_agenta_tool(
                request=request,
                body=body,
                call_ref=call_ref,
            )
        if call_ref.startswith(_WORKFLOW_CALL_REF_PREFIX):
            return await self._call_workflow_tool(request=request, body=body)
        # The two runtime gateway tools route on a stable name and read their identity
        # from the private context, so they are matched before the five-segment parse.
        if call_ref == _GATEWAY_SEARCH_CALL_REF:
            return await self._call_gateway_search(request=request, body=body)
        if call_ref == _GATEWAY_RUN_CALL_REF:
            return await self._call_gateway_run(request=request, body=body)
        # Parse tool slug — accept both dot and double-underscore formats.
        # Double-underscore is used for LLM function names where dots are forbidden.
        slug_parts = body.data.function.name.replace("__", ".").split(".")

        if len(slug_parts) != 5 or slug_parts[0] != "tools":
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Invalid tool slug format: {body.data.function.name}. "
                    "Expected: tools.{provider}.{integration}.{action}.{connection}"
                ),
            )

        # Validate each segment against safe allowlist to prevent injection.
        for segment in slug_parts[1:]:
            if not _SLUG_SEGMENT_RE.fullmatch(segment):
                raise HTTPException(
                    status_code=400,
                    detail=f"Invalid characters in tool slug segment: {segment!r}",
                )

        provider_key = slug_parts[1]
        integration_key = slug_parts[2]
        action_key = slug_parts[3]
        connection_slug = slug_parts[4]

        try:
            connection = await self.tools_service.resolve_connection_by_slug(
                project_id=UUID(request.state.project_id),
                provider_key=provider_key,
                integration_key=integration_key,
                connection_slug=connection_slug,
            )
        except ConnectionNotFoundError as e:
            raise HTTPException(status_code=404, detail=e.message) from e
        except ConnectionInactiveError as e:
            raise HTTPException(status_code=400, detail=e.message) from e
        except ConnectionInvalidError as e:
            raise HTTPException(status_code=400, detail=e.message) from e

        # Use stored project_id as Composio user_id (matches entity used at initiation)
        user_id = (
            connection.data.get("project_id")
            if isinstance(connection.data, dict)
            else None
        )

        # Parse arguments — OpenAI returns them as a JSON string; normalise to dict.
        arguments = body.data.function.arguments
        if isinstance(arguments, str):
            try:
                arguments = json.loads(arguments)
            except json.JSONDecodeError as e:
                log.warning("Failed to parse tool arguments as JSON: %s", e)
                arguments = {}
        elif not isinstance(arguments, dict):
            arguments = {}

        # Execute the tool via the adapter.
        # Upstream 401 AdapterError (e.g. bad API key) → @handle_adapter_exceptions → 424.
        # Other adapter errors are treated as internal failures; unsuccessful tool
        # execution responses remain business-level errors → 200.
        # The legacy reference carries no version, so it reads and runs on the mutable
        # alias, as it always has. Only the gateway route pins a run to one version.
        execution_result = await self.tools_service.execute_tool(
            provider_key=provider_key,
            integration_key=integration_key,
            action_key=action_key,
            toolkit_version="latest",
            scope=ProviderScope.for_connection(
                organization_id=await organization_of(
                    project_id=UUID(request.state.project_id)
                ),
                data=connection.data,
            ),
            provider_connection_id=connection.provider_connection_id,
            user_id=user_id,
            arguments=arguments,
        )

        result = ToolResult(
            id=uuid4(),
            data=ToolResultData(
                tool_call_id=body.data.id,
                content=json.dumps(execution_result.model_dump()),
            ),
            status=Status(
                timestamp=datetime.now(timezone.utc),
                code="STATUS_CODE_OK"
                if execution_result.successful
                else "STATUS_CODE_ERROR",
                message=execution_result.error,
            ),
        )

        return ToolCallResponse(call=result)

    async def _call_reserved_agenta_tool(
        self,
        *,
        request: Request,
        body: ToolCall,
        call_ref: str,
    ) -> ToolCallResponse:
        # Some handlers demand an extra permission for specific argument shapes (e.g. a
        # test_run delta needs EDIT_WORKFLOWS); the policy lives on the handler registration.
        elevated_permission = required_elevated_permission(
            call_ref=call_ref,
            arguments=body.data.function.arguments,
        )
        if elevated_permission is not None:
            has_permission = await check_action_access(
                user_uid=request.state.user_id,
                project_id=request.state.project_id,
                permission=elevated_permission,
            )
            if not has_permission:
                raise FORBIDDEN_EXCEPTION

        envelope = _child_run_envelope(request)
        if envelope is not None and required_envelope(call_ref=call_ref):
            denied = await _deny_child_run(body=body, child=envelope)
            if denied is not None:
                return denied
        arguments = await _checked_reserved_arguments(
            request,
            call_ref=call_ref,
            arguments=body.data.function.arguments,
            workflows_service=self.workflows_service,
        )
        caller_watch = CallerDisconnectWatch(request)
        try:
            response = await dispatch_platform_tool_handler(
                call_ref=call_ref,
                arguments=arguments,
                headers=request.headers,
                project_id=UUID(request.state.project_id),
                user_id=UUID(request.state.user_id),
                workflows_service=self.workflows_service,
                tracing_service=self.tracing_service,
                mounts_service=self.mounts_service,
                envelope=envelope,
                run_deadline_at=run_deadline_at_of_request(request),
                run_admission=self.run_admission,
                agent_owner_user_id=(
                    agent_owner_for_request(request)
                    if required_agent_owner(call_ref=call_ref)
                    else None
                ),
                organization_id=_organization_id(request),
                agent_read_scope=(
                    await agent_read_scope_for_request(request)
                    if required_agent_read_scope(call_ref=call_ref)
                    else None
                ),
                # The calling run of a session op comes from the credential only.
                access=get_request_access(),
                sessions_service=self.sessions_service,
                gate_reader=self.gate_reader,
                session_writes=self.session_writes,
                # A wait ends when the runner closes the request, so an abandoned wait
                # never consumes a child update that it cannot return.
                is_disconnected=caller_watch,
                agent_template_exporter=self.agent_template_exporter,
            )
        except AdmissionDenied as refusal:
            return _admission_error_result(body=body, child=envelope, refusal=refusal)
        except WorkflowSandboxRefused as e:
            raise HTTPException(status_code=403, detail=e.message) from e
        except PlatformToolHandlerError as e:
            raise HTTPException(status_code=e.status_code, detail=e.message) from e
        finally:
            caller_watch.close()

        # The boundary reads only the generic result now. It used to reach into a
        # `TestRunResponse` by field name, so registering any second handler meant teaching
        # this branch a new response type.
        #
        # `STATUS_CODE_ERROR` here ALWAYS means `content` is the canonical `AgentError`
        # envelope. The runner keys on the status code alone (a mirrored message can stop
        # being mirrored), so an error status that carried anything else would be parsed as
        # an envelope and read as a success.
        # The side effects of a commit travel WITH the commit. They used to live in the
        # deleted agent route, so moving the write without them would have left the warm
        # session holding a stale configuration and the playground showing an old revision
        # until something else invalidated it. The handler says whether it wrote; this
        # reuses the emitter already here rather than growing a second one.
        if response.committed_revision or response.committed_other_agent_revision:
            await invalidate_cache(project_id=request.state.project_id)
        if response.committed_revision:
            await _emit_committed_revision_data_event_from_outputs(
                request=request,
                outputs=response.committed_revision,
            )

        content = response.content
        result = ToolResult(
            id=uuid4(),
            data=ToolResultData(
                tool_call_id=body.data.id,
                content=(
                    content.model_dump_json(exclude_none=True)
                    if isinstance(content, BaseModel)
                    # Text goes to the model as it is: the marked form of a session
                    # read is text, not a JSON string.
                    else content
                    if isinstance(content, str)
                    else json.dumps(content)
                ),
            ),
            status=Status(
                timestamp=datetime.now(timezone.utc),
                code="STATUS_CODE_OK" if response.ok else "STATUS_CODE_ERROR",
                message=response.message,
            ),
        )

        return ToolCallResponse(call=result)

    async def _call_gateway_search(
        self,
        *,
        request: Request,
        body: ToolCall,
    ) -> ToolCallResponse:
        """``gateway.search`` — find integration tools for a task description.

        The provider comes from the trusted context; the query and the optional
        integration come from the model. Agent permission is deliberately absent: the
        configured set lives in the runner's private policy, so the runner filters what
        this returns and rejects an integration the agent never configured.
        """
        context = body.context
        if context is None or not context.provider or not context.toolkit_versions:
            raise HTTPException(
                status_code=400,
                detail=(
                    "gateway.search requires a context carrying a provider and a "
                    "toolkit version for each configured integration."
                ),
            )

        arguments = body.data.function.arguments
        if not isinstance(arguments, dict):
            return _invalid_arguments(
                body=body,
                message="Tool arguments must be a JSON object.",
                next_step="Send an object with a non-empty `query`.",
            )

        query = arguments.get("query")
        if not isinstance(query, str) or not query.strip():
            return _invalid_arguments(
                body=body,
                message="`query` must be a non-empty description of the task.",
                next_step="Search again with a concrete task description.",
            )

        integration = arguments.get("integration")
        if integration is not None and (
            not isinstance(integration, str) or not integration.strip()
        ):
            return _invalid_arguments(
                body=body,
                message="`integration` must be the name of one integration.",
                next_step="Search again without `integration`, or name one.",
            )

        try:
            results = await self.tools_service.search_gateway_tools(
                project_id=UUID(request.state.project_id),
                provider_key=context.provider,
                query=query.strip(),
                toolkit_versions=context.toolkit_versions,
                integration_key=integration.strip() if integration else None,
            )
        except AdapterError:
            return _agent_error_result(
                body=body,
                error=AgentError(
                    code="tool_search_unavailable",
                    message="Tool search is temporarily unavailable.",
                    retryable=True,
                    next_step="Retry the search once.",
                ),
            )

        return _tool_result(
            body=body,
            content=GatewaySearchResults(results=results).model_dump_json(),
            successful=True,
        )

    async def _call_gateway_run(
        self,
        *,
        request: Request,
        body: ToolCall,
    ) -> ToolCallResponse:
        """``gateway.run`` — run one integration tool through its selected connection.

        Every routing value is read from the trusted context, never from the model's
        arguments, and the arguments are forwarded exactly as they arrive. The caller
        has already applied the agent's policy; this route checks identity and access.
        """
        context = body.context
        # A "user" entry names no connection: the run's own claim names the account.
        if context is None or not (
            context.provider
            and context.integration
            and (context.connection or context.account_source == "user")
            and context.tool
            and context.toolkit_version
        ):
            raise HTTPException(
                status_code=400,
                detail=(
                    "gateway.run requires a context carrying a provider, an "
                    "integration, a connection, a tool, and a toolkit version."
                ),
            )

        arguments = body.data.function.arguments
        if not isinstance(arguments, dict):
            # An empty argument set is a different call, and one that can still succeed
            # against the provider with the wrong effect.
            return _invalid_arguments(
                body=body,
                message="`arguments` must be a JSON object.",
                next_step="Send `arguments` as an object matching the tool's input schema.",
            )

        try:
            execution_result = await self.tools_service.run_gateway_tool(
                project_id=UUID(request.state.project_id),
                provider_key=context.provider,
                integration_key=context.integration,
                connection_slug=context.connection,
                tool_key=context.tool,
                toolkit_version=context.toolkit_version,
                arguments=arguments,
                account_source=context.account_source,
            )
        except ToolKeyNotFoundError as e:
            return _agent_error_result(
                body=body,
                error=AgentError(
                    code="tool_not_found",
                    message=f"{e.tool_key} is not a tool of {e.integration_key}.",
                    retryable=False,
                    next_step="Call the tool by a key that search returned.",
                    # From the whole integration catalog, so a key here may be one the
                    # agent denied. The caller holds the policy and sanitizes the list.
                    details={"suggestions": e.suggestions} if e.suggestions else None,
                ),
            )
        except ToolNotInIntegrationError as e:
            return _agent_error_result(
                body=body,
                error=AgentError(
                    code="tool_not_in_integration",
                    message=(
                        f"{e.tool_key} is not a tool of {e.integration_key}. It names "
                        "a different integration."
                    ),
                    retryable=False,
                    next_step="Search again and run the tool from the integration search returned.",
                ),
            )
        except (
            ConnectionNotFoundError,
            ConnectionInactiveError,
            ConnectionInvalidError,
        ) as e:
            # The domain messages name the connection — its slug, or its id — and a
            # connection is private routing the model never sees anywhere else: it is
            # chosen from the agent's own configuration and `run_tool` takes no
            # connection argument. So the detail is logged and the model is told only
            # that the integration is unavailable. It could not act on the identifier
            # in any case; reconnecting is the person's job, and `next_step` says so.
            log.warning(
                "[gateway.run] connection unavailable",
                integration=context.integration,
                tool=context.tool,
                reason=e.message,
            )
            return _agent_error_result(
                body=body,
                error=AgentError(
                    code="connection_unavailable",
                    message=(
                        "The configured connection for this integration is unavailable."
                    ),
                    retryable=False,
                    next_step=(
                        "Ask the user to reconnect this integration in Agenta, then "
                        "try again."
                    ),
                ),
            )
        except AdapterError as e:
            # Not a 424: the runner hides a non-2xx body from the model, and this
            # detail is exactly what the model needs to correct a rejected request.
            detail = e.detail or e.message
            retryable = _is_retryable_upstream(e)
            return _agent_error_result(
                body=body,
                error=AgentError(
                    code="tool_execution_failed",
                    message=f"The provider could not run the tool: {detail}",
                    retryable=retryable,
                    next_step=(
                        "Retry the call once."
                        if retryable
                        else "Correct the arguments against the tool's schema, then try again."
                    ),
                ),
            )
        except ToolSlugInvalidError as e:
            raise HTTPException(status_code=400, detail=e.message) from e

        # The provider's own failure passes through with its detail intact, which is
        # what lets the model correct a rejected but well-formed request.
        return _tool_result(
            body=body,
            content=json.dumps(execution_result.model_dump()),
            successful=execution_result.successful,
            message=execution_result.error,
        )

    @staticmethod
    def _validate_slug_segments(*, segments: List[str]) -> None:
        """Reject any call_ref segment with characters outside the safe slug allowlist."""
        for segment in segments:
            if not _SLUG_SEGMENT_RE.fullmatch(segment):
                raise HTTPException(
                    status_code=400,
                    detail=f"Invalid characters in workflow tool segment: {segment!r}",
                )

    async def _call_workflow_tool(
        self,
        *,
        request: Request,
        body: ToolCall,
    ) -> ToolCallResponse:
        """Execute a workflow referenced as an agent tool (``type:"reference"``) server-side.

        The model's call routes here via a ``workflow.{axis}.*`` call_ref. We parse the targeting
        axis, invoke the selected workflow revision with the model's arguments as ``inputs``, and
        return its outputs as the tool result. Connections/secrets the workflow needs stay
        server-side (auth is minted from the caller's project + user), the same safety shape a
        gateway tool has.

        Grammar (after the ``workflow.`` prefix):

        - ``variant.{slug}`` / ``variant.{slug}.{version}`` — the workflow's latest revision by
          slug, or a pinned revision. Mapped to the ``workflow`` reference family.
        - ``environment.{environment}.{slug}`` — whatever revision is deployed in ``environment``
          for the workflow ``slug``. Mapped to the ``environment`` + ``workflow`` families (the
          environment selects the revision via the derived ``{slug}.revision`` key)."""
        if self.workflows_service is None:
            raise HTTPException(
                status_code=501,
                detail="Workflow tools are not enabled on this deployment.",
            )

        invalid_call_ref = HTTPException(
            status_code=400,
            detail=(
                f"Invalid workflow tool call_ref: {body.data.function.name}. "
                "Expected: workflow.variant.{slug}[.{version}] or "
                "workflow.environment.{environment}.{slug}"
            ),
        )

        remainder = body.data.function.name.replace("__", ".")[
            len(_WORKFLOW_CALL_REF_PREFIX) :
        ]
        parts = remainder.split(".")
        axis = parts[0] if parts else ""
        operands = parts[1:]

        if axis == "variant":
            # ``variant.{slug}`` (latest) or ``variant.{slug}.{version}`` (pinned).
            if len(operands) not in (1, 2):
                raise invalid_call_ref
            slug = operands[0]
            version = operands[1] if len(operands) == 2 else None
            segments = [slug] + ([version] if version else [])
            self._validate_slug_segments(segments=segments)
            references = {"workflow": Reference(slug=slug, version=version)}
        elif axis == "environment":
            # ``environment.{environment}.{slug}`` — the environment pins the revision; the
            # workflow ref supplies the ``{slug}.revision`` selector key the env lookup needs.
            if len(operands) != 2:
                raise invalid_call_ref
            environment, slug = operands
            self._validate_slug_segments(segments=[environment, slug])
            references = {
                "environment": Reference(slug=environment),
                "workflow": Reference(slug=slug),
            }
        else:
            raise invalid_call_ref

        # Normalise arguments — the LLM may send them as a JSON string.
        arguments = body.data.function.arguments
        if isinstance(arguments, str):
            try:
                arguments = json.loads(arguments)
            except json.JSONDecodeError as e:
                log.warning("Failed to parse workflow tool arguments as JSON: %s", e)
                arguments = {}
        elif not isinstance(arguments, dict):
            arguments = {}

        invoke_request = WorkflowServiceRequest(
            references=references,
            data=WorkflowServiceRequestData(inputs=arguments),
        )

        # The child runs as its parent: same principal and authority, and it names the
        # parent run.
        child = _child_run_envelope(request)
        if child is None:
            raise HTTPException(status_code=401, detail="Unauthorized")
        denied = await _deny_child_run(body=body, child=child)
        if denied is not None:
            return denied
        project_id = UUID(request.state.project_id)
        try:
            # Resolves the child's target once and leaves it on the request, so the
            # invoke runs what was checked.
            agent_artifact_id = await self.run_admission.admit_request(
                envelope=child,
                session_id=None,
                project_id=project_id,
                request=invoke_request,
                boundary=CHILD_RUN_BOUNDARY,
            )
        except AdmissionDenied as refusal:
            return _admission_error_result(body=body, child=child, refusal=refusal)

        limit_s = REFERENCE_TOOL_TIMEOUT_MS / 1000
        try:
            # httpx applies `timeout` to each phase (connect, write, each read), so a slow
            # child that sends bytes now and then could run past it. The outer limit caps the
            # whole call, so this answer reaches the runner before its own fetch gives up.
            async with asyncio.timeout(limit_s):
                response = await self.workflows_service.invoke_workflow(
                    project_id=project_id,
                    user_id=UUID(request.state.user_id),
                    request=invoke_request,
                    envelope=child,
                    timeout=limit_s,
                    admitted_agent_id=agent_artifact_id,
                    # The child run ends with the run that called this tool, at the
                    # latest.
                    run_deadline_at=run_deadline_at_of_request(request),
                )
        except WorkflowDetachedStartNeverSent as e:
            raise HTTPException(status_code=403, detail=e.message) from e
        except (httpx.TimeoutException, TimeoutError):
            # A tool result, not an HTTP error: the runner shows the model only the status code
            # of a non-2xx answer, and this message is what tells it the child was too slow.
            log.warning("Workflow tool '%s' timed out", slug)
            # Not retryable: the child may still be running, and a replay can repeat its
            # side effects.
            return _agent_error_result(
                body=body,
                error=AgentError(
                    code="workflow_tool_timeout",
                    message=(
                        f"Workflow tool '{slug}' did not answer within "
                        f"{REFERENCE_TOOL_TIMEOUT_MS // 60_000} minutes."
                    ),
                    retryable=False,
                ),
            )
        except UnauthorizedException:
            # The calling run reached its run credential deadline: the child gets no
            # credential, and the caller gets the same 401 as on any other route.
            raise
        except Exception as e:
            log.error("Workflow tool invocation failed", exc_info=True)
            raise HTTPException(
                status_code=502,
                detail=f"Workflow tool '{slug}' invocation failed.",
            ) from e

        status_code = response.status.code if response.status else 200
        successful = status_code is not None and 200 <= status_code < 300
        outputs = response.data.outputs if response.data else None
        message = (
            None
            if successful
            else (response.status.message if response.status else None)
        )

        if successful:
            await _emit_committed_revision_data_event_from_outputs(
                request=request,
                outputs=outputs,
            )

        result = ToolResult(
            id=uuid4(),
            data=ToolResultData(
                tool_call_id=body.data.id,
                content=json.dumps(outputs),
            ),
            status=Status(
                timestamp=datetime.now(timezone.utc),
                code="STATUS_CODE_OK" if successful else "STATUS_CODE_ERROR",
                message=message,
            ),
        )

        return ToolCallResponse(call=result)


async def _emit_committed_revision_data_event_from_outputs(
    *,
    request: Request,
    outputs: object,
) -> None:
    if not isinstance(outputs, dict):
        return

    data = {
        "variantId": outputs.get("variantId") or outputs.get("variant_id"),
        "revisionId": outputs.get("revisionId") or outputs.get("revision_id"),
        "version": outputs.get("version"),
    }
    if not all(data.values()):
        return

    await _emit_data_event(
        request=request,
        name="committed-revision",
        data=data,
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


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _organization_id(request: Request) -> Optional[UUID]:
    """The caller's organization, for links into the web app; None when the credential has none."""
    organization_id = getattr(request.state, "organization_id", None)
    try:
        return UUID(str(organization_id)) if organization_id else None
    except ValueError:
        return None


def _json_for_inline_script(value: Any) -> str:
    # `json.dumps` leaves `<` intact, so a value containing `</script>` would terminate
    # the inline <script> block (the HTML parser ignores JS string boundaries). Escape it
    # for every JSON payload embedded in a script tag.
    return json.dumps(value).replace("<", "\\u003c")


def _oauth_card(
    *,
    success: bool,
    integration_label: Optional[str] = None,
    integration_logo: Optional[str] = None,
    integration_url: Optional[str] = None,
    agenta_url: Optional[str] = None,
    error: Optional[str] = None,
    slug: Optional[str] = None,
    integration_key: Optional[str] = None,
) -> str:
    # HTML-escape all provider-supplied strings before interpolation.
    safe_label = html_lib.escape(integration_label) if integration_label else None
    safe_logo = html_lib.escape(integration_logo) if integration_logo else None
    safe_url = html_lib.escape(integration_url) if integration_url else None
    safe_agenta_url = html_lib.escape(agenta_url) if agenta_url else None
    safe_error = html_lib.escape(error) if error else None
    agenta_origin = None
    if agenta_url:
        parsed_agenta_url = urlsplit(agenta_url)
        if parsed_agenta_url.scheme and parsed_agenta_url.netloc:
            agenta_origin = f"{parsed_agenta_url.scheme}://{parsed_agenta_url.netloc}"
    agenta_post_message_origin_js = _json_for_inline_script(agenta_origin)

    # Tag the completion message with the connection's identity so the opener can tell
    # WHICH connection finished. The playground can have several connect flows live at
    # once (an agent may request multiple connections in one turn); without this, every
    # open connect widget would settle on the first completion. Absent keys keep older
    # openers working (they ignore the extra fields).
    oauth_complete_payload: Dict[str, str] = {"type": "tools:oauth:complete"}
    if slug:
        oauth_complete_payload["slug"] = slug
    if integration_key:
        oauth_complete_payload["integration"] = integration_key
    oauth_complete_message_js = _json_for_inline_script(oauth_complete_payload)

    accent = "#16a34a" if success else "#dc2626"
    agenta_favicon = (
        f"{safe_agenta_url}/m/assets/favicon.ico" if safe_agenta_url else None
    )

    # Logo row: Agenta <> Integration (or single checkmark/cross on error)
    if success and (agenta_favicon or safe_logo):
        onerror_js = "this.style.display='none'"
        agenta_img = (
            f'<img src="{agenta_favicon}" alt="Agenta" class="logo logo-sm" onerror="{onerror_js}" />'  # noqa: E501
            if agenta_favicon
            else '<div class="logo-placeholder">A</div>'
        )
        int_alt = safe_label or ""
        int_initial = (safe_label or "?")[0]
        integration_img = (
            f'<img src="{safe_logo}" alt="{int_alt}" class="logo" />'
            if safe_logo
            else f'<div class="logo-placeholder">{int_initial}</div>'
        )
        logos_html = f"""
    <div class="logos">
      {agenta_img}
      <span class="connector">&#8596;</span>
      {integration_img}
    </div>"""
    else:
        icon = "✓" if success else "✕"
        logos_html = f'<div class="status-icon">{icon}</div>'

    # Single-line heading or error message
    if success:
        name = safe_label or "the integration"
        heading_html = f'<p class="h-line"><strong>Agenta</strong> successfully connected to <strong>{name}</strong></p>'  # noqa: E501
    else:
        heading_html = f'<p class="h-error">{safe_error or "Something went wrong"}</p>'

    agenta_btn = (
        '<button id="agenta-return-btn" type="button" class="btn btn-primary" onclick="returnToAgenta(event);">Return to Agenta</button>'  # noqa: E501
        if safe_agenta_url
        else ""
    )
    go_to_label = f"Go to {safe_label}" if safe_label else "Go to Integration"
    integration_btn = (
        f'<a href="{safe_url}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary">{go_to_label}</a>'  # noqa: E501
        if safe_url
        else ""
    )
    auto_return_html = (
        '<p id="auto-return-text" class="auto-return">This tab will close automatically in 5 seconds...</p>'  # noqa: E501
        if success and safe_agenta_url
        else ""
    )
    button_html = (
        f'<div class="buttons">{agenta_btn}{integration_btn}</div>{auto_return_html}'
        if agenta_btn or integration_btn
        else auto_return_html
    )

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Agenta ↔ {safe_label or "Integration"}</title>
  <style>
    *, *::before, *::after {{ box-sizing: border-box; margin: 0; padding: 0; }}
    body {{
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #f4f4f5;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
    }}
    .card {{
      background: #fff;
      border-radius: 16px;
      padding: 48px 40px 40px;
      max-width: 480px;
      width: 90%;
      text-align: center;
      box-shadow: 0 4px 24px rgba(0,0,0,0.08);
    }}
    .logos {{
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 12px;
      margin-bottom: 32px;
    }}
    .logo {{
      width: 48px;
      height: 48px;
      object-fit: contain;
      border-radius: 10px;
    }}
    .logo-sm {{
      width: 32px;
      height: 32px;
      border-radius: 6px;
    }}
    .logo-placeholder {{
      width: 48px;
      height: 48px;
      border-radius: 10px;
      border: 1px solid #e4e4e7;
      background: #f4f4f5;
      color: #71717a;
      font-size: 20px;
      font-weight: 600;
      line-height: 48px;
    }}
    .connector {{
      font-size: 18px;
      color: #a1a1aa;
    }}
    .status-icon {{
      width: 56px;
      height: 56px;
      border-radius: 50%;
      background: {accent}18;
      color: {accent};
      font-size: 26px;
      line-height: 56px;
      margin: 0 auto 32px;
    }}
    .h-line {{
      font-size: 15px;
      font-weight: 400;
      color: #71717a;
      line-height: 1.7;
    }}
    .h-error {{
      font-size: 15px;
      color: {accent};
      line-height: 1.6;
    }}
    .buttons {{
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-top: 28px;
    }}
    .btn {{
      display: block;
      padding: 10px 24px;
      font-size: 14px;
      font-weight: 500;
      border-radius: 8px;
      text-decoration: none;
      text-align: center;
      border: none;
      cursor: pointer;
    }}
    .btn-primary {{
      background: #18181b;
      color: #fff;
    }}
    .btn-primary:hover {{ background: #3f3f46; }}
    .btn-secondary {{
      background: #f4f4f5;
      color: #3f3f46;
    }}
    .btn-secondary:hover {{ background: #e4e4e7; }}
    .auto-return {{
      margin-top: 10px;
      font-size: 12px;
      color: #a1a1aa;
    }}
  </style>
</head>
<body>
  <div class="card">
    {logos_html}
    {heading_html}
    {button_html}
  </div>
  <script>
    const AGENTA_POST_MESSAGE_ORIGIN = {agenta_post_message_origin_js};
    const AGENTA_OAUTH_COMPLETE = {oauth_complete_message_js};

    function returnToAgenta(event) {{
      if (event) {{
        event.preventDefault();
      }}

      try {{
        if (window.opener && !window.opener.closed && AGENTA_POST_MESSAGE_ORIGIN) {{
          window.opener.postMessage(AGENTA_OAUTH_COMPLETE, AGENTA_POST_MESSAGE_ORIGIN);
          window.opener.focus();
        }}
      }} catch (_e) {{
        // Best effort focus only.
      }}

      try {{
        window.close();
      }} catch (_e) {{
        // Ignore close errors.
      }}
      return false;
    }}

    if (window.opener && AGENTA_POST_MESSAGE_ORIGIN) {{
      window.opener.postMessage(AGENTA_OAUTH_COMPLETE, AGENTA_POST_MESSAGE_ORIGIN);
    }}

    const countdownEl = document.getElementById("auto-return-text");
    if (countdownEl) {{
      let remaining = 5;

      const render = () => {{
        const suffix = remaining === 1 ? "" : "s";
        countdownEl.textContent =
          "This tab will close automatically in " +
          remaining +
          " second" +
          suffix +
          "...";
      }};

      render();
      const intervalId = setInterval(() => {{
        remaining -= 1;
        if (remaining <= 0) {{
          clearInterval(intervalId);
          returnToAgenta();
          return;
        }}
        render();
      }}, 1000);
    }}
  </script>
</body>
</html>"""
