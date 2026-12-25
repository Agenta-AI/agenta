import {useCallback, useEffect, useRef, useState, type MutableRefObject} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"

import {PaneDialogFrame, type PaneDialogFrameProps} from "../pane"

import {useViewStack} from "./context"
import {viewRequest} from "./eraseView"
import type {ViewRequest, ViewStack} from "./types"
import {ViewStackHost} from "./ViewStackHost"

export interface ViewDialogHostProps<P> {
    request: ViewRequest<P>
    /** The stack is empty: the caller drops the request. */
    onClosed: () => void
    maxWidth?: PaneDialogFrameProps["maxWidth"]
    /** Receives the stack, so a later request opens in it. */
    stackRef?: MutableRefObject<ViewStack | null>
}

/** One view stack in a dialog, or a bottom sheet on a phone, for a screen with no pane. */
export function ViewDialogHost<P>({
    request,
    onClosed,
    maxWidth,
    stackRef: outerStackRef,
}: ViewDialogHostProps<P>) {
    const t = useT(commonCatalog)
    const [open, setOpen] = useState(true)
    // The dialog has the name of the view it shows.
    const [title, setTitle] = useState<string | null>(null)
    const ownStackRef = useRef<ViewStack | null>(null)
    const stackRef = outerStackRef ?? ownStackRef
    const close = useCallback(() => {
        void stackRef.current?.closeAll()
    }, [stackRef])
    const finish = useCallback(() => setOpen(false), [])
    return (
        <PaneDialogFrame
            open={open}
            title={title ?? t("common.dialog")}
            maxWidth={maxWidth}
            onClose={close}
            // Back one level, and out from the first one.
            onEscape={() => void stackRef.current?.back()}
            onClosed={onClosed}
        >
            <ViewStackHost onClose={close}>
                <OpenOnMount
                    request={viewRequest(request.view, request.params, request.target)}
                    stackRef={stackRef}
                    onEmpty={finish}
                    onTitle={setTitle}
                />
            </ViewStackHost>
        </PaneDialogFrame>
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
    // A later request opens in this stack while it shows a view; a closing dialog gets a new one.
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
