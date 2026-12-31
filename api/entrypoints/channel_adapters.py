"""The first-party channel adapter set, built once for every composition root."""

from typing import Optional
from uuid import UUID

from oss.src.core.channels.adapters.agenta.adapter import AgentaAdapter
from oss.src.core.channels.adapters.bridge.adapter import BridgeAdapter
from oss.src.core.channels.adapters.discord.adapter import DiscordAdapter
from oss.src.core.channels.adapters.embed.adapter import EmbedAdapter
from oss.src.core.channels.adapters.linear.adapter import LinearAdapter
from oss.src.core.channels.adapters.mock.adapter import MockAdapter
from oss.src.core.channels.adapters.registry import ChannelAdapterRegistry
from oss.src.core.channels.adapters.slack.adapter import SlackAdapter
from oss.src.core.channels.adapters.telegram.adapter import TelegramAdapter
from oss.src.core.channels.adapters.telegram_hosted.adapter import (
    HostedTelegramAdapter,
)
from oss.src.core.channels.adapters.teams.adapter import TeamsAdapter
from oss.src.core.channels.adapters.whatsapp.adapter import WhatsAppAdapter
from oss.src.core.access.service import get_access_service
from oss.src.core.access.permissions.types import Permission
from oss.src.dbs.postgres.channels.dao import ChannelsDAO
from oss.src.services.api_key_service import principal_of_api_key, use_api_key
from oss.src.core.auth.api_key_refusals import count_api_key_refusal


async def _resolve_agenta_api_key_project(raw_key: str) -> Optional[str]:
    """The key's project, or None when the key cannot speak on the agenta
    channel. A post runs the bound agent, so the key's user must hold
    RUN_CHANNELS in that project: without it, any project member's key --
    a viewer's -- could run agents it may not run anywhere else. None refuses
    exactly as an unknown key does. Wired here, not in core, since the
    composition root is where concrete dependencies get built."""

    api_key = await use_api_key(key=raw_key)
    if not api_key:
        # Counted and logged like a refusal in the auth middleware. The answer stays the
        # adapter's own refusal.
        await count_api_key_refusal(
            token=raw_key,
            source="channel_agenta",
            status_when_limited=401,
        )
        return None

    project_id = str(api_key.project_id)
    if api_key.service_account_id is None and api_key.created_by_id is None:
        return None

    # The key's principal decides: a personal key's user (its role, its
    # membership), or a service key's account (its stored role).
    decision = await get_access_service().decide(
        authority=None,
        principal=principal_of_api_key(api_key),
        action=Permission.RUN_CHANNELS,
        project_id=UUID(project_id),
    )
    if not decision.allowed:
        return None

    return project_id


def build_channel_adapter_registry() -> ChannelAdapterRegistry:
    # Stateless: the connection is passed per call, never held. Every bridge
    # shares one registration -- the installation is on the connection.
    return ChannelAdapterRegistry(
        adapters={
            "slack": SlackAdapter(),
            "telegram": TelegramAdapter(),
            "telegram_hosted": HostedTelegramAdapter(),
            "whatsapp": WhatsAppAdapter(),
            "teams": TeamsAdapter(),
            "linear": LinearAdapter(),
            "discord": DiscordAdapter(),
            "mock": MockAdapter(),
            "bridge": BridgeAdapter(),
            "agenta": AgentaAdapter(
                channels_dao=ChannelsDAO(),
                resolve_project=_resolve_agenta_api_key_project,
            ),
            "embed": EmbedAdapter(),
        }
    )
