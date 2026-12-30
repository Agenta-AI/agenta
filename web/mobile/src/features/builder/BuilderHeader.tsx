import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {PaneViewHeader, type PaneCrumb} from "@agenta/ui/pane"
import {
    DropdownMenuItem,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
} from "@agenta/ui/ui"
import {ClockCounterClockwise, Plus} from "@phosphor-icons/react"

import type {BuilderChatRow} from "./useBuilderChatList"
import {useChatAgeLabel} from "./useChatAgeLabel"

export const TITLE_MENU_CHATS = 5

/** The chat's title as a menu of the latest chats and "Chat history", and "New chat". */
export const BuilderHeader = ({
    title,
    sessionId,
    menuRows,
    onOpenChat,
    onOpenHistory,
    onNewChat,
    back,
}: {
    /** Null while the chat loads. */
    title: string | null
    /** The chat on screen: its row wears the check. */
    sessionId: string | null
    menuRows: readonly BuilderChatRow[]
    onOpenChat: (sessionId: string) => void
    onOpenHistory: () => void
    onNewChat: () => void
    /** On a phone the chat covers the screen: where its back arrow goes, and that screen's name. */
    back?: {title?: string; onBack: () => void}
}) => {
    const t = useT(builderPanelCatalog)
    const age = useChatAgeLabel()
    const now = Date.now()
    const page: PaneCrumb[] = back?.title
        ? [{key: "page", title: {kind: "text", text: back.title}, onSelect: back.onBack}]
        : []
    const menu = (
        <>
            <DropdownMenuRadioGroup value={sessionId ?? ""} onValueChange={onOpenChat}>
                {menuRows.map((row) => (
                    <DropdownMenuRadioItem key={row.session_id} value={row.session_id}>
                        <span className="flex min-w-0 items-center gap-4">
                            <span className="min-w-0 flex-1 truncate">
                                {row.name?.trim() || t("builder.panel.untitledChat")}
                            </span>
                            <span className="shrink-0 text-meta text-muted-foreground tabular-nums">
                                {age(row.updated_at, now)}
                            </span>
                        </span>
                    </DropdownMenuRadioItem>
                ))}
            </DropdownMenuRadioGroup>
            {menuRows.length ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem onSelect={onOpenHistory}>
                <ClockCounterClockwise aria-hidden />
                {t("builder.panel.chatHistory")}
            </DropdownMenuItem>
        </>
    )
    return (
        <PaneViewHeader
            crumbs={[
                ...page,
                {
                    key: "chat",
                    title:
                        title === null
                            ? {kind: "loading"}
                            : {
                                  kind: "menu",
                                  text: title,
                                  label: `${title}: ${t("builder.panel.recentChats")}`,
                                  children: menu,
                              },
                },
            ]}
            onBack={back?.onBack}
            actions={[
                {
                    key: "new",
                    label: t("builder.panel.newChat"),
                    icon: <Plus aria-hidden />,
                    display: "button",
                    onSelect: onNewChat,
                },
            ]}
        />
    )
}
