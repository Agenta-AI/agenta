import {createContext, useContext, type ReactNode} from "react"

import type {SidebarView} from "@agenta/navigation/sidebar"

/** How the sidebar around a part shows. The shell provides it. */
export const SidebarViewContext = createContext<SidebarView>({
    collapsed: false,
    surface: "docked",
    short: false,
})

/** Search and the list's own control, in a phone's header. */
export const HeaderToolsContext = createContext<ReactNode>(null)

export const useSidebarView = () => useContext(SidebarViewContext)
