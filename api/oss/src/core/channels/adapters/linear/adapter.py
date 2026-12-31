import asyncio
from time import monotonic
from typing import Any, Dict, List, Optional, Tuple
from uuid import UUID

import httpx

from oss.src.core.channels.adapters.interface import ChannelAdapterInterface
from oss.src.core.channels.adapters.linear import manifest, mapping
from oss.src.core.channels.adapters.linear.capabilities import (
    fetch_linear_capabilities,
)
from oss.src.core.channels.adapters.linear.signature import verify_linear_signature
from oss.src.core.channels.dtos import (
    ChannelCapabilities,
    ChannelConnection,
    ChannelConnectionCreate,
    ChannelInboundEvent,
    ChannelKeyGrain,
    ChannelPerson,
    ChannelRequestContext,
    ChannelSetupDoc,
    ChannelSetupIdentity,
    ChannelSpaceCandidate,
)
from oss.src.core.channels.types import (
    ChannelConnectionIncomplete,
    ChannelConnectionVerificationFailed,
    ChannelCredentialRevoked,
    ChannelLocatorIncomplete,
    ChannelsError,
    ChannelSignatureInvalid,
)
from oss.src.core.channels.utils import compose_external_key
from oss.src.utils.env import env
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

_API_URL = "https://api.linear.app/graphql"
_TOKEN_URL = "https://api.linear.app/oauth/token"
# Never change or reorder this list for one connection only: a token request
# with other scopes revokes the app's tokens in every other process.
_TOKEN_SCOPE = "read,write,app:assignable,app:mentionable"
_HTTP_TIMEOUT_SECONDS = 10.0
_TOKEN_REFRESH_MARGIN_SECONDS = 300.0
_CACHE_MAX = 1024

# Linear marks a session unresponsive after 10 seconds without an activity.
_FIRST_ACTIVITY_TIMEOUT_SECONDS = 3.0
_PEOPLE_PAGE_SIZE = 100

_INSTALLATION_QUERY = """query Installation {
  viewer { id name }
  organization { id name urlKey }
}"""
_PEOPLE_QUERY = """query People($first: Int!, $after: String) {
  users(first: $first, after: $after) {
    nodes { id name displayName email active app guest }
    pageInfo { hasNextPage endCursor }
  }
}"""
_ACTIVITY_CREATE = """mutation ActivityCreate($input: AgentActivityCreateInput!) {
  agentActivityCreate(input: $input) { agentActivity { id } }
}"""

_DISCONNECTED = (
    "Disconnected. The agent still appears in Linear until an admin deletes its "
    "app in Linear's settings."
)


_VALUES_REJECTED = (
    "Linear rejected this client ID or client secret. Copy both again from the "
    "app's page in Linear."
)
_APP_GONE = "This app no longer exists in Linear. Connect a new app."
_OTHER_APP = (
    "This client secret belongs to another Linear app. Connect that app as a new "
    "connection."
)
_GRANT_OFF = "Turn on client credentials for this app in Linear, then try again."
_SCOPES_REFUSED = (
    "Linear did not let this app act as an agent. Ask a Linear admin to approve "
    "the app, then try again."
)
_CHECK_FAILED = "Could not check these values with Linear. Try again."

# The token errors that prove the stored values can never get a token again.
_REVOKED_ERRORS = frozenset({"invalid_secret", "invalid_client", "unauthorized_client"})
_TOKEN_ERROR_MESSAGES = {
    "invalid_secret": _VALUES_REJECTED,
    "invalid_client": _VALUES_REJECTED,
    "unauthorized_client": _GRANT_OFF,
    "invalid_scope": _SCOPES_REFUSED,
}


def _required(
    connection: ChannelConnection | ChannelConnectionCreate, field: str
) -> str:
    data = connection.data if isinstance(connection.data, dict) else {}
    return _required_value(data, field)


def _required_value(values: Dict[str, Any], field: str) -> str:
    value = values.get(field)
    if not isinstance(value, str) or not value.strip():
        raise ChannelConnectionIncomplete(channel="linear", field=field)
    return value.strip()


class LinearAdapter(ChannelAdapterInterface):
    """An agent the user registers as their own Linear app: the client ID, the
    client secret and the webhook signing secret. Agenta acts as the app with
    client credentials tokens, which it keeps in memory only.

    Not registered yet, so no route or screen reaches it."""

    channel = "linear"

    def __init__(self, *, http_client: Optional[httpx.AsyncClient] = None) -> None:
        self._client = http_client or httpx.AsyncClient(
            # A redirect would carry the app's credentials to another address.
            timeout=_HTTP_TIMEOUT_SECONDS,
            follow_redirects=False,
        )
        # connection id -> (credentials, access token, monotonic time to stop
        # using it). New credentials never use a token of the old ones.
        self._tokens: Dict[UUID, Tuple[Tuple[str, str], str, float]] = {}

    # --- declaration --- #

    async def fetch_capabilities(
        self, *, connection: Optional[ChannelConnection] = None
    ) -> ChannelCapabilities:
        return fetch_linear_capabilities()

    # --- setup --- #

    async def build_setup_document(
        self,
        *,
        request_url: str,
        identity: Optional[ChannelSetupIdentity] = None,
        locator: Optional[Dict[str, Any]] = None,
    ) -> Optional[ChannelSetupDoc]:
        return manifest.build_setup_document(request_url=request_url, identity=identity)

    async def verify_connection(
        self,
        *,
        connection: ChannelConnectionCreate,
        credentials: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Ask Linear for a token with these values, and read the app user and
        the workspace with it. Linear has no check for the signing secret, so
        a stored connection that gets only a new one makes no call."""

        credentials = credentials or {}
        is_stored = connection.external_key is not None
        if is_stored and "client_secret" not in credentials:
            _required_value(credentials, "signing_secret")
            return {}
        client_id = _required(connection, "client_id")
        client_secret = _required_value(credentials, "client_secret")
        if not is_stored or "signing_secret" in credentials:
            _required_value(credentials, "signing_secret")

        try:
            token = await self._request_token(
                client_id=client_id, client_secret=client_secret
            )
            installation = await self._graphql(
                token=token["access_token"], query=_INSTALLATION_QUERY, variables={}
            )
            viewer, organization = installation["viewer"], installation["organization"]
            discovered = {
                "client_id": client_id,
                "linear_organization_id": organization["id"],
                "linear_organization_name": organization["name"],
                "linear_url_key": organization["urlKey"],
                "app_user_id": viewer["id"],
                "application_name": viewer["name"],
            }
        except LinearTokenRefused as e:
            message = _TOKEN_ERROR_MESSAGES.get(e.error, _CHECK_FAILED)
            if is_stored and e.error == "invalid_client":
                # The client ID is fixed and it worked before.
                message = _APP_GONE
            raise ChannelConnectionVerificationFailed(
                channel=self.channel, message=message
            ) from e
        except (LinearApiError, httpx.HTTPError, KeyError, TypeError) as e:
            raise ChannelConnectionVerificationFailed(
                channel=self.channel, message=_CHECK_FAILED
            ) from e

        # The key, because a caller's edit can change `data` but never the key.
        key = compose_external_key(
            fetch_linear_capabilities(), ChannelKeyGrain.CONNECTION, discovered
        )
        if is_stored and key != connection.external_key:
            # A secret of another app: the row would name one app and act as another.
            raise ChannelConnectionVerificationFailed(
                channel=self.channel, message=_OTHER_APP
            )

        base_url = (env.agenta.api_url or "").rstrip("/")
        return {**discovered, "webhook_url": f"{base_url}/channels/linear/events/"}

    async def revoke_installation(
        self, *, connection: ChannelConnection
    ) -> Optional[str]:
        # The app belongs to the user, so only they can remove it.
        self._tokens.pop(connection.id, None)
        return _DISCONNECTED

    # --- ingress --- #

    def connection_locator(
        self, *, request: ChannelRequestContext
    ) -> Optional[Dict[str, Any]]:
        return mapping.connection_locator(mapping.parse_body(request.body))

    async def verify_signature(
        self, *, request: ChannelRequestContext, connection: ChannelConnection
    ) -> str:
        data = connection.data or {}
        try:
            verify_linear_signature(
                headers=request.headers,
                body=request.body,
                signing_secret=_required(connection, "signing_secret"),
            )
        except (ChannelSignatureInvalid, ChannelConnectionIncomplete) as e:
            # Linear cannot check this secret, so a wrong or missing one shows only
            # here. Both get the same answer: it names no connection.
            log.warning(
                "[CHANNELS] linear signature refused connection=%s", connection.id
            )
            raise ChannelSignatureInvalid(channel=self.channel) from e
        return _required_value(data.get("connection_locator") or {}, "app_user_id")

    async def parse_event(
        self,
        *,
        body: bytes,
        connection: Optional[ChannelConnection] = None,
        request: Optional[ChannelRequestContext] = None,
    ) -> Optional[ChannelInboundEvent]:
        return mapping.parse_event(mapping.parse_body(body))

    # --- egress --- #

    async def post_message(
        self,
        *,
        connection: ChannelConnection,
        locator: Dict[str, Any],
        content: List[Dict[str, Any]],
        idempotency_key: UUID,
    ) -> Dict[str, Any]:
        activity = mapping.build_activity(content)
        if activity is None:
            return {}
        return await self._post_activity(connection, locator, activity)

    async def edit_message(
        self,
        *,
        connection: ChannelConnection,
        external_locator: Dict[str, Any],
        content: List[Dict[str, Any]],
        idempotency_key: UUID,
    ) -> Dict[str, Any]:
        # The declaration says controls.update is false, so core never asks.
        raise NotImplementedError("Linear activities are posted, never edited.")

    async def post_received(
        self, *, connection: ChannelConnection, locator: Dict[str, Any]
    ) -> None:
        """One try with a short limit: the turn waits for this call, and the
        turn-start indicator shows the same text again."""

        await asyncio.wait_for(
            self._post_activity(connection, locator, mapping.THINKING_ACTIVITY),
            timeout=_FIRST_ACTIVITY_TIMEOUT_SECONDS,
        )

    async def post_step(
        self, *, connection: ChannelConnection, locator: Dict[str, Any], label: str
    ) -> None:
        await self._post_activity(connection, locator, mapping.step_activity(label))

    async def _post_activity(
        self,
        connection: ChannelConnection,
        locator: Dict[str, Any],
        activity: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Post it, and return the locator with the id of the new activity."""

        agent_session_id = locator.get("agent_session_id")
        if not agent_session_id:
            raise ChannelLocatorIncomplete(
                channel=self.channel, grain="reply", missing="agent_session_id"
            )
        data = await self._send(
            connection,
            query=_ACTIVITY_CREATE,
            variables={"input": {"agentSessionId": agent_session_id, **activity}},
        )
        created = (data.get("agentActivityCreate") or {}).get("agentActivity") or {}
        return {
            "linear_organization_id": locator.get("linear_organization_id"),
            "agent_session_id": agent_session_id,
            "message_id": created.get("id"),
        }

    # --- people, discovery and history --- #

    async def list_people(
        self, *, connection: ChannelConnection
    ) -> List[ChannelPerson]:
        people: List[ChannelPerson] = []
        after: Optional[str] = None
        while True:
            data = await self._send(
                connection,
                query=_PEOPLE_QUERY,
                variables={"first": _PEOPLE_PAGE_SIZE, "after": after},
            )
            people.extend(
                ChannelPerson(
                    id=user["id"],
                    name=user.get("name"),
                    username=user.get("displayName"),
                    email=user.get("email"),
                    is_guest=user.get("guest"),
                    source="directory",
                )
                for user in data["users"]["nodes"]
                if user.get("active") and not user.get("app")
            )
            page = data["users"]["pageInfo"]
            after = page.get("endCursor")
            if not page.get("hasNextPage") or not after:
                return people

    async def discover_spaces(
        self, *, connection: ChannelConnection
    ) -> List[ChannelSpaceCandidate]:
        # Spaces register on their first message.
        return []

    async def fetch_history(
        self, *, connection: ChannelConnection, locator: Dict[str, Any], limit: int
    ) -> List[ChannelInboundEvent]:
        raise NotImplementedError("Linear history is not read; backfill is off.")

    # --- the Linear API --- #

    async def _send(
        self, connection: ChannelConnection, *, query: str, variables: Dict[str, Any]
    ) -> Dict[str, Any]:
        """One GraphQL call. A 401 gets a new access token and one retry: the
        cached token may have been revoked before it expired."""

        token = await self._access_token(connection)
        try:
            return await self._graphql(token=token, query=query, variables=variables)
        except LinearApiError as e:
            if e.status_code != 401:
                raise
        token = await self._access_token(connection, refused=token)
        try:
            return await self._graphql(token=token, query=query, variables=variables)
        except LinearApiError as e:
            if e.status_code != 401:
                raise
            raise ChannelCredentialRevoked(
                channel=self.channel, detail="Linear refused a new access token"
            ) from e

    async def _graphql(
        self, *, token: str, query: str, variables: Dict[str, Any]
    ) -> Dict[str, Any]:
        response = await self._client.post(
            _API_URL,
            json={"query": query, "variables": variables},
            headers={"Authorization": f"Bearer {token}"},
        )
        body = _json_object(response)
        data = body.get("data")
        if response.is_error or body.get("errors") or not isinstance(data, dict):
            raise LinearApiError(http_status=response.status_code, body=body)
        return data

    async def _access_token(
        self, connection: ChannelConnection, *, refused: Optional[str] = None
    ) -> str:
        """The connection's cached access token, or a new one when it is
        within 5 minutes of expiry, was issued for other credentials, or is
        the token Linear just `refused`. Two sends that both miss the cache
        each ask for a token; Linear keeps both valid."""

        credentials = (
            _required(connection, "client_id"),
            _required(connection, "client_secret"),
        )
        cached = self._tokens.get(connection.id)
        if (
            cached
            and cached[0] == credentials
            and cached[1] != refused
            and monotonic() < cached[2]
        ):
            return cached[1]
        try:
            body = await self._request_token(
                client_id=credentials[0], client_secret=credentials[1]
            )
        except LinearTokenRefused as e:
            if e.error in _REVOKED_ERRORS:
                raise ChannelCredentialRevoked(
                    channel=self.channel, detail=str(e)
                ) from e
            raise
        except httpx.HTTPError as e:
            # Not an httpx error for the caller: nothing was posted yet, so
            # the outbox may retry.
            raise ChannelsError(f"linear: no access token ({type(e).__name__})") from e
        if len(self._tokens) >= _CACHE_MAX:
            self._tokens.clear()
        # Without a lifetime the token serves this call only.
        lifetime = float(body.get("expires_in") or 0)
        self._tokens[connection.id] = (
            credentials,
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
        body = _json_object(response)
        if response.is_success and body.get("access_token"):
            return body
        raise LinearTokenRefused(status_code=response.status_code, body=body)


def _json_object(response: httpx.Response) -> Dict[str, Any]:
    try:
        body = response.json()
    except ValueError:
        return {}
    return body if isinstance(body, dict) else {}


class LinearTokenRefused(ChannelsError):
    """Linear refused the client credentials request. Carries Linear's error
    code, never the secret. The caller decides what the code means."""

    def __init__(self, *, status_code: int, body: Dict[str, Any]):
        self.token_status = status_code
        self.error = str(body.get("error") or "unknown error")[:100]
        super().__init__(f"linear: token request refused ({status_code}): {self.error}")


# `extensions.type` of a GraphQL error, as the types of `@linear/sdk` name it.
_ERROR_TYPE_STATUS = {
    "authentication error": 401,
    "ratelimited": 429,
    "invalid input": 400,
    "user error": 400,
    "graphql error": 400,
    "forbidden": 400,
    "feature not accessible": 400,
    "usage limit exceeded": 400,
}
_ERROR_CODE_STATUS = {"AUTHENTICATION_ERROR": 401, "RATELIMITED": 429}


class LinearApiError(ChannelsError):
    """A GraphQL call that Linear refused, also when the HTTP status was 200.
    `status_code` is what the outbox classifies by. A cause it does not know is
    a 500: the activity may exist, so it is not posted again."""

    def __init__(self, *, http_status: int, body: Dict[str, Any]):
        errors = body.get("errors")
        first = errors[0] if isinstance(errors, list) and errors else {}
        first = first if isinstance(first, dict) else {}
        extensions = first.get("extensions")
        extensions = extensions if isinstance(extensions, dict) else {}
        self.status_code = (
            _ERROR_CODE_STATUS.get(str(extensions.get("code")))
            or _ERROR_TYPE_STATUS.get(str(extensions.get("type")).lower())
            or (400 if extensions.get("userError") is True else None)
            or (http_status if http_status >= 400 else 500)
        )
        super().__init__(
            f"linear: API error ({self.status_code}): "
            f"{str(first.get('message') or 'no detail')[:300]}"
        )
