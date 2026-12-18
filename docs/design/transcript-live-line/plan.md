# Transcript: live line, session cards, entity chips, jump button

Design: the "Agent transcript — running signal and child sessions" canvas (boards Main, Pane,
Cards, S1–S5). This plan builds only what the canvas decided. Anything not listed here is out of
scope.

## What changes

| # | Part | Where | Design board |
|---|---|---|---|
| 1 | Split the live line: the activity header keeps the loader, `Working · N steps · clock`; the live text moves to the end of the turn as a shimmering line with no loader and no caret | `packages/agenta-chat` `ActivityTimeline`, `mobile` `TurnRow` | Main, S3, S4 |
| 2 | Session card for each `start_session` call, in every chat, states from the parent's own facts | `mobile/src/features/chat` (moved from `builder-page`) | Main, Pane, Cards, S4 |
| 3 | Entity chips for links to an agent, skill, automation or session page, with a hover card | `mobile/src/features/chat` link resolver | S1 |
| 4 | Round jump-to-latest button with the loader while the turn runs, a down arrow after | `@agenta/ui` `ChatJumpToLatest`, `LiveConversation`, `ChatScreen` | S2a, S2b |

Unchanged on purpose: the activity fold and its steps, the cold start line (S5), the approval
dock (S3), the composer, `AgentActivityDots`, every kit primitive.

## 1. Live line split

- `ActivityTimeline` gets one optional prop, `tailTarget: HTMLElement | null`. A host that passes
  it opts into the split. Hosts that do not (`EmbedTurn`, `MessagesValue`, `PendingTurn`,
  stories) keep today's single line.
- With `tailTarget`, live, and at least one step:
  - Header: `AgentActivityDots` (format of the current line) + `Working · {count} steps · {clock}`.
  - Parked on the reader: `WaitingGlyph` + `Waiting for you · {count} steps`. No clock, as today.
  - Tail (portal into `tailTarget`): the line text from today's logic (`SwapLabel`, shimmer), no
    clock, no loader, no caret. Parked: the static `Waiting for you`, no shimmer.
- Before the first step: unchanged (one header line with the stage word).
- Settled: unchanged (`Worked for … · N steps`, failure label). The tail renders nothing.
- `TurnRow` renders an empty tail slot as the last child of the assistant column and passes it.
- New copy: `chat.activity.stepCount_one/_other` in all 7 languages.

## 2. Session card

- Data: generalize `useBuilderTestSessions` / `builderTestSessions.ts` into
  `useChildSessions` / `childSessions.ts` in `features/chat` (same query, same polling). The
  builder keeps its `onView` (right pane); other chats open the session page.
- Card (`ChildSessionCard.tsx`): one row, 44 px, `secondary` fill, 8 px radius, `accent` hover:
  `Chats` icon, session name, `· {agent}` muted, status, caret. The whole row is one button.
- Status from the parent's facts only: call pending → `Started`; running or paused → `Waiting for
  reply`; completed → `Replied` (check); failed or lost → `Failed` (destructive); cancelled →
  `Stopped`. No spinner, no child live verb.
- States: loading (session row not read yet) → skeleton row; read error → name falls back to the
  existing "Update from another session" copy, status still shown.
- Replaces the `TestSessionMention` pills (`TurnTestSessionCards` renders cards). Child update
  rows for a session with a card stay hidden, as today.

## 3. Entity chips

- The agent writes app URLs (the API already returns `url` for agents). A link whose href is a
  same-origin, same-project page of an agent, skill, automation or session renders as a chip
  instead of an underlined link.
- Chip: inline, 20 px, `secondary` fill, 4 px radius, 13 px medium, the product icon (robot,
  compass, lightning, chats). Click: the builder pane opens an agent as today; otherwise the page.
- Hover card (`HoverCard`, 300 ms, like `ReferenceChip`): `IconTile`, kind, name, description,
  `Open …`. Loading → skeleton lines; error → the name from the link text and "Could not load
  the details".
- Gap: the API returns URLs only for agents today, so skill, automation and session chips appear
  only when the agent writes such a link. Returning URLs for them is an API follow-up.

## 4. Jump button

- Re-wire `useTranscriptAutoScroll`'s `showJump` / `jumpToLatest` in `LiveConversation` (it was
  removed in `5cc46b7099`; the gate rules in `jumpToLatest.ts` still apply).
- `ChatJumpToLatest` becomes the round icon button: kit `Button` `variant="outline"`
  `size="icon"`, the existing elevated surface classes, `AgentActivityDots` while running,
  `ArrowDown` after. Label stays `ui.chatActions.jumpToLatestMessage`.

## Proof

Before/after screenshots from the local app for each part. Tests: header/tail split
(`activityTimeline.test.tsx`), status mapping (`childSessions`), entity link matching. Tests,
lint and type checks run only with the user's approval.

## Commits (one branch: `feat/transcript-live-line`)

1. Live line split + copy. 2. Session card. 3. Entity chips. 4. Jump button. 5. Review cleanup.
