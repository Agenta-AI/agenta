# Design

## Context

See proposal.md for the motivation and specs/agent-suggested-replies/spec.md for the behavior.

- The runner knows three resolved tool kinds: `callback`, `code` and `client`. A `client` tool (such as `request_input`) parks the run until the browser answers. A `callback` tool runs in the same turn. Every platform op resolves to a `callback` spec, and one shared `tool_specs` list reaches Pi, Claude and Codex (`adapters/harnesses.py`).
- A callback goes from the runner to `POST /tools/call`, and the API dispatches it by call ref to a registered handler. No generic handler exists that only returns its arguments.
- The browser rebuilds tool parts from session records. A callback's output reaches the browser as JSON text on every harness (`services/runner/src/tools/callback.ts`, `vercel/stream.py`, `transcriptToMessages.ts`).
- `agentApprovalResume.ts` auto-resumes the run for a settled part that has a `render` hint or a client-tool name. A plain callback part never triggers it.
- Three server readers keep only the text after the last tool call: `extract_final_answer` (channel outbox, child-session result) and `trim_to_trailing_unit` (one-shot run result). The frontend fold has the same rule. `rename_session` and `rename_agent` are already skipped as housekeeping in two of these places, with two separate lists.
- Each session row records a `SessionOrigin` (`manual`, `trigger`, `channel`, `api`, `calling_session`). The agent service already reads the session row before each turn (`_read_session_facts`). On the first turn of a session that the run itself creates (app, API, channel), the row does not exist yet.

## Goals / Non-Goals

**Goals:**
- One small tool with a cheap schema that every harness and model can produce.
- No runner change, no new route, no migration, no new wire field.
- One shape for the replies from the server check to the button.

**Non-Goals:**
- A question field on the card. The question stays in the answer text.
- Keeping a dismissal across a page reload.
- Closing the first-turn gap for API and channel sessions (see Risks).
- An instance-wide switch for this one tool.

## Decisions

1. **Platform op in handler mode.** `suggest_replies` is declared once in the SDK op catalog with a handler call ref, like `read_config`. The API handler validates the arguments and returns `{"replies": [...], "note": ...}`. The note tells the model to write its full answer after the call, once. Rejected: reuse `request_input` with a non-blocking flag (parking is part of its contract in the runner relay, the HITL checks and the auto-resume); a new runner-local no-op tool kind (seven runner and SDK files for one saved HTTP call); a fenced markdown block (no schema, raw text on other surfaces).
2. **Validate once, at the API boundary.** A pydantic model with trimmed, length-limited strings and `extra="forbid"`. The browser parses the tool output with the existing `toolOutputRecord` and narrows it to `readonly string[]`. It never reads the raw arguments.
3. **Always allow.** A new `PlatformOp.always_allow` field is read in `_permission` (`platform/platform_tools.py`), where the `agenta_tools` path and an author's own platform entry meet. An authored `deny` still wins. The runner reads the spec permission before the agent-wide mode, so every harness skips approval.
4. **Origin gate in the run handler.** `SessionContext` gets an `origin` field read from the same session row: the row's origin, `manual` when there is no row yet (the API reads an unrecorded origin as `manual` too), `None` on a failed read or a bad shape. After the tools and the session facts resolve (in parallel), the handler drops `suggest_replies` unless the origin is `manual`. The filter runs before the agent template is built, so the Claude allow rules and the instruction tool names never see a dropped tool. It cannot run inside the resolver, because the session facts are not known there.
5. **One housekeeping list.** `HOUSEKEEPING_TOOLS` and `is_housekeeping_tool` move into the SDK next to `AGENTA_TOOLS`. The name check strips the `mcp__agenta-tools__`, `mcp.agenta-tools.` and `__ag__` forms. `render.py` and `fold.py` import it. The frontend `HOUSEKEEPING_TOOLS` set mirrors it.
6. **Call order and fold.** The model calls `suggest_replies` after its other tools and before its final message, then writes that message once. Claude Code treats the message after the last tool call as the answer: when the tool came last, the model wrote the whole answer a second time (seen live in 5 of 7 turns). Text after the call is the answer for every reader. A housekeeping call that ends the turn is dropped, and the answer before it is the result. With text on both sides of the call, each reader reads the turn as if the call were not there and keeps its rule for text in a row, which is unchanged from main: the channel render joins the texts, and the one-shot fold returns the last message. A reasoning part after `suggest_replies` does not count as work in the web fold. The tool description and a "## Suggested replies" system-prompt section, added only when the run has the tool, both state the order and the line against `request_input`.
7. **Card.** A presentational `SuggestedRepliesCard` in `@agenta/chat`: no caption (the group keeps it as its accessible name), one quiet row per reply built on the kit `MENU_ITEM` with the arrows on the answer's text line, and an icon-only dismiss with a tooltip, with a 4px fade-in and a short fade-out. A small glue component in `web/mobile` reads `send` and `readOnly` from `ChangeResultHostContext`, keeps the closed call id in `useState`, and sends at most one reply per call. `TurnRow` renders it right after the answer, before the turn's footer, and gives the clipped answer 10px of side room so the row fill can hang outside the text line.
8. **Defaults.** `suggest_replies: "allow"` joins `DEFAULT_AGENTA_TOOLS` in the SDK and in its frontend copy. The settings row shows on/off only and is left out of the preset match.

## Risks / Trade-offs

- [The first turn of a new API or channel session is offered the tool, because the row does not exist yet] → No card is drawn there, and the housekeeping rule keeps the reply and the result correct. From the second turn, the gate is exact. A later change can pass the run's own origin from the API.
- [One extra model step and one runner-to-API call per suggestion] → Accepted. The tool is called at most once, at the end of a turn.
- [The model confuses `suggest_replies` and `request_input`] → The descriptions draw a clear line (optional next step vs. needed input). The worst case is a slightly wrong interaction, never a stuck run.
- [Strict tool modes ignore `maxLength`] → The handler enforces the limits.
- [Evaluation and `web` sessions write no `ag.origin` tag, so they read `manual` and keep the tool] → No card is drawn in an evaluation, and the fold keeps the result correct; the cost is one extra step per case. "Person-only" means "origin `manual`" until the API passes the run's own origin to the SDK, which fixes this and the first-turn gap together.
- [The model skips the call after a long run of tool work] → Seen live: a short choice turn offered replies, a long research turn did not. The system-prompt section raised the rate; a prompt eval would measure it.
- [A dismissed card shows again after a reload or a remount of the row] → Accepted for the first version. A tap during the exit fade sends nothing.

## Migration Plan

No data migration. Existing agents with a saved `agenta_tools` entry do not get the tool until an author turns it on. Agents with no entry get it at their next save from the app. Rollback: revert the change; old transcripts with the call render as a hidden housekeeping step.
