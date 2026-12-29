import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {IconTile} from "@agenta/ui/composed"
import {ChatsCircle} from "@phosphor-icons/react"

/** A session that is read, not written, and has nothing to read. */
export const TranscriptEmpty = () => {
    const t = useT(chatTranscriptCatalog)
    return (
        <div className="m-auto flex flex-col items-center gap-1 text-center">
            <IconTile size={40} className="mb-2">
                <ChatsCircle />
            </IconTile>
            <span className="text-subtitle text-foreground">
                {t("chat.transcript.replayEmpty")}
            </span>
            <span className="text-label text-muted-foreground">
                {t("chat.transcript.replayEmptyDetail")}
            </span>
        </div>
    )
}
