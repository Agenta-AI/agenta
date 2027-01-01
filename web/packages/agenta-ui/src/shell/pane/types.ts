import type {ReactNode} from "react"

import type {RowMenuItem} from "../../composed/controls/row-menu"

/** "narrow": under 360px of pane width. It takes the phone sizes, and none of the phone's sheets. */
export type PaneSize = "regular" | "narrow"

/** Where the pane is drawn. Nothing below the frame measures the window again. */
export type PaneLayout =
    | {kind: "docked"; size: PaneSize}
    /** Full screen, or an agent page. */
    | {kind: "page"}
    /** A window under 640px: bottom sheets and touch. */
    | {kind: "phone"}

export type PaneKind = PaneLayout["kind"]

export type PaneTabStatus = "idle" | "loading" | "dirty"

export interface PaneTab<Id extends string = string> {
    id: Id
    label: string
    /** A 16px Mark, before the label. */
    mark?: ReactNode
    /** "dirty": a dot takes the place of the ×. "loading": the label is a skeleton. */
    status: PaneTabStatus
    /** A short state after the label ("Changed by the builder"). */
    badge?: string
    closable: boolean
    /** Default: the label, when it is cut. */
    tooltip?: {title: string; detail?: string}
}

/** The bar's save status. "saved" is the rest state and draws nothing. */
export type PaneSaveStatus =
    | {kind: "saved"}
    | {kind: "saving"}
    | {kind: "failed"; reason: string; onRetry: () => void}

/** A view's data. A view never holds two booleans for one load. */
export type PaneLoad<T> =
    | {kind: "loading"}
    /** `retrying`: the block stays, and its button is busy. */
    | {kind: "error"; title: string; description?: string; onRetry: () => void; retrying?: boolean}
    /** The server refused the reader (403). A retry cannot help. */
    | {kind: "no-access"; description?: string}
    | {kind: "ready"; value: T}

export type PaneCrumbTitle =
    /** `mono`: the title is a name of code (an environment variable). */
    | {kind: "text"; text: string; mono?: boolean}
    | {kind: "loading"}
    /** The crumb opens a menu; `children` are `DropdownMenuItem` rows. `isFile`: a cut name keeps its extension. */
    | {kind: "menu"; text: string; label: string; isFile?: boolean; children: ReactNode}
    /** The caller's own control (a name edited in place). */
    | {kind: "node"; node: ReactNode}

/** A level of the path. The last one is the current view; its `onSelect` is not used. */
export interface PaneCrumb {
    key: string
    title: PaneCrumbTitle
    onSelect?: () => void
    /** Before its name in the "…" menu. */
    icon?: ReactNode
}

/** A header action. A narrow pane keeps the first one and moves the rest into the ··· menu. */
export interface PaneAction {
    key: string
    label: string
    icon: ReactNode
    /** "status": what runs now, as a badge with a spinner and no press. */
    display: "icon" | "button" | "status"
    onSelect: () => void
    pressed?: boolean
    busy?: boolean
    /** Off, and why as the tooltip. */
    disabledReason?: string
}

export type PaneMenuItem = RowMenuItem
