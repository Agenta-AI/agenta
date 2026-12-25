import {useEffect, useRef} from "react"

import type {Automation} from "@agenta/automation-ui"
import {useAgentTriggers} from "@agenta/entity-ui/drill-in"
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
    const {defaultReferences: references} = useAgentTriggers(revisionId ?? "")
    const add = () => {
        if (!revisionId) return
        void stack.open(
            automationNewView,
            {kind: "schedule", agent: {kind: "bound", revisionId, references}},
            {kind: "project"},
        )
    }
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
                        workspaceId,
                        projectId,
                        place: "pane",
                        openRuns,
                    },
                    {kind: "project"},
                ),
            add: () => latest.current.add(),
        })
    }, [onChange, projectId, workspaceId])
    return null
}
