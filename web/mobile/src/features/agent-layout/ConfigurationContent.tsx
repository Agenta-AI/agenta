import {useEffect} from "react"

import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import agentLayoutPanelCatalog from "@agenta/i18n/catalogs/agentLayout.panel"
import {useViewStack} from "@agenta/ui/view-stack"
import {useSetAtom} from "jotai"

import {selectedRevisionAtomFamily} from "../chat/selectedRevision"

import {AgentConfigHost} from "./AgentConfigHost"
import {useAgentPanel} from "./agentPanelContext"
import {ConfigurationRoot} from "./ConfigurationRoot"
import {shownConfigTab} from "./shownConfigTab"

export interface ConfigurationContentProps {
    agentId: string
    revisionId: string
    sessionId: string
    workspaceId: string
    projectId: string
}

/** The Configuration content of the session's right panel: the shared agent pane over four tabs. */
export const ConfigurationContent = (props: ConfigurationContentProps) => {
    const t = useT(agentLayoutPanelCatalog, agentLayoutHeaderCatalog)
    const panel = useAgentPanel()
    // A commit made here pins the new revision to this session.
    const pinRevision = useSetAtom(selectedRevisionAtomFamily(props.sessionId))
    return (
        <AgentConfigHost
            agentId={props.agentId}
            revisionId={props.revisionId}
            projectId={props.projectId}
            // Read again each time the Agent tab opens, so a change in the Channels tab shows.
            readChannels={shownConfigTab(panel) === "agent"}
            // On a phone the back arrow names the Configuration screen; on the desktop, the tab.
            rootTitle={
                panel.phone
                    ? t("agentLayout.header.configuration")
                    : t(`agentLayout.panel.${panel.configTab}`)
            }
            // The content stays mounted, hidden, after the panel closes.
            shown={panel.content === "configuration"}
            onWorkflowRevisionCommitted={pinRevision}
        >
            {(section) => (
                <>
                    <OpenRequestedView />
                    <ConfigurationRoot
                        {...props}
                        phoneSection={section.shown}
                        onCloseSection={section.close}
                    />
                </>
            )}
        </AgentConfigHost>
    )
}

/** Opens the view that a chat card asked the panel for. */
const OpenRequestedView = () => {
    const {viewRequest, takeViewRequest} = useAgentPanel()
    const {open} = useViewStack()
    useEffect(() => {
        if (!viewRequest) return
        takeViewRequest?.()
        const {request, resolve} = viewRequest
        void open(request.view, request.params, request.target).then(resolve)
    }, [viewRequest, takeViewRequest, open])
    return null
}
