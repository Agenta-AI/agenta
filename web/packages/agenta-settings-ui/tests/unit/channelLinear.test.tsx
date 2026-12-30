// @vitest-environment jsdom
import {useEffect, useMemo, useState} from "react"

import {cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {buildAgentChannelsActions, type ChannelsClientLike} from "../../src/channels/actions"
import {AgentChannelsView} from "../../src/channels/AgentChannelsView"
import {ChannelsSettingsPage} from "../../src/channels/ChannelsSettingsPage"
import {CHANNEL_PLATFORMS, EMPTY_CONNECTIONS} from "../../src/channels/helpers"
import type {ChannelConnections} from "../../src/channels/types"

const SCOPE = {queryParams: {project_id: "project-1"}}
const LINK = "https://linear.app/settings/api/applications/new?manifest=example"

const setupOf = ({
    appName = "Support agent",
    url = "https://agenta.example.com/api/channels/linear/events/",
    link = LINK as string | null,
} = {}) => ({
    setup: {
        fields: [
            {name: "client_id", label: "Client ID", required: true},
            {name: "client_secret", label: "Client secret", secret: true, required: true},
            {name: "signing_secret", label: "Webhook signing secret", secret: true, required: true},
        ],
        document: {
            format: "json",
            content: JSON.stringify({oauth: {client_name: appName}, webhook: {url}}),
            link,
        },
    },
})

const LINEAR_ROW = {
    id: "linear-1",
    channel: "linear",
    created_at: "2026-12-27T10:00:00.000Z",
    flags: {is_active: true} as Record<string, unknown>,
    data: {
        client_id: "client-1",
        application_name: "Support agent",
        linear_organization_name: "Acme",
        linear_url_key: "acme",
    },
}

/** The channels API over one list of connections. */
const fakeClient = (
    rows: (typeof LINEAR_ROW)[] = [],
    spaces: object[] = [],
    people: string[] = [],
) => {
    const connections = [...rows]
    const client = {
        queryChannelConnections: vi.fn(async () => ({connections})),
        queryChannelAgents: vi.fn(async () => ({
            agents: [
                {
                    id: "binding-1",
                    flags: {is_default: true},
                    data: {
                        references: {application: {id: "app-1"}},
                        audience: {senders: people},
                    },
                },
            ],
        })),
        queryChannelSpaces: vi.fn(async () => ({spaces})),
        queryChannelGrants: vi.fn(async () => ({grants: []})),
        fetchChannelSetup: vi.fn(async (): Promise<unknown> => setupOf()),
        createChannelConnection: vi.fn(async () => {
            connections.push(LINEAR_ROW)
            return {connection: LINEAR_ROW}
        }),
        editChannelConnection: vi.fn(
            async ({connection}: {connection: {flags?: Record<string, unknown>}}) => {
                if (connection.flags) connections[0] = {...connections[0], flags: connection.flags}
                return {}
            },
        ),
        archiveChannelConnection: vi.fn(async () => ({})),
        queryChannelPeople: vi.fn(async () => ({
            people: [
                {id: "u-1", name: "Sam Example", email: "sam@example.com", source: "directory"},
            ],
            directory: {state: "ready"},
        })),
    }
    return client
}
type FakeClient = ReturnType<typeof fakeClient>

const actionsOf = (client: FakeClient, agentName: string) =>
    buildAgentChannelsActions({
        client: client as unknown as ChannelsClientLike,
        projectId: () => "project-1",
        appId: "app-1",
        resolveAgentName: () => agentName,
        hostedSlackInstallUrl: () => null,
    })

const Host = ({
    client,
    agentName,
    agentDescription,
}: {
    client: FakeClient
    agentName: string
    agentDescription: string
}) => {
    const [connections, setConnections] = useState<ChannelConnections>(EMPTY_CONNECTIONS)
    const actions = useMemo(() => {
        const built = actionsOf(client, agentName)
        const reload = async () => {
            const next = await built.reload()
            setConnections(next)
            return next
        }
        return {...built, reload}
    }, [client, agentName])
    useEffect(() => void actions.reload(), [actions])
    return (
        <AgentChannelsView
            page
            agentId="app-1"
            agentName={agentName}
            agentDescription={agentDescription}
            connections={connections}
            actions={actions}
        />
    )
}

const show = (client: FakeClient, agentName = "Support agent") =>
    render(<Host client={client} agentName={agentName} agentDescription="Answers questions" />)

const openSetup = async (client: FakeClient, agentName?: string) => {
    show(client, agentName)
    fireEvent.click(await screen.findByText("Mention it or delegate issues to it"))
}
const openConnection = async (client: FakeClient) => {
    show(client)
    fireEvent.click(await screen.findByText("Support agent · Acme"))
    await screen.findByText("Delegated issues")
}
const type = (label: RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(label), {target: {value}})
const press = (name: string) => fireEvent.click(screen.getByRole("button", {name}))
const isDisabled = (name: string) =>
    (screen.getByRole("button", {name}) as HTMLButtonElement).disabled

const PRIVATE_SPACE = {id: "space-1", kind: "private"}

beforeEach(() => {
    CHANNEL_PLATFORMS.push("linear")
})
afterEach(() => {
    cleanup()
    CHANNEL_PLATFORMS.splice(5)
})

describe("Linear before the product shows it", () => {
    it("offers no Linear row on the agent page", async () => {
        CHANNEL_PLATFORMS.splice(5)
        show(fakeClient())
        await screen.findByText("Microsoft Teams")
        expect(screen.queryByText("Linear")).toBeNull()
    })

    it("leaves a stored connection out of Settings > Channels", async () => {
        CHANNEL_PLATFORMS.splice(5)
        const connections = await actionsOf(fakeClient([LINEAR_ROW]), "Support agent").reload()
        render(
            <ChannelsSettingsPage
                agents={[{id: "app-1", name: "Support agent"}]}
                agentId="app-1"
                onAgentChange={() => undefined}
                connections={connections}
                onRetry={async () => undefined}
                renderPanel={() => null}
            />,
        )
        expect(screen.getByText("Microsoft Teams")).toBeTruthy()
        expect(screen.queryByText("Linear")).toBeNull()
        expect(screen.queryByText("Support agent · Acme")).toBeNull()
    })
})

describe("Linear setup", () => {
    it("fills the form with the agent and connects with the values, secrets apart", async () => {
        const client = fakeClient()
        await openSetup(client)
        const form = await screen.findByRole("link", {name: "Open the form in Linear"})
        expect(form.getAttribute("href")).toBe(LINK)
        expect(client.fetchChannelSetup).toHaveBeenCalledWith(
            {channel: "linear", name: "Support agent", description: "Answers questions"},
            SCOPE,
        )

        type(/^Client ID/, "client-1")
        type(/^Client secret/, "secret-1")
        expect(isDisabled("Connect Linear")).toBe(true)
        type(/^Webhook signing secret/, "signing-1")
        press("Connect Linear")
        expect(isDisabled("Checking with Linear…")).toBe(true)

        expect(await screen.findByText(/^Connected, no message yet/)).toBeTruthy()
        expect(client.createChannelConnection).toHaveBeenCalledWith(
            {
                connection: {
                    channel: "linear",
                    data: {client_id: "client-1"},
                    credentials: {client_secret: "secret-1", signing_secret: "signing-1"},
                },
            },
            SCOPE,
        )
    })

    it.each([
        ["Support agent", "Support agent", false],
        ["Support   agent", "Support agent", false],
        ["Linear helper", "helper", true],
    ])("says when the app cannot have the agent's name (%s)", async (agent, appName, changed) => {
        const client = fakeClient()
        client.fetchChannelSetup.mockResolvedValue(setupOf({appName}))
        await openSetup(client, agent)
        await screen.findByRole("link", {name: "Open the form in Linear"})
        expect(screen.queryByText(/^Linear does not accept the name/) !== null).toBe(changed)
    })

    it("shows only the reason when Linear cannot reach the address", async () => {
        const client = fakeClient()
        client.fetchChannelSetup.mockResolvedValue(
            setupOf({url: "http://localhost:8280/api/channels/linear/events/", link: null}),
        )
        await openSetup(client)
        expect(await screen.findByText("Linear cannot reach this Agenta")).toBeTruthy()
        expect(screen.getByText(/This one is http:\/\/localhost:8280\. Ask/)).toBeTruthy()
        expect(screen.queryByText("Create the app in Linear")).toBeNull()
        expect(screen.queryByLabelText(/^Client ID/)).toBeNull()
        expect(screen.queryByRole("button", {name: "Connect Linear"})).toBeNull()
    })

    it("loads again after a failed load", async () => {
        const client = fakeClient()
        client.fetchChannelSetup.mockRejectedValueOnce({statusCode: 500})
        await openSetup(client)
        expect(await screen.findByText("Could not load the Linear setup.")).toBeTruthy()
        press("Try again")
        expect(await screen.findByLabelText(/^Client ID/)).toBeTruthy()
        expect(screen.queryByText("Could not load the Linear setup.")).toBeNull()
    })

    it("keeps the values when Linear refuses them", async () => {
        const client = fakeClient()
        client.createChannelConnection.mockRejectedValue({
            statusCode: 422,
            body: {detail: "Linear rejected this client ID or client secret."},
        })
        await openSetup(client)
        await screen.findByLabelText(/^Client ID/)
        type(/^Client ID/, "client-1")
        type(/^Client secret/, "wrong")
        type(/^Webhook signing secret/, "signing-1")
        press("Connect Linear")
        expect(
            await screen.findByText("Linear rejected this client ID or client secret."),
        ).toBeTruthy()
        expect((screen.getByLabelText(/^Client ID/) as HTMLInputElement).value).toBe("client-1")
        expect(isDisabled("Connect Linear")).toBe(false)
    })
})

describe("A Linear connection", () => {
    it("has no place rules and no switches, and opens its workspace", async () => {
        const client = fakeClient([LINEAR_ROW], [PRIVATE_SPACE])
        await openConnection(client)
        expect(screen.getByText("Live")).toBeTruthy()
        expect(screen.queryByText("Try it in Linear")).toBeNull()
        expect(screen.queryByRole("switch")).toBeNull()
        expect(screen.queryByText("Direct messages")).toBeNull()
        expect(screen.queryByText("Advanced")).toBeNull()
        expect(screen.getByRole("link", {name: "Open in Linear"}).getAttribute("href")).toBe(
            "https://linear.app/acme",
        )
        expect(screen.getByRole("link", {name: "Change in Linear"}).getAttribute("href")).toBe(
            "https://linear.app/settings/api",
        )
    })

    it("saves the signing secret alone, then asks for a new try", async () => {
        const client = fakeClient([LINEAR_ROW], [PRIVATE_SPACE])
        await openConnection(client)
        press("Update")
        await screen.findByLabelText(/^Webhook signing secret/)
        expect(screen.getByText("client-1")).toBeTruthy()
        expect(isDisabled("Save")).toBe(true)
        type(/^Webhook signing secret/, "signing-2")
        press("Save")
        expect(await screen.findByText("Try it in Linear")).toBeTruthy()
        expect(client.editChannelConnection).toHaveBeenCalledWith(
            {
                connection_id: "linear-1",
                connection: {id: "linear-1", credentials: {signing_secret: "signing-2"}},
            },
            SCOPE,
        )
    })

    it("needs the client secret after a refusal, and turns on again with it", async () => {
        const client = fakeClient([{...LINEAR_ROW, flags: {is_active: false}}], [PRIVATE_SPACE])
        await openConnection(client)
        expect(screen.getByText("Linear refused the app's credentials")).toBeTruthy()
        press("Update credentials")
        await screen.findByLabelText(/^Webhook signing secret/)
        type(/^Webhook signing secret/, "signing-2")
        expect(isDisabled("Save")).toBe(true)
        type(/^Client secret/, "secret-2")
        press("Save")
        expect(await screen.findByText("Live")).toBeTruthy()
        expect(screen.getByText("Try it in Linear")).toBeTruthy()
        expect(client.editChannelConnection).toHaveBeenCalledWith(
            {
                connection_id: "linear-1",
                connection: {
                    id: "linear-1",
                    credentials: {client_secret: "secret-2", signing_secret: "signing-2"},
                    flags: {is_active: true},
                },
            },
            SCOPE,
        )
    })

    it("starts the setup of another app from a refused one", async () => {
        await openConnection(fakeClient([{...LINEAR_ROW, flags: {is_active: false}}]))
        press("Connect a new app")
        expect(await screen.findByText("Add a Linear workspace")).toBeTruthy()
        expect(await screen.findByLabelText(/^Client ID/)).toBeTruthy()
    })

    it("names the app and the workspace before it disconnects", async () => {
        const client = fakeClient([LINEAR_ROW], [PRIVATE_SPACE])
        await openConnection(client)
        press("Disconnect")
        expect(screen.getByText(/^Disconnect Support agent in Acme\?/)).toBeTruthy()
        expect(client.archiveChannelConnection).not.toHaveBeenCalled()
        press("Disconnect")
        await waitFor(() =>
            expect(client.archiveChannelConnection).toHaveBeenCalledWith(
                {connection_id: "linear-1"},
                SCOPE,
            ),
        )
    })

    it("speaks of an app when the connection answers as another agent", async () => {
        const client = fakeClient([LINEAR_ROW], [PRIVATE_SPACE])
        const {agents} = await client.queryChannelAgents()
        agents[0].data.references.application.id = "app-2"
        client.queryChannelAgents.mockResolvedValue({agents})
        show(client)
        fireEvent.click(await screen.findByText("Linear"))
        expect(await screen.findByText("Use your own app")).toBeTruthy()
        expect(screen.getByText(/gets a Linear app of its own\./)).toBeTruthy()
        expect(screen.queryByText(/\bbot\b/)).toBeNull()
    })

    it("finds people in the workspace list, with no lookup by email", async () => {
        const client = fakeClient([LINEAR_ROW], [PRIVATE_SPACE], ["u-9"])
        await openConnection(client)
        const search = await screen.findByPlaceholderText("Name or email in Linear")
        fireEvent.change(search, {target: {value: "sam@example.com"}})
        expect(await screen.findByText("Sam Example")).toBeTruthy()
        await waitFor(() =>
            expect(client.queryChannelPeople).toHaveBeenLastCalledWith(
                {connection_id: "linear-1", people: {text: "sam@example.com", ids: ["u-9"]}},
                SCOPE,
            ),
        )
        expect(screen.queryByText("By email")).toBeNull()
        expect(screen.queryByText(/Slack/)).toBeNull()
    })
})
