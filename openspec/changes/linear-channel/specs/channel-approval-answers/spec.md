# Channel approval answers

## Purpose

Make sure that a typed answer in a chat approves only the tool call that the person meant. `channel-stop` covers an answer to an approval that is already closed.

## ADDED Requirements

### Requirement: Answers that name no approval
On every channel, a label or a number SHALL answer an approval only if the person wrote it later than the platform accepted the approval message, no other agent waits in the same place, and the message is no reply to another message. An answer that does not count SHALL be consumed and dropped, and the approval SHALL stay open. An answer with a choice token SHALL keep its exact match.

#### Scenario: Late answer
- **WHEN** a person wrote "Approve" before approval B was shown, and the event is processed after it
- **THEN** B SHALL stay open, nothing SHALL be posted, and the agent SHALL NOT get the text

#### Scenario: Two approvals in a row
- **WHEN** a person approves A, the turn continues and posts approval B
- **THEN** only an answer that the person wrote after B was shown SHALL answer B

#### Scenario: Reply to an old request
- **WHEN** a person replies to approval A with "approve" on a platform that names the quoted message, and B is open
- **THEN** B SHALL stay open

#### Scenario: Typed answer
- **WHEN** one approval is open and a person types "approve", "Deny" or "1" after it was shown
- **THEN** it SHALL count as the answer

#### Scenario: Other text
- **WHEN** an approval is open and a person types "yes, but only for this one"
- **THEN** the approval SHALL stay open, and the message SHALL wait in the queue

#### Scenario: No approval in the thread
- **WHEN** the thread holds no approval, and a person writes "Approve"
- **THEN** it SHALL be a normal message to the agent, and SHALL approve no tool call

### Requirement: Another agent in the same place
Another agent SHALL count as waiting when it has an open question in the same place, or when that changed since the person wrote. The same place is the same direct chat or the same thread, also through another connection of the project.

#### Scenario: Two agents in one thread
- **WHEN** two agents wait for an answer in one thread, and a person types "approve"
- **THEN** both approvals SHALL stay open, and a click on a button SHALL still answer its own approval

#### Scenario: Another agent stopped waiting
- **WHEN** two agents waited, a person typed "approve", and then one of the approvals was answered with a button
- **THEN** the typed text SHALL NOT answer the other approval, also not when the event is processed again

### Requirement: Time of an answer
The time of an answer SHALL be the earlier of the platform's time and the time when Agenta stored the event. The time of an approval SHALL be the time when the platform accepted its message. If a time is missing or both are equal, the answer SHALL NOT count.

#### Scenario: Late delivery
- **WHEN** a platform delivers an old "Approve" late, or again after a failure, and a newer approval is open by then
- **THEN** the newer approval SHALL stay open

### Requirement: Repeated answer event
When an event that was an answer is processed again, after a second delivery or a retry, it SHALL never answer a newer approval and SHALL never start a turn.

#### Scenario: Retry after a failure
- **WHEN** the answer for A was admitted, the task failed after it, and approval B is open at the retry
- **THEN** B SHALL stay open, and no turn SHALL start

#### Scenario: Failure before the admission
- **WHEN** the task failed before the answer for A was admitted, and A is still open
- **THEN** the retry SHALL answer A
