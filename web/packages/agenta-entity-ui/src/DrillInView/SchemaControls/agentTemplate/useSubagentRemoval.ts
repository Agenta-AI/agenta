import {useCallback, useContext} from "react"

import {workflowMolecule} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import subagentViewsCatalog from "@agenta/i18n/catalogs/entityUi.subagentViews"
import {usePaneFeatures, usePaneToast} from "@agenta/ui/pane"
import {useStore} from "jotai"

import {
    restoreSubagents,
    takeSubagents,
    toolsOf,
    type RemovedSubagent,
    type SubagentMatch,
} from "./subagentReference"
import {AgentEditorContext, useAgentConfigWriter} from "./useAgentConfigWriter"

/**
 * Removes a subagent at once and offers Undo in a toast. Undo puts the whole entry back in the
 * configuration as it is at that time, so it also works after auto-save and after the view closed.
 */
export const useSubagentRemoval = (
    targetRevisionId: string,
): ((match: SubagentMatch, name: string) => void) => {
    const t = useT(subagentViewsCatalog)
    const store = useStore()
    const toast = usePaneToast()
    const {undoRemove} = usePaneFeatures()
    const editor = useContext(AgentEditorContext)
    const {update, revisionId} = useAgentConfigWriter(targetRevisionId)
    return useCallback(
        (match, name) => {
            const removed: RemovedSubagent[] = []
            update((agent) => {
                const taken = takeSubagents(toolsOf(agent), match)
                removed.push(...taken.removed)
                return {...agent, tools: taken.tools}
            })
            if (!undoRemove || removed.length === 0) return
            const agentOnScreen = () =>
                store.get(
                    workflowMolecule.selectors.workflowId(
                        editor?.currentRevisionId?.() ?? revisionId,
                    ),
                )
            const removedFrom = agentOnScreen()
            toast.show({
                id: "subagent-removed",
                kind: "success",
                text: t("entityUi.subagentViews.removed", {name}),
                action: {
                    label: t("entityUi.subagentViews.undo"),
                    onSelect: () => {
                        // The pane can show another agent by now; that one never gets the entry.
                        if (agentOnScreen() !== removedFrom) return
                        update((agent) => ({
                            ...agent,
                            tools: restoreSubagents(toolsOf(agent), removed),
                        }))
                    },
                },
            })
        },
        [editor, revisionId, store, t, toast, undoRemove, update],
    )
}
