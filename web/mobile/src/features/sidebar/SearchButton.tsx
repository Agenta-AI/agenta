import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {SidebarIconButton} from "@agenta/navigation-ui/sidebar"
import {MagnifyingGlassIcon} from "@phosphor-icons/react"

import {openSearch} from "../search/searchWindow"

/** The search over the builder's sessions, on the first heading's line. */
export const SearchButton = () => {
    const t = useT(sidebarCatalog)
    return (
        <SidebarIconButton
            label={t("sidebar.searchSessions")}
            tooltip={false}
            onClick={() => openSearch("builder")}
        >
            <MagnifyingGlassIcon />
        </SidebarIconButton>
    )
}
