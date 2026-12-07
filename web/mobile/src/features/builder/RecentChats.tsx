import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {Button} from "@agenta/ui/ui"

import {cn} from "@/lib/utils"

import {ChatRow} from "./ChatRow"
import {ChatListFailed} from "./states/ChatListFailed"
import type {BuilderChatRow} from "./useBuilderChatList"

const RECENT_CHATS = 3

/**
 * "Recent chats" under a new chat: the three newest chats about this agent, and "View all". No
 * stored chat: nothing.
 */
export const RecentChats = ({
    rows,
    failed,
    onRetry,
    onOpen,
    onViewAll,
    phone = false,
}: {
    rows: readonly BuilderChatRow[]
    failed: boolean
    onRetry: () => void
    onOpen: (sessionId: string) => void
    onViewAll: () => void
    /** On a phone (M04): the rows sit 4 px in from the edge. */
    phone?: boolean
}) => {
    const t = useT(builderPanelCatalog)
    const now = Date.now()
    if (!failed && rows.length === 0) return null
    return (
        <div
            // One-line rows are 4 px apart (ROW-04).
            className="flex flex-col gap-1"
            data-testid="builder-recent-chats"
        >
            <div
                className={cn(
                    "flex items-center pb-1 text-meta text-muted-foreground",
                    phone ? "px-1" : "px-2",
                )}
            >
                <span className="flex-1">{t("builder.panel.recentChats")}</span>
                {failed ? null : (
                    <Button variant="link" size="xs" onClick={onViewAll} className="-mr-2">
                        {t("builder.panel.viewAll")}
                    </Button>
                )}
            </div>
            {failed ? (
                <ChatListFailed onRetry={onRetry} />
            ) : (
                rows
                    .slice(0, RECENT_CHATS)
                    .map((row) => (
                        <ChatRow
                            key={row.session_id}
                            row={row}
                            now={now}
                            onOpen={onOpen}
                            layout={phone ? "phoneRecent" : "panel"}
                        />
                    ))
            )}
        </div>
    )
}
