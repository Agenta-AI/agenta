import type {PaneFeatures} from "./features"
import type {PaneKind, PaneLayout} from "./types"

export const PANE_MIN_WIDTH = 320
export const PANE_DEFAULT_WIDTH = 400
export const PANE_MAX_WIDTH = 2400
const PANE_NARROW_BELOW = 360
export const PANE_KEY_STEP = 16
/** `duration-base` and `duration-fast` of the theme, in ms, for what must wait for the motion. */
export const PANE_OPEN_MS = 200
export const PANE_CLOSE_MS = 120

export interface PaneModeInput {
    /** Under 640px. */
    compact: boolean
    full: boolean
    features: Pick<PaneFeatures, "phoneLayout" | "wideLayout" | "fullScreen">
}

/** The only place that picks where the pane is drawn. */
export const paneMode = ({compact, full, features}: PaneModeInput): PaneKind => {
    if (compact && features.phoneLayout) return "phone"
    if (full && features.fullScreen && features.wideLayout) return "page"
    return "docked"
}

/** A docked pane too thin for desktop sizes. */
export const isNarrowPane = (layout: PaneLayout): boolean =>
    layout.kind === "docked" && layout.size === "narrow"

export const paneLayoutOf = (kind: PaneKind, paneWidth: number): PaneLayout => {
    if (kind !== "docked") return {kind}
    return {kind, size: paneWidth < PANE_NARROW_BELOW ? "narrow" : "regular"}
}

/** The widest the pane may be drawn. A docked one leaves the page its column, down to 320px. */
export const paneMaxWidth = (kind: PaneKind, rowWidth: number, pageMinWidth: number): number => {
    if (rowWidth <= 0) return PANE_MAX_WIDTH
    const room = rowWidth - (kind === "docked" ? pageMinWidth : 0)
    return Math.min(PANE_MAX_WIDTH, Math.max(PANE_MIN_WIDTH, Math.floor(room)))
}

export const clampPaneWidth = (width: number, max: number = PANE_MAX_WIDTH): number =>
    Math.min(max, Math.max(PANE_MIN_WIDTH, Math.round(width)))
