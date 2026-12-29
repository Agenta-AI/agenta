import {IconTile, type IconTileSize} from "@agenta/ui/composed"
import {RobotIcon as Robot} from "@agenta/ui/icons"
import {cn} from "@agenta/ui/ui"

import {useAgentIconChrome} from "./agentIcon"

/** A legacy `box` size class, read as an IconTile size. */
const BOX_SIZE: Record<string, IconTileSize> = {
    "size-4": 16,
    "size-5": 20,
    "size-6": 24,
    "size-8": 32,
    "size-10": 40,
}

/** The glyph size each Mark size takes (theme `mark-*` usage). */
const GLYPH_SIZE: Record<IconTileSize, number> = {16: 10, 20: 12, 24: 14, 32: 16, 40: 20}

/**
 * The agent's Mark: an `IconTile` in the agent's own colour, neutral when it has no icon.
 * Exported so every list that names agents draws the same Mark.
 */
export const AgentChip = ({
    workflowId,
    size,
    box,
    className,
}: {
    workflowId: string | null
    /** The Mark size, by place: 16 nav and menus, 20 pickers, 24 rows, 32 headers. */
    size?: IconTileSize
    /** @deprecated Pass `size`. A `size-*` class here maps to it; other classes are layout. */
    box?: string
    /** @deprecated The glyph size comes from `size`. */
    glyph?: number
    className?: string
}) => {
    const legacy = box?.split(/\s+/).filter(Boolean) ?? []
    const tile = size ?? legacy.map((name) => BOX_SIZE[name]).find(Boolean) ?? 24
    const layout = legacy.filter((name) => !BOX_SIZE[name] && !name.startsWith("!rounded"))
    const glyph = GLYPH_SIZE[tile]
    const chrome = useAgentIconChrome(workflowId, {
        size: glyph,
        fallbackGlyph: <Robot aria-hidden size={glyph} />,
    })
    return (
        <IconTile
            size={tile}
            className={cn(chrome.customised && chrome.className, layout, className)}
            style={chrome.style}
        >
            {chrome.glyph}
        </IconTile>
    )
}
