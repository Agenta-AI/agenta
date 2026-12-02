## ADDED Requirements

### Requirement: Settings has a Drives page

Settings SHALL show a "Drives" item with the `HardDrives` icon in the Project group, above "API keys", at `<project>/settings?tab=drives`. The page title SHALL be "Drives" and its description "Folders of files your agents keep and share."

#### Scenario: Open the page

- **WHEN** a member opens Settings and selects Drives
- **THEN** the URL has `?tab=drives` and the Drives page shows

### Requirement: The Drives list shows each drive

The list SHALL show the project's active drives that the member may open, from `POST /mounts/query`. Each row SHALL show the name with a Private or Shared chip, the "Used by" agents, "Created by", "Created", and a row menu labelled "Drive actions". Rows SHALL NOT show the slug.

#### Scenario: A shared drive used by two agents

- **WHEN** `price-lists` is shared and two agents that the member can see use it
- **THEN** its row shows "Shared" and two agent icons, and each icon shows the agent's name on hover

#### Scenario: A private agent of another member uses the drive

- **WHEN** another member's private agent uses `price-lists`
- **THEN** that agent's icon is not in the "Used by" cell

#### Scenario: A drive no agent uses

- **WHEN** no agent the member can see uses a drive
- **THEN** its "Used by" cell shows "None"

#### Scenario: The member created the drive

- **WHEN** the member created the drive
- **THEN** "Created by" shows "You"

#### Scenario: Session drives

- **WHEN** the project has sessions, each with its session drive
- **THEN** no session drive is in the list

### Requirement: The member can search and filter drives

The toolbar SHALL have a search field with the placeholder "Search drives", which matches name and slug, and a "Visibility" segment with All, Private and Shared.

#### Scenario: Filter to Private

- **WHEN** the member selects Private
- **THEN** only drives with private access show

#### Scenario: No match

- **WHEN** the search matches no drive
- **THEN** the list shows the shared "Nothing matches" state with "Clear search"

### Requirement: The row menu opens, edits and archives

The row menu SHALL hold Open, Edit and Archive. A row click SHALL do the same as Open. Edit and Archive SHALL be hidden without `edit_mounts`. Archive SHALL be hidden for an agent's own drive.

#### Scenario: Open

- **WHEN** the member picks Open or clicks the row
- **THEN** the drive page of that drive opens

#### Scenario: A viewer

- **WHEN** the member's role has `view_mounts` and not `edit_mounts`
- **THEN** the menu shows Open only, and the "Create drive" button is hidden

### Requirement: Create drive dialog

"Create drive" SHALL open a dialog (a bottom sheet on a phone) titled "Create drive" with a Name field that shows the derived slug, an "Edit" link and the help text "Agents open this drive at drives/{{slug}}/.", and a Description field with the placeholder "Optional". It SHALL have no Private or Shared choice. Submit SHALL call `POST /mounts/` with slug, name and description.

#### Scenario: Create with a name

- **WHEN** the member types "Price lists" and submits
- **THEN** a shared drive with slug `price-lists` exists and shows in the list

#### Scenario: The slug is taken

- **WHEN** the slug belongs to another drive, active or archived
- **THEN** the slug field opens with an error and the dialog stays open

### Requirement: Edit drive dialog

Edit SHALL open the same dialog titled "Edit drive" with the name and description filled in and the slug shown but locked. Save SHALL call `PUT /mounts/{id}` with both name and description.

#### Scenario: Rename

- **WHEN** the member changes the name and saves
- **THEN** the row shows the new name and the slug is unchanged

### Requirement: Archive asks first

Archive SHALL open a confirm titled "Archive {{name}}?" with the body "Agents that use it can no longer open its files." and an "Archive" button. Confirm SHALL call `POST /mounts/{id}/archive` and remove the row.

#### Scenario: Archive a drive

- **WHEN** the member confirms
- **THEN** the drive leaves the list and a "Drive archived" message shows

#### Scenario: Archive fails

- **WHEN** the request fails
- **THEN** the confirm stays open with "Could not archive the drive"

### Requirement: Empty and error states

With no drives, the page SHALL show "No drives yet" and "Create a drive to keep files that several agents use." with the create button when the member may create. When the query fails, it SHALL show "Could not load drives" with a retry.

#### Scenario: A new project

- **WHEN** the project has no drives
- **THEN** the empty state and the "Create drive" button show
