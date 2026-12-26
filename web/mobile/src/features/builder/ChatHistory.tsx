import {useDeferredValue, useState} from "react"

import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {PaneInnerView} from "@agenta/ui/pane"

import {ChatHistoryList} from "./ChatHistoryList"
import {useBuilderChatList} from "./useBuilderChatList"

/** "Chat history": every chat about this subject, newest first, with a search by title. */
export const ChatHistory = ({
    userId,
    projectId,
    subjectKey,
    onBack,
    onOpen,
    onNewChat,
    emptyText,
}: {
    userId: string
    projectId: string
    subjectKey: string
    /** Back to the chat, which stayed mounted. */
    onBack: () => void
    onOpen: (sessionId: string) => void
    onNewChat: () => void
    emptyText: string
}) => {
    const t = useT(builderPanelCatalog)
    const [search, setSearch] = useState("")
    const query = useDeferredValue(search)
    const list = useBuilderChatList({userId, projectId, subjectKey, search: query})
    return (
        <PaneInnerView
            crumbs={[
                {
                    key: "chat",
                    title: {kind: "text", text: t("builder.panel.chat")},
                    onSelect: onBack,
                },
                {key: "history", title: {kind: "text", text: t("builder.panel.chatHistory")}},
            ]}
            onBack={onBack}
        >
            <ChatHistoryList
                rows={list.rows}
                // A new search with no rows on screen yet loads, rather than saying nothing matches.
                pending={
                    list.pending ||
                    (list.rows.length === 0 && (list.refreshing || query !== search))
                }
                searching={list.refreshing}
                failed={list.failed}
                retrying={list.retrying}
                search={search}
                onSearch={setSearch}
                onRetry={list.retry}
                onOpen={onOpen}
                onNewChat={onNewChat}
                emptyText={emptyText}
            />
        </PaneInnerView>
    )
}
