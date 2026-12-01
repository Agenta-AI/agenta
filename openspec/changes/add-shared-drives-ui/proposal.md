# Add the shared drives UI

## Why

A drive is a folder of files that Agenta keeps after a session ends. Agents keep their knowledge in a home drive, and several agents can share one drive. The backend has had drives for several releases: create, edit, archive, file reads and writes, the `drives` list in the agent configuration, and the private and shared rules. The app has almost none of it. A person can only see an agent's drives inside a chat's Files pane. There is no list of the project's drives, no way to create one, and no way to attach one to an agent without editing the configuration by hand.

This change adds the UI from the approved canvas (boards 1 to 9, approved 2026-12-01), and the smallest API change the list needs.

## What Changes

- **API: `POST /mounts/query` tells the list what it needs.** Each returned drive carries `access` (its visibility and owner, the same field and type that agent list queries return) and `used_by` (the agents the caller can see that list the drive). Without a `session_id` filter, the route returns only drives that belong to no session, so the list never shows session working folders.
- **API: a create without a slug answers 422.** Today it answers 500.
- **New: Settings > Drives.** A page in the Project group, above API keys. Each row shows the name, a Private or Shared chip, the agents that use the drive, who created it, and when. A filter narrows to Private or Shared. The row menu has Open, Edit and Archive.
- **New: Create drive and Edit drive.** One dialog with a name, an editable slug and a description. A created drive is always shared. Edit changes the name and the description; the slug is locked.
- **New: the drive page.** The existing file viewer (`DriveExplorer`) as a full page under Settings, at `<project>/drives/<slug>`. Its first breadcrumb, "Drives", goes back to the list.
- **New: "Open in new tab" in the Files pane menu.** It opens the drive page of the drive that holds the current folder, or the same session Files view in a new tab.
- **New: a Drives section in the agent configuration.** It lists the agent's drives with their path and an icon for Home, Read only, or Read and write. "Attach a drive" picks a drive, or creates one, and sets the access. A row opens the same view to change the access or remove the drive. The home drive has no remove.
- **Modified: the share dialog.** When the agent has private drives, the sentence says that project members will also be able to open the files in its drive.

## Capabilities

### New Capabilities

- `drives-api`: the `access` and `used_by` fields of `POST /mounts/query`, the session drive filter, and the 422 for a create without a slug.
- `drives-settings`: the Settings > Drives page, the create and edit dialog, and the archive confirm.
- `drive-page`: the drive page route and the "Open in new tab" entry of the Files pane.
- `agent-drives-config`: the Drives section of the agent configuration, the attach and edit views, and the share dialog sentence.

### Modified Capabilities

None. The capabilities in `openspec/specs/` do not cover drives.

## Impact

- **API:** `api/oss/src/core/mounts/dtos.py` (`Mount` gains two optional fields), `api/oss/src/apis/fastapi/mounts/models.py` (slug required on create), `api/oss/src/apis/fastapi/mounts/router.py` (`query_mounts` fills the fields), `api/oss/src/dbs/postgres/mounts/dao.py` (session filter), `api/oss/src/dbs/postgres/workflows/dao.py` (the reverse lookup returns pairs), `api/entrypoints/routers.py` (the router gets the workflows service). No migration, no new route, no new permission.
- **Fern client:** regenerated from an EE spec for the new `Mount` fields and the required slug.
- **Web packages:** `@agenta/entities` (drive list query and writes, schema fields), `@agenta/entity-ui` (drive form dialog, Drives config section, attach view, breadcrumb and menu entry), `@agenta/settings-ui` (drive table), `@agenta/settings` (tab key and icon), `@agenta/sessions-ui` (share sentence), `@agenta/i18n` (new strings).
- **Web app:** `web/mobile` gets the Drives tab binding and the route `w/[workspace_id]/p/[project_id]/drives/[drive_slug]`. The new route needs a speed budget entry.
- **Docs:** `docs/docs/concepts/05-files-and-knowledge.mdx` says where to manage drives in the app.
- **Out of scope:** change a drive between private and shared, a private choice on create, delete, restore of an archived drive in the app, file counts and sizes in the list, an activity list, access from code, MCP, and syncs from other tools.
