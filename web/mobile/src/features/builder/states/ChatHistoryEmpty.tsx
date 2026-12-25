import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {Button, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia} from "@agenta/ui/ui"
import {ChatCircle, Plus} from "@phosphor-icons/react"

/** "Chat history" with no chats about the subject yet: what goes here, and a way to start one. */
export const ChatHistoryEmpty = ({title, onNewChat}: {title: string; onNewChat?: () => void}) => {
    const t = useT(builderPanelCatalog)
    return (
        <Empty className="py-14">
            <EmptyHeader>
                {/* The empty state's Mark (ICON-04); a chat is ChatCircle (ICON-05). */}
                <EmptyMedia variant="icon">
                    <ChatCircle />
                </EmptyMedia>
                {/* Regular weight: this pane draws no semibold text. */}
                <p className="m-0 text-body text-foreground">{title}</p>
                <EmptyDescription>{t("builder.panel.historyEmptyLine")}</EmptyDescription>
            </EmptyHeader>
            {onNewChat ? (
                <EmptyContent>
                    <Button size="sm" variant="outline" onClick={onNewChat}>
                        <Plus aria-hidden />
                        {t("builder.panel.newChat")}
                    </Button>
                </EmptyContent>
            ) : null}
        </Empty>
    )
}
