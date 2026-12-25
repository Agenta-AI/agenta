import {useViewOpener} from "@agenta/ui/view-stack"

import {automationView} from "./automationView"
import {useAutomationUrlSync} from "./useAutomationUrlSync"

/** Opens the automation that a session's link names, and keeps the link on the open one. */
export const SessionAutomationLink = ({
    enabled,
    ready,
    sessionId,
    workspaceId,
    projectId,
}: {
    enabled: boolean
    ready: boolean
    sessionId: string
    workspaceId: string
    projectId: string
}) => {
    const {open, dialog} = useViewOpener()
    useAutomationUrlSync({
        enabled,
        ready,
        scope: sessionId,
        open: (automationId) =>
            void open(
                automationView,
                {automationId, workspaceId, projectId, place: "pane"},
                {kind: "project"},
            ),
    })
    return dialog
}
