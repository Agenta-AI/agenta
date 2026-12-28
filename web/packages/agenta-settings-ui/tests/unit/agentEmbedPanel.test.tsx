// @vitest-environment jsdom
import {act, type ReactNode} from "react"

import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {cleanup, screen, within} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {useChannelPanel} from "../../src/channels/useChannelPanel"
import {AgentEmbedPanel, type AgentEmbedPanelProps} from "../../src/publish/AgentEmbedPanel"
import {
    createEmbed,
    listAgentEmbeds,
    mapEmbedRow,
    appearanceSummary,
    domainsSummary,
    originsError,
    parseOrigins,
    saveEmbed,
    type EmbedClient,
    embedAssistantPrompt,
} from "../../src/publish/embedApi"

import {
    click,
    fill,
    press,
    renderHost,
    renderPanel,
    renderView,
    rowsOf,
} from "./channelPanelHarness"

// Each call is sent once: a write must not run again, and a read has its query's retry.
const SCOPE = {queryParams: {project_id: "proj-1"}, maxRetries: 0}

const embedRow = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    channel: "embed",
    name: `Widget ${id}`,
    data: {
        connection_locator: {embed: `pub-${id}`},
        allowed_origins: "https://a.example\nhttps://b.example",
        appearance: {greeting: "Hi", starters: ["One"], theme: "dark", accent: "#123456"},
    },
    ...extra,
})

const agentFor = (appId: string) => ({
    id: `ca-${appId}`,
    flags: {is_default: true},
    data: {references: {application: {id: appId}}},
})

const makeClient = (overrides: Partial<Record<keyof EmbedClient, unknown>> = {}) => {
    const client = {
        queryChannelConnections: vi.fn(async () => ({
            connections: [
                embedRow("e1"),
                embedRow("e2"),
                embedRow("gone", {deleted_at: "2026-01-01"}),
                {id: "s1", channel: "slack", data: {}},
            ],
        })),
        queryChannelAgents: vi.fn(async ({agent}: {agent: {connection_id: string}}) => ({
            agents: [agentFor(agent.connection_id === "e2" ? "other-agent" : "agent-1")],
        })),
        createChannelAgent: vi.fn(async () => ({})),
        editChannelAgent: vi.fn(async () => ({})),
        createChannelConnection: vi.fn(async () => ({connection: {id: "new-1"}})),
        editChannelConnection: vi.fn(async () => ({})),
        archiveChannelConnection: vi.fn(async () => ({})),
        fetchChannelConnectionSetup: vi.fn(async () => ({
            setup: {document: {content: '<iframe src="https://web/m/embed/pub-e1"></iframe>'}},
        })),
        ...overrides,
    }
    return client as typeof client & EmbedClient
}

describe("embedApi", () => {
    it("lists only live embeds that answer as the agent", async () => {
        const client = makeClient()
        const embeds = await listAgentEmbeds(client, SCOPE, "agent-1")
        expect(embeds.map((embed) => embed.id)).toEqual(["e1"])
        expect(client.queryChannelConnections).toHaveBeenCalledWith(
            {connection: {channel: "embed"}},
            SCOPE,
        )
        expect(embeds[0]).toMatchObject({
            embedId: "pub-e1",
            name: "Widget e1",
            restricted: true,
            origins: "https://a.example\nhttps://b.example",
            appearance: {greeting: "Hi", starters: ["One"], theme: "dark", accent: "#123456"},
        })
    })

    it("reads origins stored as a list and defaults the theme", () => {
        const embed = mapEmbedRow({
            id: "x",
            data: {connection_locator: {embed: "p"}, allowed_origins: ["https://a", "https://b"]},
        })
        expect(embed?.origins).toBe("https://a\nhttps://b")
        expect(embed?.appearance.theme).toBe("system")
    })

    it("reads an embed with no origins as open to any site", () => {
        for (const allowed_origins of [undefined, "", "  ", []]) {
            const embed = mapEmbedRow({
                id: "x",
                data: {connection_locator: {embed: "p"}, allowed_origins},
            })
            expect(embed?.restricted).toBe(false)
        }
        const blankList = mapEmbedRow({
            id: "x",
            data: {connection_locator: {embed: "p"}, allowed_origins: [""]},
        })
        expect(blankList?.restricted).toBe(true)
    })

    it("checks origins like the API does", () => {
        expect(parseOrigins("").error).toBe("Add at least one domain, or turn off the limit.")
        expect(parseOrigins("https://a.example/path").error).toContain("is not a domain")
        expect(parseOrigins("https://a.*.example").error).toContain("is not a domain")
        expect(
            parseOrigins(" https://a.example\nhttp://localhost:5173 https://*.b.example "),
        ).toEqual({
            origins: ["https://a.example", "http://localhost:5173", "https://*.b.example"],
            error: null,
        })
    })

    it("checks the domains only when the embed is restricted", () => {
        expect(originsError({restricted: false, origins: "not a domain"})).toBe(null)
        expect(originsError({restricted: true, origins: ""})).toBe(
            "Add at least one domain, or turn off the limit.",
        )
    })

    it("summarizes the domains and the appearance for closed sections", () => {
        expect(domainsSummary({restricted: false, origins: "https://a.example"})).toBe(
            "Any website",
        )
        expect(domainsSummary({restricted: true, origins: "https://a\nhttps://b"})).toBe(
            "2 domains",
        )
        expect(domainsSummary({restricted: true, origins: "https://a"})).toBe("1 domain")
        const appearance = {avatarUrl: "", greeting: "", accent: "", theme: "system" as const}
        expect(appearanceSummary({...appearance, starters: ["A", " ", "B", ""]})).toBe(
            "System theme, 2 starter prompts",
        )
        expect(appearanceSummary({...appearance, theme: "dark", starters: ["A"]})).toBe(
            "Dark theme, 1 starter prompt",
        )
        expect(appearanceSummary({...appearance, starters: []})).toBe(
            "System theme, no starter prompts",
        )
    })

    it("creates an embed open to any site and points it at the agent", async () => {
        const client = makeClient({queryChannelAgents: vi.fn(async () => ({agents: []}))})
        const id = await createEmbed(client, SCOPE, "agent-1", " Help ")
        expect(id).toBe("new-1")
        expect(client.createChannelConnection).toHaveBeenCalledWith(
            {connection: {channel: "embed", name: "Help", data: {allowed_origins: ""}}},
            SCOPE,
        )
        expect(client.createChannelAgent).toHaveBeenCalledWith(
            expect.objectContaining({
                agent: expect.objectContaining({
                    connection_id: "new-1",
                    data: {references: {application: {id: "agent-1"}}},
                }),
            }),
            SCOPE,
        )
    })

    it("archives the new embed when the agent cannot be bound", async () => {
        const client = makeClient({
            queryChannelAgents: vi.fn(async () => ({agents: []})),
            createChannelAgent: vi.fn(async () => {
                throw new Error("nope")
            }),
        })
        await expect(createEmbed(client, SCOPE, "agent-1", "")).rejects.toThrow("nope")
        expect(client.archiveChannelConnection).toHaveBeenCalledWith(
            {connection_id: "new-1"},
            SCOPE,
        )
    })

    it("saves the appearance without empty starters", async () => {
        const client = makeClient()
        await saveEmbed(client, SCOPE, {
            id: "e1",
            name: "Help",
            restricted: true,
            origins: "https://a.example",
            appearance: {
                avatarUrl: "",
                greeting: " Hello ",
                starters: ["A", " ", "B", ""],
                theme: "light",
                accent: "#fff",
            },
        })
        expect(client.editChannelConnection).toHaveBeenCalledWith(
            {
                connection_id: "e1",
                connection: {
                    id: "e1",
                    name: "Help",
                    data: {
                        allowed_origins: "https://a.example",
                        appearance: {
                            avatar_url: null,
                            greeting: "Hello",
                            starters: ["A", "B"],
                            theme: "light",
                            accent: "#fff",
                        },
                    },
                },
            },
            SCOPE,
        )
    })
})

describe("AgentEmbedPanel", () => {
    afterEach(cleanup)

    const tick = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    const withQueries = (element: ReactNode) => (
        <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
            {element}
        </QueryClientProvider>
    )
    const panel = (client: EmbedClient, props: Partial<AgentEmbedPanelProps> = {}) => (
        <AgentEmbedPanel
            client={client}
            projectId="proj-1"
            agentId="agent-1"
            agentName="Helper"
            connectionId={null}
            onOpen={vi.fn()}
            onBack={vi.fn()}
            widgetUrl={(embedId) => `https://web/m/embed/${embedId}`}
            {...props}
        />
    )
    /** Lets the list, then the snippet, settle. */
    const settleQueries = async () => {
        for (let i = 0; i < 3; i++) await tick()
    }
    const render = async (client: EmbedClient, props: Partial<AgentEmbedPanelProps> = {}) => {
        await renderView(withQueries(panel(client, props)))
        await settleQueries()
    }
    const input = (id: string) => screen.getByTestId<HTMLInputElement>(`agent-embed-${id}`)
    const openSection = (name: string) => click(input(`${name}-section-toggle`))
    const save = async () => {
        await click(input("save"))
        await tick()
    }
    const savedData = (client: ReturnType<typeof makeClient>) =>
        (client.editChannelConnection.mock.calls as unknown[][])[0]?.[0]

    it("keeps the error up, with its button off, while the retry reads", async () => {
        const client = makeClient({
            queryChannelConnections: vi
                .fn()
                .mockRejectedValueOnce({statusCode: 500})
                .mockImplementation(() => new Promise(() => undefined)),
        })
        await render(client)
        const retry = () => screen.getByRole<HTMLButtonElement>("button", {name: /Retry|Try again/})
        await click(retry())
        await tick()
        expect(client.queryChannelConnections).toHaveBeenCalledTimes(2)
        expect(retry().disabled || retry().getAttribute("aria-disabled") === "true").toBe(true)
    })

    it("lists the agent's embeds with their domains and opens one", async () => {
        const onOpen = vi.fn()
        const client = makeClient({
            queryChannelConnections: vi.fn(async () => ({
                connections: [
                    embedRow("e1"),
                    embedRow("e3", {
                        data: {connection_locator: {embed: "pub-e3"}, allowed_origins: ""},
                    }),
                ],
            })),
        })
        await render(client, {onOpen})
        const [first, second] = rowsOf("Embed")
        expect(first).toContain("a.example, b.example")
        expect(second).toContain("Any website")
        await press(/^Widget e1/)
        expect(onOpen).toHaveBeenCalledWith("e1")
    })

    it("creates an embed named after the agent and opens it", async () => {
        const client = makeClient({queryChannelConnections: vi.fn(async () => ({connections: []}))})
        const onOpen = vi.fn()
        await render(client, {onOpen})
        await press("Create embed")
        await settleQueries()
        expect(client.createChannelConnection).toHaveBeenCalledWith(
            {connection: {channel: "embed", name: "Helper", data: {allowed_origins: ""}}},
            SCOPE,
        )
        expect(onOpen).toHaveBeenCalledWith("new-1")
    })

    it("copies a prompt for a coding assistant that carries the exact snippet", async () => {
        const writeText = vi.fn(async () => {})
        Object.defineProperty(navigator, "clipboard", {value: {writeText}, configurable: true})
        await render(makeClient(), {connectionId: "e1"})
        await click(input("copy-prompt"))

        const snippet = '<iframe src="https://web/m/embed/pub-e1"></iframe>'
        const prompt = embedAssistantPrompt(snippet)
        expect(writeText).toHaveBeenCalledWith(prompt)
        expect(prompt).toContain(`\`\`\`html\n${snippet}\n\`\`\``)
        expect(prompt).toContain("Keep the snippet exactly as given")
        expect(prompt).toContain("at least 128 bits")
    })

    it("saves an edited greeting and starter, and shows the snippet and the preview", async () => {
        const client = makeClient()
        await render(client, {connectionId: "e1"})
        expect(input("snippet").textContent).toContain("pub-e1")
        await openSection("preview")
        await openSection("appearance")
        expect(input("preview").getAttribute("src")).toBe("https://web/m/embed/pub-e1")
        expect(input("save").disabled).toBe(true)

        await fill(input("greeting"), "Welcome")
        await fill(input("starter-1"), "Two")
        await save()
        expect(savedData(client)).toMatchObject({
            connection: {
                data: {
                    appearance: {greeting: "Welcome", starters: ["One", "Two"], theme: "dark"},
                },
            },
        })
    })

    it("saves an empty origin list when the toggle is turned off, keeping the typed domains", async () => {
        const client = makeClient()
        await render(client, {connectionId: "e1"})
        await openSection("domains")
        expect(input("restricted").getAttribute("aria-checked")).toBe("true")
        await click(input("restricted"))
        expect(screen.queryByTestId("agent-embed-origins")).toBeNull()
        await save()
        expect(savedData(client)).toMatchObject({connection: {data: {allowed_origins: ""}}})
        await click(input("restricted"))
        expect(input("origins").value).toBe("https://a.example\nhttps://b.example")
    })

    it("refuses an empty or a bad domain list under the text area", async () => {
        const client = makeClient()
        await render(client, {connectionId: "e1"})
        const section = () => input("domains-section").textContent
        await openSection("domains")
        await fill(input("origins"), " ")
        await save()
        expect(section()).toContain("Add at least one domain")
        await fill(input("origins"), "https://ok.example\nacme.dev/support")
        await save()
        expect(section()).toContain("acme.dev/support is not a domain")
        expect(client.editChannelConnection).not.toHaveBeenCalled()

        // Closed, the section still says that a value was refused.
        await openSection("domains")
        expect(input("domains-section-summary").textContent).toContain("1 error")

        // Editing the list clears the refusal until the next save.
        await openSection("domains")
        await fill(input("origins"), "https://acme.dev")
        expect(section()).not.toContain("is not a domain")
    })

    it("keeps an edit made while a save is in flight unsaved", async () => {
        let finish: () => void = () => undefined
        const client = makeClient({
            editChannelConnection: vi.fn(
                () => new Promise<object>((resolve) => (finish = () => resolve({}))),
            ),
        })
        await render(client, {connectionId: "e1"})
        await openSection("appearance")
        await fill(input("greeting"), "A")
        await save()
        await fill(input("greeting"), "B")
        await act(async () => finish())
        await settleQueries()
        expect(input("greeting").value).toBe("B")
        expect(input("save").disabled).toBe(false)
    })

    it.each(["blue", "#12345"])("refuses the accent %s", async (accent) => {
        const client = makeClient()
        await render(client, {connectionId: "e1"})
        await openSection("appearance")
        await fill(input("accent"), accent)
        await save()
        expect(input("accent").getAttribute("aria-invalid")).toBe("true")
        expect(client.editChannelConnection).not.toHaveBeenCalled()
    })

    it("archives after a confirm and steps back", async () => {
        const client = makeClient()
        const onBack = vi.fn()
        await render(client, {connectionId: "e1", onBack})
        await press("Archive")
        expect(client.archiveChannelConnection).not.toHaveBeenCalled()
        await press("Archive", within(document.body).getByRole("alertdialog"))
        await tick()
        expect(client.archiveChannelConnection).toHaveBeenCalledWith({connection_id: "e1"}, SCOPE)
        expect(onBack).toHaveBeenCalled()
    })

    it("opens from the hub with the embed's own back step", async () => {
        const client = makeClient()
        const Harness = () => {
            const channels = useChannelPanel({
                agentId: "agent-1",
                renderPanel,
                embed: (view) => panel(client, view),
            })
            return (
                <>
                    <button type="button" onClick={() => channels.openRoute({view: "hub"})}>
                        Open hub
                    </button>
                    {channels.panel}
                </>
            )
        }
        await renderHost(withQueries(<Harness />))
        await press("Open hub")
        await press(/^Embed/)
        await settleQueries()
        await press(/^Widget e1/)
        expect(input("settings")).toBeTruthy()
        await press("Step back")
        expect(input("panel")).toBeTruthy()
    })
})
