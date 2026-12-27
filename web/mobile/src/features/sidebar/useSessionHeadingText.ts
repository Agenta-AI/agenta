import {useCallback, useMemo} from "react"

import {formatDate, useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {agentNameAtomFamily, type SessionHeading} from "@agenta/navigation/sidebar"
import {atom, useAtomValue} from "jotai"

import {isBuilderAgent} from "../builder/isBuilderAgent"

/** The names of a set of agents. An agent without a name reads as "Agent". */
export const useAgentNames = (agentIds: readonly string[]) => {
    const t = useT(sidebarCatalog)
    const key = [...agentIds].sort().join(",")
    const names = useAtomValue(
        useMemo(
            () =>
                atom(
                    (get) =>
                        new Map(
                            key
                                .split(",")
                                .filter(Boolean)
                                .map((id) => [id, get(agentNameAtomFamily(id))]),
                        ),
                ),
            [key],
        ),
    )
    return useCallback(
        (agentId: string) =>
            isBuilderAgent(agentId)
                ? t("sidebar.page.builder")
                : (names.get(agentId) ?? t("sidebar.heading.agent")),
        [names, t],
    )
}

/** The words of a heading. */
export const useSessionHeadingText = (nameOf: (agentId: string) => string) => {
    const t = useT(sidebarCatalog)
    return useCallback(
        (heading: SessionHeading): string => {
            switch (heading.kind) {
                case "agent":
                    return nameOf(heading.agentId)
                case "day":
                    return formatDate(heading.date, {
                        month: "short",
                        day: "numeric",
                        year: heading.thisYear ? undefined : "numeric",
                    })
                case "status":
                    return heading.status === "idle" || heading.status === "waiting"
                        ? t(`sidebar.status.${heading.status}`)
                        : t(`sidebar.mark.${heading.status}`)
                case "no-agent":
                    return t("sidebar.heading.noAgent")
                case "undated":
                    return t("sidebar.heading.earlier")
                case "pinned":
                case "recent":
                case "today":
                case "yesterday":
                case "automations":
                    return t(`sidebar.heading.${heading.kind}`)
                default: {
                    const unknown: never = heading
                    return unknown
                }
            }
        },
        [nameOf, t],
    )
}
