import type {ReactNode} from "react"

import {LiftScope} from "../../primitives/lift-scope"

import {PaneFeaturesProvider, type PaneFeatures} from "./features"
import {FocusKeeperProvider, useKeepsFocus} from "./focusKeeper"
import {PaneLayoutProvider} from "./layoutContext"
import {PaneAnnouncer} from "./PaneAnnouncer"
import {partSizeOf} from "./PaneShell"
import type {PaneLayout} from "./types"

const PAGE: PaneLayout = {kind: "page"}
const PHONE: PaneLayout = {kind: "phone"}

export interface PanePageProps {
    /** The page is a phone screen. */
    phone: boolean
    features?: Partial<PaneFeatures>
    /**
     * For a list whose items are pages of their own: back on it, the focus is on what opened the
     * item. That control has a `data-focus-key`.
     */
    focusName?: string
    children: ReactNode
}

/** A page that shows a pane's content and views in its own body, under a `PaneToastProvider`. */
export function PanePage({phone, features, focusName, children}: PanePageProps) {
    const layout = phone ? PHONE : PAGE
    const {ref, keeper} = useKeepsFocus(focusName)
    return (
        <PaneFeaturesProvider features={features}>
            <PaneLayoutProvider layout={layout}>
                <LiftScope phone={phone}>
                    <div
                        ref={ref}
                        tabIndex={-1}
                        data-pane=""
                        data-pane-page={phone ? undefined : ""}
                        data-part-size={partSizeOf(layout)}
                        data-phone-scale={phone ? "" : undefined}
                        className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
                    >
                        <FocusKeeperProvider value={keeper}>
                            <PaneAnnouncer>{children}</PaneAnnouncer>
                        </FocusKeeperProvider>
                    </div>
                </LiftScope>
            </PaneLayoutProvider>
        </PaneFeaturesProvider>
    )
}
