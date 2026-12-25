import {useCallback, useEffect, useMemo, useState} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import {CommandPalette, type CommandPaletteGroup} from "@agenta/navigation-ui"
import {sessionActivityAt} from "@agenta/sessions/row"
import {useRouter} from "next/router"

import {builderChatHref} from "../builder/builderChatHref"
import {useChatAgeLabel} from "../builder/useChatAgeLabel"
import {sessionStatusMark} from "../nav/sessionStatusMark"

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
    const age = useChatAgeLabel()
    // The previous term's rows are not matches for this one: hidden while the new term waits for
    // its debounce or for the server.
    const hidden = searching || chats.failed
    const groups = useMemo<CommandPaletteGroup[]>(() => {
        const now = Date.now()
        return [
            {
                key: "builder-chats",
                // No heading: the window lists one kind of thing.
                heading: "",
                entries: (hidden ? [] : chats.rows).map((row) => ({
                    key: row.session_id,
                    label: row.name?.trim() || t("builder.page.untitledChat"),
                    hint: (
                        <span className="flex items-center gap-2 tabular-nums">
                            {row.flags?.is_running ? sessionStatusMark("running") : null}
                            {age(sessionActivityAt(row), now)}
                        </span>
                    ),
                    href: builderChatHref({workspaceId, projectId, sessionId: row.session_id}),
                })),
            },
        ]
    }, [age, chats.rows, hidden, projectId, t, workspaceId])
    const navigate = useCallback((href: string) => void router.push(href), [router])
    return (
        <CommandPalette
            open
            onOpenChange={onOpenChange}
            query={query}
            onQueryChange={setQuery}
            groups={groups}
            loading={!chats.failed && (chats.pending || searching)}
            failed={
                chats.failed
                    ? {
                          text: t("builder.page.chatSearchFailed"),
                          onRetry: chats.retry,
                          retrying: chats.retrying,
                      }
                    : undefined
            }
            noMatchText={t("builder.page.noChatMatches", {query: query.trim()})}
            emptyText={t("builder.page.noChatsYet")}
            onNavigate={navigate}
            placeholder={t("navigation.items.searchChats")}
        />
    )
}
