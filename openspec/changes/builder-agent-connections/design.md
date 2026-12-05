# Design

## Context

The Builder is a static workflow (`__ag__builder`). Its revision is defined in code (`api/oss/src/core/workflows/builder_agent.py`) and served from the static catalog (`static_catalog.py`). A catalog entry may list `editable` paths. Today the Builder lists `parameters.agent.llm` and `parameters.agent.harness.kind`.

Words used in this design: **own items** are the Builder's list entries defined in code. **Project items** are the entries a project adds.

How the editable fields work today, as read in the code:

- **Read.** `WorkflowsService._merge_static_revision` copies the code parameters and sets each editable path to the stored value, when one is stored. The value at a path is replaced as a whole (`service.py:1121-1127`).
- **Commit.** `_commit_static_revision` takes the merged head as the base. A delta goes through `_apply_delta` with `editable_scope(paths)`. A full-data commit keeps the editable fields it sends and ignores the rest (`service.py:4094-4096`). `_editable_fields(data, paths)` gives what is stored. A field the commit does not send is not stored, so a full-data commit must carry every editable field it wants to keep.
- **Conflicts.** `_check_base_revision` refuses a stale `base_revision_id`. With no base, a legacy delta or full data is accepted (`service.py:4666-4674`).
- **Access.** The commit route checks `EDIT_WORKFLOWS` on the project and skips the per-agent check for a static workflow with editable fields (`router.py:1926-1960`). An agent's own commit tool cannot commit the Builder (`service.py:3941-3948`).
- **Item identity.** `change_set.item_key` gives a `gateway_connection` tool the key `gateway_connection:<provider>:<integration>`, a `platform` tool its `op`, an MCP entry and an inline skill their `name`. An `@ag.embed` entry has no key.
- **The Builder is special at run time.** `is_builder_agent` gives it every session (`platform_handlers.py:2624`), other agents' drives (`:2253`), any start target (`session_writes.py:656`) and remembered approvals (`gate.py:380`). It acts with the rights of the person who chats. Today it has no external tool.

The Builder's own items today:

| List | Own items | Kinds |
|---|---|---|
| `tools` | 25 platform ops, `request_input`, `request_connection` | `platform`, `client` |
| `mcps` | none | none |
| `skills` | `manage-project-agents`, `builder-learning` | inline skills |

The frontend reads the Builder through `builderAgentRevisionIdQueryAtom` and commits it with `commitWorkflowRevisionApi` (`agenta-entities/src/workflow/api/api.ts:1078-1108`). That function sends full `data` and an optional `baseRevisionId`; no delta commit function exists. The Settings tab (`SettingsTabRoot.tsx`) has one row: Model providers. D7 describes the session playground components the tab reuses.

## Goals / Non-Goals

**Goals:**

- A commit can never change, replace or shadow an own item, in any commit form.
- A project item cannot give the Builder a path that runs without a person's approval.
- The screens are the session playground's configuration components, in the Builder's Settings tab.

**Non-Goals:**

- Other tool kinds for the Builder (`code`, `reference`, subagents, legacy per-action `gateway`).
- Inline skills written for the Builder. The project writes a skill on the Skills page and adds a reference to it.
- An extendable-list feature for other static workflows. Only the Builder uses it.
- Changes to the Builder's instructions. The harness lists added tools and skills to the model.

## Decisions

### D1. A project item is decided by its kind; an own item by its key

- Project items: `tools` entries of type `gateway_connection`; every `mcps` entry; `skills` entries with the `@ag.embed` key.
- Own items: identified by `item_key` (and the skill `name`), never by deep equality. Deep equality breaks on a cached read, a mixed-version deploy and `exclude_none` dumps.

The own items are all of other kinds, so the two sets do not overlap today. Startup validation (D3) fails if an own item ever passes the project-kind rule.

Alternatives rejected: new fields such as `project_tools` (the runtime, the change-set engine and the editor all read `tools`, `mcps` and `skills`); a "locked" flag in the read response (a new DTO and Fern field for one agent); making the whole list editable (the merge would drop the Builder's 27 tools).

### D2. The catalog entry gains `extendable`: a map from path to project kind

```python
BUILDER_AGENT_SLUG: {
    "editable": ["parameters.agent.llm", "parameters.agent.harness.kind"],
    "extendable": {
        "parameters.agent.tools": "gateway_connection",
        "parameters.agent.mcps": "mcp_server",
        "parameters.agent.skills": "skill_reference",
    },
}
```

One small function, `is_project_item(kind, entry)`, holds the three rules. `editable` keeps its meaning (the project's value replaces the code value). `extendable` means own items first, then project items. `StaticWorkflowCatalog.extendable_lists(id=...)` returns the map, as `editable_paths` does.

### D3. Validation

`_validate_catalog` checks each `extendable` path at construction: it is a dotted path under `parameters`, its kind is a known `ProjectItemKind`, and it shares no subtree with an `editable` path. A failure raises `ValueError`.

The code revisions are callables that the catalog loads lazily, so the check "no own item passes `is_project_item`" runs as a unit test over the real catalog (`test_no_own_item_passes_the_project_kind_rule`), not at construction.

### D4. Read: own items, then project items

In `_merge_static_revision`, for each extendable path: the code list, then the stored items that pass `is_project_item`. A stored item of a kind that is no longer allowed is ignored on read.

### D5. Commit: split by key, validate, store only project items

In `_commit_static_revision`, after the delta or the full data gives `data`, for each extendable path:

1. An item that passes `is_project_item` is a candidate project item.
2. An item that fails it is dropped. This keeps today's full-data contract: a client may send back what it read. It also covers a tab opened before a deploy, which sends own items the code no longer has (found in review). Nothing of another kind is ever stored, so the drop is safe.
3. Each candidate is checked (D6). One failure refuses the commit.
4. The candidates are stored at the path. An empty list is not stored, so a commit that adds nothing stays `no_change`. The first-commit no-change comparison uses the split result, not the code list.

A delta keeps `editable_scope(paths)`, so a delta on an extendable list is refused with `static_field_not_editable`. No client sends one: the view and the default-model commit send full data. A full-data commit that holds a changed own item drops it. A stored project item that the commit sends back unchanged is kept without a new check, so a skill archived since, or a stricter schema, does not block every later commit (found in review).

The error `StaticItemNotAllowedError` lives in `core/workflows/types.py` beside `StaticFieldNotEditableError`, with the envelope `code: "static_item_not_allowed"`, `retryable: false`, a `next_step`, and `details: {field, item, reason}`. `reason` is one of `not_a_skill`, `own_skill_name`, `duplicate`, `invalid`, `permission_not_allowed`.

### D6. What a project item must pass

- **Valid shape.** A `gateway_connection` entry parses as `GatewayConnectionToolConfig`. An MCP entry parses as the SDK MCP model. Today the commit path does not validate entries (`tools/models.py:303-306`); on the Builder an invalid entry would stop every member's Builder.
- **No duplicates.** At most one `gateway_connection` per integration (the run refuses two, `tools/compat.py:167-178`), and unique MCP names.
- **Skills are project skills.** Each `@ag.embed` resolves to a workflow of kind skill in this project. Its name must not equal an own skill name (`manage-project-agents`, `builder-learning`).
- **No silent approval (confirmed on 2026-12-03).** Every permission in a project item is `ask` or `deny`: `policy.permissions.default` and `policy.permissions.tools` of a `gateway_connection`, and `permission`, `tool_permissions` and `new_tool_permission` of an MCP entry. `allow` and `inherit` are refused (`reason: permission_not_allowed`). Why: the Builder can read every session and drive and act for whoever chats. A project item adds outside content (mail, MCP output) and an outside channel to it. With `ask` on each call, a prompt injection in that content cannot act without a person's click. The cost: each external call shows an approval card. A later change can allow `allow` for read-only tools.
- **MCP servers with `header_secret_refs`** are allowed. They name project secrets, as on any agent.

### D7. Frontend: the session playground's pane, inside the Builder's Settings tab

The Settings tab of the Builder's right pane shows the three lists with the same components as the session playground's configuration pane. Nothing new is drawn.

What the session playground uses today, as read in the code:

- `AgentConfigHost` (`web/mobile/src/features/agent-layout/AgentConfigHost.tsx`) is the configuration pane that the session panel, the Builder page's Agent tab and the Configuration page share. It provides the view stack and chrome (`ViewStackHost`, `PanelViewChrome`), the `AgentEditorContext`, and read-only from `useProjectPermissionState(projectId, "edit_workflows")`.
- The section rows are `ConfigAccordionSection` rows from `AgentTemplateSectionList`, built by `AgentTemplateControl` from its section descriptors (`integrationsSection`, `agentMcpSection`, `skillsSection`).
- A row or "+" opens a view: `integrationAddView`, `integrationView`, `mcpAddView`, `mcpServerView`, `skillAddView`, `skillView`. Each writes the workflow draft through `useAgentConfigWriter` with the target `{kind: "agent_draft", revisionId}`.
- `agentAutoCommit.ts` (`@agenta/playground`) commits a draft write by itself, with no Save button.
- The Settings tab today wraps its rows in `PaneViewStack`, which copies the host parts of `AgentConfigHost` but has no `AgentEditorContext`.

The plan:

1. The Settings tab's view stack becomes `AgentConfigHost`, with the Builder's workflow id and revision id (`builderAgentWorkflowIdAtom`, `builderAgentRevisionIdQueryAtom`). The Model providers row stays as it is, above the new rows.
2. Below it, the tab renders the session playground's `ConfigPane` (`AgentTemplateControl`) for the Builder revision, limited to three sections. `AgentTemplateControl` is created by the schema renderer, so the host cannot pass it props. The limits travel on `AgentEditorContext` instead: `AgentEditor` gets two optional fields, `sections` (the section keys to show, here `tools`, `mcp`, `skills`; `tools` is the Integrations section, which lists only integration rows) and `isSkillShown(entry)` (here `isEmbedRefSkill`, the D1 project-item rule, so the Builder's two own skills are not listed; a hidden row keeps its index). `AgentConfigHost` takes them as one optional `limits` prop. Every other host passes nothing and is unchanged.
3. The rows, the "+" buttons, the add views, the item views, the empty states and the phone screens are the existing ones. Writes go to the Builder's draft, and `agentAutoCommit` saves them. The draft holds the merged list. The server drops own items by key (D5), so the views need no Builder-specific write code.
4. After an auto-commit, `commit.ts` already calls `invalidateBuilderAgentRevisionCache()` for a static workflow, and the tab follows the new revision through `onWorkflowRevisionCommitted`.
5. One line under the rows says that a change applies to everyone in the project.
6. Permissions: `AgentEditor` gets one more optional field, `allowedPermissions`. The permission drawer disables every preset and per-tool value outside it, so a saved value still reads back by name. New integrations and MCP servers start on the first allowed value, `ask`.
7. `withAgentaToolsEntry` adds a default `agenta_tools` entry to a loaded agent that has none. It now skips a static workflow, because the server refuses that entry as a new item on the Builder (found during implementation).

Alternatives rejected: a new Builder-only editor (draws a second UI for the same items); a custom save helper (the auto-commit already saves the draft, and a second writer could race it).

Conflicts: `agentAutoCommit` sends full data without `base_revision_id`, as for every agent today. Two members who save at the same moment get the last write, as on any agent. This plan does not change that.

## Risks / Trade-offs

- [An approval card on each external call can feel slow] → It is the safe start. Relaxing it to `allow` for read-only tools is one rule change in D6.
- [A member's change applies to every member's Builder chat] → The views say so. The entry model also has `account_source: "user"` (each person's own connection, `tools/models.py:242-250`). Task 4.1 checks whether the existing connection picker offers it; the plan adds no new picker.
- [The Builder's harness could block a gateway or MCP call] → Task 1.1 checks it in a real session before any code. The data model does not change either way.
- [Two new optional props on `AgentTemplateControl`, the shared agent editor] → Both default to today's behavior. Task 4.1 checks the session panel and the Configuration page with screenshots before and after.
- [Two members save the Builder at the same moment] → The last write wins, as for every agent with auto-save. The lists are small, and the revision log shows both commits.

## Migration Plan

No data migration. Stored Builder revisions hold only `llm` and `harness.kind`, and the lists read as empty. Deploy the API first, then the frontend. Rollback: an older API reads the Builder without the project items. Its next Builder commit (for example the default-model commit) stores only `llm` and `harness.kind`, so the project items are lost and must be added again.
