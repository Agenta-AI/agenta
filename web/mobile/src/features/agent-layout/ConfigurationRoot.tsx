import type {PhoneSection} from "@agenta/entity-ui/drill-in"
import {PaneRoot, paneTabId} from "@agenta/ui/pane"

import {ConfigPane} from "../chat/ConfigPane"

import {AccessTab} from "./AccessTab"
import {useAgentPanel} from "./agentPanelContext"
import type {ConfigTab} from "./agentPanelState"
import {AutomationsTab} from "./AutomationsTab"
import {ChannelsTab} from "./ChannelsTab"
import type {ConfigurationContentProps} from "./ConfigurationContent"
import {CONFIG_BODY_ID, ConfigurationHeader} from "./ConfigurationHeader"
import {shownConfigTab} from "./shownConfigTab"

/**
 * The root of the Configuration content: its segments and the open one's body. On a phone it is a
 * full screen, and a section of the Agent tab opens as a screen of its own.
 */
export const ConfigurationRoot = ({
    agentId,
    revisionId,
    workspaceId,
    projectId,
    phoneSection,
    onCloseSection,
}: ConfigurationContentProps & {
    /** On a phone, the section shown as its own screen. */
    phoneSection: PhoneSection | null
    onCloseSection: () => void
}) => {
    const panel = useAgentPanel()
    const configTab = shownConfigTab(panel)
    const selectTab = (tab: ConfigTab) => {
        onCloseSection()
        panel.setConfigTab(tab)
    }
    return (
        <PaneRoot
            segments={
                <ConfigurationHeader
                    configTab={configTab}
                    onSelectTab={selectTab}
                    phoneSection={phoneSection}
                    onCloseSection={onCloseSection}
                />
            }
        >
            <div
                key={configTab}
                id={CONFIG_BODY_ID}
                role="tabpanel"
                aria-labelledby={paneTabId(CONFIG_BODY_ID, configTab)}
                className="ag-pane-swap flex min-h-0 flex-1 flex-col"
            >
                <ConfigurationTabBody
                    tab={configTab}
                    agentId={agentId}
                    revisionId={revisionId}
                    workspaceId={workspaceId}
                    projectId={projectId}
                />
            </div>
        </PaneRoot>
    )
}

const ConfigurationTabBody = ({
    tab,
    agentId,
    revisionId,
    workspaceId,
    projectId,
}: {tab: ConfigTab} & Pick<
    ConfigurationContentProps,
    "agentId" | "revisionId" | "workspaceId" | "projectId"
>) => {
    switch (tab) {
        case "agent":
            return <ConfigPane entityId={revisionId} />
        case "automations":
            return (
                <AutomationsTab
                    revisionId={revisionId}
                    workspaceId={workspaceId}
                    projectId={projectId}
                />
            )
        case "channels":
            return <ChannelsTab agentId={agentId} workspaceId={workspaceId} projectId={projectId} />
        case "access":
            return <AccessTab agentId={agentId} workspaceId={workspaceId} projectId={projectId} />
    }
}
