# Design: shared drives UI

## Context

All paths are in the clone on `release/v0.132.1` (`bc92552de7`). A drive is a `Mount` row.

### Backend today

- **The drive record.** `Mount` (`api/oss/src/core/mounts/dtos.py:25-37`) has id, slug, name, description, the lifecycle fields (`created_at`, `created_by_id`, `deleted_at`, ...), `session_id`, `agent_id`, `purpose`, `flags`, `tags`, `meta`. It has no visibility and no "used by".
- **Create.** `POST /mounts/` (`api/oss/src/apis/fastapi/mounts/router.py:417-438`) takes `{"mount": PublicMountCreate}` (`models.py:22-28`, `extra="forbid"`) and needs `EDIT_MOUNTS`. `slug` comes from the shared `Slug` model, where it is optional (`sdks/python/agenta/sdk/models/shared.py:110-118`). The service calls `reject_reserved_slug(mount_create.slug)` (`api/oss/src/core/mounts/service.py:481`), which runs `slug.startswith(...)` (`service.py:146-149`). With no slug this raises `AttributeError`, which `intercept_exceptions` turns into a 500 (`api/oss/src/utils/exceptions.py:132`). Confirmed by reading the code. A created drive gets an ownerless shared visibility row (`service.py:508-512`).
- **Edit and archive.** `PUT /mounts/{id}` (`router.py:630-655`) overwrites name and description. `POST /mounts/{id}/archive` and `/unarchive` (`router.py:659-707`) need `EDIT_MOUNTS`. There is no delete route.
- **Query.** `POST /mounts/query` (`router.py:443-477`) needs `VIEW_MOUNTS`, then drops each drive the caller may not open with `allow_mount` (`router.py:466-475`), one cached check per drive. The DAO (`api/oss/src/dbs/postgres/mounts/dao.py:421-477`) excludes archived drives by default and attachment drives always. It filters by `session_id` only when one is given (`dao.py:448-449`), so an unfiltered query also returns every session drive. The response is `{count, mounts}` (`models.py:74-76`).
- **Who calls the query.** The web app calls it only with `slugs` (`web/packages/agenta-entities/src/session/api/api.ts:1052-1078`). Session drives are read through `/sessions/mounts/query`, which requires a `session_id` (`api/oss/src/apis/fastapi/sessions/router.py:2616-2651`). Every service-level caller passes a `session_id` (`api/oss/src/core/mounts/service.py:1018-1044`, `api/oss/src/core/agent_templates/sources.py:380-383`).
- **Visibility.** `mount_visibility` holds `private` or `project` and an owner (`api/oss/src/dbs/postgres/mounts/dbes.py:59-97`). `SharingService.mount_policy` reads the drive's own row, else its agent's policy, else shared with no owner (`api/oss/src/core/sharing/service.py:281-300`); `fetch_mount_policy` (`service.py:302-312`) reads the same cache that `allow_mount` fills (`fetch_mount_visibility_cached`, `service.py:651-680`).
- **Who uses a drive.** `_AGENTS_USING_DRIVES_SQL` (`api/oss/src/dbs/postgres/workflows/dao.py:137-190`) finds the agents whose latest revision lists one of the given slugs, or whose own drive it is when they state no `drives`. `fetch_agents_using_drives` (`dao.py:496-527`) returns their names, filtered by the caller's agent read scope. Only the share disclosure calls it (`api/oss/src/apis/fastapi/sharing/router.py:482-516`). It answers "which agents use any of these slugs", not "which agents use each slug".
- **A precedent for the visibility field.** Agent list queries return `access: AccessPolicy` on each item, and direct reads leave it unset (`api/oss/src/core/workflows/dtos.py:214-226`).
- **Agent configuration.** `parameters.agent.drives` is a list of `{slug, access}`, at most 8 (`MAX_AGENT_DRIVES`, `sdks/python/agenta/sdk/agents/dtos.py:336, 456`). A save refuses a slug with no active drive (`drive_not_found`) and a private drive on a shared agent (`drive_not_shared`) (`api/oss/src/core/workflows/service.py:968-997`). So an archived drive in a saved configuration blocks the agent's next save until someone removes it.
- **Agent drives.** A new agent's own drive has the slug `<agent slug>-files` and `agent_id` set (`api/oss/src/core/mounts/agent_drives.py:17-27`).
- **Permissions.** `VIEW_MOUNTS`, `EDIT_MOUNTS`, `USE_MOUNTS` (`api/oss/src/core/access/permissions/types.py:182-184`).

### Frontend today

- **Settings.** Tab keys and order in `SETTINGS_TABS` (`web/packages/agenta-settings/src/navigation.ts:9-27, 86-215`), the tabs `/m` shows (`web/mobile/src/features/settings/settingsTabs.ts:19-38`), the tab components (`settingsTabRegistry.tsx:11-38`), icons (`web/packages/agenta-settings/src/sidebar.tsx:32-75`), labels (`web/packages/agenta-i18n/locales/en/navigation.json:65-89`) and descriptions (`settingsTabs.json`).
- **The Secrets page pattern.** `SecretsTab` (`web/mobile/src/features/settings/SecretsTab.tsx:33`) renders `NamedSecretTable` (`web/packages/agenta-settings-ui/src/secrets/NamedSecretTable.tsx:135-362`): `ConnectionsToolbar` with a `segment` slot (`shared/ConnectionsToolbar.tsx:20-29`), `ListTable`, `ListTableNameCell` with `IconTile` and a badge, `formatListDateTime`, `SettingsRowMenu` (`shared/SettingsRowMenu.tsx:52`), `SettingsEmpty`, `LoadError`. The create dialog `SecretFormDialog` (`web/packages/agenta-entity-ui/src/secret/SecretFormDialog.tsx:21`) is a `Dialog`, or a `BottomSheet` on a phone; its name field shows the derived slug with an Edit link (`secret/SecretForm/SecretForm.tsx:166-225`, `slugifyBase`).
- **People and agents in rows.** `UserAuthorLabel` with `showYouLabel` shows a creator as a name or "You" (`web/mobile/src/features/evaluations/list/RunRowCells.tsx:162`). `AgentChip` draws an agent's icon from its id (`web/packages/agenta-entity-ui/src/agent/AgentPicker.tsx:106`), and the Secrets page resolves agent names with `workflowMolecule.selectors.artifactName` (`NamedSecretTable.tsx:107-117`).
- **The file viewer.** `DriveExplorer` (`web/packages/agenta-entity-ui/src/drive/DriveExplorer.tsx:116-137`) takes a `SessionDriveData` (`web/packages/agenta-entities/src/drive/useSessionDrive.ts:197-247`). `useSessionDrive` already has a mode where one drive is the whole tree at the root (`homeOnly`, `useSessionDrive.ts:303`). The breadcrumb root is "All files" with a house (`DriveBreadcrumb.tsx:24-80`). The folder menu is `driveFolderMenuEntries` (`DriveFolderMenu.tsx:90-128`); "Copy link" comes from `DriveLinkContext` (`driveLink.tsx:9`, `DriveExplorer.tsx:598-602`), which only the session layout provides (`web/mobile/src/features/agent-layout/AgentLayoutBody.tsx:362`) through `useDriveUrlSync` (`web/mobile/src/features/chat/useDriveUrlSync.ts:27-87`). There is no drive page.
- **Agent drives in the web app.** `agentDriveConfig` parses `drives` and `home_drive` (`web/packages/agenta-entities/src/drive/drives.ts:51-66`); `driveMountsQueryFamily` reads the drives by slug (`drives.ts:152-164`). The mount zod schema keeps only id, slug, name and session_id (`web/packages/agenta-entities/src/session/core/schema.ts:402-415`).
- **The configuration panel.** Sections are built in `AgentTemplateControl.tsx:855-944` (Secrets at `:928`). `secretsSection` (`agentTemplate/sections/SecretsSection.tsx:57-110`) and `secretAttachView` (`web/packages/agenta-entity-ui/src/secret/views/secretAttachView.tsx:15`) with `SecretAttachFields` (`secret/attach/SecretAttachFields.tsx:55`) are the pattern; rows are `ItemRow` (`agentTemplate/ItemRow.tsx:162`); removal confirms with `RemoveFromAgentDialog`. No drives UI exists.
- **The share dialog.** `useShareDisclosureText` (`web/packages/agenta-sessions-ui/src/sharing/useShareDisclosureText.ts:20-27`) picks "Everyone in {{project}} will be able to see and run this agent." (`sessions.shareDisclosure.json:4`). The web schema of the disclosure has no `private_drives` (`web/packages/agenta-entities/src/sharing/core/schema.ts:48-53`), although the API sends it (`api/oss/src/core/sharing/dtos.py:184`).

## Goals / Non-Goals

**Goals**

- Ship boards 2 to 9 with the approved copy.
- Add only the API fields the list cannot do without, and reuse the existing checks.
- Reuse the Secrets page, the Secrets attach view, and `DriveExplorer`.

**Non-Goals**

- No new permission, access check, audit event or rate limit.
- No change between private and shared, no private create, no delete, no restore in the app.
- No file count, size, last change or activity in the list.

## Decisions

### D0. Names

A drive is a `Mount` row. The code keeps the two words apart by layer, and new code follows the same rule.

| Layer | Word | Examples |
|---|---|---|
| Database, DTO, routes, permissions | mount | `mounts` table, `Mount`, `/mounts/...`, `view_mounts`, `edit_mounts` |
| Web record and request layer (`@agenta/entities`) | mount | `sessionMountsQueryFamily`, `driveMountsQueryFamily`, new `projectMountsQueryAtom`, `createMount`, `editMount`, `archiveMount` |
| Web view hooks and components | drive | `useSessionDrive`, new `useMountDrive`, `DriveExplorer`, `DriveFormDialog`, `DriveTable` |
| Agent configuration | drive | `drives`, `home_drive` |
| App route, i18n, UI text | drive | `drives/[drive_slug]`, `entityUi.driveForm`, "Drive" |
| A session's own working folder | session drive | everywhere in this change |

Two fields named `access` meet in the drive domain. `Mount.access` (new) is the sharing policy, `{visibility: "private" \| "project", owner_user_id}`, the same field as `Workflow.access`. A `drives[]` entry's `access` (shipped) is what the agent may do, `"read" \| "read-write"`. In the web, only `driveVisibility(mount)` reads `mount.access.visibility`, so no component reads `mount.access` next to `entry.access`. In the UI, "Access" is the Read only / Read and write choice; the list filter is labelled "Visibility".

### D1. How the list learns visibility and users

| Option | Trade-off |
|---|---|
| **Add `access` and `used_by` to each drive of `POST /mounts/query`** | One request for the page. Same field name and type as agent list queries. The visibility read hits the cache `allow_mount` just filled. One extra SQL statement per query. |
| New route `POST /mounts/usage` | Keeps the query unchanged, but adds a route and a second request. |
| The web app reads visibility per drive and agents per agent | No API change, but the web cannot read drive visibility today, and N requests. |

`access` is policy (who may open the drive): `{visibility: "private" | "project", owner_user_id}`, the existing `AccessPolicy`. `used_by` is derived data: a list of agent references `[{id}]`, the agents the caller can see whose latest revision lists the drive, or whose own drive it is when they state no `drives`. Both are set by `POST /mounts/query` only; other routes leave them out (`response_model_exclude_none`). The web resolves agent names and icons from the ids, as the Secrets page does.

### D2. Where the reverse lookup lives

| Option | Trade-off |
|---|---|
| **Make `_AGENTS_USING_DRIVES_SQL` return `(slug, agent id)` pairs with an optional excluded agent, behind a new `fetch_drives_used_by(project_id, slugs, read_scope) -> Dict[str, List[UUID]]`; `fetch_agents_using_drives` (the share disclosure) keeps its names on top of it** | One query for both callers. The new method takes its name from the `used_by` field it fills. |
| A second SQL statement for the list | Two copies of the same rule. |

### D3. Session drives in the list

| Option | Trade-off |
|---|---|
| **Without a `session_id`, the DAO returns only drives with no session** | No new field. No caller depends on the old answer (see Context). A public API reader who listed every session drive now gets project drives only; session drives stay at `/sessions/mounts/query`. Absent `session_id` now means "no session", while absent `agent_id` and `slugs` still mean "any", so a comment on `MountQuery.session_id` and the API reference state it. |
| A new `include_session_drives` flag | Keeps the old answer, but adds a field whose default must stay `true`. |

### D4. Create without a slug

| Option | Trade-off |
|---|---|
| **`PublicMountCreate` declares `slug: str` (required)** | FastAPI answers 422 before the handler. The root cause is the optional field on a create that needs it. |
| Guard `None` in `reject_reserved_slug` | Fixes the crash, then fails later on the database `NOT NULL`. |

### D5. Drive page

| Option | Trade-off |
|---|---|
| **A route `w/[workspace_id]/p/[project_id]/drives/[drive_slug]` in the Settings layout, with `?drive=<path>` for the selection** | The URL names the drive by its stable slug, like skills. Reuses `DRIVE_QUERY_PARAM`. |
| `settings?tab=drives&drive=<slug>` | No new route, but the list page would also carry the drive view. |

The page builds a `SessionDriveData` for one mount at the root with a new hook `useMountDrive(mount)`, the same shape `homeOnly` produces. `DriveExplorer` renders it with no close or widen buttons, `readOnly` without `edit_mounts`, and a breadcrumb whose first item is "Drives" and whose root is the drive name with the `HardDrive` icon.

### D6. "Open in new tab"

`DriveLinkContext` carries a second callback, `openInNewTab(item)`. `DriveExplorer` resolves the current folder with `drive.resolveMount(path)`. When the mount has no `session_id`, the host opens `<project>/drives/<slug>?drive=<path inside the drive>`; otherwise it opens the same session URL with `?drive=<path>`. At the tree root this is the session view, because the root is the session folder. Only the session layout provides the callback; the drive page does not show the entry.

### D7. Attach saves with the agent

| Option | Trade-off |
|---|---|
| **Attach, change access and remove edit the draft configuration; the agent's Save commits** | Same as MCP servers and skills. No new commit path. Save checks (`drive_not_found`, `drive_not_shared`) report through the existing save errors. |
| Commit at once, like Secrets (`commitAgentCredentialsAtom`) | The error shows in the view, but needs a second head-merge commit path for `drives`. |

To keep a save from failing on a rule the view can know, a shared agent's drive picker lists shared drives only, and the attach button is disabled at 8 drives.

### D8. The home drive row

The home row shows the house icon and its `agent-files/` path. It has no remove and does not open (its access must stay read and write). A configuration without a `drives` list shows its legacy home drive the same way; the first attach writes `drives` with that home entry kept and `home_drive` set.

### D9. A listed drive that is archived or hidden

The section shows the entry by its slug with a "Not available" status and a remove button. Removing it is the way out of the `drive_not_found` save error.

### D10. Archive

The row menu's Archive asks first. Archive is hidden for an agent's own drive (`agent_id` set) and without `edit_mounts`. Archived drives leave the list; there is no restore in the app.

## Risks / Trade-offs

- **The `used_by` statement scans the latest revision of every agent in the project on each query.** Projects hold tens to hundreds of agents, and the share disclosure already runs it. If it shows in traces, gate it behind the list's request later.
- **D3 changes a public answer.** Session drives disappear from an unfiltered `POST /mounts/query`. The change is noted in the API reference.
- **Archive has no undo in the app.** The API keeps `unarchive`; support can restore a drive.
- **The new route needs a speed budget entry**, which needs approval.

## Migration

None. No schema change, no data change. The Fern client is regenerated from an EE spec.
