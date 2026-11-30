## Context

All facts below were read at `origin/main`, commit `40465015bb` (25 November 2026), which contains release v0.131.0. All example data (ids, names, comments) is invented.

### Words used here

- A **session** is one conversation with an agent. A **turn** is one exchange in it: one message from the person and the agent's answer, until the run stops or waits for the person.
- An **execution** is one run of the runner inside a turn. A turn has one execution, or more when the person approves a paused tool call and the run resumes. The **turn id** is the id of the turn's first execution (`api/oss/src/core/sessions/commands/service.py:1199-1215`, `turn_first_execution`). It is stored as `session_turns.turn_id`, as `ag.turn.id` on every span of the turn, and in the span column `turn_id`.
- An **annotation** is a stored judgment about a run, such as a score or a comment. In Agenta an annotation is a span alone in its own trace.
- An **evaluator** is the definition that an annotation names. It says what the values of the annotation look like.
- **Feedback** in this change means one annotation that a person writes from the chat about one answer: a rating and an optional comment.
- The **action row** is the row of small buttons under an answer in the chat (copy, try again, view trace).
- The **test bench** is the private repository `Agenta-AI/agenta_bench` that loads conversations and turns annotations into evals.

### How the chat shows an answer today

The `/m` app renders a conversation as a list of turns. `web/mobile/src/features/chat/TranscriptTurns.tsx:44` maps each turn to a `TurnRow` (`web/mobile/src/features/chat/TurnRow.tsx`). Under the answer, `TurnRow` renders the shared `TurnFooter` from the package `@agenta/chat` (`web/packages/agenta-chat/src/components/TurnFooter.tsx`). For a backend reader: `@agenta/chat` is a shared library that every chat screen imports, and `TurnFooter` is one function in it, so one change there reaches every chat.

`TurnFooter` shows the time, the token and cost figures, and up to four buttons: copy (`TurnFooter.tsx:114`), try again (`:123`), rerun (`:130`) and view trace (`:139`). Each button is a `ChatActionIconButton` from `@agenta/ui` (`web/packages/agenta-ui/src/components/presentational/chat/index.tsx:168`). `TurnRow` shows the row when the pointer is over the turn or the turn has focus, and hides it while the run is live (`TurnRow.tsx:270-293`).

The builder chat uses the same tree. It appears in the right panel of an agent page (`web/mobile/src/features/agent-layout/AgentLayoutBody.tsx:350-357`, `BuilderPanel`, then `web/mobile/src/features/builder/BuilderChat.tsx:182` and `:271`) and on the full builder page (`/builder/[[...chat]]`, `web/mobile/src/features/builder-page/BuilderPageChat.tsx:162-215`). Both render `LiveConversation`, then `TurnRow`, then `TurnFooter`. A React context marks a builder chat (`web/mobile/src/features/chat/builderChat.ts:8-10`, read at `TurnRow.tsx:117`). For a backend reader: a React context is a value that a parent component sets once and any child can read, like a request-scoped variable.

No feedback control exists. A search for thumbs or feedback in `web/packages` and `web/mobile/src` finds only the human evaluator forms and the annotation queue.

### What the chat knows about an answer

- The session id: `TurnRow` gets `sessionId` as a prop.
- The turn id: on reload, the chat builds messages from the session records. A user message carries the execution id of the turn's first execution as `metadata.turnId` (`web/packages/agenta-chat/src/assets/transcriptToMessages.ts:935-937`); that value is the turn id. During a live run, the answer carries the stream's execution id as `metadata.turnId` (`web/packages/agenta-chat/src/assets/agentTurn.ts:5`). On a fresh turn the two are the same. After an approval resume, the live answer carries the second execution's id, which is not the turn id.
- The trace id: only on the live stream (`metadata.traceId`). Session records carry no trace link, so a reloaded answer has none (`transcriptToMessages.ts:180-188`).
- The span id: no message has one.

So the chat can always name the session and the turn, and it cannot always name a span. The design below needs only the session and the turn.

### How an annotation about a turn is written today

`annotation-model` is built, although its `tasks.md` has no ticks: PR #8318 merged on 17 November 2026 (main commit `7aa2dfd27b`), and PR #8344 added fixes. Evidence:

- `SimpleTraceCreate` has the fields `scope`, `session_id` and `turn_id` (`api/oss/src/core/tracing/dtos.py:351-356`).
- `AnnotationGeneralFieldsService.build` (`api/oss/src/core/annotations/general_fields.py:112-240`) runs on every create. With `scope: turn`, a session, a turn and no link, it reads the turn row and links its `trace_id` and `span_id` with the role `subject` (`:127-142`). It copies the agent references from the run's root span (`:189-217`), and sets the author and the actor to the caller (`:225-238`). It copies nothing from a session that the caller may not view (`:154-157`).
- `POST /simple/traces` runs that builder first, then finds or creates the evaluator by slug when the request names one and a link exists (`api/oss/src/core/tracing/service.py:1180-1199`, `:1085-1170`). A new evaluator gets the URI `agenta:custom:feedback:v0` and an outputs schema inferred from the first data. This route does not check `data` against the schema.
- Ingest copies `ag.session.id` and `ag.turn.id` into the indexed columns `session_id` and `turn_id` (`api/oss/src/core/tracing/utils/trees.py:225-259`).
- The paid edition's trace flush skips every record with `ag.annotation` (`api/ee/src/dbs/postgres/tracing/dao.py:146-151`), so feedback stays after the conversation's traces are deleted (`api/ee/tests/pytest/integration/tracing/test_retention_keeps_annotations_postgres.py`).
- One query returns all annotations of a session. The acceptance test `api/oss/tests/pytest/acceptance/annotations/test_annotations_general_fields.py:330-383` proves it on `POST /tracing/spans/query`.

### Who may write and read annotations today

The permission check is per route and per role (`api/oss/src/core/access/permissions/types.py:200-312`):

| Role | Write through `POST /simple/traces` (`EDIT_SPANS`) | Read annotations (`VIEW_SPANS`, `VIEW_ANNOTATIONS`) |
|---|---|---|
| viewer | no | yes |
| annotator, editor, developer, admin, owner | yes | yes |
| member | yes | no |

The role `member` is the usual role for a person in a small team (`api/oss/src/core/access/service.py:693` offers admin and member). A member "uses the product but reads no trace content" (`types.py:89-92`). Every role except `member` reads every trace and annotation of the project, also of private chats (`openspec/changes/small-team-roles/design.md:130`). Sessions are private to their owner by default (`api/oss/src/core/sharing/service.py:1375-1387`), and a private session is readable only by its owner and the people it is shared with (`:464-472`).

### What the builder does with feedback today

The builder has a learning drive, `__ag__builder__learning`, one per project (`api/oss/src/core/workflows/builder_agent.py:24`, `:954`). The skill `builder-learning` (`:816-918`) saves a correction as a team rule only after the person agrees in the conversation, at most once per conversation, and never saves content from a private chat. Feedback in words is followed in the same conversation (`:469-470`). The builder has no tool that reads or writes annotations (`:26-49`).

## Goals / Non-Goals

**Goals**

- A person can rate one answer of the builder as good or bad, at the moment they read it, with an optional comment.
- The feedback is an annotation in the `annotation-model` schema, about one turn of one session, with no second data shape.
- The person sees their own feedback when they open the conversation again, and can change or remove it.
- The test bench gets all feedback of a session with one query and copies every field.
- The control shows in every agent chat in `/m`, with the same data and the same query for every agent.

**Non-Goals**

- Feedback on a whole conversation, on a tool call or on a part of an answer.
- A corrected answer or any field other than the rating and the comment (decided, D1).
- Telling the agent about the feedback in the same conversation, or writing it into the learning drive (decided, D9).
- A page that lists feedback, a review inbox, counts or charts. The trace drawer and the test bench are the readers for now.
- Feedback from people outside Agenta (for example, users of a published agent on Slack).
- Any change to annotation queues, evaluations, or the `annotation-model` schema.

## Decisions

Each decision is marked **Decided** (Mahmoud answered), **Open** (Mahmoud decides; the recommendation is written into the spec until he answers) or **Proposed** (a default for a detail; he can overturn it).

### D1. What the person gives (Decided on 26 November 2026: Option 1)

Example: the builder proposes a support agent with three tools, and the person wanted one tool. The person clicks thumbs down and writes "I asked for one tool, not three."

| Option | What it stores | Trade-off |
|---|---|---|
| **1. Rating and optional comment** | `rating: good or bad`, `comment` | Two clicks for most people. The comment carries the reason, which the bench needs to write an eval. |
| 2. Rating, comment, and a corrected answer | also `correction` | A corrected answer for a builder answer is often a whole plan or a config. Few people will write it in a chat box, and the box gets large. |

Decided: Option 1 (his word: "agree"). The comment already holds the reason. When the person wants to show the right answer, they can tell the builder in the chat, and that turn is in the loaded conversation too.

### D2. What the feedback points to (Proposed)

The feedback points to one turn: `scope: turn`, with the session id and the turn id. The platform links the span that the turn row names (`general_fields.py:127-142`). The chat sends no link, because a reloaded answer has no trace id and no span id.

| Option | Trade-off |
|---|---|
| **Turn scope, no link from the chat** | Works on live and reloaded answers. Uses the built rule. |
| Span scope with a link from the chat | Fails on reloaded answers, which have no trace id. |
| Also a session-scope control ("rate this conversation") | A second control and a second question. The bench can sum the turn feedback of a session. |

The turn id the chat sends is the turn id defined above. The chat takes it from the user message that opened the turn. During a live run, before the records reload, it takes the answer's `metadata.turnId`, which equals the turn id on a fresh turn. After an approval resume the live id is the second execution's id; the control waits until the records of that turn reload (task 2.3 checks this in a running app).

### D3. Which chats show the control (Decided on 30 November 2026: Option 2)

| Option | Trade-off |
|---|---|
| 1. Only builder chats at first | The only reader of the feedback today is our improvement cycle for the builder. Customers who rate their own agents would see nothing happen with it. One condition (`useIsBuilderChat()` in `TurnRow`) turns it on; nothing else is builder-specific. |
| **2. Every agent chat in `/m`** | Customers can rate their own agents, and the feedback shows in the trace drawer. It also creates the evaluator `chat-feedback` in every project where someone rates, and it promises a use that does not exist yet. |

Decided: Option 2. On 26 November Mahmoud first chose Option 1; on 30 November he changed it. His words: "I think we should add this button to all the conversations, not only the builder, it seems it's easier, more consistent and there is very little marginal work to make it so". The control has no condition on the agent: every chat in `/m` that shows the action row under an answer shows the thumbs. The builder chat is one of them. Side effects that follow from this choice: the platform creates the evaluator `chat-feedback` in each project the first time someone in it gives feedback, and customers' feedback on their own agents shows in their trace drawer.

### D4. The data shape (Proposed)

The chat sends this request to `POST /simple/traces` (invented ids):

```json
{
  "trace": {
    "origin": "human",
    "kind": "adhoc",
    "channel": "web",
    "data": {"outputs": {"rating": "bad", "comment": "I asked for one tool, not three."}},
    "references": {"evaluator": {"slug": "chat-feedback"}},
    "scope": "turn",
    "session_id": "4f0c2a1e-7b7d-4c55-9d0e-2b8f3f1a9c10",
    "turn_id": "9a8e6c2d-1f4b-4a7e-8c3d-5e6f7a8b9c0d",
    "links": []
  }
}
```

The stored span then has these fields (the platform fills the ones marked "platform"):

| Field | Value | Who sets it |
|---|---|---|
| `trace_id` | the feedback's own id, for example `7c1d...` | platform |
| `trace_type`, `span_type`, `span_name` | `annotation`, `task`, `chat-feedback` | platform |
| `session_id` column and `ag.session.id` | the session id | chat, copied from the turn's span by the platform when it can read it |
| `turn_id` column and `ag.turn.id` | the turn id | chat, same rule |
| `ag.annotation.scope` | `turn` | chat |
| `ag.annotation.author`, `ag.annotation.actor` | `{type: person, user_id: <the person>}` | platform, from the credential |
| `ag.data.outputs.rating` | `good` or `bad` | chat |
| `ag.data.outputs.comment` | text, `""` when the person wrote none | chat |
| `ag.references.evaluator`, `evaluator_variant`, `evaluator_revision` | the project's `chat-feedback` evaluator | platform, found or created by slug |
| `ag.references.application`, `application_variant`, `application_revision` | the agent that answered (for the builder, the platform agent `__ag__builder`) and its revision | platform, copied from the run |
| `ag.flags` | `is_feedback: true`, `is_web: true` | platform, from `origin` and `channel` |
| `links` | one link with role `subject` to the span that the turn row names | platform |
| `created_at` | the time of the click | platform |

Choices in this shape:

- `rating` is a word, not a number, so a reader needs no table to know that `0` means bad. The bench can map it to a score.
- `comment` is always sent, empty when there is none, so the evaluator schema that the platform infers from the first feedback always has both fields.
- The evaluator slug is `chat-feedback` for every agent, so one filter finds chat feedback in any project. The platform creates it on the first feedback, as it does today for any new slug. It then shows in the project's evaluator list under the name `chat-feedback`, because the platform uses the slug as the name of an evaluator it creates this way.
- Every project already has the human evaluator `quality-rating` ("Rate the quality of responses with a simple thumbs up or down", `api/oss/src/core/evaluators/defaults.py:73-78`). The chat does not use it, because its output schema allows only `approved` and refuses other fields (`additionalProperties: false`, `sdks/python/agenta/sdk/engines/running/utils.py:141-157`), so it cannot hold the comment. People also edit or delete that evaluator in their project. A separate evaluator keeps chat feedback in one known shape. The bench maps `rating: good` to `approved: true` when it needs one vocabulary.
- No comment length limit is added. The route has none today.

### D5. One feedback per person per answer (Proposed)

A click on a thumb when the person has no feedback on that answer creates one. A click on the other thumb changes the rating of the same feedback with `PATCH /simple/traces/{trace_id}`. A click on the active thumb removes it with `DELETE /simple/traces/{trace_id}`. Saving a comment changes the same feedback.

Example: Lea clicks thumbs down on turn 3. One feedback is stored with `rating: bad`. She then writes a comment; the same feedback now has the comment. The next day she clicks thumbs up; the same feedback now says `good`, and the comment stays.

A second person in a shared conversation gives their own feedback. The bench sees two records with two authors.

### D6. What the person sees (Decided on 26 November 2026)

His words on this behavior: "the ux is fine with me". A design page drawn from the `/m` code (reviewed privately) shows each state below in eight frames. It chose three details that the code does not settle: the filled thumb uses the text color `colorText` with the fill icon, the comment box is 280 px wide under the row, and "Send" is disabled while the box is empty.

1. The action row of a finished answer shows thumbs up and thumbs down after the existing buttons. Labels: "Good answer" and "Bad answer".
2. A click fills the thumb at once and saves in the background. A small box opens under the row: "Want to say why? (optional)", a text area, and the buttons "Send" and "Skip". The rating is saved whether or not the person writes anything.
3. After "Send", the box closes and the thumb stays filled. A filled thumb shows the comment as its tooltip.
4. If the save fails, the thumb goes back to empty and the row shows "Could not save your feedback. Try again." The error detail goes to the console, not to the screen.
5. While an answer is still streaming, the thumbs are hidden, like the copy button.
6. A failed or stopped answer also gets the thumbs. A bad answer that ended in an error is still useful feedback.
7. The thumbs follow the same show and hide rule as the other buttons of the row (`turnToolbarRevealClass`, `web/packages/agenta-ui/src/components/presentational/chat/index.tsx:143`): they appear on hover or focus. A tap on the answer gives it focus on a phone.

### D7. The person's own feedback when the chat opens again (Decided on 26 November 2026: Option 2)

To show a filled thumb after a reload, the chat must read the person's earlier feedback on the session. Today a member cannot: `GET /simple/traces/{id}` and `POST /tracing/spans/query` need `VIEW_SPANS`, which a member lacks.

| Option | What happens | Trade-off |
|---|---|---|
| 1. No new read | Roles that can read spans see their thumbs after a reload, through the existing span query. A member sees empty thumbs after a reload. | No backend work. A member may rate the same answer again and create a second record, and cannot change or remove the first. |
| **2. One small read route** | `POST /sessions/feedback/query` returns the caller's own chat feedback on one session, checked by access to the session, not by `VIEW_SPANS`. Every role sees its own thumbs. | One new route, about 80 lines with tests. It reveals nothing new: only records the caller wrote, on a session the caller can open. |

Decided: Option 2. His words: "alright with me but the design being built should show what it looks exactly lilke". Members are the people who use the builder most, and a thumb that forgets the click looks broken and creates duplicate records for the bench.

The route follows the shape of `POST /sessions/records/query`: the session id goes in a flat body, and the answer has a count and a list named after what it holds, as `POST /annotations/query` does (`{count, annotations}`). The backend response model is `SessionFeedbackResponse`.

```json
POST /sessions/feedback/query
{"session_id": "4f0c2a1e-7b7d-4c55-9d0e-2b8f3f1a9c10"}

200
{"count": 1,
 "annotations": [{"trace_id": "7c1d...", "span_id": "a1b2c3d4e5f60718", "data": {"outputs": {"rating": "bad", "comment": "I asked for one tool, not three."}},
             "references": {"evaluator": {"slug": "chat-feedback", "id": "..."}}, "links": {"subject": {"trace_id": "...", "span_id": "..."}},
             "origin": "human", "kind": "adhoc", "channel": "web", "created_at": "2026-11-26T17:04:14Z", "turn_id": "9a8e6c2d-..."}]}
```

- It selects only annotations with the evaluator `chat-feedback`, scope `turn`, the given session, and the caller as author. A trace drawer annotation by the same person on the same turn is not returned, so the chat never shows it as a thumb and never edits it.
- Each item has the annotation shape that `POST /simple/traces/query` returns today, with the annotation's own `trace_id` and `span_id`, plus the `turn_id`, which that shape does not carry yet. The web app's shared annotation schema (`web/packages/agenta-entities/src/annotation/core/schema.ts`) gets an optional `turn_id`. The chat validates the whole answer with that schema: an invalid item fails the read, so the thumbs stay disabled instead of showing "no feedback". The chat keys its state by `turn_id`. The `span_id` inside `links.subject` is the judged span, not the annotation's id.
- The service reads every page of the span query, so the chat gets all of the caller's feedback on the session in one answer. One person's chat feedback on one session is at most one record per turn.

### D8. Who else sees the feedback (Decided on 26 November 2026: Option 1)

| Option | Trade-off |
|---|---|
| **1. The same rule as traces today** | Every role except `member` reads every feedback of the project, also on private builder chats, in the trace drawer and through the span query. This is the rule the team agreed for traces in `small-team-roles`. No new rule. |
| 2. Only the author and admins | Needs a new filter on every annotation read path, which no other annotation has. A developer who reads a private chat's trace would see the trace but not the feedback on it. |

Decided: Option 1 (his word: "ok"). Feedback is a judgment about a trace, so it follows the trace. A member reads only their own feedback, through the route of D7.

### D9. Is the agent told (Decided on 26 November 2026: Option 1)

| Option | Trade-off |
|---|---|
| **1. No** | The agent's conversation stays exactly what the person typed. The bench measures the builder on what it was told in words. A person who wants the builder to change course writes it in the chat. |
| 2. Yes: the next turn gets a note such as "The person rated your last answer as bad: ..." | The builder could react at once, for example by saving a lesson in its learning drive. It changes the conversation behind the person's back, the learning skill would need new rules for consent, and the bench would have to separate the note from the person's words. |

Decided: Option 1 (his word: "agree"). Learning from feedback belongs to the improvement cycle and to the later learning system, which reads the same annotations.

### D10. The query for the test bench (Proposed)

All annotations about one session, at every scope, with every field:

```json
POST /tracing/spans/query
{"focus": "span",
 "filter": {"operator": "and", "conditions": [
   {"field": "session_id", "operator": "is", "value": "4f0c2a1e-7b7d-4c55-9d0e-2b8f3f1a9c10"},
   {"field": "attributes", "key": "ag.annotation", "operator": "exists"}
 ]}}
```

- It returns annotation spans only. The condition on `ag.annotation` keeps the run's own spans out, although they have the same `session_id`.
- It returns chat feedback and any other annotation of the session (for example, from the trace drawer). The bench copies all of them. To tell chat feedback apart, the bench reads `attributes.ag.references.evaluator.slug == "chat-feedback"`.
- For one turn, add `{"field": "turn_id", "operator": "is", "value": "<turn id>"}`.
- The answer is a list of raw spans, not annotation objects. The bench reads `attributes.ag` for the fields of D4.
- The bench's credential needs `VIEW_SPANS` in the project, so any role except `member`.
- The route returns one page at a time (100 spans by default, `api/oss/src/apis/fastapi/tracing/router.py:342`) and a `windowing` cursor while more pages remain. The bench sends the cursor back until no cursor comes back, as `queryAnnotationsByInvocationLink` in the web app does today.
- A deleted feedback is gone from the result. An edited feedback appears once, with its latest values.

### D11. Dependency on `annotation-model` (Proposed)

Nothing has to be built first. Sections 1 to 3 of `annotation-model/tasks.md` (schema, write path, retention) are in code. This change adds no field and no second shape. It only writes the shape that `annotation-model` defined, through the route that the web app already uses. The unticked boxes of `annotation-model/tasks.md` should be ticked in a separate small commit, so that the next reader is not misled.

## Risks / Trade-offs

- **Wrong turn after an approval resume.** If the chat sends a live execution id that is not the turn id, the platform finds no turn row and stores the feedback with that id and no link. D2 waits for the reloaded records in that case, and task 2.3 checks it.
- **Evaluator schema from the first feedback.** The platform infers the schema of `chat-feedback` from the first data it sees. The chat always sends both fields, so the schema has both. A script that writes `chat-feedback` with another shape first would set another schema. `POST /simple/traces` does not check data against the schema, so writes do not fail.
- **Anyone with `EDIT_SPANS` can edit any annotation.** The edit and delete routes do not check the author. The chat only edits the caller's own feedback, but a script could edit another person's. This is how all annotations work today; this change does not make it worse.
- **Session access lost later.** If a person loses access to a session, their feedback stays. The read route of D7 then returns nothing for that session.

## Migration

None. No schema change, no backfill. Old conversations get the control too, because the turn rows exist for every turn since `sessions-and-spans` was merged; a turn with no row is stored with its session and turn and no link, which the bench reads the same way.
