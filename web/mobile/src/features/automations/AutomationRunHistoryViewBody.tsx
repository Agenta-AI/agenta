import {useState} from "react"

import {
    AutomationRunHistory,
    AutomationRunHistorySkeleton,
    useRecentAutomationRuns,
    useSavedAutomation,
} from "@agenta/automation-ui"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsRunHistoryCatalog from "@agenta/i18n/catalogs/automations.runHistory"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import {PaneBody, PaneLoadView} from "@agenta/ui/pane"
import {useViewHeader, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {ArrowSquareOut} from "@phosphor-icons/react"
import {useRouter} from "next/router"

import {AutomationDeleted} from "./AutomationDeleted"
import {automationRunView, type AutomationRunHistoryViewParams} from "./automationView"
import {useAutomationRunNow} from "./useAutomationRunNow"

const AutomationRunHistoryViewBody = ({
    params: {automationId, workspaceId, projectId, place, unsavedSettings},
    target,
    nav,
}: ViewProps<AutomationRunHistoryViewParams>) => {
    const t = useT(
        automationsEditorCatalog,
        automationsRunHistoryCatalog,
        automationsScreensCatalog,
    )
    useViewTitle(t("automations.editor.runHistory"))
    const router = useRouter()
    const base = `/w/${workspaceId}/p/${projectId}`
    const load = useSavedAutomation(automationId)
    const automation = load.kind === "ready" ? load.value : null
    const runNow = useAutomationRunNow(automation, base, {dirty: unsavedSettings})
    const recent = useRecentAutomationRuns(automation)
    // Only a history that is known to be empty has nothing to open.
    const empty = recent.counted && recent.runs.length === 0
    const [openedId, setOpenedId] = useState<string | null>(null)
    // A new tab needs the app's base path.
    const pageHref = `${router.basePath}${base}/automations/${encodeURIComponent(automationId)}?view=runs`
    useViewHeader({
        actions:
            place === "page" || empty
                ? []
                : [
                      {
                          key: "open",
                          display: "icon",
                          label: t("automations.runHistory.openInNewTab"),
                          icon: <ArrowSquareOut aria-hidden />,
                          onSelect: () => window.open(pageHref, "_blank", "noopener"),
                      },
                  ],
    })
    return (
        <PaneBody>
            <PaneLoadView
                load={load}
                failed="line"
                label={t("automations.screens.loadingOne")}
                skeleton={<AutomationRunHistorySkeleton />}
            >
                {(ready) =>
                    ready ? (
                        <AutomationRunHistory
                            automation={ready}
                            canFilter={place === "page"}
                            runNow={{
                                onRun: () => void runNow.run(),
                                busy: runNow.starting,
                                blockedReason: runNow.blockedText,
                            }}
                            selectedId={openedId}
                            onOpenRun={(run) => {
                                if (!run.id) return
                                setOpenedId(run.id)
                                void nav.push?.(
                                    automationRunView,
                                    {
                                        runId: run.id,
                                        run,
                                        agentId: ready.agentId,
                                        workspaceId,
                                        projectId,
                                    },
                                    target,
                                )
                            }}
                        />
                    ) : (
                        <AutomationDeleted place={place} />
                    )
                }
            </PaneLoadView>
        </PaneBody>
    )
}

export default AutomationRunHistoryViewBody
