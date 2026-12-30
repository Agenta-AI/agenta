import {lazy, Suspense} from "react"

import {defineView, type ViewProps} from "@agenta/ui/view-stack"

import {VersionHistorySkeleton} from "./VersionHistorySkeleton"

export interface AgentVersionHistoryParams {
    workflowId: string
    /** Opens on what this version changed. Without it, on the list. */
    versionId?: string
}

const Body = lazy(() => import("./AgentVersionHistoryViewBody"))

/** The agent's versions, what each one changed, and the way back to one. */
export const agentVersionHistoryView = defineView<AgentVersionHistoryParams>({
    id: "agent.versionHistory",
    apply: "immediate",
    Component: (props: ViewProps<AgentVersionHistoryParams>) => (
        <Suspense fallback={<VersionHistorySkeleton nav={props.nav} />}>
            <Body {...props} />
        </Suspense>
    ),
})
