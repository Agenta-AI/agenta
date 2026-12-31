import {AutomationRunHistoryPanelSkeleton, type AutomationKind} from "@agenta/automation-ui"
import {defineView} from "@agenta/ui/view-stack"
import dynamic from "next/dynamic"

export interface AutomationRunHistoryViewParams {
    automationId: string
    kind: AutomationKind
    workspaceId: string
    projectId: string
    /** Open this run first (the automation view's "Last run"). */
    runId?: string
    /** The automation view under it has unsaved settings: "Run now" waits for a save. */
    unsavedSettings?: boolean
}

/** It writes nothing, so it has no footer: the crumb and the panel's close are the ways out. */
export const automationRunHistoryView = defineView<AutomationRunHistoryViewParams>({
    id: "automations.runHistory",
    apply: "immediate",
    actionRow: false,
    // "Widen the panel" gives 760px, which shows the list beside the newest run.
    wide: true,
    Component: dynamic(() => import("./AutomationRunHistoryViewBody"), {
        ssr: false,
        loading: AutomationRunHistoryPanelSkeleton,
    }),
})
