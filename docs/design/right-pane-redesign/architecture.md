# Right pane: one pane system

The right pane has one shell, one view stack and one renderer per view kind. Every host uses
them. `state-map.md` lists every state on the design board and the component that draws it.

## Which rule wins

1. The decisions in the task brief (listed below).
2. The drawn boards: Stack, AppScreen and Play, then the state frames. Where frames differ, what
   most of them draw wins.
3. The Spec board, only for what a frame cannot draw: motion, keys, focus, screen readers,
   permissions, and when something shows.

### Decisions from the brief

- Views open inside the pane, over the list, with a back button and a breadcrumb. No drawers and
  no side sheets. One 760px column at every width.
- The Agent, Automations, Channels and Access segmented tabs show only at the Configuration root.
- One section order: Model, Instructions, Integrations, MCP servers, Skills, Secrets, Subagents,
  Volumes, Permissions, Advanced. No folded sections and no counts.
- An empty section is one line of help text with the section icon, and no button.
- Scope is one pattern: a ChoiceSwitch with Only me, Project and Organization, and a chip in rows.
- No "Unsaved changes" footer text. Save turns on when there are changes. The tab shows a dot
  where its × goes.
- A busy button shows a spinner and keeps its idle width. An error is one short line with Retry.
  A failed save uses the toast. Skeletons have the shape of the loaded rows.
- Instructions is a full-width rich-text editor. Skill files use a file tree. No Source view, no
  expand button, no "Hide from prompt".
- "+ New" is a ghost button. "Create with AI" is the first New skill option. Removing a subagent
  uses an Undo toast. "Advanced" is a disclosure line with a caret. "Create new …" is the last
  menu row.
- The name is "MCP servers". A Builder conversation is a "chat".
- Phone (below 640px): 44px buttons and rows, 40px icon hit areas, 16px input text, full-width
  footer buttons. A narrow desktop pane takes the phone layout for size only.

### Where the code differs from a frame

A decision from the brief wins over a frame, and so does what most frames draw. Each choice has one
place in the code.

| Subject | Built, and why | Frames that differ | Where |
|---|---|---|---|
| Back button | Before the breadcrumb, a decision | The frames have the breadcrumb only | `PaneViewHeader` |
| Agent tab in the Builder | Six segments | Four segments | the segment list of the Builder host |
| Full screen at 320px | In the bar, as in 27 frames | R-kit-003: in ··· | `PaneBar` |
| A question whose action failed | A banner under the description, as in 7 frames. The top edge stays, the buttons move down | None for a question. The leave dialog says it in the description's place (R-frame-036); one automation frame draws a banner there | `PaneDialog`, prop `failure`; `UnsavedChangesDialog` |
| A failed row's second line | Destructive text and an icon at the end, as in 2 of 3 frames | R-kit-031: muted text | `ListRow` |
| Scope chip in a row | An icon and the word, kept as it was | Most frames draw the word only | `ScopeChip` |
| Hover on a row with a badge or a value | The buttons and the caret take its place, so nothing moves | None. A scope chip that can change stays, as it opens a popover | `ListRow` |
| Built-in skill row | Tag "Agenta" | A lock | `SkillsSection` |
| A view that did not load | A centred block: Mark, title with no final period, one button (the brief names it Retry) | R-c4-005, R-c4-074, R-c4-092, R-c5-056, R-c5-139, R-c5-156: a red banner line with a period | `ErrorBlock` |
| Agent Automations page | The brief and R-wide-006 win for the frame: one 760px column, a ghost "+ New", the pane's list | R-c5-153 to R-c5-162: a solid "New automation"; their search, Filter menu, cards and last run are kept | `AutomationList`, prop `page` |
| × on dialogs | A pane confirm dialog has none. A form dialog (secret, volume, rename agent, provider, MCP server) has one, so all forms look the same | R-c3-144: a volume form with no × | `PaneConfirmDialog`, `PaneDialogFrame` |
| Scope choices on a phone | The brief wins: stacked | R-c6-161: side by side | `ScopeSwitch` |
| A page of the app catalog that did not load | The brief wins: the list stops and shows one line with Retry | R-c2-083: the list stops and says nothing | `useCatalogPages` |
| Integration accounts that did not load | The brief wins: one line with Retry | R-c2-033: a skeleton that stays | `IntegrationAccountBlock` |
| Rows of the configuration while only their names load | R-c2-004, R-c2-010 and R-c2-122 win: the row stays, opens and can be removed, with a skeleton Mark and its stored name (an app's readable slug, a server's `prefix_`, a subagent's saved name). With nothing readable stored, a bar takes the title's place; a raw id never shows. The loaded name and Mark fade in | R-c1-224: skeleton rows, only while the configuration itself loads | `ListRow`, prop `nameLoading` |
| "Set permissions" of a server that needs repair | On for a saved connection, also with a problem. Off with no connection, unsaved changes, a reserved prefix, read only, or an expired sign-in | R-c3-039 draws it off for the expired sign-in, R-c3-042 opens it | `McpRepairViewBody` |
| Read-only agent with no integrations or MCP servers | The empty section stays | R-c2-007 and R-c2-121 disagree | `IntegrationsSection`, `AgentMcpSection` |

### Decisions made while mapping

- **Sizes.** Sizes have two files: `composed/layout/part-metrics.ts` (rows, labels, groups) and
  `shell/pane/pane-metrics.ts` (bar, tabs, header, body, footer). Regular uses the sizes of the
  boards. Phone and narrow use the phone sizes (`data-part-size="phone"`). Input patterns differ: only the phone
  gets sheets and touch.
- **Pane width.** 400px by default, 320px at least. In a narrow window it stays docked at 320px.
  The session column keeps 360px at least.
- **Phone edge.** The pane is a phone view below 640px of window width. Other screens keep their edge.
- **Section crumb.** A view names its section (`ViewDef.section`), so the path reads
  "Agent > Integrations > Zendesk". The section crumb goes back to the root, at that section.
- **Depth.** The stack allows three views ("Automations > Weekday digest > Run history > Run").
- **Playground tabs.** × closes a tab, and the last × closes the pane. "+" is always there and lists
  every item; one that is open already comes to the front.
- **Save status.** The bar shows Saving, or "Not saved" with Retry. A failed save also raises one
  toast, pinned until a save works. Nothing shows at rest.
- **Items with no view of their own** (plain function tools) get rows in Integrations. The rows open
  one form view made from the item's schema. It has no create mode, because no menu adds such an item.
- **Version history** is a pane view: the list, then the changes of one version.
- **Agent menu** (···) sits beside Ask on the Configuration page.
- **"Advanced"** is a row on the Agent tab that opens a view, and a disclosure line inside a form.
- **Leave dialog.** The save button uses the view's own label when it has one. Why Save
  is off, or did not work, takes the description's place. The × keeps editing. A sheet has no ×: a
  swipe down keeps editing.
- **Failed row action.** A toast with Retry. A failed load is an error row or an error view.
- **"Only me" on an agent's account** keeps today's meaning: each person uses their own account.
- **Read-only.** Secrets and Volumes keep the help line. Skills and Subagents show the label only.
- **Attach a new secret.** When the vault saved the secret and the attach failed, Retry attaches the
  saved secret. It never makes a second one.
- **Built-in skills** open read only, or their view has no way in.
- **Upload into a skill** is in the ··· menu of the skill view.
- **Create with AI** writes a starter text in the chat of the agent being configured: the session's
  own composer, or a new session from the Configuration page. On the Builder page it is the Builder
  chat. The boards still name the Builder here.
- **"+" on an automation group** adds the kind of its own group. Rows keep ··· on the phone.
- **Outside the pane** (chat cards, onboarding, wallet) a view opens in the pane when the page has
  one, else in the one shared host. No other drawer stays.
- **Not built.** The privacy control in the Playground top bar (R-c6-192 to R-c6-196): the app mounts
  it nowhere, so it is deleted.

## Where the focus goes

`focusKeeper.ts` is the one place that keeps the focus in a pane and on a page (`PaneShell`,
`PanePage`). A screen adds nothing of its own. The Spec is silent on these cases.

- **A control goes away with its row** (Remove, Add, a confirmed question): the next row, else the
  row before, else the "+" of the section, else a row of another list in the view, else the view.
- **A control goes away and its row stays:** the row's first control.
- **A control is off for a while** (it saves): the view has the focus, and the control gets it back.
  Another row does not take it, because the next Enter would act there.
- **A screen takes the place of another** (a phone section): the new screen. Back: the row with the
  same `data-focus-key`.
- **A view closes:** what opened it, also a button in the page's own header, else the view under it.
- **An item is a page of its own** (Automations): back on the list, `focusName` of `PanePage` finds
  the `data-focus-key` that opened it.
- **"Clear search":** the search field (`ClearSearchButton`, or `clearSearch` of `EmptyBlock`).
- **The person works outside the pane:** nothing moves.

`useClaimsPageFocus` is for one other moment: the pane closes over a page that wants the focus.

## Layers

| Layer | Package | Holds |
|---|---|---|
| Shell | `@agenta/ui/pane` (`src/shell/pane`) | `PaneShell`, `PaneBar`, `PaneTabStrip`, `PaneViewHeader`, `PaneBody`, `PaneFooter`, `PaneToaster`, `UnsavedChangesDialog`, `PaneFeatures`, `PaneLayout` |
| View stack | `@agenta/ui/view-stack` | `ViewStackHost`, `defineView`, `useViewForm`, the guards. One chrome: `PaneViewChrome`. `hostActions`: the page's own actions, once per host, after the icons of each open view. Only Ask Builder is there (`usePageAskActions`), on windows from 1024px; the pane and the Builder tabs give none. What acts on the root (Filter, List/Cards, "+ New", the agent's ···) stays with the root |
| Shared parts | `@agenta/ui/composed` | `ListGroup`, `GroupLabel`, `ListRow`, `EmptyRow`, `EmptyBlock`, `ErrorBlock`, `Banner`, `ScopeSwitch`, `ScopeChip`, `FileTree`, `Disclosure`, `LoadingButton`, row skeletons |
| Areas | `@agenta/entity-ui`, `skills-ui`, `automation-ui`, `settings-ui` | One view definition and one body per view kind |
| Hosts | `web/mobile` | Playground pane, Builder page pane, Settings, agent pages, phone |

## The core types

```ts
/** Where the pane is drawn. The host sets it; nothing below measures the window again. */
export type PaneLayout =
    | {kind: "docked"; size: "regular" | "narrow"}   // narrow: under 360px of pane width
    | {kind: "page"}                                  // full screen, or the agent pages
    | {kind: "phone"}                                 // compact window: bottom sheets, touch

/** Every feature of the pane that a host can turn off. All default to true. */
export interface PaneFeatures {
    createWithAi: boolean
    scopeChip: boolean
    fileTree: boolean
    wideLayout: boolean
    phoneLayout: boolean
    fullScreen: boolean
    addTab: boolean
    followBuilder: boolean
    undoRemove: boolean
}

export type PaneTabStatus = "idle" | "loading" | "dirty"

export interface PaneTab<Id extends string = string> {
    id: Id
    label: string
    mark?: ReactNode
    status: PaneTabStatus
    /** A short state after the label ("Changed by the builder"). */
    badge?: string
    closable: boolean
    tooltip?: {title: string; detail?: string}
}

/** The pane bar's save status. "saved" is the rest state and draws nothing. */
export type PaneSaveStatus =
    | {kind: "saved"}
    | {kind: "saving"}
    | {kind: "failed"; reason: string; onRetry: () => void}

/** A view's data. A view never holds two booleans for one load. */
export type PaneLoad<T> =
    | {kind: "loading"}
    | {kind: "error"; title: string; onRetry: () => void}
    | {kind: "ready"; value: T}
```

Rules:

- `usePaneFeatures()` is the only way to read a switch. A switch that is off removes the control
  and its code path; it never disables it.
- Size follows the layout (`size`, `phone`). Input patterns follow the pointer
  (`@media (hover: none)`), except bottom sheets, which only `kind: "phone"` uses.
- `ScopeLevel` is `"me" | "project" | "organization"`. Each surface passes the levels it allows.
  API words (owner, user, private) stop at the caller.
- A row is one `ListRow`. Its right side is a union: none, value, badge, switch, action, busy,
  error or locked. Two of them never show together unless the type says so.

## Motion

All values come from the theme variables. Reduced motion keeps the opacity change only.

| Motion | Value |
|---|---|
| Open a view | Fade and 4px from the right, 200ms, ease-out |
| Back | Fade and 4px from the left, 120ms |
| Switch a tab | Body crossfade 120ms; the segmented thumb slides 200ms |
| Open the docked pane | Width 200ms ease-out; the content keeps its final width |
| Close the pane | 120ms ease-in |
| Menu or popover | Fade and 4px from the trigger, 120ms; closes with a fade |
| Dialog | Fade and scale 0.98 to 1, 200ms |
| Bottom sheet | From the bottom edge, 200ms |
| Toast | Up 8px and fade 200ms; leaves in 120ms |
| Group or row height | 200ms; the caret turns 90 degrees |
| Skeleton | Opacity 1 to 0.6 over 1.2s; crossfade to content 120ms |

## Channels

`useChannelPanel` (`@agenta/settings-ui`) keeps the stack of channel views and gives the host the
path, the actions and the ··· rows. A view sets them with `useChannelViewChrome`; a level inside a
view (a connect step, Advanced, Add channels) is its `step`. The agent's Channels tab and page draw
them with `PaneInnerView`; Settings > Channels and the agent overview draw them in a sheet.
`connect/` has one file per platform, `manage/` one file per section and one hook per kind of state.

## Not in this change

The content of the Files pane has its own board page. The new shell shows it; its body does not
change. The abandoned `/m` pages are not touched.
