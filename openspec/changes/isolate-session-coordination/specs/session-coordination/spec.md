## ADDED Requirements

### Requirement: Turn ownership
The API SHALL preserve the current turn and watcher when processing competing or stale requests.

#### Scenario: Concurrent starts
- **WHEN** two turns start on one idle session
- **THEN** only one owns the turn and the other observes contention

#### Scenario: Replacement watcher
- **WHEN** a previous watcher disconnects after replacement
- **THEN** the replacement remains attached

#### Scenario: Recovery and delayed stop
- **WHEN** the runner of a turn disappears, a retry claims the session and a stop for the old turn arrives
- **THEN** the retry keeps ownership

#### Scenario: Approval resume
- **WHEN** a paused interaction receives an approved response
- **THEN** only its eligible continuation resumes

### Requirement: Durable replay
The API SHALL replay committed records by sequence independently of watch delivery.

#### Scenario: Reconnect
- **WHEN** notifications are missed or duplicated
- **THEN** a reconnect after a committed cursor returns each later visible event once
