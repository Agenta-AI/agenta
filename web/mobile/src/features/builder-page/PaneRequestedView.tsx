import {useEffect} from "react"

import {useViewStack, type ViewRequest} from "@agenta/ui/view-stack"

/** A view that the Builder page's chat asks for; `resolve(false)`: it did not open. */
export interface PaneViewRequest {
    request: ViewRequest
    resolve: (opened: boolean) => void
}

/** Opens the asked view in the tab's stack around it. */
export const PaneRequestedView = ({
    asked,
    onTaken,
}: {
    asked: PaneViewRequest | null
    onTaken: () => void
}) => {
    const {open} = useViewStack()
    useEffect(() => {
        if (!asked) return
        onTaken()
        const {request, resolve} = asked
        void open(request.view, request.params, request.target).then(resolve)
        // Only a new request opens a view.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [asked])
    return null
}
