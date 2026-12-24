import {createContext, useContext, type ReactNode} from "react"

import {COMPACT_WINDOW_QUERY, useWindowMatch} from "../../foundation/hooks/useWindowMatch"

import {usePaneFeatures, type PaneFeatures} from "./features"
import {PANE_FLOAT_BELOW, paneMode} from "./paneMode"
import type {PaneKind, PaneLayout} from "./types"

const PAGE_LAYOUT: PaneLayout = {kind: "page"}
const PaneLayoutContext = createContext<PaneLayout>(PAGE_LAYOUT)

/** Where the nearest pane is drawn. Outside a pane: a page. */
export const usePaneLayout = (): PaneLayout => useContext(PaneLayoutContext)

/** The only test for bottom sheets and touch patterns. Sizes follow `data-part-size` by CSS. */
export const useIsPanePhone = (): boolean => usePaneLayout().kind === "phone"

export function PaneLayoutProvider({layout, children}: {layout: PaneLayout; children: ReactNode}) {
    return <PaneLayoutContext.Provider value={layout}>{children}</PaneLayoutContext.Provider>
}

/** `paneMode` over the live window. `features`: those of a pane whose host is not around the caller. */
export const usePaneMode = ({
    full,
    features: own,
}: {
    full: boolean
    features?: Partial<PaneFeatures>
}): PaneKind => {
    const inherited = usePaneFeatures()
    const features = {...inherited, ...own}
    const compact = useWindowMatch(COMPACT_WINDOW_QUERY)
    const medium = useWindowMatch(`(max-width: ${PANE_FLOAT_BELOW - 0.02}px)`)
    return paneMode({windowWidth: compact ? "compact" : medium ? "medium" : "wide", full, features})
}
