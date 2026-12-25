import {useContext} from "react"

import {AgentEditorContext} from "@agenta/entity-ui/drill-in"
import {AgentBuildPanel} from "@agenta/playground-ui/agent-build"
import {PaneBody} from "@agenta/ui/pane"

/** The Agent tab. Every write is a draft that auto-save commits, whether or not this is mounted. */
export const ConfigPane = ({
    entityId,
    page = false,
}: {
    entityId: string
    /** The body of a page, which scrolls: the sections take their own height. */
    page?: boolean
}) => {
    const readOnly = useContext(AgentEditorContext)?.readOnly ?? false
    const sections = <AgentBuildPanel revisionId={entityId} disabled={readOnly} />
    return page ? (
        <div className="@container/pane-view flex min-w-0 flex-1 flex-col p-3">{sections}</div>
    ) : (
        <PaneBody>{sections}</PaneBody>
    )
}
