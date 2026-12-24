"""render module: fold-result -> capability-degraded vocabulary. Pure, no DB."""

import pytest

from oss.src.core.channels.dtos import ChannelCapabilities
from oss.src.core.channels.render.render import (
    extract_final_answer,
    render_indicator,
    render_turn_result,
)


BUTTONS_OK = ChannelCapabilities(
    channel="fake",
    rendering={
        "controls": {"update": True},
        "buttons": {"supported": True, "max": 5},
        "text": {"format": "markdown", "max_chars": 3000},
    },
)

NO_BUTTONS = ChannelCapabilities(
    channel="fake",
    rendering={
        "controls": {"update": True},
        "buttons": {"supported": False, "max": 0},
        "text": {"format": "markdown", "max_chars": 3000},
    },
)

TIGHT_BUTTONS = ChannelCapabilities(
    channel="fake",
    rendering={
        "controls": {"update": True},
        "buttons": {"supported": True, "max": 1},
        "text": {"format": "markdown", "max_chars": 3000},
    },
)

TINY_TEXT = ChannelCapabilities(
    channel="fake",
    rendering={
        "controls": {"update": True},
        "buttons": {"supported": True, "max": 5},
        "text": {"format": "plain", "max_chars": 10},
    },
)

NO_EDIT = ChannelCapabilities(
    channel="fake",
    rendering={
        "controls": {"update": False},
        "buttons": {"supported": True, "max": 5},
        "text": {"format": "plain", "max_chars": 3000},
    },
)


def _folded(text: str, stop_reason: str = "ended"):
    return {
        "messages": [{"role": "assistant", "content": text}],
        "stop_reason": stop_reason,
        "pending_interaction": None,
    }


def test_indicator_is_one_text_part():
    item = render_indicator(capabilities=BUTTONS_OK)

    assert len(item.parts) == 1
    assert item.parts[0].type == "text"
    assert item.parts[0].text


def test_answer_renders_as_single_text_item_under_the_limit():
    items = render_turn_result(capabilities=BUTTONS_OK, folded=_folded("hello there"))

    assert len(items) == 1
    assert len(items[0].parts) == 1
    assert items[0].parts[0].type == "text"
    assert items[0].parts[0].text == "hello there"


def test_answer_over_max_chars_splits_into_multiple_items():
    text = "x" * 25  # TINY_TEXT max_chars=10 -> 3 chunks
    items = render_turn_result(capabilities=TINY_TEXT, folded=_folded(text))

    assert len(items) == 3
    assert all(len(item.parts) == 1 for item in items)
    assert "".join(item.parts[0].text for item in items) == text
    assert all(len(item.parts[0].text) <= 10 for item in items)


def test_pending_interaction_renders_as_card_with_buttons_when_supported():
    folded = {
        "messages": [],
        "stop_reason": "paused",
        "pending_interaction": {
            "id": "int-1",
            "tool": "delete_file",
            "payload": {
                "toolCall": {"name": "delete_file", "arguments": {"path": "/x"}}
            },
        },
    }

    items = render_turn_result(capabilities=BUTTONS_OK, folded=folded)

    assert len(items) == 1
    parts = items[0].parts
    assert parts[0].type == "card"
    assert parts[0].tool == "delete_file"
    assert parts[0].arguments == {"path": "/x"}
    button_parts = [p for p in parts if p.type == "button"]
    assert len(button_parts) == 2
    assert {p.value for p in button_parts} == {"approve", "deny"}

    # the pending-choice shape the outbox persists -- present whether this
    # rendered as buttons or degraded to numbered text.
    assert items[0].choice is not None
    assert {c.token for c in items[0].choice} == {"approve", "deny"}
    assert {c.label for c in items[0].choice} == {"Approve", "Deny"}


def test_pending_interaction_degrades_to_numbered_text_when_buttons_unsupported():
    folded = {
        "messages": [],
        "stop_reason": "paused",
        "pending_interaction": {
            "id": "int-1",
            "tool": "delete_file",
            "payload": {"toolCall": {"name": "delete_file"}},
        },
    }

    items = render_turn_result(capabilities=NO_BUTTONS, folded=folded)

    assert len(items) == 1
    assert len(items[0].parts) == 1
    part = items[0].parts[0]
    assert part.type == "text"
    assert "1. Approve" in part.text
    assert "2. Deny" in part.text

    # the numbered-text degradation still carries the same choice shape --
    # this is what makes a reply of "1" resolvable at all.
    assert items[0].choice is not None
    assert [c.token for c in items[0].choice] == ["approve", "deny"]


def test_pending_interaction_degrades_to_numbered_text_when_option_count_exceeds_max():
    folded = {
        "messages": [],
        "stop_reason": "paused",
        "pending_interaction": {"id": "int-1", "tool": "t", "payload": {}},
    }

    # two options (approve/deny), buttons.max == 1 -> exceeds the ceiling
    items = render_turn_result(capabilities=TIGHT_BUTTONS, folded=folded)

    assert len(items) == 1
    assert items[0].parts[0].type == "text"
    assert "1. Approve" in items[0].parts[0].text


def test_no_raw_thought_or_usage_event_ever_appears_in_rendered_output():
    folded = {
        "messages": [
            {"role": "assistant", "content": "the answer"},
        ],
        "stop_reason": "ended",
        "pending_interaction": None,
    }
    # a fixture that also carried a thought/usage event upstream would never
    # reach here — fold() already drops them (fold.py) — assert the render
    # module does not itself leak anything beyond the message text.
    items = render_turn_result(capabilities=BUTTONS_OK, folded=folded)

    rendered_text = " ".join(part.text or "" for item in items for part in item.parts)
    assert rendered_text == "the answer"
    assert "thought" not in rendered_text.lower()
    assert "usage" not in rendered_text.lower()


def test_no_raw_acp_payload_string_appears_verbatim():
    folded = {
        "messages": [],
        "stop_reason": "paused",
        "pending_interaction": {
            "id": "int-1",
            "tool": "delete_file",
            "payload": {
                "toolCall": {"name": "delete_file", "arguments": {"path": "/x"}},
                "raw_acp_envelope": "SECRET_INTERNAL_PAYLOAD_MARKER",
            },
        },
    }

    items = render_turn_result(capabilities=BUTTONS_OK, folded=folded)

    dumped = [
        part.model_dump(exclude_none=True) for item in items for part in item.parts
    ]
    assert "SECRET_INTERNAL_PAYLOAD_MARKER" not in str(dumped)


def test_edit_capability_flag_is_read_from_controls_update():
    # render module does not itself gate on controls.update (that is the
    # worker's job when choosing post vs edit) — this asserts the capability
    # value the worker reads is exactly what was declared.
    assert NO_EDIT.rendering.controls.update is False
    assert BUTTONS_OK.rendering.controls.update is True


def test_the_approval_card_names_the_interaction_it_answers():
    from oss.src.core.channels.dtos import ChannelCapabilities
    from oss.src.core.channels.render.render import render_turn_result

    folded = {
        "messages": [],
        "stop_reason": "paused",
        "pending_interaction": {"id": "int-9", "tool": "delete_file", "payload": {}},
    }

    (item,) = render_turn_result(
        capabilities=ChannelCapabilities(channel="mock"), folded=folded
    )

    assert item.choice is not None
    assert item.interaction_id == "int-9"


# --- chunking, live QA 2026-09-23 ---------------------------------------------


def test_split_breaks_at_line_boundaries_never_mid_word():
    """Live QA: a 120-line answer split every 3000 characters mid-word
    ("The q" / "uick brown fox") in Slack."""
    from oss.src.core.channels.render.render import _split_text

    lines = [
        f"{i}. The quick brown fox jumps over the lazy dog number {i}."
        for i in range(1, 121)
    ]
    chunks = _split_text("\n".join(lines), 3000)

    assert len(chunks) > 1
    assert all(len(chunk) <= 3000 for chunk in chunks)
    assert [line for chunk in chunks for line in chunk.split("\n")] == lines


def test_split_closes_and_reopens_a_code_fence_across_chunks():
    from oss.src.core.channels.render.render import _split_text

    text = "intro\n```python\n" + "\n".join(f"x{i} = {i}" for i in range(400))
    text += "\n```\nafter"
    chunks = _split_text(text, 1000)

    assert len(chunks) > 1
    assert all(len(chunk) <= 1000 for chunk in chunks)
    assert all(chunk.count("```") % 2 == 0 for chunk in chunks)
    assert chunks[1].startswith("```python\n")


def test_split_of_one_unbroken_word_still_respects_the_limit():
    from oss.src.core.channels.render.render import _split_text

    assert _split_text("a" * 25, 10) == ["a" * 10, "a" * 10, "a" * 5]


def test_split_moves_a_code_block_that_fits_to_the_next_chunk():
    from oss.src.core.channels.render.render import _split_text

    # about 600 characters, with blank lines a plain split would cut at
    block = "```python\n" + ("x = 1\n" * 10 + "\n") * 9 + "```"
    text = ("word " * 300).strip() + "\n\n" + block + "\n\nafter"

    chunks = _split_text(text, 2000)

    assert block in chunks[1]
    assert "```" not in chunks[0]


def test_split_keeps_a_code_block_that_starts_the_chunk_whole():
    from oss.src.core.channels.render.render import _split_text

    # about 1,500 characters, then text with no spaces, so the plain split
    # would cut at a blank line inside the block
    block = "```\n" + ("x = 1\n" * 20 + "\n") * 12 + "```"
    text = block + "\n" + "a" * 1000

    chunks = _split_text(text, 2000)

    assert chunks[0] == block
    assert all(len(chunk) <= 2000 for chunk in chunks)


def test_split_reopens_every_part_with_the_language_tag():
    from oss.src.core.channels.render.render import _split_text

    block = "```python\n" + "x = 1\n" * 1500 + "```"
    chunks = _split_text("Here is the script:\n\n" + block, 2000)

    assert len(chunks) == 5
    assert all(len(chunk) <= 2000 for chunk in chunks)
    assert all(chunk.startswith("```python\n") for chunk in chunks[1:])
    assert all(chunk.count("```") % 2 == 0 for chunk in chunks)


def test_split_keeps_a_block_of_the_full_limit_whole():
    from oss.src.core.channels.render.render import _split_text

    block = "```\n" + "x" * 1991 + "\n```"  # 1,999 characters
    chunks = _split_text("intro " * 10 + "\n\n" + block + "\n\nafter", 2000)

    assert block in chunks
    assert all(len(chunk) <= 2000 for chunk in chunks)


def test_split_ignores_backticks_inside_a_code_line():
    from oss.src.core.channels.render.render import _split_text

    line = 'print("``` and ```")\n'
    block = "```python\n" + line * 200 + "```"
    chunks = _split_text("intro\n\n" + block, 2000)

    assert len(chunks) > 1
    assert all(len(chunk) <= 2000 for chunk in chunks)
    assert all(chunk.startswith("```python\n") for chunk in chunks[1:])
    assert all(chunk.rstrip().endswith("```") for chunk in chunks)


@pytest.mark.parametrize("limit", [2000, 3000, 4096])
def test_split_never_reopens_with_the_content_of_a_long_fence_line(limit):
    from oss.src.core.channels.render.render import _split_text

    chunks = _split_text("```" + "x" * 5000 + "```", limit)

    assert all(len(chunk) <= limit for chunk in chunks)
    assert all(chunk.startswith("```\n") for chunk in chunks[1:])


def test_split_keeps_the_indentation_of_code_lines():
    from oss.src.core.channels.render.render import _split_text

    lines = ["if True:"] + [f"    value_{i} = {i}" for i in range(300)]
    text = "```python\n" + "\n".join(lines) + "\n```"

    chunks = _split_text(text, 2000)

    assert len(chunks) > 1
    code = [
        line
        for chunk in chunks
        for line in chunk.split("\n")
        if line and not line.startswith("```")
    ]
    assert code == lines


def test_split_still_reopens_a_code_block_longer_than_one_chunk():
    from oss.src.core.channels.render.render import _split_text

    block = "```\n" + "x = 1\n" * 500 + "```"
    chunks = _split_text("intro\n\n" + block, 2000)

    assert len(chunks) > 1
    assert all(len(chunk) <= 2000 for chunk in chunks)
    assert all(chunk.count("```") % 2 == 0 for chunk in chunks)


def _said(text):
    return {"role": "assistant", "content": text}


def _called(tool_name, call_id):
    return {
        "role": "tool",
        "content": "",
        "tool_call_id": call_id,
        "tool_name": tool_name,
        "input": {},
    }


def _returned(call_id):
    return {"role": "tool", "content": "ok", "tool_call_id": call_id}


def test_the_reply_holds_only_what_the_agent_said_after_its_last_tool():
    folded = {
        "messages": [
            _said("Reading the thread for context."),
            _called("Read", "c1"),
            _returned("c1"),
            _said("Checking PostHog next."),
            _called("Bash", "c2"),
            _returned("c2"),
            _said("The invite failed because the email casing differs."),
        ],
        "stop_reason": "ended",
        "pending_interaction": None,
    }

    items = render_turn_result(capabilities=BUTTONS_OK, folded=folded)

    assert [part.text for item in items for part in item.parts] == [
        "The invite failed because the email casing differs."
    ]


def test_every_message_after_the_last_tool_stays_in_the_reply():
    messages = [
        _said("Looking."),
        _called("Read", "c1"),
        _returned("c1"),
        _said("First part."),
        _said("Second part."),
    ]

    assert extract_final_answer(messages) == "First part.\nSecond part."


def test_naming_the_session_does_not_cut_off_the_answer():
    for tool_name in ("rename_session", "mcp__agenta-tools__rename_session"):
        messages = [
            _said("Checking."),
            _called("Read", "c1"),
            _returned("c1"),
            _said("Fresh pasta cooks in about two minutes."),
            _called(tool_name, "c2"),
            _returned("c2"),
            _said("Session named."),
        ]

        assert extract_final_answer(messages) == (
            "Fresh pasta cooks in about two minutes.\nSession named."
        )


@pytest.mark.parametrize(
    "tool_name",
    [
        "suggest_replies",
        "mcp__agenta-tools__suggest_replies",
        "mcp.agenta-tools.suggest_replies",
    ],
)
def test_suggesting_replies_does_not_cut_off_the_answer(tool_name):
    messages = [
        _said("Checking."),
        _called("Read", "c1"),
        _returned("c1"),
        _said("The schedules are not set yet."),
        _called(tool_name, "c2"),
        _returned("c2"),
        _said("Let me know."),
    ]

    assert extract_final_answer(messages) == (
        "The schedules are not set yet.\nLet me know."
    )


def test_an_answer_before_a_closing_rename_is_the_answer():
    messages = [
        _said("You have two triggers."),
        _called("rename_agent", "c1"),
        _returned("c1"),
    ]

    assert extract_final_answer(messages) == "You have two triggers."


def test_a_turn_that_stops_on_a_tool_keeps_all_its_text():
    messages = [
        _said("Reading the logs."),
        _called("Read", "c1"),
        _returned("c1"),
        _said("Found two errors, checking the second."),
        _called("Bash", "c2"),
    ]

    assert extract_final_answer(messages) == (
        "Reading the logs.\nFound two errors, checking the second."
    )


def test_a_blank_message_after_the_last_tool_is_not_the_answer():
    messages = [
        _said("The invite failed on email casing."),
        _called("Read", "c1"),
        _returned("c1"),
        _said("\n\n"),
    ]

    assert extract_final_answer(messages) == "The invite failed on email casing."


def test_a_turn_with_no_text_has_no_answer():
    assert extract_final_answer([_called("Read", "c1"), _returned("c1")]) == ""


def test_blank_space_before_a_moved_code_block_is_not_its_own_chunk():
    from oss.src.core.channels.render.render import _split_text

    chunks = _split_text("\n```\n" + "a" * 50 + "\n```" + " tail" * 10, 60)
    assert all(chunk.strip() for chunk in chunks)
    assert chunks[0].startswith("```")
