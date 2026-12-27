from urllib.parse import quote
from uuid import UUID

from pydantic import BaseModel
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import RedirectResponse

from supertokens_python.recipe.session.asyncio import get_session
from supertokens_python.asyncio import get_user as get_supertokens_user_by_id
from supertokens_python.framework.fastapi.fastapi_request import FastApiRequest

from oss.src.utils.logging import get_module_logger

from oss.src.apis.fastapi.auth.models import DiscoverRequest, DiscoverResponse
from oss.src.core.auth.rate_limit import (
    ROUTE_DISCOVER,
    enforce_auth_discover_rate_limit,
    enforce_auth_route_total_limit,
)
from oss.src.core.auth.service import AuthService
from oss.src.services import db_manager

from ee.src.dbs.postgres.organizations.dao import OrganizationProvidersDAO


auth_router = APIRouter()
auth_service = AuthService()
log = get_module_logger(__name__)

# The answer to an unexpected failure. The detail goes to the log.
_FAILURE_MESSAGE = "Something went wrong. Please try again."

# The one answer of the SSO callback for an unknown organization, an unknown provider
# and a provider that is off.
_SSO_LINK_NOT_VALID_MESSAGE = "This sign-in link is not valid."

# The id of no organization. An unknown organization slug runs the provider lookup with
# it, so every refusal of the SSO callback does the same two lookups.
_NO_ORGANIZATION_ID = str(UUID(int=0))


def _loggable(text: str) -> str:
    """Caller text for a log field: percent-encoded, so it has no space, no `=` and no
    control character, and capped in length."""
    return quote(text, safe="-._~")[:128]


class SessionIdentitiesUpdate(BaseModel):
    session_identities: list[str]


@auth_router.post(
    "/discover",
    response_model=DiscoverResponse,
    operation_id="discover_access",
)
async def discover(request: DiscoverRequest, http_request: Request):
    """
    Discover authentication methods available for a given email.

    This endpoint does NOT reveal:
    - Organization names
    - Whether the email has an account
    - Detailed policy information

    Returns minimal information needed for authentication flow.
    """
    # Refused above the limit per client IP, then above the limit over all client
    # IPs, before any lookup. The answer does not depend on the e-mail address.
    st_request = FastApiRequest(http_request)
    await enforce_auth_discover_rate_limit(request=st_request)
    await enforce_auth_route_total_limit(
        route=ROUTE_DISCOVER,
        api_name="discover",
        request=st_request,
    )
    try:
        return await auth_service.discover(request.email)
    except Exception:
        log.error("[AUTH] discover failed", exc_info=True)
        raise HTTPException(status_code=500, detail=_FAILURE_MESSAGE)


@auth_router.get("/access", operation_id="check_organization_access")
async def check_organization_access(request: Request, organization_id: str):
    """
    Check if the current session satisfies the organization's auth policy.

    Returns 200 when access is allowed, 403 with AUTH_UPGRADE_REQUIRED when not.
    """
    try:
        session = await get_session(request)  # type: ignore
    except Exception:
        raise HTTPException(status_code=401, detail="Unauthorized")

    payload = session.get_access_token_payload() if session else {}
    session_identities = payload.get("session_identities") or []
    user_identities = payload.get("user_identities", [])

    try:
        user_uid = session.get_user_id()

        # Get SuperTokens user info to extract email
        # This handles AUTH_UPGRADE case where user has multiple ST UIDs
        user_info = await get_supertokens_user_by_id(user_uid)
        if not user_info or not user_info.emails:
            log.warning(
                "[AUTH] [ACCESS] SuperTokens user has no email user_id=%s organization_id=%s",
                user_uid,
                organization_id,
            )
            raise HTTPException(status_code=401, detail="Unauthorized")

        user_email = user_info.emails[0]

        # Look up internal user by email (not UID) to handle AUTH_UPGRADE
        user = await db_manager.get_user_with_email(email=user_email)
        if not user:
            log.warning(
                "[AUTH] [ACCESS] user not found email=%s organization_id=%s session_identities=%s",
                user_email,
                organization_id,
                session_identities,
            )
            raise HTTPException(status_code=401, detail="Unauthorized")

        user_id = UUID(str(user.id))
        org_id = UUID(organization_id)
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid organization_id")

    policy_error = await auth_service.check_organization_access(
        user_id, org_id, session_identities
    )

    if policy_error and policy_error.get("error") in {
        "AUTH_UPGRADE_REQUIRED",
        "AUTH_SSO_DENIED",
        "AUTH_DOMAIN_DENIED",
    }:
        detail = {
            "error": policy_error.get("error"),
            "message": policy_error.get("message"),
            "required_methods": policy_error.get("required_methods", []),
            "session_identities": session_identities,
            "user_identities": user_identities,
            "sso_providers": policy_error.get("sso_providers", []),
            "current_domain": policy_error.get("current_domain"),
            "allowed_domains": policy_error.get("allowed_domains", []),
        }
        raise HTTPException(status_code=403, detail=detail)

    return {"ok": True}


@auth_router.patch("/session/identities", operation_id="update_session_identities")
async def update_session_identities(request: Request, payload: SessionIdentitiesUpdate):
    try:
        session = await get_session(request)  # type: ignore
    except Exception:
        raise HTTPException(status_code=401, detail="Unauthorized")

    # Only the sign-in callbacks record identities; the payload is ignored.
    access_payload = session.get_access_token_payload() if session else {}
    current = access_payload.get("session_identities") or []
    return {"session_identities": current, "previous": current}


@auth_router.get(
    "/sso/callback/{organization_slug}/{provider_slug}",
    operation_id="sso_callback_redirect",
    include_in_schema=False,
)
async def sso_callback_redirect(
    organization_slug: str, provider_slug: str, request: Request
):
    """
    Custom SSO callback endpoint that redirects to SuperTokens.

    This endpoint:
    1. Accepts clean URL path: /auth/sso/callback/{organization_slug}/{provider_slug}
    2. Checks that the organization has this provider and that it is active
    3. Builds SuperTokens thirdPartyId: sso:{organization_slug}:{provider_slug}
    4. Redirects to SuperTokens callback: /auth/callback/{thirdPartyId}

    SuperTokens then handles:
    1. Exchange code for tokens (using our dynamic provider config)
    2. Get user info
    3. Call our sign_in_up override (creates user_identity, adds user_identities to session)
    4. Redirect to frontend with session cookie
    """
    try:
        organization = await db_manager.get_organization_by_slug(organization_slug)
        provider = await OrganizationProvidersDAO().get_by_slug(
            slug=provider_slug,
            organization_id=(
                str(organization.id) if organization else _NO_ORGANIZATION_ID
            ),
        )

        if not organization:
            refusal = "organization_unknown"
        elif not provider:
            refusal = "provider_unknown"
        elif not (provider.flags and provider.flags.get("is_active")):
            refusal = "provider_inactive"
        else:
            refusal = None

        if refusal:
            log.info(
                "[AUTH] sso callback refused",
                reason=refusal,
                organization_slug=_loggable(organization_slug),
                provider_slug=_loggable(provider_slug),
            )
            raise HTTPException(status_code=404, detail=_SSO_LINK_NOT_VALID_MESSAGE)

        # Build thirdPartyId and redirect to SuperTokens callback
        third_party_id = f"sso:{organization.slug}:{provider.slug}"

        # Get the original query parameters from the IdP callback (code, state, etc.)
        # SuperTokens expects them at /auth/callback/{thirdPartyId}?code=...&state=...
        query_params = request.query_params

        # Build SuperTokens callback URL with query params
        supertokens_callback_url = f"/auth/callback/{third_party_id}"
        if query_params:
            query_string = "&".join(f"{k}={v}" for k, v in query_params.items())
            supertokens_callback_url = f"{supertokens_callback_url}?{query_string}"

        return RedirectResponse(url=supertokens_callback_url, status_code=302)

    except HTTPException:
        raise
    except Exception:
        log.error("[AUTH] sso callback failed", exc_info=True)
        raise HTTPException(status_code=500, detail=_FAILURE_MESSAGE)


# Note: Final SSO callback is handled by SuperTokens at /auth/callback/{thirdPartyId}
# After our custom endpoint redirects to it with the code and state parameters
