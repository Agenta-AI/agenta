# Channel approval answers

## Purpose

Keep a typed answer in a chat from approving a tool call that the person did not see or that was not the only one they could mean. `design.md` (D16) names the accepted limit of typed answers. `channel-stop` covers an answer to an approval that is already closed.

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

#### Scenario: Thread in a Slack direct chat
- **WHEN** approval B is open in a Slack direct chat, and a person writes "approve" in a thread under another message
- **THEN** B SHALL stay open, because a message in the thread is a reply to the message that the thread hangs under

#### Scenario: Thread under the open approval
- **WHEN** a person writes "approve" in a thread under the open approval in a Slack direct chat, after it was shown
- **THEN** it SHALL count as the answer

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

### Requirement: Buttons name their approval
A click SHALL answer only the approval that its button names, also when `!new` closed the conversation that asked. The person SHALL see the result in the chat. The people list and the place rules of the agent that asked SHALL apply.

#### Scenario: Click after a new conversation
- **WHEN** approval A is open, a person sends `!new`, and then selects Approve on A
- **THEN** A SHALL be approved, its run SHALL continue and answer in the chat, and an open approval of the new conversation SHALL stay open

#### Scenario: Request that came after the new conversation started
- **WHEN** the run of a closed conversation shows approval B, and a person selects Approve on B
- **THEN** B SHALL be approved

#### Scenario: Second click
- **WHEN** a person selects a button of an approval that was already answered
- **THEN** nothing SHALL happen

### Requirement: Later approval in the same place
On every channel, a label or a number SHALL answer nothing when another conversation in the same place showed an approval after the open one, and Agenta still stores that later approval.

#### Scenario: Later approval answered in Agenta
- **WHEN** agent X waits, agent Y showed its approval later in the same thread, Y's approval was answered in Agenta, and a person then types "approve"
- **THEN** the approval of X SHALL stay open, and a click on its button SHALL still answer it

#### Scenario: Later approval of a closed conversation
- **WHEN** approval A is open, and the run of a conversation that was closed with `!new` shows approval B after it
- **THEN** a typed "approve" SHALL answer neither, and A SHALL stay open

#### Scenario: Later approval with an unclear send
- **WHEN** the platform gave no clear answer to the send of approval B in the closed conversation, and approval A was shown before it
- **THEN** a typed "approve" SHALL NOT answer A, because B can be in the chat

#### Scenario: Later approval answered in the chat
- **WHEN** Y's later approval was answered in the chat, and a person types "approve" after that
- **THEN** the text SHALL answer the approval of X, if the other rules allow it

#### Scenario: Earlier approval of a closed conversation
- **WHEN** a person closed a conversation with `!new` while it had an open approval, and the new conversation shows approval B later
- **THEN** a typed "approve" SHALL answer B, if the other rules allow it

### Requirement: Time of an answer
The time of an answer SHALL be the earlier of the platform's time and the time when Agenta stored the event. The time of an approval SHALL be the time when the platform accepted its message. If a time is missing or both are equal, the answer SHALL NOT count.

#### Scenario: Late delivery
- **WHEN** a platform delivers an old "Approve" late, gives the time when the person wrote it, and a newer approval is open by then
- **THEN** the newer approval SHALL stay open

#### Scenario: Platform without a time
- **WHEN** a platform gives no readable time for a message
- **THEN** Agenta SHALL use the time when it stored the message

### Requirement: Repeated answer event
When an event that was an answer is processed again, after a second delivery or a retry, it SHALL never answer a newer approval and SHALL never start a turn.

#### Scenario: Retry after a failure
- **WHEN** the answer for A was admitted, the task failed after it, and approval B is open at the retry
- **THEN** B SHALL stay open, and no turn SHALL start

#### Scenario: Failure before the admission
- **WHEN** the task failed before the answer for A was admitted, and A is still open
- **THEN** the retry SHALL answer A
