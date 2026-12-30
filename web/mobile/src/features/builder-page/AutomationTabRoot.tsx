import {useEffect, useRef} from "react"

import {useAutomations} from "@agenta/automation-ui"
import {useViewStack} from "@agenta/ui/view-stack"

import {automationView} from "../automations/automationView"

/** What the tab in the bar shows of its automation. */
export interface AutomationTabState {
    /** Empty while it loads, and for one that was deleted. */
    name: string
    loading: boolean
}

/** The automation view is the tab's only content: it opens at once, and again when Cancel leaves it. */
export const AutomationTabRoot = ({
    automationId,
    workspaceId,
    projectId,
    onState,
}: {
    automationId: string
    workspaceId: string
    projectId: string
    onState: (state: AutomationTabState) => void
}) => {
    const {automations, isLoading} = useAutomations()
    const automation = automations.find(({id}) => id === automationId)
    const name = automation?.name ?? ""
    const loading = isLoading && !automation
    const report = useRef(onState)
    report.current = onState
    useEffect(() => report.current({name, loading}), [loading, name])
    const stack = useViewStack()
    const atRoot = stack.depth === 0
    useEffect(() => {
        if (atRoot)
            void stack.open(
                automationView,
                {automationId, workspaceId, projectId, place: "tab"},
                {kind: "project"},
            )
        // stack is a new object on each change; atRoot is the dependency.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [automationId, atRoot])
    return null
}
