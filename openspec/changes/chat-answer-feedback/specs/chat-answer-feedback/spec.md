## ADDED Requirements

### Requirement: A person can rate one answer in the chat

The `/m` chat SHALL show a thumbs up ("Good answer") and a thumbs down ("Bad answer") button in the action row of every finished answer of every agent chat, the builder chat included, and SHALL NOT show them while the answer streams.

#### Scenario: A finished builder answer

- **WHEN** the builder has finished its answer in turn 3 of a builder chat
- **THEN** the action row of that answer shows thumbs up and thumbs down after the existing buttons

#### Scenario: An answer that is still streaming

- **WHEN** the builder is still writing its answer
- **THEN** the action row shows no thumbs

#### Scenario: An answer that failed

- **WHEN** the run of turn 3 ended with an error message
- **THEN** the action row of that answer shows the thumbs

#### Scenario: A chat with another agent

- **WHEN** Omar chats with his project's support agent, which is not the builder, and the agent has finished its answer
- **THEN** the action row of that answer shows the thumbs, and a click saves a `chat-feedback` annotation on that turn, with the support agent in the `application` references (decided on 30 November 2026)

### Requirement: A click saves the feedback at once

The chat SHALL save the rating when the person clicks a thumb, before any comment, and SHALL then offer an optional comment box with "Send" and "Skip".

#### Scenario: Thumbs down with a comment

- **WHEN** Lea clicks thumbs down on turn 3 and then writes "I asked for one tool, not three." and clicks "Send"
- **THEN** one feedback is stored with `rating: bad` and that comment
- **AND** the thumbs down button stays filled

#### Scenario: Thumbs up without a comment

- **WHEN** Lea clicks thumbs up on turn 2 and clicks "Skip"
- **THEN** one feedback is stored with `rating: good` and `comment: ""`

#### Scenario: The save fails

- **WHEN** the save request fails
- **THEN** the thumb goes back to empty and the row shows "Could not save your feedback. Try again."
- **AND** no error code or technical text appears on the screen

### Requirement: One feedback per person per answer

The chat SHALL keep at most one feedback per person per turn: a click on the other thumb or a new comment SHALL change the existing feedback, and a click on the active thumb SHALL delete it.

#### Scenario: The person changes their mind

- **WHEN** Lea has a `bad` feedback with a comment on turn 3 and clicks thumbs up
- **THEN** the same feedback, with the same id, now has `rating: good` and keeps its comment

#### Scenario: The person removes the feedback

- **WHEN** Lea clicks the filled thumbs down on turn 3
- **THEN** the feedback is deleted and both thumbs are empty

#### Scenario: Two people in a shared chat

- **WHEN** Lea and Omar both rate turn 3 of a chat that Lea shared with Omar
- **THEN** two feedback records exist, one with each author

### Requirement: The feedback is a turn annotation

The chat SHALL save feedback through `POST /simple/traces` with `origin: human`, `kind: adhoc`, `channel: web`, the evaluator slug `chat-feedback`, `scope: turn`, the session id, the turn id, no link, and the outputs `rating` (`good` or `bad`) and `comment` (text, empty when none).

#### Scenario: The stored record

- **WHEN** Lea rates turn `9a8e...` of session `4f0c...` as bad with the comment "Too many tools."
- **THEN** the stored annotation has `session_id: 4f0c...`, `turn_id: 9a8e...`, `ag.annotation.scope: turn`, `ag.annotation.author: {type: person, user_id: <Lea>}`, `ag.data.outputs: {rating: bad, comment: "Too many tools."}` and the evaluator reference `chat-feedback`
- **AND** it links, with the role `subject`, to the span that the row of that turn names
- **AND** it has the `application` references of the builder agent and its revision

#### Scenario: The first feedback in a project

- **WHEN** the project has no evaluator with the slug `chat-feedback`
- **THEN** the platform creates it on the first feedback, as it does today for a new slug, and the feedback is stored

#### Scenario: The turn id after a reload

- **WHEN** Lea opens an old builder chat and rates the answer of turn 2
- **THEN** the chat sends the turn id that the user message of turn 2 carries, which is the id of the turn's first execution

#### Scenario: A turn with an approval resume

- **WHEN** the builder's turn 4 paused for an approval and resumed, and the live answer carries the second execution's id
- **THEN** the chat does not send that id as the turn id, and enables the thumbs after the turn's records reload

### Requirement: The person sees their own feedback again

When a chat opens, the chat SHALL show each answer's thumb filled as the person left it, for every role that can open the chat, including `member`.

#### Scenario: A member reloads the chat

- **WHEN** Lea, who has the role `member`, rated turn 3 as bad yesterday and opens the chat today
- **THEN** thumbs down on turn 3 is filled, and its tooltip shows her comment

#### Scenario: Another person's feedback

- **WHEN** Omar rated turn 3 of Lea's shared chat, and Lea opens the chat
- **THEN** Lea sees only her own thumbs, not Omar's

### Requirement: A read route for one's own feedback on a session

The API SHALL offer `POST /sessions/feedback/query` with the body `{session_id}`, which returns `{count, annotations}` with every `chat-feedback` annotation of scope `turn` on that session whose author is the caller, SHALL allow it to every caller who can view the session, and SHALL NOT require `VIEW_SPANS` (decided on 26 November 2026).

#### Scenario: The owner of the chat

- **WHEN** Lea, a `member`, calls the route for her own builder chat
- **THEN** the answer lists her chat feedback on that session, each in the same annotation shape that `POST /simple/traces/query` returns

#### Scenario: Another annotation by the same person

- **WHEN** Lea also scored turn 3 with the evaluator `quality-rating` in the trace drawer
- **THEN** the route does not return that annotation, so the chat never shows it as a thumb

#### Scenario: A person without access

- **WHEN** Omar calls the route for Lea's private chat that is not shared with him
- **THEN** the route answers `200` with `{count: 0, annotations: []}`, the same answer as for a session that does not exist, as the other session query routes do

### Requirement: Feedback visibility follows trace visibility

Feedback SHALL be readable through the existing annotation and span routes by the same roles that read traces today, every role except `member`, and SHALL NOT get a visibility rule of its own (decided on 26 November 2026).

#### Scenario: An admin reads a private chat's trace

- **WHEN** an admin opens the trace of turn 3 of Lea's private builder chat in the trace drawer
- **THEN** the admin sees Lea's feedback on that turn

### Requirement: The agent is not told about the feedback

The platform SHALL NOT add the feedback to the agent's conversation or context, and the builder SHALL NOT read it in the same conversation (decided on 26 November 2026).

#### Scenario: The next message after a thumbs down

- **WHEN** Lea rates turn 3 as bad and then sends "Try again with one tool"
- **THEN** the builder receives only "Try again with one tool" and the earlier turns, and no note about the rating

### Requirement: One query returns all feedback of a session

`POST /tracing/spans/query` with the conditions `session_id is <id>` and `attributes ag.annotation exists` SHALL return every annotation about that session, including chat feedback, and no span of the run itself, page by page through the existing `windowing` cursor.

#### Scenario: The test bench loads a conversation

- **WHEN** the test bench, with a credential that has `VIEW_SPANS`, runs the query for session `4f0c...`
- **THEN** it gets each feedback of that session as a span with `attributes.ag.data.outputs`, `attributes.ag.annotation`, `attributes.ag.references`, `turn_id`, `links` and `created_at`

#### Scenario: A deleted and an edited feedback

- **WHEN** Lea deleted her feedback on turn 2 and changed her feedback on turn 3 from bad to good
- **THEN** the query returns no record for turn 2 and one record for turn 3 with `rating: good`

#### Scenario: The traces of the chat are gone

- **WHEN** the paid edition's retention has deleted the traces of session `4f0c...`
- **THEN** the query still returns the feedback of that session
