import {createContext, useContext} from "react"

import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import {BuilderIcon} from "@agenta/ui/agent-icon"
import {useIsExpandedWindow} from "@agenta/ui/hooks"
import type {PaneAction} from "@agenta/ui/pane"

export interface PageAsk {
    open: boolean
    toggle: () => void
}

/** The Ask Builder of the page around an open view; null where the page has none. */
export const PageAskContext = createContext<PageAsk | null>(null)

/** Ask Builder for the header of each open view (`hostActions`): it hides the title row, where a wide page has it. */
export const usePageAskActions = (): PaneAction[] => {
    const t = useT(builderAskCatalog)
    const ask = useContext(PageAskContext)
    // Below that width the page's top bar keeps it.
    const expanded = useIsExpandedWindow()
    if (!ask || !expanded) return []
    return [
        {
            key: "ask",
            display: "icon",
            label: t("builder.ask.button"),
            icon: <BuilderIcon aria-hidden />,
            pressed: ask.open,
            onSelect: ask.toggle,
        },
    ]
}
