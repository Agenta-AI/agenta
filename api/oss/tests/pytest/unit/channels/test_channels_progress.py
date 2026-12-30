"""What a chat shows while a run works, when it fails, and when it is stopped:
tool steps, the error mark, "Stopped.", and a question the chat cannot show."""

import asyncio
from types import SimpleNamespace

import pytest

from oss.src.core.channels.adapters.registry import ChannelAdapterRegistry
from oss.src.core.channels.adapters.slack.capabilities import fetch_slack_capabilities
from oss.src.core.channels.render.approval import approval_title, step_label
from oss.src.core.channels.render.render import (
    FAILED_START_TEXT,
    NO_ANSWER_TEXT,
    render_failed_start,
)
from oss.src.core.channels.service import ChannelsService
from oss.src.core.sessions.interactions.dtos import SessionInteractionKind
from oss.src.core.sessions.records.service import RecordsService
from oss.src.core.sessions.turns.service import SessionTurnsService
from oss.src.tasks.asyncio.channels.outbox import ChannelsOutboxWorker
from oss.src.utils import locking

from oss.tests.pytest.unit.channels.contract.fakes import WellBehavedFakeAdapter
from oss.tests.pytest.unit.channels.discord.socket_fakes import FakeLocks
from oss.tests.pytest.unit.channels.test_channels_outbox_worker import (
    PROJECT_ID,
    FakeChannelsDAO,
    FakeRecordsDAO,
    FakeTurnsDAO,
    _FakeInteractionsService,
    _seed_connection_and_thread,
)

SESSION, TURN = "sess-progress", "turn-progress"
QUESTION_TEXT = (
    "The agent needs an answer that this chat cannot show. Open the session in "
    "Agenta to answer, or ask the agent's owner."
)


class _Adapter(WellBehavedFakeAdapter):
    """Records every message and step in the order the platform gets them."""

    def __init__(self, *, steps=False, update=True, progress_reopens=False):
        super().__init__()
        controls = self._capabilities["rendering"]["controls"]
        controls["steps"] = steps
        controls["progress_reopens"] = progress_reopens
        controls["update"] = update
        self.sent = []
        self.parts = []
        self.step_started = asyncio.Event()
        self.step_gate = asyncio.Event()
        self.step_gate.set()
        self.step_error = None

    async def post_message(self, *, content, **kwargs):
        self.sent.append(content[-1].get("text"))
        self.parts += content
        return await super().post_message(content=content, **kwargs)

    async def edit_message(self, *, content, **kwargs):
        self.sent.append(content[-1].get("text"))
        self.parts += content
        return await super().edit_message(content=content, **kwargs)

    async def post_step(self, *, connection, locator, label):
        self.step_started.set()
        await self.step_gate.wait()
        if self.step_error:
            raise self.step_error
        self.sent.append(("step", label))


class _Chat:
    def __init__(self, adapter, *, waiting=None):
        self.adapter = adapter
        self.dao = FakeChannelsDAO()
        self.records = FakeRecordsDAO()
        self.waiting = waiting or []
        self.worker = self.new_worker()

    def new_worker(self):
        return ChannelsOutboxWorker(
            channels_service=ChannelsService(
                channels_dao=self.dao,
                adapter_registry=ChannelAdapterRegistry(
                    adapters={"fake": self.adapter}
                ),
            ),
            turns_service=SessionTurnsService(turns_dao=FakeTurnsDAO()),
            records_service=RecordsService(self.records),
            interactions_service=_FakeInteractionsService(rows=self.waiting),
            progress_interval_seconds=0.01,
        )

    async def open(self):
        _, self.thread = await _seed_connection_and_thread(self.dao, SESSION)
        return self

    def record(self, kind, **attributes):
        self.records.seed(
            session_id=SESSION, turn_id=TURN, record_type=kind, attributes=attributes
        )

    async def start(self):
        await self.worker.on_turn_started(
            project_id=PROJECT_ID, thread=self.thread, turn_id=TURN, session_id=SESSION
        )

    async def end(self, worker=None):
        await (worker or self.worker).on_turn_ended(
            project_id=PROJECT_ID, thread=self.thread, turn_id=TURN, session_id=SESSION
        )

    @property
    def content(self):
        return [
            part
            for row in self.dao.outbox.values()
            for part in (row.data.processed or {}).get("content", [])
        ]


@pytest.fixture(autouse=True)
def _no_reread_wait(monkeypatch):
    monkeypatch.setattr(
        "oss.src.tasks.asyncio.channels.outbox._EMPTY_FOLD_BACKOFF_SECONDS", 0
    )


async def _until(condition):
    async with asyncio.timeout(2):
        while not condition():
            await asyncio.sleep(0.005)


def _waits_for(token, kind):
    return SimpleNamespace(id=f"row-{token}", token=token, status="pending", kind=kind)


# --- tool steps --------------------------------------------------------------


async def test_a_repeated_turn_end_keeps_the_time_of_the_card():
    chat = await _Chat(_Adapter(), waiting=[_waits_for("gate", "user_approval")]).open()
    chat.record("interaction_request", id="gate", payload={"toolCall": {"name": "t"}})
    chat.record("done", stopReason="paused")
    await chat.end()
    first = chat.dao.threads[chat.thread.id].data.pending_choice

    await chat.end()  # a second handler, with the thread it read before the card

    again = chat.dao.threads[chat.thread.id].data.pending_choice
    assert first.interaction_id == "row-gate"
    assert again is not first and again.posted_at == first.posted_at


async def test_each_tool_is_shown_once_and_housekeeping_is_left_out():
    chat = await _Chat(_Adapter(steps=True, update=False)).open()
    await chat.start()

    chat.record("tool_call", id="1", name="mcp__linear__search_issues", input={"q": 1})
    chat.record("tool_call", id="1", name="other title", input={"q": 2})
    chat.record("tool_call", id="2", name="mcp__agenta-tools__rename_session")
    chat.record("tool_call", id="3", name="cat /srv/customers.csv")
    await _until(lambda: ("step", "a tool") in chat.adapter.sent)
    await asyncio.sleep(0.05)
    chat.record("message", text="Done.")
    chat.record("done", stopReason="end_turn")
    await chat.end()

    assert chat.adapter.sent == [
        "Thinking…",
        ("step", "Search issues"),
        ("step", "a tool"),
        "Done.",
    ]


async def test_a_channel_that_declares_no_steps_gets_none():
    for update in (True, False):
        chat = await _Chat(_Adapter(steps=False, update=update)).open()
        await chat.start()
        chat.record("tool_call", id="1", name="search_issues")
        await asyncio.sleep(0.05)
        chat.record("message", text="Done.")
        await chat.end()

        assert not [entry for entry in chat.adapter.sent if isinstance(entry, tuple)]


async def test_the_answer_waits_for_a_step_on_its_way_and_no_step_follows_it():
    adapter = _Adapter(steps=True, update=False)
    adapter.step_gate.clear()
    chat = await _Chat(adapter).open()
    await chat.start()
    chat.record("tool_call", id="1", name="search_issues")
    chat.record("tool_call", id="2", name="read_file")
    await asyncio.wait_for(adapter.step_started.wait(), 2)

    chat.record("message", text="Done.")
    chat.record("done", stopReason="end_turn")
    ending = asyncio.create_task(chat.end())
    await asyncio.sleep(0.05)
    assert "Done." not in adapter.sent
    adapter.step_gate.set()
    await ending
    await asyncio.sleep(0.05)

    assert adapter.sent == ["Thinking…", ("step", "Search issues"), "Done."]


async def test_a_step_that_fails_is_not_repeated_and_the_answer_arrives():
    adapter = _Adapter(steps=True, update=False)
    adapter.step_error = RuntimeError("platform is down")
    chat = await _Chat(adapter).open()
    await chat.start()
    chat.record("tool_call", id="1", name="search_issues")
    await asyncio.wait_for(adapter.step_started.wait(), 2)
    adapter.step_error = None
    chat.record("tool_call", id="2", name="read_file")
    await _until(lambda: ("step", "Read file") in adapter.sent)
    chat.record("message", text="Done.")
    await chat.end()

    assert adapter.sent == ["Thinking…", ("step", "Read file"), "Done."]


# --- a platform where progress reopens a finished conversation ---------------


@pytest.fixture
def locks(monkeypatch):
    return FakeLocks().install(monkeypatch)


async def _open_reopening_chat(**kwargs):
    adapter = _Adapter(steps=True, update=False, progress_reopens=True)
    return adapter, await _Chat(adapter, **kwargs).open()


async def test_another_workers_answer_waits_for_the_step_and_ends_the_steps(locks):
    adapter, chat = await _open_reopening_chat()
    await chat.start()
    adapter.step_gate.clear()
    chat.record("tool_call", id="1", name="search_issues")
    await asyncio.wait_for(adapter.step_started.wait(), 2)
    chat.record("message", text="Done.")

    ending = asyncio.create_task(chat.end(chat.new_worker()))
    await asyncio.sleep(0.05)
    assert "Done." not in adapter.sent
    adapter.step_gate.set()
    await asyncio.wait_for(ending, 2)
    chat.record("tool_call", id="2", name="read_file")
    await asyncio.sleep(0.05)
    await chat.worker.stop_progress(TURN)

    assert adapter.sent == ["Thinking…", ("step", "Search issues"), "Done."]
    assert locks.owners == {}


async def test_no_step_follows_a_question_that_another_worker_posted(locks):
    adapter, chat = await _open_reopening_chat(
        waiting=[_waits_for("gate", "user_approval")]
    )
    await chat.start()
    # The step loop of the first worker has not read the pause yet.
    chat.worker.records_service = RecordsService(FakeRecordsDAO())
    chat.record("interaction_request", id="gate", payload={"toolCall": {"name": "t"}})
    chat.record("done", stopReason="paused")
    await chat.end(chat.new_worker())
    late = FakeRecordsDAO()
    late.seed(
        session_id=SESSION,
        turn_id=TURN,
        record_type="tool_call",
        attributes={"id": "1", "name": "search_issues"},
    )
    chat.worker.records_service = RecordsService(late)
    await asyncio.sleep(0.05)
    await chat.worker.stop_progress(TURN)

    assert not [entry for entry in adapter.sent if isinstance(entry, tuple)]


async def test_a_late_start_event_posts_nothing_after_the_answer(locks):
    adapter, chat = await _open_reopening_chat()
    chat.record("message", text="Done.")
    chat.record("done", stopReason="end_turn")
    await chat.end()

    await chat.start()

    assert adapter.sent == ["Done."]


async def test_progress_is_dropped_while_another_post_holds_the_conversation(locks):
    adapter, chat = await _open_reopening_chat()
    locks.owners[f"channels:conversation:{chat.thread.id}"] = "another worker"

    await chat.start()

    assert adapter.sent == []
    await chat.worker.stop_progress(TURN)


async def test_a_step_is_dropped_while_another_post_holds_the_conversation(locks):
    adapter, chat = await _open_reopening_chat()
    await chat.start()
    locks.owners[f"channels:conversation:{chat.thread.id}"] = "another worker"
    chat.record("tool_call", id="1", name="search_issues")
    await asyncio.sleep(0.05)
    await chat.worker.stop_progress(TURN)

    assert adapter.sent == ["Thinking…"]


async def test_without_redis_the_answer_arrives_and_progress_does_not(monkeypatch):
    async def no_answer(*_, **__):
        raise ConnectionError("redis is down")

    monkeypatch.setattr(locking, "acquire_lock", no_answer)
    adapter, chat = await _open_reopening_chat()
    await chat.start()
    chat.record("message", text="Done.")

    await asyncio.wait_for(chat.end(), 2)

    assert adapter.sent == ["Done."]


async def test_a_platform_where_progress_changes_nothing_takes_no_lock(monkeypatch):
    async def unexpected(*_, **__):
        raise AssertionError("no lock is needed")

    monkeypatch.setattr(locking, "acquire_lock", unexpected)
    chat = await _Chat(_Adapter(steps=True, update=False)).open()
    await chat.start()
    chat.record("message", text="Done.")
    await chat.end()

    assert chat.adapter.sent == ["Thinking…", "Done."]


def test_a_step_and_an_approval_name_a_tool_the_same_way():
    tool = "mcp__linear__search_issues"
    assert step_label(tool) == "Search issues"
    assert approval_title("search_issues") == "Approval needed: Search issues"
    assert step_label("cat /srv/customers.csv") == "a tool"
    assert step_label(None) == "a tool"


# --- the error mark ----------------------------------------------------------


@pytest.mark.parametrize(
    "ending",
    [
        [("done", {"stopReason": "error"})],
        # a run that threw or was lost: an error, then a `done` with no reason
        [("error", {"message": "boom"}), ("done", {})],
    ],
)
async def test_a_run_that_fails_after_some_text_marks_only_its_last_part(ending):
    adapter = _Adapter()
    adapter._capabilities["rendering"]["text"]["max_chars"] = 12
    chat = await _Chat(adapter).open()
    chat.record("message", text="Let me check the logs.")
    for kind, attributes in ending:
        chat.record(kind, **attributes)

    await chat.end()

    assert [part.get("error") for part in adapter.parts] == [None, None, True]


@pytest.mark.parametrize("stop_reason", ["end_turn", "cancelled"])
async def test_a_run_that_did_not_fail_has_no_error_mark(stop_reason):
    chat = await _Chat(_Adapter()).open()
    chat.record("message", text="Here it is.")
    chat.record("done", stopReason=stop_reason)

    await chat.end()

    assert [part["text"] for part in chat.adapter.parts] == ["Here it is."]
    assert "error" not in chat.adapter.parts[0]


async def test_a_run_with_no_answer_or_no_start_is_marked():
    chat = await _Chat(_Adapter()).open()
    chat.record("done", stopReason="end_turn")
    await chat.end()
    assert chat.adapter.parts == [
        {"type": "text", "text": NO_ANSWER_TEXT, "format": "markdown", "error": True}
    ]

    part = render_failed_start(capabilities=fetch_slack_capabilities()).parts[0]
    assert (part.text, part.error) == (FAILED_START_TEXT, True)


# --- a stopped run -----------------------------------------------------------


async def test_a_run_stopped_before_any_text_says_stopped(caplog):
    chat = await _Chat(_Adapter()).open()
    await chat.start()
    chat.record("done", stopReason="cancelled")

    with caplog.at_level("ERROR"):
        await chat.end()

    assert chat.adapter.sent == ["Thinking…", "Stopped."]
    assert "error" not in chat.adapter.parts[-1]
    assert not caplog.records


async def test_nothing_follows_a_stop_during_an_approval():
    chat = await _Chat(_Adapter(), waiting=[]).open()  # the stop closed the approval
    chat.record("interaction_request", id="int-1", payload={"toolCall": {"name": "x"}})
    chat.record("done", stopReason="paused")

    await chat.end()

    assert chat.adapter.sent == []


# --- a question the chat cannot show ------------------------------------------

_APPROVAL = SessionInteractionKind.user_approval


@pytest.mark.parametrize(
    "waiting",
    [
        [_waits_for("int-1", SessionInteractionKind.user_input)],
        [_waits_for("int-1", SessionInteractionKind.client_tool)],
        [_waits_for("int-0", _APPROVAL), _waits_for("int-1", _APPROVAL)],
        [
            _waits_for("int-0", _APPROVAL),
            _waits_for("int-1", SessionInteractionKind.user_input),
        ],
    ],
)
async def test_anything_but_one_approval_points_to_agenta(waiting):
    chat = await _Chat(_Adapter(), waiting=waiting).open()
    chat.record(
        "interaction_request", id="int-1", payload={"toolName": "request_input"}
    )
    chat.record("done", stopReason="paused")

    await chat.end()

    assert [part.get("text") for part in chat.content] == [QUESTION_TEXT]
    assert chat.dao.threads[chat.thread.id].data.pending_choice is None


async def test_one_approval_still_gets_its_card():
    chat = await _Chat(_Adapter(), waiting=[_waits_for("int-1", _APPROVAL)]).open()
    chat.record("interaction_request", id="int-1", payload={"toolName": "delete_file"})
    chat.record("done", stopReason="paused")

    await chat.end()

    assert [part["type"] for part in chat.content] == ["card", "button", "button"]
