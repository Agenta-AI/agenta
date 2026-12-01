## ADDED Requirements

### Requirement: A drive has its own page

The app SHALL serve `<project>/drives/<slug>` inside the Settings layout with Drives selected in the sidebar. The page SHALL render the existing `DriveExplorer` over that one drive at the root, with no close or widen buttons.

#### Scenario: Open a drive from the list

- **WHEN** the member opens `price-lists` from Settings > Drives
- **THEN** the URL is `<project>/drives/price-lists` and the drive's files show

#### Scenario: Deep link to a folder

- **WHEN** the member opens `<project>/drives/price-lists?drive=2026/`
- **THEN** the page opens on the folder `2026`

### Requirement: The breadcrumb leads back to the list

The breadcrumb SHALL start with "Drives", which opens `<project>/settings?tab=drives`, then the drive name with the `HardDrive` icon as the drive root, then the folders.

#### Scenario: Back to the list

- **WHEN** the member clicks "Drives" in the breadcrumb
- **THEN** Settings > Drives opens

### Requirement: The page follows the member's role

The page SHALL be read only when the member's role lacks `edit_mounts`. The selection SHALL be mirrored in `?drive=`, and "Copy link" SHALL copy the page URL with it.

#### Scenario: A viewer

- **WHEN** a member with `view_mounts` only opens a drive page
- **THEN** the files show and New folder, New file and Upload are not offered

### Requirement: An unknown drive shows a clear state

When no active drive with the slug exists, or the member may not open it, the page SHALL show "This drive is not available." with a "Drives" button to the list.

#### Scenario: An archived drive link

- **WHEN** the member opens the link of an archived drive
- **THEN** the page shows "This drive is not available."

### Requirement: The Files pane opens a folder in a new tab

The session Files pane's folder menu and "More actions" menu SHALL show "Open in new tab" after "Copy link". It SHALL open the drive page of the drive that holds the current folder, at that folder. When the current folder is in the session's own folder, it SHALL open the same session Files view at that folder.

#### Scenario: A folder in an attached drive

- **WHEN** the current folder is `drives/price-lists/2026` and the member picks "Open in new tab"
- **THEN** a new tab opens `<project>/drives/price-lists?drive=2026/`

#### Scenario: The home drive

- **WHEN** the current folder is `agent-files/notes`
- **THEN** a new tab opens the home drive's page at `notes/`

#### Scenario: The tree root

- **WHEN** the current folder is the root of a session's Files pane
- **THEN** a new tab opens the same session with `?drive=/`
