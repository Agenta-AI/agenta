## ADDED Requirements

### Requirement: Initial owner
A trusted installation SHALL create a single owner, organization, default project, owner memberships and personal key atomically.

#### Scenario: Independent identity
- **WHEN** setup creates a user
- **THEN** the profile returns `local:<user UUID>` for both uid and email, which cannot match a remote email login

#### Scenario: Concurrent setup
- **WHEN** two callers initialize the same empty database
- **THEN** only one obtains a key and the other fails without modifying access

#### Scenario: Failed setup
- **WHEN** key creation fails before commit
- **THEN** no owner or project remains

### Requirement: Independent authentication
Agenta SHALL apply the existing project permissions and run authority to an authenticated owner independently of remote sessions.

#### Scenario: Return
- **WHEN** the owner presents the same key after restart
- **THEN** the API identifies the same human sender and project

#### Scenario: No local credential
- **WHEN** a caller on the same machine presents no valid credential
- **THEN** the API refuses the protected request

#### Scenario: Company session ends
- **WHEN** company sign-in expires or company access is revoked
- **THEN** the company API refuses new turns and the local project remains accessible
