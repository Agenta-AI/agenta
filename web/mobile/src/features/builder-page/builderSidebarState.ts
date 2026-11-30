import Router from "next/router"

import {isBuilderRoute} from "../agent-sidebar/agentSidebarRoute"
import {setSelectedSidebar} from "../agent-sidebar/selectedSidebar"

export const showBuilderSidebar = () => setSelectedSidebar({kind: "builder", from: "main"})

/** Expand in place on Builder; elsewhere, open a new Builder chat. */
export const openBuilderPage = (projectURL: string) => {
    showBuilderSidebar()
    if (!isBuilderRoute(Router.pathname)) void Router.push(`${projectURL}/builder`)
}
