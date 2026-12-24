import type {PaneFeatures} from "./features"
import type {PaneKind, PaneLayout} from "./types"

export const PANE_MIN_WIDTH = 320
export const PANE_DEFAULT_WIDTH = 400
export const PANE_MAX_WIDTH = 2400
export const PANE_NARROW_BELOW = 360
/** Under this window width the pane floats over the page. */
export const PANE_FLOAT_BELOW = 1100
export const PANE_KEY_STEP = 16

export interface PaneModeInput {
    /** Under 640px, 640 to 1099px, 1100px and up. */
    windowWidth: "compact" | "medium" | "wide"
    full: boolean
    features: Pick<PaneFeatures, "phoneLayout" | "wideLayout">
}

/** The only place that picks where the pane is drawn. */
export const paneMode = ({windowWidth, full, features}: PaneModeInput): PaneKind => {
    if (windowWidth === "compact" && features.phoneLayout) return "phone"
    if (full && features.wideLayout) return "page"
    return windowWidth === "wide" ? "docked" : "floating"
}

export const paneLayoutOf = (kind: PaneKind, paneWidth: number): PaneLayout => {
    const size = paneWidth < PANE_NARROW_BELOW ? "narrow" : "regular"
    switch (kind) {
        case "docked":
        case "floating":
            return {kind, size}
        case "page":
        case "phone":
            return {kind}
    }
}

/** The widest the pane may be drawn: the page keeps its column while the pane is docked. */
export const paneMaxWidth = (kind: PaneKind, rowWidth: number, pageMinWidth: number): number => {
    if (rowWidth <= 0) return PANE_MAX_WIDTH
    const room = kind === "docked" ? rowWidth - pageMinWidth : rowWidth
    return Math.min(PANE_MAX_WIDTH, Math.max(PANE_MIN_WIDTH, Math.floor(room)))
}

export const clampPaneWidth = (width: number, max: number = PANE_MAX_WIDTH): number =>
    Math.min(max, Math.max(PANE_MIN_WIDTH, Math.round(width)))
