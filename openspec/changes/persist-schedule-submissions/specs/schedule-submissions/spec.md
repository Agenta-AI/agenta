## ADDED Requirements

### Requirement: Durable acceptance
The service SHALL persist a schedule submission before enqueue for each matching recurring schedule.

#### Scenario: Queue outage
- **WHEN** enqueue fails and the API restarts
- **THEN** a later refresh enqueues the schedule submission with its original identity

#### Scenario: Lost acknowledgment
- **WHEN** the API crashes after enqueue and before removing the schedule submission
- **THEN** a duplicate message uses the same claim and never repeats an uncertain start

#### Scenario: Permission change
- **WHEN** authority is revoked after acceptance
- **THEN** delivery refuses the schedule without starting a turn
