import {useCallback, useId, useRef, useState, type ReactNode} from "react"

import {DialogScope, useDialogScope} from "../../primitives/dialog-scope"

import {PaneFeaturesProvider, type PaneFeatures} from "./features"
import {PaneLayoutProvider, usePaneLayout} from "./layoutContext"
import {PaneAnnouncer} from "./PaneAnnouncer"
import {PaneFooterHeightContext} from "./PaneFooter"
import {isNarrowPane} from "./paneMode"
import {PaneToaster, PaneToasterIdContext} from "./PaneToaster"
import type {PaneLayout} from "./types"

/** The size attribute that the shared parts read by CSS (`in-data-[part-size=phone]:`). */
export const partSizeOf = (layout: PaneLayout): "phone" | "regular" =>
    layout.kind === "phone" || isNarrowPane(layout) ? "phone" : "regular"

export interface PaneShellProps {
    /** Only for a page with no `PaneFrame`; else the frame gives it. */
    layout?: PaneLayout
    features?: Partial<PaneFeatures>
    /** A `PaneBar`. None on an agent page and in a phone view. */
    bar?: ReactNode
    children: ReactNode
}

/** The surface of a pane: its bar, its content, its toasts and its live regions. */
export function PaneShell({layout: layoutProp, features, bar, children}: PaneShellProps) {
    const inherited = usePaneLayout()
    const layout = layoutProp ?? inherited
    const toasterId = useId()
    const [root, setRoot] = useState<HTMLDivElement | null>(null)
    const scope = useDialogScope()
    // Written to the style, not to state: only the toasts' place depends on it.
    const footers = useRef(new Map<HTMLElement, number>())
    const onFooterHeight = useCallback(
        (footer: HTMLElement, height: number) => {
            if (height > 0) footers.current.set(footer, height)
            else footers.current.delete(footer)
            const tallest = Math.max(0, ...footers.current.values())
            root?.style.setProperty("--ag-pane-footer-h", `${tallest}px`)
        },
        [root],
    )
    return (
        <PaneFeaturesProvider features={features}>
            <PaneLayoutProvider layout={layout}>
                <PaneToasterIdContext.Provider value={toasterId}>
                    <PaneFooterHeightContext.Provider value={onFooterHeight}>
                        <div
                            ref={setRoot}
                            data-pane=""
                            data-part-size={partSizeOf(layout)}
                            className="relative flex h-full min-h-0 w-full min-w-0 flex-col bg-background"
                        >
                            <PaneAnnouncer>
                                {bar}
                                <DialogScope container={scope ?? root}>
                                    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                                        {children}
                                    </div>
                                </DialogScope>
                            </PaneAnnouncer>
                            <PaneToaster id={toasterId} />
                        </div>
                    </PaneFooterHeightContext.Provider>
                </PaneToasterIdContext.Provider>
            </PaneLayoutProvider>
        </PaneFeaturesProvider>
    )
}
