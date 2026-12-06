# Spec Delta

## ADDED Requirements

### Requirement: A project attaches volumes to the builder

A project SHALL be able to add drives to `parameters.agent.drives` of the builder. The builder SHALL read its own drive first, then the project's drives. A project drive slug SHALL NOT start with `__ag__`. A project drive SHALL exist, SHALL be visible to the whole project, and the builder SHALL have at most 8 drives.

#### Scenario: Attach a shared volume

- **WHEN** a member with `EDIT_WORKFLOWS` commits the builder with the shared drive `team-notes`
- **THEN** the commit succeeds, and the next read returns the builder's own drive followed by `team-notes`

#### Scenario: Attach a private volume

- **WHEN** a member commits the builder with a private drive
- **THEN** the commit is refused with `drive_not_shared` and nothing is stored

#### Scenario: Remove the builder's own drive

- **WHEN** a delta removes `__ag__builder__learning`
- **THEN** the commit is refused with `static_item_not_editable`

### Requirement: Project integrations and MCP servers on the builder ask or deny

A new or changed project integration or MCP server on the builder SHALL set every permission to `ask` or `deny`. An unset permission SHALL be refused. A stored item sent back unchanged SHALL NOT be checked again.

#### Scenario: An integration that allows

- **WHEN** a member commits the builder with a `gateway_connection` entry whose default permission is `allow`
- **THEN** the commit is refused with `static_item_not_allowed` and `details.reason` `permission_not_allowed`

### Requirement: A project item appears once and a skill embed names a skill

A commit SHALL be refused with `static_item_not_allowed` when a project item repeats another item of its list (`duplicate`), or when a new skill embed resolves to no skill name (`not_a_skill`). An embed that does not resolve for the caller SHALL be stored as sent.

#### Scenario: The same skill twice

- **WHEN** a member commits two embeds of the same skill
- **THEN** the commit is refused with `details.reason` `duplicate`
