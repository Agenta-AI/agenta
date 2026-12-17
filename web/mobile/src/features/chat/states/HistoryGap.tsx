import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {Divider} from "@agenta/ui/composed"

/** Over the first message when the session's older ones are gone from the server. */
export const HistoryGap = () => {
    const t = useT(chatTranscriptCatalog)
    return (
        <Divider plain role="note" className="mb-6 mt-0 text-meta text-muted-foreground">
            {t("chat.transcript.earlierUnavailable")}
        </Divider>
    )
}
