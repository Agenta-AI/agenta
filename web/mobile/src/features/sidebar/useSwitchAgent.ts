import {useCallback} from "react"

import {querySessionsFlatPage} from "@agenta/entities/session"
import Router, {useRouter} from "next/router"

import {currentSidebar, openAgentSidebar} from "../agent-sidebar/selectedSidebar"
import {switchTarget} from "../agent-sidebar/switchAgent"
import {startBlankSession} from "../chat/useStartBlankSession"

import type {SidebarPlace} from "./place"

/** Shows another agent's sidebar, and the same kind of page of that agent. */
export const useSwitchAgent = ({projectId, projectURL}: SidebarPlace) => {
    const router = useRouter()
    return useCallback(
        async (agentId: string) => {
            const fromPath = router.asPath
            const current = currentSidebar()
            const choice = openAgentSidebar(
                agentId,
                current.kind === "agent" ? current.from : "agents",
            )
            const href = await switchTarget({
                projectURL,
                pathname: router.pathname,
                query: router.query,
                pickedAgentId: agentId,
                latestSessionId: async (id) => {
                    const page = await querySessionsFlatPage({
                        projectId,
                        references: [{id}],
                        includeArchived: false,
                        limit: 1,
                        order: "descending",
                    })
                    if (!page) throw new Error("The latest session did not load")
                    return page.sessions[0]?.session_id ?? null
                },
            }).catch(() => undefined)
            // It failed: the page stays. Or the person went on: their newer choice wins.
            if (href === undefined || currentSidebar() !== choice || Router.asPath !== fromPath)
                return
            if (href) void router.push(href)
            else startBlankSession(projectURL, agentId)
        },
        [projectId, projectURL, router],
    )
}
