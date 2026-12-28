// @vitest-environment jsdom
import {act} from "react"

import {cleanup, screen, within} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {ChannelManagePanel} from "../../src/channels/ChannelManagePanel"
import {NOOP_ACTIONS} from "../../src/channels/helpers"
import type {ChannelsActions} from "../../src/channels/types"

import {choose, click, fill, press, renderView, rowsOf, settle} from "./channelPanelHarness"

afterEach(cleanup)

const render = (
    overrides: Partial<ChannelsActions>,
    connection: {platform?: "telegram" | "slack"; kind?: "hosted" | "custom"} = {},
) =>
    renderView(
        <ChannelManagePanel
            agentName="QA"
            agentId="agent"
            connection={{
                platform: connection.platform ?? "telegram",
                kind: connection.kind ?? "hosted",
                status: "connected",
                connectionId: "connection",
                agent: {id: "agent", name: "QA"},
                dm: "allow",
                group: "allow",
                chats: [],
            }}
            onConnectHere={async () => {}}
            onDisconnect={async () => {}}
            actions={{...NOOP_ACTIONS, ...overrides}}
        />,
    )

const SLACK = {platform: "slack", kind: "custom"} as const
const person = (id: string) => ({id, name: null, email: null})
const candidate = (name: string) => ({
    kind: "topic" as const,
    externalLocator: {channel: name},
    displayName: name,
    isConfigured: false,
    membership: "member" as const,
})

const isChecked = (element: HTMLElement) => element.getAttribute("aria-checked") === "true"
const dmSwitch = () => screen.getByTestId<HTMLButtonElement>("channels-behavior-dm")
const audience = () => screen.queryByRole("radiogroup", {name: "Who can message it"})
/** Everyone or the listed people. */
const messagedBy = () =>
    isChecked(within(audience()!).getAllByRole("radio")[0]) ? "everyone" : "listed"
const addPeople = async (ids: string) => {
    await fill(screen.getByTestId("channels-allowed-input"), ids)
    await click(screen.getByTestId("channels-allowed-save"))
}

const openPicker = () => press("Add channel")
const offered = () => rowsOf("Slack channels").map((text) => text?.replace(/In channel$/, ""))
const box = (name: string) => screen.getByRole("checkbox", {name: new RegExp(name)})
const addButton = () => screen.queryByTestId<HTMLButtonElement>("channels-space-add")

it("shows an unknown allowed-user state on lookup failure and allows retry", async () => {
    const readAudience = vi
        .fn()
        .mockRejectedValueOnce(new Error("Allowed accounts unavailable"))
        .mockResolvedValue([person("123")])
    await render({readAudience})
    // Nothing to choose from: "Everyone" would be a guess, and saving it would open the bot.
    expect(audience()).toBeNull()

    await press("Retry")
    expect(messagedBy()).toBe("listed")
    expect(screen.getByRole("button", {name: "Remove 123"})).toBeTruthy()
    expect(screen.queryByRole("button", {name: "Retry"})).toBeNull()
})

it("keeps failed-save feedback after refreshing behavior grants", async () => {
    await render({writeBehavior: vi.fn().mockRejectedValue(new Error("Setting save failed"))})
    await click(dmSwitch())
    expect(await screen.findByRole("button", {name: "Retry"})).toBeTruthy()
    expect(isChecked(dmSwitch())).toBe(true)
})

it("lists no private chat among the places", async () => {
    const listSpaces = vi.fn().mockResolvedValue([
        {id: "dm-1", kind: "private", name: "Direct messages"},
        {id: "dm-2", kind: "private", name: "Direct messages"},
        {id: "group-1", kind: "group", name: "Team"},
    ])
    await render({listSpaces})
    const rows = rowsOf("Groups")
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain("Team")
})

it("saves Direct messages off once the switch turns them off", async () => {
    let behavior = {dm: true, group: true, spaceIds: null as string[] | null}
    const readBehavior = vi.fn(async () => behavior)
    const writeBehavior = vi.fn(async (_p: unknown, _c: unknown, next: typeof behavior) => {
        behavior = next
    })
    await render({readBehavior, writeBehavior})
    expect(isChecked(dmSwitch())).toBe(true)

    await click(dmSwitch())
    expect(writeBehavior).toHaveBeenCalledWith(
        "telegram",
        "connection",
        expect.objectContaining({dm: false, group: true}),
    )
    expect(isChecked(dmSwitch())).toBe(false)
})

it("adds an allowed account and saves the list at once", async () => {
    const writeAudience = vi.fn(async () => {})
    await render({readAudience: vi.fn().mockResolvedValue([person("111")]), writeAudience})
    await addPeople("222, 333")
    expect(writeAudience).toHaveBeenCalledWith("connection", [
        person("111"),
        person("222"),
        person("333"),
    ])
    expect(screen.getAllByRole("button", {name: /^Remove /})).toHaveLength(3)
})

it("adds an id typed twice in one entry once", async () => {
    const writeAudience = vi.fn(async () => {})
    await render({readAudience: vi.fn().mockResolvedValue([person("111")]), writeAudience})
    await addPeople("222, 222")
    expect(writeAudience).toHaveBeenCalledWith("connection", [person("111"), person("222")])
})

it("refuses a Telegram username, which the bot could never match", async () => {
    const writeAudience = vi.fn(async () => {})
    await render({readAudience: vi.fn().mockResolvedValue([person("111")]), writeAudience})
    await addPeople("222, @ana")
    expect(writeAudience).not.toHaveBeenCalled()
    expect(screen.getByTestId("channels-allowed-input").getAttribute("aria-invalid")).toBe("true")
})

it("clears the allowed list when access goes back to everyone", async () => {
    const writeAudience = vi.fn(async () => {})
    await render({readAudience: vi.fn().mockResolvedValue([person("111")]), writeAudience})
    expect(messagedBy()).toBe("listed")
    await choose(/^Everyone/)
    expect(writeAudience).toHaveBeenCalledWith("connection", [])
    expect(messagedBy()).toBe("everyone")
})

it("returns to Everyone when the last person is removed", async () => {
    const writeAudience = vi.fn(async () => {})
    await render({readAudience: vi.fn().mockResolvedValue([person("111")]), writeAudience})
    await press("Remove 111")
    expect(writeAudience).toHaveBeenCalledWith("connection", [])
    expect(messagedBy()).toBe("everyone")
})

it("offers Who can message it on Slack and picks a person by name", async () => {
    const writeAudience = vi.fn(async () => {})
    const queryPeople = vi.fn(async () => ({
        people: [
            {
                id: "U2",
                name: "Ben Ito",
                email: "ben@example.com",
                username: "ben",
                isGuest: false,
                isBot: false,
                isDeleted: false,
                source: "directory" as const,
            },
        ],
        directory: {state: "ready" as const, updatedAt: new Date().toISOString()},
    }))
    await render({readAudience: vi.fn().mockResolvedValue([]), writeAudience, queryPeople}, SLACK)
    expect(messagedBy()).toBe("everyone")
    await choose(/^Specific people/)
    await fill(screen.getByPlaceholderText("Name or email"), "ben")
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 300))
    })
    expect(queryPeople).toHaveBeenCalledWith("connection", "ben", undefined)
    await click(screen.getByTestId("channels-people-result"))
    expect(writeAudience).toHaveBeenCalledWith("connection", [
        {id: "U2", name: "Ben Ito", email: "ben@example.com"},
    ])
})

it("marks a channel left unchecked under Only these channels as off", async () => {
    const listSpaces = vi.fn().mockResolvedValue([
        {id: "c-support", kind: "topic", name: "#support"},
        {id: "c-random", kind: "topic", name: "#random"},
    ])
    const readBehavior = vi.fn(async () => ({dm: true, group: true, spaceIds: ["c-support"]}))
    await render({listSpaces, readBehavior}, SLACK)
    const [support, random] = rowsOf("Channels")
    expect(support).toContain("#support")
    expect(support).not.toMatch(/Off$/)
    expect(random).toMatch(/#random.*Off$/)
})

it("adds several channels from the picker at once", async () => {
    const addSpace = vi.fn(async () => {})
    const discoverSpaces = vi
        .fn()
        .mockResolvedValue([candidate("#support"), candidate("#ops"), candidate("#random")])
    await render({addSpace, discoverSpaces}, SLACK)
    await openPicker()
    await fill(screen.getByPlaceholderText("Search channels"), "p")
    // "p" matches #support and #ops, not #random
    expect(offered()).toHaveLength(2)
    await click(box("#support"))
    await click(box("#ops"))
    await click(addButton())
    expect(addSpace).toHaveBeenCalledTimes(2)
    expect(addButton()).toBeNull()
})

it("keeps a channel that failed to add checked for a retry", async () => {
    const addSpace = vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error("Slack refused #ops."))
    // discovery returns fresh objects every time, as the real client does
    const discoverSpaces = vi.fn(async () => [candidate("#support"), candidate("#ops")])
    await render({addSpace, discoverSpaces}, SLACK)
    await openPicker()
    await click(box("#support"))
    await click(box("#ops"))
    await click(addButton())
    expect(isChecked(box("#support"))).toBe(false)
    expect(isChecked(box("#ops"))).toBe(true)
    expect(addButton()?.disabled).toBe(false)
    expect(document.body.textContent).toContain("Not added")
})

it("names an unnamed channel from the bot's own channel list", async () => {
    const listSpaces = vi
        .fn()
        .mockResolvedValue([
            {id: "s1", kind: "topic", name: "C123", externalId: "C123", unnamed: true},
        ])
    const discoverSpaces = vi.fn(async () => [
        {...candidate("#support"), externalLocator: {channel: "C123"}},
    ])
    await render({listSpaces, discoverSpaces}, SLACK)
    expect(discoverSpaces).toHaveBeenCalledTimes(1)
    expect(discoverSpaces).toHaveBeenCalledWith("connection", {memberOnly: true})
    expect(rowsOf("Channels")[0]).toContain("#support")
})

it("does not offer a just-added channel while the picker list refreshes", async () => {
    const addSpace = vi.fn(async () => {})
    const discoverSpaces = vi
        .fn()
        .mockResolvedValueOnce([candidate("#support"), candidate("#ops")])
        .mockImplementationOnce(() => new Promise(() => {}))
    await render({addSpace, discoverSpaces}, SLACK)
    await openPicker()
    await click(box("#support"))
    await click(addButton())
    await openPicker()
    expect(offered()).toEqual(["#ops"])
})

it("shows the last channel list at once when the picker opens again", async () => {
    let finish: (value: ReturnType<typeof candidate>[]) => void = () => {}
    const discoverSpaces = vi
        .fn()
        .mockResolvedValueOnce([candidate("#support")])
        .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    await render({discoverSpaces}, SLACK)
    await openPicker()
    await press("Cancel")
    await openPicker()
    expect(offered()).toEqual(["#support"])

    await act(async () => finish([candidate("#support"), candidate("#ops")]))
    expect(offered()).toEqual(["#support", "#ops"])
})

it("keeps a channel added from the kept list marked when an older listing arrives late", async () => {
    const addSpace = vi.fn(async () => {})
    let finish: (value: ReturnType<typeof candidate>[]) => void = () => {}
    const discoverSpaces = vi
        .fn()
        .mockResolvedValueOnce([candidate("#support"), candidate("#ops")])
        .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
        .mockImplementation(() => new Promise(() => {}))
    await render({addSpace, discoverSpaces}, SLACK)
    await openPicker()
    await press("Cancel")

    // Reopen: the kept list shows while the second listing is still pending.
    await openPicker()
    await click(box("#support"))
    await click(addButton())
    // The listing read before the add arrives after it, still showing #support as new.
    await act(async () => finish([candidate("#support"), candidate("#ops")]))

    await openPicker()
    expect(offered()).toEqual(["#ops"])
})

it("drops a checked channel that the refreshed picker list no longer has", async () => {
    let finish: (value: ReturnType<typeof candidate>[]) => void = () => {}
    const discoverSpaces = vi
        .fn()
        .mockResolvedValueOnce([candidate("#support"), candidate("#ops")])
        .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    await render({discoverSpaces}, SLACK)
    await openPicker()
    await press("Cancel")
    await openPicker()

    await click(box("#ops"))
    expect(addButton()?.disabled).toBe(false)
    await act(async () => finish([candidate("#support")]))
    expect(addButton()?.disabled).toBe(true)
})

it("keeps asking while the people list loads, after a failed ask too", async () => {
    vi.useFakeTimers()
    try {
        const loading = {state: "loading" as const, updatedAt: null}
        const queryPeople = vi
            .fn()
            .mockResolvedValueOnce({people: [], directory: loading})
            .mockRejectedValueOnce(new Error("Failed to fetch"))
            .mockResolvedValue({people: [], directory: loading})
        await render({readAudience: vi.fn().mockResolvedValue([person("U1")]), queryPeople}, SLACK)
        for (let i = 0; i < 4; i++) {
            await act(async () => {
                await vi.advanceTimersByTimeAsync(3500)
            })
        }
        expect(queryPeople.mock.calls.length).toBeGreaterThanOrEqual(3)
    } finally {
        vi.useRealTimers()
    }
})

it("keeps the channel choice off while a switch saves, and back on after", async () => {
    let release: () => void = () => {}
    const writeBehavior = vi.fn(
        () =>
            new Promise<void>((resolve) => {
                release = resolve
            }),
    )
    const readBehavior = vi.fn(async () => ({dm: true, group: true, spaceIds: ["c-support"]}))
    const listSpaces = vi
        .fn()
        .mockResolvedValue([{id: "c-support", kind: "topic", name: "#support"}])
    await render({readBehavior, writeBehavior, listSpaces}, SLACK)
    await click(dmSwitch())
    await press("Advanced")

    const support = () =>
        within(screen.getByTestId("channels-advanced-answers")).getByRole("checkbox", {
            name: /#support/,
        })
    await click(support())
    expect(isChecked(support())).toBe(true)

    await act(async () => release())
    await settle()
    await click(support())
    expect(isChecked(support())).toBe(false)
})
