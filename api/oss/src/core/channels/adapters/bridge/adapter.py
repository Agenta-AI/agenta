import json
from typing import Any, Dict, List, Optional
from uuid import UUID

import httpx

from oss.src.core.channels.adapters.bridge.envelope import (
    build_delivery_command,
    parse_inbound_envelope,
)
from oss.src.core.channels.adapters.bridge.receipt import (
    BridgeDeliveryFailed,
    read_delivery_response,
)
from oss.src.core.channels.adapters.bridge.signature import (
    sign_outbound,
    verify_bridge_signature,
)
from oss.src.core.channels.adapters.interface import ChannelAdapterInterface
from oss.src.core.channels.adapters.normalise import normalise_capabilities
from oss.src.core.channels.dtos import (
    ChannelCapabilities,
    ChannelConnection,
    ChannelIdentity,
    ChannelInboundEvent,
    ChannelKeyGrain,
    ChannelRequestContext,
    ChannelSetupDoc,
    ChannelSetupIdentity,
    ChannelSpaceCandidate,
)
from oss.src.core.channels.types import (
    ChannelSetupFieldInvalid,
    ChannelSignatureInvalid,
    ChannelsError,
)
from oss.src.core.gateways.egress import (
    EgressRefusedError,
    egress_client,
    open_egress,
    validate_egress_url_format,
)

_DELIVER_TIMEOUT_SECONDS = 10.0

# The CHANNEL-level declaration: which bridge is connecting cannot decide
# which field identifies it, so CONNECTION-grain identity is fixed here,
# never read off a per-bridge bridge.hello. Also degrades a connection with
# no recorded hello rather than raising.
_DEFAULT_CAPABILITIES = ChannelCapabilities(
    channel="bridge",
    identity=ChannelIdentity(keys={ChannelKeyGrain.CONNECTION: ["source"]}),
)


def _bridge_secret(connection: ChannelConnection) -> str:
    data = connection.data if isinstance(connection.data, dict) else {}
    secret = data.get("signing_secret")
    if not secret:
        raise ChannelSignatureInvalid(channel="bridge")
    return secret


def _bridge_url(connection: ChannelConnection) -> str:
    data = connection.data if isinstance(connection.data, dict) else {}
    url = data.get("delivery_url")
    if not url:
        raise BridgeDeliveryFailed(reason="connection has no delivery_url")
    return url


class BridgeDeliveryBlocked(ChannelsError):
    """The egress guard stopped a delivery before anything was sent. A blocked
    target is blocked again on a retry, so it carries `status_code` 400 and
    the outbox reads it as a refusal. A DNS miss or a busy resolver may pass
    later, so it carries no status code and stays retryable."""

    def __init__(self, *, reason: str, retryable: bool):
        super().__init__(f"bridge: delivery blocked ({reason})")
        self.reason = reason
        if not retryable:
            self.status_code = 400


def validate_bridge_delivery_url(data: Optional[Dict[str, Any]]) -> None:
    """Validate `data["delivery_url"]` at save time under the gateway egress
    policy (`validate_egress_url_format`), matching what `BridgeAdapter._deliver`
    enforces via `open_egress` at send time. Raises `ChannelSetupFieldInvalid`."""
    if not isinstance(data, dict) or "delivery_url" not in data:
        return
    url = data.get("delivery_url")
    if url is None:
        return
    if not isinstance(url, str):
        raise ChannelSetupFieldInvalid(
            channel="bridge",
            field="delivery_url",
            message="connection.data.delivery_url is invalid: URL must be a string.",
        )
    try:
        validate_egress_url_format(url, label="URL")
    except ValueError as exc:
        raise ChannelSetupFieldInvalid(
            channel="bridge",
            field="delivery_url",
            message=f"connection.data.delivery_url is invalid: {exc}",
        ) from exc


def _declared_source(connection: ChannelConnection) -> str:
    """The bare `source` this connection was registered under -- the one field
    the bridge declares as its identity, read from the recorded locator."""

    data = connection.data if isinstance(connection.data, dict) else {}
    locator = data.get("connection_locator")
    if not isinstance(locator, dict):
        return ""
    return str(locator.get("source") or "")


class BridgeAdapter(ChannelAdapterInterface):
    """ChannelAdapterInterface reached over HTTP instead of a process call.
    Every registration shares this one class -- the specific bridge's
    identity lives on the connection's own data, never as a subclass or a
    per-bridge branch here."""

    channel = "bridge"

    def __init__(self, *, http_client: Optional[httpx.AsyncClient] = None) -> None:
        # A caller (every test) passes a client to install its transport. Only
        # the transport is adopted. Each delivery opens its own client: the
        # pinned URL names the checked address, and a pool keyed on that address
        # would reuse one bridge host's TLS connection for another host that
        # resolves to the same address.
        self._transport: Optional[httpx.AsyncBaseTransport] = getattr(
            http_client, "_transport", None
        )

    # --- declaration --- #

    async def fetch_capabilities(
        self, *, connection: Optional[ChannelConnection] = None
    ) -> ChannelCapabilities:
        """No fixed declaration exists -- each bridge is a different
        platform, so this reads the connection's own recorded bridge.hello
        rather than a class-level constant, which is what let two bridges
        share one declaration."""

        data = (
            connection.data if connection and isinstance(connection.data, dict) else {}
        )
        raw = data.get("capabilities")
        if not raw:
            return _DEFAULT_CAPABILITIES

        merged = dict(raw)
        merged.setdefault("channel", "bridge")
        return normalise_capabilities(merged)

    # --- setup --- #

    async def build_setup_document(
        self,
        *,
        request_url: str,
        identity: Optional[ChannelSetupIdentity] = None,
        locator: Optional[Dict[str, Any]] = None,
    ) -> Optional[ChannelSetupDoc]:
        """The GET path only -- reachable any number of times, so it must be
        structurally incapable of leaking the secret, not merely trusted not
        to. Never reads `connection.data`, even though a hydrated connection
        carries the secret there: this method is never handed a connection at
        all, unlike `fetch_capabilities`."""

        content = (
            f"Inbound URL: {request_url}\n\n"
            "The signing secret for this connection was shown once, at "
            "creation, and is not shown again here. If it was lost, rotate "
            "the connection's credentials to mint a new one."
        )
        return ChannelSetupDoc(format="text", content=content)

    # --- ingress --- #

    def connection_locator(
        self, *, request: ChannelRequestContext
    ) -> Optional[Dict[str, Any]]:
        claimed_source = _parse_json(request.body).get("source")
        return {"source": _bare_source(claimed_source)} if claimed_source else None

    async def verify_signature(
        self, *, request: ChannelRequestContext, connection: ChannelConnection
    ) -> str:
        lowered = {k.lower(): v for k, v in request.headers.items()}
        verify_bridge_signature(
            headers=lowered,
            body=request.body,
            secret=_bridge_secret(connection),
            channel=self.channel,
        )

        declared_source = _declared_source(connection)

        # The credential resolves identity; `source` is a required
        # cross-check on the self-asserted claim in the signed body. A
        # mismatch gets the same refusal as a bad signature -- no detail on
        # which side disagreed, so neither a credential nor a source value
        # can be enumerated by probing this path.
        payload = _parse_json(request.body)
        claimed_source = payload.get("source")
        if claimed_source is None or not _source_matches(
            claimed_source, declared_source
        ):
            raise ChannelSignatureInvalid(channel=self.channel)

        return declared_source

    async def parse_event(
        self,
        *,
        body: bytes,
        connection: Optional[ChannelConnection] = None,
        request: Optional[ChannelRequestContext] = None,
    ) -> Optional[ChannelInboundEvent]:
        payload = _parse_json(body)
        return parse_inbound_envelope(payload)

    # --- egress --- #

    async def post_message(
        self,
        *,
        connection: ChannelConnection,
        locator: Dict[str, Any],
        content: List[Dict[str, Any]],
        idempotency_key: UUID,
    ) -> Dict[str, Any]:
        return await self._deliver(
            connection=connection,
            locator=locator,
            content=content,
            idempotency_key=idempotency_key,
            edit=False,
        )

    async def edit_message(
        self,
        *,
        connection: ChannelConnection,
        external_locator: Dict[str, Any],
        content: List[Dict[str, Any]],
        idempotency_key: UUID,
    ) -> Dict[str, Any]:
        return await self._deliver(
            connection=connection,
            locator=external_locator,
            content=content,
            idempotency_key=idempotency_key,
            edit=True,
        )

    # --- discovery --- #

    async def discover_spaces(
        self, *, connection: ChannelConnection
    ) -> List[ChannelSpaceCandidate]:
        # No wire message exists for discovery -- a bridge author configures
        # spaces on their own side, not through a pick-list we cannot fetch.
        return []

    # --- history --- #

    async def fetch_history(
        self, *, connection: ChannelConnection, locator: Dict[str, Any], limit: int
    ) -> List[ChannelInboundEvent]:
        # No wire message exists for backfill either; a bridge declares
        # fill.backfill.supported=False and this is never reached in practice.
        return []

    # --- internals --- #

    async def _deliver(
        self,
        *,
        connection: ChannelConnection,
        locator: Dict[str, Any],
        content: List[Dict[str, Any]],
        idempotency_key: UUID,
        edit: bool,
    ) -> Dict[str, Any]:
        command = build_delivery_command(
            idempotency_key=str(idempotency_key),
            locator=locator,
            content=content,
            edit=edit,
        )
        body = json.dumps(command).encode("utf-8")
        headers = sign_outbound(secret=_bridge_secret(connection), body=body)
        url = _bridge_url(connection)

        try:
            target = await open_egress(
                url,
                above_caller={**headers, "content-type": "application/json"},
            )
        except EgressRefusedError as exc:
            raise BridgeDeliveryBlocked(
                reason=exc.relay_detail,
                retryable=exc.saturated or exc.unresolvable,
            ) from exc

        async with egress_client(
            timeout=_DELIVER_TIMEOUT_SECONDS, transport=self._transport
        ) as client:
            response = await client.post(
                target.url,
                content=body,
                headers=target.headers,
                extensions=target.extensions,
            )
            response.raise_for_status()
            payload = response.json()

        return read_delivery_response(payload)


def build_bridge_create_document(*, request_url: str, secret: str) -> ChannelSetupDoc:
    """The one-time document the create route attaches to its own response --
    the only place this plaintext is ever returned. Not a
    `ChannelAdapterInterface` method: widening the shared interface to accept
    a secret would hand every other adapter a parameter that means "leak
    this". Called from the create path only, never from
    `build_setup_document` (the GET path) or from anywhere that re-reads a
    stored secret."""

    content = (
        f"AGENTA_BRIDGE_URL={request_url}\nAGENTA_BRIDGE_SIGNING_SECRET={secret}\n"
    )
    return ChannelSetupDoc(
        format="text",
        content=content,
        filename="agenta-bridge.env",
    )


def _parse_json(body: bytes) -> Dict[str, Any]:
    try:
        return json.loads(body) if body else {}
    except ValueError:
        return {}


def _bare_source(claimed_source: str) -> str:
    """`source` is `bridge/<name>`; the credential resolves to the bare
    installation id -- normalise the wire prefix rather than requiring
    bridges to send the bare id."""

    return claimed_source.split("/", 1)[1] if "/" in claimed_source else claimed_source


def _source_matches(claimed_source: str, declared_source: str) -> bool:
    return _bare_source(claimed_source) == declared_source
