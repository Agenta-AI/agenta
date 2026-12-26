import {AutomationRunBody, runLabel, runSessionId} from "@agenta/automation-ui"
import {useTriggerDelivery} from "@agenta/entities/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsRunHistoryCatalog from "@agenta/i18n/catalogs/automations.runHistory"
import {sessionRoutePath} from "@agenta/sessions/link"
import {ItemHeroSkeleton} from "@agenta/ui/composed"
import {PaneBody, PaneLoadView, type PaneLoad} from "@agenta/ui/pane"
import {useViewHeader, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {ArrowSquareOut} from "@phosphor-icons/react"
import {useRouter} from "next/router"

import {AutomationRunConversation} from "./AutomationRunConversation"
import type {AutomationRunViewParams} from "./automationView"

const AutomationRunViewBody = ({
    params: {runId, run: listed, automationId, agentId, workspaceId, projectId},
}: ViewProps<AutomationRunViewParams>) => {
    const t = useT(automationsRunHistoryCatalog)
    const router = useRouter()
    const {delivery, isLoading, failed, retrying, refetch} = useTriggerDelivery(runId)
    const run = delivery ?? listed
    useViewTitle(
        run ? runLabel(run) : isLoading && !failed ? null : t("automations.runHistory.run"),
    )
    const sessionId = run ? runSessionId(run) : null
    const base = `/w/${workspaceId}/p/${projectId}`
    // A run with no chat opens in its automation's run history.
    const owner = automationId ?? run?.schedule_id ?? run?.subscription_id
    const href = sessionId
        ? sessionRoutePath(base, sessionId)
        : owner && `${base}/automations/${encodeURIComponent(owner)}?view=runs`
    useViewHeader({
        actions: href
            ? [
                  {
                      key: "open",
                      display: "icon",
                      label: t("automations.runHistory.openRunInNewTab"),
                      icon: <ArrowSquareOut aria-hidden />,
                      // A new tab needs the app's base path.
                      onSelect: () =>
                          window.open(`${router.basePath}${href}`, "_blank", "noopener"),
                  },
              ]
            : [],
    })
    if (run)
        return (
            <PaneBody mode="fill">
                <AutomationRunBody
                    // A chat engine keeps state per run.
                    key={runId}
                    run={run}
                    renderChat={(id) => (
                        <AutomationRunConversation
                            sessionId={id}
                            projectId={projectId}
                            workspaceId={workspaceId}
                            agentId={agentId}
                        />
                    )}
                />
            </PaneBody>
        )
    const load: PaneLoad<never> =
        isLoading && !failed
            ? {kind: "loading"}
            : {
                  kind: "error",
                  title: t("automations.runHistory.loadRunFailed"),
                  onRetry: () => void refetch(),
                  retrying,
              }
    return (
        <PaneBody>
            <PaneLoadView
                load={load}
                failed="line"
                label={t("automations.runHistory.loadingRun")}
                skeleton={<ItemHeroSkeleton />}
            >
                {() => null}
            </PaneLoadView>
        </PaneBody>
    )
}

export default AutomationRunViewBody
