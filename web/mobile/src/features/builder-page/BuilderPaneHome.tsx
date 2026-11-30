import {agentWorkflowsListQueryStateAtom} from "@agenta/entities/workflow"
import {formatNumber, useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {Button, MENU_ITEM} from "@agenta/ui/ui"
import {Folder, Gear, Robot} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {cn} from "@/lib/utils"

import {AgentPicker} from "./AgentPicker"
import type {AgentRef} from "./paneAgent"

// ROW-02: the home list is a menu, so its rows are menu rows.
const ROW = cn(
    MENU_ITEM,
    "focus-ring border-0 bg-transparent text-left text-foreground hover:bg-accent h-auto justify-start font-normal",
)

/** The pane with no tab shown: a short list of what the pane can open. */
export const BuilderPaneHome = ({
    onOpenAgent,
    onOpenFiles,
    onOpenSettings,
}: {
    onOpenAgent: (agent: AgentRef) => void
    onOpenFiles: () => void
    onOpenSettings: () => void
}) => {
    const t = useT(builderPageCatalog)
    const agents = useAtomValue(agentWorkflowsListQueryStateAtom)
    const agentCount = agents.data?.length

    return (
        <div className="flex h-full min-h-0 items-center justify-center p-6">
            <div className="flex w-full max-w-popover-sm flex-col" data-testid="builder-pane-home">
                <AgentPicker
                    onPick={onOpenAgent}
                    trigger={
                        <Button variant="ghost" type="button" className={ROW}>
                            <Robot aria-hidden />
                            <span className="min-w-0 flex-1 truncate">
                                {t("builder.page.homeAgents")}
                            </span>
                            {agentCount ? (
                                <span className="text-meta tabular-nums text-muted-foreground">
                                    {formatNumber(agentCount)}
                                </span>
                            ) : null}
                        </Button>
                    }
                />
                <Button variant="ghost" type="button" className={ROW} onClick={onOpenFiles}>
                    <Folder aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{t("builder.page.kindFiles")}</span>
                </Button>
                <Button variant="ghost" type="button" className={ROW} onClick={onOpenSettings}>
                    <Gear aria-hidden />
                    <span className="min-w-0 flex-1 truncate">
                        {t("builder.page.kindSettings")}
                    </span>
                </Button>
            </div>
        </div>
    )
}
