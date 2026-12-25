import {useT} from "@agenta/i18n"
import chatMobileScreenCatalog from "@agenta/i18n/catalogs/chat.mobileScreen"
import {
    Button,
    Empty,
    EmptyContent,
    EmptyDescription,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
} from "@agenta/ui/ui"
import {ArrowClockwiseIcon, CloudSlashIcon} from "@phosphor-icons/react"

/** The session could not be read: a failed request, not a session with no agent or history. */
export const ChatUnreachable = ({
    onRetry,
    retrying,
    quiet = false,
}: {
    onRetry: () => void
    retrying: boolean
    /** A regular-weight title, for the builder pane, which draws no semibold text. */
    quiet?: boolean
}) => {
    const t = useT(chatMobileScreenCatalog)
    return (
        <Empty className="m-auto py-16">
            <EmptyHeader>
                <EmptyMedia variant="icon">
                    <CloudSlashIcon />
                </EmptyMedia>
                <EmptyTitle className={quiet ? "text-body font-normal" : undefined}>
                    {t("chat.mobileScreen.unreachableTitle")}
                </EmptyTitle>
                <EmptyDescription>{t("chat.mobileScreen.unreachableDescription")}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
                <Button variant="outline" size="sm" onClick={onRetry} disabled={retrying}>
                    <ArrowClockwiseIcon />
                    {t("chat.mobileScreen.tryAgain")}
                </Button>
            </EmptyContent>
        </Empty>
    )
}
