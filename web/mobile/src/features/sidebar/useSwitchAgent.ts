import {useCallback} from "react"

import {useQueryClient} from "@tanstack/react-query"
import Router, {useRouter} from "next/router"

import {latestAgentSessionId} from "../agent-pages/openAgentFromList"
import {currentSidebar, openAgentSidebar} from "../agent-sidebar/selectedSidebar"
import {switchTarget} from "../agent-sidebar/switchAgent"
import {startBlankSession} from "../chat/useStartBlankSession"

import type {SidebarPlace} from "./place"

/** Shows another agent's sidebar, and the same kind of page of that agent. */
export const useSwitchAgent = ({projectId, projectURL}: SidebarPlace) => {
    const router = useRouter()
    const queryClient = useQueryClient()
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
                latestSessionId: (id) => latestAgentSessionId(queryClient, projectId, id),
            }).catch(() => undefined)
            // It failed: the page stays. Or the person went on: their newer choice wins.
            if (href === undefined || currentSidebar() !== choice || Router.asPath !== fromPath)
                return
            if (href) void router.push(href)
            else startBlankSession(projectURL, agentId)
        },
        [projectId, projectURL, queryClient, router],
    )
}
