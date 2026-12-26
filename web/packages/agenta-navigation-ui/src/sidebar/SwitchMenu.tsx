import {useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SidebarFailure} from "@agenta/navigation/sidebar"

import {
    MENU_SEARCH_FROM,
    MenuFailure,
    MenuItem,
    MenuLoading,
    MenuNote,
    MenuScroll,
    MenuSearch,
} from "./menuParts"

export interface SwitchEntry {
    key: string
    name: string
    link?: string
    current?: boolean
    onSelect?: () => void
}

export type SwitchState =
    | {kind: "loading"}
    | ({kind: "failed"} & SidebarFailure)
    | {kind: "ready"; entries: readonly SwitchEntry[]}

export const matchesText = (name: string, text: string) =>
    name.toLowerCase().includes(text.trim().toLowerCase())

/** The rows a menu switches between, with a search field when there are many. */
export const SwitchList = ({
    state,
    icon,
    texts,
    keepOpen,
    header,
}: {
    state: SwitchState
    icon: ReactNode
    texts: {search: string; empty: string; noMatch: (search: string) => string}
    keepOpen?: boolean
    /** Between the search field and the rows. */
    header?: ReactNode
}) => {
    const [search, setSearch] = useState("")
    if (state.kind !== "ready")
        return (
            <>
                {header}
                {state.kind === "loading" ? <MenuLoading /> : <MenuFailure {...state} />}
            </>
        )
    const many = state.entries.length > MENU_SEARCH_FROM
    const shown = many
        ? state.entries.filter((entry) => matchesText(entry.name, search))
        : state.entries
    return (
        <>
            {many ? <MenuSearch label={texts.search} value={search} onChange={setSearch} /> : null}
            {header}
            {shown.length ? (
                <MenuScroll long={many}>
                    {shown.map((entry) => (
                        <MenuItem
                            key={entry.key}
                            icon={icon}
                            label={entry.name}
                            link={entry.link}
                            checked={entry.current}
                            keepOpen={keepOpen}
                            onSelect={entry.onSelect}
                        />
                    ))}
                </MenuScroll>
            ) : (
                <MenuNote>
                    {state.entries.length ? texts.noMatch(search.trim()) : texts.empty}
                </MenuNote>
            )}
        </>
    )
}

/** The agents of a menu, in the words every menu of agents uses. */
export const AgentSwitchList = ({state, icon}: {state: SwitchState; icon: ReactNode}) => {
    const t = useT(sidebarCatalog)
    return (
        <SwitchList
            state={state}
            icon={icon}
            texts={{
                search: t("sidebar.searchAgents"),
                empty: t("sidebar.noAgents"),
                noMatch: (search) => t("sidebar.noAgentMatch", {search}),
            }}
        />
    )
}
