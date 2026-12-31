from uuid import uuid4

import pytest

from oss.src.core.channels.dtos import (
    ChannelEventKind,
    ChannelEventOrigin,
    ChannelInboxEventCreate,
    ChannelInboxEventData,
    ChannelInboxEventProcessed,
)
from oss.src.dbs.postgres.channels.dao import ChannelsDAO


pytestmark = pytest.mark.integration

LOCATOR = {"team": "T1", "channel": "C1"}


def _event(
    *, connection_id, external_id, origin=ChannelEventOrigin.PUSHED
) -> ChannelInboxEventCreate:
    return ChannelInboxEventCreate(
        connection_id=connection_id,
        external_id=external_id,
        kind=ChannelEventKind.MESSAGE,
        origin=origin,
        data=ChannelInboxEventData(
            external_locator=LOCATOR,
            processed=ChannelInboxEventProcessed(
                content=[{"type": "text", "text": external_id}],
                sender={"id": "U1"},
            ),
        ),
    )


async def test_record_inbox_event_dedups_on_connection_and_external_id(
    channels_scope,
):
    dao = ChannelsDAO(engine=channels_scope["engine"])
    project_id = channels_scope["project_id"]
    connection_id = channels_scope["connection_id"]

    first = await dao.record_inbox_event(
        project_id=project_id,
        event=_event(connection_id=connection_id, external_id="Ev1"),
    )
    second = await dao.record_inbox_event(
        project_id=project_id,
        event=_event(connection_id=connection_id, external_id="Ev1"),
    )

    assert first is not None
    assert second is None

    rows = await dao.query_inbox_events(project_id=project_id)
    assert len(rows) == 1
    assert rows[0].id == first.id


async def test_record_inbox_events_bulk_preserves_fetch_order(channels_scope):
    dao = ChannelsDAO(engine=channels_scope["engine"])
    project_id = channels_scope["project_id"]
    connection_id = channels_scope["connection_id"]

    events = [
        _event(
            connection_id=connection_id,
            external_id=f"bulk-{i}",
            origin=ChannelEventOrigin.PULLED,
        )
        for i in range(5)
    ]

    inserted = await dao.record_inbox_events(project_id=project_id, events=events)

    assert [e.external_id for e in inserted] == [f"bulk-{i}" for i in range(5)]
    assert [e.id for e in inserted] == sorted(e.id for e in inserted)


async def test_query_events_since_orders_pulled_before_pushed_by_origin(
    channels_scope,
):
    dao = ChannelsDAO(engine=channels_scope["engine"])
    project_id = channels_scope["project_id"]
    connection_id = channels_scope["connection_id"]

    pushed = await dao.record_inbox_event(
        project_id=project_id,
        event=_event(connection_id=connection_id, external_id="pushed-first"),
    )
    space_id = pushed.id  # any UUID works as space_id for this DAO-level test
    await dao.attach_space(project_id=project_id, event_id=pushed.id, space_id=space_id)

    # backfill arrives (wall-clock) AFTER the push, but must sort BEFORE it.
    pulled = await dao.record_inbox_events(
        project_id=project_id,
        events=[
            _event(
                connection_id=connection_id,
                external_id="pulled-after",
                origin=ChannelEventOrigin.PULLED,
            )
        ],
    )
    await dao.attach_space(
        project_id=project_id, event_id=pulled[0].id, space_id=space_id
    )

    rows = await dao.query_events_since(
        project_id=project_id, space_id=space_id, after_event_id=None
    )

    assert [row.external_id for row in rows] == ["pulled-after", "pushed-first"]


async def test_query_events_since_none_reads_the_whole_log(channels_scope):
    dao = ChannelsDAO(engine=channels_scope["engine"])
    project_id = channels_scope["project_id"]
    connection_id = channels_scope["connection_id"]

    event = await dao.record_inbox_event(
        project_id=project_id,
        event=_event(connection_id=connection_id, external_id="only-one"),
    )
    space_id = event.id
    await dao.attach_space(project_id=project_id, event_id=event.id, space_id=space_id)

    rows = await dao.query_events_since(
        project_id=project_id, space_id=space_id, after_event_id=None
    )

    assert len(rows) == 1
    assert rows[0].external_id == "only-one"


async def test_query_events_since_range_excludes_the_offset_itself(channels_scope):
    dao = ChannelsDAO(engine=channels_scope["engine"])
    project_id = channels_scope["project_id"]
    connection_id = channels_scope["connection_id"]

    first = await dao.record_inbox_event(
        project_id=project_id,
        event=_event(connection_id=connection_id, external_id="first"),
    )
    space_id = first.id
    await dao.attach_space(project_id=project_id, event_id=first.id, space_id=space_id)

    second = await dao.record_inbox_event(
        project_id=project_id,
        event=_event(connection_id=connection_id, external_id="second"),
    )
    await dao.attach_space(project_id=project_id, event_id=second.id, space_id=space_id)

    rows = await dao.query_events_since(
        project_id=project_id, space_id=space_id, after_event_id=first.id
    )

    assert [row.external_id for row in rows] == ["second"]


async def test_query_events_since_stops_at_the_addressing_event(channels_scope):
    """A turn's range ends at its own mention: what arrived after it belongs
    to the next turn."""
    dao = ChannelsDAO(engine=channels_scope["engine"])
    project_id = channels_scope["project_id"]
    connection_id = channels_scope["connection_id"]

    rows = []
    for name in ("before", "mention", "after"):
        rows.append(
            await dao.record_inbox_event(
                project_id=project_id,
                event=_event(connection_id=connection_id, external_id=name),
            )
        )
    space_id = rows[0].id
    for row in rows:
        await dao.attach_event_to_space(
            project_id=project_id, event_id=row.id, space_id=space_id
        )

    bounded = await dao.query_events_since(
        project_id=project_id,
        space_id=space_id,
        after_event_id=None,
        through_event_id=rows[1].id,
    )

    assert [row.external_id for row in bounded] == ["before", "mention"]


async def test_query_events_since_reads_nothing_for_another_project(channels_scope):
    dao = ChannelsDAO(engine=channels_scope["engine"])
    project_id = channels_scope["project_id"]

    event = await dao.record_inbox_event(
        project_id=project_id,
        event=_event(connection_id=channels_scope["connection_id"], external_id="own"),
    )
    space_id = event.id
    await dao.attach_space(project_id=project_id, event_id=event.id, space_id=space_id)

    rows = await dao.query_events_since(
        project_id=uuid4(), space_id=space_id, after_event_id=None
    )

    assert rows == []


async def test_mark_inbox_event_consumed_sets_the_flag_once(channels_scope):
    dao = ChannelsDAO(engine=channels_scope["engine"])
    project_id = channels_scope["project_id"]
    connection_id = channels_scope["connection_id"]

    event = await dao.record_inbox_event(
        project_id=project_id,
        event=_event(connection_id=connection_id, external_id="Approve"),
    )
    assert event.flags.is_consumed is False

    marked = await dao.mark_inbox_event_consumed(
        project_id=project_id, event_id=event.id
    )
    again = await dao.mark_inbox_event_consumed(
        project_id=project_id, event_id=event.id
    )

    assert marked.flags.is_consumed is True
    assert again.flags.is_consumed is True
    rows = await dao.query_inbox_events(project_id=project_id)
    assert rows[0].flags.is_consumed is True


async def test_inbox_event_round_trips_sent_at(channels_scope):
    from datetime import datetime, timezone

    dao = ChannelsDAO(engine=channels_scope["engine"])
    project_id = channels_scope["project_id"]
    sent_at = datetime(2023, 11, 14, 22, 13, 20, 100, tzinfo=timezone.utc)
    event = _event(connection_id=channels_scope["connection_id"], external_id="EvT")
    event.data.processed.sent_at = sent_at
    event.data.processed.message_ref = "1700000000.000100"

    recorded = await dao.record_inbox_event(project_id=project_id, event=event)
    unstamped = await dao.record_inbox_event(
        project_id=project_id,
        event=_event(connection_id=channels_scope["connection_id"], external_id="EvU"),
    )

    assert recorded.sent_at == sent_at
    assert recorded.data.processed.message_ref == "1700000000.000100"
    # a row the adapter could not date takes its arrival time, never null
    assert unstamped.sent_at is not None
