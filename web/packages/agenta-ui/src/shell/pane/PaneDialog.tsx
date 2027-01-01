import type {ReactNode} from "react"

import {XIcon} from "@phosphor-icons/react"

import {Banner} from "../../composed/feedback/banner"
import {cn} from "../../foundation/utils/cn"
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../../primitives/alert-dialog"
import {Button} from "../../primitives/button"

import {useFocusKeeper} from "./focusKeeper"
import {usePaneLayout} from "./layoutContext"
import {usePaneSheet} from "./usePaneSheet"
import {useSteadyTop} from "./useSteadyTop"

/** `gap-2` of the dialog, over the failure. */
const FAILURE_GAP = 8
/** 13/22 regular; 15/20 on a phone. */
const DESCRIPTION = "text-label font-normal leading-5.5 in-data-[phone-scale]:leading-5"

/** A question of the pane; `PaneConfirmDialog` when it has one action. Centred in the pane, or a bottom sheet on a phone. */
export function PaneDialog({
    open,
    modal,
    onClose,
    title,
    description,
    dismiss,
    failure,
    children,
    toastOnTop,
    footer,
    onCloseAutoFocus,
    testId,
}: {
    open: boolean
    /** False, for a question that comes by itself: what is beside the pane stays usable. */
    modal?: boolean
    /** Escape, a click outside, or a swipe down. Not modal: Escape in the pane, or the swipe. */
    onClose: () => void
    title: ReactNode
    description?: ReactNode
    /** A × with this name, for a question whose buttons are both a way out. A sheet has none. */
    dismiss?: {label: string; disabled?: boolean}
    /** Why the action failed, in a banner. It moves the buttons down; the top edge stays. */
    failure?: string
    /** What stays under the description and the failure (a warning). */
    children?: ReactNode
    /** The pane's toast belongs to the question: it shows over the scrim (`pane.css`). */
    toastOnTop?: boolean
    /** Buttons in reading order; the primary last. A sheet shows the primary first. */
    footer: ReactNode
    /** Prevent it to place the focus yourself (what opened the dialog is gone). */
    onCloseAutoFocus?: (event: Event) => void
    testId?: string
}) {
    const layout = usePaneLayout()
    const phone = layout.kind === "phone"
    const keeper = useFocusKeeper()
    const {handle, className, ref: dialog, ...sheet} = usePaneSheet({phone, onClose})
    useSteadyTop(dialog, {gap: FAILURE_GAP, sheet: phone})
    return (
        <AlertDialog
            open={open}
            modal={modal}
            onOpenChange={(next) => (next ? undefined : onClose())}
        >
            <AlertDialogContent
                {...sheet}
                ref={dialog}
                data-testid={testId}
                data-toast-on-top={toastOnTop || undefined}
                onOutsideClick={onClose}
                showCloseButton={false}
                onFocusLost={keeper?.restore}
                onCloseAutoFocus={onCloseAutoFocus}
                // No × in a sheet, and Discard is the first button: the focus waits on the sheet.
                onOpenAutoFocus={(event) => {
                    if (!dismiss || !phone) return
                    event.preventDefault()
                    dialog.current?.focus({preventScroll: true})
                }}
                // Radix names its own description only when the prop is absent.
                {...(description ? {} : {"aria-describedby": ""})}
                className={cn(
                    className,
                    phone && "pb-[calc(20px+env(safe-area-inset-bottom,0px))] pt-7",
                )}
            >
                {handle}
                <AlertDialogHeader>
                    <AlertDialogTitle className={dismiss && !phone ? "pr-6" : undefined}>
                        {title}
                    </AlertDialogTitle>
                    {description ? (
                        // Live: it can change while the question is open.
                        <div aria-live="assertive">
                            {typeof description === "string" ? (
                                <AlertDialogDescription className={DESCRIPTION}>
                                    {description}
                                </AlertDialogDescription>
                            ) : (
                                <AlertDialogDescription asChild className={DESCRIPTION}>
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
                        phone
                            ? "mb-0 border-0 bg-transparent pb-0 sm:flex-col-reverse [&>*]:min-h-11 [&>*]:w-full"
                            : "flex-row flex-wrap justify-end",
                    )}
                >
                    {footer}
                </AlertDialogFooter>
                {dismiss && !phone ? (
                    <AlertDialogCancel asChild>
                        <Button
                            variant="ghost"
                            size="icon-compact"
                            className="absolute right-2 top-2 size-control-xs rounded-md"
                            aria-label={dismiss.label}
                            disabled={dismiss.disabled}
                        >
                            <XIcon aria-hidden />
                        </Button>
                    </AlertDialogCancel>
                ) : null}
            </AlertDialogContent>
        </AlertDialog>
    )
}
