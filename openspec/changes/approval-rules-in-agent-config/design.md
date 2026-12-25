## Context

All paths are relative to the repo root, at `release/v0.133.1` (`7866b1dabd`).

### How a tool's permission is decided today

The runner decides each tool call with `effectivePermission` (`services/runner/src/permission-plan.ts:155-170`). It checks, in order: the operator kill switch, the tool's own permission (`specPermission`), the server's answer (`serverPermission`), the authored rules (`harness.permissions`), and then the agent-wide default. The tool's own permission comes from the agent configuration:

| Tool class | Where its permission lives |
| --- | --- |
| Agenta tools (`start_session`, `commit_revision`, ...) | the value in the `agenta_tools` entry, `{type: "agenta_tools", tools: {<op>: "allow" or "ask"}}` (`sdks/python/agenta/sdk/agents/tools/models.py:344-356`); expanded by `_expand_agenta_tools` (`sdks/python/agenta/sdk/agents/tools/resolver.py:201-220`) |
| Gateway tools | `policy.permissions.tools` on the `gateway_connection` entry (`tools/models.py:262-307`), or `permission` on a legacy `gateway` entry |
| Custom function tools | `permission` on the `tools[]` entry |
| MCP tools | `policy.tool_permissions` on the `mcps[]` item, keyed by the server's own tool name (`web/packages/agenta-entities/src/mcpEndpoint/core/toolPolicy.ts:1-37`) |
| Harness tools (`bash`, `Write`, ...) | rules in `harness.permissions` |

### The approval card checkbox for a normal agent

`ApprovalCard` (`web/packages/agenta-chat/src/components/ApprovalCard.tsx:259-290`) offers "Always auto-approve" for the tools that `useAlwaysAllowTool` (`web/packages/agenta-chat/src/hooks/useAlwaysAllowTool.ts:98-112`) calls grantable. On Approve it writes the draft configuration, and auto-save commits the draft 1.5 seconds later (`web/packages/agenta-playground/src/state/execution/agentAutoCommit.ts:27`, `:197-198`).

The write goes to the wrong field for Agenta tools:

- `toolPermission.ts` matches gateway and custom function entries only (`web/packages/agenta-entity-ui/src/DrillInView/SchemaControls/toolPermission.ts:66-88`). It never looks at the `agenta_tools` entry.
- An Agenta tool name that is not in `PLATFORM_OPS` (`:115-140`), for example Pi's bare `start_session`, falls through to `harness.permissions.allow += ["start_session"]`. The tool's own `ask` in the `agenta_tools` entry outranks that rule, so the tool keeps asking.
- Codex sends `mcp.agenta-tools.start_session`, which is written verbatim as a rule that matches nothing. Claude sends `mcp__agenta-tools__start_session`, which `gateRulePattern` refuses (`:153-160`), so Claude users see no checkbox.
- Agenta tools in `PLATFORM_OPS` (`commit_revision`, schedule and subscription ops, channel ops) never show the checkbox, by design (`toolPermission.ts:8-11`). The config pane lets an author set the same tools to `allow` (`AgentaToolsSection.tsx:42-138`).
- MCP tools never show the checkbox (`toolPermission.ts:147-156`). The approval carries only `toolName` (`web/packages/agenta-chat/src/model/approvals.ts:12-20`), and a name such as `mcp__a__b__c` cannot be split into server and tool reliably.

### The builder today

The builder (`__ag__builder`) is defined in code (`api/oss/src/core/workflows/builder_agent.py:999-1041`) and served by the static catalog. Its tools are 33 `{type: "platform", op, permission}` entries from `BUILDER_AGENT_TOOLS` (`builder_agent.py:26-63`), plus three client tools. 20 of the 33 ops are not in `AGENTA_TOOLS`, so an `agenta_tools` entry would drop them today (`resolver.py:213-215`).

A project may commit two fields of the builder: `parameters.agent.llm` and `parameters.agent.harness.kind` (`api/oss/src/core/workflows/static_catalog.py:474-483`). The comment there leaves `harness.permissions` out on purpose. The server stores only those fields (`api/oss/src/core/workflows/service.py:4198-4215`), and every read puts them on top of the latest code version with `_set_at`, which replaces the whole field (`service.py:1128-1166`, `:6619-6629`). A member with `EDIT_WORKFLOWS` may commit (`api/oss/src/apis/fastapi/workflows/router.py:1926-1960`); no agent may (`service.py:4000-4007`).

The builder has no config pane in `/m`. Its model is set with the composer model picker, which writes the draft; auto-save commits it (`web/mobile/src/features/chat/Composer.tsx:458`).

### The builder's approval choices today (design D32)

The builder's card stores a per-person choice through `/approval-choices` for three tools (`web/mobile/src/features/chat/useBuilderApprovalChoices.ts:13-22`). The server's gate answers `allow` from a choice only in the person's own turn, in a session private to them, with no other participant, and not in a child session (`api/oss/src/core/tools/gate.py:368-410`). The runner asks the server only for five call refs (`services/runner/src/tools/gate-answer.ts:33-39`).

### The session-write rule today

For `start_session`, `send_session_message` and `cancel_session`, the SDK sends `ask` to the runner and puts the configured value in `configured_permission`, so the runner always asks the server (`gate.py:324-365`). The server answers `allow` only when `is_sent_by_person` is true (`api/oss/src/core/sessions/executions/senders.py:70-128`). It is false when the turn's origin is a schedule, a subscription, an evaluation, a calling session or a child, and when the turn started from a server input such as a `child_update`. A child session's report reaches the parent as a `child_update` input, so the parent's next turn asks even when the configuration says `allow`. This is why the builder asks again during test runs.

## Goals / Non-Goals

**Goals:**

- One place for approval rules: the agent's configuration, for every agent including the builder.
- The checkbox appears for every tool whose permission the configuration can set, and its write takes effect.
- A project can change the builder's tool permissions and add integrations, MCP servers, secrets and skills, while later releases still update the builder.

**Non-Goals:**

- Per-person approval rules. A rule applies to everyone who uses the agent.
- Editing the builder's instructions, its own skills, its tool list, its drives, harness, runner or sandbox settings.
- An Undo for the checkbox. `/m` has none today (`web/packages/agenta-shared/src/state/draftConfigChangeSignal.ts:21`); the person turns a tool back to `ask` in the config pane.

## Decisions

Terms used below:

- **Approval rule:** a tool's permission (`allow` or `ask`) in the agent configuration. The code calls the stored value a `permission`.
- **Harness rule:** a pattern in `harness.permissions`. It is one of the places an approval rule can live, used only for harness tools.
- **Agenta tool:** a key that an `agenta_tools` entry may hold. For every agent that is an op in `AGENTA_TOOLS`. For the builder it is also an op in `ADDITIONAL_BUILDER_AGENT_TOOLS`.
- **Code-owned item:** an item of the builder's configuration that comes from its code version, for example its two skills and its `agenta_tools` entry. A project cannot change or remove it. The error codes for it start with `static_`, the word the catalog already uses for workflows defined in code.
- **Merge mode:** how a project's stored value for one editable path combines with the builder's code version when the server reads the builder (decision 3).

### 1. Approval rules live only in the agent configuration (decided by Mahmoud)

| Option | Trade-off |
| --- | --- |
| Per-person approval choices for every agent | Two stores for one rule; the rule does not apply to triggers |
| **Agent configuration for every agent** | One store; a change applies to everyone who uses the agent, which matches the config pane |

The approval choices feature is removed (decision 6).

### 2. The builder stores its tool permissions in one `agenta_tools` entry

| Option | Trade-off |
| --- | --- |
| Keep 33 `type: platform` entries and make each `permission` editable | A second shape for the same rule; the card and the pane need special code for the builder |
| **One `agenta_tools` entry, as normal agents use** | Same card code and same pane part; the SDK must accept the 20 additional builder ops |

The SDK adds `ADDITIONAL_BUILDER_AGENT_TOOLS` next to `AGENTA_TOOLS` in `sdks/python/agenta/sdk/agents/tools/models.py`: the 20 builder ops that are not in `AGENTA_TOOLS`. It is a different set from `BUILDER_AGENT_TOOLS` (`builder_agent.py:26-63`), which stays the builder's default map of all 33 ops. `_expand_agenta_tools` accepts a key in either set, and its warning for an unknown key names both sets. A commit of a normal agent whose `agenta_tools` entry names a builder-only op is refused with `agenta_tool_not_allowed`, so only the builder can list them. The two build-kit ops in the set, `discover_tools` and `search_skills`, are not refused: every playground agent already runs them (`DEFAULT_BUILD_KIT_OPS`). The check reads the template the way the runtime parses it, so a single-object `tools` value and a bare template are checked too. The run-time checks (`_require_builder`, `platform_handlers.py:2315-2323`) stay; they cover the drive ops only.

### 3. A project saves only its changes (decided by Mahmoud)

The catalog entry's `editable` changes from a list of paths to a map from path to merge mode: `editable: {<path>: "replace" | "override" | "extend"}`. Each mode says how the stored part combines with the code version at read time:

| Merge mode | Paths | What the project stores | How a read merges it |
| --- | --- | --- | --- |
| `replace` (today's behavior) | `parameters.agent.llm`, `parameters.agent.harness.kind` | the value | the stored value replaces the code value |
| `override` | `parameters.agent.tools.agenta_tools.tools` | the keys whose value differs from code, plus earlier stored keys the commit keeps unchanged | stored values replace code values, per key that still exists in code |
| `extend` (decided by Mahmoud: a project may remove its own items) | `parameters.agent.tools` (only `gateway_connection` items), `parameters.agent.mcps`, `parameters.agent.skills`, `parameters.agent.sandbox.credentials` | only the project's own items | stored items are added after the code items |

| Option | Trade-off |
| --- | --- |
| Store the whole list, as `replace` does | Simple; a project that saved once never gets new builder tools or skill fixes |
| **Store only the changes, with `override` and `extend`** | Later releases reach every project; the commit path must compute the changes |

Paths use the item keys of `change_set.py`. In `parameters.agent.tools.agenta_tools.tools`, the segment `agenta_tools` is the key of the single `agenta_tools` item in the tools list (`SINGLE_ENTRY_TOOL_TYPES`, `change_set.py:482-486`). Items are keyed by the shared key function in `change_set.py` (`KEY_FIELDS`, `change_set.py:237`; `item_key`): tools by entry key (`change_set.py:460-486`), MCP servers and skills by `name`. Credentials have no key today (`item_key` returns `None` for them). This change adds `sandbox.credentials` keyed by `binding.name`, the key the Secrets section already uses (`SecretsSection.tsx:183-191`), to that same function.

`_validate_editable` refuses a path inside another path today. It changes to allow one case: an `override` path inside an item of an `extend` list. Under `extend`, the code-owned items of `parameters.agent.tools` (the `agenta_tools` entry and the client tools) stay locked, except the map that the `override` path names.

On commit, the server applies the request (full data or delta) to the merged head, then computes what to store: for `override`, the keys that differ from code and the earlier stored keys the commit keeps unchanged; for `extend`, the items whose key is not a code key. The refusals:

- A delta that targets a path outside `editable` (for example the instructions): `static_field_not_editable`, as today.
- A delta that changes a code-owned item under an editable path (one of the builder's skills, a removed builder tool, a new key in the `agenta_tools` map): a new sibling error `static_item_not_editable`, with `details: {field, item_key}` and a next step that says the item belongs to the builder and cannot be changed.
- A delta that adds a tool entry of a type the project does not own (anything but `gateway_connection`): `static_item_not_editable` with `details: {field, item_key, entry_type}` and its own next step, which says to add only `gateway_connection` entries.
- A full-data commit is not refused for code-owned parts: the server keeps only the project-owned parts (the `replace` values, the `override` values of keys that code has, the project's own `extend` items) and ignores the rest, whatever it holds. In `tools` it ignores every entry that is not `gateway_connection`, so the builder's 33 old `type: platform` entries in a tab opened before this release are dropped. The web saves with full data, and a tab that read the builder before a release sends the older instructions, skill text and tool entries back; refusing them would break every open tab after each release. A project item with the reserved prefix (`static_item_name_reserved`) is refused in both modes.

A stored `override` value stays stored while the commit keeps it, even when a release makes the code value equal to it. Otherwise an unrelated save would drop it, and a later release that changes the code value again would undo the project's choice (for example, a project's `ask` on a tool whose default went from `allow` to `ask` and back).

`details.editable` on the wire keeps sending the list of editable paths (the keys of the map).

Code items and project items never share a key. Two rules make this true:

1. In `parameters.agent.tools`, ownership goes by entry type. The code owns the `agenta_tools` entry and the client tools. The project owns `gateway_connection` entries. The catalog check refuses a builder code version that has a `gateway_connection` entry. A delta that adds any other tool type is refused; a full-data commit ignores such entries.
2. In `skills`, `mcps` and `sandbox.credentials`, every code-owned item has a key that starts with the reserved prefix `builder-` (for a credential, `BUILDER_`). The catalog check refuses a code item without the prefix. A commit that adds a project item with the prefix is refused with a separate code, `static_item_name_reserved`; a project item that is an `@ag.embed` (how the web adds a registry skill) has the key of the item it resolves to, so the commit resolves each new embed (one no stored embed references by the same workflow id or slug) and checks that name, and a later rename in the registry does not block the project's saves, whose next step tells the caller to choose a name without the prefix. `static_item_not_editable` keeps its one meaning: the item belongs to the builder. Today this renames one item: the skill `manage-project-agents` becomes `builder-manage-project-agents` (`builder_agent.py:769`), with its two mentions in the instructions (`builder_agent.py:466`, `:473`), the constant `MANAGE_PROJECT_AGENTS_SKILL`, the assertions in `api/oss/tests/pytest/unit/workflows/test_builder_agent.py`, and the open change `openspec/changes/builder-creation-flows`. The prefix is `builder-` and not the platform's `__ag__`, because skill names do not allow `_`. The other skill is already `builder-learning`, and the builder's code has no MCP servers, credentials or gateway entries. So a later release can add a code item without ever hiding a project item, and the commit never has to tell code items and project items apart by anything but the key.

| Option for a key collision after a release | Trade-off |
| --- | --- |
| The code item wins; the pane shows the project item as not used | The server must keep and return the displaced item, and every later save must carry it; more state and one more field in the read |
| **Ownership by tool type in `tools`, and a reserved `builder-` prefix in the other lists** | No collision can happen; one rename of a builder skill today |

A project may change an `agenta_tools` value only to `allow` or `ask`. It may not remove a builder tool; there is no `off` for the builder.

### 4. Who may change the builder's configuration

A member with `EDIT_WORKFLOWS`, as today. Adding a secret also needs `EDIT_SECRET` (`router.py:184-196`). No agent may commit the builder, the builder included.

### 5. What the checkbox writes (decided by Mahmoud: every configurable tool, MCP tools included)

The card canonicalizes the gate's tool name with `canonicalClientToolName` before it matches, so Pi, Claude and Codex behave the same. Then it writes, in this order:

1. An Agenta tool: a key that is present in the agent's own `agenta_tools` entry. The tool asked, so the agent has it, so the key is there; no separate list of tools is needed. The card writes `agenta_tools.tools[<op>] = "allow"` with `writeAgentaTools` (`web/packages/agenta-entities/src/workflow/agentaTools.ts:19-35`). This covers the builder's builder-only ops too.
2. A gateway tool: the tool's permission in its `gateway_connection` policy, or `permission` on a legacy entry.
3. A custom function tool: `permission` on its entry.
4. An MCP tool: `policy.tool_permissions[<tool>] = "allow"` on its `mcps[]` item. The runner adds the server name and the server's own tool name to the approval, so the card does not parse the name.

   The first per-tool entry changes how the server's other tools resolve. Without a per-tool table, a tool with no server-wide permission falls through to the authored rules and then the run default, so two tools of one server can get different answers. With a table, a tool the table does not name gets `new_tool_permission`, or `ask` when it is unset. So the grant keeps the other tools as they were with one of three writes:

   | The server has | The grant also writes |
   | --- | --- |
   | a per-tool table | nothing else |
   | a server-wide permission | `new_tool_permission` set to that permission |
   | neither (the default seed) | no checkbox: no single entry can keep the other tools as they were |

   | Option for a server with neither | Trade-off |
   | --- | --- |
   | **No checkbox** (decided by Mahmoud) | No new value; the most common server, the default seed, gets the box only after the author sets a server permission or a per-tool entry |
   | A new `inherit` value for `new_tool_permission` | Every MCP tool gets the box; one new value in the runner, the SDK model and the web types |
5. A harness tool: a harness rule in `harness.permissions`, as today.

Client tools (`request_secret`, `request_connection`, `request_input`) never show the checkbox; they ask for input, not for approval. The web `PLATFORM_OPS` set in `web/packages/agenta-entity-ui/src/DrillInView/SchemaControls/toolPermission.ts:115-140` stops gating the checkbox. Its only other reader, the slash-command list (`web/packages/agenta-chat/src/hooks/useChatSlashCommands.tsx:392`), uses it to hide tools that a person never names in a command. The set moves there, is renamed for that use, and its comment "These must ALWAYS gate" goes. The SDK `PLATFORM_OPS` (`op_catalog.py:2997`) does not change.

The write goes into the draft, and the card then forces an immediate auto-save (`flushAgentAutoCommitAtom`, `agentAutoCommit.ts:262-277`). The card shows the checkbox only to a viewer with `EDIT_WORKFLOWS` on the agent.

For the builder, the card writes the builder's own configuration. The `alwaysAllowOffered={!builderChat}` switch (`web/mobile/src/features/chat/ApprovalDock.tsx:88`) is removed.

### 6. The approval choices feature is removed (decided by Mahmoud)

Everything listed in the research note `02-approval-choices.md` goes: the API folders, the router wiring, the gate's choice rule and its reader methods, the runner's `APPROVAL_CHOICE_BASIS` and `auto-approved` data event, the generated client, the web entity, `useBuilderApprovalChoices.ts`, `privateSession.ts` where only choices use it, the `alwaysApprove` prop, the "Turn off" row in `ChangeResultRow.tsx`, and the i18n keys. `ChannelsService.dismiss_approval_choices` is a different feature and stays. The runner's `GATE_ANSWER_CALL_REFS` keeps only the three session writes.

| Option for existing choices | Trade-off |
| --- | --- |
| Convert each choice into the builder's project configuration | One person's private choice becomes a rule for the whole project |
| **Drop them** | People who had a choice see the card again and can tick the box once |

### 7. The session-write rule

This rule makes the server answer `ask` for a session write in a turn that no person sent, even when the configuration says `allow`.

| Option | Trade-off |
| --- | --- |
| Keep it as today | Safe for unattended runs; `allow` does not mean allow, and the builder asks after each test report |
| Count a turn woken by a child's report as the person's turn, when a person's turn started the child | Test runs flow; one more chain to trace on the server |
| **Remove it; the configuration decides** (decided) | One mechanism, as decided; an agent set to `allow` may start sessions in a scheduled run. The limit on turns with no person (`server_input_waits`) still stops loops |

Decided by Mahmoud: remove the rule. The configuration decides.

### 8. The builder config pane in `/m`

The builder page gets a "Configuration" entry, the same label every agent's config pane uses. It opens the shared config pane (`web/mobile/src/features/chat/ConfigPane.tsx`) for the builder's revision. The pane shows these sections: Model, Integrations, MCP servers, Secrets and Skills, plus Advanced with only its Agenta tools part (`advancedParts.ts:1-30`). Agenta tools lists the keys of the builder's `agenta_tools` entry with `allow` and `ask` and no `off`. The builder's own skills show read-only. The other sections and Advanced parts are not shown.

## Risks / Trade-offs

- A project-wide `allow` on a builder write tool lets the builder act without a card for every member. Mitigation: the setting is visible in the pane, and only members with edit rights can change it.
- A later release can remove a builder tool. Its stored value is then ignored.
- An open Agenta tools view keeps its own form state and writes the whole map on Save (`AgentaToolsViewBody.tsx:27-36`). A checkbox grant made while that view is open would be overwritten. The view changes to keep only the tools the person edited, shows them over the current configuration, and on Save applies only those keys to the latest map. A checkbox grant on another tool survives; an edit to the same tool in the form wins.
- Removing the session-write rule changes behavior for every agent with a session tool set to `allow`.
- Runner and API ship separately. A runner that still asks the server about `create_agent` or `edit_agent_config` gets `ask` from a server without choices, so it shows the card. A server that still has choices with a newer runner is never asked. Both are safe.

## Migration

- No migration in this change. The deploy runs migrations before new pods start, so old pods still read `approval_choices` during the rollout, and the migration gate refuses a `drop_table`. This change removes every read and write of the table. A later release drops it with its own migration (`if_exists=True`, under a lock timeout; the downgrade recreates the table as `oss000000068` does). The migration gate reports every `drop_table` as destructive, so that later PR needs the `migration:destructive-approved` label from a reviewer. EE runs the `core_oss` chain first, so no EE migration is needed.
- No data migration for the builder: the project rows hold only `llm` and `harness.kind`, which keep the `replace` rule.
- The builder's code changes from 33 platform entries to one `agenta_tools` entry. Projects have no stored tools today, so nothing to convert.
