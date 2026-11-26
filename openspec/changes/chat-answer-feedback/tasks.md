## 0. Before you start

- [ ] 0.1 Read the answers to the three open questions in `design.md` (D7, D8, D9) and update the spec where an answer differs from the recommendation.
- [ ] 0.2 In a separate small commit, tick sections 1 to 3 of `openspec/changes/annotation-model/tasks.md`, which are built (PR #8318, PR #8344).

## 1. API: read route for one's own feedback (only if question 3 is answered with Option 2)

- [ ] 1.1 Add `POST /sessions/{session_id}/feedback/query` to the sessions router. Check access with the existing session view check (`api/oss/src/apis/fastapi/sharing/utils.py:167-179`), not with `VIEW_SPANS`.
- [ ] 1.2 In the service, query spans with `session_id is <id>`, `ag.annotation exists` and `ag.annotation.author.user_id is <caller>`. Return a list of `{trace_id, turn_id, rating, comment, created_at}` read from `ag.data.outputs` and `ag.turn.id`.
- [ ] 1.3 Tests: the owner of a private chat with the role `member` gets their feedback; another member without access gets the same answer as other session routes; feedback of another author is not returned.
- [ ] 1.4 Regenerate the TypeScript client if the web app uses the generated client for sessions routes; else add a typed helper next to the annotation helpers.
- [ ] 1.5 Run `ruff format` and `ruff check --fix` in `api`.

## 2. Web: the control (can run in parallel with section 1)

- [ ] 2.1 In `web/packages/agenta-entities/src/annotation/api/api.ts`, add helpers to create, edit and delete chat feedback through `/simple/traces` with the request of design D4, and to read the session's own feedback (route of 1.1, or the span query when question 3 is answered with Option 1).
- [ ] 2.2 Add one state module in `@agenta/chat` that holds the feedback of the open session by turn id (a Jotai atom family keyed by session id), loaded once when the chat opens and updated on each click. Keep it outside the render path of the transcript, so the chat does not render again on each change.
- [ ] 2.3 In `web/mobile/src/features/chat/TurnRow.tsx`, compute the turn id of each answer: the `metadata.turnId` of the turn's user message; during a live run, the answer's `metadata.turnId` only when the turn had no approval resume. Check both cases in a running app, including a builder turn with an approval.
- [ ] 2.4 In `web/packages/agenta-chat/src/components/TurnFooter.tsx`, add the thumbs (`ThumbsUp`, `ThumbsDown` from Phosphor) and the comment box (`Popover` and `AutosizeTextarea` from `@agenta/ui/ui`), shown when the parent passes a feedback handler. Behavior as in design D5 and D6.
- [ ] 2.5 Pass the handler from `TurnRow` only when `useIsBuilderChat()` is true (decided: builder chats only).
- [ ] 2.6 Add the new text ("Good answer", "Bad answer", "Want to say why? (optional)", "Send", "Skip", "Could not save your feedback. Try again.") to `web/packages/agenta-i18n/locales/en` and the six other languages.
- [ ] 2.7 Run `pnpm lint-fix` in `web`.

## 3. Tests

- [ ] 3.1 Unit tests for the turn id rule of 2.3: a reloaded turn, a live fresh turn, a live turn after an approval resume.
- [ ] 3.2 Unit tests for the state module: create, change rating, add comment, delete, failed save goes back to the old state.
- [ ] 3.3 API acceptance test: a `scope: turn` feedback written with the request of design D4 on a real agent turn is found by the query of design D10, with every field of the table in D4.
- [ ] 3.4 Live QA in `/m` on a local deployment, as a real user with the role `member` and with the role `admin`: rate, comment, change, remove, reload, and a builder turn with an approval. Record an MP4.
- [ ] 3.5 Check that the `/m` bundle size and the dev compile time do not grow beyond the new component code.

## 4. Docs

- [ ] 4.1 Add a short section to the annotation docs: chat feedback, its fields (design D4) and the query for one session (design D10).
