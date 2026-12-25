import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {ListGroup} from "@agenta/ui/composed"

import {ChatRows, ChatsFailedRow} from "./ChatRows"
import type {BuilderChatRow} from "./useBuilderChatList"

const RECENT_CHATS = 3

/** The three newest chats about this subject, and "View all". No stored chat: nothing. */
export const RecentChats = ({
    rows,
    failed,
    retrying,
    onRetry,
    onOpen,
    onViewAll,
}: {
    rows: readonly BuilderChatRow[]
    failed: boolean
    retrying: boolean
    onRetry: () => void
    onOpen: (sessionId: string) => void
    onViewAll: () => void
}) => {
    const t = useT(builderPanelCatalog)
    if (!failed && rows.length === 0) return null
    return (
        <div data-testid="builder-recent-chats">
            <ListGroup
                label={{
                    children: t("builder.panel.recentChats"),
                    action: failed
                        ? undefined
                        : {kind: "text", label: t("builder.panel.viewAll"), onSelect: onViewAll},
                }}
            >
                {failed ? (
                    <ChatsFailedRow
                        text={t("builder.panel.recentFailed")}
                        onRetry={onRetry}
                        retrying={retrying}
                    />
                ) : (
                    <ChatRows rows={rows.slice(0, RECENT_CHATS)} onOpen={onOpen} />
                )}
            </ListGroup>
        </div>
    )
}
