import {useDeferredValue, useState} from "react"

import {ChatHistoryList} from "./ChatHistoryList"
import {useBuilderChatList} from "./useBuilderChatList"

/**
 * "Chat history" in the panel: every chat about this subject, newest first, with the title search
 * of the sessions query.
 */
export const ChatHistory = ({
    userId,
    projectId,
    subjectKey,
    onOpen,
    onNewChat,
    emptyText,
    phone = false,
}: {
    userId: string
    projectId: string
    subjectKey: string
    onOpen: (sessionId: string) => void
    onNewChat?: () => void
    /** The empty list's text; the default names an agent. */
    emptyText?: string
    phone?: boolean
}) => {
    const [search, setSearch] = useState("")
    const query = useDeferredValue(search)
    const list = useBuilderChatList({userId, projectId, subjectKey, search: query})
    return (
        <ChatHistoryList
            rows={list.rows}
            // A new search with no rows on screen yet loads, rather than saying nothing matches.
            pending={list.pending || (list.refreshing && list.rows.length === 0)}
            failed={list.failed}
            search={search}
            onSearch={setSearch}
            onRetry={list.retry}
            onOpen={onOpen}
            onNewChat={onNewChat}
            emptyText={emptyText}
            phone={phone}
        />
    )
}
