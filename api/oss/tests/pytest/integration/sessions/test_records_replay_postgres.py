import asyncio
import json
import uuid
from contextlib import aclosing
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

import oss.src.dbs.postgres.shared.engine as engine_module
import pytest
import pytest_asyncio
from oss.src.apis.fastapi.sessions.live_events import live_event_stream
from oss.src.core.sessions.records.dtos import SessionRecordEvent
from oss.src.core.sessions.records.service import RecordsService
from oss.src.dbs.postgres.sessions.records.dao import RecordsDAO
from oss.src.dbs.postgres.sessions.records.dbes import (
    RecordDBE,
    SessionSequenceCursorDBE,
)
from oss.src.dbs.postgres.shared.engine import get_analytics_engine
from oss.src.utils.env import env
from redis.asyncio import Redis
from sqlalchemy import delete

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]


@pytest_asyncio.fixture(autouse=True)
async def _fresh_analytics_engine(monkeypatch):
    monkeypatch.setattr(env.sessions, "sequence_writes", True)
    engine_module._analytics_engine = None
    yield
    if engine_module._analytics_engine is not None:
        await engine_module._analytics_engine.close()
        engine_module._analytics_engine = None


def _event(
    project_id,
    session_id,
    text="",
    *,
    record_type="message",
    attributes=None,
):
    return SessionRecordEvent(
        project_id=project_id,
        session_id=session_id,
        record_id=uuid.uuid4(),
        turn_id="execution-1",
        record_type=record_type,
        record_source="agent",
        attributes=attributes or {"type": "message", "text": text},
    )


async def test_snapshot_n_followed_by_events_after_n_loses_no_commit():
    project_id = uuid.uuid4()
    session_id = f"replay-{uuid.uuid4()}"
    dao = RecordsDAO(engine=get_analytics_engine())
    service = RecordsService(records_dao=dao)

    try:
        await dao.append(event=_event(project_id, session_id, "one"))
        snapshot = await dao.get_read_state(
            project_id=project_id, session_id=session_id
        )
        await dao.append_many(
            events=[
                _event(
                    project_id, session_id, record_type="done", attributes={"ok": True}
                ),
                _event(project_id, session_id, "three"),
                _event(
                    project_id,
                    session_id,
                    record_type="usage",
                    attributes={"tokens": 1},
                ),
                _event(
                    project_id,
                    session_id,
                    record_type="tool_call",
                    attributes={"id": "tool-1", "name": "read", "input": {}},
                ),
                _event(
                    project_id,
                    session_id,
                    record_type="tool_result",
                    attributes={"id": "tool-1", "output": "ok"},
                ),
                _event(
                    project_id,
                    session_id,
                    record_type="execution.stopped",
                    attributes={
                        "stopped_at": datetime.now(UTC).isoformat(),
                        "reason": "completed",
                    },
                ),
                _event(
                    project_id,
                    session_id,
                    record_type="thought",
                    attributes={"text": "x"},
                ),
                _event(project_id, session_id, "nine"),
            ]
        )

        replay = await service.get_events_after(
            project_id=project_id,
            session_id=session_id,
            after=snapshot.latest_sequence,
        )

        assert snapshot.latest_sequence == 1
        # The runner persists turn completion as a `done` record, and replay reports it as
        # execution.stopped (sequence 2).
        assert [event.sequence for event in replay.events] == [2, 3, 6, 7, 9]
        assert replay.events[0].type == "execution.stopped"
        assert replay.events[1].payload.content == "three"
        assert replay.events[-1].payload.content == "nine"
        assert replay.events[-1].watermark == 9
        assert replay.watermark == 9
    finally:
        async with get_analytics_engine().session() as session:
            await session.execute(
                delete(RecordDBE).where(RecordDBE.project_id == project_id)
            )
            await session.execute(
                delete(SessionSequenceCursorDBE).where(
                    SessionSequenceCursorDBE.project_id == project_id,
                    SessionSequenceCursorDBE.session_id == session_id,
                )
            )


async def test_quarantined_records_are_absent_from_snapshot_pages_and_replay():
    project_id = uuid.uuid4()
    session_id = f"quarantine-{uuid.uuid4()}"
    dao = RecordsDAO(engine=get_analytics_engine())
    service = RecordsService(records_dao=dao)

    try:
        await dao.append(event=_event(project_id, session_id, "visible-before"))
        await dao.append(
            event=_event(project_id, session_id, "refused-tail").model_copy(
                update={"quarantined_at": datetime.now(UTC)}
            )
        )
        await dao.append(event=_event(project_id, session_id, "visible-after"))

        read = await dao.get_read_state(project_id=project_id, session_id=session_id)
        page = await dao.get_records_page(
            project_id=project_id,
            session_id=session_id,
            offset=0,
            limit=10,
            through_sequence=read.latest_sequence,
        )
        replay = await service.get_events_after(
            project_id=project_id,
            session_id=session_id,
            after=0,
        )

        assert read.latest_sequence == 3
        assert [record.sequence for record in page.records] == [1, 3]
        assert [event.sequence for event in replay.events] == [1, 3]
        assert [event.payload.content for event in replay.events] == [
            "visible-before",
            "visible-after",
        ]
        assert replay.watermark == 3
    finally:
        async with get_analytics_engine().session() as session:
            await session.execute(
                delete(RecordDBE).where(RecordDBE.project_id == project_id)
            )
            await session.execute(
                delete(SessionSequenceCursorDBE).where(
                    SessionSequenceCursorDBE.project_id == project_id,
                    SessionSequenceCursorDBE.session_id == session_id,
                )
            )


async def test_legacy_session_replays_ordered_history_and_is_incomplete():
    project_id = uuid.uuid4()
    session_id = f"legacy-{uuid.uuid4()}"
    dao = RecordsDAO(engine=get_analytics_engine())
    service = RecordsService(records_dao=dao)
    now = datetime.now(UTC)

    try:
        async with get_analytics_engine().session() as session:
            session.add_all(
                [
                    RecordDBE(
                        project_id=project_id,
                        record_id=uuid.uuid4(),
                        session_id=session_id,
                        turn_id="execution-legacy",
                        record_index=index,
                        timestamp=now,
                        record_type="message",
                        record_source="agent",
                        attributes={"type": "message", "text": text},
                    )
                    for index, text in enumerate(("first", "second"))
                ]
            )

        read = await dao.get_read_state(project_id=project_id, session_id=session_id)
        replay = await service.get_events_after(
            project_id=project_id,
            session_id=session_id,
            after=0,
        )

        assert read.latest_sequence == 0
        assert read.history_complete is False
        assert replay.watermark == 0
        assert [event.sequence for event in replay.events] == [None, None]
        assert [event.payload.content for event in replay.events] == ["first", "second"]
    finally:
        async with get_analytics_engine().session() as session:
            await session.execute(
                delete(RecordDBE).where(RecordDBE.project_id == project_id)
            )


async def test_replay_stays_in_sequence_order_when_commit_order_differs_from_send_order():
    """Live catch-up skips every record at or below the last sequence it sent. If replay
    followed send order, a call at 2 sent before its result at 1 would move the cursor to
    2 and drop the result. Replay must keep commit (sequence) order."""
    project_id = uuid.uuid4()
    session_id = f"replay-{uuid.uuid4()}"
    dao = RecordsDAO(engine=get_analytics_engine())
    sent_at = datetime.now(UTC)

    def tool_event(record_type, record_index, timestamp, attributes):
        return SessionRecordEvent(
            project_id=project_id,
            session_id=session_id,
            record_id=uuid.uuid4(),
            turn_id="execution-1",
            record_index=record_index,
            timestamp=timestamp,
            record_type=record_type,
            record_source="agent",
            attributes=attributes,
        )

    call = tool_event(
        "tool_call", 0, sent_at, {"id": "tool-1", "name": "read", "input": {}}
    )
    result = tool_event(
        "tool_result",
        1,
        sent_at + timedelta(milliseconds=5),
        {"id": "tool-1", "output": "ok"},
    )

    try:
        await dao.append(event=result)
        await dao.append(event=call)

        replay = await dao.get_records_after(
            project_id=project_id, session_id=session_id, after=0
        )
        assert [r.record_id for r in replay.records] == [
            result.record_id,
            call.record_id,
        ]
        assert [r.sequence for r in replay.records] == [1, 2]
        assert replay.watermark == 2

        after_one = await dao.get_records_after(
            project_id=project_id, session_id=session_id, after=1
        )
        assert [r.record_id for r in after_one.records] == [call.record_id]
    finally:
        async with get_analytics_engine().session() as session:
            await session.execute(
                delete(RecordDBE).where(RecordDBE.project_id == project_id)
            )
            await session.execute(
                delete(SessionSequenceCursorDBE).where(
                    SessionSequenceCursorDBE.project_id == project_id,
                    SessionSequenceCursorDBE.session_id == session_id,
                )
            )


async def test_live_notifications_only_trigger_committed_replay():
    if not env.redis.uri_volatile:
        pytest.skip("Redis is not configured")
    project_id = uuid.uuid4()
    session_id = f"replay-{uuid.uuid4()}"
    dao = RecordsDAO(engine=get_analytics_engine())
    service = RecordsService(records_dao=dao)

    async def replay(after):
        return await service.get_events_after(
            project_id=project_id, session_id=session_id, after=after
        )

    try:
        await dao.append(event=_event(project_id, session_id, "before reconnect"))
        async with Redis.from_url(env.redis.uri_volatile) as redis:
            stream = live_event_stream(
                channel=session_id,
                pubsub_factory=redis.pubsub,
                authorization_check=AsyncMock(return_value=True),
                authorization_recheck_seconds=60,
                heartbeat_seconds=60,
                retry_milliseconds=1000,
                buffer_limit=10,
                replay_query=replay,
            )
            async with aclosing(stream), asyncio.timeout(10):
                assert (await anext(stream)).startswith("retry:")
                assert (
                    json.loads((await anext(stream)).removeprefix("data: "))["sequence"]
                    == 1
                )
                assert (await anext(stream)).startswith("event: ready")
                await dao.append(
                    event=_event(project_id, session_id, "after reconnect")
                )
                for _ in range(2):
                    await redis.publish(session_id, '{"kind":"event","sequence":99}')
                # Pub/Sub preserves order, so the frame follows both replay requests.
                await redis.publish(session_id, '{"kind":"frame"}')
                assert (
                    json.loads((await anext(stream)).removeprefix("data: "))["sequence"]
                    == 2
                )
                assert json.loads((await anext(stream)).removeprefix("data: ")) == {
                    "kind": "frame"
                }
        assert (await replay(2)).events == []
    finally:
        async with get_analytics_engine().session() as session:
            await session.execute(
                delete(RecordDBE).where(RecordDBE.project_id == project_id)
            )
            await session.execute(
                delete(SessionSequenceCursorDBE).where(
                    SessionSequenceCursorDBE.project_id == project_id
                )
            )
