import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SessionMark} from "@agenta/navigation/sidebar"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Spinner} from "@agenta/ui/ui"
import {ArchiveIcon, ChatCircleDotsIcon, PulseIcon} from "@phosphor-icons/react"

const MARK_TEXT = {
    waiting: "sidebar.mark.waiting",
    running: "sidebar.mark.running",
    live: "sidebar.mark.live",
    archived: "sidebar.mark.archived",
} as const satisfies Record<SessionMark, string>

const Glyph = ({mark}: {mark: SessionMark}) => {
    switch (mark) {
        case "waiting":
            return <ChatCircleDotsIcon size={12} className="text-warning" />
        case "running":
            return <Spinner className="size-3 text-muted-foreground" />
        case "live":
            return <PulseIcon size={12} className="text-muted-foreground" />
        case "archived":
            return <ArchiveIcon size={12} className="text-muted-foreground" />
        default: {
            const unknown: never = mark
            return unknown
        }
    }
}

/** The word of a session's state. */
export const useSessionMarkText = () => {
    const t = useT(sidebarCatalog)
    return (mark: SessionMark) => t(MARK_TEXT[mark])
}

/** A session's state as a 12px mark; the tooltip and a screen reader say the word. */
export const SessionMarkIcon = ({mark}: {mark: SessionMark}) => {
    const text = useSessionMarkText()(mark)
    return (
        <SimpleTooltip title={text}>
            <span role="img" aria-label={text} className="ag-sb-mark">
                <Glyph mark={mark} />
            </span>
        </SimpleTooltip>
    )
}
