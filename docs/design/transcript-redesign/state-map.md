# Transcript redesign: state map

Source: the design board "Redesign · Transcript" (102 redesigned or refined state ids, 72 kept ids, 319 coverage rows).
The Spec board is the source of truth. Every state id of the boards has one row here and one renderer in the code.

## One system

One transcript, in `@agenta/chat/transcript`. A host passes data and callbacks; it draws no part of a turn itself.

| Part                                                       | Where                     | Job                                                                                                               |
| ---------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `turnSignal.ts`                                            | `@agenta/chat/model`      | The only place that decides what a turn says. `TurnPhase` in, `TurnSignal` out: run line, 24px slot, floating bar |
| `Transcript`                                               | `transcript/`             | The list of turns: picks `UserTurn`, `AgentTurn` or `OutgoingTurn`, and the window                                |
| `UserTurn`                                                 | `transcript/`             | Attachments, bubble, slot                                                                                         |
| `AgentTurn`                                                | `transcript/`             | Run line, timeline, answer, turn results, slot                                                                    |
| `RunLine`, `LiveLine`, `SlotError`, `MetaLine`, `TurnSlot` | `transcript/`             | Draw one field of `TurnSignal` each                                                                               |
| `FloatingRunBar`                                           | `transcript/`             | Draws `TurnSignal.floating` over the composer                                                                     |
| `Timeline`, `TimelineStep` and the step kinds              | `transcript/timeline/`    | The unbroken line and one row per step                                                                            |
| `CardRow`                                                  | `@agenta/ui` kit          | The 48px row of every card in the chat                                                                            |
| `TranscriptFeatures`                                       | `transcript/features.tsx` | The switches, all on by default                                                                                   |

`TurnPhase` (one value per turn, so two signals cannot show at once):
`held`, `starting`, `running`, `waiting`, `stopping`, `stop_failed`, `reconnecting`, `settled` (outcome `done`, `stopped`, `failed`, `no_reply`). A message that was not sent has no phase: `OutgoingTurn` draws its error.

## Fixed decisions

- The activity dots show in one place: the run line while the turn has no text, then the slot.
- The clock shows only in the run line.
- Thoughts leave the chat when the final answer starts. A run with no answer keeps them.
- Every turn ends in one 24px slot: meta line, live line, error, or nothing.
- Failed tool calls do not show, except a session tool and an app that could not connect.
- A thought inside the timeline is a step like a tool call: its own dot and a closed "Thoughts" row that opens its words (the board draws the words in full, beside the line).
- Motion uses the theme durations; only the timeline has its own (520ms step, 1.6s pulse).
- Opening a chat with history moves nothing.
- A child session row has no action button and no status color.
- The Builder pane takes the small layout for size only; only a touch phone gets sheets.

## Notes on the boards

- A message that was not sent has one home: `failedSends` of the conversation. It stays under the last run until the person sends it again or edits it. It never goes back into the composer on its own, and it waits when the person leaves the chat.
- The Spec says 82 redesigned states, "Good as it is" says 81. The id list of Spec 2 and 3 has 102 ids: it counts variants of one state (for example `msg-attachments-more`) apart.
- The test session of a change and the child session card are one component here, `ChildSessionRow` (`chg-test`).
- `chg-one` to `chg-failed` show file diffs. The app had no diff data in a turn: the counts and the lines come from the write and edit calls of the turn.
- Child session rows and entity chips come from #9003, suggested replies from #8844. Both are open; this branch carries their transcript parts.

- `ro-history-gap` shows when a session the server knows has no record log and the reader writes in it: the older messages cannot be read. Until then the chat is empty, so it shows its intro.

## Redesigned and refined states

Columns: state id → board → component → props → trigger → coverage ids.

### Starting a message

| State                                          | Board                | Component                                       | Props                                                                              | Trigger                                                                                                                                             | Coverage          |
| ---------------------------------------------- | -------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `sm-empty` Empty chat · new agent              | 1                    | AgentIntroCard                                  | no model or tool badges; placed by the host                                        | conversation.isEmpty; groupLayout                                                                                                                   | T-003 S-013 S-014 |
| `sm-intro` Empty chat                          | 1, Phone, Pane       | AgentIntroCard                                  | instructions line keeps 22px                                                       | conversation.isEmpty; groupLayout                                                                                                                   | T-003 S-013       |
| `sm-home-held` Started from Home               | 1                    | UserTurn + TurnSlot                             | signal `starting`, stage `sending`                                                 | heldTaskText (pendingTask.delivery !== "sending")                                                                                                   | T-002             |
| `sm-home-failed` Home task · the check is slow | 1                    | UserTurn + TurnSlot                             | signal `held`: it waits as long as the checks take; no red, no retry               | pendingTask without `delivery` while the model checks load                                                                                          | T-002 S-039       |
| `sm-upload` Sending with a file                | 1                    | UserTurn + AttachmentChips, live line "Sending" | `files`                                                                            | files.length; align. The composer holds the send until every file is uploaded, so the percent shows on the composer's card and never in the message | T-032             |
| `sm-upload-failed` A file did not upload       | 1                    | AttachmentChip                                  | `error` reason                                                                     | !file.src (a saved message whose file is gone). The composer refuses a file that does not upload, so no new message carries one                     | T-035             |
| `sm-not-sent` Message not sent                 | 1, Phone, Pane, Dark | SlotError                                       | `kind="send"`, reason, Edit, Try again                                             | `failedSends` of the conversation, or a held Home task                                                                                              | T-025 S-039       |
| `sm-refused` Send refused                      | 1                    | SlotError                                       | `kind="send"`, the reason only: the chat is read-only, so no Edit and no Try again | SendRefusedError                                                                                                                                    | S-036 S-037 U-019 |
| `sm-busy` Chat already running a turn          | 1                    | SlotError                                       | `kind="send"`, code `session_turn_in_use`                                          | session_turn_in_use                                                                                                                                 | S-038             |
| `sm-network` Could not reach Agenta            | 1                    | SlotError                                       | `kind="send"`, transport reason                                                    | fetch failed before acceptance                                                                                                                      | S-033 U-021       |

### Messages

| State                                                               | Board                | Component                      | Props                                                    | Trigger                                                                            | Coverage                      |
| ------------------------------------------------------------------- | -------------------- | ------------------------------ | -------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------- |
| `msg-meta-full` Meta line, every part                               | 2                    | MetaLine                       | figures + actions; `features.metaLine`                   | inspectorEnabled                                                                   | T-027 T-173 T-176 T-177 T-178 |
| `msg-user-files` Message with files                                 | 2                    | UserTurn + AttachmentChips     | files above the bubble                                   | files.length; align                                                                | T-032 T-034 T-036             |
| `msg-user-files-only` Files only                                    | 2                    | UserTurn + AttachmentChips     | no bubble                                                | !hasBubbleContent                                                                  | T-018                         |
| `msg-attachments` Every attachment kind                             | 2, Phone, Pane, Dark | AttachmentChips                | one chip per kind, 220×48                                | !settled                                                                           | T-033 T-035 T-037 T-038 T-039 |
| `msg-attachments-more` Every attachment kind · 3 more files clicked | 2                    | AttachmentChips                | "3 more files" opens the viewer at the first hidden file | As the app today: the click opens the viewer at the first hidden file, here 6 of 8 | —                             |
| `msg-files-out` Files the run changed                               | 2, Phone, Pane       | ChangedFiles > ChangedFileCard | `features.changeCards`; Download on hover                | !live                                                                              | T-066 T-125 T-126 T-127 T-128 |
| `msg-files-open` Files the run changed · file open                  | 2                    | ChangedFileCard                | `current`                                                | A click on the row opens the file in Files, as today                               | —                             |
| `msg-image-out` An image in the answer                              | 9                    | ImageCard                      | `features.imageCards`, one column                        | image mention resolves to a file                                                   | T-167 U-011                   |
| `msg-images-out` Two images                                         | 9                    | ImageCard                      | two columns, one under 640px                             | two or more image mentions                                                         | —                             |
| `msg-image-load` Images · loading                                   | 9                    | ImageCard                      | `state="loading"`                                        | data-holding                                                                       | —                             |
| `msg-image-failed` Image did not load                               | 9                    | ImageCard                      | `state="failed"`, Try again                              | preview read fails                                                                 | T-168                         |
| `msg-file-hover` Hover a file name                                  | 9                    | DriveFileHoverCard             | `features.fileHoverCard`; code preview                   | hover or focus on a file name                                                      | T-147                         |
| `msg-file-hover-image` Hover an image name                          | 9                    | DriveFileHoverCard             | image preview                                            | hover on an image name                                                             | —                             |
| `msg-file-hover-kinds` Hover card · every kind                      | 9                    | DriveFileHoverCard             | code, CSV, page, loading, none, failed                   | kind; isPending; no preview; error                                                 | —                             |
| `msg-chip-error` Entity card · error                                | 2                    | EntityMentionCard              | error row + Try again                                    | state === "error"                                                                  | T-154                         |
| `msg-no-reply` No reply                                             | 2                    | AgentTurn                      | outcome `noReply` + Run again                            | answerless && !trace pending                                                       | T-045                         |

### Running signal

| State                                                          | Board                        | Component            | Props                                                             | Trigger                                                                                                  | Coverage                      |
| -------------------------------------------------------------- | ---------------------------- | -------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `run-thoughts` Running · text after the header, header in view | 2, Phone, Pane, Dark, Motion | LiveLine in TurnSlot | signal `running`, hasText                                         | tail (tailTarget && live, count > 0)                                                                     | T-061 T-062 T-100 U-014       |
| `run-tail` Running · header scrolled out of view               | 2, Pane, Motion              | LiveLine in TurnSlot | same signal, header out of view                                   | tail && !awaiting                                                                                        | T-073 U-015                   |
| `run-step-tail` Running · a step at the end                    | 2                            | LiveLine in TurnSlot | current step words                                                | liveStep(verbStep)                                                                                       | T-057 T-073                   |
| `run-answer-streaming` Writing the answer                      | 2, Motion                    | LiveLine in TurnSlot | `writing`                                                         | animate={live}                                                                                           | T-043 T-044 T-058 T-129       |
| `run-scrolled` Running · scrolled up                           | 2, Phone, Pane, Dark, Motion | FloatingRunBar       | `signal.floating = words`; `features.floatingBar`                 | show=false (autoScroll.showJump)                                                                         | T-008 T-009 T-010 T-012 T-013 |
| `run-waiting` Waiting for you                                  | 2, Phone, Pane, Dark         | RunLine              | signal `waiting`                                                  | awaiting                                                                                                 | T-060 T-064 T-074 T-087       |
| `run-waiting-kinds` Waiting for you · each kind                | 2                            | RunLine              | `wait.kind`: approval, questions, connection, secret, model setup | Questions, a connection and a secret each have their own icon and one short sentence, always on one line | —                             |
| `run-waiting-tail` Waiting for you · text after the header     | 3                            | LiveLine in TurnSlot | signal `waiting`, hasText                                         | awaiting                                                                                                 | T-074                         |
| `run-waiting-scrolled` Waiting for you · scrolled up           | 3, Motion                    | FloatingRunBar       | `signal.floating = arrow`                                         | turnRunning or running                                                                                   | T-010                         |
| `run-stopping` Stopping                                        | 3                            | RunLine / LiveLine   | signal `stopping`                                                 | stoppingHere or server stopping                                                                          | S-041                         |
| `run-failed-scrolled` Run fails while you are scrolled up      | 3                            | FloatingRunBar       | `signal.floating = failed`                                        | The floating bar shows a muted mark and “Run stopped”, with no red; ↓ jumps to the failure               | —                             |
| `run-elsewhere` Running in another tab                         | 3                            | RunLine              | signal `running`, `elsewhere`                                     | remoteTurn.showActivity                                                                                  | S-045                         |
| `run-jump` Scrolled up · not running                           | 3                            | FloatingRunBar       | arrow only                                                        | show=false (autoScroll.showJump)                                                                         | T-008 T-009 T-011             |
| `run-jump-hover` Jump · hover                                  | 3                            | FloatingRunBar       | accent hover, tooltip                                             | hover:bg-[image:linear-gradient(var(--accent))]                                                          | T-012                         |

### Activity timeline

| State                                              | Board                | Component                                   | Props                                            | Trigger                                                                                                                            | Coverage                                              |
| -------------------------------------------------- | -------------------- | ------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `act-closed` Closed                                | 3                    | RunLine                                     | signal `settled`, caret                          | !line                                                                                                                              | T-055 T-065 T-067 T-068 T-069                         |
| `act-worked` No time known                         | 3                    | RunLine                                     | no time known: "Worked"                          | !line                                                                                                                              | T-065                                                 |
| `act-open` Open                                    | 3                    | Timeline                                    | open                                             | nodes > 1                                                                                                                          | T-070 T-078 T-086 T-090 T-091 T-096 T-101             |
| `act-step-open` A step open                        | 3                    | TimelineStep                                | open, StepPayload                                | has input, output or note                                                                                                          | T-092 T-094 T-095 T-098 T-099                         |
| `act-live` Open while running                      | 3                    | Timeline                                    | live                                             | animate={live}                                                                                                                     | T-071 T-072 T-080                                     |
| `act-build` Steps arriving · live demo             | 3, Motion            | Timeline                                    | step enter 520ms                                 | This frame moves: one 9 s loop. The header does not change                                                                         | —                                                     |
| `act-nodes` Every node state                       | 3                    | TimelineStep                                | every tool state                                 | input-streaming                                                                                                                    | T-079 T-080 T-081 T-082 T-083 T-084 T-085 T-109 U-005 |
| `act-many` Many steps                              | 4, Pane              | Timeline                                    | first and last steps + "Show N more steps"       | nodes > 1                                                                                                                          | T-070                                                 |
| `act-thoughts` Thoughts in the timeline            | 4                    | ThoughtStep                                 | `features.thoughts`                              | streaming; open                                                                                                                    | T-100                                                 |
| `act-thought-live` Thinking · live                 | 4                    | ThoughtStep                                 | streaming                                        | streaming; open                                                                                                                    | T-057 T-100                                           |
| `act-files` Steps with files                       | 4                    | TimelineStep > file chips                   | 2+ files, "+1 more"                              | files.length === 1 && openFile                                                                                                     | T-093 T-097                                           |
| `act-answered` Answers and approvals               | 4                    | AnswersStep, ToolStep                       | answered, denied, approved                       | approval-responded; output-denied                                                                                                  | T-082 T-088 T-103 T-104 T-105 U-006                   |
| `act-connect` Connect steps                        | 4                    | ClientStep                                  | connect states                                   | render(part); output-error                                                                                                         | T-102 T-106 T-107                                     |
| `act-secret` Secrets and connections               | 4                    | ClientStep                                  | secret states                                    | render(part); output-error                                                                                                         | T-102 T-106 T-107 T-108 T-110 T-193 T-194             |
| `act-mcp-states` Several MCP servers not connected | 4, Phone, Pane, Dark | McpNoticeCard                               | one card per turn, all notices                   | One card for the turn, however many servers there are. It counts them and has one button                                           | —                                                     |
| `act-mcp-pane` Fix · MCP servers                   | 4                    | McpNoticeCard, mcpFixView in ViewDrawerHost | reason + Set up, Try again, Reconnect per server | A drawer opens over the chat and lists each server with its reason and the one thing that fixes it: Set up, Try again or Reconnect | —                                                     |

### Changes and diffs

| State                            | Board                | Component        | Props                                          | Trigger                                                                                                                                                | Coverage                            |
| -------------------------------- | -------------------- | ---------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| `chg-one` One file changed       | 5, Phone, Pane, Dark | ChangedFileCard  | caret, counts                                  | The same card as every file in the chat: 32px tile, the name with its extension, then the folder or what happened to it in muted text. The counts and  | —                                   |
| `chg-many` Several files         | 5, Pane              | ChangedFiles     | summary line + one card per file               | A summary line, then one 48px card per file, 8px apart: New file, Changed, Deleted. The cards do not touch, so each one opens on its own               | —                                   |
| `chg-long` Long diff             | 5                    | FileDiff         | "Show 34 more lines"                           | Context collapses to “Show 34 more lines”; the file name leads and its folder sits under it                                                            | —                                   |
| `chg-renamed` Renamed            | 5                    | ChangedFileCard  | `kind="renamed"`, no caret                     | The old name is in the muted line. Nothing else changed, so there is no caret: the row opens the file in full                                          | —                                   |
| `chg-large` Too large and binary | 5                    | ChangedFileCard  | `kind="too_large" / "binary"`                  | Both files are the same closed row. The reason is in the muted line, so no note opens between the rows. No diff can open here, so the open-in-full ico | —                                   |
| `chg-failed` Diff did not load   | 5                    | ChangedFileCard  | `kind="failed"`, Try again                     | The file keeps its 48px row. The reason is in the muted line and Try again takes the place of the counts and the caret. Nothing opens, because there i | —                                   |
| `chg-md-diff` Diff in markdown   | 5                    | ChatMarkdown     | `diff` fence                                   | LANGUAGE_ALIASES                                                                                                                                       | T-160                               |
| `chg-agent` Agent change         | 5                    | AgentChangeCard  | `kind="draft"`, Review                         | state.kind === "waiting"                                                                                                                               | T-111                               |
| `chg-saving` Saving a change     | 5                    | AgentChangeCard  | `kind="saving"`                                | state.kind === "waiting"                                                                                                                               | T-111                               |
| `chg-conflict` Changes not saved | 5                    | AgentChangeCard  | `kind="not_saved"`, Try again on conflict only | not_saved; reason === "conflict"                                                                                                                       | T-112 T-113 T-118                   |
| `chg-pills` Saved changes        | 5                    | ResultPill       | receipt on hover 300ms                         | state.kind                                                                                                                                             | T-114 T-115 T-116 T-117 T-169 T-195 |
| `chg-test` Test session          | 5                    | ChildSessionRow  | the test session is a child session            | the session's state: running, completed, failed, cancelled, paused, lost                                                                               | —                                   |
| `chg-next` Ready to test         | 5                    | SuggestedReplies | `features.suggestions`                         | suggest_replies succeeded, not dismissed                                                                                                               | T-182                               |

### Failed run and stopped

| State                                             | Board                | Component          | Props                                                       | Trigger                                    | Coverage |
| ------------------------------------------------- | -------------------- | ------------------ | ----------------------------------------------------------- | ------------------------------------------ | -------- |
| `err-viewer` Key rejected · viewer                | 8                    | RunFailure         | text "Ask an owner of this project to check the key."       | 401 / 403                                  | S-028    |
| `err-stopped` Stopped by you                      | 8, Phone, Pane, Dark | RunLine            | outcome `stopped`                                           | status.stopped && !answered && !live       | T-046    |
| `err-stopped-partial` Stopped during the answer   | 8                    | RunLine            | outcome `stopped`, answer kept                              | status.stopped && answered                 | —        |
| `err-stopped-empty` Stopped before it started     | 8                    | RunLine            | outcome `stopped`, no work                                  | status.stopped && !answered && !live       | T-046    |
| `err-stop-failed` Stop failed                     | 8, Phone, Pane       | SlotError          | `kind="stop"`; header keeps the dots                        | stop failed                                | S-042    |
| `err-stop-unknown` Stop before the run starts     | 8                    | RunLine / LiveLine | signal `stopping`; the stop is held until the run has an id | stop pressed while the execution has no id | S-042    |
| `err-stop-finished` Stop pressed as the run ended | 8                    | SlotError          | `kind="stop"`, already finished                             | outcome.conflict (runAlreadyFinished)      | —        |

### Child sessions

| State                                        | Board                        | Component                            | Props                            | Trigger                                                                              | Coverage                                  |
| -------------------------------------------- | ---------------------------- | ------------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------- |
| `ch-starting` Starting                       | 6, Motion                    | ChildSessionRow                      | `state="loading"`                | loadState === "loading"                                                              | T-119 T-201                               |
| `ch-running` Running · the chat goes on      | 6, Phone, Pane, Dark, Motion | ChildSessionRow                      | `status="running"`               | shown set                                                                            | T-121 T-122 T-123 T-124 T-207             |
| `ch-done` One done                           | 6                            | ChildSessionRow                      | `status="completed"`             | childSessionCardStatus                                                               | T-122 T-208                               |
| `ch-needs-you` A child needs an approval     | 6, Phone                     | ChildSessionRow                      | `status="needs_approval"`        | childSessionCardStatus                                                               | T-122 T-210                               |
| `ch-needs-open` A child asked a question     | 6                            | ChildSessionRow                      | `status="asked"`                 | kind === "user_approval"                                                             | T-227                                     |
| `ch-lost` A child was lost                   | 6                            | ChildSessionRow                      | `status="lost"`                  | childSessionCardStatus                                                               | T-122                                     |
| `ch-report-failed` A child reports a failure | 6                            | ChildUpdateLine                      | no title                         | getMessageChildUpdate(message)                                                       | T-028 T-219                               |
| `ch-steps-live` Session steps while running  | 6                            | TimelineStep                         | session tool, running            | tool state input-available → output-available                                        | T-201 T-204 T-205 T-206                   |
| `ch-inside-orphan` Inside a child, no parent | 6                            | SessionHeader > BackToCallingSession | no parent, no Back               | parent outside list                                                                  | T-230                                     |
| `ch-failed` Failed                           | 6                            | ChildSessionRow                      | `status="failed"`                | childSessionCardStatus                                                               | T-122 T-202                               |
| `ch-stopped` Cancelled                       | 6                            | ChildSessionRow                      | `status="cancelled"`, muted      | childSessionCardStatus                                                               | T-122 T-209                               |
| `ch-stale` No update for a long time         | 6                            | ChildSessionRow                      | `status="stale"` after 10 min    | —                                                                                    | T-232                                     |
| `ch-untitled` Untitled · agent loading       | 6                            | ChildSessionRow                      | no title, agent loading          | header.data                                                                          | T-031 T-213                               |
| `ch-unavailable` Could not load              | 6                            | ChildSessionRow                      | `state="error"`                  | loadState === "error"                                                                | T-120 T-211                               |
| `ch-private` A session you cannot open       | 6                            | ChildSessionRow                      | `state="private"`, not a link    | onOpen (child.agent)                                                                 | T-123 T-212                               |
| `ch-wait-all` Waiting for sessions           | 7                            | RunLine                              | current step `wait_for_sessions` | session_ids.length                                                                   | T-203                                     |
| `ch-steps` Session steps in the timeline     | 7                            | TimelineStep                         | session tool, done or failed     | tool state input-available → output-available                                        | T-089 T-201 T-202 T-204 T-205 T-206 S-040 |
| `ch-update` A child update while it runs     | 7                            | ChildUpdateLine                      | no row in this chat              | getMessageChildUpdate(message)                                                       | T-028 T-029 T-030                         |
| `ch-many` Many child sessions, long titles   | 7, Pane                      | ChildSessionList                     | one row per session              | Every child gets a row; a long title ends in …, and the full title is in the tooltip | —                                         |
| `ch-report` A child reports back             | 7, Phone, Pane, Dark, Motion | AgentTurn                            | normal turn                      | getMessageChildUpdate(message)                                                       | T-028 T-031 T-219                         |
| `ch-report-live` Reading a child result      | 7                            | AgentTurn                            | normal turn, live                | child_update consumed                                                                | T-219                                     |
| `ch-inside` Inside a child session           | 7, Phone, Pane               | SessionHeader > BackToCallingSession | parent, Back                     | —                                                                                    | T-217                                     |

### Read-only and history

| State                                           | Board          | Component              | Props                       | Trigger                                                                                      | Coverage          |
| ----------------------------------------------- | -------------- | ---------------------- | --------------------------- | -------------------------------------------------------------------------------------------- | ----------------- |
| `ro-revoked` Send access removed                | 7, Pane        | ReadOnlyComposerNotice | draft + Copy draft          | When your send right goes away mid-draft, the read-only bar keeps your draft with Copy draft | —                 |
| `ro-replay-empty` Replay with no history        | 7              | TranscriptEmpty        | replay                      | “No messages in this session”: the session has nothing to replay                             | —                 |
| `ro-reconnecting` Reconnecting during a run     | 7, Phone, Pane | RunLine / LiveLine     | signal `reconnecting`       | SSE drop after acceptance                                                                    | S-034 S-035 U-007 |
| `ro-reconnecting-idle` Reconnecting with no run | 7              | LiveLine in TurnSlot   | signal `reconnecting`, idle | EventSource error                                                                            | S-035             |

## Kept states

The app's design stays. They get the new spacing and go through the same parts.

| State                  | Component                                          | Coverage                                                                                                                |
| ---------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `act-mcp`              | McpNoticeCard                                      | T-047 T-048                                                                                                             |
| `act-mcp-connecting`   | McpNoticeCard                                      | T-048                                                                                                                   |
| `ch-pane-dot`          | host (BuilderPage)                                 | T-215                                                                                                                   |
| `ch-pane-follow`       | host (BuilderPage)                                 | T-214 T-216                                                                                                             |
| `ch-queued`            | QueueDock                                          | T-218                                                                                                                   |
| `err-after-steps`      | RunFailure                                         | —                                                                                                                       |
| `err-billing-off`      | RunFailure                                         | —                                                                                                                       |
| `err-buy`              | host dialogs                                       | S-066                                                                                                                   |
| `err-credits`          | RunFailure                                         | S-023 S-024                                                                                                             |
| `err-credits-no-buy`   | RunFailure                                         | S-023                                                                                                                   |
| `err-drawer`           | host dialogs                                       | S-066                                                                                                                   |
| `err-generic`          | RunFailure                                         | T-054 S-026 S-046                                                                                                       |
| `err-key`              | RunFailure                                         | T-050 S-028                                                                                                             |
| `err-model`            | RunFailure                                         | S-025                                                                                                                   |
| `err-network`          | RunFailure                                         | S-033 S-034                                                                                                             |
| `err-older`            | RunFailure                                         | —                                                                                                                       |
| `err-outage`           | RunFailure                                         | S-030                                                                                                                   |
| `err-plain`            | RunFailure                                         | —                                                                                                                       |
| `err-plans`            | host dialogs                                       | —                                                                                                                       |
| `err-provider-credits` | RunFailure                                         | T-052 S-027                                                                                                             |
| `err-rate`             | RunFailure                                         | S-029 S-032                                                                                                             |
| `err-setup`            | RunFailure                                         | S-018                                                                                                                   |
| `err-starter`          | RunFailure                                         | T-052 S-025                                                                                                             |
| `err-starter-plans`    | RunFailure                                         | —                                                                                                                       |
| `err-subscription`     | RunFailure                                         | T-049 T-051 T-052 T-053 T-175 S-026 S-031 S-032                                                                         |
| `err-too-long`         | RunFailure                                         | S-024 S-046                                                                                                             |
| `err-too-many`         | RunFailure                                         | S-024                                                                                                                   |
| `msg-chip`             | EntityMentionChip                                  | T-148 T-149 T-150 T-151 T-153 T-198 T-199                                                                               |
| `msg-chip-loading`     | EntityMentionChip                                  | T-152                                                                                                                   |
| `msg-context`          | host accessory above UserTurn                      | T-016 T-221                                                                                                             |
| `msg-copied`           | MetaLine                                           | T-162 T-174                                                                                                             |
| `msg-feedback`         | TurnFeedback                                       | T-178                                                                                                                   |
| `msg-feedback-failed`  | TurnFeedback                                       | —                                                                                                                       |
| `msg-feedback-note`    | TurnFeedback                                       | T-179 T-180                                                                                                             |
| `msg-feedback-rated`   | TurnFeedback                                       | —                                                                                                                       |
| `msg-markdown`         | ChatMarkdown                                       | T-129 T-130 T-131 T-133 T-134 T-135 T-136 T-137 T-138 T-139 T-140 T-141 T-145 T-146 T-156 T-165 T-166 U-009 U-010 U-012 |
| `msg-pair`             | UserTurn + AgentTurn                               | T-017 T-019 T-040 T-041 T-132 T-171                                                                                     |
| `msg-rewind`           | host confirm dialog                                | S-057                                                                                                                   |
| `msg-rich`             | ChatMarkdown                                       | T-142 T-155 T-157 T-158 T-159 T-160 T-161 T-163 T-164                                                                   |
| `msg-suggested`        | SuggestedReplies                                   | T-183 T-184 T-185 T-186 T-187 T-200                                                                                     |
| `msg-table-expand`     | ChatTable                                          | —                                                                                                                       |
| `msg-table-wide`       | ChatTable                                          | T-142 T-143 T-144                                                                                                       |
| `msg-time-loading`     | MetaLine                                           | —                                                                                                                       |
| `msg-user-edit`        | UserTurn                                           | T-176                                                                                                                   |
| `msg-user-hover`       | UserTurn                                           | T-026 T-171 T-172 T-174 T-176 T-181                                                                                     |
| `msg-user-long`        | UserTurn                                           | T-021 T-024                                                                                                             |
| `msg-user-long-open`   | UserTurn                                           | T-022 T-023                                                                                                             |
| `q-composer`           | QuoteSelectionLayer, UserQuoteBlock                | T-020                                                                                                                   |
| `q-composer-kinds`     | QuoteSelectionLayer, UserQuoteBlock                | —                                                                                                                       |
| `q-note`               | QuoteReplyBox in QuoteNote (popover) or TouchSheet | T-197                                                                                                                   |
| `q-note-dictate`       | QuoteReplyBox, ComposerRecorder                    | —                                                                                                                       |
| `q-sent`               | QuoteSelectionLayer, UserQuoteBlock                | T-020                                                                                                                   |
| `q-sent-many`          | QuoteSelectionLayer, UserQuoteBlock                | —                                                                                                                       |
| `q-toolbar`            | QuoteSelectionLayer, UserQuoteBlock                | T-196                                                                                                                   |
| `ro-automation`        | Transcript, host notices                           | —                                                                                                                       |
| `ro-earlier-failed`    | Transcript, host notices                           | T-004                                                                                                                   |
| `ro-history-gap`       | HistoryGap                                         | U-007                                                                                                                   |
| `ro-replay`            | ReadOnlyComposerNotice                             | S-009 S-010 S-011                                                                                                       |
| `ro-shared`            | Transcript, host notices                           | T-110 T-200 S-047                                                                                                       |
| `run-fold-live`        | RunLine                                            | T-042 T-057 T-063 T-077 S-044                                                                                           |
| `run-no-clock`         | RunLine                                            | —                                                                                                                       |
| `run-resuming`         | RunLine                                            | T-059                                                                                                                   |
| `run-settled`          | RunLine                                            | T-065 T-069 T-170                                                                                                       |
| `sm-builder-empty`     | host builder hero                                  | —                                                                                                                       |
| `sm-load-failed`       | host ChatStates                                    | S-008 S-012                                                                                                             |
| `sm-load-retrying`     | host ChatStates                                    | —                                                                                                                       |
| `sm-loading`           | host ChatStates                                    | T-001 S-007                                                                                                             |
| `sm-no-access`         | host ChatNoAccess                                  | S-006                                                                                                                   |
| `sm-not-found`         | host ChatNoAccess                                  | S-005                                                                                                                   |
| `sm-sending`           | Transcript                                         | T-006 T-076 U-001 U-008                                                                                                 |
| `sm-starting`          | Transcript                                         | T-056 S-043                                                                                                             |
| `sm-thinking`          | Transcript                                         | T-042 T-057 T-063 T-064                                                                                                 |

## Coverage rows with no transcript state

| Row   | Where it is                                                                                                                          |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------ |
| T-005 | Edge fade: a rule of the scroll area (LAYOUT-05), shown on every frame with a scroll edge                                            |
| T-007 | Older turns mount on the client as you scroll, with no loading phase: nothing to draw                                                |
| T-014 | A hidden turn renders nothing: no frame                                                                                              |
| T-015 | Row spacing: a spec value (16px, 12px compact)                                                                                       |
| T-075 | Reduced motion: a spec rule (no shimmer, plain muted text)                                                                           |
| T-188 | Messages value in the trace viewer, not the chat transcript                                                                          |
| T-189 | Messages value in the trace viewer, not the chat transcript                                                                          |
| T-190 | Messages value in the trace viewer, not the chat transcript                                                                          |
| T-191 | Messages value in the trace viewer, not the chat transcript                                                                          |
| T-192 | Messages value in the trace viewer, not the chat transcript                                                                          |
| T-220 | The wakeup input kind sits in the queue above the composer: Composer page                                                            |
| T-222 | Child approvals in the dock stack: Docks board, states child, child-untitled                                                         |
| T-223 | Child approval header and owner meta: Docks board, state child                                                                       |
| T-224 | Who can answer a child approval (checking, unknown, read-only): Docks board, states child-loading, child-access-failed, child-viewer |
| T-225 | Child approval with no tool name: Docks board, state child                                                                           |
| T-226 | Child approval answered elsewhere: Docks board, state child-lost                                                                     |
| T-228 | Sessions filter menu: Sessions list, on the Child sessions sheet                                                                     |
| T-229 | Sessions list tree: Sessions list, on the Child sessions sheet                                                                       |
| T-231 | Agent sidebar: navigation, on the Child sessions sheet                                                                               |
| S-001 | Route not ready: renders nothing                                                                                                     |
| S-002 | Sign-in redirect: page level                                                                                                         |
| S-003 | Boot screen: page level                                                                                                              |
| S-004 | Offline page: service worker                                                                                                         |
| S-015 | Composer notice: Composer page                                                                                                       |
| S-016 | Composer notice: Composer page                                                                                                       |
| S-017 | Composer state: Composer page                                                                                                        |
| S-019 | Dock: Docks page                                                                                                                     |
| S-020 | Credit notice: Composer page                                                                                                         |
| S-021 | Credit notice: Composer page                                                                                                         |
| S-022 | Credit notice: Composer page                                                                                                         |
| S-048 | Read-only composer notice: Composer page                                                                                             |
| S-049 | Read-only composer notice: Composer page                                                                                             |
| S-050 | Read-only composer notice: Composer page                                                                                             |
| S-051 | Read-only composer notice: Composer page                                                                                             |
| S-052 | Read-only composer notice: Composer page                                                                                             |
| S-053 | Dock: Docks page                                                                                                                     |
| S-054 | Access pending: Composer page                                                                                                        |
| S-055 | Dock stack: Docks page                                                                                                               |
| S-056 | Approval card: Docks page                                                                                                            |
| S-058 | Light theme: every frame                                                                                                             |
| S-059 | Dark theme: the Dark board                                                                                                           |
| S-060 | Header sharing: chat header, not the transcript                                                                                      |
| S-061 | Share dialog: chat header, not the transcript                                                                                        |
| S-062 | Agent menu: chat header, not the transcript                                                                                          |
| S-063 | Shortcuts sheet: app level                                                                                                           |
| S-064 | Command palette: app level                                                                                                           |
| S-065 | Navigation marks: sidebar                                                                                                            |
| U-002 | Composer: Composer page                                                                                                              |
| U-003 | Composer: Composer page                                                                                                              |
| U-004 | Composer: Composer page                                                                                                              |
| U-013 | Code copy hover: the kit hover fill, on msg-rich                                                                                     |
| U-016 | Composer: Composer page                                                                                                              |
| U-017 | Composer: Composer page                                                                                                              |
| U-018 | Docks: Docks page                                                                                                                    |
| U-020 | Archived session: not traced in the code                                                                                             |
