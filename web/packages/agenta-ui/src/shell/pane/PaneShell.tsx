import {useId, useState, type ReactNode} from "react"

import {DialogScope, useDialogScope} from "../../primitives/dialog-scope"

import {PaneFeaturesProvider, type PaneFeatures} from "./features"
import {PaneLayoutProvider, usePaneLayout} from "./layoutContext"
import {PaneAnnouncer} from "./PaneAnnouncer"
import {PaneToaster, PaneToasterIdContext} from "./PaneToaster"
import type {PaneLayout} from "./types"

/** The size attribute that the shared parts read by CSS (`in-data-[part-size=phone]:`). */
export const partSizeOf = (layout: PaneLayout): "phone" | "regular" =>
    layout.kind === "phone" || ("size" in layout && layout.size === "narrow") ? "phone" : "regular"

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
    return (
        <PaneFeaturesProvider features={features}>
            <PaneLayoutProvider layout={layout}>
                <PaneToasterIdContext.Provider value={toasterId}>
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
                </PaneToasterIdContext.Provider>
            </PaneLayoutProvider>
        </PaneFeaturesProvider>
    )
}
