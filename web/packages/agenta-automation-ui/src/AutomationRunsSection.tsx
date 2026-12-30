import {useMemo} from "react"

import {formatNextRun, type TriggerDelivery} from "@agenta/entities/gatewayTrigger"
import {nextRunDate, scheduleTextNow} from "@agenta/entity-ui/gatewayTrigger"
import {createT, textVersionAtom, useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {
    type GroupLabelAction,
    IconTile,
    ListGroup,
    ListRow,
    ListRowSkeleton,
} from "@agenta/ui/composed"
import {Clock, ClockCounterClockwise, Play, WarningCircle} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import type {Automation} from "./automationModel"
import {AutomationRunStatusBadge} from "./AutomationRunStatusBadge"
import {runWhenLabel} from "./runModel"
import type {useRecentAutomationRuns} from "./useAutomationRuns"
import {useMinuteTick} from "./useMinuteTick"

const tNow = createT(automationsEditorCatalog)

/** "Run now" of one automation, as the host starts it. */
export interface RunNowControl {
    onRun: () => void
    busy: boolean
    /** Why it cannot run now. */
    blockedReason?: string
}

/** "Run now" at the end of a group's label. */
const useRunNowAction = ({onRun, busy, blockedReason}: RunNowControl): GroupLabelAction => {
    const t = useT(automationsScreensCatalog)
    return {
        kind: "text",
        label: t("automations.screens.runNow"),
        icon: <Play aria-hidden className="size-3.5" />,
        onSelect: onRun,
        busy,
        tooltip: t("automations.screens.runNowTitle"),
        disabledReason: blockedReason,
    }
}

/**
 * What happened and what will happen: the next run (a schedule that is on), the last run with
 * its result, and the history.
 */
export const AutomationRunsSection = ({
    automation,
    recent,
    runNow,
    onOpenRun,
    onOpenHistory,
}: {
    automation: Automation
    recent: ReturnType<typeof useRecentAutomationRuns>
    runNow: RunNowControl
    onOpenRun: (run: TriggerDelivery) => void
    onOpenHistory: () => void
}) => {
    const t = useT(automationsPanelCatalog, automationsEditorCatalog, commonCatalog)
    const action = useRunNowAction(runNow)
    const nextRun = useNextRun(automation)
    const newest = recent.runs[0]
    return (
        <ListGroup lines={2} label={{children: t("automations.panel.runs"), action}}>
            {nextRun ? (
                <ListRow
                    mark={
                        <IconTile tone="muted" aria-hidden>
                            <Clock />
                        </IconTile>
                    }
                    title={t("automations.editor.nextRunLabel")}
                    meta={nextRun}
                />
            ) : null}
            {newest ? (
                <ListRow
                    mark={
                        <IconTile tone="muted" aria-hidden>
                            <Play />
                        </IconTile>
                    }
                    title={t("automations.panel.lastRun")}
                    meta={runWhenLabel(newest) || undefined}
                    end={{kind: "control", node: <AutomationRunStatusBadge delivery={newest} />}}
                    onOpen={() => onOpenRun(newest)}
                />
            ) : recent.failed ? (
                <ListRow
                    mark={
                        <IconTile tone="muted" aria-hidden>
                            <WarningCircle />
                        </IconTile>
                    }
                    title={t("automations.editor.loadLastRunFailed")}
                    end={{
                        kind: "action",
                        label: t("common.retry"),
                        onSelect: () => void recent.refetch(),
                        busy: recent.retrying,
                    }}
                />
            ) : recent.isLoading ? (
                <ListRowSkeleton lines={2} end />
            ) : null}
            <ListRow
                mark={
                    <IconTile tone="muted" aria-hidden>
                        <ClockCounterClockwise />
                    </IconTile>
                }
                title={t("automations.panel.history")}
                lines={1}
                onOpen={onOpenHistory}
            />
        </ListGroup>
    )
}

/** "Fri, Nov 20, 09:00 UTC · in 14 hours", or "" when no next run is planned. */
const useNextRun = (automation: Automation): string => {
    const textVersion = useAtomValue(textVersionAtom)
    const minute = useMinuteTick()
    return useMemo(() => {
        if (automation.kind !== "schedule" || !automation.isActive || !automation.cron) return ""
        return formatNextRun(automation.cron, {
            ...scheduleTextNow(),
            nextRun: (date, time, relative) =>
                tNow("automations.editor.nextRunAt", {
                    date: nextRunDate(date),
                    time,
                    relative,
                }),
        })
        // The minute moves "in 14 hours" on; the text version changes with the language.
    }, [automation.cron, automation.isActive, automation.kind, minute, textVersion])
}
