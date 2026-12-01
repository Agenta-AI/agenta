## ADDED Requirements

### Requirement: The drive query returns each drive's access

`POST /mounts/query` SHALL set `access` on each returned drive to the drive's policy, `{visibility, owner_user_id}`, as `SharingService.mount_policy` resolves it. Other mount routes SHALL leave `access` out.

#### Scenario: A created drive is shared

- **WHEN** a member creates a drive with `POST /mounts/` and then queries drives
- **THEN** the drive has `access.visibility` `project` and no owner

#### Scenario: A private agent's home drive

- **WHEN** the owner of a private agent queries drives
- **THEN** the agent's own drive has `access.visibility` `private` and `access.owner_user_id` set to the owner

#### Scenario: Fetch by id leaves it out

- **WHEN** a member calls `GET /mounts/{id}`
- **THEN** the drive has no `access` field

### Requirement: The drive query returns the agents that use each drive

`POST /mounts/query` SHALL set `used_by` on each returned drive to a list of agent references `[{id}]`: the agents in the caller's agent read scope whose latest revision lists the drive's slug, or whose own drive it is when they state no `drives`. A drive no visible agent uses SHALL have an empty list.

#### Scenario: Two agents list one drive

- **WHEN** two shared agents list the drive `price-lists` and a member queries drives
- **THEN** `price-lists` has both agents in `used_by`

#### Scenario: A private agent of another member

- **WHEN** another member's private agent lists a shared drive
- **THEN** that agent is not in the caller's `used_by` for the drive

#### Scenario: An archived agent

- **WHEN** the only agent that listed a drive is archived
- **THEN** the drive's `used_by` is empty

### Requirement: The drive query leaves out session folders unless asked

`POST /mounts/query` without a `session_id` SHALL return only drives that belong to no session. With a `session_id` it SHALL keep today's answer.

#### Scenario: The project list

- **WHEN** a session has a working folder and a member queries drives with no filter
- **THEN** the working folder is not in the answer

#### Scenario: A session filter

- **WHEN** the query names that session's `session_id`
- **THEN** the working folder is in the answer

### Requirement: Create without a slug is a validation error

`POST /mounts/` SHALL answer 422 when the body has no `slug`, and create nothing.

#### Scenario: Missing slug

- **WHEN** a member posts `{"mount": {"name": "Notes"}}`
- **THEN** the answer is 422 and no drive exists

#### Scenario: Valid slug

- **WHEN** a member posts `{"mount": {"slug": "notes", "name": "Notes"}}`
- **THEN** the answer is 200 with the drive

### Requirement: The query keeps the existing access rule

`POST /mounts/query` SHALL keep dropping each drive the caller may not open before it fills `access` and `used_by`, and SHALL need no permission beyond `VIEW_MOUNTS`.

#### Scenario: Another member's private drive

- **WHEN** a member queries drives and another member owns a private drive
- **THEN** that drive is not in the answer
