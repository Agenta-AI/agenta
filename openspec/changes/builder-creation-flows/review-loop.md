<!-- review-loop: design=8556c1a0fba8 lenses=simplify,naming -->

**Review loop result** for design `8556c1a0fba8` on repo commit `2d0e67cf7e56352ebcfd8f2726d67a63333cc717`, 3 rounds.

| Lens | Round 1 | Round 2 | Round 3 (final) |
| --- | --- | --- | --- |
| Simplify (Codex) | High | Medium | Low |
| Naming (Opus, Codex) | Medium, Medium | Medium (Codex) | Low (Opus) |

**Fixed:**
- The test session card matches each `start_session` call to its session by `calling_session.tool_call_id`, a new optional field that `start_session` stores. The ordinal map is gone. A call with no match keeps today's rendering.
- The swap no longer promises the same chat after a reload. A reload uses today's open rule, and design.md D10 names the limit.
- "Open agent" and "Test it" in the Builder panel both open a new session of the block's agent. The block never opens the builder page.
- Task 3.6 adds the four new op names to `PLATFORM_OPS`, `DEFAULT_TOOL_DISPLAY` and `CACHE_EFFECT_BY_TOOL`. `suggest_next_steps` shows no fold row.
- The template load flag is `create_only` (default false), so it does not share a name with the `start_session` tool.
- `write_agent_file` answers `{agent, drive_id, path}`, writes to "the drive created with the agent", and refuses with `agent_drive_not_found`.
- `sessionRequest` carries the session row, so "View" opens a session that is not in the pane's latest 50.
- A create-only replay recomposes `first_message` and does not promise the same setup text.
- Smaller renames: `dataEgressRisk`, `request_secret_tool(with_agent)`, the status word `paused` in the proposal, fresh descriptions for the new schedule ops, and a general `_require_builder` refusal text.

**Left on purpose:**
- The `write_agent_file` input stays `content`, because the file write tools that models know use `content`.
- The `?new=agent` parameter keeps its name, because it has one value and reads as "new agent".
- The card label stays "Test session", because the builder starts sessions only to test the agent it builds.
