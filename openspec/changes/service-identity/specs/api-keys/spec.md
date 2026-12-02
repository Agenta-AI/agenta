# API keys delta

## Purpose

Say what a personal key is, how a key's kind is chosen, and how stored key references resolve.

## ADDED Requirements

### Requirement: A personal key acts as its user
A request authenticated with a personal key SHALL have the principal `(human, user_id)` of the key's creator, the user as sender, `credential_kind = api_key`, origin `api` and the key id as `origin_id`. It SHALL act within the user's current membership and role in the key's project only.

#### Scenario: Role follows the user
- **WHEN** Alice is an editor in project P and her personal key for P calls an edit route in P
- **THEN** the request SHALL succeed, and SHALL be refused with 403 after Alice's role in P becomes `viewer`

#### Scenario: Removed user
- **WHEN** Alice's personal key is used after Alice was removed from the key's project
- **THEN** the request SHALL be refused

#### Scenario: Other project
- **WHEN** Alice's personal key for project P calls a route in project Q where Alice is also a member
- **THEN** the request SHALL be refused

### Requirement: A personal key reads the user's private items
Read scopes and access decisions SHALL treat a personal-key request as its user: it SHALL see the user's private agents and sessions and the sessions granted to the user, as a browser session of the user does.

#### Scenario: Private agent in a list
- **WHEN** Alice owns a private agent in P and lists agents with her personal key for P
- **THEN** the list SHALL include the private agent

#### Scenario: Someone else's private chat
- **WHEN** Alice's personal key reads Bob's private session that is not shared with Alice
- **THEN** the request SHALL be answered as for a session that does not exist

### Requirement: A personal key owns what it creates
An agent or session created by a personal-key request, or by a run that it starts, SHALL be owned by the key's user, under the same rule as a browser request (CONTRACT.md section 7). The request MAY name the visibility (`private` or `project`) through the same field the browser uses. When it names none, the item SHALL be private.

#### Scenario: Agent created with a personal key
- **WHEN** Alice creates an agent with her personal key and names no visibility
- **THEN** Alice SHALL own the agent, it SHALL be private, and other members SHALL NOT see it

#### Scenario: Personal key names project visibility
- **WHEN** Alice creates an agent with her personal key and names the visibility `project`
- **THEN** Alice SHALL own the agent and every project member SHALL see it

#### Scenario: Schedule created with a personal key
- **WHEN** Alice creates a schedule with her personal key and the schedule later starts a session
- **THEN** the schedule SHALL store `(human, Alice)` and Alice SHALL own the session

### Requirement: Organization actions need a person
An organization action (members, invites, settings, transfer, delete, domains, SSO, billing, organization credentials, licenses) SHALL accept a browser session of a human or a personal key, with the user's own organization role (owner decision, 2026-12-02). It SHALL refuse a service key, a legacy key and every run credential.

#### Scenario: Owner's personal key changes a member role
- **WHEN** the organization owner's personal key calls the member role route or the invite route
- **THEN** the request SHALL succeed as it does for the owner signed in

#### Scenario: Admin's personal key on organization credentials
- **WHEN** an organization admin's personal key calls an organization credential route
- **THEN** the request SHALL succeed as for the admin signed in

#### Scenario: Service key or exchanged credential on organization credentials
- **WHEN** an admin service key, or a run credential exchanged from a personal key, calls an organization credential route
- **THEN** the request SHALL be refused with 403

#### Scenario: Service key changes a member role
- **WHEN** a service key of an account with role `admin` in the organization's default project calls the member role route
- **THEN** the request SHALL be refused with 403

#### Scenario: Key exchanged for a run credential
- **WHEN** a service key, a personal key or a legacy key is exchanged for a run credential, and that credential calls the member role route or the invite route
- **THEN** the request SHALL be refused with 403

#### Scenario: Service or legacy key invites a person
- **WHEN** an admin service key or the owner's legacy key calls the invite or resend route
- **THEN** the request SHALL be refused with 403

### Requirement: Key kind is chosen by route
The `/keys/` routes SHALL create, list and delete personal keys of the calling person only, and SHALL refuse a service-account principal with 403. A service key SHALL be created only through the service-account key routes. Deleting a personal key SHALL NOT stop work that already stores the user as its principal.

#### Scenario: Personal list excludes service keys
- **WHEN** Alice created a key before the migration and it became a service key
- **THEN** `GET /keys/` SHALL NOT list it and `DELETE /keys/{key_prefix}` SHALL answer 404 for it

#### Scenario: Service key cannot make a personal key
- **WHEN** a service key calls `POST /keys/`
- **THEN** the request SHALL be refused with 403

#### Scenario: Deleted personal key and its schedule
- **WHEN** Alice deletes the personal key that created a schedule
- **THEN** the key SHALL be refused at its next use and the schedule SHALL keep running as Alice

### Requirement: Stored key references resolve through the key
A stored principal `(api_key, K)` SHALL resolve through key K at every decision: with K a service key, it SHALL act as K's service account; with K a personal key, it SHALL act as K's creator with no private reads. It SHALL be inactive when K no longer exists. New writes SHALL NOT store `api_key` as a principal.

#### Scenario: Schedule from before the migration
- **WHEN** a schedule stores `(api_key, K)` and K became a service key of an account with role `editor`
- **THEN** the schedule SHALL run with the `editor` role

#### Scenario: Old key deleted
- **WHEN** key K is deleted and a schedule stores `(api_key, K)`
- **THEN** the schedule SHALL pause at its next run

### Requirement: Who may create a personal key
Creating, listing and deleting one's own personal keys SHALL need `EDIT_API_KEYS` (create, delete) and `VIEW_API_KEYS` (list). Every default role SHALL hold both. A custom role MAY leave them out.

#### Scenario: Viewer creates a personal key
- **WHEN** a member with the default viewer role creates a personal key
- **THEN** the key SHALL be created, and it SHALL act with the viewer role

#### Scenario: Custom role without the permission
- **WHEN** a member whose custom role lacks `EDIT_API_KEYS` tries to create a personal key
- **THEN** the request SHALL be refused with 403

### Requirement: Only new code makes personal keys
A key SHALL be personal only when this release's code marked it personal at creation. Any other key with no service account (a legacy key) SHALL act as its creator, as before: principal `(api_key, K)`, no private reads, no ownership. A rerun of the conversion SHALL leave personal keys unchanged.

#### Scenario: Key made by an old pod during the deploy
- **WHEN** an old pod creates a key after the conversion ran, and the key is used on a new pod
- **THEN** the request SHALL act as the key's creator with no private reads, and the agent it creates SHALL have no owner

#### Scenario: Conversion run again, account exists
- **WHEN** the conversion runs again after a legacy key was created, its creator has a role in the project, and its (project, creator) already has a service account
- **THEN** the key SHALL move to that account, and no second account SHALL be created

#### Scenario: Conversion run again, no account yet
- **WHEN** the conversion runs again, the legacy key is the first key of its (project, creator), and its creator has a role in the project
- **THEN** a service account SHALL be created for the pair and the key SHALL move to it

#### Scenario: Conversion run again, account deleted or creator without access
- **WHEN** the conversion runs again and an admin deleted the pair's account, or the creator has no role in the project
- **THEN** the key SHALL be deleted and listed in the report
