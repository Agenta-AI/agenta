from hmac import compare_digest
from typing import TYPE_CHECKING, Any, List, Optional, Union
from uuid import UUID

from fastapi import APIRouter, Query, HTTPException, Request
from fastapi.responses import JSONResponse

from oss.src.middlewares.auth import (
    run_agent_id_of_request,
    run_session_id_of_request,
    runs_signed_configuration,
    SECRET_RESOLVE_GRANT,
    SERVICE_CALLBACK_TOKEN_AUDIENCE,
    request_audience,
    request_run_envelope,
    run_deadline_at_of_request,
    sign_secret_token,
)
from oss.src.utils.env import env, is_unconfigured_key
from oss.src.utils.logging import get_module_logger
from oss.src.utils.context import get_auth_context, get_auth_scope
from oss.src.utils.exceptions import intercept_exceptions

from oss.src.core.access.dtos import RequestCredentialKind, RunEnvelope
from oss.src.core.access.permissions.types import Permission
from oss.src.core.account_choices.claims import exchange_run_accounts
from oss.src.core.access.context import get_request_access
from oss.src.core.access.principals import access_denied_error
from oss.src.core.access.service import get_access_service
from oss.src.core.access.types import RbacEntitlementUnavailable
from oss.src.core.access.permissions.controls import SCOPES
from oss.src.core.access.controls import get_roles
from oss.src.core.sharing.admission import bind_run_session
from oss.src.apis.fastapi.access.models import AccessRolesResponse

if TYPE_CHECKING:
    from oss.src.core.workflows.service import WorkflowsService

from ee.src.core.access.entitlements.service import check_entitlements, Counter


log = get_module_logger(__name__)


class Allow(JSONResponse):
    def __init__(
        self,
        credentials: Optional[str] = None,
    ) -> None:
        super().__init__(
            status_code=200,
            content={
                "effect": "allow",
                "credentials": credentials,
            },
        )


class Deny(HTTPException):
    def __init__(self, detail: Any = "Forbidden") -> None:
        super().__init__(
            status_code=403,
            detail=detail,
        )


async def _check_scope_access(
    scope_type: Optional[str] = None,
    scope_id: Optional[UUID] = None,
) -> bool:
    auth_scope = get_auth_scope()

    allow_scope = False

    if scope_type == "project":
        allow_scope = str(auth_scope.project_id) == str(scope_id)
    elif scope_type == "workspace":
        # Workspaces were removed: the organization id is where a workspace id was.
        allow_scope = str(scope_id) == str(auth_scope.organization_id)
    elif not scope_type and not scope_id:
        allow_scope = True

    return allow_scope


async def _check_resource_access(
    resource_type: Optional[str] = None,
) -> Union[bool, int]:
    allow_resource = False

    if resource_type == "service":
        allow_resource = True

    if resource_type == "local_secrets":
        # Local secret usage is metered against the credits counter.
        check, meter, _ = await check_entitlements(
            key=Counter.CREDITS_CONSUMED,
            delta=1,
        )

        if not check:
            return False

        if not meter or not meter.value:
            return False

        return meter.value

    return allow_resource


_RUNTIME_KEY_HEADER = "x-agenta-runtime-key"


def _is_platform_runtime(request: Request) -> bool:
    """Whether this caller proved it is the platform runtime, not a user agent.

    The workflow service exchanges the END USER's credential on the user's behalf, so
    nothing about the presented token distinguishes a real run from a browser calling the
    same public route. What distinguishes them is a secret only the runtime holds, sent
    on this internal hop and compared in constant time. It is never logged, never
    returned, and never reaches the runner or a sandbox.
    """
    presented = request.headers.get(_RUNTIME_KEY_HEADER)
    if not presented:
        return False

    expected = env.agenta.services_internal_key
    # An unset, blank or placeholder key means "no runtime configured": such a
    # deployment issues no grant at all, which costs it only the ability to run against
    # write-only secrets — off by default — and never hands the ability to a stranger.
    if is_unconfigured_key(expected):
        return False

    return compare_digest(presented.encode("utf-8"), expected.encode("utf-8"))


def _run_credential_grants(request: Request, *, action: Optional[str]) -> List[str]:
    """The grants the credential this exchange returns may carry.

    Two ways to hold the secret-resolve grant, and no third: the platform runtime asks
    for a run credential and proves what it is (the workflow service, on the hop that
    starts a run), or the caller already holds the grant on a verified Secret token and
    is refreshing it (the runner, every few heartbeats). A session or ApiKey principal
    reaching this route directly gets neither, which is what keeps a member who may run a
    service from reading write-only values by asking for a credential. An audience-bound
    credential never receives grants.
    """
    if request_audience(request) is not None:
        return []

    if action == "run_service" and _is_platform_runtime(request):
        return [SECRET_RESOLVE_GRANT]

    return [
        grant
        for grant in getattr(request.state, "token_grants", ()) or ()
        if grant == SECRET_RESOLVE_GRANT
    ]


# What a service-callback credential may ask about: its run permission, and whether its
# principal may edit evaluators (a service asks before it runs code sent in a request).
# The answer mints a credential with the same audience and no grants.
_SERVICE_CALLBACK_ACTIONS = frozenset(
    {"run_service", "edit_evaluators", "edit_workflows"}
)


async def verify_permission_checks(
    request: Request,
    *,
    action: Optional[str],
    resource_type: Optional[str],
    scope_type: Optional[str] = None,
    scope_id: Optional[UUID] = None,
    configuration_digest: Optional[str] = None,
) -> None:
    ctx = get_auth_context()
    caller_audience = request_audience(request)

    # No cache stores the answer: every exchange decides again (F4), so a deleted
    # key or a removed member is refused on its next exchange. The credential is
    # minted only after the three checks allow.
    try:
        if not action or not resource_type:
            log.warn("Missing required parameters: action, resource_type")
            raise Deny()

        if caller_audience is not None:
            if (
                caller_audience != SERVICE_CALLBACK_TOKEN_AUDIENCE
                or action not in _SERVICE_CALLBACK_ACTIONS
                or resource_type != "service"
            ):
                log.warn("Audience-bound credential check denied")
                raise Deny()

        # CHECK PERMISSION 1/3: SCOPE
        allow_scope = await _check_scope_access(
            scope_type=scope_type,
            scope_id=scope_id,
        )
        if not allow_scope:
            log.warn("Scope access denied")
            raise Deny()

        # CHECK PERMISSION 2/3: ACTION, for the request's principal
        access = get_request_access()
        if access is None:
            raise Deny()
        permission = Permission(action)
        # A service asks for `edit_workflows` before it runs a configuration from its
        # request body. A saved revision the API signed into this credential is no edit:
        # its caller needs the run permission only.
        if (
            permission == Permission.EDIT_WORKFLOWS
            and resource_type == "service"
            and access.credential_kind == RequestCredentialKind.RUN_CREDENTIAL
            and runs_signed_configuration(request, digest=configuration_digest)
        ):
            permission = Permission.RUN_SERVICE
        decision = await get_access_service().check_request(
            access=access,
            action=permission,
            project_id=ctx.scope.project_id,
        )
        if not decision.allowed:
            log.warn("Action access denied")
            # The refusal says why (`not_member`, `principal_inactive`, ...).
            raise Deny(
                access_denied_error(
                    decision=decision,
                    principal_kind=access.principal.kind,
                    project_id=ctx.scope.project_id,
                ).model_dump(exclude_none=True)
            )

        # CHECK PERMISSION 3/3: RESOURCE
        allow_resource = await _check_resource_access(
            resource_type=resource_type,
        )
        if isinstance(allow_resource, bool):
            if allow_resource is not True:
                log.warn("Resource access denied")
                raise Deny()
        elif isinstance(allow_resource, int):
            if allow_resource <= 0:
                log.warn("Resource access denied")
                raise Deny()
        else:
            log.warn("Resource access denied")
            raise Deny()

    except Deny:
        raise
    except Exception as exc:  # pylint: disable=broad-except
        log.warn(exc)
        raise Deny() from exc


async def _resolve_run_agent_id(
    request: Request,
    *,
    workflows_service: Optional["WorkflowsService"],
    envelope: RunEnvelope,
    workflow_id: Optional[UUID],
) -> Optional[UUID]:
    """The `run_agent_id` claim of the credential this exchange returns. A run
    credential carries its own claim on, unchanged. A first mint (a turn the agent
    service runs for an API key or a browser session) gets the agent the service
    names, only after the API resolves it in the caller's project and the caller
    may run it."""
    access = get_request_access()
    if (
        access is not None
        and access.credential_kind == RequestCredentialKind.RUN_CREDENTIAL
    ):
        return run_agent_id_of_request(request)
    if workflow_id is None or workflows_service is None:
        return None
    run_agent_id = await workflows_service.resolve_run_agent_id(
        project_id=envelope.authority.project_id,
        envelope=envelope,
        references={"workflow": {"id": str(workflow_id)}},
    )
    if run_agent_id is not None:
        # A first mint starts a run: its static agent's drive exists before the
        # runner signs the run's drives.
        await workflows_service.ensure_static_agent_drive(
            project_id=envelope.authority.project_id,
            envelope=envelope,
            artifact_id=run_agent_id,
        )
    return run_agent_id


async def _resolve_run_session_id(
    request: Request,
    *,
    envelope: RunEnvelope,
    session_id: Optional[str],
) -> Optional[str]:
    """The `run_session_id` claim of the credential this exchange returns. A run
    credential carries its own claim on, unchanged, and never takes the named
    session. A first mint (a turn the agent service runs for an API key or a
    browser session) names the turn's session only when `bind_run_session` allows
    it."""
    access = get_request_access()
    if (
        access is not None
        and access.credential_kind == RequestCredentialKind.RUN_CREDENTIAL
    ):
        return run_session_id_of_request(request)
    return await bind_run_session(envelope=envelope, session_id=session_id)


async def mint_run_credential(
    request: Request,
    *,
    grants: Optional[List[str]],
    workflows_service: Optional["WorkflowsService"] = None,
    workflow_id: Optional[UUID] = None,
    item_keys: Optional[List[str]] = None,
    session_id: Optional[str] = None,
) -> str:
    ctx = get_auth_context()
    caller_audience = request_audience(request)
    # The new credential copies the caller's run envelope and audience: same
    # principal, same authority, same run, same confinement. It never upgrades
    # a principal or widens an audience-bound token.
    envelope = request_run_envelope(request)
    if envelope is None:
        raise Deny()

    run_accounts = (
        None
        if caller_audience is not None
        else await exchange_run_accounts(
            request,
            envelope=envelope,
            workflow_id=workflow_id,
            item_keys=item_keys,
        )
    )
    run_agent_id = await _resolve_run_agent_id(
        request,
        workflows_service=workflows_service,
        envelope=envelope,
        workflow_id=workflow_id,
    )
    run_session_id = await _resolve_run_session_id(
        request,
        envelope=envelope,
        session_id=session_id,
    )
    secret_token = await sign_secret_token(
        run_accounts=run_accounts,
        user_id=str(ctx.scope.user_id),
        user_email=getattr(request.state, "user_email", None),
        project_id=str(ctx.scope.project_id),
        organization_id=str(ctx.scope.organization_id),
        organization_name=getattr(request.state, "organization_name", None),
        grants=grants or None,
        audience=caller_audience,
        envelope=envelope,
        run_agent_id=run_agent_id,
        run_session_id=run_session_id,
        # A renewal keeps the deadline of the run credential it renews. Only a
        # caller that is not a run credential starts a new deadline.
        run_deadline_at=run_deadline_at_of_request(request),
    )
    return f"Secret {secret_token}"


class AccessRouter:
    def __init__(
        self, *, workflows_service: Optional["WorkflowsService"] = None
    ) -> None:
        # Resolves the agent a first mint names, for the `run_agent_id` claim.
        self.workflows_service = workflows_service
        self.router = APIRouter()

        self.router.add_api_route(
            "/permissions/check",
            self.check_permissions,
            methods=["GET"],
            operation_id="check_permissions",
        )

        self.router.add_api_route(
            "/roles",
            self.fetch_roles,
            methods=["GET"],
            operation_id="fetch_access_roles",
            response_model=AccessRolesResponse,
        )

    async def _run_agent_id_of_exchange(
        self, request: Request, *, envelope: RunEnvelope, workflow_id: Optional[UUID]
    ) -> Optional[UUID]:
        return await _resolve_run_agent_id(
            request,
            workflows_service=self.workflows_service,
            envelope=envelope,
            workflow_id=workflow_id,
        )

    async def _run_session_id_of_exchange(
        self, request: Request, *, envelope: RunEnvelope, session_id: Optional[str]
    ) -> Optional[str]:
        return await _resolve_run_session_id(
            request,
            envelope=envelope,
            session_id=session_id,
        )

    @intercept_exceptions()
    async def fetch_roles(self) -> AccessRolesResponse:
        """Return the effective role catalog per scope (organization, workspace,
        project), and the offered roles of the caller's organization (`offered`): the
        roles its invites and role changes may set, and its floor role. The catalog
        keeps every role, so a stored role that is not offered still has a description
        and permissions.
        """
        try:
            offered = await get_access_service().offered_roles(
                organization_id=get_auth_scope().organization_id
            )
        except RbacEntitlementUnavailable as exc:
            raise HTTPException(status_code=503, detail=exc.message) from exc
        return AccessRolesResponse(
            **{scope: list(get_roles(scope)) for scope in SCOPES},
            offered=offered,
        )

    async def check_permissions(
        self,
        request: Request,
        action: Optional[str] = Query(None),
        scope_type: Optional[str] = Query(None),
        scope_id: Optional[UUID] = Query(None),
        resource_type: Optional[str] = Query(None),
        resource_id: Optional[UUID] = Query(None),
        without_grants: bool = Query(False),
        workflow_id: Optional[UUID] = Query(None),
        item_keys: Optional[List[str]] = Query(None),
        session_id: Optional[str] = Query(None),
        configuration_digest: Optional[str] = Query(None),
    ):
        """Evaluate a permission against the AUTHENTICATED scope.

        `scope_id` asserts that the request was authenticated for that scope; it never
        selects it. A caller asking about a specific project must also send the
        `project_id` query param the auth middleware reads — a session with no explicit
        `project_id` is scoped to the default project, and any other `scope_id` is denied
        regardless of the caller's role there.

        `session_id` is the session of the turn the agent service starts. A first mint
        writes it as the `run_session_id` claim only when `bind_run_session` allows; a
        renewal ignores it and carries its own claim.

        `configuration_digest` is the digest of the configuration the agent service is
        about to run, sent with `action=edit_workflows`. When it equals the one in the
        run credential, the run permission is enough.
        """
        await verify_permission_checks(
            request,
            action=action,
            resource_type=resource_type,
            scope_type=scope_type,
            scope_id=scope_id,
            configuration_digest=configuration_digest,
        )

        # Always mint a fresh ephemeral Secret token (same scope, new expiry) so the
        # returned credential is uniformly short-lived and renewable — never echoing an
        # ApiKey/Bearer. Callers (services, the runner) re-check periodically to refresh.
        #
        # Who may receive a credential that reads write-only secret values: see
        # `_run_credential_grants`. Minting on `action` alone made the grant self-serve —
        # a member who may run a service could ask for it with their own session or
        # ApiKey and spend it on the vault routes, which is the write-only guarantee gone.
        #
        # `without_grants` asks for the same credential with no grant at all. The code
        # evaluator sandbox runs user-written code, and this is the credential it holds.
        caller_audience = request_audience(request)
        grants = (
            []
            if (without_grants is True or caller_audience is not None)
            else _run_credential_grants(request, action=action)
        )
        credentials = await mint_run_credential(
            request,
            grants=grants,
            workflows_service=self.workflows_service,
            workflow_id=workflow_id,
            item_keys=item_keys,
            session_id=session_id,
        )
        return Allow(credentials)
