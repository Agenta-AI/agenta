## ADDED Requirements

### Requirement: The agent configuration has a Drives section

The configuration panel SHALL show a "Drives" section with the `HardDrives` icon between Skills and Secrets (board 6), in the "uses" group. Its summary SHALL be "{{count}} attached" or "None". Its header SHALL have an add button labelled "Attach a drive".

#### Scenario: An agent with three drives

- **WHEN** the agent lists its home drive and two other drives
- **THEN** the section shows "3 attached" and three rows

### Requirement: Each drive row shows its path and access

Each row SHALL show the drive name, its path below in code font, and one icon with a tooltip: the house for "Home", a lock for "Read only", a pencil for "Read and write". The home path SHALL be `agent-files/`; any other path SHALL be `drives/<slug>/`.

#### Scenario: The home row

- **WHEN** the agent's `home_drive` is `docs-qa-files`
- **THEN** its row shows `agent-files/`, the house icon, no remove button, and does not open

#### Scenario: A read-only drive

- **WHEN** an entry has `access` `read`
- **THEN** its row shows `drives/<slug>/`, the lock icon and a "Remove {{name}}" button

### Requirement: Attach a drive

"Attach a drive" SHALL open a view titled "Attach a drive" with a "Drive" select ("Select a drive") and an "Access" choice: "Read only" ("The agent can open the files.") and "Read and write" ("The agent can also add, change and delete files."). "Attach" SHALL add `{slug, access}` to the draft `drives`.

#### Scenario: Attach read only

- **WHEN** the member selects `price-lists`, picks "Read only" and clicks "Attach"
- **THEN** the draft lists `{"slug": "price-lists", "access": "read"}` and the agent's Save commits it

#### Scenario: Create a drive from the view

- **WHEN** the member picks "Create new drive" in the select or "New drive" by the label
- **THEN** the Create drive dialog opens, and on create the new drive is selected

### Requirement: The drive select shows only drives the agent may attach

The select SHALL list the drives from `POST /mounts/query` that the agent does not list yet, each with its slug and a Shared or Private chip. For a shared agent it SHALL list shared drives only.

#### Scenario: A shared agent

- **WHEN** the agent is shared and the member owns a private drive
- **THEN** the private drive is not in the select

### Requirement: An agent has at most 8 drives

When the agent lists 8 drives, the add button and the empty action SHALL be disabled with the tooltip "An agent can have up to 8 drives."

#### Scenario: The ninth drive

- **WHEN** the agent lists 8 drives
- **THEN** "Attach a drive" is disabled and shows the tooltip

### Requirement: Change access or remove a drive

A click on a row other than the home row SHALL open the same view with the drive locked, the access set, "Remove from agent", "Cancel" and "Save". Save SHALL change the entry's `access`. "Remove from agent" SHALL confirm with the body "The drive stays in the project." and remove the entry.

#### Scenario: Make a drive writable

- **WHEN** the member opens `price-lists`, picks "Read and write" and saves
- **THEN** the draft entry has `access` `read-write`

#### Scenario: Remove

- **WHEN** the member confirms "Remove from agent"
- **THEN** the entry leaves the draft `drives`

### Requirement: A listed drive that is not available

An entry whose slug has no active drive the member may open SHALL show as a row with the slug, the status "Not available" and a remove button.

#### Scenario: The drive was archived

- **WHEN** a listed drive is archived
- **THEN** its row shows "Not available" and removing it lets the agent save again

### Requirement: The share dialog names the drive

When the agent has private drives (`disclosure.private_drives` is not empty) and no connected accounts, the share confirm SHALL say "Everyone in {{project}} will be able to see and run this agent, and open the files in its drive." Otherwise the text SHALL stay as today.

#### Scenario: Share a private agent with a private home drive

- **WHEN** the owner shares a private agent whose home drive is private
- **THEN** the confirm shows the sentence with "open the files in its drive"

#### Scenario: An agent with no private drive

- **WHEN** the agent lists no private drive
- **THEN** the confirm shows "Everyone in {{project}} will be able to see and run this agent."
