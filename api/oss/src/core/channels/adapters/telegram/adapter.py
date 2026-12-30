from datetime import datetime, timezone
import json
from typing import Any, Dict, List, Optional, Tuple
from uuid import UUID

import httpx

from oss.src.core.channels.adapters.interface import ChannelAdapterInterface
from oss.src.core.channels.adapters.telegram.capabilities import (
    fetch_telegram_capabilities,
)
from oss.src.core.channels.adapters.telegram.mapping import (
    build_locator,
    classify_space_kind,
    is_addressed,
    is_bot_authored,
    media_parts,
    render_content,
    routing_token_from_path,
    MAX_CHARS,
    split_for_max_chars,
)
from oss.src.core.channels.adapters.telegram.signature import verify_telegram_secret
from oss.src.core.channels.dtos import (
    ChannelCapabilities,
    ChannelConnection,
    ChannelConnectionCreate,
    ChannelEventKind,
    ChannelInboundEvent,
    ChannelInboxEventProcessed,
    ChannelRequestContext,
    ChannelSpaceCandidate,
)
from oss.src.core.channels.types import (
    ChannelConnectionIncomplete,
    ChannelConnectionVerificationFailed,
    ChannelSignatureInvalid,
    ChannelCredentialRevoked,
    ChannelDeliveryUncertain,
)
from oss.src.utils.env import env
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

_TELEGRAM_API_BASE = "https://api.telegram.org"

# Downloading a file is one long GET, not a quick API call.
_MEDIA_TIMEOUT_SECONDS = 30.0


# Split the RAW answer text at this size before html-escaping each chunk, below
# Telegram's 4096 limit so ordinary escape expansion (< > & -> &lt; &gt; &amp;)
# still fits. Splitting the raw text (not the escaped text) is what keeps a
# split from cutting an HTML entity in half.
def _bot_token(connection: ChannelConnection) -> str:
    data = connection.data if isinstance(connection.data, dict) else {}
    token = data.get("bot_token")
    if not token:
        raise ChannelConnectionIncomplete(channel="telegram", field="bot_token")
    return token


def _webhook_secret(connection: ChannelConnection) -> str:
    data = connection.data if isinstance(connection.data, dict) else {}
    secret = data.get("webhook_secret")
    if not secret:
        raise ChannelSignatureInvalid(channel="telegram")
    return secret


def _bot_id(connection: ChannelConnection) -> Optional[int]:
    data = connection.data if isinstance(connection.data, dict) else {}
    # bot_id is the connection identity key, so it is stored nested under
    # connection_locator; a flat value is the fallback (tests, hydration shapes).
    locator = data.get("connection_locator")
    value = None
    if isinstance(locator, dict):
        value = locator.get("bot_id")
    if value is None:
        value = data.get("bot_id")
    try:
        return int(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def _bot_username(connection: ChannelConnection) -> Optional[str]:
    data = connection.data if isinstance(connection.data, dict) else {}
    return data.get("bot_username")


class TelegramAdapter(ChannelAdapterInterface):
    """ChannelAdapterInterface for a Telegram bot (custom-bot path).

    The Agenta-owned hosted bot keys on the project and resolves the
    chat-to-project map at account-bind time; that path is added on top of
    this one. Everything here works for a customer's own bot token.
    """

    channel = "telegram"

    def __init__(self, *, http_client: Optional[httpx.AsyncClient] = None) -> None:
        self._client = http_client or httpx.AsyncClient(base_url=_TELEGRAM_API_BASE)

    # --- declaration --- #

    async def fetch_capabilities(
        self, *, connection: Optional[ChannelConnection] = None
    ) -> ChannelCapabilities:
        return fetch_telegram_capabilities()

    def hosted_setup_available(self) -> bool:
        # The Agenta-owned Telegram bot install is a separate slice.
        return False

    # --- setup --- #

    async def verify_connection(
        self,
        *,
        connection: ChannelConnectionCreate,
        credentials: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Prove the bot token works and return what getMe discovered — the
        bot id and username a human should not have to type. Read-only, so it
        runs before any row is written. Registering the webhook WRITES on
        Telegram's side, so it happens after the row is stored, in a separate
        activate step, not here."""

        bot_token = (credentials or {}).get("bot_token")
        if not bot_token:
            raise ChannelConnectionIncomplete(channel=self.channel, field="bot_token")

        # A bad token makes getMe return a non-200, which _call_with_token
        # raises as _TelegramApiError. Translate it to the domain failure the
        # router maps to a 4xx setup error, rather than letting it surface as an
        # internal error.
        try:
            body = await self._call_with_token(bot_token, "getMe", {})
        except _TelegramApiError as e:
            raise ChannelConnectionVerificationFailed(
                channel=self.channel, message=e.description
            ) from e

        result = body.get("result") or {}
        bot_id = result.get("id")
        discovered = {
            # Stored as a string on purpose: the identity key is a uuid5 over
            # the canonical JSON of this value, and the ingress reads the bot id
            # from the URL path as a string. An int here and a string there
            # would hash to two different keys and never resolve.
            "bot_id": str(bot_id) if bot_id is not None else None,
            "bot_username": result.get("username"),
            # Not part of the identity key; gives the connection a human name
            # when the caller sends none.
            "bot_name": result.get("first_name"),
        }
        return {k: v for k, v in discovered.items() if v is not None}

    async def activate_connection(
        self,
        *,
        connection: ChannelConnection,
        credentials: Dict[str, Any],
    ) -> None:
        """Point the bot at our per-bot ingress URL. Runs after the row is
        stored, because setWebhook WRITES on Telegram's side and the first
        update it triggers must find a row (and its secret) to verify against.

        The webhook URL carries the bot id as its routing token, and the
        secret token is the stored webhook secret Telegram echoes back on every
        update for verify_signature to check. The public API URL is a
        deployment fact read here, the way the Slack OAuth code reads its own
        settings."""

        bot_token = credentials.get("bot_token")
        webhook_secret = credentials.get("webhook_secret")
        bot_id = _bot_id(connection)
        if not bot_token or not webhook_secret or bot_id is None:
            raise ChannelConnectionIncomplete(
                channel=self.channel, field="bot_token/webhook_secret"
            )

        base_url = (env.agenta.api_url or "").rstrip("/")
        url = f"{base_url}/channels/telegram/events/{bot_id}/"
        await self._call_with_token(
            bot_token,
            "setWebhook",
            {
                "url": url,
                "secret_token": webhook_secret,
                "allowed_updates": ["message", "callback_query"],
                # A stale queue from a previous owner of this token is not this
                # connection's history; start clean.
                "drop_pending_updates": True,
            },
        )

    # --- ingress --- #

    def connection_locator(
        self, *, request: ChannelRequestContext
    ) -> Optional[Dict[str, Any]]:
        """A Telegram update never names its bot, so the connection is read
        from the per-bot ingress path, not the body. The token segment is the
        bot id for a custom bot."""

        token = routing_token_from_path(request.path)
        if not token:
            return None
        return {"bot_id": token}

    async def verify_signature(
        self, *, request: ChannelRequestContext, connection: ChannelConnection
    ) -> str:
        lowered = {k.lower(): v for k, v in request.headers.items()}
        verify_telegram_secret(
            headers=lowered,
            webhook_secret=_webhook_secret(connection),
            channel=self.channel,
        )

        bot_id = _bot_id(connection)
        if bot_id is None:
            raise ChannelSignatureInvalid(channel=self.channel)
        return str(bot_id)

    # No detect_deactivation override. A Telegram my_chat_member "kicked"/"left"
    # is a per-CHAT membership change, not an app uninstall: one user blocking
    # the bot in one DM would otherwise disable the whole connection for every
    # chat. The interface default (never deactivated from the inside) is correct
    # for a connection that spans many chats.

    async def parse_event(
        self,
        *,
        body: bytes,
        connection: Optional[ChannelConnection] = None,
        request: Optional[ChannelRequestContext] = None,
    ) -> Optional[ChannelInboundEvent]:
        update = _parse_json(body)

        callback = update.get("callback_query")
        if callback:
            # Acknowledge the button press so Telegram clears its progress
            # spinner. Best-effort, and only on the authenticated path (this
            # runs after verify_signature). Then route the click as an action.
            callback_id = callback.get("id")
            if connection is not None and callback_id:
                await self.answer_callback_query(
                    connection=connection, callback_query_id=callback_id
                )
            return _parse_callback_query(callback)

        # A plain message or a caption-bearing message. Edits, joins, and every
        # other update kind carry nothing to route.
        message = update.get("message")
        if not isinstance(message, dict):
            return None

        bot_id = _bot_id(connection) if connection else None
        if is_bot_authored(message, bot_id=bot_id):
            return None

        text = message.get("text") or message.get("caption") or ""
        chat = message.get("chat") or {}
        chat_id = chat.get("id")
        if chat_id is None:
            return None

        space_kind = classify_space_kind(message)
        # v1 keys a conversation on the chat and does not separate forum topics,
        # so the locator carries no message_thread_id.
        locator = build_locator(chat_id=chat_id)
        # A group's title names it in the channel tools' destination list; a
        # bot cannot look it up later. Not a key field, so keys are unchanged.
        if chat.get("title"):
            locator["title"] = chat["title"]

        sender = message.get("from") or {}
        addressed = is_addressed(
            message,
            space_kind=space_kind,
            bot_id=bot_id,
            bot_username=_bot_username(connection) if connection else None,
        )

        # Text (or caption) first, then one media part per attached file. A
        # message with neither keeps the empty text part it always had.
        content: List[Dict[str, Any]] = []
        if text:
            content.append({"type": "text", "text": text})
        content.extend(media_parts(message))
        if not content:
            content = [{"type": "text", "text": ""}]

        return ChannelInboundEvent(
            external_id=f"{chat_id}:{message.get('message_id')}",
            kind=ChannelEventKind.MESSAGE,
            space_kind=space_kind,
            external_locator=locator,
            processed=ChannelInboxEventProcessed(
                content=content,
                sender=_sender_fields(sender),
                sent_at=_telegram_time(message.get("date")),
                message_ref=(
                    str(message["message_id"])
                    if message.get("message_id") is not None
                    else None
                ),
                quoted_ref=_quoted_ref(message),
            ),
            addressed=addressed,
        )

    # --- teardown --- #

    async def revoke_installation(
        self, *, connection: ChannelConnection
    ) -> Optional[str]:
        """activate_connection pointed this bot's webhook at our ingress, so
        archiving the connection must unregister it too -- otherwise Telegram
        keeps trying that URL and queues updates for it, and a later
        reconnect (to this project or a different one) is greeted with a
        burst of stale messages instead of starting clean. Best-effort:
        deleteWebhook failing must never block an archive that already
        happened."""

        try:
            await self._call(connection, "deleteWebhook", {})
        except (_TelegramApiError, ChannelConnectionIncomplete, httpx.HTTPError):
            pass

        return (
            "Archived on our side, and the webhook was removed from "
            "Telegram too -- messages sent while disconnected will not be "
            "queued for delivery."
        )

    # --- egress --- #

    async def post_message(
        self,
        *,
        connection: ChannelConnection,
        locator: Dict[str, Any],
        content: List[Dict[str, Any]],
        idempotency_key: UUID,
    ) -> Dict[str, Any]:
        # The turn-start indicator: the native "typing…" action plus a real
        # "Thinking…" message the outbox edits as the answer takes shape (the
        # capability declares controls.update). The typing action alone lasts
        # five seconds on Telegram; the outbox re-sends it through
        # `signal_activity` while the turn runs.
        if _is_indicator(content):
            await self._send_typing(connection, locator)

        text, reply_markup = render_content(content)
        receipts: List[Dict[str, Any]] = []
        # `render_content` returns HTML-ready text (the render layer sizes its
        # chunks to the declared max_chars); this split is only the safety net
        # for content that arrived oversize anyway.
        chunks = split_for_max_chars(text, max_chars=MAX_CHARS) or [""]
        for chunk in chunks:
            params: Dict[str, Any] = {
                "chat_id": locator["chat_id"],
                "text": chunk or " ",
                "parse_mode": "HTML",
            }
            # The keyboard belongs on the last chunk, the one the answer ends on.
            if reply_markup and chunk is chunks[-1]:
                params["reply_markup"] = reply_markup
            try:
                result = await self._call(connection, "sendMessage", params)
            except Exception as exc:
                if receipts:
                    # Earlier chunks are already in the chat; a retry would
                    # post them again.
                    raise ChannelDeliveryUncertain(
                        channel=self.channel, detail=str(exc)[:200]
                    ) from exc
                raise
            message = result.get("result") or {}
            receipts.append(
                {
                    "chat_id": (message.get("chat") or {}).get("id"),
                    "message_id": message.get("message_id"),
                }
            )
        return receipts[-1]

    async def edit_message(
        self,
        *,
        connection: ChannelConnection,
        external_locator: Dict[str, Any],
        content: List[Dict[str, Any]],
        idempotency_key: UUID,
    ) -> Dict[str, Any]:
        text, reply_markup = render_content(content)
        params: Dict[str, Any] = {
            "chat_id": external_locator["chat_id"],
            "message_id": external_locator["message_id"],
            "text": text,
            "parse_mode": "HTML",
        }
        params["reply_markup"] = reply_markup or {"inline_keyboard": []}
        try:
            result = await self._call(connection, "editMessageText", params)
        except _TelegramApiError as exc:
            # The message already shows exactly this: the edit's goal holds.
            if "message is not modified" not in exc.description.lower():
                raise
            result = {"result": True}
        message = result.get("result")
        # editMessageText returns True (not a message) when nothing changed;
        # keep the locator we were given in that case.
        if isinstance(message, dict):
            return {
                "chat_id": (message.get("chat") or {}).get("id"),
                "message_id": message.get("message_id"),
            }
        return {
            "chat_id": external_locator["chat_id"],
            "message_id": external_locator["message_id"],
        }

    async def dismiss_choices(
        self,
        *,
        connection: ChannelConnection,
        external_locator: Dict[str, Any],
        content: Optional[List[Dict[str, Any]]] = None,
        approved: Optional[bool] = None,
        answered_by: Optional[Dict[str, Any]] = None,
    ) -> None:
        try:
            await self._call(
                connection,
                "editMessageReplyMarkup",
                {
                    "chat_id": external_locator["chat_id"],
                    "message_id": external_locator["message_id"],
                    "reply_markup": {"inline_keyboard": []},
                },
            )
        except _TelegramApiError as exc:
            if "message is not modified" not in exc.description.lower():
                raise

    async def signal_activity(
        self, *, connection: ChannelConnection, locator: Dict[str, Any]
    ) -> None:
        await self._send_typing(connection, locator)

    async def _send_typing(
        self, connection: ChannelConnection, locator: Dict[str, Any]
    ) -> None:
        """The native "typing…" chat action. Best-effort: a failure here never
        blocks the message it precedes."""

        params: Dict[str, Any] = {"chat_id": locator["chat_id"], "action": "typing"}
        if locator.get("message_thread_id"):
            params["message_thread_id"] = locator["message_thread_id"]
        try:
            await self._call(connection, "sendChatAction", params)
        except (_TelegramApiError, httpx.HTTPError):
            pass

    async def answer_callback_query(
        self, *, connection: ChannelConnection, callback_query_id: str
    ) -> None:
        """Stop the client's loading spinner after a button press. Not part of
        the adapter interface yet; the ingress calls it eagerly on an ACTION.
        Best-effort: a failure never blocks routing the click."""

        try:
            await self._call(
                connection,
                "answerCallbackQuery",
                {"callback_query_id": callback_query_id},
            )
        except (_TelegramApiError, httpx.HTTPError):
            pass

    # --- discovery --- #

    async def discover_spaces(
        self, *, connection: ChannelConnection
    ) -> List[ChannelSpaceCandidate]:
        # A Telegram bot cannot list the chats it belongs to, so there is no
        # pick-list. Spaces self-register on first message.
        return []

    # --- history --- #

    async def fetch_history(
        self, *, connection: ChannelConnection, locator: Dict[str, Any], limit: int
    ) -> List[ChannelInboundEvent]:
        # The Bot API has no history read. Capabilities declare backfill
        # unsupported, so the dispatcher never calls this; the raise makes a
        # wrong call loud rather than silently empty.
        raise NotImplementedError(
            "Telegram has no bot-readable history; backfill is unsupported."
        )

    # --- media --- #

    def _api_token(self, connection: ChannelConnection) -> str:
        """The token every Bot API call and file download authenticates with.
        The hosted adapter overrides this with the one deployment token."""
        return _bot_token(connection)

    async def fetch_media(
        self,
        *,
        connection: ChannelConnection,
        media: Dict[str, Any],
        max_bytes: Optional[int] = None,
    ) -> Optional[Tuple[bytes, Optional[str]]]:
        """Download an inbound file. Two calls: getFile resolves the file_id
        to a path, which is fetched from the file endpoint with the same
        token. None when Telegram reports it larger than `max_bytes`. The Bot
        API refuses downloads above 20 MB on its own."""

        token = self._api_token(connection)
        body = await self._call_with_token(
            token, "getFile", {"file_id": media["media_id"]}
        )
        result = body.get("result") or {}
        size = result.get("file_size")
        if max_bytes is not None and isinstance(size, int) and size > max_bytes:
            return None
        file_path = result.get("file_path")
        if not file_path:
            raise _TelegramApiError(description="no file_path", status_code=200)
        response = await self._client.get(
            f"/file/bot{token}/{file_path}", timeout=_MEDIA_TIMEOUT_SECONDS
        )
        if response.is_error:
            # Not raise_for_status(): its message carries the request URL,
            # which holds the bot token, and the caller logs the message.
            raise _TelegramApiError(
                description="file download failed",
                status_code=response.status_code,
            )
        if max_bytes is not None and len(response.content) > max_bytes:
            return None
        return response.content, media.get("mime_type")

    # --- internals --- #

    async def _call(
        self, connection: ChannelConnection, method: str, params: Dict[str, Any]
    ) -> Dict[str, Any]:
        return await self._call_with_token(self._api_token(connection), method, params)

    async def _call_with_token(
        self, token: str, method: str, params: Dict[str, Any]
    ) -> Dict[str, Any]:
        clean = {k: v for k, v in params.items() if v is not None}
        response = await self._client.post(f"/bot{token}/{method}", json=clean)
        try:
            body = response.json()
        except ValueError:
            raise _TelegramApiError(
                description="non-json response", status_code=response.status_code
            )
        if not body.get("ok"):
            if response.status_code == 401:
                # "Unauthorized": the bot token was revoked or regenerated in
                # @BotFather. No retry can pass; the connection must be marked.
                raise ChannelCredentialRevoked(
                    channel="telegram", detail=body.get("description", "")
                )
            raise _TelegramApiError(
                description=body.get("description", "unknown_error"),
                status_code=response.status_code,
            )
        return body


class _TelegramApiError(Exception):
    def __init__(self, *, description: str, status_code: int):
        self.description = description
        self.status_code = status_code
        super().__init__(f"Telegram API error: {description}")


def _sender_fields(user: Dict[str, Any]) -> Dict[str, Any]:
    """Who wrote it, for the agent: the id, plus the display name and the
    username Telegram sends with every update. No other profile fields."""

    name = " ".join(
        part for part in (user.get("first_name"), user.get("last_name")) if part
    ).strip()
    fields: Dict[str, Any] = {"id": user.get("id")}
    if name:
        fields["name"] = name
    if user.get("username"):
        fields["username"] = user["username"]
    return fields


def _is_indicator(content: List[Dict[str, Any]]) -> bool:
    """True when this content is the turn-start indicator. Identified by the
    explicit `indicator` marker the render layer sets, not by the display text,
    so a real answer whose text happens to equal the indicator text is never
    mistaken for it and swallowed."""

    return any(part.get("indicator") for part in content)


def _parse_json(body: bytes) -> Dict[str, Any]:
    try:
        return json.loads(body) if body else {}
    except ValueError:
        return {}


def _parse_callback_query(callback: Dict[str, Any]) -> Optional[ChannelInboundEvent]:
    """A button press. The token is the button's callback_data, the same value
    we set as the button; the locator points at the message the button sits on
    so the answer threads there."""

    token = callback.get("data")
    if not token:
        return None

    message = callback.get("message") or {}
    chat = message.get("chat") or {}
    chat_id = chat.get("id")
    if chat_id is None:
        return None

    user = callback.get("from") or {}

    # external_id is the click's own identity, not the message's: Telegram can
    # redeliver, and every button on one message would otherwise dedupe to the
    # message id.
    external_id = f"cbq:{callback.get('id')}"

    return ChannelInboundEvent(
        external_id=external_id,
        kind=ChannelEventKind.ACTION,
        space_kind=classify_space_kind(message),
        external_locator=build_locator(chat_id=chat_id),
        processed=ChannelInboxEventProcessed(
            content=[{"type": "text", "text": token}],
            sender=_sender_fields(user),
        ),
        addressed=True,
    )


def _quoted_ref(message: Dict[str, Any]) -> Optional[str]:
    if message.get("external_reply"):
        return "another chat"  # never one of this chat's message ids
    quoted = (message.get("reply_to_message") or {}).get("message_id")
    # Telegram marks each plain message in a forum topic as a reply to the message
    # that opened the topic, whose id is the topic's id. In a group without topics
    # the same two ids mean a real reply to the first message of a chain.
    if quoted is None or (
        message.get("is_topic_message") and quoted == message.get("message_thread_id")
    ):
        return None
    return str(quoted)


def _telegram_time(value: Any) -> Optional[datetime]:
    if not isinstance(value, int):
        return None
    return datetime.fromtimestamp(value, timezone.utc)
