# Tasks

## 1. API

- [x] 1.1 Add `parameters.agent.drives` as an `extend` list and the `__ag__` drive prefix.
- [x] 1.2 Check project drives with `reject_unusable_agent_drives` in `_commit_static_revision`.
- [x] 1.3 Add `StaticItemNotAllowedError` and map it to 400 at the route.
- [x] 1.4 Refuse an integration or MCP server permission that is not `ask` or `deny`, and a repeated item (`check_project_items`).
- [x] 1.5 Refuse a new skill embed that resolves to no name or to a name the list has.
- [x] 1.6 Unit tests in `test_builder_editable_fields.py`.

## 2. Frontend

- [x] 2.1 Show Volumes in `BUILDER_CONFIG_SCOPE`, the builder's own drive read-only.
- [x] 2.2 Limit integration and MCP permissions to `ask` and `deny` through the scope.
- [x] 2.3 Offer the builder chat's `Always auto-approve` only for Agenta tools.
- [x] 2.4 Unit and render tests.

## 3. Docs

- [x] 3.1 Guide: give the builder your tools.
