import type {ComponentType} from "react"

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
 * "on_save": the footer shows Cancel and Save; edits reach the target only on Save.
 * "immediate": edits reach the target at once; there is no Save.
 */
export type ViewApply = "on_save" | "immediate"

/** A view definition. `R` is what it can hand to the view that opened it (`nav.finish`). */
export interface ViewDef<P, R = void> {
    /** Stable id that names the view in tests and logs. Never stored. Example: "agent.skill". */
    id: string
    apply: ViewApply
    /**
     * The section of the root this view belongs to ("skills"). A host that knows it
     * (`ViewStackHost.resolveSection`) draws it as the crumb after the root.
     */
    section?: string
    /** The root tab this view belongs to ("automations"), for a host that opens it from outside. */
    tab?: string
    /** A phone shows this view to read only: it gets `readOnly`, and there is no footer. */
    readOnlyOnPhone?: boolean
    /** False: no footer, for a view whose body has its own primary action. */
    actionRow?: false
    /** An "on_save" view that hands its result to the form under it: that form stays as it is. */
    keepsParents?: true
    /** The path leaves out the view under it ("Automations > Add an app trigger"). Back still goes there. */
    coversOpener?: true
    /** The path is only the level above and this view ("Model providers > OpenAI"). */
    parentCrumbOnly?: true
    /** The body. Use `lazyPaneContent`, so the code loads on first open and a failed load can retry. */
    Component: ComponentType<ViewProps<P, R>>
}

/**
 * Params carry addresses only, never display names. A view that shows one configuration item
 * puts its address at `params.item` (a `ConfigItemRef`); the stack reports it to a page that asks
 * (`ReportOpenViewItemContext`).
 */
export interface ViewProps<P, R = void> {
    params: P
    target: ViewTarget
    nav: ViewNav<R>
    /** Show the content with no edit control. Absent means editable. */
    readOnly?: boolean
}

/** Opens a child view; `onResult` gets what it hands back with `nav.finish`. */
export type ViewPush = <C, CR = void>(
    view: ViewDef<C, CR>,
    params: C,
    target: ViewTarget,
    onResult?: (result: CR) => void,
) => Promise<boolean>

/** What a view can ask of its stack. */
export interface ViewNav<R = void> {
    /**
     * Open a child view with its own target (most children pass the parent's target). Null at
     * `MAX_DEPTH`. A child with its own form (`apply: "on_save"`) opens only after the person saved
     * or discarded the edits under it. An "immediate" child is a picker and opens over them, and so
     * does a child with `keepsParents`.
     */
    push: ViewPush | null
    /**
     * Put another view in this view's place, at the same depth (guarded like back). For a picker
     * whose choice is the next step.
     */
    replace: <C, CR>(view: ViewDef<C, CR>, params: C, target: ViewTarget) => Promise<boolean>
    /** Hands a value to the view that opened this one, and leaves without a question. */
    finish: (result: R) => void
    /** Guarded back: asks first when this view's form is dirty. */
    back: () => Promise<boolean>
    /** Cancel: discards the local form without asking, then goes back. */
    cancel: () => void
    /**
     * This view's Save, for a view that draws its own Save inside the body
     * (`actionRow: false`): the same guarded save, and the view leaves when it lands.
     */
    save: () => Promise<void>
}

/**
 * What a view's save answers: true when the edits landed, false when they did not, "stay" when
 * one step of a form with several steps worked and the view stays open.
 */
export type ViewSaveResult = boolean | "stay"

/** A step inside a view (`useViewStep`): a last crumb of its own, and what Back does on it. */
export interface ViewInnerStep {
    title: string
    onBack: () => void
}

/** What an "on_save" view reports with `useViewForm`. An "immediate" view has no form. */
export interface ViewForm {
    /**
     * True only when the form differs from what the view loaded. Opening a view and leaving it
     * with no change, or with a change undone, must not count: leaving a dirty form asks.
     */
    dirty: boolean
    /** Why Save cannot run, or null: its tooltip (on a phone a line), and the leave dialog. */
    blocked: string | null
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
    /** The line of the unsaved-changes dialog, in place of "your changes to {title} are lost". */
    leaveDescription?: string
    /** The Save button's label when the view names its action (for example "Connect"). */
    saveLabel?: string
    /** The toast after a Save that did not land. */
    saveErrorText?: string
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
    /** The unsaved-changes dialog's title, in place of the generic one. */
    leaveTitle?: string
    /** `false`: the unsaved-changes dialog offers only Keep editing and Discard. */
    leaveCanSave?: false
    /**
     * The step waits for something outside the pane (a sign-in window): Save spins and is off, and
     * the rest stays on. It is not a save that runs.
     */
    busy?: true
    /** Save stays enabled while the form is clean (a "Done" that only closes). */
    saveWhenClean?: true
    /** `false`: the view stays open after its Save lands. "Save changes" in the dialog still leaves. */
    closeOnSave?: false
}

/** For the container's root and for the container itself. */
export interface ViewStack {
    /** Clear the stack and show one view at depth 1. Resolves false when the person kept editing. */
    open: <P, R>(view: ViewDef<P, R>, params: P, target: ViewTarget) => Promise<boolean>
    /** Leave every view. Resolves false when the person chose "Keep editing". */
    closeAll: () => Promise<boolean>
    /** What Escape does: a step inside the top view goes back, else the top view does, guarded. Resolves true at the root. */
    back: () => Promise<boolean>
    /** True while any view has a dirty form or a save in flight. A picker on top does not hide a dirty parent. */
    dirty: boolean
    /** Number of open views, 0 at the root. */
    depth: number
    /** The top view's title. Null at the root, and while the title loads. */
    title: string | null
}

/** One view to show, with the target it writes. */
export interface ViewRequest<P = unknown> {
    view: ViewDef<P>
    params: P
    target: ViewTarget
}

/** The crumb of a section. `onSelect` runs once the views are left (it scrolls to the section). */
export interface ViewSectionCrumb {
    title: string
    onSelect: () => void
}
