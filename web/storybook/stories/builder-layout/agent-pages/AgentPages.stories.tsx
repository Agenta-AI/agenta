import {AgentPrivacyPanel} from "@agenta/entity-ui/sharing"
import {AgentChannelsView, NOOP_ACTIONS} from "@agenta/settings-ui"
import type {Meta, StoryObj} from "@storybook/nextjs"

import {
    agentPagesAgentId,
    agentPagesAgentName,
    channelsSlackConnected,
    channelsSlackRevoked,
    owner,
    privateOwnedSharing,
} from "../../../fixtures/builderLayout/agent-pages"

/** The agent pages' own parts, in the page column width. */
const Frame = ({children}: {children: React.ReactNode}) => (
    <div data-testid="agent-page-story" className="w-[720px] bg-colorBgLayout p-6">
        {children}
    </div>
)

/**
 * The Channels tab of the agent pane on a desktop: 440 px wide, the tab body padded by 16 px
 * (`ChannelsTab`). The host gives API and Embed, so their rows follow the channels.
 */
const PaneFrame = ({children}: {children: React.ReactNode}) => (
    <div
        data-testid="agent-pane-story"
        className="ag-panel-raised flex w-[440px] flex-col border border-solid border-border p-4"
    >
        {children}
    </div>
)

/** What `useAgentPublishViews` hands the view: the API view and the embed views render function. */
const publishViews = {
    api: <div />,
    embed: () => <div />,
}

const meta: Meta = {
    title: "BuilderLayout/A06 A07 Agent pages",
    parameters: {layout: "fullscreen"},
}
export default meta

type Story = StoryObj

/** A07: Channels page with Slack connected. */
export const ChannelsConnected: Story = {
    render: () => (
        <Frame>
            <AgentChannelsView
                agentId={agentPagesAgentId}
                agentName={agentPagesAgentName}
                connections={channelsSlackConnected}
                actions={NOOP_ACTIONS}
            />
        </Frame>
    ),
}

/** A07: Slack lost its access: "Needs attention" and "Reconnect". */
export const ChannelsNeedsAttention: Story = {
    render: () => (
        <Frame>
            <AgentChannelsView
                agentId={agentPagesAgentId}
                agentName={agentPagesAgentName}
                connections={channelsSlackRevoked}
                actions={NOOP_ACTIONS}
            />
        </Frame>
    ),
}

/** A07 in the agent pane: Slack connected, with the API and Embed rows the host gives. */
export const ChannelsConnectedPane: Story = {
    render: () => (
        <PaneFrame>
            <AgentChannelsView
                agentId={agentPagesAgentId}
                agentName={agentPagesAgentName}
                connections={channelsSlackConnected}
                actions={NOOP_ACTIONS}
                api={publishViews.api}
                embed={publishViews.embed}
            />
        </PaneFrame>
    ),
}

/** A07 in the agent pane: Slack lost its access, with the API and Embed rows. */
export const ChannelsNeedsAttentionPane: Story = {
    render: () => (
        <PaneFrame>
            <AgentChannelsView
                agentId={agentPagesAgentId}
                agentName={agentPagesAgentName}
                connections={channelsSlackRevoked}
                actions={NOOP_ACTIONS}
                api={publishViews.api}
                embed={publishViews.embed}
            />
        </PaneFrame>
    ),
}

/** A06: the Access tab of a private agent, seen by its owner. */
export const AccessPrivateOwner: Story = {
    render: () => (
        <Frame>
            <AgentPrivacyPanel
                agentId="agent-1"
                agentName={agentPagesAgentName}
                projectName="Acme Agency"
                load={{kind: "ready", value: {state: privateOwnedSharing, disclosure: null}}}
                owner={owner}
                members={{
                    list: [],
                    search: "",
                    onSearch: () => undefined,
                    status: "ready",
                    onRetry: () => undefined,
                }}
                onSetVisibility={async () => "ok"}
                onTransfer={async () => "ok"}
                onTakeOwnership={async () => "ok"}
            />
        </Frame>
    ),
}
