import {AgentPicker} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"

import {AutomationField} from "./AutomationField"

/** Which agent the automation runs. The pick joins the form's draft and saves with it. */
export const AutomationAgentField = ({
    agentId = null,
    agentName,
    onSelectAgent,
    error,
}: {
    agentId?: string | null
    agentName: string | null
    /** Absent: the field shows the agent and does not open. */
    onSelectAgent?: (agentId: string) => void
    error?: string
}) => {
    const t = useT(automationsEditorCatalog)
    return (
        <AutomationField
            label={t("automations.editor.agent")}
            helper={t("automations.editor.agentHelper")}
            error={error}
        >
            <AgentPicker
                value={agentId}
                invalid={Boolean(error)}
                onChange={(next) => onSelectAgent?.(next)}
                disabled={!onSelectAgent}
                fallbackName={agentName}
                // As wide as the field, and the menu's 4px on each side.
                contentClassName="-ml-1 w-[calc(var(--radix-popover-trigger-width)+0.5rem)]"
            />
        </AutomationField>
    )
}
