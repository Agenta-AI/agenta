## Why

A person who approves a tool call on an approval card can tick "Always auto-approve" so the agent stops asking for that tool. Today this works only for some tools, and it works in two different ways:

- For a normal agent, the checkbox writes the agent's configuration. For Agenta tools such as `start_session` it writes the wrong field (a harness rule), and the runner ignores that rule because the tool's own permission in the `agenta_tools` entry wins. So the agent keeps asking.
- For the builder agent, the checkbox stores a separate per-person "approval choice" in its own table. It covers only three tools (`start_session`, `create_agent`, `edit_agent_config`), and it applies only in a person's own turns in a private session. Writing to a drive, changing a schedule and five other builder actions show no checkbox at all.

The product rule is: there is one mechanism for approval rules everywhere, and it is the agent's configuration. The builder is an agent like the others, except that its configuration is owned by the platform in code. So the builder needs a project-editable part of its configuration that holds its tool permissions, and the per-person approval choices go away.

## What Changes

- The "Always auto-approve" checkbox writes the tool's permission into the agent's configuration, in the field the runner reads for that tool, for every agent including the builder. Auto-save commits it.
- The builder stores its tool permissions in one `agenta_tools` entry, the same shape normal agents use, instead of one `type: platform` entry per tool.
- A project can change part of the builder's configuration: the permission of each builder tool, and its own added integrations, MCP servers, secrets and skills. The builder's instructions, its own skills and its own tool list stay owned by code.
- The project saves only what it changed. The server reads the current code version of the builder and applies the project's changes on top, so later releases still reach every project.
- The builder gets a "Configuration" pane in `/m` with the sections a project may edit.
- **BREAKING** The per-person approval choices feature is removed: the reads and writes of the `approval_choices` table (a later release drops the table), its API routes, the gate rule that reads it, the runner's `auto-approved` basis, and the web code that stores and turns off choices. Existing choices are dropped, not converted.

## Capabilities

### New Capabilities

- `agent-approval-rules`: where an approval rule is stored and how the approval card writes it, for every agent.
- `builder-project-config`: which parts of the builder's configuration a project may change, how the change is stored, and how it is merged on the code version.

### Modified Capabilities

- None in `openspec/specs/`. The builder's approval choices (design D32) are described only in code comments; this change removes them.

## Impact

- API: `api/oss/src/core/workflows/builder_agent.py`, `static_catalog.py`, `service.py` (static commit and read merge), `change_set.py`; removal of `core/approval_choices`, `apis/fastapi/approval_choices`, `dbs/postgres/approval_choices`, their wiring in `api/entrypoints/routers.py`, and the choice parts of `core/tools/gate.py`. A later release drops the table with its own migration (expand and contract).
- SDK: `sdks/python/agenta/sdk/agents/tools/models.py` and `resolver.py` accept the builder's ops in an `agenta_tools` entry, for the builder only.
- Runner: `services/runner/src/tools/gate-answer.ts` keeps only the three session writes and drops the approval choice basis and its data event.
- Web: `web/packages/agenta-chat` (approval card, `useAlwaysAllowTool`), `web/packages/agenta-entity-ui` (`toolPermission.ts`, config pane sections), `web/packages/agenta-entities` (remove `approvalChoice`), `web/mobile` (builder config pane, remove `useBuilderApprovalChoices`, the "Turn off" row), the generated API client, and i18n keys in 7 languages.
- Docs: the generated API reference pages for the approval choices routes.
