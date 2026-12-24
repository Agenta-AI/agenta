import type {ReactNode} from "react"

import {
    AppWindow,
    Folder,
    Gear,
    Lightning,
    Robot,
    SlidersHorizontal,
    Wrench,
} from "@phosphor-icons/react"

import type {BuilderTabKind} from "./builderTabs"

/** The icon of each kind of tab, on the tab and in the home list. */
export const TAB_KIND_ICONS: Record<BuilderTabKind, ReactNode> = {
    agent: <Robot />,
    automation: <Lightning />,
    tool: <Wrench />,
    app: <AppWindow />,
    files: <Folder />,
    settings: <Gear />,
    configuration: <SlidersHorizontal />,
}
