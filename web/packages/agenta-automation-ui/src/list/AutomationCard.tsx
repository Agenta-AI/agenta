import {AgentChip} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import {RowBadgeView, RowMenuItems} from "@agenta/ui/composed"
import {DotsIcon} from "@agenta/ui/icons"
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger,
    SkeletonBlock,
} from "@agenta/ui/ui"

import {AutomationMark} from "../AutomationMark"
import {automationStatusLabel, runsWhenLabel, useAutomationText} from "../automationModel"

import {useLastRun, type AutomationRowProps} from "./AutomationRow"
import {useAutomationMenu} from "./useAutomationMenu"

/** What a card of the page's grid holds; the grid draws the card and opens it. */
export const AutomationCard = ({automation, host}: AutomationRowProps) => {
    const t = useT(automationsEditorCatalog)
    useAutomationText()
    const lastRun = useLastRun(automation)
    const {runNow} = host
    const menu = useAutomationMenu(automation, host, () => {
        if (runNow.kind === "session") runNow.run(automation)
    })
    const agentName = host.facts?.(automation).agentName ?? null
    const runsWhen = runsWhenLabel(automation)
    return (
        <>
            <span className="flex min-w-0 items-center justify-between gap-2">
                <AutomationMark kind={automation.kind} />
                {/* A press in the menu must not open the card. */}
                <span
                    className="flex shrink-0 items-center gap-1.5"
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => event.stopPropagation()}
                >
                    {automation.isActive ? null : (
                        <RowBadgeView
                            badge={{
                                kind: "status",
                                tone: "default",
                                label: automationStatusLabel("paused"),
                            }}
                        />
                    )}
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                aria-label={t("automations.editor.moreActionsFor", {
                                    name: automation.name,
                                })}
                            >
                                <DotsIcon aria-hidden />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            <RowMenuItems {...menu} />
                        </DropdownMenuContent>
                    </DropdownMenu>
                </span>
            </span>
            <span
                className="min-w-0 truncate text-body font-medium text-foreground"
                title={automation.name}
            >
                {automation.name}
            </span>
            <span className="truncate text-label text-muted-foreground" title={runsWhen}>
                {runsWhen}
            </span>
            <span className="mt-auto flex min-w-0 items-center justify-between gap-2 pt-1 text-meta text-muted-foreground">
                {agentName ? (
                    <span className="flex min-w-0 items-center gap-1.5">
                        <AgentChip workflowId={automation.agentId} box="size-5" glyph={13} />
                        <span className="truncate text-label text-foreground" title={agentName}>
                            {agentName}
                        </span>
                    </span>
                ) : (
                    <span />
                )}
                {lastRun.kind === "loading" ? (
                    <SkeletonBlock className="h-3 w-14" />
                ) : lastRun.kind === "never" ? (
                    t("automations.editor.never")
                ) : (
                    <span className="shrink-0">{lastRun.when}</span>
                )}
            </span>
        </>
    )
}
