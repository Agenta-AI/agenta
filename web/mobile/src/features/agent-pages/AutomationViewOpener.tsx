import {useEffect, useRef} from "react"

import type {Automation, AutomationKind} from "@agenta/automation-ui"
import {useAddAutomation} from "@agenta/entity-ui/drill-in"
import {useViewStack} from "@agenta/ui/view-stack"

import {automationNewView, automationView} from "../automations/automationView"

export interface AutomationOpener {
    open: (automation: Automation, openRuns?: boolean) => void
    add: () => void
}

/** Gives the page above the stack a way to open an automation, or New, as a view. */
export const AutomationViewOpener = ({
    workspaceId,
    projectId,
    revisionId,
    onChange,
}: {
    workspaceId: string
    projectId: string
    /** Null while the agent's revision loads: rows open, New waits. */
    revisionId: string | null
    onChange: (opener: AutomationOpener) => void
}) => {
    const stack = useViewStack()
    const add = useAddAutomation(revisionId, (kind, references) => {
        if (!revisionId) return
        const automationKind: AutomationKind = kind === "schedule" ? "schedule" : "event"
        void stack.open(
            automationNewView,
            {kind: automationKind, revisionId, references},
            {kind: "project"},
        )
    })
    // The page keeps one opener; it calls the latest stack and references.
    const latest = useRef({stack, add})
    useEffect(() => {
        latest.current = {stack, add}
    })
    useEffect(() => {
        onChange({
            open: (automation, openRuns) =>
                void latest.current.stack.open(
                    automationView,
                    {
                        automationId: automation.id,
                        kind: automation.kind,
                        workspaceId,
                        projectId,
                        openRuns,
                    },
                    {kind: "project"},
                ),
            add: () => latest.current.add(),
        })
    }, [onChange, projectId, workspaceId])
    return null
}
