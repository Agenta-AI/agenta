import type {TriggerDelivery} from "@agenta/entities/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import {GroupLabel, ItemHero} from "@agenta/ui/composed"
import {PaneMoreMenu, type PaneMenuItem} from "@agenta/ui/pane"

import {AutomationAgentField} from "./AutomationAgentField"
import {AutomationFacts} from "./AutomationFacts"
import {AutomationFailureBanner} from "./AutomationFailureBanner"
import {AutomationInstructionField} from "./AutomationInstructionField"
import {AutomationMark} from "./AutomationMark"
import {AutomationOnRow} from "./AutomationOnRow"
import {AutomationRunsSection, type RunNowControl} from "./AutomationRunsSection"
import {AutomationRunsWhenField} from "./AutomationRunsWhenField"
import type {AutomationEditor, OpenAutomation} from "./useAutomationEditor"
import {useRecentAutomationRuns} from "./useAutomationRuns"
import {useAutomationTitle} from "./useAutomationTitle"

/**
 * One automation: what it is, whether it is on, its runs, then its settings. The name and the
 * switch save at once; the settings are one edit for the footer's Save.
 */
export const AutomationDetailBody = ({
    open: {automation, preview, agent},
    editor,
    canRebind,
    runNow,
    onOpenRun,
    onOpenHistory,
    onConnectApp,
    runsWhenError,
    menu,
}: {
    open: OpenAutomation
    editor: AutomationEditor
    /** False beside one agent: another agent would take the automation off that agent. */
    canRebind: boolean
    runNow: RunNowControl
    onOpenRun: (run: TriggerDelivery) => void
    onOpenHistory: () => void
    /** Opens the catalog, for an app that is not connected yet. */
    onConnectApp: () => void
    runsWhenError?: string
    /** The ··· at the end of the hero, for a view with no header of its own. */
    menu?: readonly PaneMenuItem[]
}) => {
    const t = useT(automationsPanelCatalog)
    const title = useAutomationTitle({name: automation.name, onRename: editor.rename})
    const recent = useRecentAutomationRuns(automation)
    return (
        <>
            <AutomationFailureBanner automation={automation} lastRun={recent.runs[0]} />
            <ItemHero
                mark={<AutomationMark kind={automation.kind} size={40} />}
                title={automation.name}
                editable={title}
                meta={<AutomationFacts agent={agent} />}
                actions={menu ? <PaneMoreMenu items={menu} /> : undefined}
            />
            <AutomationOnRow
                active={automation.isActive}
                onChange={(next) => editor.setActive(automation, next)}
            />
            <AutomationRunsSection
                automation={automation}
                recent={recent}
                runNow={runNow}
                onOpenRun={onOpenRun}
                onOpenHistory={onOpenHistory}
            />
            <section className="flex min-w-0 flex-col gap-3">
                <GroupLabel>{t("automations.panel.settings")}</GroupLabel>
                {canRebind ? (
                    <AutomationAgentField
                        agentId={preview.agentId}
                        agentName={agent.kind === "named" ? agent.name : null}
                        onSelectAgent={editor.setAgent}
                    />
                ) : null}
                <AutomationRunsWhenField
                    automation={preview}
                    onChangeCron={editor.setCron}
                    onSelectEvent={editor.setEvent}
                    onConnectApp={onConnectApp}
                    error={runsWhenError}
                />
                <AutomationInstructionField
                    agentId={preview.agentId}
                    inputsFields={preview.raw.data?.inputs_fields}
                    onCommit={editor.setInputs}
                    kind={preview.kind}
                    connectionId={preview.connectionId}
                    eventKey={preview.eventKey}
                    includeEvent={editor.draft.includeEvent}
                    onChangeIncludeEvent={editor.setIncludeEvent}
                    automation={automation}
                />
            </section>
        </>
    )
}
