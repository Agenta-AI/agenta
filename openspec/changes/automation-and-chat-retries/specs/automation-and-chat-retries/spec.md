## ADDED Requirements

### Requirement: A start that did not happen is tried again

The system SHALL try a run or a message again when the agent provably did not start, up to three more times: after 10 seconds, 1 minute and 5 minutes for an automation, and after 5, 15 and 40 seconds for a chat message.

#### Scenario: The agent service comes back

- **WHEN** the first start request cannot reach the agent service and the second one can
- **THEN** the agent starts once, and the event has one record

#### Scenario: The database fails before the run is recorded

- **WHEN** the database cannot be reached before the event is claimed
- **THEN** the event is tried again

#### Scenario: The last try fails

- **WHEN** no try reaches the agent service
- **THEN** the run history shows one failed run, or the chat gets one message that the run did not start

### Requirement: An agent that may have started is not started again

The system SHALL NOT start an agent for an event when an earlier start for it may have reached the agent service of this deployment. It SHALL NOT store a new try after a bare `404` or `503` from any other service.

#### Scenario: The answer is lost

- **WHEN** the start request was sent and its answer did not arrive
- **THEN** no new try is made, also when the event arrives again
- **AND** the run history says that the agent may have run

#### Scenario: Only the record fails

- **WHEN** the agent started and the record cannot be written
- **THEN** the agent is not started again

### Requirement: A new try follows the current settings

The system SHALL read the automation or the chat connection again for each try.

#### Scenario: The automation was paused or deleted during the wait

- **WHEN** the next try finds a paused or deleted automation
- **THEN** the agent does not start, and a run that waited shows as failed

### Requirement: A chat message reaches the agent once

The system SHALL give a chat message to the agent in one turn only.

#### Scenario: A newer message arrives during the wait

- **WHEN** a newer message starts a turn while an older one waits
- **THEN** the turn of the newer message does not contain the older one, and the older one gets its own turn
