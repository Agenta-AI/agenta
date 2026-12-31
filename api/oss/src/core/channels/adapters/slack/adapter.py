import asyncio
import json
import os
import re
import time
from typing import Any, Dict, List, Literal, Optional, Tuple
from urllib.parse import parse_qs, quote
from uuid import UUID

import httpx

from oss.src.core.channels.adapters.interface import ChannelAdapterInterface
from oss.src.core.channels.adapters.slack.capabilities import fetch_slack_capabilities
from oss.src.core.channels.adapters.slack.manifest import build_slack_manifest
from oss.src.core.channels.adapters.slack.mapping import (
    BUTTONS_MAX,
    MAX_CHARS,
    build_locator,
    classify_space_kind,
    file_media_parts,
    is_bot_authored,
    mentions_user,
    parse_block_action,
    render_buttons_or_degrade,
    slack_time,
    split_for_max_chars,
)
from oss.src.core.channels.adapters.slack.oauth import hosted_app_configured
from oss.src.core.channels.render.approval import approval_details
from oss.src.core.channels.adapters.slack.signature import verify_slack_signature
from oss.src.core.channels.dtos import (
    ChannelCapabilities,
    ChannelConnection,
    ChannelConnectionCreate,
    ChannelEventKind,
    ChannelHistoryMessage,
    ChannelHistoryPage,
    ChannelInboundEvent,
    ChannelInboxEventProcessed,
    ChannelPerson,
    ChannelRequestContext,
    ChannelSetupDoc,
    ChannelSetupIdentity,
    ChannelSpaceCandidate,
    ChannelSpaceKind,
    ChannelSpaceMembership,
)
from oss.src.core.channels.types import (
    ChannelRateLimited,
    ChannelConnectionIncomplete,
    ChannelConnectionVerificationFailed,
    ChannelDeliveryUncertain,
    ChannelSignatureInvalid,
    ChannelSpaceJoinFailed,
)
from oss.src.utils.env import env
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

_SLACK_API_BASE = "https://slack.com/api"

# Slack's maximum page size: each page is one Tier 2 call, so fewer pages load faster.
_LISTING_PAGE_SIZE = 1000

# Default page size for backfill; clamped further to the install's own rate
# tier at fetch time.
_DEFAULT_BACKFILL_LIMIT = int(os.getenv("AGENTA_CHANNELS_BACKFILL_LIMIT") or 50)

# users.list page size. Slack recommends at most 200.
_PEOPLE_PAGE_SIZE = 200
# users.list is a slow rate tier: a rate-limited page is tried this many times.
_RATE_LIMIT_ATTEMPTS = 5
# A person or an agent tool call waits on a channel listing, so it gives up much sooner
# than a background read: a rate limit longer than the wait fails at once.
_LISTING_RATE_LIMIT_ATTEMPTS = 3
_LISTING_MAX_WAIT_SECONDS = 10

# Downloading a file is one long GET, not a quick API call.
_MEDIA_TIMEOUT_SECONDS = 30.0

# Message subtypes that are still a person's message: a reply also sent to the
# channel, and a file shared with a comment. Every other subtype is a notice.
# A `/me` message arrives as subtype `me_message` with the same user, channel
# and text fields as a plain message: it is a person speaking, so it routes.
_MESSAGE_SUBTYPES = {"thread_broadcast", "file_share", "me_message"}

# Slack answers these with HTTP 200 and `ok: false`, yet documents that the
# call may still have taken effect: a post that failed this way may be in the
# channel, so it must never read as a definite failure (or be retried).
_UNCERTAIN_POST_ERRORS = {"internal_error", "fatal_error", "request_timeout"}

# Slack's own signal that an installation stopped -- deactivate, never
# route these as messages.
_DEACTIVATION_EVENT_TYPES = {"app_uninstalled", "tokens_revoked"}


class ChannelBackfillRefused(Exception):
    """Raised when the install's channels:history grant is denied (403),
    distinguishable from a legitimately empty page."""

    def __init__(self, *, reason: str = "channels:history denied"):
        self.reason = reason
        super().__init__(reason)


def _signing_secret(connection: ChannelConnection) -> str:
    """Two sources, chosen by who owns the app. A hosted connection stores
    no `signing_secret` at all -- the secret is the APP's, one value for
    every workspace that installed it, so it lives in this deployment's
    configuration rather than on the row. That absence is completeness, not
    a connection waiting to be finished."""

    if connection.flags.is_hosted:
        secret = env.channels.slack.signing_secret
        if not secret:
            raise ChannelSignatureInvalid(channel="slack")
        return secret

    data = connection.data if isinstance(connection.data, dict) else {}
    secret = data.get("signing_secret")
    if not secret:
        raise ChannelSignatureInvalid(channel="slack")
    return secret


def _bot_token(connection: ChannelConnection) -> str:
    data = connection.data if isinstance(connection.data, dict) else {}
    token = data.get("bot_token")
    if not token:
        raise ChannelConnectionIncomplete(channel="slack", field="bot_token")
    return token


def _bot_user_id(connection: ChannelConnection) -> Optional[str]:
    data = connection.data if isinstance(connection.data, dict) else {}
    return data.get("bot_user_id")


def _bot_handle(connection: ChannelConnection) -> str:
    data = connection.data if isinstance(connection.data, dict) else {}
    name = str(data.get("bot_username") or "").strip().lstrip("@")
    return f"@{name or 'Agenta'}"


def _invite_message(connection: ChannelConnection) -> str:
    return (
        "The app cannot join a private channel on its own. "
        f"Run /invite {_bot_handle(connection)} in the channel in Slack, "
        "then add it again."
    )


# Who wrote a message, by (connection, user id): Slack events carry only the
# user id, so without a lookup every turn read "From user U07… (Slack id U07…)"
# and the agent could not call anyone by name (QA finding, 2026-09-23).
_SENDER_CACHE: Dict[Tuple[str, str], Tuple[float, Dict[str, str]]] = {}
_SENDER_TTL_SECONDS = 3600
_SENDER_MISS_TTL_SECONDS = 300
# users.info runs on the webhook's ack path, which Slack gives three seconds.
_SENDER_LOOKUP_TIMEOUT_SECONDS = 1.5


def _profile_fields(user: Dict[str, Any]) -> Dict[str, str]:
    profile = user.get("profile") if isinstance(user.get("profile"), dict) else {}
    name = (
        user.get("real_name")
        or profile.get("real_name")
        or profile.get("display_name")
        or ""
    )
    username = user.get("name") or ""
    return {k: v for k, v in (("name", name), ("username", username)) if v}


class SlackAdapter(ChannelAdapterInterface):
    """ChannelAdapterInterface for Slack."""

    channel = "slack"
    # Unit tests turn this off (no network); see tests' conftest.
    resolve_sender_names = True
    _member_page_size = _LISTING_PAGE_SIZE

    def __init__(self, *, http_client: Optional[httpx.AsyncClient] = None) -> None:
        self._client = http_client or httpx.AsyncClient(base_url=_SLACK_API_BASE)

    # --- declaration --- #

    async def fetch_capabilities(
        self, *, connection: Optional[ChannelConnection] = None
    ) -> ChannelCapabilities:
        capabilities = fetch_slack_capabilities()

        data = (
            connection.data if connection and isinstance(connection.data, dict) else {}
        )
        if not (connection and connection.flags.is_hosted):
            return capabilities

        # Commands, modals and event subscriptions belong to the APP, and a
        # hosted connection shares one app across every workspace -- it
        # cannot offer a command surface no other installation gets. There
        # is no toggle to hide yet (native commands are parsed as noise and
        # dropped everywhere today), so the obligation is to the
        # declaration: whatever surface eventually reads it must never see
        # a command that can never fire.
        capabilities.addressing.commands.native = False

        # A workspace can decline a scope at install; what it declined, it
        # never granted, so a fill mode this connection cannot actually use
        # must not claim to be supported.
        granted = set(data.get("scopes") or [])
        for mode in (capabilities.fill.backfill, capabilities.fill.forwardfill):
            if mode.requires_permission and mode.requires_permission not in granted:
                mode.supported = False

        return capabilities

    def hosted_setup_available(self) -> bool:
        return hosted_app_configured()

    # --- setup --- #

    async def build_setup_document(
        self,
        *,
        request_url: str,
        identity: Optional[ChannelSetupIdentity] = None,
        locator: Optional[Dict[str, Any]] = None,
    ) -> Optional[ChannelSetupDoc]:
        identity = identity or ChannelSetupIdentity()
        manifest = build_slack_manifest(
            request_url=request_url,
            name=identity.name,
            description=identity.description,
            handle=identity.handle,
        )
        content = json.dumps(manifest, indent=2, sort_keys=True)
        link = "https://api.slack.com/apps?new_app=1&manifest_json=" + quote(content)
        return ChannelSetupDoc(
            format="json",
            content=content,
            filename="agenta-slack-manifest.json",
            link=link,
        )

    async def verify_connection(
        self,
        *,
        connection: ChannelConnectionCreate,
        credentials: Dict[str, Any],
    ) -> Dict[str, Any]:
        bot_token = (credentials or {}).get("bot_token")
        if not bot_token:
            raise ChannelConnectionIncomplete(channel=self.channel, field="bot_token")

        response = await self._client.post(
            "auth.test",
            headers={"Authorization": f"Bearer {bot_token}"},
        )
        body = response.json()
        if not body.get("ok"):
            raise ChannelConnectionVerificationFailed(
                channel=self.channel,
                message=body.get("error", "unknown_error"),
            )

        # The function the ingress keys events with, so both sides compose
        # one key by construction rather than by agreement.
        enterprise_id, team_id = _connection_discriminator(body)

        discovered = {
            "enterprise_id": enterprise_id,
            "team_id": team_id,
            "bot_user_id": body.get("user_id"),
            # The bot user's handle, as `/invite @<handle>` takes it.
            "bot_username": body.get("user"),
            "api_app_id": body.get("api_app_id"),
            # The workspace's display name. Not part of the identity key; it
            # gives the connection a human name when the caller sends none.
            "team_name": body.get("team"),
        }
        return {
            key: value
            for key, value in discovered.items()
            if value or key in ("enterprise_id", "team_id")
        }

    # --- ingress --- #

    def connection_locator(
        self, *, request: ChannelRequestContext
    ) -> Optional[Dict[str, Any]]:
        payload = _parse_slack_payload(request.body)
        api_app_id = payload.get("api_app_id")
        enterprise_id, team_id = _connection_discriminator(payload)
        if not api_app_id or not (enterprise_id or team_id):
            return None
        return {
            "api_app_id": api_app_id,
            "enterprise_id": enterprise_id,
            "team_id": team_id,
        }

    async def verify_signature(
        self, *, request: ChannelRequestContext, connection: ChannelConnection
    ) -> str:
        lowered = {k.lower(): v for k, v in request.headers.items()}
        verify_slack_signature(
            headers=lowered,
            body=request.body,
            signing_secret=_signing_secret(connection),
            channel=self.channel,
        )

        locator = self.connection_locator(request=request)
        identity = (locator or {}).get("enterprise_id") or (locator or {}).get(
            "team_id"
        )
        if not identity:
            raise ChannelSignatureInvalid(channel=self.channel)

        return identity

    async def detect_deactivation(self, *, body: bytes) -> bool:
        payload = _parse_slack_payload(body)
        if payload.get("type") != "event_callback":
            return False
        event = payload.get("event") or {}
        return event.get("type") in _DEACTIVATION_EVENT_TYPES

    async def parse_event(
        self,
        *,
        body: bytes,
        connection: Optional[ChannelConnection] = None,
        request: Optional[ChannelRequestContext] = None,
    ) -> Optional[ChannelInboundEvent]:
        # block_actions arrives form-encoded (payload= field); event_callback
        # arrives as raw JSON. _parse_slack_payload handles both.
        payload = _parse_slack_payload(body)

        if payload.get("type") == "block_actions":
            return _parse_block_actions_event(payload)

        # URL verification handshake and non-event-callback payloads carry no
        # message to act on.
        if payload.get("type") != "event_callback":
            return None

        event = payload.get("event") or {}

        # A channel mention is delivered twice: once as a `message.*` event
        # carrying `client_msg_id`, once as `app_mention` (our manifest
        # subscribes to both). The `message.*` copy is the one every install
        # reliably receives -- some installs never emit `app_mention` at all --
        # and its native `<@bot>` mention is recognised below. Routing on it
        # makes `app_mention` a pure duplicate: admitting it too would run the
        # turn a second time, so drop it here (QA finding, 2026-09-22).
        if event.get("type") == "app_mention":
            return None

        # Edits and deletions arrive as message subtypes whose author lives in
        # the NESTED event["message"], not on the outer event. Our own
        # indicator edit ("Thinking…" -> answer, chat.update) therefore read as
        # authorless human input, rooted a phantom thread off the edit's
        # synthetic ts, and ran a real turn whose post was edited in turn -- a
        # self-sustaining bot-echo cascade. No edit-processing path exists, so
        # drop these subtypes outright (QA finding, 2026-08-17).
        if event.get("subtype") in ("message_changed", "message_deleted"):
            return None
        # Every other subtype is a system notice (channel_join, channel_topic,
        # pinned_item, ...), not a person talking; admitting one ran a paid
        # turn the moment the bot was invited. Two subtypes carry a real
        # human message and stay.
        subtype = event.get("subtype")
        if subtype and subtype not in _MESSAGE_SUBTYPES:
            return None

        team_id = payload.get("team_id") or ""
        channel_id = event.get("channel") or ""

        bot_user_id = _bot_user_id(connection) if connection else None
        if is_bot_authored(event, bot_user_id=bot_user_id):
            return None

        text = event.get("text") or ""
        addressed = mentions_user(text, bot_user_id)
        sender = await self._sender(connection, event)
        event_ts = event.get("ts") or ""
        # A top-level message carries no thread_ts; per Slack's own threading
        # model it roots a thread keyed by its own ts. Without this fallback
        # the THREAD key composition raises ChannelLocatorIncomplete and every
        # non-threaded channel message dies in dispatch (and the reply could
        # not thread under the message it answers anyway).
        thread_ts = event.get("thread_ts") or event_ts or None

        locator = build_locator(team=team_id, channel=channel_id, thread_ts=thread_ts)
        locator["message_ts"] = event_ts

        # The bot's own mention as a readable handle: `<@U09…>` is noise to the
        # agent and made every session title start with it.
        if bot_user_id:
            text = re.sub(
                rf"<@{re.escape(bot_user_id)}(?:\|[^>]*)?>",
                _bot_handle(connection) if connection else "@Agenta",
                text,
            )
        # Text (or caption) first, then one media part per shared file. A
        # file share with no comment carries no empty text part.
        content: List[Dict[str, Any]] = []
        media = file_media_parts(event)
        if text or not media:
            content.append({"type": "text", "text": text})
        content.extend(media)

        space_kind = classify_space_kind(event)
        # A direct message is one conversation, so a thread in it is a reply to the
        # message that the thread hangs on. Elsewhere the thread is the conversation.
        is_reply = space_kind is ChannelSpaceKind.PRIVATE and thread_ts != event_ts
        return ChannelInboundEvent(
            external_id=event.get("client_msg_id") or f"{channel_id}:{event_ts}",
            kind=ChannelEventKind.MESSAGE,
            space_kind=space_kind,
            external_locator=locator,
            processed=ChannelInboxEventProcessed(
                content=content,
                sender=sender,
                sent_at=slack_time(event_ts),
                message_ref=event_ts or None,
                quoted_ref=thread_ts if is_reply else None,
            ),
            # Addressed when the message natively @-mentions the bot
            # (<@bot_user_id>, the form Slack delivers a real @Agenta as). A command alone is not a mention:
            # the COMMAND trigger admits it, or not, on its own; folding it in
            # here let `!new` through a mention-only policy. Read from the raw
            # text, before the mention is rendered as a handle.
            addressed=addressed,
        )

    async def _sender(
        self, connection: Optional[ChannelConnection], event: Dict[str, Any]
    ) -> Dict[str, Any]:
        """The sender id plus, when Slack can tell us, a name and handle.
        Best-effort: any failure leaves the bare id, never fails the event."""

        user_id = event.get("user") or ""
        sender: Dict[str, Any] = {"id": user_id}
        profile = event.get("user_profile")
        if isinstance(profile, dict):
            return {**sender, **_profile_fields({"profile": profile, **profile})}
        if not (self.resolve_sender_names and connection is not None and user_id):
            return sender

        key = (str(connection.id), user_id)
        cached = _SENDER_CACHE.get(key)
        now = time.monotonic()
        if cached and cached[0] > now:
            return {**sender, **cached[1]}
        try:
            body = await asyncio.wait_for(
                self._call(connection, "users.info", {"user": user_id}, as_query=True),
                timeout=_SENDER_LOOKUP_TIMEOUT_SECONDS,
            )
            fields = _profile_fields(body.get("user") or {})
            _SENDER_CACHE[key] = (now + _SENDER_TTL_SECONDS, fields)
        except Exception:  # noqa: BLE001 - a name is never load-bearing
            fields = {}
            _SENDER_CACHE[key] = (now + _SENDER_MISS_TTL_SECONDS, fields)
        return {**sender, **fields}

    # --- media --- #

    async def fetch_media(
        self,
        *,
        connection: ChannelConnection,
        media: Dict[str, Any],
        max_bytes: Optional[int] = None,
    ) -> Optional[Tuple[bytes, Optional[str]]]:
        """Download a shared file. Two calls: files.info resolves the file id
        to its current size and private URL (the stored part carries only the
        id, so a URL rotated since the event still resolves), then the URL is
        fetched with the bot token. None when the file is larger than
        `max_bytes`. An HTML response is Slack's login page, meaning the
        token cannot read files."""

        body = await self._call(
            connection, "files.info", {"file": media["media_id"]}, as_query=True
        )
        entry = body.get("file") if isinstance(body.get("file"), dict) else {}
        size = entry.get("size")
        if max_bytes is not None and isinstance(size, int) and size > max_bytes:
            return None
        url = entry.get("url_private_download") or entry.get("url_private")
        if not url:
            # An external or tombstoned file has no downloadable copy.
            raise _SlackApiError(error="file_not_downloadable", status_code=200)
        async with self._client.stream(
            "GET",
            url,
            headers={"Authorization": f"Bearer {_bot_token(connection)}"},
            follow_redirects=True,
            timeout=_MEDIA_TIMEOUT_SECONDS,
        ) as response:
            response.raise_for_status()
            if response.headers.get("content-type", "").startswith("text/html"):
                raise _SlackApiError(
                    error="file_download_denied", status_code=response.status_code
                )
            content_length = response.headers.get("content-length", "")
            if (
                max_bytes is not None
                and not response.headers.get("content-encoding")
                and content_length.isdecimal()
                and int(content_length) > max_bytes
            ):
                return None
            data = bytearray()
            async for chunk in response.aiter_bytes():
                if max_bytes is not None and len(data) + len(chunk) > max_bytes:
                    return None
                data.extend(chunk)
            return bytes(data), media.get("mime_type") or entry.get("mimetype")

    # --- egress --- #

    async def post_message(
        self,
        *,
        connection: ChannelConnection,
        locator: Dict[str, Any],
        content: List[Dict[str, Any]],
        idempotency_key: UUID,
    ) -> Dict[str, Any]:
        text, blocks = _render_content(content)
        receipts = []
        for chunk in split_for_max_chars(text, max_chars=MAX_CHARS) or [""]:
            try:
                response = await self._call_with_blocks_fallback(
                    connection,
                    "chat.postMessage",
                    {
                        "channel": locator["channel"],
                        "thread_ts": locator.get("thread_ts"),
                        "text": chunk,
                        "blocks": blocks if chunk == text else None,
                    },
                )
            except Exception as exc:
                if receipts or (
                    isinstance(exc, _SlackApiError)
                    and exc.error in _UNCERTAIN_POST_ERRORS
                ):
                    # Earlier chunks are already in the thread, or Slack says
                    # the post may have landed; a retry could post it again.
                    raise ChannelDeliveryUncertain(
                        channel=self.channel, detail=str(exc)[:200]
                    ) from exc
                raise
            receipts.append({"channel": response["channel"], "ts": response["ts"]})
        # The last chunk's receipt is what edit_message targets.
        return receipts[-1]

    async def post_ephemeral(
        self,
        *,
        connection: ChannelConnection,
        locator: Dict[str, Any],
        recipient_id: str,
        content: List[Dict[str, Any]],
    ) -> bool:
        text, _ = _render_content(content)
        await self._call(
            connection,
            "chat.postEphemeral",
            {
                "channel": locator["channel"],
                "user": recipient_id,
                "thread_ts": locator.get("thread_ts"),
                "text": text,
            },
        )
        return True

    async def edit_message(
        self,
        *,
        connection: ChannelConnection,
        external_locator: Dict[str, Any],
        content: List[Dict[str, Any]],
        idempotency_key: UUID,
    ) -> Dict[str, Any]:
        text, blocks = _render_content(content)
        response = await self._call_with_blocks_fallback(
            connection,
            "chat.update",
            {
                "channel": external_locator["channel"],
                "ts": external_locator["ts"],
                "text": text,
                "blocks": blocks,
            },
        )
        return {"channel": response["channel"], "ts": response["ts"]}

    async def set_message_status(
        self,
        *,
        connection: ChannelConnection,
        locator: Dict[str, Any],
        status: Literal["received", "completed", "failed"],
    ) -> None:
        # Old events have no message_ts. Never guess from the thread root.
        if not locator.get("channel") or not locator.get("message_ts"):
            return
        operations = {
            "received": [("add", "eyes")],
            "completed": [("add", "white_check_mark"), ("remove", "eyes")],
            "failed": [("remove", "eyes")],
        }
        for action, name in operations[status]:
            try:
                await asyncio.wait_for(
                    self._call(
                        connection,
                        f"reactions.{action}",
                        {
                            "channel": locator["channel"],
                            "timestamp": locator["message_ts"],
                            "name": name,
                        },
                    ),
                    timeout=1.0,
                )
            except _SlackApiError as exc:
                if (action, exc.error) not in {
                    ("add", "already_reacted"),
                    ("remove", "no_reaction"),
                }:
                    log.warning("[SLACK] reaction %s failed: %s", action, exc.error)
            except Exception as exc:
                log.warning(
                    "[SLACK] reaction %s failed: %s", action, type(exc).__name__
                )

    async def dismiss_choices(
        self,
        *,
        connection: ChannelConnection,
        external_locator: Dict[str, Any],
        content: Optional[List[Dict[str, Any]]] = None,
        approved: Optional[bool] = None,
        answered_by: Optional[Dict[str, Any]] = None,
    ) -> None:
        """Re-render the answered card without its buttons: a clickable card
        after the answer reads as still pending. The message text stays."""

        if not content:
            return
        remaining = [part for part in content if part.get("type") != "button"]
        text, blocks = _render_content(remaining)
        await self._call_with_blocks_fallback(
            connection,
            "chat.update",
            {
                "channel": external_locator["channel"],
                "ts": external_locator["ts"],
                "text": text,
                "blocks": blocks,
            },
        )

    # --- teardown --- #

    async def revoke_installation(
        self, *, connection: ChannelConnection
    ) -> Optional[str]:
        """We own the hosted app, so removing the connection revokes the
        installation with Slack too -- a live token nobody is watching is
        the opposite of removed. Best-effort: a revoke failure never blocks
        the connection from being archived on our side."""

        if not connection.flags.is_hosted:
            return None

        try:
            await self._call(connection, "auth.revoke", {})
        except (_SlackApiError, ChannelConnectionIncomplete, httpx.HTTPError):
            pass

        return (
            "Archived on our side, and the installation was revoked on "
            "Slack's side too -- we own this app."
        )

    # --- discovery --- #

    async def discover_spaces(
        self, *, connection: ChannelConnection
    ) -> List[ChannelSpaceCandidate]:
        candidates: List[ChannelSpaceCandidate] = []
        # Slack pages the listing (100 per call by default), filters AFTER
        # paging, and returns only public channels unless asked. A workspace
        # with more channels than one page silently hid the rest, so follow
        # the cursor until Slack returns none.
        cursor = ""
        while True:
            params: Dict[str, Any] = {
                "types": "public_channel,private_channel",
                "exclude_archived": True,
                "limit": _LISTING_PAGE_SIZE,
            }
            if cursor:
                params["cursor"] = cursor
            response = await self._list_page(connection, "conversations.list", params)
            for entry in response.get("channels", []):
                candidates.append(
                    ChannelSpaceCandidate(
                        kind=_space_kind_from_listing(entry),
                        external_locator={
                            # an org-wide install lists channels across
                            # workspaces; each names its own
                            "team": entry.get("context_team_id")
                            or _team_of(connection),
                            "channel": entry["id"],
                        },
                        display_name=entry.get("name"),
                        membership=_membership_from_listing(entry),
                    )
                )
            cursor = (response.get("response_metadata") or {}).get("next_cursor") or ""
            if not cursor:
                break
        return candidates

    async def list_member_spaces(
        self, *, connection: ChannelConnection
    ) -> List[ChannelSpaceCandidate]:
        # users.conversations returns only the bot's own channels, where
        # conversations.list pages the whole workspace to find them.
        spaces: List[ChannelSpaceCandidate] = []
        cursor = ""
        while True:
            params: Dict[str, Any] = {
                "types": "public_channel,private_channel",
                "exclude_archived": True,
                "limit": self._member_page_size,
            }
            if cursor:
                params["cursor"] = cursor
            response = await self._list_page(connection, "users.conversations", params)
            for entry in response.get("channels", []):
                if entry.get("is_im") or entry.get("is_mpim"):
                    continue
                spaces.append(
                    ChannelSpaceCandidate(
                        kind=ChannelSpaceKind.TOPIC,
                        external_locator={
                            "team": entry.get("context_team_id")
                            or _team_of(connection),
                            "channel": entry["id"],
                        },
                        display_name=entry.get("name"),
                        membership=ChannelSpaceMembership.MEMBER,
                    )
                )
            cursor = (response.get("response_metadata") or {}).get("next_cursor") or ""
            if not cursor:
                break
        return spaces

    # --- people --- #

    async def list_people(
        self, *, connection: ChannelConnection
    ) -> List[ChannelPerson]:
        """users.list, every page. A slow rate tier, so a rate-limited page
        waits as Slack asks and is tried again a few times."""

        people: List[ChannelPerson] = []
        cursor = ""
        while True:
            params: Dict[str, Any] = {"limit": _PEOPLE_PAGE_SIZE}
            if cursor:
                params["cursor"] = cursor
            response = await self._call_waiting_on_rate_limit(
                connection, "users.list", params
            )
            for member in response.get("members") or []:
                if not isinstance(member, dict) or not member.get("id"):
                    continue
                if member.get("id") == "USLACKBOT":
                    continue
                people.append(_person_from_member(member, source="directory"))
            cursor = (response.get("response_metadata") or {}).get("next_cursor") or ""
            if not cursor:
                break
        return people

    async def find_person_by_email(
        self, *, connection: ChannelConnection, email: str
    ) -> Optional[ChannelPerson]:
        try:
            response = await self._call(
                connection, "users.lookupByEmail", {"email": email}, as_query=True
            )
        except _SlackApiError as e:
            if e.error == "users_not_found":
                return None
            raise
        member = response.get("user")
        if not isinstance(member, dict) or not member.get("id"):
            return None
        return _person_from_member(member, source="email_lookup")

    async def _call_waiting_on_rate_limit(
        self, connection: ChannelConnection, method: str, params: Dict[str, Any]
    ) -> Dict[str, Any]:
        for attempt in range(_RATE_LIMIT_ATTEMPTS):
            try:
                return await self._call(connection, method, params, as_query=True)
            except _SlackApiError as e:
                if e.error != "ratelimited" or attempt == _RATE_LIMIT_ATTEMPTS - 1:
                    raise
                await asyncio.sleep(min(e.retry_after or 5, 60))
        raise RuntimeError("unreachable")

    async def _list_page(
        self, connection: ChannelConnection, method: str, params: Dict[str, Any]
    ) -> Dict[str, Any]:
        """One page of a channel listing. A short rate limit waits and retries
        the same cursor, so the pages already read are kept. A long one fails
        at once, since a retry before it ends cannot succeed."""
        for attempt in range(_LISTING_RATE_LIMIT_ATTEMPTS):
            try:
                return await self._call(connection, method, params, as_query=True)
            except _SlackApiError as e:
                if not (e.status_code == 429 or e.error == "ratelimited"):
                    raise
                wait = e.retry_after or 5
                if (
                    attempt == _LISTING_RATE_LIMIT_ATTEMPTS - 1
                    or wait > _LISTING_MAX_WAIT_SECONDS
                ):
                    raise ChannelRateLimited(
                        channel=self.channel, retry_after=e.retry_after
                    ) from e
                await asyncio.sleep(wait)
        raise RuntimeError("unreachable")

    async def join_space(
        self, *, connection: ChannelConnection, locator: Dict[str, Any]
    ) -> None:
        channel = locator.get("channel")
        if not channel:
            raise ChannelSpaceJoinFailed(
                channel=self.channel, message="The channel to add has no id."
            )

        try:
            info = await self._call(
                connection, "conversations.info", {"channel": channel}, as_query=True
            )
        except _SlackApiError as e:
            if e.error == "channel_not_found":
                # A bot token cannot see a private channel it is not in.
                raise ChannelSpaceJoinFailed(
                    channel=self.channel, message=_invite_message(connection)
                ) from e
            raise ChannelSpaceJoinFailed(
                channel=self.channel,
                message=f"Slack could not look up this channel: {e.error}",
            ) from e

        entry = info.get("channel") or {}
        if entry.get("is_member"):
            return
        if entry.get("is_archived"):
            raise ChannelSpaceJoinFailed(
                channel=self.channel, message="This channel is archived in Slack."
            )
        if entry.get("is_private"):
            raise ChannelSpaceJoinFailed(
                channel=self.channel, message=_invite_message(connection)
            )

        try:
            await self._call(
                connection, "conversations.join", {"channel": channel}, as_query=True
            )
        except _SlackApiError as e:
            if e.error == "missing_scope":
                message = (
                    "The Slack app lacks the channels:join permission. Reinstall "
                    "the app (a custom app: add channels:join to its scopes "
                    "first), then add the channel again."
                )
            elif e.error == "method_not_supported_for_channel_type":
                message = _invite_message(connection)
            else:
                message = f"Slack refused to add the app to this channel: {e.error}"
            raise ChannelSpaceJoinFailed(channel=self.channel, message=message) from e

    # --- history --- #

    async def fetch_history(
        self, *, connection: ChannelConnection, locator: Dict[str, Any], limit: int
    ) -> List[ChannelInboundEvent]:
        clamped = (
            min(limit, _DEFAULT_BACKFILL_LIMIT) if limit else _DEFAULT_BACKFILL_LIMIT
        )

        params: Dict[str, Any] = {"channel": locator["channel"], "limit": clamped}
        if locator.get("thread_ts"):
            method = "conversations.replies"
            params["ts"] = locator["thread_ts"]
        else:
            method = "conversations.history"

        try:
            response = await self._call(connection, method, params, as_query=True)
        except _SlackApiError as e:
            if e.error == "missing_scope" or e.status_code == 403:
                raise ChannelBackfillRefused(reason=e.error) from e
            raise

        events: List[ChannelInboundEvent] = []
        for message in response.get("messages", []):
            # each message's own thread, not the one the request asked about:
            # a space read returns replies whose thread the request never named
            message_locator = build_locator(
                team=locator["team"],
                channel=locator["channel"],
                thread_ts=message.get("thread_ts") or locator.get("thread_ts"),
            )
            events.append(
                ChannelInboundEvent(
                    external_id=message.get("client_msg_id")
                    or f"{locator['channel']}:{message.get('ts')}",
                    kind=ChannelEventKind.MESSAGE,
                    space_kind=ChannelSpaceKind.TOPIC,
                    external_locator=message_locator,
                    processed=ChannelInboxEventProcessed(
                        content=[{"type": "text", "text": message.get("text") or ""}],
                        sender={"id": message.get("user") or ""},
                        sent_at=slack_time(message.get("ts")),
                        message_ref=message.get("ts"),
                    ),
                )
            )
        return events

    async def read_history(
        self,
        *,
        connection: ChannelConnection,
        locator: Dict[str, Any],
        thread_ts: Optional[str] = None,
        latest: Optional[str] = None,
        cursor: Optional[str] = None,
        limit: int,
    ) -> ChannelHistoryPage:
        # Slack caps a page for commercially distributed apps outside the
        # Marketplace (the hosted app) at about 15 messages and one call per
        # minute; a short page is not the end, `has_more` says whether it is.
        params: Dict[str, Any] = {"channel": locator["channel"], "limit": limit}
        if thread_ts:
            # replies pages forward from the root, by Slack's own cursor
            method = "conversations.replies"
            params.update({"ts": thread_ts, "cursor": cursor})
        else:
            method = "conversations.history"
            params.update({"latest": latest, "inclusive": False if latest else None})

        try:
            response = await self._call(connection, method, params, as_query=True)
        except _SlackApiError as e:
            if e.status_code == 429 or e.error == "ratelimited":
                raise ChannelRateLimited(
                    channel=self.channel, retry_after=e.retry_after
                ) from e
            if e.error == "missing_scope" or e.status_code == 403:
                raise ChannelBackfillRefused(reason=e.error) from e
            raise

        bot_user_id = _bot_user_id(connection)
        messages: List[ChannelHistoryMessage] = []
        for message in response.get("messages", []):
            ts = message.get("ts")
            if not ts or (latest and float(ts) >= float(latest)):
                continue
            from_bot = bool(bot_user_id) and message.get("user") == bot_user_id
            messages.append(
                ChannelHistoryMessage(
                    message_ref=ts,
                    thread_ref=message.get("thread_ts") or ts,
                    sent_at=slack_time(ts),
                    text=message.get("text") or "",
                    sender=(
                        {}
                        if from_bot or not message.get("user")
                        else await self._sender(connection, message)
                    ),
                    from_bot=from_bot,
                )
            )
        messages.sort(key=lambda m: float(m.message_ref))
        next_cursor = (response.get("response_metadata") or {}).get("next_cursor")
        return ChannelHistoryPage(
            messages=messages,
            has_more=bool(response.get("has_more") or next_cursor),
            next_cursor=next_cursor or None,
        )

    # --- test seam (optional; mirrors contract suite's fake) --- #

    def inspect_posted(self, locator: Dict[str, Any]) -> List[Dict[str, Any]]:
        raise NotImplementedError(
            "SlackAdapter posts against the real Slack API; the contract "
            "suite's buttons-max assertion is a no-op here without this seam."
        )

    # --- internals --- #

    async def _call_with_blocks_fallback(
        self, connection: ChannelConnection, method: str, params: Dict[str, Any]
    ) -> Dict[str, Any]:
        """Last-resort guard: deliver the text without blocks rather than lose
        the answer, and log the rejected payload verbatim. The one rejection
        cause observed so far was OURS (an empty mrkdwn section from an empty
        fold -- now prevented upstream), not Slack flakiness; this fallback
        stays for whatever rejection shape shows up next, and the log line is
        what makes that diagnosable (QA, 2026-08-17)."""

        try:
            return await self._call(connection, method, params)
        except _SlackApiError as e:
            if e.error != "invalid_blocks" or not params.get("blocks"):
                raise
            log.warning(
                "[slack] %s rejected blocks; retrying text-only. blocks=%s",
                method,
                json.dumps(params.get("blocks"))[:3000],
            )
            return await self._call(connection, method, {**params, "blocks": None})

    async def _call(
        self,
        connection: ChannelConnection,
        method: str,
        params: Dict[str, Any],
        *,
        as_query: bool = False,
    ) -> Dict[str, Any]:
        """One Slack Web API call. Write methods take a JSON body. Read methods
        (`conversations.*`) must get their arguments as query parameters: Slack
        ignores a JSON body there, so a `limit`, `types` or `cursor` sent that
        way silently falls back to the defaults."""
        token = _bot_token(connection)
        clean = {k: v for k, v in params.items() if v is not None}
        if as_query:
            response = await self._client.post(
                method,
                params={
                    k: (str(v).lower() if isinstance(v, bool) else v)
                    for k, v in clean.items()
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        else:
            response = await self._client.post(
                method,
                json=clean,
                headers={"Authorization": f"Bearer {token}"},
            )
        body = response.json()
        if not body.get("ok"):
            raise _SlackApiError(
                error=body.get("error", "unknown_error"),
                status_code=response.status_code,
                retry_after=_retry_after(response.headers.get("retry-after")),
            )
        return body


class _SlackApiError(Exception):
    def __init__(
        self, *, error: str, status_code: int, retry_after: Optional[int] = None
    ):
        self.error = error
        self.status_code = status_code
        self.retry_after = retry_after
        super().__init__(f"Slack API error: {error}")


def _person_from_member(member: Dict[str, Any], *, source: str) -> ChannelPerson:
    profile = member.get("profile") if isinstance(member.get("profile"), dict) else {}
    fields = _profile_fields(member)
    return ChannelPerson(
        id=str(member["id"]),
        name=fields.get("name"),
        username=fields.get("username"),
        email=profile.get("email") or None,
        # a multi-channel or single-channel guest
        is_guest=bool(member.get("is_restricted") or member.get("is_ultra_restricted")),
        is_bot=bool(member.get("is_bot")),
        is_deleted=bool(member.get("deleted")),
        source=source,
    )


def _retry_after(value: Optional[str]) -> Optional[int]:
    try:
        return int(value) if value else None
    except ValueError:
        return None


def _parse_json(body: bytes) -> Dict[str, Any]:
    try:
        return json.loads(body) if body else {}
    except ValueError:
        return {}


def _parse_slack_payload(body: bytes) -> Dict[str, Any]:
    """Events API and slash commands send JSON or flat form fields; block
    interactivity sends form-encoded body with the JSON under `payload` —
    without this fallback its nested `team.id` is unreachable."""

    parsed = _parse_json(body)
    if parsed:
        return parsed

    try:
        fields = parse_qs(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return {}

    payload_field = fields.get("payload")
    if not payload_field:
        return {}

    return _parse_json(payload_field[0].encode("utf-8"))


def _parse_block_actions_event(
    payload: Dict[str, Any],
) -> Optional[ChannelInboundEvent]:
    parsed = parse_block_action(payload)
    if parsed is None:
        return None

    token, external_id, locator, user_id = parsed

    return ChannelInboundEvent(
        external_id=external_id,
        kind=ChannelEventKind.ACTION,
        # the space almost certainly already exists (the choice was posted
        # there); TOPIC is a conservative guess for the never-seen case,
        # since block_actions carries no is_im/is_mpim flag to classify from.
        space_kind=ChannelSpaceKind.TOPIC,
        external_locator=locator,
        processed=ChannelInboxEventProcessed(
            content=[{"type": "text", "text": token}],
            sender={"id": user_id},
        ),
        addressed=True,
    )


def _is_enterprise_install(payload: Dict[str, Any]) -> bool:
    """Slack's own `authorizations[0]` is authoritative when present; a flat
    top-level flag (form-encoded slash payloads send it as a string) is the
    fallback."""

    authorizations = payload.get("authorizations")
    if isinstance(authorizations, list) and authorizations:
        first = authorizations[0]
        if isinstance(first, dict) and first.get("is_enterprise_install"):
            return True

    value = payload.get("is_enterprise_install")
    if isinstance(value, str):
        return value.strip().lower() == "true"
    return bool(value)


def _connection_discriminator(payload: Dict[str, Any]) -> Tuple[str, str]:
    """(enterprise_id, team_id), exactly one populated. An org-wide
    Enterprise Grid install spans many workspaces, each firing events with a
    different team_id -- keying on team_id there would fragment one
    installation into many rows, so the discriminator is enterprise_id
    whenever the install is org-wide, team_id otherwise.

    The org-wide field positions come from documentation, not from a captured
    payload. A wrong guess fails as a bare 401, indistinguishable from a bad
    secret, so nothing reports it."""

    authorizations = payload.get("authorizations")
    auth = (
        authorizations[0]
        if isinstance(authorizations, list)
        and authorizations
        and isinstance(authorizations[0], dict)
        else {}
    )

    if _is_enterprise_install(payload):
        enterprise = payload.get("enterprise")
        enterprise_id = (
            auth.get("enterprise_id")
            or payload.get("enterprise_id")
            or (enterprise.get("id") if isinstance(enterprise, dict) else None)
        )
        return (enterprise_id or "", "")

    team = payload.get("team")
    team_id = (
        auth.get("team_id")
        or payload.get("team_id")
        or (team.get("id") if isinstance(team, dict) else None)
    )
    return ("", team_id or "")


def _card_to_markdown(card: Dict[str, Any]) -> str:
    """An approval card as Markdown: bold title, the scope line, and the
    redacted arguments, one per line, as a code block. The tool name and arguments live only
    on the card part, so dropping it posted bare Approve/Deny buttons and the
    user approved blind (QA finding, 2026-09-23)."""

    lines: List[str] = []
    if card.get("title"):
        lines.append(f"**{card['title']}**")
    if card.get("text"):
        lines.append(card["text"])
    details = approval_details(card.get("arguments"))
    if details and isinstance(card.get("arguments"), dict):
        # a literal fence inside an argument would close the block early
        details = details.replace("```", "`\u200b``")
        lines.append(f"```\n{details}\n```")
    elif details:
        lines.append(details)
    return "\n\n".join(lines)


def _render_content(content: List[Dict[str, Any]]) -> tuple:
    """Flatten our internal content parts into (fallback text, Block Kit
    blocks). Buttons degrade to numbered text above BUTTONS_MAX.

    The agent writes standard Markdown, which Slack's `mrkdwn` does not
    speak: headings, `**bold**`, `[label](url)` and tables arrived as literal
    characters. A `markdown` block takes standard Markdown and Slack renders
    it natively (header, rich text, table)."""

    buttons = [item for item in content if item.get("type") == "button"]
    segments: List[str] = []
    for item in content:
        if item.get("type") == "text" and item.get("text"):
            segments.append(item["text"])
        elif item.get("type") == "card":
            segments.append(_card_to_markdown(item))

    has_card = any(item.get("type") == "card" for item in content)
    text = ("\n\n" if has_card else "\n").join(segments)
    blocks: List[Dict[str, Any]] = []

    if buttons:
        options = [
            {
                "label": b.get("label", b.get("id", "")),
                # the token: dropping to id here is what F13 was -- a value
                # that never reaches Slack can never come back on a click.
                "value": b.get("value") or b.get("id", ""),
            }
            for b in buttons
        ]
        rendered = render_buttons_or_degrade(options, buttons_max=BUTTONS_MAX)
        if rendered["type"] != "buttons":
            text = f"{text}\n{rendered['text']}" if text else rendered["text"]
            buttons = []

    # An empty markdown block is rejected wholesale as invalid_blocks, which
    # the fallback `" "` below guards only for the text field (QA, 2026-08-17).
    if text:
        blocks.append({"type": "markdown", "text": text})

    if buttons:
        blocks.append({"type": "actions", "elements": rendered["elements"]})

    return text or " ", blocks


def _team_of(connection: ChannelConnection) -> str:
    """The workspace id events carry as `team_id`. Connections store it in
    `connection_locator`; reading only a flat `team_id` returned "" for every
    real connection, so discovered channels were keyed on `team=""`: a channel
    the bot already answered in read as not added, and adding one created a
    space that no inbound event ever matched (QA finding, 2026-09-23)."""

    data = connection.data if isinstance(connection.data, dict) else {}
    locator = data.get("connection_locator")
    locator = locator if isinstance(locator, dict) else {}
    return data.get("team_id") or locator.get("team_id") or ""


def _membership_from_listing(entry: Dict[str, Any]) -> ChannelSpaceMembership:
    if entry.get("is_member"):
        return ChannelSpaceMembership.MEMBER
    if entry.get("is_private"):
        return ChannelSpaceMembership.INVITE_REQUIRED
    return ChannelSpaceMembership.JOINABLE


def _space_kind_from_listing(entry: Dict[str, Any]) -> ChannelSpaceKind:
    if entry.get("is_im"):
        return ChannelSpaceKind.PRIVATE
    if entry.get("is_mpim"):
        return ChannelSpaceKind.GROUP
    return ChannelSpaceKind.TOPIC
