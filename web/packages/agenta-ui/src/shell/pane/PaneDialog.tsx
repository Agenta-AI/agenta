import type {ReactNode} from "react"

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

import {useFocusKeeper} from "./focusKeeper"
import {usePaneLayout} from "./layoutContext"
import {isNarrowPane} from "./paneMode"
import {usePaneSheet} from "./usePaneSheet"
import {useSteadyTop} from "./useSteadyTop"

/** `gap-2` of the dialog, over the failure. */
const FAILURE_GAP = 8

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
    title: ReactNode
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
    const keeper = useFocusKeeper()
    const {handle, className, ref: dialog, ...sheet} = usePaneSheet({phone, open, onClose})
    useSteadyTop(dialog, {gap: FAILURE_GAP, sheet: phone})
    return (
        <AlertDialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
            <AlertDialogContent
                {...sheet}
                ref={dialog}
                data-testid={testId}
                onOutsideClick={onClose}
                showCloseButton={false}
                onFocusLost={keeper?.restore}
                // Radix names its own description only when the prop is absent.
                {...(description ? {} : {"aria-describedby": ""})}
                className={cn(
                    className,
                    phone && "pb-[calc(20px+env(safe-area-inset-bottom,0px))] pt-7",
                )}
            >
                {handle}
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
                    <div data-dialog-failure="">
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
