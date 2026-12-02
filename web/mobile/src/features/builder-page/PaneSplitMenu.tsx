import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {ArrowSquareOut, ArrowsLeftRight} from "@phosphor-icons/react"

import {SplitCaretMenu} from "../builder/SplitCaretMenu"

import type {BuilderTab} from "./builderTabs"

/** Only an agent tab has something to swap or open in a new tab (Files waits for its Drive page). */
export const showsPaneSplitMenu = (tab: BuilderTab | null): tab is BuilderTab & {kind: "agent"} =>
    tab?.kind === "agent"

/**
 * The caret attached to the pane's Expand icon on an agent tab (design D10): "Swap with the chat"
 * and "Open <agent> in a new tab", for the open tab's agent. The menu opens when the pointer rests on
 * the icon or the caret. The Settings and Files tabs show no caret.
 */
export const PaneSplitMenu = ({
    agentName,
    onSwap,
    onOpenInNewTab,
    children,
}: {
    agentName: string
    onSwap: () => void
    onOpenInNewTab: () => void
    /** The Expand icon. */
    children: ReactNode
}) => {
    const t = useT(builderPageCatalog)
    return (
        <SplitCaretMenu
            label={t("builder.page.swapOrOpen")}
            testId="builder-pane-split-menu"
            items={[
                {
                    key: "swap",
                    icon: <ArrowsLeftRight aria-hidden />,
                    label: t("builder.page.swapWithChat"),
                    onSelect: onSwap,
                },
                {
                    key: "new-tab",
                    icon: <ArrowSquareOut aria-hidden />,
                    label: t("builder.page.openAgentInNewTab", {agent: agentName}),
                    onSelect: onOpenInNewTab,
                },
            ]}
        >
            {children}
        </SplitCaretMenu>
    )
}
