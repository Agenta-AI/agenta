import {useCallback, useState} from "react"

import type {ViewRequest} from "@agenta/ui/view-stack"

import type {PanelViewRequest} from "./agentPanelContext"
import {viewTab, type ConfigTab} from "./agentPanelState"

/** Opens a view that something outside the panel asks for, over the Configuration tab it belongs to. */
export const usePanelViewRequest = (
    /** Resolves false when the person keeps what is open. */
    showConfiguration: () => Promise<boolean>,
    selectTab: (tab: ConfigTab) => void,
) => {
    const [viewRequest, setViewRequest] = useState<PanelViewRequest | null>(null)
    const takeViewRequest = useCallback(() => setViewRequest(null), [])
    const requestView = useCallback(
        async (request: ViewRequest) => {
            if (!(await showConfiguration())) return false
            const opened = await new Promise<boolean>((resolve) =>
                setViewRequest((waiting) => {
                    // The newer request wins; the one before it did not open.
                    waiting?.resolve(false)
                    return {request, resolve}
                }),
            )
            if (opened) selectTab(viewTab(request))
            return opened
        },
        [showConfiguration, selectTab],
    )
    return {viewRequest, takeViewRequest, requestView}
}
