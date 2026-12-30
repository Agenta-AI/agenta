import {useCallback, useContext, useRef, useState, type ReactNode} from "react"

import {useOptionalViewStack, ViewRequestContext} from "./context"
import {viewRequest} from "./eraseView"
import type {ViewDef, ViewRequest, ViewStack, ViewTarget} from "./types"
import {ViewDialogHost} from "./ViewDialogHost"

// Unique per dialog, so a request after the last one emptied mounts a new one.
let lastDialogKey = 0

/**
 * Opens a view in the nearest stack, else where the host shows views (`ViewRequestContext`), else
 * in a dialog of its own. Render `dialog` where that dialog may mount.
 */
export const useViewOpener = (): {
    open: <P, R>(view: ViewDef<P, R>, params: P, target: ViewTarget) => Promise<boolean>
    dialog: ReactNode
} => {
    const stackOpen = useOptionalViewStack()?.open
    const requestView = useContext(ViewRequestContext)
    const [request, setRequest] = useState<(ViewRequest & {key: number}) | null>(null)
    // The open dialog's stack: a request while it is open goes through its guarded open.
    const dialogStack = useRef<ViewStack | null>(null)
    const open = useCallback(
        <P, R>(view: ViewDef<P, R>, params: P, target: ViewTarget) => {
            if (stackOpen) return stackOpen(view, params, target)
            const next = viewRequest(view, params, target)
            if (requestView) return requestView(next)
            if (dialogStack.current) return dialogStack.current.open(view, params, target)
            setRequest({...next, key: ++lastDialogKey})
            return Promise.resolve(true)
        },
        [stackOpen, requestView],
    )
    const dialog = request ? (
        <ViewDialogHost
            key={request.key}
            request={request}
            stackRef={dialogStack}
            // Only this dialog's own request leaves; a newer one stays.
            onClosed={() => setRequest((current) => (current === request ? null : current))}
        />
    ) : null
    return {open, dialog}
}
