import {lazyPaneContent} from "@agenta/ui/pane"

import {ConfigTabLoading} from "./ConfigTabLoading"

/** The Channels tab of the agent pane: the same view as the agent's Channels page. */
export const ChannelsTab = lazyPaneContent<{
    agentId: string
    workspaceId: string
    projectId: string
}>({
    // Loaded when the tab first opens: the channel views are not part of the session screen.
    load: () => import("../agent-pages/AgentChannels").then((m) => m.AgentChannels),
    Loading: () => <ConfigTabLoading tab="channels" />,
})
