import {useAgentPanel} from "../../agent-layout/agentPanelContext"
import {ConfigTabLoading} from "../../agent-layout/ConfigTabLoading"
import {ConfigurationHeader} from "../../agent-layout/ConfigurationHeader"
import {shownConfigTab} from "../../agent-layout/shownConfigTab"

/**
 * The Configuration content while its chunk loads: its real header (the tab row, or the phone's
 * back arrow over the tabs), then the open tab's rows, as loaded.
 */
export const ConfigPaneLoading = () => {
    const panel = useAgentPanel()
    const configTab = shownConfigTab(panel)
    return (
        <div className="flex h-full min-h-0 w-full flex-col">
            <ConfigurationHeader configTab={configTab} onSelectTab={panel.setConfigTab} />
            <ConfigTabLoading tab={configTab} />
        </div>
    )
}
