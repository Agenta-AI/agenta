import {
    useCallback,
    useEffect,
    useRef,
    useState,
    type MutableRefObject,
    type ReactNode,
} from "react"

import {RightPane, useIsPanePhone} from "@agenta/ui/pane"
import {
    useViewStack,
    ViewRequestContext,
    ViewStackHost,
    type ViewRequest,
} from "@agenta/ui/view-stack"

import {PageViewStackGuard, type PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"

/** A settings page, and the page's right pane for each view that a row or a button opens. */
export const SettingsViewPane = ({title, children}: {title: string; children: ReactNode}) => {
    const [request, setRequest] = useState<ViewRequest | null>(null)
    const guard = useRef<PageViewStackGuardApi | null>(null)
    const requestView = useCallback((next: ViewRequest) => {
        const stack = guard.current?.stack
        if (stack) return stack.open(next.view, next.params, next.target)
        setRequest(next)
        return Promise.resolve(true)
    }, [])
    const close = useCallback(() => void guard.current?.stack.closeAll(), [])
    const finish = useCallback(() => setRequest(null), [])
    return (
        <ViewRequestContext.Provider value={requestView}>
            {children}
            <RightPane
                open={request !== null}
                onOpenChange={(open) => !open && close()}
                title={title}
                header={false}
            >
                {request ? (
                    <PaneViews
                        title={title}
                        request={request}
                        guardRef={guard}
                        onClose={close}
                        onEmpty={finish}
                    />
                ) : null}
            </RightPane>
        </ViewRequestContext.Provider>
    )
}

interface PaneViewsProps {
    title: string
    request: ViewRequest
    guardRef: MutableRefObject<PageViewStackGuardApi | null>
    onClose: () => void
    /** The last view has left, or another pane took the slot. */
    onEmpty: () => void
}

const PaneViews = ({title, request, guardRef, onClose, onEmpty}: PaneViewsProps) => {
    // A phone goes back with the arrow; a docked pane has a ×.
    const phone = useIsPanePhone()
    return (
        <ViewStackHost rootTitle={title} onClose={phone ? undefined : onClose}>
            <PageViewStackGuard guardRef={guardRef} />
            <OpenRequest request={request} onEmpty={onEmpty} />
        </ViewStackHost>
    )
}

const OpenRequest = ({request, onEmpty}: Pick<PaneViewsProps, "request" | "onEmpty">) => {
    const {open, depth} = useViewStack()
    const opened = useRef(false)
    const shown = useRef(false)
    useEffect(() => {
        if (opened.current) return
        opened.current = true
        void open(request.view, request.params, request.target)
    }, [open, request])
    useEffect(() => {
        if (depth > 0) shown.current = true
        else if (shown.current) onEmpty()
    }, [depth, onEmpty])
    useEffect(() => onEmpty, [onEmpty])
    return null
}
