import type {Meta, StoryObj} from "@storybook/nextjs"

import {AgentPaneHost} from "../channels/storyFixtures"

import {AgentEmbedPanel} from "./AgentEmbedPanel"
import type {EmbedClient} from "./embedApi"

const AGENT = "019d952f-0000-0000-0000-000000000010"

const fakeClient = (embeds: Record<string, unknown>[], fail = false): EmbedClient => ({
    queryChannelConnections: async () => {
        if (fail) throw new Error("Could not load the embeds.")
        return {connections: embeds}
    },
    queryChannelAgents: async () => ({
        agents: [
            {id: "ca-1", flags: {is_default: true}, data: {references: {application: {id: AGENT}}}},
        ],
    }),
    createChannelAgent: async () => ({}),
    editChannelAgent: async () => ({}),
    createChannelConnection: async () => ({connection: {id: "new"}}),
    editChannelConnection: async () => ({}),
    archiveChannelConnection: async () => ({}),
    fetchChannelConnectionSetup: async () => ({
        setup: {
            document: {
                content:
                    '<iframe\n  id="agenta-chat"\n  src="https://cloud.agenta.ai/m/embed/pub-1"\n></iframe>',
            },
        },
    }),
})

const EMBED = {
    id: "e1",
    channel: "embed",
    name: "Support widget",
    data: {
        connection_locator: {embed: "pub-1"},
        allowed_origins: "https://tool.example.com",
        appearance: {
            greeting: "Hi, how can I help?",
            starters: ["Track my order"],
            theme: "system",
        },
    },
}

/** **Publish > Embed.** The agent's embeds and "Create embed", or one embed's settings. */
const meta = {
    title: "@agenta/settings-ui/Publish/AgentEmbedPanel",
    component: AgentEmbedPanel,
    parameters: {layout: "padded"},
    // The agent pane's Channels tab opens Embed in place: "Channels › Embed" over the list, and an
    // embed's settings under the back link "Embed".
    decorators: [
        (Story, {args}) =>
            args.connectionId ? (
                <AgentPaneHost back="Embed">
                    <Story />
                </AgentPaneHost>
            ) : (
                <AgentPaneHost back="Channels" current="Embed">
                    <Story />
                </AgentPaneHost>
            ),
    ],
    args: {
        client: fakeClient([EMBED]),
        projectId: "019d952f-0000-0000-0000-000000000000",
        agentId: AGENT,
        agentName: "Support agent",
        connectionId: null,
        onOpen: () => undefined,
        onBack: () => undefined,
        widgetUrl: () => "about:blank",
    },
} satisfies Meta<typeof AgentEmbedPanel>

export default meta
type Story = StoryObj<typeof meta>

export const List: Story = {}

export const Empty: Story = {args: {client: fakeClient([])}}

export const LoadError: Story = {args: {client: fakeClient([], true)}}

export const Settings: Story = {args: {connectionId: "e1"}}

/** An embed with no domain list: any site may embed it, so the toggle is off. */
export const SettingsAnySite: Story = {
    args: {
        connectionId: "e1",
        client: fakeClient([{...EMBED, data: {...EMBED.data, allowed_origins: ""}}]),
    },
}
