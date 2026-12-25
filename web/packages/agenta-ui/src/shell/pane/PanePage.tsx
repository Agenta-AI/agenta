import type {ReactNode} from "react"

import {PaneFeaturesProvider, type PaneFeatures} from "./features"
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
    children: ReactNode
}

/** A page that shows a pane's content and views in its own body, under a `PaneToastProvider`. */
export function PanePage({phone, features, children}: PanePageProps) {
    const layout = phone ? PHONE : PAGE
    return (
        <PaneFeaturesProvider features={features}>
            <PaneLayoutProvider layout={layout}>
                <div
                    data-pane=""
                    data-pane-page={phone ? undefined : ""}
                    data-part-size={partSizeOf(layout)}
                    className="flex min-h-0 min-w-0 flex-1 flex-col"
                >
                    <PaneAnnouncer>{children}</PaneAnnouncer>
                </div>
            </PaneLayoutProvider>
        </PaneFeaturesProvider>
    )
}
