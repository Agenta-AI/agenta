import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {MenuGlide} from "@agenta/ui/ui"

import {ChildSessionRow} from "./ChildSessionRow"
import {useChildSessions} from "./host"

/** The sessions one turn started. They run on their own; the chat goes on. */
export const ChildSessionList = ({parts}: {parts: readonly unknown[]}) => {
    const t = useT(chatTranscriptCatalog)
    const children = useChildSessions()?.startedBy(parts) ?? []
    if (!children.length) return null
    return (
        <ul
            aria-label={t("chat.transcript.childSessions")}
            className="relative m-0 -mt-1 flex min-w-0 list-none flex-col gap-0.5 p-0"
        >
            <MenuGlide rest={false} hover />
            {children.map((child) => (
                <li key={child.key} className="flex min-w-0">
                    <ChildSessionRow child={child} />
                </li>
            ))}
        </ul>
    )
}
