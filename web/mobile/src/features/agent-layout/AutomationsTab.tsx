import {
    AutomationList,
    useAgentAutomations,
    type AgentReadFailure,
    type AutomationListPage,
    type RunNowMode,
} from "@agenta/automation-ui"
import {PaneBody} from "@agenta/ui/pane"
import {useViewStack} from "@agenta/ui/view-stack"

import {automationNewView, automationView} from "../automations/automationView"
import {useProjectPermissionState} from "../context/useProjectPermission"

/** The agent's automations: a tab of the pane, or the body of the agent's Automations page. */
export const AutomationsTab = ({
    revisionId,
    agentFailure,
    workspaceId,
    projectId,
    runNow = {kind: "playground", revisionId},
    page,
}: {
    /** Null while the agent's revision loads. */
    revisionId: string | null
    /** The revision did not load: both lists say so, with one Retry. */
    agentFailure?: AgentReadFailure | null
    workspaceId: string
    projectId: string
    runNow?: RunNowMode
    page?: AutomationListPage
}) => {
    const editAccess = useProjectPermissionState(projectId, "edit_workflows")
    const stack = useViewStack()
    const {load, references} = useAgentAutomations(revisionId, agentFailure)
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
                runNow={runNow}
                page={page}
                onOpen={({id}) => open(id)}
                onOpenRuns={({id}) => open(id, true)}
                onAdd={(kind) =>
                    revisionId &&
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
