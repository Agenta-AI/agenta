"""The exchange that gives the agent sandbox a credential confined to the gateway.

The runtime's own credential authenticates workflows, tools and vault reads alike, and it
carries the grant that projects write-only vault values in plaintext. Handing that value to
a sandbox would invert the gateway's premise: the gateway exists so the provider key never
enters the sandbox, and a sandbox holding the runtime credential can simply ask for the key.

So the resolver exchanges it here for a second value — same project, same run, no grants,
and an audience the auth middleware refuses anywhere but the gateway data plane. The
exchange itself is not a data-plane route, which is what stops the confined credential from
minting another one.
"""

from typing import List, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from oss.src.apis.fastapi.gateways.exceptions import plane_disabled_http_exception
from oss.src.core.access.context import get_request_access
from oss.src.core.access.dtos import RequestCredentialKind
from oss.src.core.access.principals import access_denied_error
from oss.src.core.access.service import get_access_service
from oss.src.core.account_choices.claims import exchange_run_accounts
from oss.src.apis.fastapi.gateways.flags import require_mcp_gateway_enabled
from oss.src.core.gateways.policy.dtos import GatewayPlane
from oss.src.core.gateways.types import LLMGatewayDisabledError
from oss.src.core.gateways.run_claims import (
    gateway_run_id,
    gateway_run_labels,
    gateway_tools,
)
from oss.src.middlewares.auth import (
    GATEWAY_TOKEN_AUDIENCE,
    request_is_platform_runtime,
    request_run_envelope,
    run_deadline_at_of_request,
    sign_secret_token,
)
from oss.src.utils.context import get_auth_scope
from oss.src.utils.env import env
from oss.src.utils.exceptions import intercept_exceptions


class GatewayCredentialsRequest(BaseModel):
    """Optionally, which plane the caller is about to use the credential on.

    The exchange itself is plane-agnostic — one credential reaches both data planes — so
    this field exists for one reason: it is the only moment a caller that is about to use
    the MCP gateway talks to the API before it dials. Without it, an SDK asking for a
    credential cannot learn that the MCP plane is switched off until a tool call fails
    mid-run, which is far too late to fall back to dialling the server directly.

    Optional, so an older SDK that sends `{}` still gets a credential. That caller then
    meets the refusal on the data plane instead, which is a worse error but not a wrong one.
    """

    plane: Optional[GatewayPlane] = None
    # Labels for the usage the gateway records against this credential. They authorize
    # nothing, so the caller supplies them: the runtime knows its session and agent. The
    # session also lets the gateway serve a turn the runner admitted to its end.
    session_id: Optional[str] = Field(default=None, max_length=128)
    agent_id: Optional[str] = Field(default=None, max_length=128)
    # The caller's "user" items whose accounts the credential carries, as in the access
    # exchange: the server view lists a server's tools with the viewer's own sign-in. The
    # keys only name items. The person is always the caller's own, from the authenticated
    # request, and a run credential carries its own claim on unchanged.
    item_keys: Optional[List[str]] = None


class GatewayCredentialsResponse(BaseModel):
    """The scheme-tagged credential value, used verbatim as ``X-AG-Credentials``."""

    credentials: str


class GatewayCredentialsRouter:
    def __init__(self) -> None:
        self.router = APIRouter()

        self.router.add_api_route(
            "/credentials",
            self.issue_gateway_credentials,
            methods=["POST"],
            operation_id="issue_gateway_credentials",
            response_model=GatewayCredentialsResponse,
        )

    @intercept_exceptions()
    async def issue_gateway_credentials(
        self,
        request: Request,
        *,
        body: Optional[GatewayCredentialsRequest] = None,
    ) -> GatewayCredentialsResponse:
        """Exchange the caller's credential for one that only the gateway accepts.

        No permission check of its own: the result is strictly weaker than the credential
        that bought it — same tenant scope, same run, fewer routes — so a caller can reach
        nothing here it could not already reach with what it presented. The principal must
        still be eligible (active, a member of the project). Any caller gets a
        credential, but only the platform runtime gets one that built-in models accept.

        It does check the switch for the plane the caller named, because minting a credential
        for a plane that will refuse every request is worse than refusing here: the caller
        still has a pre-gateway path at this point and none once the run is under way.
        """
        plane = body.plane if body else None
        if plane is GatewayPlane.LLM:
            if not env.llm_gateway.enabled:
                raise plane_disabled_http_exception(LLMGatewayDisabledError())
        elif plane is GatewayPlane.MCP:
            require_mcp_gateway_enabled()

        scope = get_auth_scope()

        # The confined credential copies the caller's run envelope.
        envelope = request_run_envelope(request)
        if envelope is None:
            raise HTTPException(status_code=401, detail="Unauthorized")

        # No permission check, but the principal must still be eligible (decide steps 1
        # and 2): a deleted key or a removed member gets no new credential.
        access = get_request_access()
        if access is None:
            raise HTTPException(status_code=401, detail="Unauthorized")
        decision = await get_access_service().check_eligibility(
            authority=(
                None
                if access.credential_kind == RequestCredentialKind.BEARER_SESSION
                else access.authority
            ),
            principal=access.principal,
            project_id=scope.project_id,
        )
        if not decision.allowed:
            raise HTTPException(
                status_code=403,
                detail=access_denied_error(
                    decision=decision,
                    principal_kind=access.principal.kind,
                    project_id=scope.project_id,
                ).model_dump(exclude_none=True),
            )

        # A re-exchange keeps the labels its caller's credential already carries.
        labels = dict(gateway_run_labels(request) or {})
        if body and body.session_id:
            labels["session_id"] = body.session_id
        if body and body.agent_id:
            labels["agent_id"] = body.agent_id

        # Carried over rather than re-derived, so the confined credential names the same
        # run as the caller's. The Agenta builtin MCP route reads this run id to decide
        # which callback tools exist, and refuses a credential that names no run at all.
        token = await sign_secret_token(
            user_id=str(scope.user_id),
            project_id=str(scope.project_id),
            organization_id=str(scope.organization_id),
            gateway_run_id=gateway_run_id(request),
            gateway_tools=gateway_tools(request),
            gateway_run_labels=labels or None,
            # Built-in models accept only this mark. It follows the caller's proof that it
            # is the platform runtime, never the labels, the plane or the run id above.
            gateway_platform_run=request_is_platform_runtime(request),
            audience=GATEWAY_TOKEN_AUDIENCE,
            # Its own lifetime: this credential is held inside a sandbox for the length of a
            # turn and nothing re-mints it there, so the default 15 minutes was a ceiling on
            # how long a turn could reach a gateway rather than a bound on exposure.
            expires_in=env.gateway_credentials.ttl_seconds,
            envelope=envelope,
            # Signed from a run credential, it expires at the run credential deadline
            # at the latest, whatever the lifetime above says.
            run_deadline_at=run_deadline_at_of_request(request),
            # A run's "user" accounts travel with it, never more. A first mint resolves
            # the caller's own accounts of the items it names.
            run_accounts=await exchange_run_accounts(
                request,
                envelope=envelope,
                workflow_id=None,
                item_keys=body.item_keys if body else None,
            ),
        )

        return GatewayCredentialsResponse(credentials=f"Secret {token}")
