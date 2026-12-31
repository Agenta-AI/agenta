# Design

## Context

Both flows claim an event with one atomic write before they start the agent. The write lets a second task for the same event do nothing. The only exceptions are an automation delivery with the code `500`, which can be claimed again, and the new waiting state of a chat trigger.

## Decisions

### D1. Only a start that never left is repeated

`start_can_be_retried` accepts `WorkflowDetachedStartNeverSent` and no other error. A database that cannot answer before the start request becomes this error (`before_start_is_sent`). A service outside this deployment can answer `503` after it began to work, so its bare `404` or `503` is not repeated. A refusal by policy is final, because a later try gives the same answer. An answer of the agent service itself is a failed start. A lost connection, a timeout or a gateway error after the request was sent counts as "may have run".

An idempotency key on the agent service would also make a lost answer safe to repeat. The service has no store for it, so this change does not depend on one.

### D2. An error that leaves the dispatcher means that no outcome was recorded

The task then stores a new try. When the error came before the claim, the new try runs. When it came after, the new try loses the claim and does nothing. So the task does not need to know which step failed.

### D3. A lost answer gets the code `504`

The code `500` can be claimed again. A one-time schedule fires each minute until its event has a final delivery, so a lost answer with the code `500` could start the agent twice. A one-time schedule that starts a new session had this fault before this change.

### D4. The minute tick stays the only repeat of a one-time schedule

It already fires a failed one-time schedule again. A second source of tries would only add starts.

### D5. A chat message that waits keeps its place

Its trigger stays `started` with the code `retrying`. It counts as handled, so a newer message does not take it along as context, and the agent does not read it twice. When the first try failed before the trigger was written, a newer message can take it along. The new try checks this and stops.

The claim is per thread, and `!new` gives the chat a new thread. So a new try reads the triggers of its message in every thread, and stops when the message started, was taken along, or waited in an earlier conversation.

### D6. Commands and approval answers are never repeated

A late `!stop` can stop a newer turn, and a late "approve" can approve a newer card. A new try that finds a command or an answer does nothing, whichever step failed before.

## Risks / Trade-offs

- A worker that stops between the claim and the start leaves the run "Running" and the message without a reply. The same holds when the database fails after the claim. Both exist today.
- When the database is still down on the last try, the row stays at `retrying`, and the chat gets no message.
- When the chat connection is deleted or the conversation restarts during the wait, the message ends without a notice.
- When a typed "approve" fails before it is recorded, and someone answers the card by a click during the wait, the text reaches the agent as an ordinary message.
- A bare `404` or `503` from a service outside this deployment still counts as "never sent" in the older rules. The minute tick fires a one-time schedule again, a repeated provider event can start the run again, and the next chat message carries the failed one. This is the behavior from before this change.
- A failure during the work of the agent is not repeated.
- A chat can answer a newer message before one that waits.
- While workers of two releases run, an older worker can take a new try. It does not know the rules for a new try, so it can run a late command, or give the agent a message that a newer one already took along. It also stores no further try, and it does not know the waiting state of a chat trigger. The run or the message can then stay at `retrying`.

## Migration

None. Runs and messages that failed before the deploy are not tried again.
