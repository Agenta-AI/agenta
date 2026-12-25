import {useLayoutEffect, useRef, type ReactNode} from "react"

import {Banner} from "../../composed/feedback/banner"
import {cn} from "../../foundation/utils/cn"
import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../../primitives/alert-dialog"
import {useDialogScope} from "../../primitives/dialog-scope"
import {SheetHandle, useSheetDrag} from "../../primitives/menu-sheet"

import {usePaneLayout} from "./layoutContext"
import {isNarrowPane} from "./paneMode"

/** `gap-2` of the dialog, over the failure. */
const FAILURE_GAP = 8
/** `p-4` of the pane around the dialog, above and below. */
const PANE_SPACE = 32

/** A question of the pane; `PaneConfirmDialog` when it has one action. Centred in the pane, or a bottom sheet on a phone. */
export function PaneDialog({
    open,
    onClose,
    title,
    description,
    failure,
    children,
    footer,
    testId,
}: {
    open: boolean
    /** Escape, a click outside, or a swipe down. */
    onClose: () => void
    title: string
    description?: ReactNode
    /** Why the action failed, in a banner. It moves the buttons down; the top edge stays. */
    failure?: string
    /** What stays under the description and the failure (a warning). */
    children?: ReactNode
    /** Buttons in reading order; the primary last. A sheet shows the primary first. */
    footer: ReactNode
    testId?: string
}) {
    const layout = usePaneLayout()
    const phone = layout.kind === "phone"
    // Three buttons do not fit on one line in a narrow pane either.
    const stacked = phone || isNarrowPane(layout)
    const scope = useDialogScope()
    // What had the focus can be gone: it goes to the open view, so the next Escape works.
    const focusView = () => {
        const views = scope?.querySelectorAll<HTMLElement>("[data-view-top]") ?? []
        for (const node of [...[...views].reverse(), scope]) {
            node?.focus({preventScroll: true})
            if (node && node === document.activeElement) return
        }
    }
    const sheetRef = useRef<HTMLDivElement>(null)
    const noScrim = useRef<HTMLDivElement>(null)
    const failed = useRef<HTMLDivElement>(null)
    // Centred without the banner's height, so an open dialog does not move up; in a short pane it
    // moves only as far as it must to stay inside.
    useLayoutEffect(() => {
        const node = sheetRef.current
        if (!node) return
        node.style.marginBottom = ""
        if (!failed.current || !node.parentElement || phone) return
        const added = failed.current.offsetHeight + FAILURE_GAP
        const room = node.parentElement.clientHeight - PANE_SPACE - node.offsetHeight
        const below = Math.min(added, room)
        if (below > 0) node.style.marginBottom = `-${below}px`
    })
    useSheetDrag(open && phone, sheetRef, noScrim, onClose)
    return (
        <AlertDialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
            <AlertDialogContent
                ref={sheetRef}
                data-testid={testId}
                onOutsideClick={onClose}
                showCloseButton={false}
                onFocusLost={focusView}
                data-pane-sheet={phone ? "" : undefined}
                // Radix names its own description only when the prop is absent.
                {...(description ? {} : {"aria-describedby": ""})}
                className={cn(
                    phone &&
                        "max-w-none rounded-b-none rounded-t-xl pb-[calc(20px+env(safe-area-inset-bottom,0px))] pt-7",
                )}
            >
                {phone ? <SheetHandle /> : null}
                <AlertDialogHeader>
                    <AlertDialogTitle>{title}</AlertDialogTitle>
                    {description ? (
                        // Live: the reason why the action is off can take its place.
                        <div aria-live="assertive">
                            {typeof description === "string" ? (
                                <AlertDialogDescription>{description}</AlertDialogDescription>
                            ) : (
                                <AlertDialogDescription asChild>
                                    <div className="flex flex-col gap-2">{description}</div>
                                </AlertDialogDescription>
                            )}
                        </div>
                    ) : null}
                </AlertDialogHeader>
                {failure ? (
                    <div ref={failed}>
                        <Banner tone="destructive">{failure}</Banner>
                    </div>
                ) : null}
                {children}
                <AlertDialogFooter
                    className={cn(
                        phone && "bg-transparent border-0 mb-0 pb-0",
                        stacked
                            ? "sm:flex-col-reverse [&>*]:min-h-11 [&>*]:w-full"
                            : "flex-row flex-wrap justify-end",
                    )}
                >
                    {footer}
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    )
}
