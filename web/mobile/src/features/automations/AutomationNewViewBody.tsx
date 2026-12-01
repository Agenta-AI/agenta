import {AutomationCreateBody, useAutomationCreate} from "@agenta/automation-ui"
import {workflowMolecule} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import {useViewForm, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {useAtomValue} from "jotai"

import type {AutomationNewViewParams} from "./automationView"

const AutomationNewViewBody = ({params}: ViewProps<AutomationNewViewParams>) => {
    const t = useT(automationsEditorCatalog, automationsScreensCatalog)
    useViewTitle(t("automations.editor.newAutomation"))
    const agentName = useAtomValue(workflowMolecule.selectors.artifactName(params.revisionId))
    const state = useAutomationCreate({
        defaultKind: params.kind,
        // The draft needs the agent's own id, from the references the panel resolved.
        defaultAgentId: params.references.application?.id ?? null,
        defaultAgentName: agentName ?? undefined,
        // Without a resolved agent the person picks one, and the binding follows that pick.
        defaultReferences: params.references.application?.id ? params.references : undefined,
    })
    useViewForm({
        // Leaving asks only after a change; Create works on the untouched form too.
        dirty: state.dirty,
        saveWhenClean: true,
        valid: true,
        save: async () => {
            // Missing fields show their own errors, so the stack adds no failure line.
            const blocked = state.blocked
            const created = await state.create()
            return created ? true : blocked ? "stay" : false
        },
        leaveDescription: t("automations.screens.leaveMessage"),
        saveLabel: t("automations.screens.createAutomation"),
    })
    return (
        <div className="ag-scroll-no-bar h-full min-h-0 overflow-y-auto px-4 pb-6 pt-3.5">
            <AutomationCreateBody
                state={state}
                // The panel binds the agent; the field shows only when its id did not resolve.
                showAgentField={!params.references.application?.id}
            />
        </div>
    )
}

export default AutomationNewViewBody
