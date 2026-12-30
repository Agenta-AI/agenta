import {useCallback, useEffect, useRef, useState} from "react"

import {
    AutomationDeleteDialog,
    AutomationDetailBody,
    AutomationViewSkeleton,
    triggerCatalogView,
    useAutomationEditor,
    useAutomationRowActions,
    useRunPersonNotice,
} from "@agenta/automation-ui"
import type {TriggerDelivery} from "@agenta/entities/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import {PaneBody, PaneLoadView, usePaneToast, type PaneMenuItem} from "@agenta/ui/pane"
import {
    useViewForm,
    useViewHeader,
    useViewTitle,
    ViewFooterStart,
    type ViewProps,
} from "@agenta/ui/view-stack"
import {ArrowClockwise, Prohibit, Trash} from "@phosphor-icons/react"

import {AutomationDeleted} from "./AutomationDeleted"
import {
    automationRunHistoryView,
    automationRunView,
    type AutomationViewParams,
} from "./automationView"
import {useReportOpenAutomation} from "./openAutomation"
import {useAutomationRunNow} from "./useAutomationRunNow"

const AutomationViewBody = ({params, target, nav}: ViewProps<AutomationViewParams>) => {
    const t = useT(automationsScreensCatalog, automationsEditorCatalog, automationsPanelCatalog)
    const {automationId, workspaceId, projectId, place} = params
    const toast = usePaneToast()
    const editor = useAutomationEditor(automationId)
    const actions = useAutomationRowActions()
    const {load, dirty} = editor
    const open = load.kind === "ready" ? load.value : null
    const automation = open?.automation ?? null
    const runNow = useAutomationRunNow(automation, `/w/${workspaceId}/p/${projectId}`, {dirty})
    const personNotice = useRunPersonNotice(automation, editor.draft.agentId, dirty)
    const [deleting, setDeleting] = useState(false)
    const filtersMissing = editor.filtersMissing
    useReportOpenAutomation(automationId)

    useViewTitle(
        load.kind === "loading"
            ? null
            : automation?.name || t("automations.screens.detailFallbackTitle"),
    )
    const menu: PaneMenuItem[] = automation
        ? [
              // On a phone the row has no menu, so these are here too.
              ...(automation.kind === "event"
                  ? [
                        {
                            key: "refresh",
                            label: t("automations.panel.refresh"),
                            icon: <ArrowClockwise aria-hidden />,
                            onSelect: () => void actions.refresh(automation),
                        },
                        {
                            key: "revoke",
                            label: t("automations.panel.revoke"),
                            icon: <Prohibit aria-hidden />,
                            onSelect: () => void actions.revoke(automation),
                        },
                    ]
                  : []),
              {
                  key: "delete",
                  label: t("automations.screens.deleteAutomation"),
                  icon: <Trash aria-hidden />,
                  tone: "destructive",
                  onSelect: () => setDeleting(true),
              },
          ]
        : []
    // As the root of a tab the view has no header: the menu is in its hero.
    useViewHeader({menu: place === "tab" ? [] : menu})
    useViewForm({
        dirty,
        blocked: editor.waiting ? t("automations.editor.loadingAgent") : null,
        closeOnSave: false,
        save: async () => {
            // The field says which part is missing.
            if (filtersMissing) return "stay"
            const saved = await editor.save()
            if (saved) toast.show({kind: "success", text: t("automations.editor.changesSaved")})
            return saved
        },
        saveErrorText: t("automations.editor.saveFailed"),
        leaveDescription: t("automations.screens.leaveMessage"),
        // The footer waits with the skeleton, so nothing moves on load; a view with no automation has none.
        ...(automation || load.kind === "loading" ? {} : {actionRow: false}),
    })

    const openHistory = useCallback(
        () =>
            void nav.push?.(
                automationRunHistoryView,
                {automationId, workspaceId, projectId, place, unsavedSettings: dirty},
                target,
            ),
        [automationId, dirty, nav, place, projectId, target, workspaceId],
    )
    const openRun = (run: TriggerDelivery) => {
        if (!run.id) return
        void nav.push?.(
            automationRunView,
            {runId: run.id, run, agentId: automation?.agentId ?? null, workspaceId, projectId},
            target,
        )
    }
    // Once, on the first paint: Back then lands on the automation.
    const historyOpened = useRef(false)
    useEffect(() => {
        if (!params.openRuns || historyOpened.current) return
        historyOpened.current = true
        openHistory()
    }, [openHistory, params.openRuns])

    return (
        <PaneBody>
            <PaneLoadView
                load={load}
                failed="line"
                label={t("automations.screens.loadingOne")}
                skeleton={<AutomationViewSkeleton />}
            >
                {(ready) =>
                    ready ? (
                        <AutomationDetailBody
                            open={ready}
                            editor={editor}
                            canRebind={place === "page"}
                            runNow={{
                                onRun: () => void runNow.run(),
                                busy: runNow.starting,
                                blockedReason: runNow.blockedText,
                            }}
                            onOpenRun={openRun}
                            onOpenHistory={openHistory}
                            menu={place === "tab" ? menu : undefined}
                            onConnectApp={() =>
                                void nav.push?.(triggerCatalogView, {}, target, editor.setEvent)
                            }
                            runsWhenError={
                                filtersMissing ? t("automations.editor.errFilters") : undefined
                            }
                        />
                    ) : (
                        <AutomationDeleted
                            place={place}
                            onBack={place === "tab" ? undefined : nav.cancel}
                        />
                    )
                }
            </PaneLoadView>
            {personNotice ? (
                <ViewFooterStart>
                    <span
                        role="status"
                        className="min-w-0 truncate text-meta text-muted-foreground"
                    >
                        {t("automations.editor.runsAsYou")}
                    </span>
                </ViewFooterStart>
            ) : null}
            <AutomationDeleteDialog
                automation={deleting ? automation : null}
                onClose={() => setDeleting(false)}
                // Nothing is left to save, so the view leaves without asking.
                onDeleted={nav.cancel}
            />
        </PaneBody>
    )
}

export default AutomationViewBody
