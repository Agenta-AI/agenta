import {useT} from "@agenta/i18n"
import agentLayoutPanelCatalog from "@agenta/i18n/catalogs/agentLayout.panel"
import {PaneInnerView} from "@agenta/ui/pane"
import {cn} from "@agenta/ui/styles"
import dynamic from "next/dynamic"

// Loaded when the tab first opens: the channel views are not part of the session screen.
const AgentChannels = dynamic(() =>
    import("../agent-pages/AgentChannels").then((m) => m.AgentChannels),
)

/** The Channels tab of the agent pane: the same view as the agent's Channels page. */
export const ChannelsTab = ({
    agentId,
    workspaceId,
    projectId,
    className,
}: {
    agentId: string
    workspaceId: string
    projectId: string
    className?: string
}) => {
    const t = useT(agentLayoutPanelCatalog)
    return (
        // A flex column, so an open view fills it and its footer sits at the bottom.
        <div className={cn("flex h-full min-h-0 flex-col overflow-y-auto p-4", className)}>
            <AgentChannels
                agentId={agentId}
                workspaceId={workspaceId}
                projectId={projectId}
                renderOpenView={(view) => (
                    <PaneInnerView
                        crumbs={[
                            {
                                key: "channels",
                                title: {kind: "text", text: t("agentLayout.panel.channels")},
                                onSelect: view.onClose,
                            },
                            {key: "view", title: {kind: "text", text: view.title}},
                        ]}
                        onBack={view.onBack ?? view.onClose}
                    >
                        {view.children}
                    </PaneInnerView>
                )}
            />
        </div>
    )
}
