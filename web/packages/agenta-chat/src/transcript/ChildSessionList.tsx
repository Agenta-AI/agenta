import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {MenuGlide} from "@agenta/ui/ui"

import {ChildSessionRow} from "./ChildSessionRow"
import type {ChildSession} from "./childSessions"

/** Sessions a turn started at one point. They run on their own; the chat goes on. */
export const ChildSessionList = ({rows}: {rows: readonly ChildSession[]}) => {
    const t = useT(chatTranscriptCatalog)
    return (
        <ul
            aria-label={t("chat.transcript.childSessions")}
            className="relative m-0 flex min-w-0 list-none flex-col gap-0.5 p-0"
        >
            <MenuGlide rest={false} hover />
            {rows.map((child) => (
                <li key={child.key} className="flex min-w-0">
                    <ChildSessionRow child={child} />
                </li>
            ))}
        </ul>
    )
}
