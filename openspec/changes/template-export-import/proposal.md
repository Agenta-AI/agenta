# Programmatic agent export and Builder template handoff

## Why

Exporting an agent today runs inside a live chat session through the `create-template` LLM skill. Clicking "Export agent" in the session header starts a sandboxed agent run that calls configuration and trigger tools, pauses on an input form, reads a 230-line schema reference, writes every package file token by token through the model, zips them in a shell, validates, and loops to repair JSON mistakes. That process takes one to three minutes, leaves export chatter in the conversation, and gives the user no preview of what is being exported or which parts to include.

## What Changes

- Add a fast, deterministic Python exporter (`AgentTemplateExporter`) that reads an agent's latest revision, resolved non-platform skills, gateway tools, portable MCP endpoints, recurring automations, and home-drive files directly from existing backend services without starting a sandbox or calling an LLM, enforcing per-resource project and sharing authorization on every section.
- Add a deterministic possible-secret scanner (`api/oss/src/core/agent_templates/scanner.py`, function `scan_possible_secrets`): a fixed list of regular expressions for well-known credential formats (private keys, OpenAI, Anthropic, GitHub, Slack, AWS, Google, and Stripe keys, and URLs with a password). Matches appear under `possible_secrets` with package-relative paths as advisory notices only. Export is never blocked and text is never changed. Company details such as emails or Slack channel IDs are not scanned.
- Add a read-only export preview endpoint (`POST /agent-templates/export/preview`) that returns editable `metadata` (`key`, `name`, `version`, `description`), read-only `instructions` with an include toggle, selectable parts (`skills`, `connections`, `mcp_servers`, `automations`), the agent's files as bounded tree entries with nothing selected by default, `excluded` items with typed kinds and plain reasons, package `limits`, and bounded `possible_secrets` results with `is_scan_incomplete` coverage reporting.
- Add a direct export endpoint (`POST /agent-templates/export`) that validates caller-selected leaf file paths and parts, stages the package into a fresh temporary child directory with `PackageTreeWriter`, validates it with `TemplatePackageParser`, builds a deterministic `.zip` archive, and streams the `.zip` file to the browser in under one second.
- Add a reserved platform tool (`export_agent_package`, registered in `platform_handlers.py` like `create_app` with no public HTTP route) for the Builder agent and the `create-template` skill. Each call writes the validated unzipped package files using create-only writes into a fresh unique directory (`output_dir`) under `parent_dir` (default `templates`) in the session directory in under one second, then returns `output_dir` so the Builder edits prose in place, writes `SETUP.md`, zips, and runs `validate_template`.
- Add an Export agent modal reachable from the agent overview header menu, the agents list row menu, and the session header menu, letting users inspect and select which parts to include, check folders or single files in the agent files tree (submitting only checked leaf file paths), and click **Export (.zip)** for an instant download or **Prepare as template with Builder** to hand off those selections for AI cleanup.

## Capabilities

### New Capabilities

- `programmatic-agent-export`: Preview, scan, select parts, and export an agent deterministically as a validated `.zip` download or as an unzipped package directory in a Builder or chat session directory.

### Modified Capabilities

None. Existing template import, catalog query, catalog fetch, validation, and Builder-based load flows remain unchanged.

## Impact

- Backend (`api/oss/src/core/agent_templates/`, `api/oss/src/apis/fastapi/agent_templates/`, `api/oss/src/core/store/storage.py`, `api/oss/src/core/mounts/service.py`, `api/oss/src/core/tools/platform_handlers.py`, `api/oss/src/apis/fastapi/tools/router.py`, `api/oss/src/core/workflows/builder_agent.py`, `api/oss/src/core/workflows/build_kit.py`, `api/entrypoints/routers.py`): New exporter, possible-secret scanner, two export HTTP routes (`POST /agent-templates/export/preview` and `POST /agent-templates/export`), bounded storage listing and bounded file read support, reserved `export_agent_package` platform tool handler, and `export_agent_package` plus `validate_template` added to Builder tools.
- SDK (`sdks/python/agenta/sdk/agents/`): New `export_agent_package` platform operation in `op_catalog.py` and simplified `create-template` skill instructions that write unzipped files first instead of generating them token by token.
- Frontend (`web/mobile/src/features/agents/`, `web/mobile/src/features/agent-layout/`, `web/packages/agenta-entities/`, `web/packages/agenta-entity-ui/`, `web/packages/agenta-i18n/`): Export agent modal, entry points on agent overview, agents list, and session header, Builder handoff action, and Fern client regeneration.
- Package format: Unchanged. Exported packages conform strictly to Agent Plugins 1.0.0 and `ai.agenta` extension schema version 1.
