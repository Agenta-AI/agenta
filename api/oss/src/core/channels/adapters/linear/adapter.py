from time import monotonic
from typing import Any, Dict, Optional, Tuple
from uuid import UUID

import httpx

from oss.src.core.channels.adapters.interface import ChannelAdapterInterface
from oss.src.core.channels.adapters.linear.capabilities import (
    fetch_linear_capabilities,
)
from oss.src.core.channels.dtos import (
    ChannelCapabilities,
    ChannelConnection,
    ChannelConnectionCreate,
)
from oss.src.core.channels.types import (
    ChannelConnectionIncomplete,
    ChannelCredentialRevoked,
    ChannelsError,
)

_API_URL = "https://api.linear.app/graphql"
_TOKEN_URL = "https://api.linear.app/oauth/token"
# Never change or reorder this list for one connection only: a token request
# with other scopes revokes the app's tokens in every other process.
_TOKEN_SCOPE = "read,write,app:assignable,app:mentionable"
_HTTP_TIMEOUT_SECONDS = 10.0
_TOKEN_REFRESH_MARGIN_SECONDS = 300.0
_CACHE_MAX = 1024

_DISCONNECTED = (
    "Disconnected. The agent still appears in Linear until an admin deletes its "
    "app in Linear's settings."
)


def _required(
    connection: ChannelConnection | ChannelConnectionCreate, field: str
) -> str:
    data = connection.data if isinstance(connection.data, dict) else {}
    value = data.get(field)
    if not isinstance(value, str) or not value.strip():
        raise ChannelConnectionIncomplete(channel="linear", field=field)
    return value.strip()


class LinearAdapter(ChannelAdapterInterface):
    """An agent the user registers as their own Linear app: the client ID, the
    client secret and the webhook signing secret. Agenta acts as the app with
    client credentials tokens, which it keeps in memory only.

    Not registered yet, and abstract until setup, inbound events and delivery
    are written."""

    channel = "linear"

    def __init__(self, *, http_client: Optional[httpx.AsyncClient] = None) -> None:
        self._client = http_client or httpx.AsyncClient(timeout=_HTTP_TIMEOUT_SECONDS)
        # connection id -> (access token, monotonic time to stop using it)
        self._tokens: Dict[UUID, Tuple[str, float]] = {}

    # --- declaration --- #

    async def fetch_capabilities(
        self, *, connection: Optional[ChannelConnection] = None
    ) -> ChannelCapabilities:
        return fetch_linear_capabilities()

    # --- setup --- #

    async def revoke_installation(
        self, *, connection: ChannelConnection
    ) -> Optional[str]:
        # The app belongs to the user, so only they can remove it.
        self._tokens.pop(connection.id, None)
        return _DISCONNECTED

    # --- the Linear API --- #

    async def _send(
        self, connection: ChannelConnection, *, query: str, variables: Dict[str, Any]
    ) -> httpx.Response:
        """One GraphQL call. A 401 gets a new access token and one retry: the
        cached token may have been revoked before it expired."""

        token = await self._access_token(connection)
        for renewed in (False, True):
            response = await self._client.post(
                _API_URL,
                json={"query": query, "variables": variables},
                headers={"Authorization": f"Bearer {token}"},
            )
            if response.status_code != 401:
                return response
            if not renewed:
                token = await self._access_token(connection, refused=token)
        raise ChannelCredentialRevoked(
            channel=self.channel, detail="Linear refused a new access token"
        )

    async def _access_token(
        self, connection: ChannelConnection, *, refused: Optional[str] = None
    ) -> str:
        """The connection's cached access token, or a new one when it is
        within 5 minutes of expiry or is the token Linear just `refused`.
        Two sends that both miss the cache each ask for a token; Linear keeps
        both valid."""

        cached = self._tokens.get(connection.id)
        if cached and cached[0] != refused and monotonic() < cached[1]:
            return cached[0]
        body = await self._request_token(
            client_id=_required(connection, "client_id"),
            client_secret=_required(connection, "client_secret"),
        )
        if len(self._tokens) >= _CACHE_MAX:
            self._tokens.clear()
        # Without a lifetime the token serves this call only.
        lifetime = float(body.get("expires_in") or 0)
        self._tokens[connection.id] = (
            body["access_token"],
            monotonic() + lifetime - _TOKEN_REFRESH_MARGIN_SECONDS,
        )
        return body["access_token"]

    async def _request_token(
        self, *, client_id: str, client_secret: str
    ) -> Dict[str, Any]:
        """The client credentials request. Raises LinearTokenRefused when
        Linear answers with an error, httpx.HTTPError when it does not
        answer."""

        response = await self._client.post(
            _TOKEN_URL,
            data={
                "grant_type": "client_credentials",
                "client_id": client_id,
                "client_secret": client_secret,
                "scope": _TOKEN_SCOPE,
            },
        )
        try:
            body = response.json()
        except ValueError:
            body = None
        body = body if isinstance(body, dict) else {}
        if response.is_success and body.get("access_token"):
            return body
        raise LinearTokenRefused(status_code=response.status_code, body=body)


class LinearTokenRefused(ChannelsError):
    """Linear refused the client credentials request. Carries Linear's error
    code, never the secret. The caller decides what the code means."""

    def __init__(self, *, status_code: int, body: Dict[str, Any]):
        self.token_status = status_code
        self.error = str(body.get("error") or "unknown error")[:100]
        super().__init__(f"linear: token request refused ({status_code}): {self.error}")
