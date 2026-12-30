import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import agentLayoutPanelCatalog from "@agenta/i18n/catalogs/agentLayout.panel"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {PaneRoot, PaneSegments, paneTabId} from "@agenta/ui/pane"

/** The pane tabs of an agent tab (B03): the Configuration tabs, then Drives and Sessions. */
const PANE_TABS = ["agent", "automations", "channels", "access", "drives", "sessions"] as const
export type PaneTab = (typeof PANE_TABS)[number]

/** The id of the body that the segments control. */
const AGENT_PANE_BODY_ID = "builder-agent-body"

export const agentPaneTabId = (tab: PaneTab) => paneTabId(AGENT_PANE_BODY_ID, tab)

export const usePaneTabLabel = () => {
    const t = useT(builderPageCatalog, agentLayoutPanelCatalog)
    return (tab: PaneTab) => {
        switch (tab) {
            case "drives":
                return t("builder.page.drives")
            case "sessions":
                return t("builder.page.sessions")
            default:
                return t(`agentLayout.panel.${tab}`)
        }
    }
}

/** The pane tabs of an agent over the body of the open one. */
export const AgentPaneFrame = ({
    tab,
    onTab,
    changed = [],
    children,
}: {
    tab: PaneTab
    onTab: (tab: PaneTab) => void
    /** The tabs with a dot: the builder changed them and the pane did not move there. */
    changed?: readonly PaneTab[]
    children: ReactNode
}) => {
    const t = useT(builderPageCatalog)
    const label = usePaneTabLabel()
    return (
        <PaneRoot
            segments={
                <PaneSegments
                    label={t("builder.page.kindAgent")}
                    panelId={AGENT_PANE_BODY_ID}
                    segments={PANE_TABS.map((id) => ({
                        id,
                        label: label(id),
                        badge: changed.includes(id)
                            ? t("builder.page.changedByBuilder")
                            : undefined,
                    }))}
                    value={tab}
                    onChange={onTab}
                />
            }
        >
            <div
                key={tab}
                id={AGENT_PANE_BODY_ID}
                role="tabpanel"
                aria-labelledby={agentPaneTabId(tab)}
                className="ag-pane-swap flex min-h-0 flex-1 flex-col"
            >
                {children}
            </div>
        </PaneRoot>
    )
}
