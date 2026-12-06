# Proposal

## Why

Main already lets a project add its own items to the builder's `tools`, `mcps`, `skills` and `sandbox.credentials` (`static_editable`, `extend` mode), and the builder page shows them in its Configuration tab. Three gaps remain:

- The builder cannot use the project's volumes (drives). A team cannot give it a style guide or examples to read while it builds.
- A project integration or MCP server on the builder can be set to `allow`. The builder runs for every member and can read every session and drive, so an outside tool on it must never run without a person's approval.
- A commit can store the same item twice, or a skill embed that resolves to no skill.

## What Changes

- The builder's catalog entry adds `parameters.agent.drives` as an `extend` list. Its own drive (`__ag__builder__learning`) stays in code; a project drive slug may not start with `__ag__`. A project drive passes the usual drive checks (it exists, the project can see it, at most 8 drives).
- A new or changed project integration or MCP server must set every permission to `ask` or `deny`. A stored item sent back unchanged is not checked again.
- A project item that repeats another item of its list, and a new skill embed that resolves to no skill name, are refused.
- All three refusals use one error, `static_item_not_allowed`, with `details.reason` (`permission_not_allowed`, `duplicate`, `not_a_skill`).
- The builder's Configuration tab shows Volumes (its own drive read-only), offers only `Always ask` and `Deny all` for project integrations and MCP servers, and the builder chat offers no `Always auto-approve` box for them.

## Capabilities

### New Capabilities

- `builder-agent-connections`: the rules for a project's items on the builder, and the builder's volumes.

### Modified Capabilities

None.

## Impact

- API: `static_catalog.py`, `static_editable.py`, `service.py` (`_commit_static_revision`, `_reject_unusable_project_embeds`), `types.py`, `apis/fastapi/workflows/exceptions.py`.
- Frontend: `agentConfigScope.ts`, `DrivesSection.tsx`, `IntegrationPermissionList.tsx`, `useAgentTools.ts`, `McpAddViewBody.tsx`, `integrationPolicy.ts`, `useAlwaysAllowTool.ts`.
- No migration, endpoint or table.
