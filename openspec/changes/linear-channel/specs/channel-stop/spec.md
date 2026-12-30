# Channel stop

## Purpose

Make the stop command work for the first channel that offers it, and tell the person that the run stopped. A turn can hold several runs, because it continues with a new run after an approval. In this spec, the start and the text of a turn are those of its current run.

## ADDED Requirements

### Requirement: Stop reaches a waiting turn
When the last turn of the session waits for an approval or another answer, the stop command SHALL cancel that turn and its open questions. In every other case it SHALL cancel the running turn.

#### Scenario: Stop during an approval
- **WHEN** a person stops the agent while it waits for an approval
- **THEN** the waiting turn SHALL be cancelled, and a later "Approve" SHALL NOT run the tool

#### Scenario: Stop an approval that waited for an hour
- **WHEN** a person stops the agent after the approval was open for an hour
- **THEN** the approval SHALL be cancelled, and the next message SHALL start a turn, in the channel and in Agenta

#### Scenario: Approval answered just before the stop
- **WHEN** the approval was answered in Agenta and the turn runs again
- **THEN** the command SHALL cancel the running turn

### Requirement: Closed approvals
After a stop that worked, and when an answer arrives for an approval that is already closed, the thread SHALL forget that approval. The answer SHALL be dropped without a retry.

#### Scenario: Answer to a closed approval
- **WHEN** a person selects Approve after someone answered the same approval in Agenta
- **THEN** nothing SHALL run a second time, and the next message in the conversation SHALL reach the agent as normal text

### Requirement: One stop per event
A stop SHALL reach only a turn that started before the stop event was stored, and SHALL forget only an approval that was posted before it. The stored time is the same for a retry and a repeated delivery. The dispatcher SHALL mark a stop event as consumed after the cancel.

#### Scenario: Repeated delivery
- **WHEN** the platform sends the same stop event again after an hour, while a new turn runs
- **THEN** the new turn SHALL continue

#### Scenario: Next message
- **WHEN** a person writes a new message after a stop
- **THEN** the agent SHALL NOT receive the text of the stop command

### Requirement: Platform that shows the stop itself
On a channel that declares `rendering.controls.stop_shown: true`, the stop command SHALL NOT post "Stopping the current run." It SHALL post "Stopped." when it cancelled no running turn. The field SHALL be false by default.

#### Scenario: Channel without the field
- **WHEN** a person stops a run on a channel that offers the command and does not declare the field
- **THEN** the channel SHALL show "Stopping the current run."

### Requirement: Text after a stop
When a running turn is cancelled before it wrote any text, the outbox SHALL post "Stopped." on every channel and SHALL NOT post the failure message.

#### Scenario: Stop from Agenta
- **WHEN** a person stops a Slack turn from Agenta before it wrote text
- **THEN** the "Thinking…" message SHALL become "Stopped."

#### Scenario: Partial answer
- **WHEN** a turn is cancelled after it wrote text
- **THEN** the outbox SHALL post that text, as before
