## 1. Builder configuration the project can change (PR 1: API and SDK)

- [x] 1.1 Add `ADDITIONAL_BUILDER_AGENT_TOOLS` to `sdks/python/agenta/sdk/agents/tools/models.py`; make `_expand_agenta_tools` accept a key in `AGENTA_TOOLS` or `ADDITIONAL_BUILDER_AGENT_TOOLS`; update its unknown-key warning
- [x] 1.2 Refuse a commit of a normal agent whose `agenta_tools` entry names a builder-only op, with `agenta_tool_not_allowed`
- [x] 1.3 Change `_builder_agent_parameters` to one `agenta_tools` entry built from `BUILDER_AGENT_TOOLS`; keep the client tools; test that the resolved tools and permissions match today's
- [x] 1.4 Change `editable` to a map from path to merge mode (`replace`, `override`, `extend`) in `static_catalog.py`; `_validate_editable` allows an `override` path inside an `extend` item; `details.editable` keeps sending the paths
- [x] 1.5 Commit: compute the stored changes from the merged result; refuse a path outside `editable` with `static_field_not_editable` (update its docstring) and a change to a code-owned item with the new `static_item_not_editable`
- [x] 1.6 Read: apply `override` and `extend` on the current code version in `_merge_static_revision`; ignore values for removed tools
- [x] 1.7 Rename the builder skill `manage-project-agents` to `builder-manage-project-agents`: the skill, `MANAGE_PROJECT_AGENTS_SKILL`, its two mentions in the instructions, the test assertions in `test_builder_agent.py`, and the mentions in `openspec/changes/builder-creation-flows`. Catalog check: builder code has no `gateway_connection` entry, and its skills, MCP servers and credentials use the `builder-` / `BUILDER_` prefix. Commit check: in `tools` a project adds only `gateway_connection` entries; in the other lists it may not use the prefix (`static_item_name_reserved`)
- [x] 1.8 Add `sandbox.credentials`, keyed by `binding.name`, to the shared key function in `change_set.py`
- [x] 1.9 List the builder's new editable paths: `parameters.agent.tools.agenta_tools.tools` (override), `parameters.agent.tools` (gateway connections, extend), `parameters.agent.mcps`, `parameters.agent.skills`, `parameters.agent.sandbox.credentials` (extend)
- [x] 1.10 Unit tests for each scenario in `specs/builder-project-config/spec.md` that the API and SDK own (the pane scenarios are in 3.7)

## 2. Remove approval choices and the session-write rule (PR 2: API, runner, web; parallel with PR 1)

- [ ] 2.1 Delete `core/approval_choices`, `apis/fastapi/approval_choices`, `dbs/postgres/approval_choices` and their wiring in `api/entrypoints/routers.py`
- [ ] 2.2 Keep the `approval_choices` table in this release (old pods read it during the rollout); drop it in a later release with its own migration, as the migration gate requires (expand and contract)
- [ ] 2.3 Remove the choice rule and its reader methods from `core/tools/gate.py`; answer session writes from the configured permission alone (decision 7, if chosen)
- [ ] 2.4 Runner: keep only the three session writes in `GATE_ANSWER_CALL_REFS`; remove `APPROVAL_CHOICE_BASIS` and the `auto-approved` data event
- [ ] 2.5 Web: remove the `approvalChoice` entity, `useBuilderApprovalChoices.ts`, the `alwaysApprove` prop, the "Turn off" row, the i18n keys, and regenerate the API client
- [ ] 2.6 Update the tests that cover the removed code; regenerate the API reference docs

## 3. Checkbox and builder pane (PR 3: web; after PR 1)

- [ ] 3.1 `useAlwaysAllowTool`: canonicalize the tool name; write the `agenta_tools` map first when the key is in the agent's own entry, then gateway, custom function, harness rule
- [ ] 3.2 Stop gating the checkbox on the web `PLATFORM_OPS` (`toolPermission.ts`); move the set to `useChatSlashCommands.tsx`, rename it for the slash-command use, fix its comment; keep client tools excluded
- [ ] 3.3 Show the checkbox only to a viewer with `EDIT_WORKFLOWS`; flush auto-save after the grant
- [ ] 3.4 Remove `alwaysAllowOffered={!builderChat}`; the builder card writes the builder's configuration
- [ ] 3.5 Agenta tools view: keep only the edited tools; on Save apply only those keys to the latest map
- [ ] 3.6 "Configuration" entry on the builder page; pane shows Model, Integrations, MCP servers, Secrets, Skills, and Advanced with only Agenta tools; no `off`; the builder's own skills read-only
- [ ] 3.7 Unit tests for each scenario in `specs/agent-approval-rules/spec.md` that the web owns, and for the pane scenarios in `specs/builder-project-config/spec.md`; before and after screenshots

## 4. MCP tools (PR 4: runner and web; after PR 3)

- [ ] 4.1 Runner: add the MCP server name and the server's own tool name to the approval
- [ ] 4.2 Web: write `policy.tool_permissions[<tool>] = "allow"` on the matching `mcps[]` item
- [ ] 4.3 No checkbox for a server with neither a per-tool table nor a server-wide permission; with a server-wide permission the grant also sets `new_tool_permission` to it
- [ ] 4.4 Tests for the MCP scenarios

## 5. QA (after PRs 1 to 3; PR 4 cells after PR 4)

- [ ] 5.1 Normal agent on Pi, Claude and Codex: tick the box on `start_session`; a new session does not ask
- [ ] 5.2 Builder: tick the box on `write_drive` and `update_schedule`; another member's builder chat does not ask
- [ ] 5.3 Builder configuration: add an integration and a skill; try to remove a builder skill (refused in the pane)
- [ ] 5.4 Builder test run: after a child's report, the next `start_session` follows the configuration
