import Router from "next/router"

import {isBuilderRoute} from "../agent-sidebar/agentSidebarRoute"
import {currentSidebar, setSelectedSidebar} from "../agent-sidebar/selectedSidebar"

export const showBuilderSidebar = () => setSelectedSidebar({kind: "builder"})

/** Expand in place on Builder; elsewhere, open a new Builder chat. */
export const openBuilderPage = (projectURL: string) => {
    if (isBuilderRoute(Router.pathname)) {
        showBuilderSidebar()
        return
    }
    const previous = currentSidebar()
    showBuilderSidebar()
    // A refused navigation (an unsaved-edit guard) keeps the page, so it keeps its sidebar too.
    const restore = () => {
        if (!isBuilderRoute(Router.pathname) && currentSidebar().kind === "builder")
            setSelectedSidebar(previous)
    }
    Router.push(`${projectURL}/builder`).then((moved) => {
        if (!moved) restore()
    }, restore)
}
