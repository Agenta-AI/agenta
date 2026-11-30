import {agentWorkflowsListQueryStateAtom} from "@agenta/entities/workflow"
import {formatNumber, useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {Folder, Gear, Robot} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {AgentPicker} from "./AgentPicker"
import type {AgentRef} from "./paneAgent"

const ROW =
    "focus-ring flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md border-0 bg-transparent px-2.5 text-left text-body text-foreground hover:bg-accent"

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
            <div className="flex w-full max-w-64 flex-col gap-0.5" data-testid="builder-pane-home">
                <AgentPicker
                    onPick={onOpenAgent}
                    trigger={
                        <button type="button" className={ROW}>
                            <Robot
                                aria-hidden
                                size={16}
                                className="shrink-0 text-muted-foreground"
                            />
                            <span className="min-w-0 flex-1 truncate">
                                {t("builder.page.homeAgents")}
                            </span>
                            {agentCount ? (
                                <span className="shrink-0 text-meta text-muted-foreground">
                                    {formatNumber(agentCount)}
                                </span>
                            ) : null}
                        </button>
                    }
                />
                <button type="button" className={ROW} onClick={onOpenFiles}>
                    <Folder aria-hidden size={16} className="shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{t("builder.page.kindFiles")}</span>
                </button>
                <button type="button" className={ROW} onClick={onOpenSettings}>
                    <Gear aria-hidden size={16} className="shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">
                        {t("builder.page.kindSettings")}
                    </span>
                </button>
            </div>
        </div>
    )
}
