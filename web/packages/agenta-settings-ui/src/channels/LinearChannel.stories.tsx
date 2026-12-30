import {useState} from "react"

import type {Meta, StoryObj} from "@storybook/nextjs"

import {AgentChannelsView} from "./AgentChannelsView"
import {ChannelsSettingsPage} from "./ChannelsSettingsPage"
import {CHANNEL_PLATFORMS, EMPTY_CONNECTIONS} from "./helpers"
import {
    AGENT_ID,
    AGENT_NAME,
    HOSTED_HANDLE,
    WORKSPACE_NAME,
    createChannelStoryActions,
    linearHere,
    linearNoMessage,
    linearRefused,
    linearSetup,
    slackHere,
    type ChannelStoryActionsOptions,
} from "./storyFixtures"
import type {ChannelConnection, ChannelsActions} from "./types"

/**
 * **Linear on an agent's Channels page.** The product does not show Linear yet, so these stories
 * add it to the list of platforms while they are open. Each story opens the real view from the
 * list, over fake actions.
 */
const meta = {
    title: "@agenta/settings-ui/Channels/Linear",
    parameters: {layout: "fullscreen"},
    // The list of platforms is shared, so the stories must not share one docs page with others.
    tags: ["!autodocs"],
    beforeEach: () => {
        CHANNEL_PLATFORMS.push("linear")
        return () => {
            CHANNEL_PLATFORMS.splice(CHANNEL_PLATFORMS.indexOf("linear"), 1)
        }
    },
} satisfies Meta

export default meta
type Story = StoryObj

const pending = () => new Promise<never>(() => undefined)

const LinearHost = ({
    linear = null,
    options,
    overrides,
}: {
    linear?: ChannelConnection | null
    options?: ChannelStoryActionsOptions
    overrides?: Partial<ChannelsActions>
}) => {
    const initial = {...EMPTY_CONNECTIONS, slack: slackHere, linear}
    const [connections, setConnections] = useState(initial)
    const [viewOpen, setViewOpen] = useState(false)
    const [actions] = useState(() => ({
        ...createChannelStoryActions({
            latencyMs: 50,
            setup: {linear: linearSetup()},
            ...options,
            connections: initial,
            onChange: setConnections,
        }).actions,
        ...overrides,
    }))
    return (
        <div className={viewOpen ? "max-w-[640px]" : "max-w-[772px]"}>
            {viewOpen ? null : (
                <div className="mb-6 flex flex-col gap-1">
                    <h1 className="m-0 text-heading text-foreground">Channels</h1>
                    <span className="text-body text-muted-foreground">
                        Let people chat with {AGENT_NAME} in the apps they use.
                    </span>
                </div>
            )}
            <AgentChannelsView
                page
                agentId={AGENT_ID}
                agentName={AGENT_NAME}
                workspaceName={WORKSPACE_NAME}
                hostedHandle={HOSTED_HANDLE}
                connections={connections}
                actions={actions}
                api={<div />}
                embed={() => <div />}
                onOpenViewChange={setViewOpen}
            />
        </div>
    )
}

/** Waits for an element that a click or a load brings in. A phone sheet renders on the body. */
const find = async <T extends HTMLElement>(testId: string): Promise<T> => {
    for (let tries = 0; tries < 200; tries++) {
        const element = document.querySelector<T>(`[data-testid="${testId}"]`)
        if (element && !(element as unknown as HTMLButtonElement).disabled) return element
        await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(`${testId} did not appear`)
}
const click = async (testId: string) => (await find(testId)).click()

const type = async (testId: string, value: string) => {
    const input = await find<HTMLInputElement>(testId)
    // React reads a value only through the native setter.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value)
    input.dispatchEvent(new Event("input", {bubbles: true}))
}

const openLinear = async () => {
    // A phone row holds its own button; a desktop row is the button.
    const row = await find("agent-channels-linear")
    ;(row.querySelector("button") ?? row).click()
}
const fillAndConnect = async () => {
    await openLinear()
    await type("channels-field-client_id", "7f3a91c04be24d6c9a15")
    await type("channels-field-client_secret", "example-client-se")
    await type("channels-field-signing_secret", "example-signing-s")
    await click("channels-connect-custom")
}

export const ListNotConnected: Story = {render: () => <LinearHost />}

export const ListConnected: Story = {render: () => <LinearHost linear={linearHere} />}

export const ListRefused: Story = {render: () => <LinearHost linear={linearRefused} />}

/** Settings > Channels: the platforms of the whole project. */
export const SettingsList: Story = {
    render: () => (
        <div className="max-w-[772px]">
            <ChannelsSettingsPage
                agents={[{id: AGENT_ID, name: AGENT_NAME}]}
                agentId={AGENT_ID}
                onAgentChange={() => undefined}
                connections={{...EMPTY_CONNECTIONS, allConnections: [linearHere]}}
                onRetry={async () => undefined}
                renderPanel={() => null}
            />
        </div>
    ),
}

export const Setup: Story = {render: () => <LinearHost />, play: openLinear}

/** Linear refuses a name with "linear" in it, so the form holds another one. */
export const SetupChangedName: Story = {
    render: () => (
        <LinearHost options={{setup: {linear: linearSetup({appName: "Agenta agent"})}}} />
    ),
    play: openLinear,
}

export const SetupLoading: Story = {
    render: () => <LinearHost overrides={{loadSetup: pending}} />,
    play: openLinear,
}

export const SetupLoadFailed: Story = {
    render: () => (
        <LinearHost
            overrides={{
                loadSetup: async () => {
                    throw new Error("Could not load the Linear setup.")
                },
            }}
        />
    ),
    play: openLinear,
}

export const SetupChecking: Story = {
    render: () => <LinearHost overrides={{connectCustom: pending}} />,
    play: fillAndConnect,
}

export const SetupRefusedValues: Story = {
    render: () => (
        <LinearHost
            options={{
                connectCustomError:
                    "Linear rejected this client ID or client secret. Copy both again from the app's page in Linear.",
            }}
        />
    ),
    play: fillAndConnect,
}

/** The webhook address is not public, so there are no steps and no fields. */
export const SetupUnreachable: Story = {
    render: () => (
        <LinearHost options={{setup: {linear: linearSetup({address: "http://localhost"})}}} />
    ),
    play: openLinear,
}

export const ConnectedNoMessage: Story = {
    render: () => <LinearHost linear={linearNoMessage} />,
    play: openLinear,
}

export const Connected: Story = {
    render: () => <LinearHost linear={linearHere} />,
    play: openLinear,
}

export const CredentialsRefused: Story = {
    render: () => <LinearHost linear={linearRefused} />,
    play: openLinear,
}

export const CredentialsRefusedUpdate: Story = {
    render: () => <LinearHost linear={linearRefused} />,
    play: async () => {
        await openLinear()
        await click("channels-update-token")
    },
}

export const UpdateForm: Story = {
    render: () => <LinearHost linear={linearHere} />,
    play: async () => {
        await openLinear()
        await click("channels-update-token")
    },
}

export const DisconnectQuestion: Story = {
    render: () => <LinearHost linear={linearHere} />,
    play: async () => {
        await openLinear()
        await click("channels-disconnect")
    },
}
