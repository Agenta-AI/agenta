## ADDED Requirements

### Requirement: Programmatic export preview

`POST /agent-templates/export/preview` SHALL resolve an agent inside the authenticated project, enforce per-resource read permissions, and return a read-only export plan without calling an LLM or mutating state.

#### Scenario: Preview an agent with skills, connections, MCP servers, automations, and agent files

- **WHEN** an authorized user calls `POST /agent-templates/export/preview` with `agent_id` (UUID)
- **THEN** the endpoint returns editable `metadata` (`key`, `name`, `version`, `description`), read-only `contents.instructions`, selectable `skills`, `connections`, portable `mcp_servers`, `automations`, `agent_files`, typed `excluded` items, `possible_secrets`, `is_scan_incomplete`, `possible_secrets_note`, and `limits`
- **AND** vault secret references, project connection slugs, MCP headers, and trigger database IDs are omitted

#### Scenario: Hidden, unknown, or cross-project agent

- **WHEN** a user requests an export preview for an agent outside their read scope or in another project
- **THEN** the endpoint responds with HTTP 404 without revealing whether the agent exists

#### Scenario: Caller lacks permission for an optional section

- **WHEN** a caller holds `VIEW_WORKFLOWS` on the agent but lacks `VIEW_TRIGGERS`, `VIEW_MCP_ENDPOINTS`, or home-drive `VIEW_MOUNTS`
- **THEN** preview omits that section without leaking names, URLs, summaries, or paths and records a typed `excluded` entry explaining why

### Requirement: Direct validated zip download

`POST /agent-templates/export` SHALL stage the selected parts into a fresh temporary child directory with `PackageTreeWriter`, validate the staged directory with `TemplatePackageParser`, and return a deterministic Agent Plugin 1.0.0 `.zip` archive with `X-Template-Key`, `X-Template-Version`, and `X-Template-Digest` headers.

#### Scenario: Download a validated agent zip

- **WHEN** a user submits `POST /agent-templates/export` with `agent_id` (UUID), `metadata`, and `selection` (`include_instructions`, `include_skill_names`, `include_connection_keys`, `include_mcp_server_names`, `include_automation_keys`, `include_agent_file_paths`)
- **THEN** the endpoint returns HTTP 200 with `Content-Type: application/zip`, `Content-Disposition: attachment; filename="<key>-<version>.zip"`, and headers `X-Template-Key`, `X-Template-Version`, and `X-Template-Digest`
- **AND** the returned zip bytes pass `extract_zip`, `TemplatePackageParser`, and `POST /agent-templates/validate` with zero issues

#### Scenario: Selected files exceed package limits or reference inaccessible resources

- **WHEN** selected skills and agent files exceed `PackageLimits`, or `selection` names an inaccessible, cross-project, or inconsistent resource
- **THEN** the endpoint returns HTTP 422 with code `template_export_invalid` naming the reason without leaking hidden resources

### Requirement: Portable MCP endpoint projection and connection defaults

Export preview and export assembly SHALL include only MCP endpoints with a plain `http` or `https` URL (no userinfo, query string, fragment, or `{secret}`) and no URL or query credential binding, and SHALL default only to connections whose MCP references are included.

#### Scenario: Non-portable MCP endpoint and dependent connection excluded by default

- **WHEN** an agent has a connection whose only option references an MCP endpoint with a `url` or `query` credential binding or a query string in `base_url`
- **THEN** preview omits the endpoint from `contents.mcp_servers` and the connection from `contents.connections`, listing both in `excluded` with `kind: "mcp_server"` and `kind: "connection"` and plain reasons
- **AND** default export via `export_agent_package(agent)` succeeds for the rest of the agent, while explicitly requesting the excluded server or an inconsistent connection fails with `template_export_invalid` (HTTP 422 on HTTP routes; `template_export_invalid` tool error in `export_agent_package`)

### Requirement: Deterministic possible-secret notices

Export preview SHALL run `scan_possible_secrets` with a fixed list of regular expressions within bounded storage listing and byte-read limits, reporting package-relative `path` matches under `possible_secrets`. The scan SHALL NOT call an LLM, block export, edit text, or flag company details such as emails or Slack channel IDs.

#### Scenario: Known key format pasted in instructions

- **WHEN** an agent's instructions contain a string matching a known credential format such as an OpenAI key, GitHub token, Slack bot token, AWS access key ID, or private key block
- **THEN** preview lists an entry in `possible_secrets` with `code`, package-relative `path` (`ai.agenta/agents/<key>/AGENTS.md`), `line`, masked `excerpt`, and `message`
- **AND** `POST /agent-templates/export` still returns the `.zip` when the user exports anyway

#### Scenario: Company details are not flagged and incomplete scan coverage is reported

- **WHEN** instructions contain a teammate's email address and a Slack channel ID, and the home drive hits the preview listing cap or read byte budget
- **THEN** preview returns no `possible_secrets` entry for the email or channel ID
- **AND** preview sets `is_scan_incomplete: true` with a plain `possible_secrets_note` without claiming an exact count of unvisited files

#### Scenario: The agent changes between the preview and the download

- **WHEN** preview returned `content_digest` and a `digest` for each scanned agent file, the export request sends them as `pin`, and the agent's configuration, automations, MCP servers, skills or a selected scanned file changed since
- **THEN** `POST /agent-templates/export` returns HTTP 409 with code `template_export_changed` and no package
- **AND** the modal reads the preview again, shows its current content and possible secrets, and keeps the choices that still exist
- **AND** a selected file that preview did not scan has no digest, stays unpinned, and is covered by `is_scan_incomplete`

### Requirement: Agent files selectable as a folder tree

Export preview SHALL return bounded home-drive tree entries (`path`, `is_folder`, `size`, `is_selectable`, `reason`) with nothing selected by default. The UI SHALL offer folder checkboxes, and export requests SHALL submit checked leaf file paths only in `selection.include_agent_file_paths`.

#### Scenario: User checks a folder and a single file in the tree

- **WHEN** an agent's home drive holds `guides/style-guide.md`, `guides/tone.md`, `notes/brand-voice.md`, `notes/customer-call.md`, and `.tools/setup.sh`
- **THEN** the modal renders the tree with all checkboxes empty and `.tools` disabled with its reason
- **AND** after the user checks the `guides` folder and `notes/brand-voice.md`, the modal sends leaf paths `["guides/style-guide.md", "guides/tone.md", "notes/brand-voice.md"]` and the zip contains exactly those three files under `ai.agenta/agents/<key>/files/`

#### Scenario: Folder path sent to export endpoint is refused

- **WHEN** a client sends a folder path such as `"guides"` in `selection.include_agent_file_paths`
- **THEN** `POST /agent-templates/export` returns HTTP 422 with code `template_export_invalid` without expanding the folder on the server

### Requirement: Unexportable agent files shown disabled

Export preview SHALL traverse directories sequentially under a single storage-level entry cap, emitting excluded internal folders (`.tools`, `.apps`, `.git`, `agents`, `.agenta-*`, reserved roots) once as `is_selectable: false` without descending, and marking oversized, reserved, or binary files `is_selectable: false`. Export SHALL recheck every selected leaf file from live bytes.

#### Scenario: Internal folder and oversized file

- **WHEN** an agent's home drive holds `.tools/setup.sh`, `.git/HEAD`, and a 2 MB `reports/q1.pdf`
- **THEN** preview emits `.tools`, `.git`, and `reports/q1.pdf` with `is_selectable: false` and a plain reason, without descending into `.tools` or `.git`

#### Scenario: Unselectable path or file that grew past the limit

- **WHEN** `selection.include_agent_file_paths` names an unselectable, binary, or oversized file (including one that grew past 1 MiB after preview)
- **THEN** `POST /agent-templates/export` returns HTTP 422 with code `template_export_invalid` naming the path and its reason without buffering the oversized object

### Requirement: Reserved platform tool for Builder session directory export

The reserved platform tool `export_agent_package` SHALL resolve `agent` (slug or UUID) in the authenticated project, enforce source read and destination session/mount write permissions, validate the staged package with `TemplatePackageParser`, and write unzipped files with create-only writes into a fresh unique `output_dir` under `parent_dir` in the bound session directory.

#### Scenario: Builder prepares a shareable template from an existing agent

- **WHEN** a user clicks Prepare as template with Builder (or asks Builder in chat) to turn an agent into a shareable template
- **THEN** Builder calls `export_agent_package(agent, parent_dir)` to write validated unzipped files into a fresh unique `output_dir` (such as `templates/<key>-<unique_suffix>`) in its session directory in one call
- **AND** Builder edits company-specific text on disk inside `output_dir`, adds `SETUP.md`, zips the folder, and validates it with `validate_template`

#### Scenario: Concurrent exports, suffix collisions, leftover files, and retries stay isolated

- **WHEN** two Builder calls invoke `export_agent_package` concurrently for the same agent (even if forced to the same `<unique_suffix>`), a candidate prefix already holds an unrelated leftover file without `plugin.json`, or a call retries after a mid-write storage failure
- **THEN** each call checks via `MountsService.list_shallow_entries(..., max_keys=1)` that `<output_dir>/` is empty before writing (skipping prefixes with leftover files without writing `plugin.json`), claims `<output_dir>/plugin.json` with `if_none_match_any=True`, verifies via `list_shallow_entries(..., max_keys=2)` that no other entry appeared concurrently (leaving the rejected directory untouched without deleting and never returning it on a race), and moves to a fresh `<unique_suffix>` within at most 5 claim attempts in total (returning `drive_error` on the 5th failed attempt)

### Requirement: Export agent modal and entry points

The app SHALL open the Export agent modal from the agent overview header menu, the agents list row menu, and the session header menu, showing editable metadata (`key`, `name`, `version`, `description`), read-only instructions, selectable parts, the agent files tree, excluded items, limits, and possible-secret notices, with actions **Export (.zip)** and **Prepare as template with Builder**.

#### Scenario: User exports an agent from the agent overview page

- **WHEN** a user opens an agent's overview page and clicks Export agent
- **THEN** the export modal opens directly without starting a chat session or sandbox
- **AND** the user can edit metadata (`key`, `name`, `version`, `description`), toggle instructions, skills, connections, MCP servers, and automations, check folders or files in the agent files tree, and click Export (.zip) for an immediate download or Prepare as template with Builder to continue in Builder
