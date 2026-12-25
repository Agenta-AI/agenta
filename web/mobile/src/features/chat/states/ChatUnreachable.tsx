import {useT} from "@agenta/i18n"
import chatMobileScreenCatalog from "@agenta/i18n/catalogs/chat.mobileScreen"
import {ErrorBlock} from "@agenta/ui/composed"

/** The session could not be read: a failed request, not a session with no agent or history. */
export const ChatUnreachable = ({
    title,
    onRetry,
    retrying,
}: {
    /** What could not be reached; the default names the session. */
    title?: string
    onRetry: () => void
    retrying: boolean
}) => {
    const t = useT(chatMobileScreenCatalog)
    return (
        <div className="m-auto">
            <ErrorBlock
                title={title ?? t("chat.mobileScreen.unreachableTitle")}
                description={t("chat.mobileScreen.unreachableDescription")}
                onRetry={onRetry}
                retrying={retrying}
            />
        </div>
    )
}
