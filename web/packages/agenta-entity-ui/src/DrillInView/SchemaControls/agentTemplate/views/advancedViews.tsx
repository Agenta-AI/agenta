import {defineView, useViewForm} from "@agenta/ui/view-stack"

import {lazyView} from "./lazyView"
import {AdvancedSkeleton, SandboxSkeleton, PartToolsSkeleton} from "./PartHero"

export type AdvancedViewParams = Record<string, never>

/** "Advanced": one row for each part that applies to the agent; a row opens the part. */
export const advancedView = defineView<AdvancedViewParams>({
    id: "agent.advanced",
    apply: "immediate",
    readOnlyOnPhone: true,
    Component: lazyView(() => import("./AdvancedViewBody"), <AdvancedSkeleton />),
})

/** "Sandbox": a pick changes the configuration at once. */
export const sandboxView = defineView<AdvancedViewParams>({
    id: "agent.advanced.sandbox",
    apply: "immediate",
    readOnlyOnPhone: true,
    Component: lazyView(() => import("./SandboxViewBody"), <SandboxSkeleton />),
})

/** No footer until there is a list to save. */
const AgentaToolsLoading = () => {
    useViewForm({dirty: false, blocked: null, save: async () => "stay", actionRow: false})
    return <PartToolsSkeleton part="agentaTools" />
}

/** "Agenta tools": it saves with the agent. */
export const agentaToolsView = defineView<AdvancedViewParams>({
    id: "agent.advanced.agentaTools",
    apply: "on_save",
    readOnlyOnPhone: true,
    Component: lazyView(() => import("./AgentaToolsViewBody"), <AgentaToolsLoading />),
})

/** "Build kit": the playground's own state in this browser, changed at once, on a phone too. */
export const buildKitView = defineView<AdvancedViewParams>({
    id: "agent.advanced.buildKit",
    apply: "immediate",
    Component: lazyView(() => import("./BuildKitViewBody"), <PartToolsSkeleton part="buildKit" />),
})
