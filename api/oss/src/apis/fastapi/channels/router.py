from datetime import datetime, timezone
from html import escape as escape_html
from typing import TYPE_CHECKING, List, Optional
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request, status
from fastapi.responses import HTMLResponse, RedirectResponse

from oss.src.utils.env import env
from oss.src.utils.exceptions import intercept_exceptions
from oss.src.utils.logging import get_module_logger

from oss.src.apis.fastapi.channels.models import (
    AgentaConversationItem,
    AgentaConversationResponse,
    ChannelAgentCreateRequest,
    ChannelAgentEditRequest,
    ChannelAgentQueryRequest,
    ChannelAgentResponse,
    ChannelAgentsResponse,
    ChannelCapabilitiesResponse,
    ChannelConnectionCreateRequest,
    ChannelConnectionEditRequest,
    ChannelConnectionQueryRequest,
    ChannelConnectionResponse,
    ChannelConnectionSetupResponse,
    ChannelConnectionsResponse,
    ChannelConnectionTeardownResponse,
    ChannelGrantCreateRequest,
    ChannelGrantEditRequest,
    ChannelGrantQueryRequest,
    ChannelGrantResponse,
    ChannelGrantsResponse,
    ChannelInboxEventQueryRequest,
    ChannelInboxEventsResponse,
    ChannelOutboxEventQueryRequest,
    ChannelOutboxEventsResponse,
    ChannelPolicyResolveRequest,
    ChannelPolicyResponse,
    ChannelSetupResponse,
    ChannelPeopleDirectoryResponse,
    ChannelPeopleQueryRequest,
    ChannelPeopleResponse,
    ChannelSpaceCandidatesResponse,
    ChannelSpaceCreateRequest,
    ChannelSpaceDiscoverRequest,
    ChannelSpaceEditRequest,
    ChannelSpaceQueryRequest,
    ChannelSpaceResponse,
    ChannelSpacesResponse,
    ChannelThreadQueryRequest,
    ChannelThreadResponse,
    ChannelThreadsResponse,
    ChannelsCatalogResponse,
    TelegramHostedBindLinkRequest,
    TelegramHostedBindLinkResponse,
    TelegramHostedBinding,
    TelegramHostedBindingsResponse,
)
from oss.src.core.channels.adapters.bridge.adapter import build_bridge_create_document
from oss.src.core.channels.adapters.slack import oauth as slack_oauth
from oss.src.core.channels.redaction import public_connection
from oss.src.core.channels.dtos import (
    ChannelConnectionCreate,
    ChannelConnectionFlags,
    ChannelInboxEventQuery,
    ChannelOutboxEventQuery,
    ChannelSetup,
    ChannelSetupIdentity,
    ChannelThreadQuery,
)
from oss.src.core.channels.types import (
    ChannelAgentNotFound,
    ChannelConnectionIdentityConflict,
    ChannelConnectionIncomplete,
    ChannelConnectionKeyUndeclared,
    ChannelConnectionNotFound,
    ChannelConnectionVerificationFailed,
    ChannelLocatorIncomplete,
    ChannelNotSupported,
    ChannelRateLimited,
    ChannelSetupFieldInvalid,
    ChannelSpaceJoinFailed,
    ChannelSpaceNotFound,
    ChannelThreadNotFound,
)
from oss.src.core.gateway.connections.utils import decode_oauth_state, make_oauth_state
from oss.src.core.access.dtos import PrincipalKind
from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.permissions.service import check_action_access
from oss.src.apis.fastapi.shared.exceptions import FORBIDDEN_EXCEPTION
from oss.src.apis.fastapi.sharing.utils import not_found_exception
from oss.src.core.sharing.service import human_id
from oss.src.core.sharing.types import SharedItemNotFound
from oss.src.core.agent_requirements.guard import AgentNeedsSetupRefused

if TYPE_CHECKING:
    from oss.src.core.channels.service import ChannelsService
    from oss.src.core.channels.adapters.registry import ChannelAdapterRegistry


def handle_channel_adapter_exceptions():
    """Unregistered channel -> 404. Mirrors ingress.py's own decorator, which
    this router cannot import without pulling in the public route table."""

    from functools import wraps

    def decorator(func):
        @wraps(func)
        async def wrapper(*args, **kwargs):
            try:
                return await func(*args, **kwargs)
            except ChannelNotSupported as e:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=str(e),
                ) from e
            except ChannelRateLimited as e:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="The chat app is busy. Try again in a minute.",
                    headers=(
                        {"Retry-After": str(e.retry_after)} if e.retry_after else None
                    ),
                ) from e

        return wrapper

    return decorator


log = get_module_logger(__name__)


def _channel_events_url(channel: str) -> str:
    """The public ingress URL a platform app must call. Server-owned, like the
    OAuth callback: `request.base_url` carries the scheme the API process sees,
    which behind the TLS-terminating proxy is `http`, and Slack refuses an
    http Request URL (QA finding, 2026-09-23: the generated manifest said
    http://). The Telegram webhook is built from the same setting."""

    return f"{env.agenta.api_url.rstrip('/')}/channels/{channel}/events/"


def _slack_callback_url() -> str:
    """Server-owned, not derived from the request -- Slack requires an exact
    match against the redirect URI registered for the app, so it has to be
    deterministic across every host a request could arrive on."""

    return f"{env.agenta.api_url}/channels/catalog/channels/slack/callback/"


def _slack_install_card(*, success: bool, message: str) -> str:
    """A minimal, self-contained page: the browser lands here straight from
    Slack, outside the settings app, so there is no SPA to hand the result
    back to."""

    heading = "Slack connected" if success else "Slack install did not complete"
    color = "#16794F" if success else "#B3261E"
    web_url = env.agenta.web_url
    message = escape_html(message)

    return f"""<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>{heading}</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          display: flex; align-items: center; justify-content: center;
          height: 100vh; margin: 0; background: #f5f5f5; color: #1a1a1a; }}
  .card {{ max-width: 420px; padding: 32px; border-radius: 12px; background: #fff;
           box-shadow: 0 1px 4px rgba(0,0,0,0.12); text-align: center; }}
  h1 {{ font-size: 18px; color: {color}; margin: 0 0 12px; }}
  p {{ font-size: 14px; line-height: 1.5; }}
  a {{ color: #2563eb; }}
</style>
</head>
<body>
  <div class="card">
    <h1>{heading}</h1>
    <p>{message}</p>
    <p><a href="{web_url}">Return to Agenta</a></p>
  </div>
</body>
</html>"""


class ChannelsRouter:
    """The authenticated configuration surface: connections, agents, spaces,
    grants, policy, threads/inbox/outbox observability. Ingress
    (`ChannelsIngressRouter`) is public and mounted separately — this router
    never registers it and never imports its handlers."""

    def __init__(
        self,
        *,
        channels_service: "ChannelsService",
        adapter_registry: "ChannelAdapterRegistry",
        telegram_binding_service=None,
    ):
        self.channels_service = channels_service
        self.adapter_registry = adapter_registry
        # Present only when the hosted Telegram bot is configured; the bind-link
        # endpoint 404s otherwise.
        self.telegram_binding_service = telegram_binding_service

        self.router = APIRouter()

        # --- Catalog -------------------------------------------------------- #
        self.router.add_api_route(
            "/catalog/channels/",
            self.list_channels,
            methods=["GET"],
            operation_id="list_channels",
            response_model=ChannelsCatalogResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/catalog/channels/{channel}/capabilities/",
            self.fetch_channel_capabilities,
            methods=["GET"],
            operation_id="fetch_channel_capabilities",
            response_model=ChannelCapabilitiesResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/catalog/channels/{channel}/setup/",
            self.fetch_channel_setup,
            methods=["GET"],
            operation_id="fetch_channel_setup",
            response_model=ChannelSetupResponse,
            response_model_exclude_none=True,
        )

        # --- The hosted Slack app: one-click install --------------------------- #
        # Literal paths, not `/catalog/channels/{channel}/...` -- the callback's
        # path has to be a literal string _PUBLIC_ENDPOINTS can exempt, and only
        # Slack has a hosted app to install.
        self.router.add_api_route(
            "/catalog/channels/slack/install/",
            self.install_slack_connection,
            methods=["GET"],
            operation_id="install_slack_connection",
        )
        self.router.add_api_route(
            "/catalog/channels/slack/callback/",
            self.slack_install_callback,
            methods=["GET"],
            operation_id="slack_install_callback",
            include_in_schema=False,
        )

        # --- The hosted Telegram bot: tap-to-connect bind link ---------------- #
        # The UI calls this to get the deep link (and its QR) that connects a
        # chat to the chosen agent via the shared Agenta bot.
        self.router.add_api_route(
            "/catalog/channels/telegram_hosted/bind-link/",
            self.create_telegram_hosted_bind_link,
            methods=["POST"],
            operation_id="create_telegram_hosted_bind_link",
            response_model=TelegramHostedBindLinkResponse,
        )
        # The UI polls this after it showed the link, to learn when a /start
        # bound a chat to the connection (the confirmed connect).
        self.router.add_api_route(
            "/catalog/channels/telegram_hosted/bindings/",
            self.list_telegram_hosted_bindings,
            methods=["GET"],
            operation_id="list_telegram_hosted_bindings",
            response_model=TelegramHostedBindingsResponse,
        )

        # --- Connections ------------------------------------------------------ #
        self.router.add_api_route(
            "/connections/",
            self.create_channel_connection,
            methods=["POST"],
            operation_id="create_channel_connection",
            response_model=ChannelConnectionResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/connections/query",
            self.query_channel_connections,
            methods=["POST"],
            operation_id="query_channel_connections",
            response_model=ChannelConnectionsResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/connections/{connection_id}/edit",
            self.edit_channel_connection,
            methods=["POST"],
            operation_id="edit_channel_connection",
            response_model=ChannelConnectionResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/connections/{connection_id}/archive",
            self.archive_channel_connection,
            methods=["POST"],
            operation_id="archive_channel_connection",
            response_model=ChannelConnectionTeardownResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/connections/{connection_id}/unarchive",
            self.unarchive_channel_connection,
            methods=["POST"],
            operation_id="unarchive_channel_connection",
            response_model=ChannelConnectionTeardownResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/connections/{connection_id}/setup",
            self.fetch_channel_connection_setup,
            methods=["GET"],
            operation_id="fetch_channel_connection_setup",
            response_model=ChannelConnectionSetupResponse,
            response_model_exclude_none=True,
        )

        self.router.add_api_route(
            "/connections/{connection_id}/people/query",
            self.query_channel_people,
            methods=["POST"],
            operation_id="query_channel_people",
            response_model=ChannelPeopleResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/connections/{connection_id}/people/refresh",
            self.refresh_channel_people,
            methods=["POST"],
            operation_id="refresh_channel_people",
            response_model=ChannelPeopleDirectoryResponse,
            response_model_exclude_none=True,
        )

        # --- Agents ----------------------------------------------------------- #
        self.router.add_api_route(
            "/agents/",
            self.create_channel_agent,
            methods=["POST"],
            operation_id="create_channel_agent",
            response_model=ChannelAgentResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/agents/",
            self.list_channel_agents,
            methods=["GET"],
            operation_id="list_channel_agents",
            response_model=ChannelAgentsResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/agents/query",
            self.query_channel_agents,
            methods=["POST"],
            operation_id="query_channel_agents",
            response_model=ChannelAgentsResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/agents/{agent_id}",
            self.fetch_channel_agent,
            methods=["GET"],
            operation_id="fetch_channel_agent",
            response_model=ChannelAgentResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/agents/{agent_id}",
            self.edit_channel_agent,
            methods=["PUT"],
            operation_id="edit_channel_agent",
            response_model=ChannelAgentResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/agents/{agent_id}",
            self.delete_channel_agent,
            methods=["DELETE"],
            operation_id="delete_channel_agent",
            status_code=status.HTTP_204_NO_CONTENT,
        )
        self.router.add_api_route(
            "/agents/{agent_id}/default",
            self.set_channel_agent_default,
            methods=["POST"],
            operation_id="set_channel_agent_default",
            response_model=ChannelAgentResponse,
            response_model_exclude_none=True,
        )

        # --- Spaces ----------------------------------------------------------- #
        self.router.add_api_route(
            "/spaces/",
            self.create_channel_space,
            methods=["POST"],
            operation_id="create_channel_space",
            response_model=ChannelSpaceResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/spaces/",
            self.list_channel_spaces,
            methods=["GET"],
            operation_id="list_channel_spaces",
            response_model=ChannelSpacesResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/spaces/query",
            self.query_channel_spaces,
            methods=["POST"],
            operation_id="query_channel_spaces",
            response_model=ChannelSpacesResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/spaces/discover",
            self.discover_channel_spaces,
            methods=["POST"],
            operation_id="discover_channel_spaces",
            response_model=ChannelSpaceCandidatesResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/spaces/{space_id}",
            self.fetch_channel_space,
            methods=["GET"],
            operation_id="fetch_channel_space",
            response_model=ChannelSpaceResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/spaces/{space_id}",
            self.edit_channel_space,
            methods=["PUT"],
            operation_id="edit_channel_space",
            response_model=ChannelSpaceResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/spaces/{space_id}",
            self.delete_channel_space,
            methods=["DELETE"],
            operation_id="delete_channel_space",
            status_code=status.HTTP_204_NO_CONTENT,
        )

        # --- Grants ----------------------------------------------------------- #
        self.router.add_api_route(
            "/grants/",
            self.create_channel_grant,
            methods=["POST"],
            operation_id="create_channel_grant",
            response_model=ChannelGrantResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/grants/",
            self.list_channel_grants,
            methods=["GET"],
            operation_id="list_channel_grants",
            response_model=ChannelGrantsResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/grants/query",
            self.query_channel_grants,
            methods=["POST"],
            operation_id="query_channel_grants",
            response_model=ChannelGrantsResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/grants/{grant_id}",
            self.edit_channel_grant,
            methods=["PUT"],
            operation_id="edit_channel_grant",
            response_model=ChannelGrantResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/grants/{grant_id}",
            self.delete_channel_grant,
            methods=["DELETE"],
            operation_id="delete_channel_grant",
            status_code=status.HTTP_204_NO_CONTENT,
        )
        self.router.add_api_route(
            "/grants/{grant_id}/default",
            self.set_channel_grant_default,
            methods=["POST"],
            operation_id="set_channel_grant_default",
            response_model=ChannelGrantResponse,
            response_model_exclude_none=True,
        )

        # --- Policy: the explain endpoint -------------------------------------- #
        self.router.add_api_route(
            "/policy/resolve",
            self.resolve_channel_policy,
            methods=["POST"],
            operation_id="resolve_channel_policy",
            response_model=ChannelPolicyResponse,
            response_model_exclude_none=True,
        )

        # --- Threads (read + close; never created over the wire) -------------- #
        self.router.add_api_route(
            "/threads/query",
            self.query_channel_threads,
            methods=["POST"],
            operation_id="query_channel_threads",
            response_model=ChannelThreadsResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/threads/{thread_id}/close",
            self.close_channel_thread,
            methods=["POST"],
            operation_id="close_channel_thread",
            response_model=ChannelThreadResponse,
            response_model_exclude_none=True,
        )

        # --- Inbox / outbox (read-only observability) -------------------------- #
        self.router.add_api_route(
            "/inbox/events/query",
            self.query_channel_inbox_events,
            methods=["POST"],
            operation_id="query_channel_inbox_events",
            response_model=ChannelInboxEventsResponse,
            response_model_exclude_none=True,
        )
        self.router.add_api_route(
            "/outbox/events/query",
            self.query_channel_outbox_events,
            methods=["POST"],
            operation_id="query_channel_outbox_events",
            response_model=ChannelOutboxEventsResponse,
            response_model_exclude_none=True,
        )

        # --- Agenta: the read route ---------------------------------------- #
        self.router.add_api_route(
            "/agenta/conversations/{id}",
            self.read_agenta_conversation,
            methods=["GET"],
            operation_id="read_agenta_conversation",
            response_model=AgentaConversationResponse,
            response_model_exclude_none=True,
        )

    async def _check(self, request: Request, permission: Permission) -> None:
        has_permission = await check_action_access(
            user_uid=str(request.state.user_id),
            project_id=str(request.state.project_id),
            permission=permission,
        )
        if not has_permission:
            raise FORBIDDEN_EXCEPTION

    @intercept_exceptions()
    async def create_telegram_hosted_bind_link(
        self,
        request: Request,
        *,
        body: TelegramHostedBindLinkRequest,
    ) -> TelegramHostedBindLinkResponse:
        """Prepare the hosted Telegram connection and its agent, then mint the
        one-time deep link the connect UI shows. 404 when the deployment has no
        hosted bot configured. The link binds the Telegram account of the person who
        opens it to the caller, so a service account (no person) gets 403."""

        await self._check(request, Permission.EDIT_CHANNELS)
        principal = getattr(request.state, "principal", None)
        if principal is not None and principal.kind == PrincipalKind.SERVICE_ACCOUNT:
            raise HTTPException(
                status_code=403,
                detail="A service account cannot link a Telegram account.",
            )

        if self.telegram_binding_service is None:
            raise HTTPException(
                status_code=404,
                detail="The hosted Telegram bot is not configured on this deployment.",
            )

        project_id = UUID(request.state.project_id)
        user_id = UUID(str(request.state.user_id))

        try:
            connection = await self.channels_service.ensure_hosted_telegram_connection(
                project_id=project_id,
                user_id=user_id,
                guard_user_id=_human_user_id(request),
                references=body.references,
            )
        except AgentNeedsSetupRefused as e:
            raise HTTPException(status_code=422, detail=e.envelope()) from e
        except SharedItemNotFound as e:
            # An unknown or unresolvable agent, or a private agent of someone else, cannot
            # answer a channel.
            raise not_found_exception() from e
        url = await self.telegram_binding_service.issue_bind_link(
            project_id=project_id,
            user_id=user_id,
            connection_id=connection.id,
        )
        return TelegramHostedBindLinkResponse(
            url=url,
            expires_in_seconds=self.telegram_binding_service.ttl_seconds,
            connection_id=connection.id,
        )

    @intercept_exceptions()
    async def list_telegram_hosted_bindings(
        self,
        request: Request,
        *,
        connection_id: UUID = Query(),
    ) -> TelegramHostedBindingsResponse:
        """The chats bound to a hosted Telegram connection in this project.
        Empty until a /start consumed a bind token. 404 when the deployment has
        no hosted bot configured."""

        await self._check(request, Permission.VIEW_CHANNELS)

        if self.telegram_binding_service is None:
            raise HTTPException(
                status_code=404,
                detail="The hosted Telegram bot is not configured on this deployment.",
            )

        bindings = await self.telegram_binding_service.list_connection_bindings(
            project_id=UUID(request.state.project_id),
            connection_id=connection_id,
        )
        return TelegramHostedBindingsResponse(
            count=len(bindings),
            bindings=[
                TelegramHostedBinding(
                    chat_id=binding.chat_id, connection_id=binding.connection_id
                )
                for binding in bindings
            ],
        )

    # -----------------------------------------------------------------------
    # Catalog
    # -----------------------------------------------------------------------

    @intercept_exceptions()
    async def list_channels(self, request: Request) -> ChannelsCatalogResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        channels = self.adapter_registry.keys()
        return ChannelsCatalogResponse(count=len(channels), channels=channels)

    @intercept_exceptions()
    @handle_channel_adapter_exceptions()
    async def fetch_channel_capabilities(
        self,
        request: Request,
        channel: str,
    ) -> ChannelCapabilitiesResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        capabilities = await self.channels_service.fetch_capabilities(channel=channel)
        return ChannelCapabilitiesResponse(
            count=1 if capabilities else 0,
            capabilities=capabilities,
        )

    @intercept_exceptions()
    @handle_channel_adapter_exceptions()
    async def fetch_channel_setup(
        self,
        request: Request,
        *,
        channel: str,
        name: Optional[str] = None,
        description: Optional[str] = None,
        handle: Optional[str] = None,
    ) -> ChannelSetupResponse:
        """Reachable before any connection exists -- the manifest an
        operator needs to go build the platform app in the first place.
        `fetch_channel_connection_setup` stays the route for a connection
        that already exists; this is the one that precedes it.

        `name`, `description` and `handle` are how the app the operator
        builds presents itself; the adapter defaults and fits each one."""

        await self._check(request, Permission.EDIT_CHANNELS)

        request_url = _channel_events_url(channel)

        setup = await self.channels_service.get_channel_setup(
            channel=channel,
            request_url=request_url,
            identity=ChannelSetupIdentity(
                name=name,
                description=description,
                handle=handle,
            ),
        )

        return ChannelSetupResponse(count=1, setup=setup)

    # -----------------------------------------------------------------------
    # The hosted Slack app: install + callback
    # -----------------------------------------------------------------------

    @intercept_exceptions()
    async def install_slack_connection(self, request: Request) -> RedirectResponse:
        """One click, from Settings -> Channels: mint the install state and
        send the browser straight to Slack's authorize URL. A deployment
        with no hosted-app credentials refuses here, not with a 500 -- that
        is the normal shape of a self-hosted deployment, not an error."""

        await self._check(request, Permission.EDIT_CHANNELS)

        if not slack_oauth.hosted_app_configured():
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="This deployment has not configured the hosted Slack app.",
            )

        state = make_oauth_state(
            project_id=UUID(request.state.project_id),
            user_id=UUID(str(request.state.user_id)),
            secret_key=env.agenta.crypt_key,
            # The callback restores bindings as this person only when a person started it.
            is_human=_human_user_id(request) is not None,
        )

        return RedirectResponse(
            url=slack_oauth.build_authorize_url(
                state=state, redirect_uri=_slack_callback_url()
            ),
            status_code=status.HTTP_302_FOUND,
        )

    async def slack_install_callback(
        self,
        request: Request,
        *,
        code: Optional[str] = Query(default=None),
        state: Optional[str] = Query(default=None),
        error: Optional[str] = Query(default=None),
    ) -> HTMLResponse:
        """Slack redirects the browser here, in or out of the session that
        started the install -- the signed state is the whole of the
        authorisation on this route, so this is public (see
        `_PUBLIC_ENDPOINTS`), never `self._check`. State decodes first:
        unknown, expired or tampered refuses before any exchange is
        attempted."""

        state_payload = (
            decode_oauth_state(
                state,
                secret_key=env.agenta.crypt_key,
                max_age=slack_oauth.INSTALL_STATE_MAX_AGE_SECONDS,
            )
            if state
            else None
        )
        if state_payload is None:
            return HTMLResponse(
                status_code=400,
                content=_slack_install_card(
                    success=False,
                    message=(
                        "This install link is invalid or has expired. "
                        "Start again from Settings -> Channels."
                    ),
                ),
            )

        if error:
            # A decline is a normal outcome, not an error -- Slack sends
            # error=access_denied when the operator cancels the consent screen.
            return HTMLResponse(
                status_code=200,
                content=_slack_install_card(
                    success=False,
                    message="The Slack install was cancelled.",
                ),
            )

        if not code:
            return HTMLResponse(
                status_code=400,
                content=_slack_install_card(
                    success=False,
                    message="Slack did not return an authorization code.",
                ),
            )

        try:
            project_id = UUID(state_payload["project_id"])
            user_id = UUID(state_payload["user_id"])
        except (KeyError, ValueError, TypeError):
            return HTMLResponse(
                status_code=400,
                content=_slack_install_card(
                    success=False,
                    message=(
                        "This install link is invalid. Start again from "
                        "Settings -> Channels."
                    ),
                ),
            )

        try:
            exchange = await slack_oauth.exchange_code(
                code=code, redirect_uri=_slack_callback_url()
            )
            if not exchange.ok or not exchange.access_token:
                return HTMLResponse(
                    status_code=400,
                    content=_slack_install_card(
                        success=False,
                        message=exchange.error or "Slack rejected the installation.",
                    ),
                )
            if not exchange.app_id:
                # Part of the connection key, and auth.test does not return
                # it for a bot token -- oauth.v2.access is the only source.
                return HTMLResponse(
                    status_code=502,
                    content=_slack_install_card(
                        success=False,
                        message="Slack did not return the app ID for this install.",
                    ),
                )

            scopes = [scope for scope in (exchange.scope or "").split(",") if scope]

            await self.channels_service.install_connection(
                project_id=project_id,
                user_id=user_id,
                guard_user_id=user_id if state_payload.get("human") is True else None,
                connection=ChannelConnectionCreate(
                    channel="slack",
                    data={"scopes": scopes, "api_app_id": exchange.app_id},
                    credentials={"bot_token": exchange.access_token},
                    flags=ChannelConnectionFlags(is_hosted=True),
                ),
            )
        except ChannelConnectionVerificationFailed as e:
            return HTMLResponse(
                status_code=400,
                content=_slack_install_card(success=False, message=str(e)),
            )
        except ChannelConnectionIdentityConflict as e:
            return HTMLResponse(
                status_code=409,
                content=_slack_install_card(success=False, message=str(e)),
            )
        except Exception:
            # The browser lands here straight from Slack; a raw JSON 500
            # strands the operator on an API URL with nothing to act on.
            log.exception("channels: hosted Slack install callback failed")
            return HTMLResponse(
                status_code=500,
                content=_slack_install_card(
                    success=False,
                    message="Something went wrong connecting Slack. Try again.",
                ),
            )

        return HTMLResponse(
            status_code=200,
            content=_slack_install_card(success=True, message="Slack is connected."),
        )

    # -----------------------------------------------------------------------
    # Connections
    # -----------------------------------------------------------------------

    @intercept_exceptions()
    @handle_channel_adapter_exceptions()
    async def create_channel_connection(
        self,
        request: Request,
        *,
        body: ChannelConnectionCreateRequest,
    ) -> ChannelConnectionResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        try:
            connection = await self.channels_service.create_connection(
                project_id=UUID(request.state.project_id),
                user_id=UUID(str(request.state.user_id)),
                guard_user_id=_human_user_id(request),
                #
                connection=body.connection,
            )
        except (
            ChannelConnectionVerificationFailed,
            ChannelConnectionIncomplete,
            ChannelConnectionKeyUndeclared,
            ChannelLocatorIncomplete,
            ChannelSetupFieldInvalid,
        ) as e:
            # the platform's own verification error, surfaced as it gave it
            raise HTTPException(status_code=400, detail=str(e)) from e
        except ChannelConnectionIdentityConflict as e:
            raise HTTPException(status_code=409, detail=str(e)) from e

        setup = None
        one_time_secret = getattr(connection, "one_time_secret", None)
        if connection is not None and one_time_secret is not None:
            # bridge-only today: the one adapter that mints its own
            # credential. Not dispatched through the adapter registry --
            # this builder is deliberately not part of the shared interface.
            request_url = _channel_events_url(connection.channel)
            document = build_bridge_create_document(
                request_url=request_url, secret=one_time_secret
            )
            setup = ChannelSetup(document=document)

        return ChannelConnectionResponse(
            count=1 if connection else 0, connection=connection, setup=setup
        )

    @intercept_exceptions()
    async def query_channel_connections(
        self,
        request: Request,
        *,
        body: ChannelConnectionQueryRequest,
    ) -> ChannelConnectionsResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        connections = await self.channels_service.query_connections(
            project_id=UUID(request.state.project_id),
            #
            connection=body.connection,
            #
            windowing=body.windowing,
        )
        return ChannelConnectionsResponse(
            count=len(connections),
            connections=[public_connection(c) for c in connections],
        )

    @intercept_exceptions()
    @handle_channel_adapter_exceptions()
    async def edit_channel_connection(
        self,
        request: Request,
        *,
        connection_id: UUID,
        body: ChannelConnectionEditRequest,
    ) -> ChannelConnectionResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        if str(connection_id) != str(body.connection.id):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Path connection_id does not match body id",
            )

        try:
            connection = await self.channels_service.edit_connection(
                project_id=UUID(request.state.project_id),
                user_id=UUID(str(request.state.user_id)),
                #
                connection=body.connection,
            )
        except (
            ChannelConnectionVerificationFailed,
            ChannelConnectionIncomplete,
            ChannelSetupFieldInvalid,
        ) as e:
            raise HTTPException(status_code=400, detail=str(e)) from e

        if connection is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Channel connection not found",
            )

        return ChannelConnectionResponse(
            count=1, connection=public_connection(connection)
        )

    @intercept_exceptions()
    async def archive_channel_connection(
        self,
        request: Request,
        *,
        connection_id: UUID,
    ) -> ChannelConnectionTeardownResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        connection = await self.channels_service.archive_connection(
            project_id=UUID(request.state.project_id),
            user_id=UUID(str(request.state.user_id)),
            #
            connection_id=connection_id,
        )
        if connection is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Channel connection not found",
            )

        # Disconnect frees any hosted chat bindings that point at this
        # connection, so those chats can reconnect (to the same or a different
        # project). A no-op for a connection with no bindings, so it is safe to
        # call for every channel.
        if self.telegram_binding_service is not None:
            await self.telegram_binding_service.release_connection_bindings(
                connection_id=connection_id
            )

        platform_notice = await self.channels_service.describe_connection_teardown(
            project_id=UUID(request.state.project_id),
            connection=connection,
        )

        return ChannelConnectionTeardownResponse(
            count=1,
            connection=public_connection(connection),
            platform_notice=platform_notice,
        )

    @intercept_exceptions()
    async def unarchive_channel_connection(
        self,
        request: Request,
        *,
        connection_id: UUID,
    ) -> ChannelConnectionTeardownResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        connection = await self.channels_service.unarchive_connection(
            project_id=UUID(request.state.project_id),
            user_id=UUID(str(request.state.user_id)),
            guard_user_id=_human_user_id(request),
            #
            connection_id=connection_id,
        )
        if connection is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Channel connection not found",
            )

        platform_notice = await self.channels_service.describe_connection_restore(
            project_id=UUID(request.state.project_id),
            connection=connection,
        )

        return ChannelConnectionTeardownResponse(
            count=1,
            connection=public_connection(connection),
            platform_notice=platform_notice,
        )

    @intercept_exceptions()
    @handle_channel_adapter_exceptions()
    async def fetch_channel_connection_setup(
        self,
        request: Request,
        *,
        connection_id: UUID,
    ) -> ChannelConnectionSetupResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        connection = await self.channels_service.fetch_connection(
            project_id=UUID(request.state.project_id),
            connection_id=connection_id,
        )
        if connection is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Channel connection not found",
            )

        request_url = _channel_events_url(connection.channel)

        try:
            setup = await self.channels_service.get_connection_setup(
                project_id=UUID(request.state.project_id),
                connection_id=connection_id,
                request_url=request_url,
                identity=ChannelSetupIdentity(name=connection.name),
            )
        except ChannelConnectionNotFound as e:
            raise HTTPException(status_code=404, detail=e.message) from e

        return ChannelConnectionSetupResponse(count=1, setup=setup)

    # -----------------------------------------------------------------------
    # People (the settings screen's picker; never on the message path)
    # -----------------------------------------------------------------------

    @intercept_exceptions()
    async def query_channel_people(
        self,
        request: Request,
        *,
        connection_id: UUID,
        body: ChannelPeopleQueryRequest,
    ) -> ChannelPeopleResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        try:
            people, directory = await self.channels_service.query_people(
                project_id=UUID(request.state.project_id),
                connection_id=connection_id,
                text=body.people.text if body.people else None,
                ids=body.people.ids if body.people else None,
            )
        except ChannelConnectionNotFound as e:
            raise HTTPException(status_code=404, detail=e.message) from e

        return ChannelPeopleResponse(
            count=len(people), people=people, directory=directory
        )

    @intercept_exceptions()
    async def refresh_channel_people(
        self,
        request: Request,
        *,
        connection_id: UUID,
    ) -> ChannelPeopleDirectoryResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        try:
            directory = await self.channels_service.refresh_people(
                project_id=UUID(request.state.project_id),
                connection_id=connection_id,
            )
        except ChannelConnectionNotFound as e:
            raise HTTPException(status_code=404, detail=e.message) from e

        return ChannelPeopleDirectoryResponse(count=1, directory=directory)

    # -----------------------------------------------------------------------
    # Agents
    # -----------------------------------------------------------------------

    @intercept_exceptions()
    async def create_channel_agent(
        self,
        request: Request,
        *,
        body: ChannelAgentCreateRequest,
    ) -> ChannelAgentResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        try:
            agent = await self.channels_service.create_agent(
                project_id=UUID(request.state.project_id),
                user_id=UUID(str(request.state.user_id)),
                guard_user_id=_human_user_id(request),
                #
                agent=body.agent,
            )
        except ChannelConnectionNotFound as e:
            raise HTTPException(status_code=404, detail=e.message) from e
        except AgentNeedsSetupRefused as e:
            raise HTTPException(status_code=422, detail=e.envelope()) from e
        except SharedItemNotFound as e:
            # An unknown or unresolvable agent, or a private agent of someone else, cannot
            # answer a channel.
            raise not_found_exception() from e

        return ChannelAgentResponse(count=1 if agent else 0, agent=agent)

    @intercept_exceptions()
    async def list_channel_agents(self, request: Request) -> ChannelAgentsResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        agents = await self.channels_service.query_agents(
            project_id=UUID(request.state.project_id),
        )
        return ChannelAgentsResponse(count=len(agents), agents=agents)

    @intercept_exceptions()
    async def query_channel_agents(
        self,
        request: Request,
        *,
        body: ChannelAgentQueryRequest,
    ) -> ChannelAgentsResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        agents = await self.channels_service.query_agents(
            project_id=UUID(request.state.project_id),
            #
            agent=body.agent,
            #
            windowing=body.windowing,
        )
        return ChannelAgentsResponse(count=len(agents), agents=agents)

    @intercept_exceptions()
    async def fetch_channel_agent(
        self,
        request: Request,
        *,
        agent_id: UUID,
    ) -> ChannelAgentResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        agent = await self.channels_service.fetch_agent(
            project_id=UUID(request.state.project_id),
            #
            agent_id=agent_id,
        )
        if agent is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Channel agent not found",
            )

        return ChannelAgentResponse(count=1, agent=agent)

    @intercept_exceptions()
    async def edit_channel_agent(
        self,
        request: Request,
        *,
        agent_id: UUID,
        body: ChannelAgentEditRequest,
    ) -> ChannelAgentResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        if str(agent_id) != str(body.agent.id):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Path agent_id does not match body id",
            )

        try:
            agent = await self.channels_service.edit_agent(
                project_id=UUID(request.state.project_id),
                user_id=UUID(str(request.state.user_id)),
                guard_user_id=_human_user_id(request),
                #
                agent=body.agent,
            )
        except AgentNeedsSetupRefused as e:
            raise HTTPException(status_code=422, detail=e.envelope()) from e
        except SharedItemNotFound as e:
            raise not_found_exception() from e
        if agent is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Channel agent not found",
            )

        return ChannelAgentResponse(count=1, agent=agent)

    @intercept_exceptions()
    async def delete_channel_agent(
        self,
        request: Request,
        *,
        agent_id: UUID,
    ) -> None:
        await self._check(request, Permission.EDIT_CHANNELS)

        deleted = await self.channels_service.delete_agent(
            project_id=UUID(request.state.project_id),
            #
            agent_id=agent_id,
        )
        if not deleted:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Channel agent not found",
            )

    @intercept_exceptions()
    async def set_channel_agent_default(
        self,
        request: Request,
        *,
        agent_id: UUID,
    ) -> ChannelAgentResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        try:
            agent = await self.channels_service.set_agent_default(
                project_id=UUID(request.state.project_id),
                user_id=UUID(str(request.state.user_id)),
                guard_user_id=_human_user_id(request),
                #
                agent_id=agent_id,
            )
        except ChannelAgentNotFound as e:
            raise HTTPException(status_code=404, detail=e.message) from e
        except AgentNeedsSetupRefused as e:
            raise HTTPException(status_code=422, detail=e.envelope()) from e
        except SharedItemNotFound as e:
            raise not_found_exception() from e

        return ChannelAgentResponse(count=1, agent=agent)

    # -----------------------------------------------------------------------
    # Spaces
    # -----------------------------------------------------------------------

    @intercept_exceptions()
    @handle_channel_adapter_exceptions()
    async def create_channel_space(
        self,
        request: Request,
        *,
        body: ChannelSpaceCreateRequest,
    ) -> ChannelSpaceResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        try:
            space = await self.channels_service.create_space(
                project_id=UUID(request.state.project_id),
                user_id=UUID(str(request.state.user_id)),
                #
                space=body.space,
            )
        except ChannelConnectionNotFound as e:
            raise HTTPException(status_code=404, detail=e.message) from e
        except ChannelSpaceJoinFailed as e:
            raise HTTPException(status_code=400, detail=str(e)) from e

        return ChannelSpaceResponse(count=1 if space else 0, space=space)

    @intercept_exceptions()
    async def list_channel_spaces(self, request: Request) -> ChannelSpacesResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        spaces = await self.channels_service.query_spaces(
            project_id=UUID(request.state.project_id),
        )
        return ChannelSpacesResponse(count=len(spaces), spaces=spaces)

    @intercept_exceptions()
    async def query_channel_spaces(
        self,
        request: Request,
        *,
        body: ChannelSpaceQueryRequest,
    ) -> ChannelSpacesResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        spaces = await self.channels_service.query_spaces(
            project_id=UUID(request.state.project_id),
            #
            space=body.space,
            #
            windowing=body.windowing,
        )
        return ChannelSpacesResponse(count=len(spaces), spaces=spaces)

    @intercept_exceptions()
    async def fetch_channel_space(
        self,
        request: Request,
        *,
        space_id: UUID,
    ) -> ChannelSpaceResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        space = await self.channels_service.fetch_space(
            project_id=UUID(request.state.project_id),
            #
            space_id=space_id,
        )
        if space is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Channel space not found",
            )

        return ChannelSpaceResponse(count=1, space=space)

    @intercept_exceptions()
    async def edit_channel_space(
        self,
        request: Request,
        *,
        space_id: UUID,
        body: ChannelSpaceEditRequest,
    ) -> ChannelSpaceResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        if str(space_id) != str(body.space.id):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Path space_id does not match body id",
            )

        space = await self.channels_service.edit_space(
            project_id=UUID(request.state.project_id),
            user_id=UUID(str(request.state.user_id)),
            #
            space=body.space,
        )
        if space is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Channel space not found",
            )

        return ChannelSpaceResponse(count=1, space=space)

    @intercept_exceptions()
    async def delete_channel_space(
        self,
        request: Request,
        *,
        space_id: UUID,
    ) -> None:
        await self._check(request, Permission.EDIT_CHANNELS)

        deleted = await self.channels_service.delete_space(
            project_id=UUID(request.state.project_id),
            #
            space_id=space_id,
        )
        if not deleted:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Channel space not found",
            )

    @intercept_exceptions()
    @handle_channel_adapter_exceptions()
    async def discover_channel_spaces(
        self,
        request: Request,
        *,
        body: ChannelSpaceDiscoverRequest,
    ) -> ChannelSpaceCandidatesResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        try:
            candidates = await self.channels_service.discover_spaces(
                project_id=UUID(request.state.project_id),
                connection_id=body.connection_id,
                member_only=body.member_only,
            )
        except ChannelConnectionNotFound as e:
            raise HTTPException(status_code=404, detail=e.message) from e

        return ChannelSpaceCandidatesResponse(
            count=len(candidates),
            candidates=candidates,
        )

    # -----------------------------------------------------------------------
    # Grants
    # -----------------------------------------------------------------------

    @intercept_exceptions()
    async def create_channel_grant(
        self,
        request: Request,
        *,
        body: ChannelGrantCreateRequest,
    ) -> ChannelGrantResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        try:
            grant = await self.channels_service.create_grant(
                project_id=UUID(request.state.project_id),
                user_id=UUID(str(request.state.user_id)),
                guard_user_id=_human_user_id(request),
                #
                grant=body.grant,
            )
        except (ChannelAgentNotFound, ChannelSpaceNotFound) as e:
            raise HTTPException(status_code=404, detail=e.message) from e
        except SharedItemNotFound as e:
            # only its owner changes a private agent's limits
            raise not_found_exception() from e
        return ChannelGrantResponse(count=1 if grant else 0, grant=grant)

    @intercept_exceptions()
    async def list_channel_grants(self, request: Request) -> ChannelGrantsResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        grants = await self.channels_service.query_grants(
            project_id=UUID(request.state.project_id),
        )
        return ChannelGrantsResponse(count=len(grants), grants=grants)

    @intercept_exceptions()
    async def query_channel_grants(
        self,
        request: Request,
        *,
        body: ChannelGrantQueryRequest,
    ) -> ChannelGrantsResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        grants = await self.channels_service.query_grants(
            project_id=UUID(request.state.project_id),
            #
            grant=body.grant,
            #
            windowing=body.windowing,
        )
        return ChannelGrantsResponse(count=len(grants), grants=grants)

    @intercept_exceptions()
    async def edit_channel_grant(
        self,
        request: Request,
        *,
        grant_id: UUID,
        body: ChannelGrantEditRequest,
    ) -> ChannelGrantResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        if str(grant_id) != str(body.grant.id):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Path grant_id does not match body id",
            )

        try:
            grant = await self.channels_service.edit_grant(
                project_id=UUID(request.state.project_id),
                user_id=UUID(str(request.state.user_id)),
                guard_user_id=_human_user_id(request),
                #
                grant=body.grant,
            )
        except SharedItemNotFound as e:
            raise not_found_exception() from e
        if grant is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Channel grant not found",
            )

        return ChannelGrantResponse(count=1, grant=grant)

    @intercept_exceptions()
    async def delete_channel_grant(
        self,
        request: Request,
        *,
        grant_id: UUID,
    ) -> None:
        await self._check(request, Permission.EDIT_CHANNELS)

        try:
            deleted = await self.channels_service.delete_grant(
                project_id=UUID(request.state.project_id),
                guard_user_id=_human_user_id(request),
                #
                grant_id=grant_id,
            )
        except SharedItemNotFound as e:
            raise not_found_exception() from e
        if not deleted:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Channel grant not found",
            )

    @intercept_exceptions()
    async def set_channel_grant_default(
        self,
        request: Request,
        *,
        grant_id: UUID,
    ) -> ChannelGrantResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        try:
            grant = await self.channels_service.set_grant_default(
                project_id=UUID(request.state.project_id),
                user_id=UUID(str(request.state.user_id)),
                guard_user_id=_human_user_id(request),
                #
                grant_id=grant_id,
            )
        except ChannelAgentNotFound as e:
            raise HTTPException(status_code=404, detail=e.message) from e
        except SharedItemNotFound as e:
            raise not_found_exception() from e

        return ChannelGrantResponse(count=1, grant=grant)

    # -----------------------------------------------------------------------
    # Policy
    # -----------------------------------------------------------------------

    @intercept_exceptions()
    async def resolve_channel_policy(
        self,
        request: Request,
        *,
        body: ChannelPolicyResolveRequest,
    ) -> ChannelPolicyResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        try:
            policy = await self.channels_service.resolve_effective_policy(
                project_id=UUID(request.state.project_id),
                agent_id=body.agent_id,
                space_id=body.space_id,
            )
        except ChannelAgentNotFound as e:
            raise HTTPException(status_code=404, detail=e.message) from e
        except ChannelSpaceNotFound as e:
            raise HTTPException(status_code=404, detail=e.message) from e
        except ChannelConnectionNotFound as e:
            raise HTTPException(status_code=404, detail=e.message) from e

        return ChannelPolicyResponse(count=1 if policy else 0, policy=policy)

    # -----------------------------------------------------------------------
    # Threads
    # -----------------------------------------------------------------------

    @intercept_exceptions()
    async def query_channel_threads(
        self,
        request: Request,
        *,
        body: ChannelThreadQueryRequest,
    ) -> ChannelThreadsResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        threads = await self.channels_service.query_threads(
            project_id=UUID(request.state.project_id),
            #
            thread=body.thread,
            #
            windowing=body.windowing,
        )
        return ChannelThreadsResponse(count=len(threads), threads=threads)

    @intercept_exceptions()
    async def close_channel_thread(
        self,
        request: Request,
        *,
        thread_id: UUID,
    ) -> ChannelThreadResponse:
        await self._check(request, Permission.EDIT_CHANNELS)

        try:
            thread = await self.channels_service.close_thread(
                project_id=UUID(request.state.project_id),
                user_id=UUID(str(request.state.user_id)),
                #
                thread_id=thread_id,
            )
        except ChannelThreadNotFound as e:
            raise HTTPException(status_code=404, detail=e.message) from e

        return ChannelThreadResponse(count=1, thread=thread)

    # -----------------------------------------------------------------------
    # Inbox / outbox observability
    # -----------------------------------------------------------------------

    @intercept_exceptions()
    async def query_channel_inbox_events(
        self,
        request: Request,
        *,
        body: ChannelInboxEventQueryRequest,
    ) -> ChannelInboxEventsResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        events = await self.channels_service.query_inbox_events(
            project_id=UUID(request.state.project_id),
            #
            event=body.event,
            #
            windowing=body.windowing,
        )
        return ChannelInboxEventsResponse(count=len(events), events=events)

    @intercept_exceptions()
    async def query_channel_outbox_events(
        self,
        request: Request,
        *,
        body: ChannelOutboxEventQueryRequest,
    ) -> ChannelOutboxEventsResponse:
        await self._check(request, Permission.VIEW_CHANNELS)

        events = await self.channels_service.query_outbox_events(
            project_id=UUID(request.state.project_id),
            #
            event=body.event,
            #
            windowing=body.windowing,
        )
        return ChannelOutboxEventsResponse(count=len(events), events=events)

    # -----------------------------------------------------------------------
    # Agenta: the read route
    # -----------------------------------------------------------------------

    @intercept_exceptions()
    async def read_agenta_conversation(
        self,
        request: Request,
        *,
        id: UUID,
    ) -> AgentaConversationResponse:
        """The space's inbox log plus what the outbox posted back, merged and
        ordered by when each was written."""

        await self._check(request, Permission.VIEW_CHANNELS)

        project_id = UUID(request.state.project_id)

        space = await self.channels_service.fetch_space(
            project_id=project_id,
            space_id=id,
        )
        connection = (
            await self.channels_service.fetch_connection(
                project_id=project_id,
                connection_id=space.connection_id,
            )
            if space is not None
            else None
        )
        if space is None or connection is None or connection.channel != "agenta":
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Channel space not found",
            )

        inbox = await self.channels_service.query_inbox_events(
            project_id=project_id,
            event=ChannelInboxEventQuery(space_id=id),
        )
        threads = await self.channels_service.query_threads(
            project_id=project_id,
            thread=ChannelThreadQuery(space_id=id),
        )

        outbox = []
        for thread in threads:
            outbox.extend(
                await self.channels_service.query_outbox_events(
                    project_id=project_id,
                    event=ChannelOutboxEventQuery(thread_id=thread.id),
                )
            )

        items: List[AgentaConversationItem] = [
            AgentaConversationItem(
                id=event.id,
                direction="inbound",
                created_at=event.created_at,
                content=event.data.processed.content,
            )
            for event in inbox
        ] + [
            AgentaConversationItem(
                id=event.id,
                direction="outbound",
                created_at=event.created_at,
                content=(event.data.processed or {}).get("content", []),
            )
            for event in outbox
        ]
        _epoch = datetime.min.replace(tzinfo=timezone.utc)
        items.sort(key=lambda item: (item.created_at or _epoch, item.id))

        return AgentaConversationResponse(count=len(items), items=items)


def _human_user_id(request: Request) -> Optional[UUID]:
    """The person who makes the request: only a person activates a binding of their own
    private agent. None for an API key or a channel run credential."""

    return human_id(getattr(request.state, "principal", None))
