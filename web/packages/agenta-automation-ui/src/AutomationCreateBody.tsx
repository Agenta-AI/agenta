import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {Banner, ItemHero} from "@agenta/ui/composed"

import {AutomationAgentField} from "./AutomationAgentField"
import {AutomationInstructionField} from "./AutomationInstructionField"
import {AutomationMark} from "./AutomationMark"
import {AutomationRunsWhenField} from "./AutomationRunsWhenField"
import {AutomationSettings} from "./AutomationSettings"
import type {AutomationCreateState} from "./useAutomationCreate"

/** The form of an automation that does not exist yet: a saved one's head and settings. */
export const AutomationCreateBody = ({
    state,
    showAgentField,
    onConnectApp,
}: {
    state: AutomationCreateState
    /** False where the host already bound the agent. */
    showAgentField: boolean
    /** Opens the catalog, for an app that is not connected yet. */
    onConnectApp: () => void
}) => {
    const t = useT(automationsEditorCatalog, commonCatalog)
    const {draft, preview, agentName, errors, generatedName} = state
    return (
        <>
            {state.agentRead === "failed" ? (
                <Banner
                    tone="destructive"
                    actions={[{label: t("common.retry"), onSelect: state.retryAgent}]}
                >
                    {t("automations.editor.errAgentLoadFailed")}
                </Banner>
            ) : null}
            <ItemHero
                mark={<AutomationMark kind={draft.kind} size={40} />}
                title={draft.name || generatedName}
                editable={{
                    value: draft.name,
                    onChange: state.setName,
                    placeholder: generatedName,
                    autoFocus: true,
                    "aria-label": t("automations.editor.namePlaceholder"),
                }}
            />
            <AutomationSettings>
                {showAgentField ? (
                    <AutomationAgentField
                        agentId={draft.agentId}
                        agentName={agentName}
                        onSelectAgent={state.setAgent}
                        error={errors.agent}
                    />
                ) : null}
                <AutomationRunsWhenField
                    automation={preview}
                    onChangeCron={state.setCron}
                    onChangeKind={state.setKind}
                    onSelectEvent={state.setEvent}
                    onConnectApp={onConnectApp}
                    error={errors.runsWhen}
                />
                <AutomationInstructionField
                    agentId={draft.agentId}
                    inputsFields={draft.inputsFields}
                    onCommit={state.setInputs}
                    kind={draft.kind}
                    connectionId={draft.connectionId}
                    eventKey={draft.eventKey}
                    includeEvent={draft.includeEvent}
                    onChangeIncludeEvent={state.setIncludeEvent}
                    // No delivery exists yet: the preview shows the labels.
                    automation={null}
                />
            </AutomationSettings>
        </>
    )
}
