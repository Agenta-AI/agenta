import type {ComponentType, ReactNode} from "react"

/** The address of one configuration item. Same shape as the target segment of a builder operation. */
export interface ConfigItemRef {
    list: "tools" | "mcps" | "skills" | "files"
    key: string
}

/** Where a view writes. Explicit, never inferred from an optional id. */
export type ViewTarget =
    /** Writes the agent draft; auto-save then saves it as a new version. */
    | {kind: "agent_draft"; revisionId: string}
    /** Writes a project resource on the server. */
    | {kind: "project"}

/**
 * "on_save": the chrome shows Cancel and Save; edits reach the target only on Save.
 * "immediate": edits reach the target at once; the chrome shows Done.
 */
export type ViewApply = "on_save" | "immediate"

/** A view definition. A module exports it; nothing registers it globally. */
export interface ViewDef<P> {
    /** Stable id that names the view in tests and logs. Never stored. Example: "agent.skill". */
    id: string
    apply: ViewApply
    /** A drawer container opens this view at its wide width (an editor). */
    wide?: boolean
    /**
     * A phone container shows this view to read only: it passes `readOnly`, and the chrome shows
     * no Cancel, Save or Done. For views whose editing needs a desktop (long text, technical forms).
     */
    readOnlyOnPhone?: boolean
    /**
     * False: the chrome draws no action row (no Done) for this view. For a picker whose body
     * carries its own primary action at the bottom, such as the Model providers list. Absent
     * keeps the row.
     */
    actionRow?: false
    /** The body. Use a `next/dynamic` component so the code loads on first open. */
    Component: ComponentType<ViewProps<P>>
}

/**
 * Params carry addresses only, never display names. A view that shows one configuration item
 * puts its address at `params.item` (a `ConfigItemRef`); the stack reports it to a page that asks
 * (`ReportOpenViewItemContext`).
 */
export interface ViewProps<P> {
    params: P
    target: ViewTarget
    nav: ViewNav
    /**
     * The container shows this view to read only (a phone container, for a view with
     * `readOnlyOnPhone`). The view shows its content with no edit control and no sentence about
     * editing elsewhere. Absent means editable.
     */
    readOnly?: boolean
}

/** What a view can ask of its stack. */
export interface ViewNav {
    depth: 1 | 2
    /**
     * Open a child view with its own target (most children pass the parent's target). Null at
     * depth 2: two levels at most. A child with its own form (`apply: "on_save"`) opens only after
     * the person saved or discarded the parent's edits; an "immediate" child is a picker and
     * opens over the dirty parent.
     */
    push: (<C>(view: ViewDef<C>, params: C, target: ViewTarget) => Promise<boolean>) | null
    /**
     * Put another view in this view's place, at the same depth (guarded like back). For a picker
     * whose choice is the next step: the crumb shows the new view, and its Save or Back returns
     * to this view's parent. A new view with a form needs a clean parent, as with `push`.
     */
    replace: <C>(view: ViewDef<C>, params: C, target: ViewTarget) => Promise<boolean>
    /** Guarded back: asks first when this view's form is dirty. */
    back: () => Promise<boolean>
    /** Cancel: discards the local form without asking, then goes back. */
    cancel: () => void
    /**
     * The action row's Save, for a view that draws its own Save inside the body
     * (`actionRow: false`): the same guarded save, and the view leaves when it lands.
     */
    save: () => Promise<void>
}

/**
 * What a view's save answers: true when the edits landed, false when they did not, "stay" when
 * one step of a form with several steps worked and the view stays open.
 */
export type ViewSaveResult = boolean | "stay"

/** What an "on_save" view reports. An "immediate" view reports nothing. */
export interface ViewForm {
    /**
     * True only when the form differs from what the view loaded. Opening a view and leaving it
     * with no change, or with a change undone, must not count: leaving a dirty form asks.
     */
    dirty: boolean
    valid: boolean
    /**
     * Write the edits. Resolve true on success. From Save the stack then goes back; before a
     * child form opens, the view mounts again from the saved data. Resolve false on failure.
     *
     * Resolve "stay" for a step of a form with several steps: the step worked and the view stays
     * open, with no failure text. Resolve "stay" too when the form refuses a save for its own field
     * errors: they say what is wrong, so the stack adds no failure line next to them. A view that leaves by itself later (the last step ends outside
     * the Save press) calls `nav.cancel()`. From the unsaved-changes dialog, "stay" keeps the
     * person on the view, as "Keep editing" does.
     */
    save: () => Promise<ViewSaveResult>
    /** Text of the unsaved-changes dialog for this view (it names what Save writes). */
    leaveDescription?: string
    /** Why Save is disabled while the form is invalid ("Add a client ID"), as Save's tooltip. */
    invalidReason?: string
    /** The Save button's label when the view names its action (for example "Connect"). */
    saveLabel?: string
    /** The Save button's label while the save runs (for example "Checking…"). */
    savingLabel?: string
    /**
     * `false`: no action row for now, for a step whose own controls go on (a choice of cards).
     * Leave it out to keep the view's row.
     */
    actionRow?: false
    /**
     * What the row's Cancel does for now, in place of leaving the view: a step inside the view
     * that Cancel closes (an upload step goes back to the file).
     */
    cancel?: () => void
    /** What the header's Back does for now: a step inside the view goes to the step before. */
    back?: () => void
    /** The name of the step that `back` returns to, for the phone's back label. */
    backTitle?: string
    /** The unsaved-changes dialog's title, in place of the generic one. */
    leaveTitle?: string
    /** `false`: the unsaved-changes dialog offers only Keep editing and Discard. */
    leaveCanSave?: false
    /** Save stays enabled while the form is clean (a "Done" that only closes). */
    saveWhenClean?: true
    /** `false`: the view stays open after its Save lands. "Save changes" in the dialog still leaves. */
    closeOnSave?: false
}

/** For the container's root and for the container itself. */
export interface ViewStack {
    /** Clear the stack and show one view at depth 1. Resolves false when the person kept editing. */
    open: <P>(view: ViewDef<P>, params: P, target: ViewTarget) => Promise<boolean>
    /** Leave every view. Resolves false when the person chose "Keep editing". */
    closeAll: () => Promise<boolean>
    /** Guarded back one level from the top view (what Escape does). Resolves true at the root. */
    back: () => Promise<boolean>
    /** True while any view has a dirty form or a save in flight. A picker on top does not hide a dirty parent. */
    dirty: boolean
    /** Number of open views, 0 at the root. */
    depth: 0 | 1 | 2
}

/** The top view's form as the chrome draws it. */
export type ViewChromeForm = ViewForm & {
    saving: boolean
    /** The last Save of this view failed; the view stays open with its edits. */
    saveFailed: boolean
}

/** What a container draws around the open views. */
export interface ViewChromeProps {
    /** The root crumb first (when the container names its root), then one crumb per view. */
    crumbs: {title: string; onSelect?: () => void}[]
    apply: ViewApply
    /**
     * The chrome draws no action row: the top view is shown to read only, or it asks for none
     * (`ViewDef.actionRow: false`).
     */
    hideActionRow: boolean
    /** The top view is on a step after its first (`ViewForm.back`): the header shows Back. */
    showBack?: boolean
    form: ViewChromeForm | null
    /** The slot at the left of the action row, where the top view's `ViewFooterStart` renders. */
    footerStartRef: (element: HTMLElement | null) => void
    /** The slot at the end of the header, before Widen and Close, for the top view's tools. */
    headerEndRef?: (element: HTMLElement | null) => void
    /** Guarded back one level. */
    onBack: () => void
    /** Discard the top view's form and go back one level, without a question. */
    onCancel: () => void
    /** Save the top view's form: ignored while a save runs; goes back one level on true. */
    onSave: () => void
    children: ReactNode
}
