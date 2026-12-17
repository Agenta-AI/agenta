import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"

import {ChatDivider} from "../ChatDivider"

/** Over the first message when the session's older ones are gone from the server. */
export const HistoryGap = () => {
    const t = useT(chatTranscriptCatalog)
    return <ChatDivider role="note" label={t("chat.transcript.earlierUnavailable")} />
}
