import {
    agentWorkflowsListQueryStateAtom,
    invalidateWorkflowsListCache,
} from "@agenta/entities/workflow"
import {AgentChip} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import agentPickerCatalog from "@agenta/i18n/catalogs/entityUi.agentPicker"
import {useIsPanePhone, type PaneSearchListProps, type SearchMenuList} from "@agenta/ui/pane"
import {useAtomValue} from "jotai"

import type {AgentRef} from "./paneAgent"

/** The project's agents as a search list; a pick names the agent. */
export const useAgentSearch = (
    onPick: (agent: AgentRef) => void,
    selectedId: string | null = null,
): PaneSearchListProps => {
    const t = useT(builderPageCatalog, agentPickerCatalog)
    const query = useAtomValue(agentWorkflowsListQueryStateAtom)
    const agents = query.data ?? []
    const markSize = useIsPanePhone() ? 24 : 16

    let list: SearchMenuList
    if (!agents.length && query.isPending) list = {kind: "loading"}
    else if (!agents.length && query.isError)
        list = {
            kind: "error",
            text: t("builder.page.agentsFailed"),
            onRetry: () => void invalidateWorkflowsListCache(),
            retrying: Boolean(query.isFetching),
        }
    else
        list = {
            kind: "ready",
            groups: [
                {
                    key: "agents",
                    rows: agents.map((agent) => {
                        const name = agent.name?.trim() || agent.slug?.trim() || ""
                        return {
                            key: agent.id,
                            label: name || t("entityUi.agentPicker.untitledAgent"),
                            keywords: agent.description ?? undefined,
                            mark: <AgentChip workflowId={agent.id} size={markSize} />,
                            checked: agent.id === selectedId,
                            onSelect: () => onPick({id: agent.id, name}),
                        }
                    }),
                },
            ],
        }
    return {
        title: t("builder.page.pickAgent"),
        placeholder: t("entityUi.agentPicker.searchAgents"),
        heading: t("builder.page.pickAgent"),
        emptyText: t("entityUi.agentPicker.noAgentsYet"),
        noMatchText: (search) => t("entityUi.agentPicker.noAgentsMatch", {query: search}),
        list,
    }
}
