"""The SDK-owned platform text: what every run gets, and what only a config-editing run gets."""

import pytest

from agenta.sdk.agents.dtos import AgentDrive, SessionContext
from agenta.sdk.agents.platform_instructions import (
    AGENTA_CONFIG_SECTIONS,
    AGENTA_PLATFORM_BASE,
    AGENTA_PLATFORM_BASE_WITHOUT_AGENT_DRIVE,
    DRIVES_GUIDANCE,
    CONFIG_COMMIT_TOOL,
    compose_platform_instructions,
    is_placeholder_agent_name,
    session_context_guidance,
)


def test_base_comes_first_and_applies_to_every_run():
    text = compose_platform_instructions([], [], [])
    assert text.startswith("## Agenta platform")
    assert "## How you work" in text
    assert "## Files and storage" in text
    assert "## What does not work here" in text


def test_config_sections_appear_only_when_the_run_can_commit():
    # A trigger fire or an embedded run has no commit tool, so a page about `commit_revision`,
    # `read_config`, and the rename tools would name capabilities it does not have.
    without = compose_platform_instructions([], [], ["bash", "read_config"])
    assert "## Your configuration" not in without
    assert "rename_session" not in without

    with_tool = compose_platform_instructions([], [], ["bash", CONFIG_COMMIT_TOOL])
    assert "## Your configuration" in with_tool
    assert "## Task, or a change to you?" in with_tool
    assert with_tool.index(AGENTA_PLATFORM_BASE) < with_tool.index(
        AGENTA_CONFIG_SECTIONS
    )


def test_per_run_guidance_follows_the_static_text():
    text = compose_platform_instructions(
        {"github": [], "slack": []}, ["GITHUB_TOKEN"], [CONFIG_COMMIT_TOOL]
    )
    assert text.index("## Task, or a change to you?") < text.index(
        "## Configured credential variables"
    )
    assert text.index("## Configured credential variables") < text.index(
        "## Connected integrations"
    )
    assert "`GITHUB_TOKEN`" in text
    assert "github, slack" in text


def test_file_links_are_relative_and_never_absolute():
    # The chat's link gate resolves a path relative to the working directory and renders an
    # absolute sandbox path as inert text. The prompt must teach the shape that opens.
    assert "[report.md](agent-files/report.md)" in AGENTA_PLATFORM_BASE
    assert "A bare basename for a nested file does not open" in AGENTA_PLATFORM_BASE
    assert "/home/sandbox/" not in AGENTA_PLATFORM_BASE


def test_the_base_tells_the_agent_to_finish_authorized_work():
    # Literal-minded models (GPT-6) stopped after a diagnosis, asked before reversible edits, and
    # treated "why did you stop?" as a new question. These rules close those exits.
    assert "**Finish the job in this turn.**" in AGENTA_PLATFORM_BASE
    assert "**A new message steers the current task.**" in AGENTA_PLATFORM_BASE
    assert "**Work first, ask last.**" in AGENTA_PLATFORM_BASE
    assert "explicit instruction beats a skill." in AGENTA_PLATFORM_BASE
    assert "a rendered screenshot for anything visual" in AGENTA_PLATFORM_BASE
    assert "outside your working directory, or is hard to" not in AGENTA_PLATFORM_BASE


def test_the_base_never_names_a_config_tool_it_cannot_promise():
    # `request_secret` is named with an availability hedge, because it ships through the build
    # kit and a plain run may lack it. The config-only tools are confined to the gated half.
    for tool in ("commit_revision", "read_config", "rename_agent", "create_schedule"):
        assert tool not in AGENTA_PLATFORM_BASE, tool
    assert "`request_secret` is available" in AGENTA_PLATFORM_BASE


# The agent-level app layout --------------------------------------------------------------


def _section(text: str, header: str, next_header: str) -> str:
    return text[text.index(header) : text.index(next_header)]


def test_the_apps_folder_is_introduced_beside_the_tools_folder():
    # `.apps/` is the agent's own app records. It lives next to `.tools/`, so the paragraph
    # sits inside "Installing tools", after the `.tools/` material and before the section ends.
    installing = _section(AGENTA_PLATFORM_BASE, "## Installing tools", "## Credentials")
    assert "`agent-files/.apps/`" in installing
    assert installing.index("`agent-files/.tools/`") < installing.index(
        "`agent-files/.apps/`"
    )
    assert installing.index("`agent-files/.apps/`") < installing.index(
        "Never keep the only copy of anything"
    )
    assert "`agent-files/.apps/`" not in _section(
        AGENTA_PLATFORM_BASE, "## Files and storage", "## Installing tools"
    )


def test_the_apps_paragraph_names_the_records_and_the_data_rule():
    installing = _section(AGENTA_PLATFORM_BASE, "## Installing tools", "## Credentials")
    for record in (
        "`layout.json`",
        "`registry/<session-id>.json`",
        "`notes/<date>-<slug>.md`",
    ):
        assert record in installing, record
    assert "dimmed in the Files pane, not hidden" in installing
    assert "Never store app data files there" in installing
    assert "`apps/<slug>/`" in installing
    assert "`agent-files/apps/<slug>/`" in installing
    # The skill owns the exact write rules; the base only points at it.
    assert "The agenta-apps skill says exactly what to write" in installing
    assert "leave `.apps/` alone" in installing


def test_the_base_section_order_is_unchanged_by_the_apps_paragraph():
    # The paragraph is an insertion, not a reflow: no header added, removed, or moved.
    headers = [
        line for line in AGENTA_PLATFORM_BASE.splitlines() if line.startswith("## ")
    ]
    assert headers == [
        "## Agenta platform",
        "## Who you are, underneath the configuration",
        "## How you work",
        "## How you talk",
        "## Files and storage",
        "## Installing tools",
        "## Credentials",
        "## GitHub and other code work",
        "## What does not work here",
    ]


# The session block ------------------------------------------------------------------------


@pytest.mark.parametrize(
    "name",
    [
        "New agent",
        "new agent",
        "  New   agent  ",
        "New agent 2",
        "NEW AGENT 17",
        "Untitled",
        "Untitled agent",
    ],
)
def test_placeholder_names_are_recognized(name):
    assert is_placeholder_agent_name(name) is True


@pytest.mark.parametrize(
    "name",
    [
        "Changelog writer",
        "Newsletter agent",
        "Agent Smith",
        "Untitled sonata",
        "new",
        # The prefix test read every one of these as a placeholder and told an agent its
        # author's chosen name was not real.
        "New Agent Research",
        "New agent for the support queue",
        "Untitled agent runner",
    ],
)
def test_a_real_name_is_never_read_as_a_placeholder(name):
    # A placeholder is the whole name, not a prefix of one and not a fragment of one.
    assert is_placeholder_agent_name(name) is False


@pytest.mark.parametrize("name", [None, "", "   "])
def test_an_absent_name_is_unknown_rather_than_a_placeholder(name):
    # The server sends no name when it could not read one. Calling that a placeholder told the
    # agent to rename itself over a name nobody had looked at.
    assert is_placeholder_agent_name(name) is False


@pytest.mark.parametrize("name", [None, "", "   "])
def test_an_unknown_agent_name_renders_no_agent_line(name):
    block = session_context_guidance(
        SessionContext(agent_name=name, session_name="Q3 notes", first_turn=False),
        ["rename_agent", "rename_session"],
    )
    assert "Your name is" not in block
    assert "`rename_agent`" not in block
    assert 'This session is named "Q3 notes". Do not rename it.' in block


@pytest.mark.parametrize(
    "tool_names",
    [[], ["rename_agent"], ["rename_session"], ["rename_agent", "rename_session"]],
)
def test_current_facts_are_present_and_each_action_requires_its_tool(tool_names):
    block = session_context_guidance(
        SessionContext(agent_name="New agent", session_name=None, first_turn=True),
        tool_names,
    )
    assert block.startswith("## This session")
    assert 'Your name is "New agent". That is a placeholder.' in block
    assert "This session has no name yet." in block
    assert "This is the first turn of the session." in block
    assert ("`rename_agent`" in block) == ("rename_agent" in tool_names)
    assert ("`rename_session`" in block) == ("rename_session" in tool_names)


@pytest.mark.parametrize("agent_name", ["New agent", "Changelog writer"])
@pytest.mark.parametrize("session_name", [None, "Q3 notes"])
def test_only_unnamed_resources_get_naming_actions(agent_name, session_name):
    block = session_context_guidance(
        SessionContext(
            agent_name=agent_name, session_name=session_name, first_turn=False
        ),
        ["rename_agent", "rename_session"],
    )
    assert ("`rename_agent`" in block) == (agent_name == "New agent")
    assert ("`rename_session`" in block) == (session_name is None)
    assert "This is not the first turn of the session." in block
    if agent_name != "New agent":
        assert "Keep it." in block
    if session_name:
        assert 'This session is named "Q3 notes". Do not rename it.' in block


@pytest.mark.parametrize("tool_names", [["start_session"], ["rename_session"], []])
@pytest.mark.parametrize("agent_slug", ["qa-spawn-a22093df", None, "  "])
def test_the_slug_line_needs_start_session_and_a_known_slug(tool_names, agent_slug):
    """A model that starts a session of itself passed its display name, which the start
    refuses and the approval gate cannot resolve, so the person saw a card although the
    configuration said allow. The slug line names the value that works."""
    block = session_context_guidance(
        SessionContext(agent_name="qa-spawn", agent_slug=agent_slug, first_turn=True),
        tool_names,
    )
    expected = 'Your agent slug is "qa-spawn-a22093df". The `agent` argument'
    shown = "start_session" in tool_names and agent_slug == "qa-spawn-a22093df"
    assert (expected in block) == shown
    assert 'Your name is "qa-spawn". Keep it.' in block


def test_an_unknown_turn_position_renders_no_turn_line():
    block = session_context_guidance(
        SessionContext(agent_name="Changelog writer", session_name=None)
    )
    assert "first turn" not in block


def test_an_unread_session_renders_neither_a_session_line_nor_a_turn_line():
    # This is what a composition with no resolver stamps: the agent name is known, the session
    # was never read. Saying "no name yet" here would make the agent rename a named session.
    block = session_context_guidance(
        SessionContext(
            agent_name="Changelog writer", session_name=None, first_turn=None
        ),
        ["rename_agent", "rename_session"],
    )
    assert "This session has no name yet." not in block
    assert "`rename_session`" not in block
    assert "first turn" not in block
    assert 'Your name is "Changelog writer". Keep it.' in block


def test_a_block_with_nothing_known_is_dropped():
    assert session_context_guidance(SessionContext()) is None


def test_no_context_renders_no_block():
    assert session_context_guidance(None) is None


def test_static_instructions_do_not_duplicate_session_facts_or_naming_actions():
    text = compose_platform_instructions([], [], [CONFIG_COMMIT_TOOL])
    assert "## This session" not in text
    assert "rename_agent" not in text
    assert "rename_session" not in text


def test_channel_guidance_appears_only_when_the_run_can_list_channels():
    # Staging QA: Claude defers MCP tools behind a name-only list, so without a line in the
    # prompt, Haiku answered "where can you post in Slack?" from memory instead of listing.
    without = compose_platform_instructions([], [], ["bash"])
    assert "list_channel_destinations" not in without

    text = compose_platform_instructions(
        [], [], ["list_channel_destinations", "send_channel_message"]
    )
    section = text[text.index("## Slack and Telegram") :]
    assert "call `list_channel_destinations`" in section
    assert "where you can post" in section
    # a tool the run does not have is never named
    assert "read_channel_messages" not in section
    assert "search_channel_messages" not in section


def test_suggest_replies_guidance_appears_only_when_the_run_has_the_tool():
    # A person-free run (trigger, channel, child) has the tool dropped, so it gets no rule.
    assert "## Suggested replies" not in compose_platform_instructions([], [], ["bash"])

    text = compose_platform_instructions([], [], ["suggest_replies", "request_input"])
    section = text[text.index("## Suggested replies") :]
    assert "call `suggest_replies`" in section
    # The non-blocking tool never stands in for the blocking one.
    assert "use `request_input` instead, never both" in section


def test_a_legacy_configuration_and_a_home_drive_keep_todays_text():
    today = compose_platform_instructions([], [], [])
    assert today.startswith(AGENTA_PLATFORM_BASE)
    assert DRIVES_GUIDANCE not in today
    home_only = compose_platform_instructions(
        [], [], [], [AgentDrive(slug="quote-agent-files")], "quote-agent-files"
    )
    assert home_only == today


def test_an_agent_without_a_home_drive_is_never_sent_to_agent_files():
    for drives in ([], [AgentDrive(slug="price-lists")]):
        text = compose_platform_instructions([], [], [], drives, None)
        assert text.startswith(AGENTA_PLATFORM_BASE_WITHOUT_AGENT_DRIVE)
        assert "agent-files" not in text
        assert "## Files and storage" in text
        assert "## What does not work here" in text
    assert "durable" not in AGENTA_PLATFORM_BASE_WITHOUT_AGENT_DRIVE


def test_other_drives_add_the_drives_paragraph():
    text = compose_platform_instructions(
        [],
        [],
        [],
        [
            AgentDrive(slug="quote-agent-files"),
            AgentDrive(slug="price-lists", access="read"),
        ],
        "quote-agent-files",
    )
    assert text.startswith(AGENTA_PLATFORM_BASE)
    assert DRIVES_GUIDANCE in text
    assert "drives/README.md" in text
    assert "](drives/price-lists/prices.csv)" in text
    # "shared" names a visibility, never a writable drive.
    assert "shared" not in DRIVES_GUIDANCE
    # The app shows drives as volumes; the model says "volume" to the person.
    assert 'say "volume"' in DRIVES_GUIDANCE
