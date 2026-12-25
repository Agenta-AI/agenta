import type {ReactNode} from "react"

import {COMPACT_WINDOW_QUERY, useWindowMatch} from "../../foundation/hooks/useWindowMatch"
import {cn} from "../../foundation/utils/cn"
import {Dialog, DialogContent, DialogTitle} from "../../primitives/dialog"

import {PaneFooterSlotContext} from "./PaneFooter"
import {PaneShell} from "./PaneShell"
import type {PaneLayout} from "./types"
import {usePaneSheet} from "./usePaneSheet"
import {useSteadyTop} from "./useSteadyTop"

const PAGE: PaneLayout = {kind: "page"}
const PHONE: PaneLayout = {kind: "phone"}
/** `gap-4` of the body, under the failure. */
const FAILURE_GAP = 16

export interface PaneDialogFrameProps {
    open: boolean
    /** The dialog's name. The view header inside shows it. */
    title: string
    /** A press outside, or a swipe down. The caller asks first, or refuses, as its Cancel does. */
    onClose: () => void
    /** Default: closes, as a press outside does. */
    onEscape?: () => void
    /** The dialog has gone from the screen: the host drops it. */
    onClosed: () => void
    maxWidth?: "content-sm" | "content-md"
    /** A `PaneViewHeader`, a `PaneBody` and a `PaneFooter`, or a view stack. */
    children: ReactNode
}

/** The one dialog of views and forms on a screen with no pane; a bottom sheet on a phone. */
export function PaneDialogFrame({
    open,
    title,
    onClose,
    onEscape = onClose,
    onClosed,
    maxWidth = "content-sm",
    children,
}: PaneDialogFrameProps) {
    const phone = useWindowMatch(COMPACT_WINDOW_QUERY)
    const {handle, className, ref, ...sheet} = usePaneSheet({phone, open, onClose})
    useSteadyTop(ref, {gap: FAILURE_GAP, sheet: phone})
    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (!next) onClose()
            }}
        >
            {/* One dialog at every width, so crossing 640px keeps the views and their edits. */}
            <DialogContent
                {...sheet}
                ref={ref}
                data-pane-dialog=""
                showCloseButton={false}
                className={cn(
                    "flex w-full flex-col gap-0 overflow-hidden p-0",
                    className,
                    phone
                        ? "max-h-[85dvh] pt-4"
                        : [
                              "max-h-[min(760px,calc(100dvh-2rem))]",
                              maxWidth === "content-md" ? "max-w-content-md" : "max-w-content-sm",
                          ],
                )}
                aria-describedby={undefined}
                // What focused itself keeps the focus. A closing list takes it from a new field, so
                // then the first field gets it, before the ×.
                onOpenAutoFocus={(event) => {
                    const node = event.currentTarget
                    if (!(node instanceof HTMLElement)) return
                    const field = node.querySelector<HTMLElement>(
                        ":is(input, textarea):not(:disabled)",
                    )
                    if (!node.contains(document.activeElement)) field?.focus({preventScroll: true})
                    if (node.contains(document.activeElement)) event.preventDefault()
                }}
                onCloseAutoFocus={() => onClosed()}
                onEscapeKeyDown={(event) => {
                    event.preventDefault()
                    onEscape()
                }}
            >
                {handle}
                <DialogTitle className="sr-only">{title}</DialogTitle>
                {/* Opened from a pane, its footer is still the dialog's own. */}
                <PaneFooterSlotContext.Provider value={undefined}>
                    <PaneShell layout={phone ? PHONE : PAGE}>{children}</PaneShell>
                </PaneFooterSlotContext.Provider>
            </DialogContent>
        </Dialog>
    )
}
