import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {ListRow} from "@agenta/ui/composed"
import {WarningCircle} from "@phosphor-icons/react"

import type {BuilderChatRow} from "./useBuilderChatList"
import {useChatAgeLabel} from "./useChatAgeLabel"

/** Chats in a list group, each with its title and age; a row opens its chat. */
export const ChatRows = ({
    rows,
    onOpen,
}: {
    rows: readonly BuilderChatRow[]
    onOpen: (sessionId: string) => void
}) => {
    const t = useT(builderPanelCatalog)
    const age = useChatAgeLabel()
    const now = Date.now()
    return rows.map((row) => {
        const at = age(row.updated_at, now)
        return (
            <ListRow
                key={row.session_id}
                title={row.name?.trim() || t("builder.panel.untitledChat")}
                end={at ? {kind: "value", text: at} : undefined}
                onPick={() => onOpen(row.session_id)}
            />
        )
    })
}

/** The row in place of chats that did not load. */
export const ChatsFailedRow = ({
    text,
    onRetry,
    retrying,
}: {
    text: string
    onRetry: () => void
    retrying: boolean
}) => {
    const t = useT(builderPanelCatalog)
    return (
        <ListRow
            mark={<WarningCircle aria-hidden />}
            title={text}
            end={{
                kind: "action",
                label: t("builder.panel.retry"),
                onSelect: onRetry,
                busy: retrying,
            }}
        />
    )
}
