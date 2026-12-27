import {useState} from "react"

import {loadWithText, useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {SidebarIconButton} from "@agenta/navigation-ui/sidebar"
import {MagnifyingGlassIcon} from "@phosphor-icons/react"
import dynamic from "next/dynamic"

const SearchWindow = dynamic(
    () => loadWithText(() => import("./SearchWindow")).then((m) => m.SearchWindow),
    {ssr: false},
)

/** The search over the builder's sessions, on the first heading's line. */
export const SearchButton = ({projectURL}: {projectURL: string}) => {
    const t = useT(sidebarCatalog)
    const [open, setOpen] = useState(false)
    return (
        <>
            <SidebarIconButton
                label={t("sidebar.searchSessions")}
                tooltip={false}
                onClick={() => setOpen(true)}
            >
                <MagnifyingGlassIcon />
            </SidebarIconButton>
            {open ? <SearchWindow projectURL={projectURL} onClose={() => setOpen(false)} /> : null}
        </>
    )
}
