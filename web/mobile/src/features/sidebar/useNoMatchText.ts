import {useCallback} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SessionFilterKey, SessionFilters} from "@agenta/navigation/sidebar"

/** What an empty list says while filters are on: one filter is named, several are not. */
export const useNoMatchText = () => {
    const t = useT(sidebarCatalog)
    return useCallback(
        (
            active: readonly SessionFilterKey[],
            filters: SessionFilters,
            nameOf: (agentId: string) => string,
        ): string => {
            const many = t("sidebar.noMatch.many")
            if (active.length !== 1) return many
            const [filter] = active
            switch (filter) {
                case "status":
                    return filters.status === "all" ? many : t(`sidebar.noMatch.${filters.status}`)
                case "type":
                    return filters.type === "all" ? many : t(`sidebar.noMatch.${filters.type}`)
                case "agentIds":
                    return filters.agentIds.length === 1
                        ? t("sidebar.noMatch.agent", {agent: nameOf(filters.agentIds[0])})
                        : many
                case "archivedOnly":
                    return t("sidebar.noMatch.archived")
                case "activity":
                case "childSessions":
                    return many
                default: {
                    const unknown: never = filter
                    return unknown
                }
            }
        },
        [t],
    )
}
