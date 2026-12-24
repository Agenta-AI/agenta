import {useState} from "react"

import {AgentPickerPanel} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {MENU_ITEM} from "@agenta/ui/ui"
import {CaretRight, Folder, Gear, Robot, SlidersHorizontal} from "@phosphor-icons/react"

import {cn} from "@/lib/utils"

import type {AgentRef} from "./paneAgent"
import {useAgentRefOf} from "./useAgentRefOf"

const ROW = cn(
    MENU_ITEM,
    "focus-ring-inset border-0 bg-transparent text-left text-foreground [font-family:inherit] hover:bg-accent",
)

const NO_SELECTION: string[] = []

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
    const agentRefOf = useAgentRefOf()
    const [view, setView] = useState<"menu" | "agents">("menu")

    const run = (action: () => void) => {
        close()
        action()
    }
    const rows = [
        {
            key: "files",
            label: t("builder.page.kindFiles"),
            icon: <Folder aria-hidden />,
            onOpen: onOpenFiles,
        },
        {
            key: "settings",
            label: t("builder.page.kindSettings"),
            icon: <Gear aria-hidden />,
            onOpen: onOpenSettings,
        },
        {
            key: "configuration",
            label: t("agentLayout.header.configuration"),
            icon: <SlidersHorizontal aria-hidden />,
            onOpen: onOpenConfiguration,
        },
    ]

    if (view === "agents")
        return (
            <div
                className="ag-view-enter flex w-popover-md flex-col"
                aria-label={t("builder.page.pickAgent")}
            >
                <AgentPickerPanel
                    selectedIds={NO_SELECTION}
                    onSelect={(agentId) => run(() => onOpenAgent(agentRefOf(agentId)))}
                />
            </div>
        )
    return (
        <div
            role="menu"
            aria-label={t("builder.page.openItem")}
            className="flex min-w-40 flex-col p-1"
        >
            <button type="button" role="menuitem" className={ROW} onClick={() => setView("agents")}>
                <Robot aria-hidden />
                <span className="min-w-0 flex-1 truncate">{t("builder.page.homeAgents")}</span>
                <CaretRight aria-hidden className="text-muted-foreground" />
            </button>
            {rows.map((row) => (
                <button
                    key={row.key}
                    type="button"
                    role="menuitem"
                    className={ROW}
                    onClick={() => run(row.onOpen)}
                >
                    {row.icon}
                    <span className="min-w-0 flex-1 truncate">{row.label}</span>
                </button>
            ))}
        </div>
    )
}
