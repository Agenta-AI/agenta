# Design: programmatic agent export and Builder template handoff

## Context

Today's export flow behaves as follows on `origin/release/v0.133.3`:

- **Single UI entry point**: Only the session header menu (`web/mobile/src/features/agent-layout/AgentMenu.tsx:108-125`) offers "Export agent", and only when a session is active (`SessionHeader.tsx:219,252`). Neither `AgentOverviewTitle.tsx` nor `AgentActionsMenu.tsx` offers export.
- **Chat-driven LLM execution**: Clicking "Export agent" stashes `SAVE_AS_TEMPLATE_MESSAGE` (`web/packages/agenta-entities/src/workflow/agentTemplates.ts:258-259`) into `pendingTasksAtom`. That starts a full sandboxed agent turn running `CREATE_TEMPLATE_SKILL` (`sdks/python/agenta/sdk/agents/adapters/agenta_builtins.py:1187-1289`), injected via `build_agent_template_overlay()` (`api/oss/src/core/workflows/build_kit.py:60-61,132-136`). The LLM calls `read_config`, `list_schedules`, and `list_subscriptions`, pauses on `request_input`, reads a 230-line schema reference, writes every package file token by token, runs `python3 -m zipfile`, calls `validate_template`, and loops up to three times to fix schema mistakes.
- **No visibility**: Users cannot inspect included or excluded items, pick parts or files, or see a notice about a key pasted into free text before export.
- **Builder cannot export packages**: `BUILDER_AGENT_TOOLS` (`api/oss/src/core/workflows/builder_agent.py:26-63`) does not include `validate_template` or any package export tool.
- **Existing reserved platform handler pattern**: `create_app` (`api/oss/src/core/apps/handlers.py:34-213`, registered as `CREATE_APP_CALL_REF` in `api/oss/src/core/tools/platform_handlers.py:4878-4884` and `sdks/python/agenta/sdk/agents/platform/op_catalog.py:3072-3080`) writes files directly into a live session's `cwd` mount via `MountsService.get_or_create_session_mount` and `MountsService.write_file` (`api/oss/src/core/mounts/service.py:1779`, which already supports `if_none_match_any=True` create-only writes) with no extra public HTTP route; `session_id` is bound from `$ctx.session.id`.
- **Existing package staging and validation**: `PackageTreeWriter` (`api/oss/src/core/agent_templates/archive.py:96-204`) creates a fresh directory (`exist_ok=False`) and writes bounded, non-executable (`0o600`), path-safe trees. `package_digest` (`api/oss/src/core/agent_templates/sources.py:89-153`) hashes a staged directory. `TemplatePackageParser.parse` (`api/oss/src/core/agent_templates/parser.py:235`) validates a directory-backed `ResolvedTemplateSource` (not an in-memory map). `extract_zip` (`api/oss/src/core/agent_templates/archive.py:214`) extracts archive bytes through `PackageTreeWriter`.
- **Existing object-store mounts and file tree**: Agent home drives are backed by object storage (`mounts_store`), where each `MountFile` has only `path`, `size`, `is_folder`, `mtime`, `item_count`, and `etag` (`api/oss/src/core/mounts/dtos.py:82-96`); object storage does not store POSIX symlinks or execute mode bits. `MountsService.list_files(git_aware=True)` prunes `.git` before returning (`api/oss/src/core/mounts/service.py:1604-1606`). `Storage.list_objects_shallow` (`api/oss/src/core/store/storage.py:548-571`) currently consumes an entire directory level into memory before returning, while `Storage.get_object_with_etag` (`api/oss/src/core/store/storage.py:582-614`) already supports `max_bytes` streaming enforcement raising `StoreObjectTooLarge`. `MountsService.read_file_bytes` (`api/oss/src/core/mounts/service.py:1626-1638`) currently does not forward `max_bytes`. The web app turns flat `MountFile`-shaped entries into a tree with `buildDriveTree` (`web/packages/agenta-entities/src/drive/driveTree.ts:147`), which reads `entry.size`.
- **Existing MCP endpoint credential bindings**: `MCPEndpointRoute` (`api/oss/src/core/gateways/mcps/dtos.py:55-146`) supports `credential_binding.kind` of `"header"`, `"query"`, or `"url"` (with `{secret}` in `base_url`), whereas template `mcp.json` only supports plain `streamable-http` URLs with no headers or credential bindings (`api/oss/src/core/agent_templates/parser.py:378-394`), and `TemplatePackageParser` enforces that every `MCPConnectionOption` references a declared MCP server (`parser.py:315-327`).
- **Existing router mounts**: `api/entrypoints/routers.py:2081-2098` mounts `workflows.router` twice (`/workflows` and `/preview/workflows`) and mounts `agent_templates.router` once at `/agent-templates`.

## Goals / Non-Goals

### Goals

- Make direct agent export programmatic, deterministic, self-validated, and complete in under one second with zero LLM calls.
- Enforce per-resource project scoping and RBAC/sharing checks across workflow, triggers, MCP endpoints, source home drive, and tool session destination.
- Give users a modal showing editable package metadata (`key`, `name`, `version`, `description`), read-only instructions with an include toggle, selectable skills, connections, portable MCP servers, inactive automations, the agent's files as a folder tree, typed excluded items, package limits, and bounded possible-secret notices so they can choose what to include before downloading.
- Power AI-assisted template creation through the Builder using one shared `AgentTemplateExporter` exposed via a reserved platform tool (`export_agent_package`) that writes an already-valid unzipped package directory into a fresh unique directory per call inside the session directory so concurrent calls and retries never collide or mix files.
- Keep the Agent Plugin 1.0.0 and `ai.agenta` v1 package format unchanged.

### Non-Goals

- Any LLM call during export, including a standalone `generalize` endpoint. AI template cleanup happens in the Builder on the unzipped package files.
- Detecting company-specific text (email addresses, internal URLs, Slack channel IDs, names). These are not secrets, and judging them needs an LLM. Out of scope.
- Blocking or editing the export because of a possible-secret match. The scan is advisory only.
- Server-side folder expansion at export time or writing into an existing destination directory in the session directory.
- Import flow changes (no import preview drawer, no `/inspect` endpoint, no GitHub scan changes, no post-import routing changes). Import continues through the existing Builder flow unchanged.
- Multi-agent or subagent packaging (out of scope for extension schema v1).
- Exporting platform-managed credentials, vault secret references, project connection slugs, MCP headers or URL/query credential bindings, trigger database IDs, or runtime settings (`llm`, `harness`, `runner`, `sandbox`).

## Decisions

### Decision 1: Export execution model (DECIDED)

| Option | Behavior | Trade-off |
| --- | --- | --- |
| **A. Programmatic export modal by default + reserved Builder tool for AI template cleanup (chosen)** | Opening "Export agent" shows a modal backed by deterministic Python preview and downloads a validated `.zip` with zero LLM calls. When the user wants an AI-polished shareable template, the Builder calls the reserved platform tool `export_agent_package` to write an unzipped valid package directory into a fresh unique directory (`output_dir`) inside the session directory in under 1s, then edits prose in place, writes `SETUP.md`, zips, and validates. | Keeps normal export instant and transparent, removes the need for a separate `generalize` endpoint or a third HTTP route, eliminates concurrent directory-overwrite races, and eliminates token-by-token file generation when the Builder prepares a template. |
| B. Programmatic export drawer with a separate `generalize` LLM endpoint | Adds a dedicated single-call rewrite endpoint inside the export UI. | Duplicates the Builder's role and adds an extra LLM endpoint and diff UI. |
| C. Keep current chat-only LLM export | Retains current sandboxed skill as the primary path. | Stays slow (1 to 3 minutes), opaque, and error-prone. |

### Decision 2: Secrets pasted in free text (DECIDED)

| Option | Behavior | Trade-off |
| --- | --- | --- |
| **A. Deterministic advisory notices for known secret formats only, never block (chosen)** | A fixed list of regular expressions in `scan_possible_secrets` matches well-known credential formats (see "Possible-secret patterns" below) in instructions, included skills, and selectable agent files within bounded listing and byte-read budgets. Matches appear under `possible_secrets` with package-relative `path`, `line`, and a masked excerpt. Export is never blocked and text is never changed. Company details (emails, internal URLs, Slack channel IDs) are not scanned. | No LLM, no false blocks, bounded preview cost, and a visible hint when a real key was pasted. Unknown key formats are missed, which is acceptable for an advisory check. |
| B. Block download on known secret formats, with an override | Adds a blocking request flag and a 422 refusal. | Extra request field, error path, and override UI for a check that can produce false positives. |
| C. No scan | Nothing to build. | A pasted live key leaves silently. |

### Decision 3: Agent files selection (DECIDED)

| Option | Behavior | Trade-off |
| --- | --- | --- |
| **A. Folder tree in UI, nothing checked by default, leaf file paths sent on export (chosen)** | The modal shows the agent's home drive as a folder tree. Checking a folder in the UI checks all currently visible selectable leaf files under it; a folder with only some files checked shows a partial state. Nothing is checked by default. Unselectable folders and files show in the tree disabled with a plain reason. On submit, the modal and tool send checked **leaf file paths only** in `selection.include_agent_file_paths`; the server never expands folder paths at export time. | The user sees the real structure, picks whole folders or single files, and can never accidentally export files created after preview or hidden by tree truncation. |
| B. Server-side folder expansion on export | Client sends folder paths and server expands them at export time. | Can silently export unseen files created after preview or hidden behind truncation. |
| C. Pre-check small text files | Saves clicks on a clean drive. | High risk of exporting old reports or notes. |

### Decision 4: API route placement (DECIDED)

| Option | Behavior | Trade-off |
| --- | --- | --- |
| **A. Two routes under `/agent-templates/export/*` (chosen)** | Registers `POST /agent-templates/export/preview` and `POST /agent-templates/export` on `AgentTemplatesRouter` (before `GET /{key}`), with `agent_id` (UUID) in the request body. No third HTTP route: `export_agent_package` runs as a reserved platform tool handler via `POST /tools/call`, like `create_app`. | `api/entrypoints/routers.py:2081-2098` mounts `workflows.router` twice (`/workflows` and `/preview/workflows`) while `agent_templates.router` has one mount. `/workflows/{id}` also covers apps and evaluators, whereas export is agent-only and is the inverse of `POST /agent-templates/load`. `workflows/router.py` uses `/{workflow_id}/<verb>` only for archive/unarchive and takes IDs in the body for other actions. Authorization is identical either way. |
| B. Under `/workflows/{workflow_id}/export/*` | Registers export routes on `WorkflowsRouter`. | Publishes every export route twice (under `/workflows` and `/preview/workflows`), mixes agent-only package endpoints into the multi-kind workflows router, and splits template package routes across two routers. |

## Authorization and Project Scoping

Every resource read or written during preview, direct `.zip` export, and `export_agent_package` MUST be resolved strictly inside the authenticated `project_id`:

- **Target agent (workflow + latest revision)**: Requires project `Permission.VIEW_WORKFLOWS` plus `allow_agent(..., action=Permission.VIEW_WORKFLOWS, artifact_id=agent_id)` (or `_allowed_on_resource` / `agent_read_scope` in the platform tool handler). Hidden, unknown, non-agent, or cross-project IDs answer HTTP `404` (or `agent_not_found` in the tool) without revealing existence.
- **Automations (schedules and subscriptions for `artifact_id == agent_id`)**: Requires project `Permission.VIEW_TRIGGERS` (matching `api/oss/src/apis/fastapi/triggers/router.py:566`).
- **MCP endpoints**: Requires project `Permission.VIEW_MCP_ENDPOINTS` (matching `api/oss/src/apis/fastapi/gateways/mcps/router.py:440`) and project-scoped lookup before inspecting any referenced endpoint's route or URL.
- **Source home drive (`agent-files/`)**: Requires project `Permission.VIEW_MOUNTS`, agent mount read check (`allow_agent(..., artifact_id=agent_id, permission=Permission.VIEW_MOUNTS)`), and mount read check (`allow_mount(..., scope=MountScope(id=mount.id), permission=Permission.VIEW_MOUNTS)`), matching `api/oss/src/apis/fastapi/mounts/router.py:596-610` and `api/oss/src/core/tools/platform_handlers.py:2338-2350`. This applies equally to preview, direct `.zip` export, and `export_agent_package`.
- **Optional-section behavior**:
  - In `POST /agent-templates/export/preview`, when the caller lacks read permission for triggers, MCP endpoints, or the source home drive, the exporter omits that section without leaking names, summaries, URLs, or file paths, and adds an `excluded` entry with the matching `kind` (`"automation"`, `"mcp_server"`, or `"agent_files"`) and a plain reason.
  - In `POST /agent-templates/export` and `export_agent_package`, if the caller explicitly requests any automation key, MCP server name, or agent file path from an inaccessible or cross-project resource, the request is refused (HTTP `422` `template_export_invalid` on HTTP routes; `access_denied` in the tool) without leaking whether the resource exists.
- **Tool destination (`export_agent_package`)**:
  - Registered in `PLATFORM_TOOL_HANDLERS` with no router-level `elevated_permission` (the handler checks `EDIT_SESSIONS` and `EDIT_MOUNTS` itself, so a refusal reaches the model as `access_denied` with a `next_step` instead of a bare HTTP 403), `needs_mounts=True`, `needs_agent_read_scope=True`, `needs_session_caller=True`, and `needs_agent_template_exporter=True`.
  - Takes the destination session only from the run credential (`session_caller_of`, the run's `run_session_id`), never from model input.
  - Verifies the session exists in `project_id`, verifies session write permission (`Permission.EDIT_SESSIONS` and session resource write check), checks project `Permission.EDIT_MOUNTS`, then reads the live session `cwd` mount read-only (`MountsService.fetch_session_mount`) and checks `Permission.EDIT_MOUNTS` on it, or, when it is missing, creates it insert-only (`MountsService.create_session_mount`) only after those checks pass. A refused caller never creates, reactivates or edits a mount row, and an archived `cwd` row answers `drive_error` instead of being reactivated.

## Home-Drive Listing, Eligibility, and Bounded Preview

Because agent home drives live in object storage (`mounts_store`), objects carry only `path`, `size`, `mtime`, and `etag` (`api/oss/src/core/mounts/dtos.py:82-96`); object storage cannot hold Unix symlinks, device nodes, or POSIX execute bits. In addition, `MountsService.list_files(git_aware=True)` silently prunes `.git` before returning (`api/oss/src/core/mounts/service.py:1604-1606`), and `Storage.list_objects_shallow` (`api/oss/src/core/store/storage.py:548`) reads an entire directory level into memory before returning.

To show excluded folders disabled in the tree while strictly bounding storage I/O and memory:

- **Bounded shallow listing at the storage layer**: Extend `Storage.list_objects_shallow` (`api/oss/src/core/store/storage.py:548`) with an optional `max_keys: Optional[int] = None` parameter (matching `list_objects_page` at `storage.py:528`) while keeping the existing 2-tuple return type `(files, subdirs)` so existing callers (`mounts/service.py:1223,1401,1438` and `test_mounts_file_ops.py:244`) remain unbroken. When `max_keys` is set, stop consuming the async `client.list_objects(...)` iterator once `len(files) + len(subdirs) >= max_keys` (ignoring `None` and the prefix's own empty-folder marker).
- **Sequential single-budget breadth-first traversal**: Add a bounded traversal helper on `MountsService` that visits **one directory at a time** (breadth-first queue), passing `max_keys=remaining + 1` into `list_objects_shallow` so every visited directory shares one exact `max_preview_entries = 2000` budget without concurrent over-consumption. If `len(files) + len(subdirs) > remaining`, trim the extra entry, stop traversal, and set `is_agent_files_truncated = True`. A single wide directory with 50,000 objects therefore consumes at most `remaining + 1` entries from the store.
- **Excluded directories (emitted once as disabled, never descended)**: `.tools`, `.apps`, `.git`, `agents`, any `.agenta-*` directory, and reserved workspace roots from `parser.py:25-34` (`.agenta`, `.agents`, `.claude`, `.env`, `.github`, `.pi`). Each appears as `{ path, is_folder: true, size: 0, is_selectable: false, reason }` and is never enqueued for descent.
- **File eligibility from metadata (no object read required)**:
  - Path fails `_workspace_path` / `_member_parts` rules, targets reserved root filenames (`agents.md`, `claude.md`), or exceeds `PackageLimits.max_path_segments` (12) -> `is_selectable: false`.
  - `size > PackageLimits.max_file_bytes` (1 MiB) -> `is_selectable: false`, reason `"Larger than the 1 MiB per-file limit."`.
- **Bounded content checks and preview scan (enforced at storage read time)**:
  - Add optional `max_bytes: Optional[int] = None` to `MountsService.read_file_bytes` (`api/oss/src/core/mounts/service.py:1626`), delegating to `self.mounts_store.get_object_with_etag(..., max_bytes=max_bytes)` (`api/oss/src/core/store/storage.py:582-614`), which enforces streaming bounds and raises `StoreObjectTooLarge` without buffering more than `max_bytes + 1` bytes.
  - During preview, the exporter scans selectable candidate files concurrently (bounded by `max_concurrency = 8`) under a shared `max_preview_scan_bytes = 8 MiB` budget guarded by an `asyncio.Condition` tracking `remaining_scan_bytes` (starts at `8 MiB`) and `pending_reserved_bytes` (starts at `0`). Because `_read_bounded` can read up to `max_bytes + 1` bytes before detecting overflow when `Content-Length` is absent, each worker reserves under the condition lock as follows:
    - While `remaining_scan_bytes < PackageLimits.max_file_bytes + 1` and `pending_reserved_bytes > 0`, `await condition.wait()` for an in-flight read to finish and release its reservation, then recheck (cannot deadlock because `pending_reserved_bytes > 0` guarantees at least one active read will finish and notify in `finally`).
    - Once `remaining_scan_bytes >= PackageLimits.max_file_bytes + 1` or `pending_reserved_bytes == 0`, if `remaining_scan_bytes <= 1` or (`pending_reserved_bytes == 0` and the file's listed `size + 1 > remaining_scan_bytes`), skip the file and set `is_scan_incomplete: true`.
    - Otherwise reserve `reserved = min(PackageLimits.max_file_bytes + 1, remaining_scan_bytes)`, increment `pending_reserved_bytes += reserved`, decrement `remaining_scan_bytes -= reserved`, and call `read_file_bytes` with `max_bytes = reserved - 1`.
    - In `finally` under the same condition lock, always decrement `pending_reserved_bytes -= reserved`, refund unused bytes (`reserved - len(body)`) to `remaining_scan_bytes` **only on a successful read** (keeping `reserved` charged on `StoreObjectTooLarge` or read failure), and call `condition.notify_all()`.
  - If a file grew after listing and `read_file_bytes` raises `StoreObjectTooLarge`:
    - The full `reserved` allowance stays charged against the 8 MiB scan budget (no refund of bytes consumed from the stream on overflow).
    - When `max_bytes == PackageLimits.max_file_bytes` (file exceeds 1 MiB), mark the entry `is_selectable: false` with reason `"Larger than the 1 MiB per-file limit."`.
    - When `max_bytes < PackageLimits.max_file_bytes` (file exceeded only the remaining 8 MiB preview scan budget), keep `is_selectable: true`, skip scanning it, and set `is_scan_incomplete: true`.
  - Any read file containing a NUL byte or invalid UTF-8 is marked `is_selectable: false` with reason `"Binary or non-UTF-8 file."`; valid UTF-8 files are passed to `scan_possible_secrets` with package-relative path `ai.agenta/agents/<key>/files/<relative_path>`.
  - **Incomplete coverage reporting**:
    - If listing stops at `max_preview_entries`, set `is_agent_files_truncated: true` and `is_scan_incomplete: true`, with `possible_secrets_note` stating plainly that some files were not listed or scanned because the preview limit was reached (never claiming an exact count of unvisited files).
    - If listing completed (`is_agent_files_truncated: false`) but the `8 MiB` read budget skipped one or more selectable files, set `is_scan_incomplete: true` with `possible_secrets_note` stating that some agent files were not scanned because the preview read limit was reached.
    - If a storage read of a selectable file fails, keep the reservation charged, leave the entry listed and selectable, set `is_scan_incomplete: true`, and add the note that some agent files could not be read for scanning.
    - The 200-match cap is applied after all reads, in sorted path order, so the kept matches never depend on which read finished first.
- **Authoritative recheck at export time**:
  - `POST /agent-templates/export` and `export_agent_package` accept **leaf file paths only** in `selection.include_agent_file_paths`. Selected files are read in sorted order with `max_bytes = min(remaining package bytes, PackageLimits.max_file_bytes)`, where the remaining package bytes start at `PackageLimits.max_total_bytes` (4 MiB) minus the included instructions and skills, so an oversized selection stops at its first overflowing read. The limit bounds the accepted payload; when a file has grown and the storage response has no `Content-Length`, the first overflowing read can consume one more byte (`max_bytes + 1`) before it is refused, so selected files never buffer more than `PackageLimits.max_total_bytes + 1` bytes. Every selected file is rechecked from live bytes. Any folder path, duplicate path, unsafe path, excluded directory descendant, reserved path, missing file, binary/non-UTF-8 file, or file exceeding `PackageLimits` is refused (`HTTP 422` `template_export_invalid` on HTTP routes; `template_export_invalid` tool failure in `export_agent_package`).
  - When staged via `PackageTreeWriter` (`archive.py:96-204`), every file is written as a regular `0o600` file (no symlinks, no execute bits), guaranteeing `_validate_package_tree` (`parser.py:174-190`) passes.

## Portable MCP Endpoint Projection and Connection Defaults

Template `mcp.json` accepts only plain `streamable-http` server URLs with no headers and no credential bindings (`api/oss/src/core/agent_templates/parser.py:378-394`), while Agenta gateway `MCPEndpointRoute` supports `credential_binding` of `"header"`, `"query"`, or `"url"` (`{secret}` in path) (`api/oss/src/core/gateways/mcps/dtos.py:43,55-146`). In addition, `TemplatePackageParser` requires every `MCPConnectionOption` on an exported connection to reference a server declared in `mcp.json` (`parser.py:315-327`).

Before preview and both exports, each referenced MCP endpoint and connection is classified deterministically:

- **Portable URL components**: `scheme` in `{"http", "https"}`, `hostname`, optional `port`, and a static `path` with no userinfo (`username`/`password`), no `{secret}` placeholder, no query string, and no fragment.
- **Portable endpoints**: Have a valid portable `base_url` AND `credential_binding` is `None` or `credential_binding.kind == "header"` (or OAuth). Their static `headers` and vault credentials are stripped; only `{ name, url, transport: "streamable-http", is_included_by_default: true }` is projected.
- **Excluded endpoints**: Missing `base_url`, non-`http`/`https` scheme, embedded userinfo, non-empty query string or fragment, `{secret}` in `base_url`, or `credential_binding.kind in {"url", "query"}`. These are omitted from `contents.mcp_servers` and emitted in `excluded` with `kind: "mcp_server"` and a plain reason (for example, `"Endpoint passes credentials or parameters in the URL, which template mcp.json cannot represent safely."`).
- **Connection filtering and safe defaults**:
  - For each connection requirement derived from the agent, drop any `MCPConnectionOption` whose referenced server is excluded (non-portable or inaccessible).
  - If at least one portable option remains (such as a gateway option or a portable MCP server), include the connection in `contents.connections` with `is_included_by_default: true` and only its portable options.
  - If **all** options on a connection referenced excluded MCP servers (leaving zero exportable options), omit that connection from `contents.connections` and from default selections in both preview and `export_agent_package`, and add an `excluded` entry with `kind: "connection"` and a plain reason naming the excluded MCP server (for example, `"Depends on excluded MCP server 'firecrawl'."`). This guarantees the default one-argument Builder call `export_agent_package(agent="...")` succeeds for any otherwise exportable agent.
  - If a caller **explicitly** passes an inconsistent selection in `POST /agent-templates/export` or `export_agent_package` (for example, selects a connection whose MCP options reference a server omitted from `include_mcp_server_names`, or explicitly names an excluded connection or excluded MCP server), refuse the request with `template_export_invalid` (HTTP `422` on HTTP routes; `template_export_invalid` tool failure in `export_agent_package`).

## Possible-Secret Patterns and Path Mapping

`scan_possible_secrets` in `api/oss/src/core/agent_templates/scanner.py` is a fixed, ordered list of `(code, regex, label)` entries. It runs on UTF-8 text only and reports at most one entry per line per code. `AgentTemplatesRouter._scanner` (the GitHub package fetcher at `api/oss/src/apis/fastapi/agent_templates/router.py:116,121`) is untouched.

| `code` | Matches |
| --- | --- |
| `private_key` | `-----BEGIN ... PRIVATE KEY-----` blocks |
| `openai_api_key` | `sk-` and `sk-proj-` keys |
| `anthropic_api_key` | `sk-ant-` keys |
| `github_token` | `ghp_`, `gho_`, `ghs_`, `ghu_`, `github_pat_` tokens |
| `slack_token` | `xoxb-`, `xoxp-`, `xoxa-`, `xapp-` tokens (not channel or user IDs) |
| `aws_access_key` | `AKIA` and `ASIA` access key IDs |
| `google_api_key` | `AIza` keys |
| `stripe_secret_key` | `sk_live_` and `rk_live_` keys |
| `url_with_password` | URLs of the form `scheme://user:password@host` |

The excerpt masks the match except its first 6 characters (`sk-pro****`). Adding a pattern is a one-line change with a unit test.

**Package-relative `path` contract (unambiguous across preview, modal, and Builder)**:

Every `AgentTemplateExportPossibleSecret.path` is always the canonical package-relative POSIX path in both preview and `export_agent_package` outputs:

| Source | Package-relative `path` | Modal placement | Builder disk path |
| --- | --- | --- | --- |
| Agent instructions | `ai.agenta/agents/<key>/AGENTS.md` | Instructions section | `<output_dir>/ai.agenta/agents/<key>/AGENTS.md` |
| Skill file | `skills/<skill_name>/<relative_path>` | `<skill_name>` row in Skills list | `<output_dir>/skills/<skill_name>/<relative_path>` |
| Agent home-drive file | `ai.agenta/agents/<key>/files/<relative_path>` | Strip the `ai.agenta/agents/<key>/files/` prefix and match `contents.agent_files[].path` in the Agent files tree | `<output_dir>/ai.agenta/agents/<key>/files/<relative_path>` |

This guarantees that agent instructions and a home-drive file named `AGENTS.md` (`ai.agenta/agents/<key>/files/docs/AGENTS.md`) never share a path, and that Builder can open `<output_dir>/<path>` directly. Agent files sit under `ai.agenta/agents/<key>/files/` because the extension schema requires every `workspace.entries[].source` to start with `./ai.agenta/` (the same layout as the bundled packages), so an agent file path can have at most 8 segments of its own within the 12-segment package limit. A root-level `AGENTS.md` or `CLAUDE.md` in the home drive is a reserved workspace path and is never selectable.

## Package Staging, Validation, and Deterministic Assembly

Both direct `.zip` export and `export_agent_package` share `AgentTemplateExporter.stage_and_validate(...)`:

1. Build the package file entries (`plugin.json`, `ai.agenta/agents.json`, optional `mcp.json`, `ai.agenta/agents/<key>/AGENTS.md` (always present, because `agents.json` must name an instructions file; its content is empty when `selection.include_instructions` is false), selected `skills/<name>/**`, and selected leaf agent files under `ai.agenta/agents/<key>/files/<relative_path>` mapped in `workspace.entries`).
2. Inside a `TemporaryDirectory`, stage all files into a fresh child directory (`Path(tmp_dir) / "package"`) through the existing `PackageTreeWriter` (`api/oss/src/core/agent_templates/archive.py:96-204`, which creates the target directory with `exist_ok=False`), enforcing path safety, case-insensitive collision checks, `max_path_segments`, `max_files`, `max_file_bytes`, `max_total_bytes`, and `0o600` non-executable mode.
3. Compute `digest = package_digest(staged_root)` (`api/oss/src/core/agent_templates/sources.py:89-153`).
4. Construct a directory-backed `ResolvedTemplateSource(source=..., root=staged_root, version=metadata.version, digest=digest, package_key=metadata.key)` and validate it via `TemplatePackageParser().parse(resolved)` (`api/oss/src/core/agent_templates/parser.py:235`). Any validation error maps to HTTP `422` (`template_export_invalid`).
5. **For `POST /agent-templates/export`**: Walk `staged_root` in sorted POSIX path order and write each regular file into an in-memory `zipfile.ZipFile` (`ZIP_DEFLATED`, fixed timestamp `(2020, 1, 1, 0, 0, 0)`, regular file mode `0o644`, no execute bits, no symlinks). Verify total archive byte length `<= PackageLimits.max_archive_bytes` (5 MiB). Tests verify the returned bytes round-trip through `extract_zip` (`archive.py:214`) -> `PackageTreeWriter` -> `TemplatePackageParser`.
6. **For `export_agent_package` (race-free per-call unique directory with atomic claim)**:
   - Validate `parent_dir` (optional, default `"templates"`; safe relative POSIX path with no leading `/`, no `..`, no control chars, not `.git`, not `agent-files` or under `agent-files/`).
   - **Pre-claim empty check, atomic claim, and post-claim race guard (at most 5 claim attempts in total)**: on each attempt, allocate a fresh `<unique_suffix>` (`secrets.token_hex(4)`) to form `output_dir = f"{parent_dir}/{metadata.key}-{unique_suffix}"` (e.g. `templates/seo-assistant-7f3a9c12`) and validate `output_dir` and every `<output_dir>/<member>` path before writing:
     1. Check that `<output_dir>/` is empty via `MountsService.list_shallow_entries(project_id, mount_id, path=output_dir, max_keys=1)` (which resolves the mount storage key and delegates to `mounts_store.list_objects_shallow(..., max_keys=1)`). If any file or subdirectory already exists, skip writing `plugin.json` and move to the next claim attempt with a fresh `<unique_suffix>`.
     2. On an empty prefix, claim `<output_dir>/plugin.json` first with `MountsService.write_file(..., path=f"{output_dir}/plugin.json", if_none_match_any=True)` (`mounts/service.py:1779-1806`). If `MountPreconditionFailed` occurs, move to the next claim attempt with a fresh `<unique_suffix>`.
     3. Immediately after claiming and before writing any other member, run the post-claim race guard via `MountsService.list_shallow_entries(project_id, mount_id, path=output_dir, max_keys=2)`. If any entry other than `plugin.json` exists (for example, a concurrent writer added a file between steps 1 and 2), leave the directory untouched (do not call `delete_path`, because `Storage.delete_object_if_match` at `core/store/storage.py:697` is non-atomic and `MountFileWritten.etag` is optional), count the attempt as failed, and move to the next claim attempt with a fresh `<unique_suffix>`. In that narrow race window, the rejected directory may retain `plugin.json` and is never returned.
     4. Return `drive_error` on the 5th failed attempt.
   - Only the call that successfully created `plugin.json` in a clean `<output_dir>/` writes the remaining members from `staged_root`, each with `if_none_match_any=True`. Any subsequent write error returns `drive_error` (never success), while a retry immediately claims a fresh `<unique_suffix>` and writes cleanly.
   - Return `output_dir` in `AgentTemplateDirectoryExportResult` so Builder works on the exact created directory.

## Interface Design

All endpoints and tool inputs follow semantic-role grouping: target identity (`agent_id` UUID on HTTP, `agent` slug or UUID in the tool), editable `metadata`, explicit `selection`, destination parent `parent_dir` (tool only), and read-only diagnostics (`excluded`, `possible_secrets`, `is_scan_incomplete`, `possible_secrets_note`, `limits`). There is no request-level `policy` group, and connection preview uses `permissions` instead of `policy` to avoid overloading `policy`.

### 1. `POST /agent-templates/export/preview`

- **Auth**: `Permission.VIEW_WORKFLOWS` + `allow_agent`; optional per-section checks for `VIEW_TRIGGERS`, `VIEW_MCP_ENDPOINTS`, and source home drive `VIEW_MOUNTS` + `allow_agent` + `allow_mount` (see Authorization section).
- **Request (`AgentTemplateExportPreviewRequest`)**:
  ```json
  {
    "agent_id": "019..."
  }
  ```
- **Response (`AgentTemplateExportPreviewResult`)**:
  - `metadata`: `{ key, name, version, description }` (editable in the modal; identical shape to `AgentTemplateExportRequest.metadata`)
  - `contents`:
    - `instructions`: `{ content, size, is_included_by_default }` (read-only preview text; toggled with `selection.include_instructions`)
    - `skills`: `[{ name, description, file_count, size, is_included_by_default }]`
    - `connections`: `[{ key, required, purpose, options, permissions, setup_notes, is_included_by_default }]` (only connections with at least one exportable option)
    - `mcp_servers`: `[{ name, url, transport, is_included_by_default }]` (portable endpoints only)
    - `automations`: `[{ key, name, required, trigger_type, summary, inputs_fields, setup_notes, is_included_by_default }]`
    - `agent_files`: flat list of tree entries, files and folders, matching `MountFile` field names (`path`, `is_folder`, `size`):
      ```json
      [
        { "path": "guides", "is_folder": true, "size": 0, "is_selectable": true, "reason": null },
        { "path": "guides/style-guide.md", "is_folder": false, "size": 4120, "is_selectable": true, "reason": null },
        { "path": "reports/q1.pdf", "is_folder": false, "size": 2400000, "is_selectable": false, "reason": "Larger than the 1 MiB per-file limit." },
        { "path": ".tools", "is_folder": true, "size": 0, "is_selectable": false, "reason": "Internal tools folder." }
      ]
      ```
      Nothing is checked by default. Excluded folders are listed once and not descended.
    - `is_agent_files_truncated`: `bool` (`true` only when the 2,000-entry budget stopped the listing before every entry was visited, which the `remaining + 1` lookahead detects; a drive with exactly 2,000 entries and nothing left to visit is a complete listing and answers `false`)
  - `excluded`: `[{ kind, name, reason }]` where `kind` is one of `"runtime_setting" | "subagent" | "automation" | "mcp_server" | "connection" | "skill" | "agent_files" | "tool"` (`"tool"` covers `code`, `client` and `reference` tools and gateway tools without a Composio integration). For one item, `name` is that item's own name; for a whole section the caller may not read, `name` is the section label ("MCP servers", "Automations", "Agent files") and no item is named
  - `possible_secrets`: `[{ code, path, line, excerpt, message }]` (with package-relative `path`)
  - `is_scan_incomplete`: `bool` (`true` whenever the possible-secrets check is not complete: scan coverage was cut short (the listing cap, the read byte budget, or a file that could not be read) or the `possible_secrets` list stopped at its 200-match cap. Callers show `possible_secrets_note`, which gives each reason that applies)
  - `possible_secrets_note`: `str | null` (plain explanation of each reason `is_scan_incomplete` is `true`: files not listed, files not scanned because of the read limit, files that could not be read, or more than 200 matches; never claims an exact count of unvisited files). `possible_secrets` holds at most 200 entries; when more were found, `is_scan_incomplete` is `true` and the note says only the first 200 are shown, in both the preview and the `export_agent_package` result, combined with any listing or read-limit note
  - `limits`: `{ max_files, max_file_bytes, max_total_bytes, max_archive_bytes }`

### 2. `POST /agent-templates/export`

- **Auth**: Same per-resource checks as preview, plus refusing explicit selection of any inaccessible or cross-project resource.
- **Request (`AgentTemplateExportRequest`)**:
  ```json
  {
    "agent_id": "019...",
    "metadata": {
      "key": "seo-assistant",
      "name": "SEO assistant",
      "version": "1.0.0",
      "description": "Plans and reviews SEO articles."
    },
    "selection": {
      "include_instructions": true,
      "include_skill_names": ["article-brief"],
      "include_connection_keys": ["article-docs"],
      "include_mcp_server_names": ["docs-mcp"],
      "include_automation_keys": ["weekly-plan"],
      "include_agent_file_paths": [
        "guides/style-guide.md",
        "guides/tone.md",
        "notes/brand-voice.md"
      ]
    }
  }
  ```
  `selection.include_agent_file_paths` accepts **leaf file paths only** (never folder paths).
- **Response**: `200 OK`, `Content-Type: application/zip`, `Content-Disposition: attachment; filename="<key>-<version>.zip"`, headers `X-Template-Key`, `X-Template-Version`, `X-Template-Digest`.
- **Errors**: `404` when the agent does not exist, is not an agent, or is outside read scope; `422` (`template_export_invalid`) when a selected path is a folder, unselectable, inaccessible, missing, inconsistent with MCP selections, exceeds `PackageLimits`, or fails `TemplatePackageParser`; `503` (`template_export_storage_unavailable`, `retryable: true`) when storage fails while a selected file is read, so a client can offer a retry without asking the user to change a valid selection. `possible_secrets` never causes an error.

### 3. Reserved platform tool `export_agent_package` (no public HTTP route)

- **Registration**: Reserved handler `EXPORT_AGENT_PACKAGE_CALL_REF = "tools.agenta.export_agent_package"` in `api/oss/src/core/tools/platform_handlers.py` (modeled on `CREATE_APP_CALL_REF` in `api/oss/src/core/apps/handlers.py`) and `PlatformOp(op="export_agent_package", handler=f"{PLATFORM_OP_NAMESPACE}export_agent_package", ...)` in `sdks/python/agenta/sdk/agents/platform/op_catalog.py`. Dispatched through `POST /tools/call`.
- **Model-visible input schema**:
  - `agent`: `str` (optional; agent slug or UUID, matching `start_session` and `read_agent_config` `_AGENT_REF_SCHEMA`, resolved to UUID inside `project_id`; when left out, the calling agent from the run credential exports itself, which the `create-template` skill relies on because a run cannot read its own agent id)
  - `parent_dir`: `str` (optional; relative parent folder inside the session directory, default `"templates"`; the handler creates a fresh unique child directory `<parent_dir>/<key>-<unique_suffix>` per call)
  - `metadata`: optional partial override of `{ key, name, version, description }`
  - `selection`: optional `AgentTemplateExportSelection` (leaf file paths only; defaults to instructions, all non-platform skills, all portable MCP servers, all connections whose MCP references are all included, all supported automations, and no agent files)
- **Calling run (from the run credential, `session_caller_of`; never from model input)**:
  - the destination session: the run's `run_session_id`
  - the default `agent`: the run's `run_agent_id`
- **Auth**: no router-level elevation; source agent `VIEW_WORKFLOWS` + read scope, per-section read checks (`VIEW_TRIGGERS`, `VIEW_MCP_ENDPOINTS`, source home drive `VIEW_MOUNTS` + `allow_agent` + `allow_mount`), and destination session write (`EDIT_SESSIONS` + session resource check) + session mount `EDIT_MOUNTS`.
- **Response (`AgentTemplateDirectoryExportResult`)**:
  ```json
  {
    "output_dir": "templates/seo-assistant-7f3a9c12",
    "files": [
      "plugin.json",
      "ai.agenta/agents.json",
      "ai.agenta/agents/seo-assistant/AGENTS.md",
      "skills/article-brief/SKILL.md"
    ],
    "key": "seo-assistant",
    "version": "1.0.0",
    "digest": "sha256:...",
    "excluded": [],
    "possible_secrets": [],
    "is_scan_incomplete": false,
    "possible_secrets_note": null
  }
  ```

## Naming

Conventions read: `naming-and-resources/references/project-conventions.md`, `api/AGENTS.md`, `web/AGENTS.md`, `web/mobile/AGENTS.md`, `api/oss/src/apis/fastapi/agent_templates/router.py`, `api/oss/src/apis/fastapi/agent_templates/models.py`, `api/oss/src/apis/fastapi/agent_templates/exceptions.py`, `api/oss/src/core/apps/handlers.py`, `api/oss/src/core/mounts/dtos.py`.

### Terms

- **Export preview**: The read-only plan showing package metadata, read-only instructions, selectable parts, the agent files tree, excluded items, limits, and possible-secret notices. Avoid: "dry run", "export draft", "export dump".
- **Agent files**: The files in the agent's home drive, shown as a tree in the modal. Matches the `agent-files/` folder name agents already see. Avoid: "workspace files", "drive files", "durable folder".
- **Session directory**: The session's `cwd` mount where `export_agent_package` creates a unique `output_dir` under `parent_dir` for unzipped package files. Avoid: "workspace" (reserved for `workspace.entries` in the Agent Plugin schema), "staged bundle", "raw dump".
- **Possible secret**: One advisory match returned by `scan_possible_secrets`, keyed by its package-relative `path`. Always non-blocking. Avoid: "finding", "blocker", "alert", "violation".
- **Scan incomplete (`is_scan_incomplete`)**: Boolean stating that the possible-secrets check is not complete: some selectable files went unscanned (the preview listing cap, the byte read budget, or a failed read), or the `possible_secrets` list stopped at its 200-match cap. `possible_secrets_note` names each reason. Avoid: "truncated" (`is_agent_files_truncated` names the listing cap only).
- **Excluded item**: An agent part, runtime setting, non-portable MCP endpoint, connection depending only on excluded MCP servers, or inaccessible section omitted from export, paired with a typed `kind` and a plain `reason`. Avoid: "dropped", "unsupported artifact".

### Names in each layer

| Term | Table | Column or index | ORM model | DTO / symbol | Route or tool | JSON / header / config field | UI label | Differs because |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Export preview | none | none | none | `AgentTemplateExportPreviewRequest`, `AgentTemplateExportPreviewResult` | `POST /agent-templates/export/preview` | `agent_id`, `metadata`, `contents` (with `is_agent_files_truncated`), `excluded`, `possible_secrets`, `is_scan_incomplete`, `possible_secrets_note`, `limits` | Export agent | Read-only computed view; matches `agent_templates` DTO prefix |
| Direct zip export | none | none | none | `AgentTemplateExportRequest`, `AgentTemplateExportMetadata`, `AgentTemplateExportSelection` | `POST /agent-templates/export` | `agent_id`, `metadata`, `selection` (`include_instructions`, `include_skill_names`, `include_connection_keys`, `include_mcp_server_names`, `include_automation_keys`, `include_agent_file_paths`); headers `X-Template-Key`, `X-Template-Version`, `X-Template-Digest` | Export (.zip) | Stateless `.zip` download; `X-Template-*` headers carry package identity and digest |
| Session directory export tool | none | none | none | `AgentTemplateDirectoryExportResult` | Tool `export_agent_package` (`tools.agenta.export_agent_package`) | inputs `agent`, `parent_dir`, `metadata`, `selection`; output `output_dir`, `files`, `key`, `version`, `digest`, `excluded`, `possible_secrets`, `is_scan_incomplete`, `possible_secrets_note` | Prepare as template with Builder | Reserved platform handler like `create_app`; `parent_dir` input and unique `output_dir` output avoid concurrent directory races |
| Agent file entry | none | none | none | `AgentTemplateExportFileEntry` | `contents.agent_files[]` | `path`, `is_folder`, `size`, `is_selectable`, `reason` | Agent files | `path`, `is_folder`, `size` match `MountFile` (`mounts/dtos.py:82`) so `buildDriveTree` reads real sizes |
| Possible secret | none | none | none | `AgentTemplateExportPossibleSecret`, `scan_possible_secrets` | `possible_secrets[]` | `code`, `path` (package-relative), `line`, `excerpt`, `message` | Possible secret | Package-relative `path` disambiguates instructions from home files; function name avoids clashing with router `_scanner` |
| Scan incomplete | none | none | none | `AgentTemplateExportPreviewResult.is_scan_incomplete`, `AgentTemplateDirectoryExportResult.is_scan_incomplete` | preview and tool outputs | `is_scan_incomplete`, `possible_secrets_note` | Scan incomplete | Covers unscanned files and a match list cut at 200; `possible_secrets_note` gives the reason |
| Excluded item | none | none | none | `AgentTemplateExportExcludedItem` | `excluded[]` | `kind` (`"runtime_setting" \| "subagent" \| "automation" \| "mcp_server" \| "connection" \| "skill" \| "agent_files" \| "tool"`), `name`, `reason` | Not included | Typed enum prevents ad-hoc strings |
| Connection permissions | none | none | none | `AgentTemplateExportConnectionPreview` | `contents.connections[]` | `permissions` | Permissions | Maps to `TemplateConnectionRequirement.policy.permissions` in `agents.json`; avoids overloading `policy` |
| Export HTTP error code | none | none | none | `TemplateExportInvalid` | HTTP `422` response | `code: "template_export_invalid"` | inline error message | Matches `template_package_invalid` in `agent_templates/exceptions.py` |
| Tool failure codes | none | none | none | `AgentError.code` | Tool `export_agent_package` | `agent_not_found`, `access_denied`, `template_export_invalid`, `drive_error` | tool error payload | Matches existing platform tool handler codes (`platform_handlers.py`, `apps/handlers.py`) |

### Item kinds against the template

No new database tables or persisted resource kinds are added. Export reads existing `workflows`, `workflow_revisions`, `mounts`, `trigger_schedules`, `trigger_subscriptions`, `gateway_connections`, and `mcps_endpoints`.

### Caller examples (proposed)

1. **Common direct export**:
   - `POST /agent-templates/export/preview?project_id=<id>` with `{"agent_id": "<uuid>"}` returns `metadata`, `contents` (read-only `instructions`, `skills`, `connections`, `mcp_servers`, `automations`, `agent_files` tree entries), `excluded`, `possible_secrets`, `is_scan_incomplete`, and `limits`.
   - The user checks the `guides` folder in the tree (which selects `guides/style-guide.md` and `guides/tone.md` in UI state) and clicks **Export (.zip)**.
   - `POST /agent-templates/export?project_id=<id>` sends `{agent_id, metadata, selection: {..., include_mcp_server_names: ["docs-mcp"], include_agent_file_paths: ["guides/style-guide.md", "guides/tone.md"]}}` and receives `200 OK` `application/zip` with `Content-Disposition: attachment; filename="seo-assistant-1.0.0.zip"` and headers `X-Template-Key`, `X-Template-Version`, `X-Template-Digest`.
2. **Builder template creation composition**:
   - User clicks **Prepare as template with Builder** in the export modal (or asks Builder in chat).
   - Builder calls `export_agent_package(agent="seo-assistant", parent_dir="templates", selection={...})` and receives `{output_dir: "templates/seo-assistant-7f3a9c12", files, key, version, digest, excluded, possible_secrets, is_scan_incomplete, possible_secrets_note}`.
   - Builder edits `templates/seo-assistant-7f3a9c12/ai.agenta/agents/seo-assistant/AGENTS.md` to replace company details, writes `SETUP.md`, runs `python3 -m zipfile -c templates/seo-assistant-1.0.0.zip ...`, and validates with `validate_template`.
3. **Mistake and recovery**:
   - Instructions contain a pasted `sk-proj-...` key. Preview returns `possible_secrets: [{code: "openai_api_key", path: "ai.agenta/agents/seo-assistant/AGENTS.md", line: 42, excerpt: "sk-pro****", message: "Looks like an OpenAI API key."}]`. The modal maps that path to the Instructions section (distinct from a home file at `ai.agenta/agents/seo-assistant/files/docs/AGENTS.md`). The user removes the key from the agent and reopens the modal, or clicks **Export (.zip)** anyway.
   - A client sends a folder path `"guides"` or an unselectable path `"reports/q1.pdf"` in `include_agent_file_paths`. `POST /agent-templates/export` returns `422` (`code: "template_export_invalid"`).
   - A transient storage error interrupts `export_agent_package` after the first file write. The handler returns a failure; Builder retries `export_agent_package(agent="seo-assistant")` and receives a fresh `output_dir` (for example `templates/seo-assistant-9d4e2b01`) with a clean, complete package.

### Deferred surface

- Company-detail detection (emails, internal URLs, channel IDs). Needs judgment, so it belongs to the Builder cleanup flow, not export.
- Import preview drawer, `/inspect` endpoint, and GitHub scan changes (explicitly out of scope; import remains through the existing Builder flow).
- Standalone `generalize` LLM endpoint (replaced by the Builder editing unzipped files directly).
- Multi-agent / subagent export (deferred to extension schema v2).

### Exceptions

None.

## Risks / Trade-offs

- **Scanner misses and false positives**: A fixed pattern list misses unknown key formats and can flag example keys in docs. Both are acceptable because `possible_secrets` is advisory only and never blocks or edits.
- **Large or changing home drives**: Pushing `max_keys` into `Storage.list_objects_shallow` (preserving its 2-tuple return) and `max_bytes` into `Storage.get_object_with_etag` (charging the full reserved allowance on overflow) keeps both listing and memory strictly bounded even on wide roots or files that grow mid-preview without `Content-Length`, while `is_agent_files_truncated` and `is_scan_incomplete` make partial coverage explicit.
- **Binary detection on skipped files**: Files skipped because of the `8 MiB` preview read cap are not scanned during preview, so if the user checks one and exports, the exporter still reads it with `max_bytes=1 MiB` and rechecks UTF-8 validity and limits from live bytes at export time, rejecting binary or oversized files cleanly with `422` `template_export_invalid`.
- **Non-portable MCP endpoints and dependent connections**: Excluding endpoints that use URL/query credential bindings or query strings (and omitting connections that depend solely on excluded MCP servers from default selection) keeps default exports working without error while explaining every omission in `excluded` so the Builder can document manual setup in `SETUP.md`.
- **Orphaned partial directory on failed Builder write or narrow post-claim race**: If a mid-export storage failure stops `export_agent_package` after writing some files, or if a concurrent writer adds a file between the pre-claim empty check and the `plugin.json` claim, no delete is performed (because `Storage.delete_object_if_match` is non-atomic and `MountFileWritten.etag` is optional). The rejected directory is never returned, existing files stay untouched, and retries cleanly use a new unique `output_dir`.
- **Session mount visibility in Builder**: `export_agent_package` writes into the same session `cwd` mount that `create_app` uses, but reaches it differently. After the session and mount write checks pass, it reads the live mount read-only (`MountsService.fetch_session_mount`) and creates a missing one insert-only (`MountsService.create_session_mount`). It does not call `get_or_create_session_mount`, which reactivates an archived row: an archived session mount answers `drive_error` instead, so a refused or stale call never changes a mount row. Integration tests must verify the live Builder sandbox reads `output_dir` on the immediately following tool call.

## Migration

No database schema migrations are required. The two new HTTP routes (`POST /agent-templates/export/preview` and `POST /agent-templates/export`) are additive and registered before `GET /{key}` on `AgentTemplatesRouter`. Existing `POST /agent-templates/validate`, `POST /agent-templates/load`, `POST /agent-templates/query`, `GET /agent-templates/{key}`, and `POST /agent-templates/sources/scan` remain unchanged. Regenerate the Fern TypeScript client (`bash ./clients/scripts/generate.sh --language typescript`) after backend routes are added.
