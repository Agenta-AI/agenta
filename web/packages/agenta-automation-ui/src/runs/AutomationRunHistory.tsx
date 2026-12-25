import {useMemo} from "react"

import type {TriggerDelivery} from "@agenta/entities/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsModelCatalog from "@agenta/i18n/catalogs/automations.model"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import {
    EmptyBlock,
    ErrorBlock,
    ListGroup,
    ListGroupSkeleton,
    ListRow,
    ListRowSkeleton,
} from "@agenta/ui/composed"
import {useFilterMenuView} from "@agenta/ui/filter-menu"
import {SkeletonBlock} from "@agenta/ui/ui"
import {ClockCounterClockwise, Play} from "@phosphor-icons/react"

import type {Automation} from "../automationModel"
import {AutomationRunFilterMenu} from "../AutomationRunFilterMenu"
import type {RunNowControl} from "../AutomationRunsSection"
import {AutomationRunStatusBadge} from "../AutomationRunStatusBadge"
import {LoadErrorRow} from "../LoadErrorRow"
import {
    DEFAULT_RUN_LIST_VIEW,
    deriveRunList,
    isRunListFiltered,
    runGroups,
    type RunListView,
} from "../runListView"
import {runLabel, runTimeOfDay} from "../runModel"
import {useAutomationRunPages, useRecentAutomationRuns} from "../useAutomationRuns"
import {useLoadAtEnd} from "../useLoadAtEnd"

/** The loading shape: the count line, then two days of runs. */
export const AutomationRunHistorySkeleton = () => (
    <>
        <span className="flex h-5 items-center">
            <SkeletonBlock className="h-3 w-24" />
        </span>
        <ListGroupSkeleton rows={3} label mark={false} />
        <ListGroupSkeleton rows={3} label mark={false} />
    </>
)

/** Every run of one automation, newest first, under the day it ran on. */
export const AutomationRunHistory = ({
    automation,
    canFilter,
    runNow,
    selectedId,
    onOpenRun,
}: {
    automation: Automation
    /** A page has the room for the filter menu; the pane shows every run. */
    canFilter: boolean
    runNow: RunNowControl
    /** The run that was opened last. */
    selectedId: string | null
    onOpenRun: (run: TriggerDelivery) => void
}) => {
    const t = useT(automationsEditorCatalog, automationsModelCatalog, automationsPanelCatalog)
    // The count reads the capped recent query, shared with the automation's own view.
    const {caption, counted} = useRecentAutomationRuns(automation)
    const {runs, isLoading, failed, retrying, retry, hasMore, loadingMore, loadMore} =
        useAutomationRunPages(automation)
    const [saved, setView] = useFilterMenuView<RunListView>({
        key: "agenta:automation-runs:view",
        fallback: DEFAULT_RUN_LIST_VIEW,
        persist: ["group"],
    })
    const view = canFilter ? saved : DEFAULT_RUN_LIST_VIEW
    const filtered = isRunListFiltered(view)
    // The headings are text: the runs are cut again when the language changes.
    const groups = useMemo(() => runGroups(deriveRunList(runs, view), view.group), [runs, t, view])
    const end = useLoadAtEnd(hasMore && !loadingMore && !failed, loadMore)

    if (failed && !runs.length)
        return (
            <ErrorBlock
                title={t("automations.editor.loadRunsFailed")}
                onRetry={retry}
                retrying={retrying}
            />
        )
    if (isLoading) return <AutomationRunHistorySkeleton />
    if (!runs.length)
        return (
            <EmptyBlock
                icon={<ClockCounterClockwise />}
                title={t("automations.editor.noRuns")}
                description={t("automations.editor.noRunsBody")}
                action={{
                    label: t("automations.panel.runNow"),
                    icon: <Play />,
                    tone: "primary",
                    onSelect: runNow.onRun,
                    busy: runNow.busy,
                    disabledReason: runNow.blockedReason,
                }}
            />
        )
    return (
        <>
            <div className="flex min-h-5 items-center gap-2">
                <p className="m-0 min-w-0 flex-1 truncate text-label text-muted-foreground">
                    {counted ? caption : <SkeletonBlock className="h-3 w-24" />}
                </p>
                {canFilter ? <AutomationRunFilterMenu view={view} onChange={setView} /> : null}
            </div>
            {groups.map((group) => (
                <ListGroup
                    key={group.key}
                    {...(group.label
                        ? {label: {children: group.label}}
                        : {"aria-label": t("automations.editor.runHistory")})}
                >
                    {group.runs.map((run) => (
                        <ListRow
                            key={run.id ?? run.event_id}
                            title={[runTimeOfDay(run), runLabel(run)].filter(Boolean).join(" · ")}
                            selected={Boolean(run.id) && run.id === selectedId}
                            titleChip={
                                // Over the row's button, for its tooltip.
                                <span className="relative z-1 inline-flex shrink-0">
                                    <AutomationRunStatusBadge delivery={run} />
                                </span>
                            }
                            onOpen={() => onOpenRun(run)}
                        />
                    ))}
                </ListGroup>
            ))}
            {filtered && !groups.length && !hasMore ? (
                <EmptyBlock
                    icon={<ClockCounterClockwise />}
                    title={t("automations.editor.noRunsFiltered")}
                    description={t("automations.editor.noRunsFilteredBody")}
                />
            ) : null}
            {failed ? (
                <ListGroup aria-label={t("automations.editor.loadMoreRunsFailed")}>
                    <LoadErrorRow
                        text={t("automations.editor.loadMoreRunsFailed")}
                        onRetry={retry}
                        retrying={retrying}
                    />
                </ListGroup>
            ) : hasMore ? (
                <div ref={end} data-testid="run-list-end">
                    {loadingMore ? (
                        <>
                            <ListRowSkeleton mark={false} />
                            <ListRowSkeleton mark={false} index={1} />
                        </>
                    ) : null}
                </div>
            ) : null}
        </>
    )
}
