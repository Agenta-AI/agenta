import {useState} from "react"

import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {PaneSearchList} from "@agenta/ui/pane"
import {MENU_ITEM} from "@agenta/ui/ui"
import {CaretRight} from "@phosphor-icons/react"

import {cn} from "@/lib/utils"

import type {AgentRef} from "./paneAgent"
import {TAB_KIND_ICONS} from "./tabKindIcons"
import {useAgentSearch} from "./useAgentSearch"

const ROW = cn(
    MENU_ITEM,
    "focus-ring-inset border-0 bg-transparent text-left text-foreground [font-family:inherit] hover:bg-accent",
)

const AgentList = ({
    close,
    onOpenAgent,
}: {
    close: () => void
    onOpenAgent: (agent: AgentRef) => void
}) => (
    <div className="ag-view-enter w-popover-md">
        <PaneSearchList {...useAgentSearch(onOpenAgent)} onPicked={close} />
    </div>
)

/** What the bar's "+" opens; Agents drills into the agent picker. */
export const PaneAddMenu = ({
    close,
    onOpenAgent,
    onOpenFiles,
    onOpenSettings,
    onOpenConfiguration,
}: {
    close: () => void
    onOpenAgent: (agent: AgentRef) => void
    onOpenFiles: () => void
    onOpenSettings: () => void
    /** The builder's own configuration. */
    onOpenConfiguration: () => void
}) => {
    const t = useT(builderPageCatalog, agentLayoutHeaderCatalog)
    const [view, setView] = useState<"menu" | "agents">("menu")
    if (view === "agents") return <AgentList close={close} onOpenAgent={onOpenAgent} />

    const rows = [
        {key: "files", label: t("builder.page.kindFiles"), onOpen: onOpenFiles},
        {key: "settings", label: t("builder.page.kindSettings"), onOpen: onOpenSettings},
        {
            key: "configuration",
            label: t("agentLayout.header.configuration"),
            onOpen: onOpenConfiguration,
        },
    ] as const
    return (
        <div
            role="menu"
            aria-label={t("builder.page.openItem")}
            className="flex min-w-40 flex-col p-1"
        >
            <button type="button" role="menuitem" className={ROW} onClick={() => setView("agents")}>
                {TAB_KIND_ICONS.agent}
                <span className="min-w-0 flex-1 truncate">{t("builder.page.homeAgents")}</span>
                <CaretRight aria-hidden className="text-muted-foreground" />
            </button>
            {rows.map((row) => (
                <button
                    key={row.key}
                    type="button"
                    role="menuitem"
                    className={ROW}
                    onClick={() => {
                        close()
                        row.onOpen()
                    }}
                >
                    {TAB_KIND_ICONS[row.key]}
                    <span className="min-w-0 flex-1 truncate">{row.label}</span>
                </button>
            ))}
        </div>
    )
}
