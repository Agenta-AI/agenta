import {createContext, useContext} from "react"

/** Where the sidebar renders: the desktop rail (and the tablet sheet), or the phone sheet. */
export type SidebarLayout = "rail" | "phone"

/** Set by the mount: the phone sidebar sheet provides "phone"; everything else is the rail. */
export const SidebarLayoutContext = createContext<SidebarLayout>("rail")

/** Whether the rail shows icons only; the shell provides it. */
export const SidebarCollapsedContext = createContext(false)

/** Sidebar icon actions: 24px beside text; on the icon rail, the page buttons' 28px and 16px icon. */
export const useSidebarActionSize = (): "icon-xs" | "icon-compact" =>
    useContext(SidebarCollapsedContext) ? "icon-compact" : "icon-xs"
