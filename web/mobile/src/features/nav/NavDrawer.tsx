import {useCallback, useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {SidebarShell, SidebarToaster} from "@agenta/navigation-ui/sidebar"
import {useIsPhone} from "@agenta/ui/phone"
import {Button, Sheet, SheetContent, SheetTitle, SheetTrigger} from "@agenta/ui/ui"
import {atom, useAtomValue} from "jotai"
import {useRouter} from "next/router"

import {
    currentSidebar,
    openAgentSidebar,
    type SelectedSidebar,
} from "../agent-sidebar/selectedSidebar"
import {usePageAgentId} from "../agent-sidebar/useAgentSidebarSync"
import {openSearchAtom} from "../search/searchWindow"
import {liveChatOpenAtom} from "../support/crispChat"

import {MenuIcon} from "./MenuIcon"
import {useRailScope} from "./railScope"
import {editSidebarOpenAtom} from "./sidebarSections"

/** The drawer has no icon rail, also when the docked sidebar is closed to one. */
const expandedAtom = atom(false)

/** Windows that open from the sidebar and stand outside it: the drawer makes way for them. */
const overlayOpenAtom = atom((get) => get(editSidebarOpenAtom) || get(liveChatOpenAtom))
/** A phone's search is a sheet over the drawer. */
const searchWindowOpenAtom = atom((get) => get(openSearchAtom)?.scope === "everything")

/** On a phone, the menu of an agent's page opens that agent's sidebar. */
const usePhoneAgentSidebar = (projectId: string, phone: boolean, open: boolean) => {
    const agentId = usePageAgentId(projectId)
    // The sidebar shown while the page's agent was not known yet. A newer choice wins over it.
    const waiting = useRef<SelectedSidebar | null>(null)
    const show = (id: string) => {
        if (currentSidebar().kind === "main") openAgentSidebar(id, "agents")
    }
    useEffect(() => {
        const shown = waiting.current
        if (!open) waiting.current = null
        if (!open || !shown || !agentId) return
        waiting.current = null
        if (currentSidebar() === shown) show(agentId)
    }, [agentId, open])
    return () => {
        if (!phone) return
        if (agentId) show(agentId)
        else waiting.current = currentSidebar()
    }
}

/** The page stays in view beside it, and a tap there closes it. */
const PHONE_SHEET = "ag-sb-phone inset-y-0 left-0 w-4/5 max-w-96 rounded-l-none sm:max-w-96"
const TABLET_SHEET = "w-80"

/** The menu button of a narrow window, and the sidebar it opens over the page. */
export const NavDrawer = ({workspaceId, projectId}: {workspaceId: string; projectId: string}) => {
    const t = useT(sidebarCatalog)
    const {asPath, events} = useRouter()
    const phone = useIsPhone()
    const [open, setOpen] = useState(false)
    const close = useCallback(() => setOpen(false), [])
    const searchOpen = useAtomValue(searchWindowOpenAtom)
    const overlayOpen = useAtomValue(overlayOpenAtom) || (searchOpen && !phone)
    useEffect(() => {
        if (overlayOpen) close()
    }, [close, overlayOpen])
    // At the start: the next page can take a while to load.
    useEffect(() => {
        events.on("routeChangeStart", close)
        return () => events.off("routeChangeStart", close)
    }, [close, events])
    const showPageAgent = usePhoneAgentSidebar(projectId, phone, open)
    const scope = useRailScope(workspaceId, projectId)

    return (
        <Sheet
            open={open}
            onOpenChange={(next) => {
                if (next) showPageAgent()
                setOpen(next)
            }}
        >
            <SheetTrigger asChild>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-compact"
                    aria-label={t("sidebar.open")}
                    className="relative lg:hidden"
                >
                    <MenuIcon aria-hidden className="size-5" />
                </Button>
            </SheetTrigger>
            {open ? null : <SidebarToaster place="window" />}
            <SheetContent
                side="left"
                data-testid="sidebar-sheet"
                aria-describedby={undefined}
                onEscapeKeyDown={(event) => {
                    // In a session's name field, Escape ends the rename only.
                    if (event.target instanceof HTMLInputElement) event.preventDefault()
                }}
                overlayClassName={phone ? "ag-sb-phone-scrim" : undefined}
                className={phone ? PHONE_SHEET : TABLET_SHEET}
            >
                <SheetTitle className="sr-only">{t("sidebar.label")}</SheetTitle>
                <SidebarShell
                    key={scope.id}
                    surface={phone ? "phone" : "tablet"}
                    collapsedAtom={expandedAtom}
                    path={asPath}
                    scope={scope}
                    onDismiss={close}
                    onNavigate={close}
                />
            </SheetContent>
        </Sheet>
    )
}
