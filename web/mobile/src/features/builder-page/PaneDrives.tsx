import {useEffect} from "react"

import {
    DriveSessionProvider,
    SessionFilesPane,
    sessionFilesPaneOpenAtomFamily,
} from "@agenta/entity-ui/drive"
import {useSetAtom} from "jotai"

/**
 * The Drives pane tab: the agent's own drives in the Files pane. No session: the builder chat's
 * session holds the builder's files, not the agent's. Its open state is the page's own
 * (`builder-page:<agent>`), so opening it here does not open the Files pane on the agent's pages.
 */
export const PaneDrives = ({agentId, revisionId}: {agentId: string; revisionId: string | null}) => {
    const scope = `builder-page:${agentId}`
    const setOpen = useSetAtom(sessionFilesPaneOpenAtomFamily(scope))
    useEffect(() => setOpen(true), [setOpen])
    return (
        <DriveSessionProvider sessionId="" artifactId={agentId} revisionId={revisionId}>
            <SessionFilesPane scope={scope} sessionId="" closeControl="none" />
        </DriveSessionProvider>
    )
}
