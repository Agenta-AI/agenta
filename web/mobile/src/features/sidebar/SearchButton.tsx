import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {SidebarIconButton} from "@agenta/navigation-ui/sidebar"
import {MagnifyingGlassIcon} from "@phosphor-icons/react"

import {openSearch, type OpenSearch} from "../search/searchWindow"

/** The search over the builder's sessions, or over everything, from a sidebar. */
export const SearchButton = ({scope}: {scope: OpenSearch["scope"]}) => {
    const t = useT(sidebarCatalog)
    return (
        <SidebarIconButton
            label={t(scope === "builder" ? "sidebar.searchSessions" : "sidebar.search")}
            tooltip={false}
            onClick={() => openSearch(scope)}
        >
            <MagnifyingGlassIcon />
        </SidebarIconButton>
    )
}
