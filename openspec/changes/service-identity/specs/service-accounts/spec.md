# Service accounts delta

## Purpose

Give a team keys that belong to a named, non-human member of one project with its own role.

## ADDED Requirements

### Requirement: Service account principal
`PrincipalKind` SHALL include `service_account`. A service account SHALL belong to exactly one project and hold one role. The resolver SHALL treat it as a member of that project only, with its stored role and no shortcut. A deleted service account SHALL have no access.

#### Scenario: Own role
- **WHEN** a service account with role `viewer` calls an edit route in its project
- **THEN** the request SHALL be refused with 403

#### Scenario: Other project
- **WHEN** a service account calls a route in another project of its organization
- **THEN** the request SHALL be refused

#### Scenario: Not a person
- **WHEN** an admin opens the members list or the plan's seat count
- **THEN** service accounts SHALL NOT appear in either

### Requirement: Service keys act as their account
A request authenticated with a service key SHALL have the principal `(service_account, id)`, no sender, origin `api` and the key id as `origin_id`. `request.state.user_id` SHALL hold the service account id. What it creates SHALL have no owner and SHALL be visible to the project.

#### Scenario: Creator leaves
- **WHEN** a service key created by Alice is used after Alice left the organization
- **THEN** the request SHALL succeed with the service account's role

#### Scenario: Agent created with a service key
- **WHEN** a service key creates an agent and asks for `private`
- **THEN** the agent SHALL have no owner and SHALL be visible to the project

#### Scenario: Key rotation keeps work
- **WHEN** a schedule was created with service key K1 of account S, and K1 is deleted after K2 is made
- **THEN** the schedule SHALL keep running as S

### Requirement: Service account management
Only a person holding `VIEW_SERVICE_ACCOUNTS` in the project SHALL list or read service accounts and their keys. Only a person holding `EDIT_SERVICE_ACCOUNTS` in the project SHALL create, rename, change the role of, or delete service accounts, and create or delete their keys. Every default role SHALL hold `VIEW_SERVICE_ACCOUNTS`, and the default owner and admin roles SHALL hold `EDIT_SERVICE_ACCOUNTS`. A service-account principal SHALL be refused on these routes.

#### Scenario: Developer cannot manage
- **WHEN** a developer calls `POST /service-accounts/`
- **THEN** the request SHALL be refused with 403

#### Scenario: Viewer reads the list
- **WHEN** a viewer calls `POST /service-accounts/query`
- **THEN** the response SHALL list the project's service accounts with their names, roles and key counts, `GET /service-accounts/{service_account_id}/keys/` SHALL list key prefixes, and neither response SHALL contain a key secret

#### Scenario: Service key cannot manage
- **WHEN** a service key of an account with role `admin` calls `POST /service-accounts/{service_account_id}/keys/`
- **THEN** the request SHALL be refused with 403

### Requirement: Service account roles
A service account's role SHALL be one of the roles the plan offers for a member invite when it is created or changed. It SHALL NOT be `owner`. A converted account keeps its creator's project role (see "Role of a converted service account") even when the plan does not offer it for an invite. A role change SHALL apply at the account's next request.

#### Scenario: Owner role refused
- **WHEN** an admin creates a service account with role `owner`
- **THEN** the request SHALL be refused with 400

#### Scenario: Role lowered
- **WHEN** an admin changes a service account from `editor` to `viewer`
- **THEN** the account's next edit request SHALL be refused with 403

### Requirement: Deleting a service account deletes its keys
Deleting a service account SHALL delete its keys in the same transaction. Work that stores the account as its principal SHALL be refused at its next check.

#### Scenario: Delete revokes keys
- **WHEN** an admin deletes a service account that has two keys
- **THEN** both keys SHALL be refused on their next use

#### Scenario: Schedule of a deleted account
- **WHEN** a schedule stores a service account that was deleted
- **THEN** the schedule SHALL pause at its next run

### Requirement: One-time conversion of existing keys
The migration SHALL create one service account per (project, creator) that has a key, and SHALL attach every key of that pair to it, hidden keys included. It SHALL delete keys whose creator has no role in the key's project, and SHALL log the report before it deletes any key. It SHALL NOT create a personal key.

#### Scenario: Creator without access
- **WHEN** a key's creator is no longer a member of the key's project at migration time
- **THEN** the key SHALL be deleted and listed in the migration report

#### Scenario: Old key no longer in the personal list
- **WHEN** the creator of a converted key opens the personal keys tab
- **THEN** the key SHALL NOT be listed there

### Requirement: Role of a converted service account
A converted service account SHALL get its creator's project role at migration time, with `admin` for `owner`. Both editions SHALL read that role with today's membership rule: an organization membership and a project membership are both needed, and the project role counts.

#### Scenario: CI key after migration
- **WHEN** a key that an editor created before the migration is used afterwards
- **THEN** the request SHALL succeed with editor capabilities as the new service account

#### Scenario: Organization admin with a lower project role
- **WHEN** an organization admin who is `editor` in project P created a key in P before the migration
- **THEN** the key's service account SHALL have the role `editor`

### Requirement: Service accounts may set up channels
A service key SHALL set up channel connections, bindings and grants under the same permission checks as anyone (owner decision, 2026-12-02). A binding a service account created SHALL answer an unlinked sender with the account's stored role, and SHALL refuse an unlinked sender after the account is deleted, as for a removed member. A linked sender SHALL keep their own role.

#### Scenario: Service key creates a binding
- **WHEN** a service key of an account with an editor-level role calls `POST /channels/agents/`
- **THEN** the binding SHALL be created, with the account as its creator

#### Scenario: Unlinked sender on a binding of a viewer account
- **WHEN** an unlinked sender writes to a binding that a service account with role `viewer` created, and the turn needs an edit permission
- **THEN** the turn SHALL be refused, and with role `editor` it SHALL be allowed

#### Scenario: Deleted account
- **WHEN** the service account that created a binding is deleted and an unlinked sender writes
- **THEN** the turn SHALL be refused

#### Scenario: Linked sender
- **WHEN** a linked sender writes to a binding a service account created
- **THEN** the turn SHALL use the sender's own role

### Requirement: Old pods refuse new service keys
A service key SHALL store its service account id as `created_by_id`, so a pod of the previous release, which ignores `service_account_id`, finds no user for it and refuses it.

#### Scenario: New service key on an old pod
- **WHEN** a service key made on a new pod is used on a pod of the previous release during the rollout
- **THEN** the request SHALL be refused, and SHALL NOT act as the person who made the key
