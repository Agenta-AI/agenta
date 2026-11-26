## Why

We improve the builder agent (the catalog agent `__ag__builder`) from real conversations. The cycle is: load conversations from production, annotate them, turn the annotations into behaviors and evals in the test bench, improve the builder's instructions, and ship a pull request.

Today a person can only annotate a conversation after the fact, in a separate tool. The person who talks with the builder cannot say, on one answer, "this was good" or "this was bad, because ...". That person knows best whether the answer helped, and they know it at the moment they read it. When they close the chat, that judgment is lost.

The data side is ready. The change `annotation-model` (approved 16 November 2026) is built and merged in PR #8318 on 17 November 2026, with fixes in PR #8344, although its `tasks.md` has no ticks. An annotation can already say that it is about one turn of one session, and one query already returns all annotations of a session. What is missing is the control in the chat that writes such an annotation.

## What Changes

- Under each finished answer of the builder chat in `/m`, the action row gets two buttons: thumbs up ("Good answer") and thumbs down ("Bad answer"). A click saves the feedback at once. A small box then lets the person add an optional comment.
- The chat saves the feedback through the existing route `POST /simple/traces` as an annotation with `scope: turn`, the session id and the turn id, and no link. The platform finds the turn's span, copies the agent, and sets the author, as `annotation-model` already does.
- The evaluator is `chat-feedback`, with the outputs `rating` (`good` or `bad`) and `comment` (text, can be empty). The platform creates it in the project on the first feedback, as it does today for any new evaluator slug.
- One person gives one feedback per answer. A second click changes the same annotation through `PATCH /simple/traces/{trace_id}`. A click on the active thumb removes it through `DELETE /simple/traces/{trace_id}`.
- When the chat opens, it shows the person's own earlier feedback on each answer. Proposed: one small read route that returns the caller's own feedback on one session, checked by access to the session, because the role `member` cannot read annotations today (open question 3).
- The test bench reads all feedback of a session with one existing query on `POST /tracing/spans/query`. The spec gives the exact fields and the exact query.
- The agent is not told about the feedback in the same conversation (proposed, open question 5).

## Capabilities

### New Capabilities

- `chat-answer-feedback`: a person marks one answer of an agent in the `/m` chat as good or bad, with an optional comment. The feedback is stored as a turn annotation in the `annotation-model` schema and can be read back by the person and by the test bench.

### Modified Capabilities

None. The change uses the `annotation-model` schema as it is built.

## Impact

- Web: `web/packages/agenta-chat/src/components/TurnFooter.tsx` (two buttons and the comment box), `web/mobile/src/features/chat/TurnRow.tsx` (passes the session id, the turn id and the feedback state), one small state module for the feedback of the open session, the annotation API helpers in `web/packages/agenta-entities/src/annotation/api/api.ts`, and new text in the seven language files of `/m`. No new dependency: the icons (Phosphor `ThumbsUp`, `ThumbsDown`) and the popover and text area of `@agenta/ui` exist.
- API: if open question 3 is answered with Option 2, one read route under the sessions router. No new table, no migration, no change to the annotation schema.
- Test bench (`Agenta-AI/agenta_bench`, private): reads feedback with the query in the design. No change in this repo.
- Size: one pull request, about 10 files, about 600 lines with tests.
