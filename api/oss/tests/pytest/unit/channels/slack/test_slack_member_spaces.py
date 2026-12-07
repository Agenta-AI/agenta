"""`list_member_spaces`: the channels the bot is in, for the channel tools'
destination list. One `users.conversations` read, not the whole workspace's
channel listing."""

from uuid import uuid4

import pytest

from oss.src.core.channels.adapters.telegram.adapter import TelegramAdapter
from oss.src.core.channels.dtos import ChannelConnection, ChannelSpaceKind
from oss.src.core.channels.types import ChannelNotSupported
from oss.tests.pytest.unit.channels.slack.fake_slack import make_adapter_and_workspace

pytestmark = pytest.mark.asyncio


def _connection() -> ChannelConnection:
    return ChannelConnection(
        id=uuid4(),
        slug="slack-connection",
        channel="slack",
        external_key=uuid4(),
        data={
            "bot_token": "xoxb-fake",
            "connection_locator": {"team_id": "T1"},
        },
    )


async def test_list_member_spaces_follows_cursor_and_skips_non_members():
    adapter, workspace, transport = make_adapter_and_workspace()
    for index in range(5):
        workspace.add_channel(id=f"C{index}", name=f"chan-{index}", is_member=True)
    workspace.add_channel(id="CX", name="not-in", is_member=False)
    workspace.add_channel(id="CP", name="secret", is_member=True, is_private=True)

    adapter._member_page_size = 2  # force paging
    spaces = await adapter.list_member_spaces(connection=_connection())

    names = sorted(space.display_name for space in spaces)
    assert names == ["chan-0", "chan-1", "chan-2", "chan-3", "chan-4", "secret"]
    assert all(space.external_locator["team"] == "T1" for space in spaces)
    assert {space.kind for space in spaces} == {ChannelSpaceKind.TOPIC}
    calls = [
        r for r in transport.requests if r.url.path.endswith("users.conversations")
    ]
    assert len(calls) > 1
    assert calls[0].url.params["types"] == "public_channel,private_channel"


async def test_list_member_spaces_skips_group_dms():
    adapter, workspace, _ = make_adapter_and_workspace()
    workspace.add_channel(id="C1", name="general", is_member=True)
    workspace.add_channel(id="G1", name="mpdm-a--b", is_member=True, is_mpim=True)

    spaces = await adapter.list_member_spaces(connection=_connection())

    assert [space.external_locator["channel"] for space in spaces] == ["C1"]


async def test_telegram_has_no_member_listing():
    with pytest.raises(ChannelNotSupported):
        await TelegramAdapter().list_member_spaces(connection=_connection())


async def test_a_rate_limit_waits_and_retries_the_same_page(monkeypatch):
    import oss.src.core.channels.adapters.slack.adapter as slack_adapter

    waits = []

    async def _record_wait(seconds):
        waits.append(seconds)

    monkeypatch.setattr(slack_adapter.asyncio, "sleep", _record_wait)
    adapter, workspace, transport = make_adapter_and_workspace()
    for index in range(3):
        workspace.add_channel(id=f"C{index}", name=f"chan-{index}", is_member=True)
    transport.force_error(
        "users.conversations",
        error="ratelimited",
        status_code=429,
        headers={"Retry-After": "2"},
    )

    spaces = await adapter.list_member_spaces(connection=_connection())

    assert len(spaces) == 3
    assert waits == [2]
    first, retry = transport.requests[:2]
    assert first.url.params == retry.url.params


async def test_a_listing_that_stays_rate_limited_raises_rate_limited(monkeypatch):
    import oss.src.core.channels.adapters.slack.adapter as slack_adapter
    from oss.src.core.channels.types import ChannelRateLimited

    async def _no_wait(_seconds):
        return None

    monkeypatch.setattr(slack_adapter.asyncio, "sleep", _no_wait)
    adapter, _workspace, transport = make_adapter_and_workspace()
    for _ in range(slack_adapter._LISTING_RATE_LIMIT_ATTEMPTS):
        transport.force_error(
            "conversations.list",
            error="ratelimited",
            status_code=429,
            headers={"Retry-After": "2"},
        )

    with pytest.raises(ChannelRateLimited) as raised:
        await adapter.discover_spaces(connection=_connection())

    assert raised.value.retry_after == 2
    assert len(transport.requests) == slack_adapter._LISTING_RATE_LIMIT_ATTEMPTS


async def test_a_long_rate_limit_fails_at_once_without_retrying(monkeypatch):
    import oss.src.core.channels.adapters.slack.adapter as slack_adapter
    from oss.src.core.channels.types import ChannelRateLimited

    waits = []

    async def _record_wait(seconds):
        waits.append(seconds)

    monkeypatch.setattr(slack_adapter.asyncio, "sleep", _record_wait)
    adapter, _workspace, transport = make_adapter_and_workspace()
    transport.force_error(
        "conversations.list",
        error="ratelimited",
        status_code=429,
        headers={"Retry-After": "40"},
    )

    with pytest.raises(ChannelRateLimited) as raised:
        await adapter.discover_spaces(connection=_connection())

    assert raised.value.retry_after == 40
    assert waits == []
    assert len(transport.requests) == 1
