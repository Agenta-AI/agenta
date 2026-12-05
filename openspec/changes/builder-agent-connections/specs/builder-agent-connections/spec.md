# Spec Delta

## Purpose

Lets a project give the Builder its own integrations, MCP servers and skills, beside the Builder's own items, without letting the project change, replace or shadow those items, and without giving the Builder an outside action that runs with no person's approval.

## ADDED Requirements

### Requirement: A project adds integrations, MCP servers and skills to the Builder

A project SHALL be able to commit these project items to its Builder:
- tool entries of type `gateway_connection` in `parameters.agent.tools`;
- MCP server entries in `parameters.agent.mcps`;
- skill entries that are `@ag.embed` references to a skill of the same project in `parameters.agent.skills`.

The Builder SHALL read its own items first, then the project items, in each of the three lists.

#### Scenario: Add an integration

- **WHEN** a member with `EDIT_WORKFLOWS` commits the Builder with a `gateway_connection` entry for the project's Gmail connection, with `ask` permissions
- **THEN** the commit succeeds, and the next retrieve of the Builder returns its own tools followed by that entry

#### Scenario: Add an MCP server

- **WHEN** a member commits the Builder with one valid MCP entry with `ask` permissions
- **THEN** the next retrieve returns that MCP server, and a new Builder session lists its tools

#### Scenario: Add a project skill

- **WHEN** a member commits the Builder with an `@ag.embed` reference to the project skill `timetable-rules`
- **THEN** the next retrieve returns the Builder's two own skills followed by that reference

### Requirement: The Builder's own items stay fixed

A commit SHALL NOT remove, replace, reorder or change the Builder's own items. A full-data commit that holds own items SHALL drop them, matched by item key, and keep only the project items. A full-data commit that leaves them out SHALL NOT remove them. A delta that targets an extendable list SHALL be refused with `static_field_not_editable`; project items are added by a full-data commit only. A stored project item sent back unchanged SHALL be kept without a new check.

#### Scenario: Full-data commit of what the client read

- **WHEN** a client reads the Builder, adds one MCP server, and commits the whole data it read
- **THEN** the commit stores only the project items, `llm` and `harness.kind` keep their values, and the Builder still has all its own items

#### Scenario: Full-data commit with a stale copy of an own item

- **WHEN** a client commits data in which an own tool has other fields than the current code version
- **THEN** that item is dropped, the commit succeeds, and the Builder runs the code version of that tool

#### Scenario: A delta that targets an extendable list is refused

- **WHEN** a delta commit sets the `permission` of the Builder's `create_agent` tool to `allow`
- **THEN** the commit is refused with `static_field_not_editable`, and the Builder is unchanged

#### Scenario: A stored skill archived since does not block a commit

- **WHEN** a skill the Builder references is archived, and a member then changes the Builder's model
- **THEN** the commit succeeds and keeps the skill reference

### Requirement: A commit refuses items that a project may not add

A commit SHALL be refused with the agent-actionable error code `static_item_not_allowed`, naming the field, the item and the reason, and SHALL store nothing, when it holds:
- a skill `@ag.embed` reference that does not resolve to a skill of this project, or whose name equals an own skill's name;
- an entry that does not parse as its SDK model;
- two `gateway_connection` entries for one integration, or two MCP entries with one name;
- a permission other than `ask` or `deny` in a project item.

An item that is not of a kind a project may add (a tool that is not `gateway_connection`, a skill that is not an `@ag.embed` reference) SHALL be dropped without an error. A tab opened before a deploy still sends own items the code no longer has.

#### Scenario: A platform op is dropped

- **WHEN** a commit adds `{"type": "platform", "op": "create_schedule", "permission": "allow"}` to the Builder's tools
- **THEN** the op is not stored, and the Builder is unchanged

#### Scenario: A skill that shadows an own skill is refused

- **WHEN** a commit adds a reference to a project skill named `manage-project-agents`
- **THEN** the commit is refused with reason `own_skill_name`

#### Scenario: An integration that runs without approval is refused

- **WHEN** a commit adds a `gateway_connection` entry with `policy.permissions.default: "allow"`
- **THEN** the commit is refused with reason `permission_not_allowed`

### Requirement: A project removes its own items

A commit that leaves out a project item added earlier SHALL remove that item from the Builder. A commit that changes nothing SHALL store nothing.

#### Scenario: Remove an integration

- **WHEN** the Builder has one project `gateway_connection` entry and a member commits the tools list without it
- **THEN** the next retrieve returns only the Builder's own tools

#### Scenario: Commit with no project items before any commit

- **WHEN** a project that has never committed the Builder commits data with empty project lists
- **THEN** the result is `no_change`, and no revision is created

### Requirement: The Builder's Settings tab manages the three lists

The Settings tab of the Builder's right pane SHALL show the Integrations, MCP servers and Skills sections below Model providers, with the same rows, add views, item views and states as the session playground's configuration pane. The sections SHALL list only project items. A change SHALL save by itself, as in the session playground. The tab SHALL say that a change applies to everyone in the project. A member without `EDIT_WORKFLOWS` SHALL see the sections read-only.

#### Scenario: Open Settings on a Builder with no project items

- **WHEN** a member opens the Settings tab in a project whose Builder has no project items
- **THEN** the tab shows Model providers, then the three sections in their empty state with their add actions, and none of the Builder's own tools or skills

#### Scenario: Add an integration from Settings

- **WHEN** a member adds the Gmail integration from the Integrations section
- **THEN** the change saves by itself as a new Builder revision, and a new Builder chat has the Gmail tools

#### Scenario: Read-only member

- **WHEN** a member without `EDIT_WORKFLOWS` opens the Settings tab
- **THEN** the sections show the project items with no add or remove actions
