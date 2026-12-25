import {AutomationList, useAgentAutomations} from "@agenta/automation-ui"
import {PaneBody} from "@agenta/ui/pane"
import {useViewStack} from "@agenta/ui/view-stack"

import {automationNewView, automationView} from "../automations/automationView"
import {useProjectPermissionState} from "../context/useProjectPermission"

/** The Automations tab: the agent's automations. Files live in the Files pane. */
export const AutomationsTab = ({
    revisionId,
    workspaceId,
    projectId,
}: {
    revisionId: string
    workspaceId: string
    projectId: string
}) => {
    const editAccess = useProjectPermissionState(projectId, "edit_workflows")
    const stack = useViewStack()
    const {load, references} = useAgentAutomations(revisionId)
    const open = (automationId: string, openRuns?: boolean) =>
        void stack.open(
            automationView,
            {automationId, workspaceId, projectId, place: "pane", openRuns},
            {kind: "project"},
        )
    return (
        <PaneBody>
            <AutomationList
                load={load}
                canEdit={editAccess.pending || editAccess.allowed}
                runNow={{kind: "playground", revisionId}}
                onOpen={({id}) => open(id)}
                onOpenRuns={({id}) => open(id, true)}
                onAdd={(kind) =>
                    void stack.open(
                        automationNewView,
                        {kind, agent: {kind: "bound", revisionId, references}},
                        {kind: "project"},
                    )
                }
            />
        </PaneBody>
    )
}
