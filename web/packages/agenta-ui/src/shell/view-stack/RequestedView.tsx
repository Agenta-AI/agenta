import {useContext, useEffect, useRef} from "react"

import {useOptionalViewStack, ViewRequestContext} from "./context"
import {viewRequest} from "./eraseView"
import type {ViewRequest} from "./types"
import {ViewDialogHost} from "./ViewDialogHost"

export interface RequestedViewProps<P> {
    request: ViewRequest<P>
    /** The pane took the view, or the dialog closed: the caller drops the request. */
    onClosed: () => void
}

/** One view that something outside a pane asks for: in the page's pane, else in a dialog. */
export function RequestedView<P>({request, onClosed}: RequestedViewProps<P>) {
    const stackOpen = useOptionalViewStack()?.open
    const requestView = useContext(ViewRequestContext)
    const inPane = Boolean(stackOpen ?? requestView)
    const asked = useRef(false)
    useEffect(() => {
        if (!inPane || asked.current) return
        asked.current = true
        if (stackOpen) void stackOpen(request.view, request.params, request.target)
        else void requestView?.(viewRequest(request.view, request.params, request.target))
        onClosed()
    }, [inPane, stackOpen, requestView, request, onClosed])
    return inPane ? null : <ViewDialogHost request={request} onClosed={onClosed} />
}
