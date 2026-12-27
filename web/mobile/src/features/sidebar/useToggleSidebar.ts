import {useCallback} from "react"

import {sidebarCollapsedAtom} from "@agenta/navigation"
import {useSetAtom} from "jotai"

/** Closes the docked sidebar to its icons, or opens it again. */
export const useToggleSidebar = () => {
    const setCollapsed = useSetAtom(sidebarCollapsedAtom)
    return useCallback(() => setCollapsed((collapsed) => !collapsed), [setCollapsed])
}
