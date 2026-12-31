from typing import Any, Dict, Optional

import httpx

from oss.src.utils.logging import get_module_logger

from oss.src.core.gateway.connections.dtos import (
    ConnectionRefreshResponse,
    ConnectionRequest,
    ConnectionResponse,
    ConnectionStatusResponse,
)
from oss.src.core.gateway.connections.interfaces import ConnectionsGatewayInterface
from oss.src.core.gateway.connections.exceptions import AdapterError
from oss.src.core.gateway.providers.composio.client import (
    composio_http_client,
    path_segment,
)
from oss.src.core.gateway.providers.composio.errors import composio_error_detail
from oss.src.core.gateway.providers.composio.projects import ComposioProjects
from oss.src.core.gateway.scope import PROVIDER_PROJECT_ID_KEY, ProviderScope
from oss.src.utils.env import env


log = get_module_logger(__name__)


def _is_no_auth_toolkit(toolkit: Dict[str, Any]) -> bool:
    """A toolkit needs no auth when every auth_config_details entry is NO_AUTH.

    Composio's GET /toolkits/{slug} reports a single ``{"mode": "NO_AUTH"}`` entry
    for toolkits like ``codeinterpreter`` and the ``composio`` meta-toolkit.
    """
    details = toolkit.get("auth_config_details") or []
    if not details:
        return False
    return all((detail.get("mode") or "").upper() == "NO_AUTH" for detail in details)


def _unmanaged_dcr_auth_scheme(toolkit: Dict[str, Any]) -> Optional[str]:
    """Return Composio's DCR mode when the toolkit has no managed OAuth app."""
    if toolkit.get("composio_managed_auth_schemes"):
        return None
    for detail in toolkit.get("auth_config_details") or []:
        mode = detail.get("mode") or ""
        if mode.upper() == "DCR_OAUTH":
            return mode
    return None


def _auth_modes(toolkit: Dict[str, Any]) -> set:
    """Every auth mode this toolkit offers, from either shape Composio returns.

    The LISTING (``GET /toolkits``) names them as plain strings in ``auth_schemes``; the
    DETAIL (``GET /toolkits/{slug}``) names them as ``auth_config_details[].mode``. The
    connect flow reads detail and the catalog filter reads listing, so both must reach
    the same verdict about one toolkit.
    """
    modes = {str(s).strip().upper() for s in (toolkit.get("auth_schemes") or []) if s}
    for detail in toolkit.get("auth_config_details") or []:
        mode = (detail.get("mode") or "").strip().upper()
        if mode:
            modes.add(mode)
    return modes


# The schemes some branch of `initiate_connection` below can name in an auth config.
# Extend this in the SAME change that adds a branch:
#
#   NO_AUTH                       the no-auth branch, which creates no auth config
#   API_KEY, BASIC, BEARER_TOKEN  the `auth_scheme == "api_key"` branch, which picks the
#                                 first NON-OAuth mode and lets the person supply the
#                                 credential
#   OAUTH2, OAUTH1                Composio's managed app, or a bring-your-own-app branch
#                                 once one exists
#   DCR_OAUTH                     the unmanaged-DCR branch
#
# S2S_OAUTH2 and SAML are absent on purpose: they read as OAuth to the api_key branch,
# which therefore skips them and falls back to naming API_KEY — and a toolkit that does
# not offer API_KEY rejects that. No branch can build a working config for them.
CONNECTABLE_AUTH_SCHEMES = frozenset(
    {"NO_AUTH", "API_KEY", "BASIC", "BEARER_TOKEN", "OAUTH1", "OAUTH2", "DCR_OAUTH"}
)


def can_connect_toolkit(toolkit: Dict[str, Any]) -> bool:
    """Whether any branch of `initiate_connection` can build this toolkit's auth config.

    Fail-closed, and deliberately NOT a prediction that the connection will succeed. An
    unmanaged OAuth toolkit passes here and still fails today for want of a
    bring-your-own-app branch; hiding those would remove mainstream products over a gap
    whose fix is to add the branch, not to shrink the catalog. What this excludes is the
    narrower case of a toolkit whose every scheme no branch can even name, which a person
    can never finish connecting however the flow is fixed around it.
    """
    if toolkit.get("no_auth") or _is_no_auth_toolkit(toolkit):
        return True
    if _auth_modes(toolkit) & CONNECTABLE_AUTH_SCHEMES:
        return True
    # A managed app is Composio's own, so it works whatever the scheme is called.
    return bool(toolkit.get("composio_managed_auth_schemes"))


class ComposioConnectionsAdapter(ConnectionsGatewayInterface):
    """Composio V3 connection auth adapter — uses httpx directly (no SDK).

    Holds the four auth verbs (initiate / status / refresh / revoke) behind
    ``ConnectionsGatewayInterface``. Catalog and tool execution stay on the
    tools adapter.
    """

    def __init__(
        self,
        *,
        projects: ComposioProjects,
        api_url: Optional[str] = None,
    ):
        # Every verb here touches a connected account, so every request carries the key
        # `projects` gives for its scope. The adapter holds no key of its own.
        self.projects = projects
        self.api_url = (api_url or env.composio.api_url).rstrip("/")
        # Shared client — one connection pool for the adapter's lifetime.
        # Call close() on shutdown (wired in entrypoints/routers.py lifespan).
        self._client = composio_http_client()

    async def close(self) -> None:
        """Close the shared HTTP client and release connection pool resources."""
        await self._client.aclose()

    @staticmethod
    def _headers(api_key: str) -> Dict[str, str]:
        return {
            "x-api-key": api_key,
            "Content-Type": "application/json",
        }

    async def _get(
        self,
        path: str,
        *,
        api_key: str,
        params: Optional[Dict[str, Any]] = None,
    ) -> Any:
        resp = await self._client.get(
            f"{self.api_url}{path}",
            headers=self._headers(api_key),
            params=params,
        )
        resp.raise_for_status()
        return resp.json()

    async def _post(
        self,
        path: str,
        *,
        api_key: str,
        json: Optional[Dict[str, Any]] = None,
    ) -> Any:
        resp = await self._client.post(
            f"{self.api_url}{path}",
            headers=self._headers(api_key),
            json=json or {},
        )
        if not resp.is_success:
            log.error("Composio POST %s → %s", path, resp.status_code)
        resp.raise_for_status()
        return resp.json()

    async def _delete(self, path: str, *, api_key: str) -> bool:
        resp = await self._client.delete(
            f"{self.api_url}{path}",
            headers=self._headers(api_key),
        )
        resp.raise_for_status()
        return True

    # -----------------------------------------------------------------------
    # Connections
    # -----------------------------------------------------------------------

    async def initiate_connection(
        self,
        *,
        request: ConnectionRequest,
        scope: ProviderScope,
    ) -> ConnectionResponse:
        user_id = request.user_id
        integration_key = request.integration_key
        auth_scheme = request.auth_scheme
        callback_url = request.callback_url

        # The organization's own project (made on first use when project_per_organization
        # is on), after the check that `user_id` is this organization's. Checked before
        # anything is made at Composio, the organization's project included.
        # Step 1: validate the toolkit exists and get its auth scheme info.
        try:
            toolkit_segment = path_segment(integration_key)
            credentials = await self.projects.credentials(
                scope=scope, provider_user_id=user_id
            )
            api_key = credentials.api_key
            toolkit = await self._get(f"/toolkits/{toolkit_segment}", api_key=api_key)
        except httpx.HTTPStatusError as e:
            if e.response.status_code == 404:
                raise AdapterError(
                    provider_key="composio",
                    operation="initiate_connection.validate_toolkit",
                    detail=f"Integration '{integration_key}' not found",
                ) from e
            raise AdapterError(
                provider_key="composio",
                operation="initiate_connection.validate_toolkit",
                detail=composio_error_detail(e),
            ) from e
        except httpx.HTTPError as e:
            raise AdapterError(
                provider_key="composio",
                operation="initiate_connection.validate_toolkit",
                detail=composio_error_detail(e),
            ) from e

        # Step 2: create an auth config for this integration.
        # API keys and unmanaged DCR OAuth use the provider's exact custom scheme.
        # Other OAuth toolkits use Composio's managed app.
        log.info(
            "initiate_connection: integration_key=%s auth_scheme=%r",
            integration_key,
            auth_scheme,
        )

        # No-auth toolkits (e.g. codeinterpreter) reject auth-config creation with a
        # 400. They need neither an auth config nor a connected account — their tools
        # execute directly. Return a marked connection the service persists as valid.
        if _is_no_auth_toolkit(toolkit):
            no_auth_data: Dict[str, Any] = {"no_auth": True}
            if credentials.provider_project_id:
                no_auth_data[PROVIDER_PROJECT_ID_KEY] = credentials.provider_project_id
            return ConnectionResponse(
                provider_connection_id="",
                redirect_url=None,
                connection_data=no_auth_data,
            )

        dcr_auth_scheme = _unmanaged_dcr_auth_scheme(toolkit)
        if auth_scheme == "api_key":
            # Derive Composio authScheme from toolkit's auth_config_details.
            # Fall back to "API_KEY" as the common default.
            composio_auth_scheme = "API_KEY"
            for detail in toolkit.get("auth_config_details") or []:
                mode = detail.get("mode", "")
                if mode and "oauth" not in mode.lower():
                    composio_auth_scheme = mode
                    break

            auth_config_body: Dict[str, Any] = {
                "type": "use_custom_auth",
                "authScheme": composio_auth_scheme,
            }
        elif dcr_auth_scheme:
            auth_config_body = {
                "type": "use_custom_auth",
                "authScheme": dcr_auth_scheme,
            }
        else:
            auth_config_body = {"type": "use_composio_managed_auth"}

        auth_configs_payload = {
            "toolkit": {"slug": integration_key},
            "auth_config": auth_config_body,
        }
        log.info(
            "initiate_connection: POST /auth_configs payload=%s", auth_configs_payload
        )

        try:
            auth_config_result = await self._post(
                "/auth_configs",
                api_key=api_key,
                json=auth_configs_payload,
            )
        except httpx.HTTPError as e:
            raise AdapterError(
                provider_key="composio",
                operation="initiate_connection.create_auth_config",
                detail=composio_error_detail(e),
            ) from e

        auth_config_id = (auth_config_result.get("auth_config") or {}).get("id")
        if not auth_config_id:
            raise AdapterError(
                provider_key="composio",
                operation="initiate_connection.create_auth_config",
                detail=f"No auth_config_id in response for integration '{integration_key}'",
            )

        log.info(
            "initiate_connection: integration_key=%s auth_config_id=%s",
            integration_key,
            auth_config_id,
        )

        # Step 3: initiate connected account link.
        payload: Dict[str, Any] = {
            "user_id": user_id,
            "auth_config_id": auth_config_id,
        }
        if callback_url:
            payload["callback_url"] = callback_url

        try:
            result = await self._post(
                "/connected_accounts/link", api_key=api_key, json=payload
            )
        except httpx.HTTPError as e:
            raise AdapterError(
                provider_key="composio",
                operation="initiate_connection",
                detail=composio_error_detail(e),
            ) from e

        provider_connection_id = result.get("connected_account_id", "")
        redirect_url = result.get("redirect_url")

        connection_data: Dict[str, Any] = {
            "connected_account_id": provider_connection_id,
            "auth_config_id": auth_config_id,
        }
        if redirect_url:
            connection_data["redirect_url"] = redirect_url
        if credentials.provider_project_id:
            connection_data[PROVIDER_PROJECT_ID_KEY] = credentials.provider_project_id

        return ConnectionResponse(
            provider_connection_id=provider_connection_id,
            redirect_url=redirect_url,
            connection_data=connection_data,
        )

    async def get_connection_status(
        self,
        *,
        provider_connection_id: str,
        scope: ProviderScope,
    ) -> ConnectionStatusResponse:
        try:
            account_segment = path_segment(provider_connection_id)
            credentials = await self.projects.credentials(scope=scope)
            result = await self._get(
                f"/connected_accounts/{account_segment}",
                api_key=credentials.api_key,
            )
        except httpx.HTTPError as e:
            raise AdapterError(
                provider_key="composio",
                operation="get_connection_status",
                detail=composio_error_detail(e),
            ) from e

        return ConnectionStatusResponse(
            status=result.get("status"),
            is_valid=result.get("status") == "ACTIVE",
        )

    async def refresh_connection(
        self,
        *,
        provider_connection_id: str,
        force: bool = False,
        callback_url: Optional[str] = None,
        integration_key: Optional[str] = None,
        user_id: Optional[str] = None,
        auth_scheme: Optional[str] = None,
        scope: ProviderScope,
    ) -> ConnectionRefreshResponse:
        # For Composio OAuth flows, "refresh" means re-initiating the auth link.
        # The provider does not expose a token-refresh endpoint for OAuth connections,
        # so we create a new connected_accounts/link which the user must re-authorize.
        # The row's own auth_scheme is kept: re-initiating an api_key connection as
        # managed OAuth 404s on toolkits that have no managed OAuth config.
        # The new link goes where a new connection of the organization goes, so a
        # connection made in the shared project moves to the organization's own project
        # when its owner links it again.
        if integration_key and user_id:
            result = await self.initiate_connection(
                request=ConnectionRequest(
                    user_id=user_id,
                    integration_key=integration_key,
                    auth_scheme=auth_scheme,
                    callback_url=callback_url,
                ),
                scope=ProviderScope(organization_id=scope.organization_id),
            )
            return ConnectionRefreshResponse(
                id=result.provider_connection_id,
                redirect_url=result.redirect_url,
                auth_config_id=result.connection_data.get("auth_config_id"),
                is_valid=False,  # Re-auth pending until callback fires
                provider_project_id=result.connection_data.get(PROVIDER_PROJECT_ID_KEY),
            )

        payload: Dict[str, Any] = {}
        if callback_url:
            payload["callback_url"] = callback_url

        try:
            account_segment = path_segment(provider_connection_id)
            credentials = await self.projects.credentials(scope=scope)
            result = await self._post(
                f"/connected_accounts/{account_segment}/refresh",
                api_key=credentials.api_key,
                json=payload,
            )
        except httpx.HTTPError as e:
            raise AdapterError(
                provider_key="composio",
                operation="refresh_connection",
                detail=composio_error_detail(e),
            ) from e

        return ConnectionRefreshResponse(
            status=result.get("status"),
            is_valid=result.get("status") == "ACTIVE",
            redirect_url=result.get("redirect_url"),
            provider_project_id=credentials.provider_project_id,
        )

    async def revoke_connection(
        self,
        *,
        provider_connection_id: str,
        scope: ProviderScope,
    ) -> bool:
        try:
            account_segment = path_segment(provider_connection_id)
            credentials = await self.projects.credentials(scope=scope)
            return await self._delete(
                f"/connected_accounts/{account_segment}",
                api_key=credentials.api_key,
            )
        except httpx.HTTPError as e:
            raise AdapterError(
                provider_key="composio",
                operation="revoke_connection",
                detail=composio_error_detail(e),
            ) from e
