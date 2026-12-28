import {useMemo} from "react"

import {
    agentWorkflowsListQueryStateAtom,
    appWorkflowsAgentFlagsQueryAtom,
    appWorkflowsListQueryAtom,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    applyManualOrder,
    SIDEBAR_AGENT_GROUP_ZONE,
    sidebarManualOrderAtomFamily,
} from "@agenta/navigation"
import {agentChatCountsAtom} from "@agenta/navigation/sidebar"
import type {SwitchEntry, SwitchState} from "@agenta/navigation-ui/sidebar"
import {useAtomValue} from "jotai"

import {AgentTile} from "./AgentTile"

/** The project's agents for a menu, in the order the main sidebar has their headings. */
export const useAgentSwitch = (
    toEntry: (agentId: string) => Omit<SwitchEntry, "key" | "name" | "icon">,
): SwitchState => {
    const t = useT(sidebarCatalog)
    const catalog = useAtomValue(agentWorkflowsListQueryStateAtom)
    const {refetch: refetchApps} = useAtomValue(appWorkflowsListQueryAtom)
    const {refetch: refetchFlags} = useAtomValue(appWorkflowsAgentFlagsQueryAtom)
    const counts = useAtomValue(agentChatCountsAtom)
    const manual = useAtomValue(sidebarManualOrderAtomFamily(SIDEBAR_AGENT_GROUP_ZONE))

    return useMemo((): SwitchState => {
        if (catalog.isError && !catalog.data.length)
            return {
                kind: "failed",
                text: t("sidebar.agentsFailed"),
                onRetry: () => {
                    void refetchApps()
                    void refetchFlags()
                },
                retrying: Boolean(catalog.isFetching),
            }
        if (catalog.isPending) return {kind: "loading"}
        const agents = catalog.data
            .map(({id, name}) => ({id, name: name?.trim() || t("sidebar.heading.agent")}))
            .sort(
                (a, b) =>
                    (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) ||
                    a.name.localeCompare(b.name),
            )
        return {
            kind: "ready",
            entries: applyManualOrder(agents, ({id}) => `agent:${id}`, [...manual], "trail").map(
                ({id, name}) => ({key: id, name, icon: <AgentTile agentId={id} />, ...toEntry(id)}),
            ),
        }
    }, [catalog, counts, manual, refetchApps, refetchFlags, t, toEntry])
}
