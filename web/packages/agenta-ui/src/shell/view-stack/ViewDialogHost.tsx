import {useCallback, useEffect, useRef, useState, type MutableRefObject} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"

import {COMPACT_WINDOW_QUERY, useWindowMatch} from "../../foundation/hooks/useWindowMatch"
import {cn} from "../../foundation/utils/cn"
import {Dialog, DialogContent, DialogTitle} from "../../primitives/dialog"
import {Sheet, SheetContent, SheetTitle} from "../../primitives/sheet"
import {PaneShell, type PaneLayout} from "../pane"

import {useViewStack} from "./context"
import type {ViewRequest, ViewStack} from "./types"
import {ViewStackHost} from "./ViewStackHost"

const PAGE: PaneLayout = {kind: "page"}
const PHONE: PaneLayout = {kind: "phone"}

export interface ViewDialogHostProps<P> {
    request: ViewRequest<P>
    /** The stack is empty: the caller drops the request. */
    onClosed: () => void
    maxWidth?: "content-sm" | "content-md"
    /** Receives the stack, so a later request opens in it. */
    stackRef?: MutableRefObject<ViewStack | null>
}

/** One view stack in a dialog, or a bottom sheet on a phone, for a screen with no pane. */
export function ViewDialogHost<P>({
    request,
    onClosed,
    maxWidth = "content-sm",
    stackRef: outerStackRef,
}: ViewDialogHostProps<P>) {
    const t = useT(commonCatalog)
    const [open, setOpen] = useState(true)
    // The dialog has the name of the view it shows.
    const [title, setTitle] = useState<string | null>(null)
    const phone = useWindowMatch(COMPACT_WINDOW_QUERY)
    const ownStackRef = useRef<ViewStack | null>(null)
    const stackRef = outerStackRef ?? ownStackRef
    const close = useCallback(() => {
        void stackRef.current?.closeAll()
    }, [stackRef])
    const finish = useCallback(() => setOpen(false), [])
    const body = (
        <PaneShell layout={phone ? PHONE : PAGE}>
            <ViewStackHost onClose={close}>
                <OpenOnMount
                    request={request as ViewRequest}
                    stackRef={stackRef}
                    onEmpty={finish}
                    onTitle={setTitle}
                />
            </ViewStackHost>
        </PaneShell>
    )
    const onOpenChange = (next: boolean) => {
        if (!next) close()
    }
    const content = {
        "aria-describedby": undefined,
        // A field that focused itself keeps the focus.
        onOpenAutoFocus: (event: Event) => {
            const node = event.currentTarget
            if (node instanceof HTMLElement && node.contains(document.activeElement))
                event.preventDefault()
        },
        onCloseAutoFocus: () => onClosed(),
        // Escape is the stack's: back one level, and out from the first one.
        onEscapeKeyDown: (event: KeyboardEvent) => {
            event.preventDefault()
            void stackRef.current?.back()
        },
    }
    if (phone)
        return (
            <Sheet open={open} onOpenChange={onOpenChange}>
                <SheetContent
                    side="bottom"
                    className="flex max-h-[85dvh] flex-col gap-0 overflow-hidden rounded-t-xl p-0"
                    {...content}
                >
                    <SheetTitle className="sr-only">{title ?? t("common.dialog")}</SheetTitle>
                    {body}
                </SheetContent>
            </Sheet>
        )
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                showCloseButton={false}
                className={cn(
                    "flex max-h-[min(760px,calc(100dvh-2rem))] w-full flex-col gap-0 overflow-hidden p-0",
                    maxWidth === "content-md" ? "max-w-content-md" : "max-w-content-sm",
                )}
                {...content}
            >
                <DialogTitle className="sr-only">{title ?? t("common.dialog")}</DialogTitle>
                {body}
            </DialogContent>
        </Dialog>
    )
}

/** The stack's root: opens the requested view once, and reports when the stack is empty again. */
function OpenOnMount({
    request,
    stackRef,
    onEmpty,
    onTitle,
}: {
    request: ViewRequest
    stackRef: MutableRefObject<ViewStack | null>
    onEmpty: () => void
    onTitle: (title: string | null) => void
}) {
    const stack = useViewStack()
    const opened = useRef(false)
    const shown = useRef(false)
    // While the dialog shows a view, a later request opens in this stack; once it is empty the
    // dialog is closing, and the next request gets a new one.
    stackRef.current = shown.current && stack.depth === 0 ? null : stack
    useEffect(() => {
        if (opened.current) return
        opened.current = true
        void stack.open(request.view, request.params, request.target)
    }, [stack, request])
    useEffect(() => onTitle(stack.title), [stack.title, onTitle])
    useEffect(() => {
        if (stack.depth > 0) shown.current = true
        else if (shown.current) {
            stackRef.current = null
            onEmpty()
        }
    }, [stack.depth, onEmpty, stackRef])
    return null
}
