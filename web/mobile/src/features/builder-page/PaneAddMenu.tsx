import {useState} from "react"

import {AgentPickerPanel} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Button, MENU_ITEM, Popover, PopoverContent, PopoverTrigger} from "@agenta/ui/ui"
import {CaretRight, Folder, Gear, Plus, Robot, SlidersHorizontal} from "@phosphor-icons/react"

import {cn} from "@/lib/utils"

import type {AgentRef} from "./paneAgent"
import {useAgentRefOf} from "./useAgentRefOf"

const ROW = cn(
    MENU_ITEM,
    "focus-ring border-0 bg-transparent text-left text-foreground hover:bg-accent focus-visible:bg-accent h-auto justify-start font-normal",
)

const NO_SELECTION: string[] = []

/** The strip's "+": a menu of what the pane opens; Agents drills into the agent picker. */
export const PaneAddMenu = ({
    onOpenAgent,
    onOpenFiles,
    onOpenSettings,
    onOpenConfiguration,
}: {
    onOpenAgent: (agent: AgentRef) => void
    onOpenFiles: () => void
    onOpenSettings: () => void
    /** The builder's own configuration. */
    onOpenConfiguration: () => void
}) => {
    const t = useT(builderPageCatalog, agentLayoutHeaderCatalog)
    const agentRefOf = useAgentRefOf()
    const [open, setOpen] = useState(false)
    const [view, setView] = useState<"menu" | "agents">("menu")

    const run = (action: () => void) => {
        setOpen(false)
        setView("menu")
        action()
    }

    return (
        <Popover
            open={open}
            onOpenChange={(next) => {
                setOpen(next)
                if (!next) setView("menu")
            }}
        >
            <SimpleTooltip title={t("builder.page.openItem")}>
                <span className="inline-flex shrink-0">
                    <PopoverTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon-compact"
                            aria-label={t("builder.page.openItem")}
                            aria-haspopup="menu"
                            data-testid="builder-pane-add"
                        >
                            <Plus aria-hidden />
                        </Button>
                    </PopoverTrigger>
                </span>
            </SimpleTooltip>
            <PopoverContent
                align="start"
                sideOffset={6}
                className={cn(
                    "flex flex-col gap-0",
                    view === "menu" ? "w-max min-w-40 max-w-popover-sm p-1" : "w-popover-md p-0",
                )}
                data-testid="builder-pane-add-menu"
                // The picker panel takes the caret itself, a frame late (FORM-03).
                onOpenAutoFocus={view === "agents" ? (event) => event.preventDefault() : undefined}
            >
                {view === "menu" ? (
                    <div
                        role="menu"
                        aria-label={t("builder.page.openItem")}
                        className="flex flex-col"
                    >
                        <Button
                            variant="ghost"
                            type="button"
                            role="menuitem"
                            className={ROW}
                            onClick={() => setView("agents")}
                        >
                            <Robot aria-hidden />
                            <span className="min-w-0 flex-1 truncate">
                                {t("builder.page.homeAgents")}
                            </span>
                            <CaretRight aria-hidden className="text-muted-foreground" />
                        </Button>
                        <Button
                            variant="ghost"
                            type="button"
                            role="menuitem"
                            className={ROW}
                            onClick={() => run(onOpenFiles)}
                        >
                            <Folder aria-hidden />
                            <span className="min-w-0 flex-1 truncate">
                                {t("builder.page.kindFiles")}
                            </span>
                        </Button>
                        <Button
                            variant="ghost"
                            type="button"
                            role="menuitem"
                            className={ROW}
                            onClick={() => run(onOpenSettings)}
                        >
                            <Gear aria-hidden />
                            <span className="min-w-0 flex-1 truncate">
                                {t("builder.page.kindSettings")}
                            </span>
                        </Button>
                        <Button
                            variant="ghost"
                            type="button"
                            role="menuitem"
                            className={ROW}
                            onClick={() => run(onOpenConfiguration)}
                        >
                            <SlidersHorizontal aria-hidden />
                            <span className="min-w-0 flex-1 truncate">
                                {t("agentLayout.header.configuration")}
                            </span>
                        </Button>
                    </div>
                ) : (
                    <div
                        className="ag-view-enter flex flex-col"
                        aria-label={t("builder.page.pickAgent")}
                    >
                        <AgentPickerPanel
                            selectedIds={NO_SELECTION}
                            onSelect={(agentId) => run(() => onOpenAgent(agentRefOf(agentId)))}
                        />
                    </div>
                )}
            </PopoverContent>
        </Popover>
    )
}
