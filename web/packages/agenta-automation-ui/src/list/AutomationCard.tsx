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
import {useConnectionApps} from "../pickers/useConnectionApps"

import {useLastRun, type AutomationRowProps} from "./AutomationRow"
import {useAutomationMenu} from "./useAutomationMenu"

/** What a card of the page's grid holds; the grid draws the card and opens it. */
export const AutomationCard = (props: AutomationRowProps) =>
    props.automation.kind === "event" ? <EventCard {...props} /> : <CardBody {...props} />

const EventCard = (props: AutomationRowProps) => {
    const app = useConnectionApps()(props.automation.connectionId)
    return <CardBody {...props} logo={app?.logo} />
}

const CardBody = ({automation, host, logo}: AutomationRowProps & {logo?: string | null}) => {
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
                <AutomationMark kind={automation.kind} logo={logo} />
                {/* A press in the menu must not open the card. */}
                <span
                    className="flex shrink-0 items-center opacity-0 transition-opacity duration-[var(--duration-fast)] group-focus-within:opacity-100 group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100 motion-reduce:transition-none"
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => event.stopPropagation()}
                >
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
            <span className="flex min-w-0 flex-col">
                <span className="flex min-w-0 items-center gap-1.5">
                    <span
                        className="min-w-0 truncate text-label font-medium leading-5 text-foreground"
                        title={automation.name}
                    >
                        {automation.name}
                    </span>
                    {automation.isActive ? null : (
                        <RowBadgeView
                            badge={{
                                kind: "status",
                                tone: "default",
                                label: automationStatusLabel("paused"),
                            }}
                        />
                    )}
                </span>
                <span className="flex min-w-0 items-center text-meta font-normal text-muted-foreground">
                    <span className="truncate" title={runsWhen}>
                        {runsWhen}
                    </span>
                    {lastRun.kind === "loading" ? (
                        <SkeletonBlock className="ml-1.5 h-3 w-14 shrink-0" />
                    ) : (
                        <span className="shrink-0 whitespace-pre">
                            {` · ${lastRun.kind === "never" ? t("automations.editor.never") : lastRun.when}`}
                        </span>
                    )}
                </span>
            </span>
            {agentName ? (
                <span className="mt-auto flex min-w-0 items-center gap-1.5 pt-1">
                    <AgentChip workflowId={automation.agentId} box="size-5" glyph={13} />
                    <span className="truncate text-label text-foreground" title={agentName}>
                        {agentName}
                    </span>
                </span>
            ) : null}
        </>
    )
}
