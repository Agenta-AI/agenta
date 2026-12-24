import {useRef, type ReactNode} from "react"

import {cn} from "../../foundation/utils/cn"
import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../../primitives/alert-dialog"
import {SheetHandle, useSheetDrag} from "../../primitives/menu-sheet"

import {useIsPanePhone} from "./layoutContext"

/** Internal: a question of the pane. Centred in the pane, or a bottom sheet on a phone. */
export function PaneDialog({
    open,
    onClose,
    title,
    description,
    problem,
    footer,
    testId,
}: {
    open: boolean
    /** Escape, a click outside, or a swipe down. */
    onClose: () => void
    title: string
    description?: ReactNode
    /** Takes the place of the description, so the dialog keeps its height. */
    problem?: string
    /** Buttons in reading order; the primary last. A sheet shows the primary first. */
    footer: ReactNode
    testId?: string
}) {
    const phone = useIsPanePhone()
    const sheetRef = useRef<HTMLDivElement>(null)
    const noScrim = useRef<HTMLDivElement>(null)
    useSheetDrag(open && phone, sheetRef, noScrim, onClose)
    return (
        <AlertDialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
            <AlertDialogContent
                ref={sheetRef}
                data-testid={testId}
                data-pane-sheet={phone ? "" : undefined}
                aria-describedby={description || problem ? undefined : ""}
                className={cn(
                    phone &&
                        "max-w-none rounded-b-none rounded-t-xl pb-[calc(20px+env(safe-area-inset-bottom,0px))] pt-7",
                )}
            >
                {phone ? <SheetHandle /> : null}
                <AlertDialogHeader>
                    <AlertDialogTitle>{title}</AlertDialogTitle>
                    {problem ? (
                        <AlertDialogDescription role="alert" className="text-destructive">
                            {problem}
                        </AlertDialogDescription>
                    ) : description ? (
                        <AlertDialogDescription>{description}</AlertDialogDescription>
                    ) : null}
                </AlertDialogHeader>
                <AlertDialogFooter
                    className={cn(
                        phone
                            ? "bg-transparent border-0 mb-0 pb-0 sm:flex-col-reverse [&>*]:min-h-11 [&>*]:w-full"
                            : "flex-row flex-wrap justify-end",
                    )}
                >
                    {footer}
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    )
}
