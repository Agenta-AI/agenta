import {useState} from "react"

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

const BODY_CLASS = "ag-pane-swap flex min-h-0 flex-1 flex-col"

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
    // The Agent tab stays mounted once seen, so it keeps its scroll.
    const [agentSeen, setAgentSeen] = useState(configTab === "agent")
    if (configTab === "agent" && !agentSeen) setAgentSeen(true)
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
                id={CONFIG_BODY_ID}
                role="tabpanel"
                aria-labelledby={paneTabId(CONFIG_BODY_ID, configTab)}
                className="flex min-h-0 flex-1 flex-col"
            >
                {agentSeen ? (
                    <div className={configTab === "agent" ? BODY_CLASS : "hidden"}>
                        <ConfigPane entityId={revisionId} />
                    </div>
                ) : null}
                {configTab === "agent" ? null : (
                    <div key={configTab} className={BODY_CLASS}>
                        <ConfigurationTabBody
                            tab={configTab}
                            agentId={agentId}
                            revisionId={revisionId}
                            workspaceId={workspaceId}
                            projectId={projectId}
                            onOpenChannels={() => {
                                selectTab("channels")
                                // The button that asked for it leaves with its tab.
                                document
                                    .getElementById(paneTabId(CONFIG_BODY_ID, "channels"))
                                    ?.focus()
                            }}
                        />
                    </div>
                )}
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
    onOpenChannels,
}: {tab: Exclude<ConfigTab, "agent">; onOpenChannels: () => void} & Pick<
    ConfigurationContentProps,
    "agentId" | "revisionId" | "workspaceId" | "projectId"
>) => {
    switch (tab) {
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
            return (
                <AccessTab
                    agentId={agentId}
                    workspaceId={workspaceId}
                    projectId={projectId}
                    onOpenChannels={onOpenChannels}
                />
            )
    }
}
