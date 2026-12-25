import {AGENT_ICON_COLORS} from "@agenta/ui/agent-icon"
import {
    ChartLineUpIcon,
    ClipboardTextIcon,
    HandshakeIcon,
    LifebuoyIcon,
    MegaphoneIcon,
    RocketLaunchIcon,
    SquaresFourIcon,
    StorefrontIcon,
    type Icon,
} from "@phosphor-icons/react"

import type {IdeaCategory} from "./ideas"

/** The glyph and the agent-icon colour of each "More ideas" category; "all" stays neutral. */
export const IDEA_CATEGORY_LOOKS: Record<IdeaCategory | "all", {icon: Icon; color?: string}> = {
    all: {icon: SquaresFourIcon},
    gettingStarted: {icon: RocketLaunchIcon, color: AGENT_ICON_COLORS[2][0]},
    forClients: {icon: HandshakeIcon, color: AGENT_ICON_COLORS[4][0]},
    sales: {icon: ChartLineUpIcon, color: AGENT_ICON_COLORS[5][0]},
    operations: {icon: ClipboardTextIcon, color: AGENT_ICON_COLORS[6][0]},
    marketing: {icon: MegaphoneIcon, color: AGENT_ICON_COLORS[8][0]},
    forAgency: {icon: StorefrontIcon, color: AGENT_ICON_COLORS[3][0]},
    support: {icon: LifebuoyIcon, color: AGENT_ICON_COLORS[7][0]},
}
