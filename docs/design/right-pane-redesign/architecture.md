# Right pane: one pane system

The right pane has one shell, one view stack and one renderer per view kind. Every host uses
them. `state-map.md` lists every state on the design board and the component that draws it.

## Which rule wins

1. The decisions in the task brief (listed below).
2. The Spec board (`Redesign_RightPane_Spec`). A later "Settled" section wins over an earlier one.
3. The state boards, the shared-part boards and the motion board.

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

### Where the Spec board and the state boards disagree

The brief says that the Spec wins, so the code follows the Spec. Each choice has one place in the
code, so a change of mind is one edit.

| Subject | Spec (built) | State boards | Where |
|---|---|---|---|
| Marks on the Playground tabs | None | A mark on each tab | the tab list of the Playground host |
| Narrow window | The pane floats over the page with a scrim | The pane stays docked at 320px | `paneMode` |
| Unsaved dialog | Keep editing, Discard, Save changes. Skill create has Discard only | ×, Discard, Save changes | `UnsavedChangesDialog` |
| Error inside a dialog | A destructive banner at the top of the dialog body, under the title and description. The top edge stays, the buttons move down. The reason why Save is off is not an error: it takes the description's place | R-frame-036: plain text in the description's place | `PaneDialog`, prop `failure` |
| Sizes | Bar 44, view header 44, tab 28, row 36 and 48, footer 52, 1px borders | Bar 48, tab 30, row 40 and 52, 0.5px borders | `pane-metrics.ts`, `part-metrics.ts` |
| Breadcrumb | Back button and "/" | Chevrons, no back button | `PaneViewHeader` |
| Caret on a row that opens | Always | On hover only | `ListRow` |
| Agent tab in the Builder | Six segments | Four segments | the segment list of the Builder host |
| Toast | Always has a × | No × when it has an action | `PaneToaster` |
| Built-in skill row | Tag "Agenta" | A lock | `SkillsSection` |
| A view that did not load | A centred block: Mark, title with no final period, one button (the brief names it Retry) | R-c5-056, R-c5-139: a red banner line with a period | `ErrorBlock` |
| Agent Automations page | Silent. The brief and R-wide-006 win for the frame: one 760px column, a ghost "+ New", the pane's list | R-c5-153 to R-c5-162: a solid "New automation"; their search, Filter menu, cards and last run are kept | `AutomationList`, prop `page` |
| × on dialogs | Silent. A pane confirm dialog has none. A form dialog (secret, volume, rename agent, provider, MCP server) has one, so all forms look the same | R-c3-144: a volume form with no × | `PaneConfirmDialog`, `PaneDialogFrame` |
| Scope choices on a phone | Silent. The brief wins: stacked | R-c6-161: side by side | `ScopeSwitch` |
| A page of the app catalog that did not load | Silent. The brief wins: the list stops and shows one line with Retry | R-c2-083: the list stops and says nothing | `useCatalogPages` |
| Integration accounts that did not load | Silent. The brief wins: one line with Retry | R-c2-033: a skeleton that stays | `IntegrationAccountBlock` |
| Read-only agent with no integrations or MCP servers | Silent. The empty section stays | R-c2-007 and R-c2-121 disagree | `IntegrationsSection`, `AgentMcpSection` |

### Decisions made while mapping

- **Sizes.** Sizes have two files: `composed/layout/part-metrics.ts` (rows, labels, groups) and
  `shell/pane/pane-metrics.ts` (bar, tabs, header, body, footer). Regular uses the Spec sizes. Phone
  and narrow use the phone sizes (`data-part-size="phone"`). Input patterns differ: only the phone
  gets sheets and touch.
- **Pane width.** 400px by default, 320px at least. The session column keeps 360px at least.
- **Phone edge.** The pane is a phone view below 640px of window width. Other screens keep their edge.
- **Section crumb.** A view names its section (`ViewDef.section`), so the path reads
  "Agent / Integrations / Zendesk". The section crumb goes back to the root, at that section.
- **Depth.** The stack allows three views ("Automations / Weekday digest / Run history / Run").
- **Playground tabs.** × closes a tab, "+" lists the ones that are closed, and the last × closes
  the pane.
- **Save status.** The bar shows Saving, or "Not saved" with Retry. A failed save also raises one
  toast, pinned until a save works. Nothing shows at rest.
- **Items with no view of their own** (plain function tools) get rows in Integrations. The rows open
  one form view made from the item's schema. It has no create mode, because no menu adds such an item.
- **Version history** is a pane view: the list, then the changes of one version.
- **Agent menu** (···) sits beside Ask on the Configuration page.
- **"Advanced"** is a row on the Agent tab that opens a view, and a disclosure line inside a form.
- **Leave dialog.** The save button uses the view's own label when it has one. It names why Save is
  off. The dialog has no ×.
- **Failed row action.** A toast with Retry. A failed load is an error row or an error view.
- **"Only me" on an agent's account** keeps today's meaning: each person uses their own account.
- **Read-only.** Secrets and Volumes keep the help line. Skills and Subagents show the label only.
- **Attach a new secret.** When the vault saved the secret and the attach failed, Retry attaches the
  saved secret. It never makes a second one.
- **Built-in skills** open read only, or their view has no way in.
- **Upload into a skill** is in the ··· menu of the skill view.
- **Create with AI** opens the Builder chat with a starter text.
- **"+" on an automation group** adds the kind of its own group. Rows keep ··· on the phone.
- **Outside the pane** (chat cards, onboarding, wallet) a view opens in the pane when the page has
  one, else in the one shared host. No other drawer stays.
- **Not built.** The privacy control in the Playground top bar (R-c6-192 to R-c6-196): the app mounts
  it nowhere, so it is deleted.

## Layers

| Layer | Package | Holds |
|---|---|---|
| Shell | `@agenta/ui/pane` (`src/shell/pane`) | `PaneShell`, `PaneBar`, `PaneTabStrip`, `PaneViewHeader`, `PaneBody`, `PaneFooter`, `PaneToaster`, `UnsavedChangesDialog`, `PaneFeatures`, `PaneLayout` |
| View stack | `@agenta/ui/view-stack` | `ViewStackHost`, `defineView`, `useViewForm`, the guards. One chrome: `PaneViewChrome` |
| Shared parts | `@agenta/ui/composed` | `ListGroup`, `GroupLabel`, `ListRow`, `EmptyRow`, `EmptyBlock`, `ErrorBlock`, `Banner`, `ScopeSwitch`, `ScopeChip`, `FileTree`, `Disclosure`, `LoadingButton`, row skeletons |
| Areas | `@agenta/entity-ui`, `skills-ui`, `automation-ui`, `settings-ui` | One view definition and one body per view kind |
| Hosts | `web/mobile` | Playground pane, Builder page pane, Settings, agent pages, phone |

## The core types

```ts
/** Where the pane is drawn. The host sets it; nothing below measures the window again. */
export type PaneLayout =
    | {kind: "docked"; size: "regular" | "narrow"}   // narrow: under 360px of pane width
    | {kind: "floating"; size: "regular" | "narrow"}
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

## Not in this change

The content of the Channels tab and of the Files pane has its own board pages. Both are shown by
the new shell; their bodies do not change. The abandoned `/m` pages are not touched.
