## Why

Today every way to create an agent (onboarding, a template, "New agent") creates the agent and opens the agent's own first session. The new agent then builds itself with its build kit. The builder agent is not part of it, the person never sees the configuration while it changes, and nothing tells the person what to do when the agent is ready.

The approved design "Agent creation with the builder" (design decisions D1 to D15 and P11) changes the step after submit. The entry screens stay. After submit, the app opens the builder page. The builder builds the agent. The pane on the right follows the builder. The person moves into the agent with a caret menu next to the pane's Expand icon.

## What Changes

- **Creation entries go to the builder page.** A typed request (onboarding "Describe your agent", the Home composer in create mode, `/agents/new`) opens a new builder chat with the typed text as the first message. No agent is created at submit. A template (onboarding, `/templates`, the preview sheet, uploads and repository imports) creates the agent on the server without starting its session, then opens the builder chat with the template's setup message. "New agent > Start from scratch" and the sidebar "+" open a new builder chat and create nothing.
- **Template load can create only.** `POST /agent-templates/load` gains `create_only: true`. Then it creates the agent as today, starts no session, and returns `first_message` (`content` for the builder, `display_content` for the person).
- **New builder abilities, each behind the existing approval card.** `create_agent_schedule` and `create_agent_subscription` create a schedule or a trigger on another agent. `write_agent_file` writes a text file into another agent's drive. The builder's `request_secret` names the agent that gets the secret. Adding an MCP server needs no new tool: `edit_agent_config` already writes `mcps`. `discover_triggers` joins the builder's tools.
- **Next steps.** A new display-only builder tool `suggest_next_steps` returns at once. The chat shows a "Next steps" block under the builder's report: "Test it" (primary), "Open agent" (with a caret: "Swap with the chat", "Open in a new tab"), then up to three rows from a fixed set of kinds (connect a channel, share access, connect an app).
- **Builder instructions.** "You cannot create schedules yet" goes away. The instructions add the new tools, the template setup case, the test session and the next steps tool.
- **The pane follows the builder.** A switch in the pane top bar ("Following the builder" / "Follow the builder"). When the builder starts a test session, the pane opens it in the agent's Sessions sub tab. When following is off, or the 10 second rule or an unsaved form holds the pane, the Sessions sub tab gets a dot.
- **Test session card.** The builder's test session shows in the chat as a card in the look of the change card: "Test session running" or "Test session completed" (and failed, cancelled, paused, lost), the session name and the agent name, and "View".
- **Caret menus and swap.** A caret beside the pane's Expand icon on an agent tab: "Swap with the chat" and "Open <agent> in a new tab". A caret beside the Builder panel's "Open in the builder" icon on every Builder panel: "Swap with the chat" and "Open the builder in a new tab". The swap moves between the builder page and the agent's session page on the same builder chat.
- **Pane home in three sections** (D14): "Open in this chat", "Your agents", "This chat".
- **New builder chat ideas** (D3): a new chat for a new agent shows three ideas from the onboarding role in place of the quick actions about existing agents.
- **Change cards.** The builder's MCP server change card has no outside-server warning (D15). The warning stays on every other card.
- **Copy.** The entry texts that promise "opens its first session" now name the builder. All new text goes through `@agenta/i18n` in the 7 languages.

Not in this change: the "Open Files in a new tab" menu item (P2, waits for the Drive page of the Shared Drives design), onboarding pre-approval (P3), a server path that starts a builder turn (P1), any new permission, audit or rate limit (P10).

## Capabilities

### New Capabilities

- `builder-agent-tools`: the builder's new tools on another agent (schedule, trigger, drive file, secret request), the next steps tool, the MCP server path, and the builder instructions.
- `agent-template-load`: the create-only mode of the template load and its `first_message`.
- `builder-approval-cards`: the approval cards of the new builder tools, the secret card for a target agent, and the MCP card without the outside-server warning.
- `builder-test-sessions`: the test session card, the pane that follows the builder to a test session, the follow switch and the dots.
- `builder-agent-switch`: the caret menus beside Expand and beside "Open in the builder", the swap and the new-tab links.
- `builder-next-steps`: the "Next steps" block and its rows.
- `builder-pane-home`: the pane home in three sections.
- `agent-creation-entries`: every creation entry opens the builder page, the new chat ideas, and the changed entry texts.

### Modified Capabilities

None in `openspec/specs/`. The change modifies behavior that the `builder-layout` and `load-single-agent-templates` changes describe; this change states the new behavior in full.

## Impact

- API: `api/oss/src/core/tools/platform_handlers.py` (four handlers and their registrations), `api/oss/src/core/sessions/types.py` and `api/oss/src/core/tools/session_writes.py` (`calling_session.tool_call_id`), `api/oss/src/core/workflows/builder_agent.py` (tool map and instructions), `api/oss/src/core/workflows/static_catalog.py` (the builder's `request_secret` entry), `api/oss/src/core/agent_templates/{loader,message,dtos}.py` and `api/oss/src/apis/fastapi/agent_templates/{router,models}.py`.
- SDK: `sdks/python/agenta/sdk/agents/platform/op_catalog.py` (four op entries and the handler allowlist).
- Frontend packages: `@agenta/chat` (approval describers, the change card risk rule), `@agenta/entity-ui` (secret dock target), `@agenta/entities` (template load request and result, the calling-session filter of the session query), `@agenta/i18n` (catalogs in 7 languages).
- Frontend app `web/mobile`: `features/builder-page/*`, `features/builder/*`, `features/agents/useNewAgentAction.ts`, `features/onboarding/*`, `features/marketplace/*` (text only), `features/chat/TurnRow.tsx`.
- No database migration. No new dependency. No change to the runner.
- Analytics: the typed onboarding branch no longer fires `onboarding_agent_created` at submit, because no agent exists then (see design.md, Risks).
