## ADDED Requirements

### Requirement: The builder stores its tool permissions like other agents
The builder's code configuration SHALL hold its tool permissions in one `agenta_tools` entry, and the system SHALL accept builder-only ops in that entry only for the builder.

#### Scenario: The builder's tools after the change
- **WHEN** the builder runs
- **THEN** it has the same tools with the same default permissions as before, read from one `agenta_tools` entry

#### Scenario: A normal agent names a builder-only op
- **WHEN** a commit of a normal agent puts `write_drive` in its `agenta_tools` entry
- **THEN** the commit is refused with `agenta_tool_not_allowed`

#### Scenario: A normal agent names a build-kit op
- **WHEN** a commit of a normal agent puts `discover_tools` or `search_skills` in its `agenta_tools` entry
- **THEN** the commit succeeds, because every playground agent already runs those ops

### Requirement: A project changes only allowed parts of the builder
A member with edit rights SHALL be able to change the builder's tool permissions and add or remove the project's own integrations, MCP servers, secrets and skills, and SHALL NOT be able to change the builder's code-owned items. Adding, changing or removing a secret SHALL also require the right to edit secrets.

#### Scenario: Change a tool permission
- **WHEN** a member sets the builder's `write_drive` to `allow`
- **THEN** the commit succeeds, and every member's builder writes to drives without a card

#### Scenario: Add an integration
- **WHEN** a member adds a gateway connection to the builder
- **THEN** the builder's next run has that integration's tools

#### Scenario: Change a secret without the right to edit secrets
- **WHEN** a member with edit rights but without the right to edit secrets adds, changes or removes a secret of the builder
- **THEN** the commit is refused

#### Scenario: Remove the project's own skill
- **WHEN** a member removes a skill the project added to the builder
- **THEN** the commit succeeds and the skill is gone

#### Scenario: Change a code-owned item
- **WHEN** a delta commit changes the builder's instructions, removes one of its own skills, or turns off one of its tools
- **THEN** the commit is refused: `static_field_not_editable` for the instructions, `static_item_not_editable` for a builder skill or tool

#### Scenario: A delta adds a tool entry the project does not own
- **WHEN** a delta commit adds a tool entry of another type than `gateway_connection` to the builder
- **THEN** the commit is refused with `static_item_not_editable`, `details.entry_type` names the type, and the next step says to add only `gateway_connection` entries

#### Scenario: A full-data commit carries code-owned parts
- **WHEN** a full-data commit, read before a release, carries older instructions or builder skill text, omits a builder skill, and changes one tool permission
- **THEN** the commit succeeds, the server ignores the code-owned parts, and it stores only the changed permission

#### Scenario: A full-data commit carries the old tool entries
- **WHEN** a full-data commit from a tab opened before this release carries the builder's old `type: platform` tool entries
- **THEN** the commit succeeds, and the server ignores every tool entry that is not `gateway_connection`

#### Scenario: An agent commits the builder
- **WHEN** an agent, the builder included, commits the builder
- **THEN** the commit is refused, as today

### Requirement: The project stores only its changes
The server SHALL store only the project's changed tool permissions and its own added items, and every read SHALL apply them on the current code version of the builder.

#### Scenario: A release adds a builder tool
- **WHEN** a project saved `write_drive: allow`, and a later release adds a new builder tool
- **THEN** the project's builder has the new tool with its code default and still has `write_drive: allow`

#### Scenario: A release removes a builder tool
- **WHEN** a project saved a permission for a tool that a later release removes
- **THEN** the stored value is ignored and the read succeeds

#### Scenario: A project item uses the reserved prefix
- **WHEN** a member adds a skill named `builder-notes` to the builder
- **THEN** the commit is refused with `static_item_name_reserved`, so a later builder item can never share a name with a project item

#### Scenario: A skill embed resolves to the reserved prefix
- **WHEN** a member adds a registry skill to the builder as an `@ag.embed` reference, and the referenced skill's name is `builder-notes`
- **THEN** the commit is refused with `static_item_name_reserved`: the key of an embed is the name of the skill it resolves to, because the run uses that name. An embed that does not resolve, or that names a workflow the committing member may not read, is stored as sent, so a refusal never shows content the member may not read

#### Scenario: A stored skill embed is renamed in the registry
- **WHEN** a project stored an embed of a skill named `notes`, the skill is later renamed `builder-notes` in the registry, and a member changes only the builder's model
- **THEN** the commit succeeds and keeps the embed: only an embed that is new in the commit (no stored embed references the same workflow id or slug) is checked

#### Scenario: A model change keeps the project's items
- **WHEN** a project added a skill, and a member later changes only the builder's model
- **THEN** the project's skill is still stored and used

### Requirement: The builder has a config pane in /m
The builder page SHALL open a "Configuration" pane for the builder that shows only Model, Integrations, MCP servers, Secrets, Skills, and Advanced with only its Agenta tools part, with the builder's own skills read-only.

#### Scenario: Open the builder configuration
- **WHEN** a member opens the builder's configuration
- **THEN** the pane shows those sections, and no Instructions, Drives, Subagents or Permissions sections, and no other Advanced parts

#### Scenario: A member without edit rights
- **WHEN** a member without edit rights opens the builder's configuration
- **THEN** every section is read-only
