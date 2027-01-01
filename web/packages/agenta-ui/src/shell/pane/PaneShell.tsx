import {useCallback, useContext, useRef, useState, type KeyboardEvent, type ReactNode} from "react"

import {DialogScope, useDialogScope} from "../../primitives/dialog-scope"
import {LiftScope} from "../../primitives/lift-scope"

import {escapeInView, isFreeEscape} from "./escape"
import {PaneFeaturesProvider, type PaneFeatures} from "./features"
import {FocusKeeperProvider, useKeepsFocus} from "./focusKeeper"
import {PaneLayoutProvider, usePaneLayout} from "./layoutContext"
import {PaneAnnouncer} from "./PaneAnnouncer"
import {isNarrowPane} from "./paneMode"
import {PaneToastContext, PaneToaster, usePaneToastPlace} from "./PaneToaster"
import type {PaneLayout} from "./types"

/**
 * The size attribute that the shared parts read by CSS (`in-data-[part-size=phone]:`). A phone, and
 * not a narrow pane, also has `data-phone-scale` (`pane-phone.css`).
 */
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
    const own = usePaneToastPlace()
    // The frame's: the header beside the pane shows its toasts here too.
    const framed = useContext(PaneToastContext)
    const toasts = layoutProp || !framed ? own : framed
    const [root, setRoot] = useState<HTMLDivElement | null>(null)
    const {ref: keepsFocus, keeper} = useKeepsFocus()
    const setRootNode = useCallback(
        (node: HTMLDivElement | null) => {
            setRoot(node)
            keepsFocus(node)
        },
        [keepsFocus],
    )
    const scope = useDialogScope()
    const content = useRef<HTMLDivElement>(null)
    // The bar is outside the open view, but Escape there still goes back before it closes the pane.
    const leaveViewFirst = (event: KeyboardEvent<HTMLElement>) => {
        if (isFreeEscape(event) && escapeInView(content.current)) event.preventDefault()
    }
    return (
        <PaneFeaturesProvider features={features}>
            <PaneLayoutProvider layout={layout}>
                <LiftScope phone={layout.kind === "phone"}>
                    <PaneToastContext.Provider value={toasts}>
                        <div
                            ref={setRootNode}
                            tabIndex={-1}
                            data-pane=""
                            data-part-size={partSizeOf(layout)}
                            data-phone-scale={layout.kind === "phone" ? "" : undefined}
                            className="relative flex h-full min-h-0 w-full min-w-0 flex-col bg-background outline-none"
                        >
                            <FocusKeeperProvider value={keeper}>
                                <PaneAnnouncer>
                                    {bar ? (
                                        <div className="contents" onKeyDown={leaveViewFirst}>
                                            {bar}
                                        </div>
                                    ) : null}
                                    <DialogScope container={scope ?? root}>
                                        <div
                                            ref={content}
                                            className="flex min-h-0 min-w-0 flex-1 flex-col"
                                        >
                                            {children}
                                        </div>
                                    </DialogScope>
                                </PaneAnnouncer>
                            </FocusKeeperProvider>
                            <PaneToaster />
                        </div>
                    </PaneToastContext.Provider>
                </LiftScope>
            </PaneLayoutProvider>
        </PaneFeaturesProvider>
    )
}
