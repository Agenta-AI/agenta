import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SessionMark} from "@agenta/navigation/sidebar"
import {SimpleTooltip} from "@agenta/ui/composed"
import {AutomationIcon} from "@agenta/ui/icons"
import {cn, Spinner} from "@agenta/ui/ui"
import {ArchiveIcon, ChatCircleDotsIcon, PulseIcon} from "@phosphor-icons/react"

const MARK_TEXT = {
    waiting: "sidebar.mark.waiting",
    running: "sidebar.mark.running",
    archived: "sidebar.mark.archived",
    automation: "sidebar.mark.automation",
    live: "sidebar.mark.live",
} as const satisfies Record<SessionMark, string>

/** The picture alone, for a place that says the word itself. */
export const SessionMarkGlyph = ({mark, size = 12}: {mark: SessionMark; size?: 12 | 16}) => {
    switch (mark) {
        case "waiting":
            return <ChatCircleDotsIcon size={size} className="text-warning" />
        case "running":
            return <Spinner className={cn("text-muted-foreground", size === 12 && "size-3")} />
        case "live":
            return <PulseIcon size={size} className="text-muted-foreground" />
        case "archived":
            return <ArchiveIcon size={size} className="text-muted-foreground" />
        case "automation":
            return <AutomationIcon size={size} className="text-muted-foreground" />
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
                <SessionMarkGlyph mark={mark} />
            </span>
        </SimpleTooltip>
    )
}
