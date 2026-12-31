"""Linear's token endpoint and GraphQL API, and the recorded event bodies with
invented names and ids."""

import copy
import hashlib
import hmac
import json
from pathlib import Path
from urllib.parse import parse_qsl
from uuid import uuid4

import httpx

from oss.src.core.channels.adapters.linear.adapter import LinearAdapter
from oss.src.core.channels.dtos import ChannelConnection, ChannelRequestContext

SIGNING_SECRET = "invented-signing-secret"
_PAYLOADS = json.loads((Path(__file__).parent / "payloads.json").read_text())
ORGANIZATION_ID = _PAYLOADS["mention"]["organizationId"]
APP_USER_ID = _PAYLOADS["mention"]["appUserId"]
LOCATOR = {"linear_organization_id": ORGANIZATION_ID, "agent_session_id": "session"}


def payload(name):
    return copy.deepcopy(_PAYLOADS[name])


def signed_request(body, *, secret=SIGNING_SECRET):
    raw = body if isinstance(body, bytes) else json.dumps(body).encode()
    signature = hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    return ChannelRequestContext(
        headers={"linear-signature": signature},
        path="/channels/linear/events/",
        body=raw,
    )


def connection(**data):
    return ChannelConnection(
        id=uuid4(),
        slug="acme",
        channel="linear",
        external_key=uuid4(),
        data={
            "connection_locator": {
                "linear_organization_id": ORGANIZATION_ID,
                "app_user_id": APP_USER_ID,
            },
            "client_id": "client",
            "client_secret": "secret-value",
            "signing_secret": SIGNING_SECRET,
            **data,
        },
    )


class FakeLinear:
    """Issues numbered tokens and accepts only the ones in `valid`."""

    def __init__(self):
        self.token_requests = []
        self.calls = []
        self.activities = []
        self.valid = {"token-1", "token-2"}
        self.expires_in = 2592000
        self.token_error = None
        self.token_status = 400
        self.api_error = None  # (HTTP status, extensions of the GraphQL error)
        self.user_pages = [[]]

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/oauth/token":
            self.token_requests.append(dict(parse_qsl(request.content.decode())))
            if self.token_error:
                return httpx.Response(self.token_status, json=self.token_error)
            token = f"token-{len(self.token_requests)}"
            return httpx.Response(
                200, json={"access_token": token, "expires_in": self.expires_in}
            )
        token = request.headers["Authorization"].removeprefix("Bearer ")
        self.calls.append(token)
        if token not in self.valid:
            return self._error(401, {"code": "AUTHENTICATION_ERROR"})
        if self.api_error:
            return self._error(*self.api_error)
        return httpx.Response(200, json={"data": self._data(request)})

    @staticmethod
    def _error(status, extensions):
        return httpx.Response(
            status, json={"errors": [{"message": "refused", "extensions": extensions}]}
        )

    def _data(self, request):
        body = json.loads(request.content)
        variables = body["variables"]
        if "agentActivityCreate" in body["query"]:
            self.activities.append(variables["input"])
            return {
                "agentActivityCreate": {
                    "agentActivity": {"id": f"activity-{len(self.activities)}"}
                }
            }
        if "users(" in body["query"]:
            page = int(variables["after"] or 0)
            return {
                "users": {
                    "nodes": self.user_pages[page],
                    "pageInfo": {
                        "hasNextPage": page + 1 < len(self.user_pages),
                        "endCursor": str(page + 1),
                    },
                }
            }
        return {
            "viewer": {"id": APP_USER_ID, "name": "Triage helper"},
            "organization": {
                "id": ORGANIZATION_ID,
                "name": "Acme",
                "urlKey": "acme",
            },
        }


def adapter_for(linear):
    return LinearAdapter(
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(linear))
    )
