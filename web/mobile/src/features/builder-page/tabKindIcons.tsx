import type {ReactNode} from "react"

import {AgentChip} from "@agenta/entity-ui/agent"
import {IconTile} from "@agenta/ui/composed"
import {
    RobotIcon as Robot,
    SlidersHorizontalIcon as SlidersHorizontal,
    WrenchIcon as Wrench,
} from "@agenta/ui/icons"
import {CalendarBlank, Folder, Gear, Plugs} from "@phosphor-icons/react"

import type {BuilderTab, BuilderTabKind} from "./builderTabs"

/** The icon of each kind of tab, in the "+" menu, on the tab and in the home list. */
export const TAB_KIND_ICONS: Record<BuilderTabKind, ReactNode> = {
    agent: <Robot aria-hidden />,
    automation: <CalendarBlank aria-hidden />,
    tool: <Wrench aria-hidden />,
    app: <Plugs aria-hidden />,
    files: <Folder aria-hidden />,
    settings: <Gear aria-hidden />,
    configuration: <SlidersHorizontal aria-hidden />,
}

/** The Mark of one tab: an agent's own icon, or the icon of the tab's kind. */
export const TabMark = ({tab, size}: {tab: BuilderTab; size: 16 | 24}) => {
    if (tab.kind === "agent") return <AgentChip workflowId={tab.id} size={size} />
    if (size === 16) return TAB_KIND_ICONS[tab.kind]
    return <IconTile size={size}>{TAB_KIND_ICONS[tab.kind]}</IconTile>
}
