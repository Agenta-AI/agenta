import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {SearchInput, SkeletonRows} from "@agenta/ui/composed"
import {MagnifyingGlass} from "@phosphor-icons/react"

import {cn} from "@/lib/utils"

import {ChatRow} from "./ChatRow"
import {ChatHistoryEmpty} from "./states/ChatHistoryEmpty"
import {ChatListFailed} from "./states/ChatListFailed"
import type {BuilderChatRow} from "./useBuilderChatList"

/** What "Chat history" shows, for a list in any state. */
interface ChatHistoryListProps {
    rows: readonly BuilderChatRow[]
    pending: boolean
    failed: boolean
    /** The search the rows answer. */
    search: string
    onSearch: (search: string) => void
    onRetry: () => void
    onOpen: (sessionId: string) => void
    /** The empty list's text; the default names an agent. */
    emptyText?: string
    /** Starts a chat from the empty history. */
    onNewChat?: () => void
    /** On a phone (M06): rows of 56 px with a line under each, edge to edge. */
    phone?: boolean
}

/** The search field and the rows of "Chat history", newest first. */
export const ChatHistoryList = ({
    rows,
    pending,
    failed,
    search,
    onSearch,
    onRetry,
    onOpen,
    emptyText,
    onNewChat,
    phone = false,
}: ChatHistoryListProps) => {
    const t = useT(builderPanelCatalog)
    const now = Date.now()

    let body
    if (pending)
        body = phone ? (
            // The phone rows are 56 px with no gap between them (M06).
            <SkeletonRows count={6} className="gap-1 px-4" rowClassName="h-row-single rounded-md" />
        ) : (
            // The loaded rows' height and gap (STATE-02).
            <SkeletonRows count={6} className="gap-1" rowClassName="h-row-single rounded-md" />
        )
    else if (failed) body = <ChatListFailed onRetry={onRetry} />
    else if (rows.length === 0 && search.trim())
        body = (
            <p className="m-0 px-2 py-1.5 text-meta text-muted-foreground">
                {t("builder.panel.noChatMatches")}
            </p>
        )
    else if (rows.length === 0)
        body = (
            <ChatHistoryEmpty
                title={emptyText ?? t("builder.panel.noChatsYet")}
                onNewChat={onNewChat}
            />
        )
    else
        body = (
            <>
                {rows.map((row) => (
                    <ChatRow
                        key={row.session_id}
                        row={row}
                        now={now}
                        onOpen={onOpen}
                        layout={phone ? "phoneHistory" : "panel"}
                    />
                ))}
            </>
        )

    return (
        <div className="flex min-h-0 flex-1 flex-col" data-testid="builder-chat-history">
            <label className="block shrink-0 px-4 pt-3 pb-2">
                <SearchInput
                    value={search}
                    onChange={(event) => onSearch(event.target.value)}
                    placeholder={t("builder.panel.searchChats")}
                    aria-label={t("builder.panel.searchChats")}
                    // Phone: no clear button (M06); touch.css raises the field to 16px on touch.
                    prefix={
                        <MagnifyingGlass aria-hidden size={14} className="text-muted-foreground" />
                    }
                    allowClear={!phone}
                    size="compact-search"
                    className="gap-2 border-border-muted"
                />
            </label>
            <div
                className={cn(
                    "ag-scroll-quiet flex min-h-0 flex-1 flex-col overflow-y-auto",
                    // Desktop: the rows reach 2 px from the scrollbar gutter (S09).
                    // One-line rows are 4 px apart (ROW-04), as in "Recent chats".
                    phone ? "gap-1 pb-3" : "gap-1 pb-3 pl-2 pr-0.5",
                )}
            >
                {body}
            </div>
        </div>
    )
}
