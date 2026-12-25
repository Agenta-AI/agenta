import {useEffect} from "react"

import {useViewStack} from "@agenta/ui/view-stack"

import {automationView} from "../automations/automationView"

/** The automation view is the tab's only content: it opens at once, and again when Cancel, Escape or the root crumb leaves it. */
export const AutomationTabRoot = ({
    automationId,
    workspaceId,
    projectId,
}: {
    automationId: string
    workspaceId: string
    projectId: string
}) => {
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
