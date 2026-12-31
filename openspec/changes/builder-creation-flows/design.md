## Context

Code read on `feat/builder-pane-home` (head of PR 8737, `2d0e67cf7e`, base `release/v0.132.1`). Paths are from the repository root. `M/` is `web/mobile/src/features/`. `P/` is `web/packages/`.

### Creation today

- Every app entry calls one hook, `M/agents/useNewAgentAction.ts`. `run()` (lines 49 to 146) creates the agent with `useCreateAgent` (`P/agenta-home-ui/src/useCreateAgent.ts`), then navigates to the agent's session (`agentHandoffPath`, `M/agents/agentHandoff.ts`). `create()` (lines 148 to 151) makes a blank "New agent". `createFromTemplate()` (lines 154 to 170), `createFromPrompt()` (lines 177 to 199) and `createFromSource()` (lines 202 to 206) feed the same `run()`. Callers: onboarding (`M/onboarding/OnboardingFlowHost.tsx:212`), Home (`M/home/useHomeHandoff.ts:105`), `/agents/new` (`M/agents/FirstRunScreen.tsx:96,168`), templates (`M/marketplace/MarketplaceScreen.tsx:128`, `M/marketplace/TemplatePageScreen.tsx:49`, `M/education/FeatureTemplateStarters.tsx:22`), the agent switcher and lists (`M/agent-sidebar/ConnectedAgentSwitcher.tsx:95`, `M/agents/AgentListScreen.tsx:63`, `M/nav/AgentsQuickPanel.tsx`, `M/settings/AnalyticsTab.tsx:50`), uploads and imports (`M/agents/NewAgentAction.tsx:33,43`).
- A typed request creates the agent, then stashes the text as a pending task keyed by the new session id (`M/home/pendingTask.ts:29-37`). The chat screen sends it once it mounts (`M/chat/LiveConversation.tsx:610-629`). `PendingTask` already has `executionText` "for the builder chat's context line" (`M/home/pendingTask.ts:7-17`).
- A template calls `POST /agent-templates/load` (`P/agenta-home-ui/src/useCreateAgent.ts:104-123`). The server creates the agent and its drive files, composes the first message (`api/oss/src/core/agent_templates/message.py:58-99`), and starts the new agent's own session with it (`api/oss/src/core/agent_templates/loader.py:561-573`). The result always carries `session_id`, `execution_id` and `input_id` (`api/oss/src/core/agent_templates/dtos.py:265-277`).

### The builder today

- The builder's tools are a fixed map (`api/oss/src/core/workflows/builder_agent.py:26-54`). The instructions say "You cannot create schedules yet" (lines 302 to 304), tell the builder to name where a custom secret goes and never ask for it (lines 410 to 413), and list what it cannot do (lines 817 to 821). The builder has no `request_secret`, because its card binds the secret to the chat's agent, the builder itself (lines 957 to 962; the dock gets `revisionId={entityId}` at `M/chat/LiveConversation.tsx:1239-1246`).
- `create_schedule` and `create_subscription` bind the target variant from the run context and close their schemas, so an agent can only schedule itself (`sdks/python/agenta/sdk/agents/platform/op_catalog.py:1376-1389`, `2926-2949`).
- Builder ops on another agent are handler ops: `_resolve_other_agent` (`api/oss/src/core/tools/platform_handlers.py:1376`) resolves `agent` (slug or id), refuses itself, static, archived and hidden agents; `edit_agent_config` (line 1815) then checks `EDIT_WORKFLOWS`. Builder-only ops call `_require_builder` (line 2245). Drives are read-only for the builder (`list_agent_drives`, `read_drive`, line 2435). Handlers register in `PLATFORM_TOOL_HANDLERS` (line 3885) and in the SDK allowlist `_HANDLER_CALL_REFS` (`op_catalog.py:57-80`).
- `edit_agent_config` may write `parameters.agent.mcps` (`api/oss/src/core/workflows/change_set.py:603-616` refuses only harness, runner, sandbox and drive fields).
- `start_session` returns a text block for the model (`api/oss/src/core/tools/session_writes.py:1579-1587`). A child session finishing writes a `child_update` row; the chat shows it as a one-line `ChildUpdateNotice` (`M/chat/TurnRow.tsx:442-448`, `P/agenta-chat/src/components/ChildUpdateNotice.tsx`) with the statuses `running, paused, completed, failed, cancelled, lost` (`P/agenta-chat/src/assets/childUpdate.ts:3-10`). A session row has `calling_session {id, turn_id, agent_id}` (`P/agenta-entities/src/session/core/schema.ts:201-209`), and the session query accepts `calling_session.ids` (`api/oss/src/core/sessions/dtos.py:68`, `types.py:98-105`).
- The change card adds "Data from the agent will go to an outside server." for a new MCP server (`P/agenta-chat/src/model/approvalDescribers/describeChanges.ts:456-480`). The same function serves `commit_revision` (`describeCommitRevision.ts:237`) and the builder's `create_agent` and `edit_agent_config` (`describeAgentChanges.ts:47,78`).

### The builder page today

- `/builder` is a new chat; `/builder/{chatId}?tab=<kind>:<id>` opens a chat with a pane tab (`M/builder-page/BuilderPage.tsx:86-96`, `M/builder/builderChatHref.ts`). A new chat shows the quick actions about existing agents (`M/builder-page/BuilderPageChat.tsx:235-245`, `PageQuickActions.tsx:13-16`). The pane is closed until a tab opens.
- A builder save opens the agent's tab; inside the tab the pane moves to the Agent sub tab unless the person clicked in the pane in the last 10 seconds or a form has edits, else the Agent sub tab gets a dot (`M/builder-page/AgentPane.tsx:104-134`, `followBuilder.ts:12-31`). Nothing follows a test session. The Sessions sub tab shows a count only (`AgentPane.tsx:252-268`).
- The pane top bar has Expand and hide (`BuilderPage.tsx:357-379`). The pane home is a short list: Agents, Files, Settings (`BuilderPaneHome.tsx`). The layout (width, hidden, full screen) is stored per browser (`builderLayout.ts`).
- The Builder panel on agent pages opens the newest builder chat linked to the agent in this browser if it ran in the last 48 hours (`M/builder/openRule.ts:4-22`, `builderChatLink.ts`), or the chat it last showed in this tab (`M/builder/BuilderChat.tsx:53,107,144`). Its header has "Open in the builder" (`M/builder/BuilderHeader.tsx:186-200`). The panel state is stored per user and project (`M/agent-layout/agentPanelState.ts:35,93`).
- The onboarding role answer lives only in session storage (`M/onboarding/onboardingDraft.ts:164`, question `persona` at `onboardingQuestions.ts:57-74`). The onboarding starters are `FIRST_MESSAGE_STARTERS` (`M/onboarding/onboardingChoices.ts:109-114`).

## Goals / Non-Goals

Goals: build the approved design with the smallest change to each part; reuse the pending task hand-off, the handler op pattern, the approval card, the change card look, the pane tabs and the existing routes.

Non-goals: a server path that starts a builder turn (P1); the Files item of the caret menu (P2); onboarding pre-approval (P3); a new permission mode, audit trail or rate limit (P10); following across agent tabs (a save of another agent keeps today's strip dot); a stored link between a builder chat and its agents on the server.

## Decisions

### D1. Template flow: create only, the browser sends the first message (P1)

| Option | Cost | Trade-off |
|---|---|---|
| (a) The server starts a builder session about the new agent | New server path that starts a builder turn, with its own admission and replay | One call; the browser only navigates |
| **(b) `create_only: true` on the existing load (named after the spec's "create-only" mode, so it does not read like the `start_session` tool); the browser sends `first_message` as the builder's first message** | One request field, three nullable result fields, one result object | Same path as every builder chat; if the tab closes between the two steps, the agent exists without setup |
| (c) A new endpoint `/agent-templates/create` | Duplicates the route, its permissions and its replay | No flag |

Chosen (b), as P1 decided. The code confirms it is small: `prepare()` already creates idempotently and the drive write is `materialize_entries_if_absent`, so a create-only retry replays without the session start record (`loader.py:296-442`, `511`).

### D2. How the builder page receives a first message

| Option | Trade-off |
|---|---|
| (a) The text in the address (`/builder?message=`) | Visible in history, length limits, a reload sends it again |
| **(b) The existing pending task: the entry mints the chat id, stashes `{text, executionText, parts}` under it, and navigates to `/builder/{chatId}`** | No new mechanism: `LiveConversation` already sends a pending task with `executionText` when it mounts; attachments staged on that id travel as parts |
| (c) A new atom read by `BuilderPageChat` | A second hand-off to maintain |

Chosen (b). The template branch adds `?tab=agent:<id>` so the pane opens on the new agent, and stores the chat link (`rememberBuilderChat`) so the Builder panel finds the chat later.

### D3. Schedules and triggers on another agent (P8)

| Option | Trade-off |
|---|---|
| (a) Add an optional `agent` to `create_schedule` and `create_subscription` (P8's first idea) | These are endpoint ops with a closed schema and a run-context binding; any agent with the tool could then schedule other agents, and an endpoint op cannot resolve a slug or refuse itself |
| (b) Builder-only copies of the endpoint ops that expose `references` | The model must find variant ids; no self check; names differ from the other builder tools |
| **(c) Two builder-only handler ops, `create_agent_schedule` and `create_agent_subscription`: `agent` plus today's payload; the handler resolves the agent with `_resolve_other_agent` and calls the triggers service with the agent's variant** | Two handlers, but the same payload schemas, the same service, the same refusals as `edit_agent_config` |

Chosen (c). This departs from P8's wording "extend an existing op": extending would widen a self-only tool for every agent. The two new ops follow the existing naming pair `read_config`/`read_agent_config`. A schedule resolves the latest revision at trigger time (`api/oss/src/core/triggers/service.py:980-994`), so later builder edits reach it.

### D4. Writing a file into another agent's drive

| Option | Trade-off |
|---|---|
| (a) `write_drive(drive_id, path, content)`, the mirror of `read_drive` | The approval card cannot name the agent from a drive id without a lookup |
| **(b) `write_agent_file(agent, path, content)`, into the drive created with the agent (the drive a template seeds, `MountsService.fetch_agent_drive`)** | The card names the agent like `start_session` does; one drive per call; an agent with no such drive is refused (`agent_drive_not_found`), even when it uses a configured drive |
| (c) Through `edit_agent_config` | Drive files are not configuration |

Chosen (b). Text only, at most 64 KiB (`READ_DRIVE_TEXT_MAX_BYTES`), written with `MountsService.write_file` after `EDIT_MOUNTS` on the drive.

### D5. A custom secret for another agent

| Option | Trade-off |
|---|---|
| (a) A new client tool `request_agent_secret` | A second widget, descriptor and registry entry |
| **(b) The builder gets `request_secret` with one more required field, `agent`; the dock targets that agent's latest revision when `agent` is set** | Same widget and card; other agents' `request_secret` schema has no `agent`, so they cannot send it (the harness checks the schema) |
| (c) Keep today: the builder says where to add the secret | The template setup stops at a step the person must do elsewhere |

Chosen (b). The first line of the card names the agent ("For Job Hunt Research Assistant"). The dock checks the edit right on the target agent, commits the binding on that agent's revision and does not adopt the revision into the builder chat.

### D6. Adding an MCP server

`edit_agent_config` already writes `mcps` (Context). Only the instructions change. The builder's change cards (`create_agent`, `edit_agent_config`) skip the `data_egress` line (D15); `commit_revision` cards keep it. `describeConfigChanges` gains one option, `dataEgressRisk` (default true, named after the risk kind `data_egress`), that the two builder describers set to false.

### D7. The next steps tool (P7)

| Option | Trade-off |
|---|---|
| (a) A display-only client tool that the widget settles at once (P7's wording) | A client tool parks the run until a browser settles it: with no tab open, the builder's turn shows "waiting" until the person comes back |
| **(b) A builder-only handler op `suggest_next_steps` with permission `allow`: the handler checks the agent and the kinds and returns them; the chat renders the block from the call** | Never waits; renders the same from history; one small handler |
| (c) P7's fallback: the app shows "Test it" and "Open agent" after any agent change | No builder choice of rows; rows after every small change |

Chosen (b). It keeps P7's intent (display only, never waits, fixed kinds, "Test it" and "Open agent" added by the app). It departs from the word "client tool".

Tool definition (fields by role):

| Field | Role | Notes |
|---|---|---|
| `agent` | routing: the agent the steps are about | Slug or id from `list_agents`, the shared `_AGENT_REF_SCHEMA` |
| `steps` | data, at most 3 | Order is the builder's |
| `steps[].kind` | data, closed enum | `connect_channel`, `share_access`, `connect_app` |
| `steps[].detail` | data, display text | One line, at most 80 characters, what the person gains |

Result: `{agent: {name, id, slug, url?}, steps}` (the `_agent_summary` shape). The app adds "Test it" and "Open agent"; the titles of the kinds are app copy.

### D8. Test session card data (open point O7)

| Option | Trade-off |
|---|---|
| (a) Parse the `start_session` text result | The text is for the model and can change (the child update rule says never parse it) |
| (b) Query the sessions this chat started and map the n-th successful call to the n-th session by `created_at` | No server change, but a session hidden from the reader shifts the map and a card opens another test's session |
| (c) Add structured fields to the `start_session` result | Changes the text the model reads and the runner contract |
| **(d) `start_session` also stores its tool call id in the child's `calling_session` (`tool_call_id`, set from the `tool_call_id` the handler already reads at `session_writes.py:1404`); the chat queries `/sessions/query` with `calling_session.ids = [chatId]`, polled while one runs, and matches each call to the session whose `calling_session.tool_call_id` equals the call's id; the status comes from the chat's `child_update` parts** | One optional field in a JSON column (no migration), one frontend query parameter; exact match, no ordering rule |

Chosen (d). O7 is feasible: the running state comes from `flags.is_running`, the end state from the child update, and "View" opens the session in the pane (D9). The card sits where the call's result shows, under the fold with the change cards, and changes in place. In a builder chat, a `child_update` row of a session that has a card renders nothing; other child update rows stay.

### D9. Following the builder

Following is one boolean in the builder pane layout (`builderLayout.ts`, default true), so it holds for every chat in this browser. `followAction` gains `following`: when false it answers "dot". A new test session of the active tab's agent opens the Sessions sub tab on that session when the rule answers "show". The page passes the request the way it passes `settingsRequest` today (`BuilderPage.tsx:235-250`). History is not followed: sessions listed at the first load of the chat are history, as builder saves are (`useBuilderTabs.ts`).

### D10. Swap between the builder page and the agent page (P4, P11)

| Option | Trade-off |
|---|---|
| (a) A route parameter `?builderChat=<id>` that the panel reads | A new address contract on every agent page |
| **(b) Before the client-side navigation, set the panel state to open on Builder, write the chat as the panel's last shown chat for that agent (`lastShownChat`, exported as one setter) and store the chat link (`rememberBuilderChat`)** | No new address; the same tab is exact; a reload uses today's open rule |
| (c) The 48 hour link rule alone | The link is written only when a message carries the agent's chip; a chat that only created the agent may not be linked |

Chosen (b). A reload of the agent page after the swap opens the chat by today's rule (the newest linked chat of the last 48 hours). That is the swapped chat in the usual case; when the chat is linked to another agent or a newer chat exists, the panel opens that one. This is a documented limit, not a stored selection. The agent page opens a new empty session (P5) with `agentHandoffPath` and a minted blank session. The builder side's "Swap with the chat" navigates to `builderChatHref({sessionId, tab: agent})`. "Open <agent> in a new tab" uses `agentEntryHref` (`M/agents/agentEntry.ts:11-14`). "Open the builder in a new tab" uses the "Open in the builder" link.

### D11. Ideas in a new builder chat (D3, P6)

The onboarding persona answer is also stored per user in local storage (`agenta:onboarding:persona:<userId>`) when the person answers it. A new chat opened with `/builder?new=agent` (Start from scratch, the sidebar "+") or in a project with no agents shows three ideas in place of "Suggest improvements", "Check for problems" and "Optimize an agent". The persona categories map: `Engineering` (Engineer, Product Manager) gives "Review my open pull requests", "Triage CI failures", "Turn merged PRs into release notes"; any other answer or none gives the first three onboarding starters. A click fills the composer and does not send. "More ideas" stays.

### D12. One entry change for every surface

`useNewAgentAction` changes, not each caller:

| Call | New behavior |
|---|---|
| `create()` | Navigate to `/builder?new=agent`; create nothing |
| `createFromPrompt` without a template | Mint the builder chat id (reuse the caller's staging session id when given), stash the pending task, navigate to `/builder/{chatId}` |
| `createFromTemplate`, `createFromPrompt` with a template, `createFromSource`, `createFromUpload` | Load with `create_only: true`, then the same hand-off with `executionText` = context line + `first_message.content`, `text` = `first_message.display_content`, and `?tab=agent:<id>` |

Uploads and repository imports are template loads, so they follow the template rule; one rule is simpler than two.

### D13. Copy

All approved texts of the board "Proposed texts" (O-05) are used as written, with two exceptions that need the owner's look:

- Corrected D8 (2026-12-01) moved the menu behind a caret; the Expand icon keeps its tooltip "Full screen". The caret's tooltip is "Swap or open in a new tab" (frame F4-01), not the board's older "Expand, swap or open in a new tab".
- The file approval's second sentence is "If the file exists, this replaces it." The board's "It replaces the starter file from the template." needs a lookup the card does not have.

New texts that the board does not list are in tasks.md, section 9.

## Risks / Trade-offs

- A template agent can exist without setup when the person closes the tab between the load and the first builder message (P1). The agent is a normal agent; the person can ask the builder later.
- A call whose session the reader cannot see, or a call made before this change (no `tool_call_id`), keeps today's rendering: no card, the `ChildUpdateNotice` row stays.
- Following and the persona answer live in the browser; another browser starts with following on and the starter ideas.
- The typed onboarding branch creates no agent at submit, so `onboarding_agent_created` and the icon choice of the blank start do not apply there. Onboarding ends at the hand-off. Analytics owners must know.
- A new sign-up approves each builder card before the first result (P3, open point O3).

## Migration

None. `create_only` defaults to false, so every caller that does not send it keeps today's behavior. Old builder chats render as before; the new card and block show only for new calls.
