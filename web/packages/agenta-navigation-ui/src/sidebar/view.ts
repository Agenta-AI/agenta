import {createContext, useContext} from "react"

import type {SidebarView} from "@agenta/navigation/sidebar"

/** How the sidebar around a part shows. The shell provides it. */
export const SidebarViewContext = createContext<SidebarView>({
    collapsed: false,
    surface: "docked",
    short: false,
})

export const useSidebarView = () => useContext(SidebarViewContext)
