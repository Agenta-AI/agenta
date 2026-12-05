# Proposal

## Why

A project cannot give the Builder its own integrations, MCP servers or skills. The Builder can build an agent that reads Gmail or a team's MCP server, but it cannot read them itself. So it cannot look at real examples of the work, and it cannot follow the team's own skills while it builds. The server already lets a project commit some Builder fields (`llm`, `harness.kind`) through the static catalog's `editable` list. This change extends that mechanism to three list fields and adds the screens to manage them.

## What Changes

- The Builder's static catalog entry lets a project add items to three lists: integrations (`parameters.agent.tools`, `gateway_connection` entries only), MCP servers (`parameters.agent.mcps`) and skills (`parameters.agent.skills`, `@ag.embed` references to project skills only).
- The Builder's own items stay in code. A project adds items after them. It cannot remove, replace, change or shadow them.
- A commit is refused with `static_item_not_allowed` when it adds an invalid or duplicate entry, a skill that shadows an own skill, or a permission other than `ask` or `deny`. The Builder can read every session and drive and acts for whoever chats, so an outside tool on it must never run without a person's approval.
- The Settings tab of the Builder's right pane shows the Integrations, MCP servers and Skills sections with the session playground's configuration components (`AgentConfigHost`, `AgentTemplateControl`, its views and auto-save), limited to the project's items.
- No migration, no new endpoint, no new table.

## Capabilities

### New Capabilities

- `builder-agent-connections`: what a project may add to the Builder's tools, MCP servers and skills, how the Builder reads them, and what a commit refuses.

### Modified Capabilities

None. No spec in `openspec/specs/` covers the Builder or the static workflow catalog today.

## Impact

- API: `api/oss/src/core/workflows/static_catalog.py` (entry shape, validation), `api/oss/src/core/workflows/service.py` (`_merge_static_revision`, `_commit_static_revision`, `_editable_fields`), `api/oss/src/core/workflows/types.py` (one new error), tests under `api/oss/tests/pytest/`.
- Frontend: the Builder's Settings tab (`web/mobile/src/features/builder-page/SettingsTab*.tsx`) hosts `AgentConfigHost` and `AgentTemplateControl`. `AgentTemplateControl` gets two optional props (`sections`, `isItemShown`), and `AgentEditor` maybe one (`allowedPermissions`). No new view. Text goes in `@agenta/i18n` catalogs.
- Runtime: no code change expected. The Builder reads the merged revision on the same harness as any agent. Task 1.1 proves this before any code.
- Access: unchanged. A Builder commit already needs `EDIT_WORKFLOWS` in the project.
