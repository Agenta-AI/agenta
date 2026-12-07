import {useEffect, useMemo, useState} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import {CommandPalette, type CommandPaletteGroup} from "@agenta/navigation-ui"
import {sessionActivityAt} from "@agenta/sessions/row"
import {useRouter} from "next/router"

import {builderChatHref} from "../builder/builderChatHref"
import {sessionStatusMark} from "../nav/sessionStatusMark"

import {chatDayLabel} from "./chatDayLabel"
import {useBuilderChats} from "./useBuilderChats"

/** The search waits this long after the last key: it is a server request. */
const SEARCH_DEBOUNCE_MS = 300

/**
 * The search window over the builder chats (B06): the production search window, opened from
 * the search button next to "Chats". It searches every builder chat by title on the server.
 * Mounted only while open, so each opening starts with an empty field.
 */
export const BuilderChatSearchWindow = ({
    workspaceId,
    projectId,
    onOpenChange,
}: {
    workspaceId: string
    projectId: string
    onOpenChange: (open: boolean) => void
}) => {
    const t = useT(builderPageCatalog, navigationCatalog)
    const router = useRouter()
    const [query, setQuery] = useState("")
    const [term, setTerm] = useState("")
    useEffect(() => {
        const timer = setTimeout(() => setTerm(query.trim()), SEARCH_DEBOUNCE_MS)
        return () => clearTimeout(timer)
    }, [query])
    // With no term this is the sidebar's own list query, so opening the window sends nothing new.
    const chats = useBuilderChats(term)
    const searching = chats.stale || term !== query.trim()
    // Strings, not `t`: a new language changes them, and the list builds again.
    const today = t("builder.page.today")
    const yesterday = t("builder.page.yesterday")
    const untitled = t("builder.page.untitledChat")
    const groups = useMemo<CommandPaletteGroup[]>(() => {
        const now = new Date()
        const words = {today, yesterday}
        return [
            {
                key: "builder-chats",
                // No heading: the window lists one kind of thing.
                heading: "",
                // The previous term's rows are not matches for this one: hidden while the new
                // term waits for its debounce or for the server.
                entries: (searching ? [] : chats.rows).map((row) => ({
                    key: row.session_id,
                    label: row.name?.trim() || untitled,
                    icon: sessionStatusMark(row.flags?.is_running ? "running" : null),
                    hint: chatDayLabel(sessionActivityAt(row), now, words),
                    href: builderChatHref({workspaceId, projectId, sessionId: row.session_id}),
                })),
            },
        ]
    }, [chats.rows, projectId, searching, today, untitled, workspaceId, yesterday])
    return (
        <CommandPalette
            open
            onOpenChange={onOpenChange}
            query={query}
            onQueryChange={setQuery}
            groups={groups}
            loading={chats.pending || searching}
            onNavigate={(href) => void router.push(href)}
            placeholder={t("navigation.items.searchChats")}
        />
    )
}
