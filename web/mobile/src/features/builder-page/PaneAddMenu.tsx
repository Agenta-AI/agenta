import {useState, type KeyboardEvent} from "react"

import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {CaretRightIcon as CaretRight} from "@agenta/ui/icons"
import {PaneSearchList} from "@agenta/ui/pane"
import {cn, LIFT} from "@agenta/ui/styles"
import {GlideList, MENU_ITEM} from "@agenta/ui/ui"

import type {AgentRef} from "./paneAgent"
import {TAB_KIND_ICONS} from "./tabKindIcons"
import {useAgentSearch} from "./useAgentSearch"

const ROW = cn(
    MENU_ITEM,
    "focus-ring-inset border-0 bg-transparent text-left text-foreground [font-family:inherit]",
)

/** The arrow keys, Home and End move between the rows. */
const moveInMenu = (event: KeyboardEvent<HTMLElement>) => {
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]")]
    const at = rows.findIndex((row) => row === document.activeElement)
    const to = {ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1}[event.key]
    if (to === undefined) return
    event.preventDefault()
    rows.at(to % rows.length)?.focus()
}

const AgentList = ({
    close,
    onOpenAgent,
}: {
    close: () => void
    onOpenAgent: (agent: AgentRef) => void
}) => {
    const name = useT(builderPageCatalog)("builder.page.homeAgents")
    return (
        <div className="ag-view-enter w-popover-md">
            <PaneSearchList
                {...useAgentSearch(onOpenAgent)}
                title={name}
                heading={name}
                onPicked={close}
            />
        </div>
    )
}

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
        <GlideList
            role="menu"
            aria-label={t("builder.page.openItem")}
            className="flex w-55 flex-col p-1"
            onKeyDown={moveInMenu}
        >
            <button
                type="button"
                role="menuitem"
                aria-haspopup="dialog"
                className={ROW}
                onClick={() => setView("agents")}
                onKeyDown={(event) => {
                    if (event.key === "ArrowRight") setView("agents")
                }}
            >
                {TAB_KIND_ICONS.agent}
                <span className={cn("min-w-0 flex-1 truncate", LIFT.label)}>
                    {t("builder.page.homeAgents")}
                </span>
                <CaretRight aria-hidden className="size-3.5 text-muted-foreground" />
            </button>
            {rows.map((row) => (
                <button
                    key={row.key}
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className={ROW}
                    onClick={() => {
                        close()
                        row.onOpen()
                    }}
                >
                    {TAB_KIND_ICONS[row.key]}
                    <span className={cn("min-w-0 flex-1 truncate", LIFT.label)}>{row.label}</span>
                </button>
            ))}
        </GlideList>
    )
}
