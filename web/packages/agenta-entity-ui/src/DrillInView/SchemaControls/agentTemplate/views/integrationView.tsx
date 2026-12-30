import {personalAccountsAccessAtom} from "@agenta/entities/secret"
import {defineView, type ConfigItemRef} from "@agenta/ui/view-stack"
import {useAtomValue} from "jotai"

import {lazyView} from "./lazyView"
import {ToolPermissionsViewSkeleton} from "./ToolPermissionsViewSkeleton"

export interface IntegrationViewParams {
    /** The integration, by its key in the agent's tools. */
    item: ConfigItemRef
}

const IntegrationViewSkeleton = () => (
    <ToolPermissionsViewSkeleton
        account={useAtomValue(personalAccountsAccessAtom) === "on" ? "switch-and-select" : "select"}
    />
)

/** One integration of the agent: its account and what the agent may do with it. */
export const integrationView = defineView<IntegrationViewParams>({
    id: "agent.integration",
    apply: "immediate",
    section: "integrations",
    Component: lazyView(() => import("./IntegrationViewBody"), <IntegrationViewSkeleton />),
})
