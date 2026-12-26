import {useCallback, useRef} from "react"

import type {PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"

/** Every way to close the Ask Builder pane: a view over its chat with edits asks first. */
export const useAskPaneState = (open: boolean, setOpen: (open: boolean) => void) => {
    const viewsRef = useRef<PageViewStackGuardApi | null>(null)
    /** Resolves false when the person keeps the view. */
    const close = useCallback(async () => {
        const stack = viewsRef.current?.stack
        if (stack?.dirty && !(await stack.closeAll())) return false
        setOpen(false)
        return true
    }, [setOpen])
    const onOpenChange = useCallback(
        (next: boolean) => (next ? setOpen(true) : void close()),
        [setOpen, close],
    )
    const toggle = useCallback(() => onOpenChange(!open), [onOpenChange, open])
    return {viewsRef, close, onOpenChange, toggle}
}
