import {useState} from "react"

import type {TriggerDelivery} from "@agenta/entities/gatewayTrigger"
import {ItemHero} from "@agenta/ui/composed"
import {PaneMoreMenu, type PaneMenuItem} from "@agenta/ui/pane"

import {AutomationAgentField} from "./AutomationAgentField"
import {AutomationFacts} from "./AutomationFacts"
import {AutomationFailureBanner} from "./AutomationFailureBanner"
import {AutomationInstructionField} from "./AutomationInstructionField"
import {AutomationMark} from "./AutomationMark"
import {AutomationOnRow} from "./AutomationOnRow"
import {AutomationRunsSection, type RunNowControl} from "./AutomationRunsSection"
import {AutomationRunsWhenField} from "./AutomationRunsWhenField"
import {AutomationSettings} from "./AutomationSettings"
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
    const title = useAutomationTitle({name: automation.name, onRename: editor.rename})
    const recent = useRecentAutomationRuns(automation)
    // The list changes at once: "On" and "Next run" keep what they said until the server answers.
    const [held, setHeld] = useState<boolean | null>(null)
    const active = held ?? automation.isActive
    const switchTo = async (next: boolean) => {
        setHeld(automation.isActive)
        await editor.setActive(automation, next)
        setHeld(null)
    }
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
                active={active}
                switching={held !== null}
                onChange={(next) => void switchTo(next)}
            />
            <AutomationRunsSection
                automation={{...automation, isActive: active}}
                recent={recent}
                runNow={runNow}
                onOpenRun={onOpenRun}
                onOpenHistory={onOpenHistory}
            />
            <AutomationSettings>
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
            </AutomationSettings>
        </>
    )
}
