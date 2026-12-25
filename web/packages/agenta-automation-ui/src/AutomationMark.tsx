import {IconTile} from "@agenta/ui/composed"
import {CalendarBlank, Lightning} from "@phosphor-icons/react"

import type {AutomationKind} from "./automationModel"

/** An automation's Mark: its app's logo in a list, else the glyph of its kind. */
export const AutomationMark = ({
    kind,
    logo,
    size = 24,
}: {
    kind: AutomationKind
    logo?: string | null
    size?: 24 | 40
}) => (
    <IconTile size={size} aria-hidden>
        {logo ? (
            <img src={logo} alt="" className="size-4 rounded-sm object-contain" />
        ) : kind === "event" ? (
            <Lightning />
        ) : (
            <CalendarBlank />
        )}
    </IconTile>
)
