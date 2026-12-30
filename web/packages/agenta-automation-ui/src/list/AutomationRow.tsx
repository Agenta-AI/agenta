import {useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import {timeAgo} from "@agenta/shared/utils"
import {ListRow, type ListRowEnd, type RowBadge} from "@agenta/ui/composed"
import {useIsPanePhone} from "@agenta/ui/pane"
import {SkeletonBlock} from "@agenta/ui/ui"

import {AutomationMark} from "../AutomationMark"
import {
    automationStatusLabel,
    runsWhenLabel,
    useAutomationText,
    type Automation,
} from "../automationModel"
import {useConnectionApps} from "../pickers/useConnectionApps"
import {runCountShort} from "../runModel"
import {EventRunPicker} from "../runs/EventRunPicker"
import {scheduleRunText, usePlaygroundRun} from "../runs/playgroundRun"
import {useRecentAutomationRuns} from "../useAutomationRuns"
import {useMinuteTick} from "../useMinuteTick"

import {automationRowText, type AutomationRowText} from "./automationRowText"
import {useAutomationMenu} from "./useAutomationMenu"
import type {AutomationRowActions} from "./useAutomationRowActions"

/** How "Run now" starts from a list. */
export type RunNowMode =
    /** In the playground of the open agent. An app trigger picks an event first. */
    | {kind: "playground"; revisionId: string | null}
    /** In a new session, with the saved message. */
    | {kind: "session"; run: (automation: Automation) => void}

/** What a page's row says beside the name. */
export interface AutomationRowFacts {
    /** Null on one agent's page: every row runs that agent. */
    agentName: string | null
    /** The last run at the row's end, or in its second line on a narrow page. */
    lastRun: "end" | "meta"
}

export interface AutomationRowHost {
    canEdit: boolean
    onOpen: (automation: Automation) => void
    onOpenRuns: (automation: Automation) => void
    onDelete: (automation: Automation) => void
    runNow: RunNowMode
    actions: AutomationRowActions
    /** Absent in the pane: the second line says when it runs next. */
    facts?: (automation: Automation) => AutomationRowFacts
}

export interface AutomationRowProps {
    automation: Automation
    host: AutomationRowHost
}

/** One automation in a list, with its ··· menu. A press opens it. */
export const AutomationRow = (props: AutomationRowProps) =>
    props.automation.kind === "event" ? <EventRow {...props} /> : <ScheduleRow {...props} />

const ScheduleRow = ({automation, host}: AutomationRowProps) => {
    useMinuteTick()
    const run = usePlaygroundRun(host.runNow.kind === "playground" ? host.runNow.revisionId : null)
    return (
        <RowFrame
            automation={automation}
            host={host}
            text={automationRowText(automation)}
            onRunNow={() =>
                host.runNow.kind === "session"
                    ? host.runNow.run(automation)
                    : run(scheduleRunText(automation))
            }
        />
    )
}

const EventRow = ({automation, host}: AutomationRowProps) => {
    const app = useConnectionApps()(automation.connectionId)
    const [picking, setPicking] = useState<"closed" | "browse" | "wait">("closed")
    const text = automationRowText(automation, app?.account)
    const {runNow} = host
    return (
        <RowFrame
            automation={automation}
            host={host}
            text={text}
            logo={app?.logo}
            onRunNow={() =>
                runNow.kind === "session" ? runNow.run(automation) : setPicking("browse")
            }
            panel={
                runNow.kind === "playground" && picking !== "closed" ? (
                    <EventRunPicker
                        automation={automation}
                        label={text.title}
                        revisionId={runNow.revisionId}
                        waitOnOpen={picking === "wait"}
                        onClose={() => setPicking("closed")}
                        onWaitAgain={() => setPicking("wait")}
                    />
                ) : undefined
            }
        />
    )
}

const RowFrame = ({
    automation,
    host,
    text,
    logo,
    panel,
    onRunNow,
}: AutomationRowProps & {
    text: AutomationRowText
    logo?: string | null
    panel?: ReactNode
    onRunNow: () => void
}) => {
    const t = useT(automationsPanelCatalog, automationsEditorCatalog)
    const phone = useIsPanePhone()
    const menu = useAutomationMenu(automation, host, onRunNow)
    const facts = host.facts?.(automation)
    const lastRun = useLastRun(facts ? automation : null)
    useAutomationText()

    const paused: RowBadge | undefined = automation.isActive
        ? undefined
        : {kind: "status", tone: "default", label: automationStatusLabel("paused")}
    const toggle = () => void host.actions.setActive(automation, !automation.isActive)

    // On a phone the switch says the state; the view it opens holds every action.
    const switchOnly = phone && host.canEdit && Boolean(automation.id)
    const end = ((): ListRowEnd | undefined => {
        if (switchOnly)
            return {
                kind: "switch",
                label: text.title,
                checked: automation.isActive,
                onChange: toggle,
            }
        if (facts?.lastRun === "end")
            return lastRun.kind === "loading"
                ? {
                      kind: "control",
                      node: <SkeletonBlock className="h-3 w-24" />,
                      badge: paused,
                  }
                : {
                      kind: "value",
                      text:
                          lastRun.kind === "ran"
                              ? [lastRun.when, lastRun.count].filter(Boolean).join(" · ")
                              : t("automations.editor.never"),
                      badge: paused,
                  }
        return paused ? {kind: "badge", badge: paused} : undefined
    })()

    const runs = facts
        ? [
              runsWhenLabel(automation),
              facts.agentName ? t("automations.editor.runsAgent", {agent: facts.agentName}) : null,
          ]
              .filter(Boolean)
              .join(" · ")
        : text.meta
    // On a narrow row the cadence is cut first, so the last run can always be read.
    const meta =
        facts?.lastRun === "meta" && lastRun.kind !== "loading" ? (
            <span className="flex min-w-0">
                <span className="truncate" title={runs}>
                    {runs}
                </span>
                <span className="shrink-0 whitespace-pre">
                    {" · "}
                    {lastRun.kind === "ran"
                        ? t("automations.panel.lastRunAgo", {time: lastRun.when})
                        : t("automations.panel.neverRan")}
                </span>
            </span>
        ) : (
            runs
        )

    const row = {
        mark: <AutomationMark kind={automation.kind} logo={logo} />,
        title: text.title,
        focusKey: automation.id,
        meta,
        end,
        menu: switchOnly
            ? undefined
            : {
                  label: t("automations.editor.moreActionsFor", {name: text.title}),
                  ...menu,
                  panel,
              },
    }
    // A viewer has the run history only: the row itself opens nothing.
    return host.canEdit ? (
        <ListRow {...row} onOpen={() => host.onOpen(automation)} />
    ) : (
        <ListRow {...row} />
    )
}

export type LastRun =
    | {kind: "loading"}
    | {kind: "never"}
    | {kind: "ran"; when: string; count: string | null}

/** Reads nothing for null: the pane's rows show no last run. */
export const useLastRun = (automation: Automation | null): LastRun => {
    const {runs, recentCount, counted, isLoading} = useRecentAutomationRuns(automation)
    if (isLoading) return {kind: "loading"}
    const newest = runs[0]
    if (!newest) return {kind: "never"}
    const at = Date.parse(newest.created_at ?? "")
    return {
        kind: "ran",
        when: Number.isFinite(at) ? timeAgo(at) : "—",
        // No run in the last 30 days: only the age.
        count: counted && recentCount > 0 ? runCountShort(recentCount) : null,
    }
}
