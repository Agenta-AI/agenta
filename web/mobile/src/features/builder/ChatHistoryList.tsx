import {useRef} from "react"

import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {EmptyBlock, ListGroup, ListGroupSkeleton, SearchInput} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {ChatCircle, MagnifyingGlass} from "@phosphor-icons/react"

import {ChatRows, ChatsFailedRow} from "./ChatRows"
import type {BuilderChatRow} from "./useBuilderChatList"

interface ChatHistoryListProps {
    rows: readonly BuilderChatRow[]
    pending: boolean
    /** The rows answer an earlier search while the new one loads. */
    searching: boolean
    failed: boolean
    retrying: boolean
    search: string
    onSearch: (search: string) => void
    onRetry: () => void
    onOpen: (sessionId: string) => void
    emptyText: string
    onNewChat: () => void
}

/** The search field and the rows of "Chat history", newest first. */
export const ChatHistoryList = ({
    rows,
    pending,
    searching,
    failed,
    retrying,
    search,
    onSearch,
    onRetry,
    onOpen,
    emptyText,
    onNewChat,
}: ChatHistoryListProps) => {
    const t = useT(builderPanelCatalog, commonCatalog)
    const field = useRef<HTMLInputElement>(null)

    let body
    if (failed)
        body = (
            <ListGroup aria-label={t("builder.panel.chatHistory")}>
                <ChatsFailedRow
                    text={t("builder.panel.listFailed")}
                    onRetry={onRetry}
                    retrying={retrying}
                />
            </ListGroup>
        )
    else if (pending) body = <ListGroupSkeleton rows={6} mark={false} end />
    else if (rows.length > 0)
        body = (
            <ListGroup aria-label={t("builder.panel.chatHistory")}>
                <ChatRows rows={rows} onOpen={onOpen} />
            </ListGroup>
        )
    else if (search.trim())
        body = (
            <EmptyBlock
                icon={<MagnifyingGlass aria-hidden />}
                title={t("builder.panel.noChatMatches")}
                description={t("builder.panel.tryAnotherWord")}
                action={{
                    label: t("common.clearSearch"),
                    onSelect: () => {
                        onSearch("")
                        field.current?.focus()
                    },
                }}
            />
        )
    else
        body = (
            <EmptyBlock
                icon={<ChatCircle aria-hidden />}
                title={emptyText}
                action={{label: t("builder.panel.newChat"), onSelect: onNewChat}}
            />
        )

    return (
        <div className="flex min-h-0 flex-1 flex-col" data-testid="builder-chat-history">
            <PaneBody>
                <SearchInput
                    ref={field}
                    value={search}
                    onChange={(event) => onSearch(event.target.value)}
                    placeholder={t("builder.panel.searchChats")}
                    aria-label={t("builder.panel.searchChats")}
                    loading={searching}
                    // A failed search stays editable, so the person can change it.
                    disabled={failed && !search}
                />
                {body}
            </PaneBody>
        </div>
    )
}
