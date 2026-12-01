import Router from "next/router"

import {isBuilderRoute} from "../agent-sidebar/agentSidebarRoute"
import {
    currentSidebar,
    setSelectedSidebar,
    type SelectedSidebar,
} from "../agent-sidebar/selectedSidebar"

export const showBuilderSidebar = () => setSelectedSidebar({kind: "builder"})

/** The latest move to Builder still in flight, and the sidebar from before the first one. */
let pendingOpen: {id: number; previous: SelectedSidebar} | null = null
let openCount = 0

/** Expand in place on Builder; elsewhere, open a new Builder chat. */
export const openBuilderPage = (projectURL: string) => {
    if (isBuilderRoute(Router.pathname)) {
        showBuilderSidebar()
        return
    }
    const id = ++openCount
    pendingOpen = {id, previous: pendingOpen?.previous ?? currentSidebar()}
    const {previous} = pendingOpen
    showBuilderSidebar()
    // A refused navigation (an unsaved-edit guard) keeps the page, so it keeps its sidebar too.
    // Only the latest move decides: an older one that settles later changes nothing.
    const settle = (moved: boolean) => {
        if (pendingOpen?.id !== id) return
        pendingOpen = null
        if (!moved && !isBuilderRoute(Router.pathname) && currentSidebar().kind === "builder")
            setSelectedSidebar(previous)
    }
    Router.push(`${projectURL}/builder`).then(settle, () => settle(false))
}
