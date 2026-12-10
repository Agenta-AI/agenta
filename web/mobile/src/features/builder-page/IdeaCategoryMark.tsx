import {AGENT_ICON_CHIP_CLASS, agentIconChipStyle} from "@agenta/ui/agent-icon"
import {IconTile} from "@agenta/ui/composed"

import {cn} from "@/lib/utils"

import {IDEA_CATEGORY_LOOKS} from "./ideaCategoryLooks"
import type {IdeaCategory} from "./ideas"

/** A category's glyph on its tinted tile, in the rail and on each idea card. */
export const IdeaCategoryMark = ({
    category,
    size,
}: {
    category: IdeaCategory | "all"
    size: 20 | 32
}) => {
    const {icon: Glyph, color} = IDEA_CATEGORY_LOOKS[category]
    return (
        <IconTile
            aria-hidden
            size={size}
            className={cn(color && AGENT_ICON_CHIP_CLASS)}
            style={color ? agentIconChipStyle(color) : undefined}
        >
            <Glyph />
        </IconTile>
    )
}
