import {AutomationCreateBody, triggerCatalogView, useAutomationCreate} from "@agenta/automation-ui"
import {workflowMolecule} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import {PaneBody, usePaneToast} from "@agenta/ui/pane"
import {useViewForm, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {useAtomValue} from "jotai"

import type {AutomationNewViewParams} from "./automationView"

const BLOCKED = {
    ready: null,
    loading: "automations.editor.loadingAgent",
    failed: "automations.editor.errAgentLoadFailed",
} as const

const AutomationNewViewBody = ({
    params: {kind, agent, event, onCreated},
    target,
    nav,
}: ViewProps<AutomationNewViewParams>) => {
    const t = useT(automationsEditorCatalog, automationsScreensCatalog)
    const toast = usePaneToast()
    useViewTitle(t("automations.editor.newAutomation"))
    const agentName = useAtomValue(
        workflowMolecule.selectors.artifactName(agent.kind === "bound" ? agent.revisionId : ""),
    )
    // The agent's own id, never its revision's.
    const boundId = agent.kind === "bound" ? (agent.references.application?.id ?? null) : null
    const state = useAutomationCreate({
        defaultKind: kind,
        defaultEvent: event,
        defaultAgentId: boundId ?? (agent.kind === "pick" ? agent.agentId : null),
        defaultAgentName: agentName ?? undefined,
        // Without a resolved agent the person picks one, and the binding follows that pick.
        defaultReferences: agent.kind === "bound" && boundId ? agent.references : undefined,
    })
    const blocked = BLOCKED[state.agentRead]
    useViewForm({
        dirty: state.dirty,
        saveWhenClean: true,
        blocked: blocked && t(blocked),
        save: async () => {
            const result = await state.create()
            switch (result.kind) {
                case "created":
                    toast.show({kind: "success", text: t("automations.editor.createdOn")})
                    onCreated?.(result.id)
                    return true
                case "refused":
                    return "stay"
                case "failed":
                    return false
            }
        },
        saveErrorText: t("automations.editor.createFailed"),
        leaveTitle: t("automations.screens.leaveNewTitle"),
        leaveDescription: t("automations.screens.leaveNewMessage"),
        saveLabel: t("automations.screens.createAutomation"),
    })
    return (
        <PaneBody>
            <AutomationCreateBody
                state={state}
                showAgentField={!boundId}
                onConnectApp={() => void nav.push?.(triggerCatalogView, {}, target, state.setEvent)}
            />
        </PaneBody>
    )
}

export default AutomationNewViewBody
