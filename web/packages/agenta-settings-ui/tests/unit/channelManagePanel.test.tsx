// @vitest-environment jsdom
import React, {act} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, expect, it, vi} from "vitest"

vi.mock("@agenta/ui/ui", () => {
    const Wrap = ({children}: {children: React.ReactNode}) => <div>{children}</div>
    return {
        GlideList: (props: React.ComponentProps<"div">) => <div {...props} />,
        Accordion: Wrap,
        AccordionContent: Wrap,
        AccordionItem: Wrap,
        AccordionTrigger: Wrap,
        Alert: ({message}: {message: string}) => <div role="alert">{message}</div>,
        SheetFooter: ({children}: {children?: React.ReactNode}) => <div>{children}</div>,
        Button: ({children, onClick, disabled, ...props}: React.ComponentProps<"button">) => (
            <button disabled={disabled} onClick={onClick} data-testid={props["data-testid"]}>
                {children}
            </button>
        ),
        Checkbox: ({
            checked,
            onCheckedChange,
            disabled,
            ...props
        }: {
            checked?: boolean
            onCheckedChange?: (value: boolean) => void
            disabled?: boolean
            "aria-label"?: string
            "data-testid"?: string
        }) => (
            <input
                type="checkbox"
                checked={!!checked}
                disabled={disabled}
                aria-label={props["aria-label"]}
                data-testid={props["data-testid"]}
                onChange={(e) => onCheckedChange?.(e.target.checked)}
            />
        ),
        Input: (props: React.ComponentProps<"input">) => <input {...props} />,
        RadioGroup: Wrap,
        RadioGroupItem: (props: {"data-testid"?: string}) => (
            <input type="radio" data-testid={props["data-testid"]} />
        ),
        Select: ({
            value,
            onValueChange,
            disabled,
        }: {
            value: string
            onValueChange: (value: string) => void
            disabled?: boolean
        }) => (
            <select
                data-testid="allowed-mode"
                value={value}
                disabled={disabled}
                onChange={(e) => onValueChange(e.target.value)}
            >
                <option value="everyone" />
                <option value="specific" />
            </select>
        ),
        SelectContent: Wrap,
        SelectItem: Wrap,
        SelectTrigger: Wrap,
        SelectValue: () => null,
        Spinner: () => <span />,
        Switch: ({
            onCheckedChange,
            checked,
            disabled,
            ...props
        }: {
            onCheckedChange: (value: boolean) => void
            checked: boolean
            disabled: boolean
            "data-testid"?: string
        }) => (
            <button
                data-testid={props["data-testid"]}
                disabled={disabled}
                onClick={() => onCheckedChange(!checked)}
            />
        ),
    }
})
vi.mock("@agenta/ui/composed", () => {
    return {
        ItemHero: ({
            title,
            meta,
            status,
            actions,
        }: {
            title: string
            meta?: React.ReactNode
            status?: React.ReactNode
            actions?: React.ReactNode
        }) => (
            <div>
                <h2>{title}</h2>
                {status}
                {actions}
                {meta ? <div>{meta}</div> : null}
            </div>
        ),
        SimpleTooltip: ({children}: {children?: React.ReactNode}) => <>{children}</>,
        PasswordInput: () => <input />,
    }
})
import {ChannelManagePanel} from "../../src/channels/ChannelManagePanel"
import {NOOP_ACTIONS} from "../../src/channels/helpers"
import type {ChannelsActions} from "../../src/channels/types"

let root: Root
let container: HTMLDivElement
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
})
afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
})
const render = async (
    overrides: Partial<ChannelsActions>,
    connection: {platform?: "telegram" | "slack"; kind?: "hosted" | "custom"} = {},
) => {
    await act(async () =>
        root.render(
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
        ),
    )
}
it("shows an unknown allowed-user state on lookup failure and allows retry", async () => {
    const readAudience = vi
        .fn()
        .mockRejectedValueOnce(new Error("Allowed accounts unavailable"))
        .mockResolvedValue([person("123")])
    await render({readAudience})
    expect(container.textContent).toContain("Allowed accounts unavailable")
    expect(container.textContent).toContain("Unavailable")
    expect(
        (container.querySelector('[data-testid="allowed-mode"]') as HTMLSelectElement).disabled,
    ).toBe(true)
    const retry = [...container.querySelectorAll("button")].find(
        (b) => b.textContent === "Try again",
    )!
    await act(async () => retry.click())
    expect(container.textContent).toContain("Only 1 account.")
    expect(container.textContent).not.toContain("Allowed accounts unavailable")
})
it("keeps failed-save feedback after refreshing behavior grants", async () => {
    await render({writeBehavior: vi.fn().mockRejectedValue(new Error("Setting save failed"))})
    await act(async () =>
        (
            container.querySelector('[data-testid="channels-behavior-dm"]') as HTMLButtonElement
        ).click(),
    )
    expect(container.textContent).toContain("Setting save failed")
})
it("shows every private chat as one Direct messages row", async () => {
    const listSpaces = vi.fn().mockResolvedValue([
        {id: "dm-1", kind: "private", name: "Direct messages"},
        {id: "dm-2", kind: "private", name: "Direct messages"},
        {id: "group-1", kind: "group", name: "Team"},
    ])
    await render({listSpaces})
    const rows = [...container.querySelectorAll('[data-testid="channels-space"]')].map(
        (row) => row.textContent,
    )
    expect(rows).toEqual(["Direct messages", "TeamMentions only"])
})
it("marks Direct messages off once the switch turns them off", async () => {
    let behavior = {dm: true, group: true, spaceIds: null as string[] | null}
    const readBehavior = vi.fn(async () => behavior)
    const writeBehavior = vi.fn(async (_p: unknown, _c: unknown, next: typeof behavior) => {
        behavior = next
    })
    const listSpaces = vi
        .fn()
        .mockResolvedValue([{id: "dm-1", kind: "private", name: "Direct messages"}])
    await render({readBehavior, writeBehavior, listSpaces})
    const row = () => container.querySelector('[data-testid="channels-space"]')?.textContent
    expect(row()).toBe("Direct messages")
    await act(async () =>
        (
            container.querySelector('[data-testid="channels-behavior-dm"]') as HTMLButtonElement
        ).click(),
    )
    expect(writeBehavior).toHaveBeenCalledWith(
        "telegram",
        "connection",
        expect.objectContaining({dm: false, group: true}),
    )
    expect(row()).toBe("Direct messagesOff")
})
it("shows no read-only settings: Advanced holds only editable controls and no Status row", async () => {
    await render({})
    const toggle = container.querySelector(
        '[data-testid="channels-advanced-toggle"]',
    ) as HTMLButtonElement
    expect(toggle.textContent).toBe("Advanced")
    await act(async () => toggle.click())
    const advanced = container.querySelector('[data-testid="channels-advanced"]')!
    // Every setting in the section is a control the user can change: the posting switch and
    // the readable-channels choice. Nothing is shown as a fixed value.
    const controls = [...advanced.querySelectorAll('[data-testid^="channels-advanced-"]')].map(
        (node) => node.getAttribute("data-testid"),
    )
    expect(controls).toEqual([
        "channels-advanced-toggle",
        "channels-advanced-post",
        "channels-advanced-telegram-help",
        "channels-advanced-read-all",
        "channels-advanced-read-only",
    ])
    const text = container.textContent ?? ""
    for (const gone of [
        "Session memory",
        "Read earlier messages",
        "Read while thinking",
        "Message triggers",
        "Status",
        "Active",
    ]) {
        expect(text).not.toContain(gone)
    }
    expect(container.querySelector('[data-testid="channels-status"]')).toBeNull()
})
it("adds an allowed account and saves the list at once", async () => {
    const writeAudience = vi.fn(async () => {})
    await render({readAudience: vi.fn().mockResolvedValue([person("111")]), writeAudience})
    await type('[data-testid="channels-allowed-input"]', "222, 333")
    const add = [...container.querySelectorAll("button")].find((b) => b.textContent === "Add")!
    await act(async () => add.click())
    expect(writeAudience).toHaveBeenCalledWith("connection", [
        person("111"),
        person("222"),
        person("333"),
    ])
    expect(container.querySelectorAll('[data-testid="channels-allowed-user"]')).toHaveLength(3)
})
it("adds an id typed twice in one entry once", async () => {
    const writeAudience = vi.fn(async () => {})
    await render({readAudience: vi.fn().mockResolvedValue([person("111")]), writeAudience})
    await type('[data-testid="channels-allowed-input"]', "222, 222")
    const add = [...container.querySelectorAll("button")].find((b) => b.textContent === "Add")!
    await act(async () => add.click())
    expect(writeAudience).toHaveBeenCalledWith("connection", [person("111"), person("222")])
})
it("refuses a Telegram username, which the bot could never match", async () => {
    const writeAudience = vi.fn(async () => {})
    await render({readAudience: vi.fn().mockResolvedValue([person("111")]), writeAudience})
    await type('[data-testid="channels-allowed-input"]', "222, @ana")
    const add = [...container.querySelectorAll("button")].find((b) => b.textContent === "Add")!
    await act(async () => add.click())
    expect(writeAudience).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="channels-allowed-error"]')?.textContent).toBe(
        "Enter the numeric Telegram ID. A username cannot be matched.",
    )
})
it("clears the allowed list when access goes back to everyone", async () => {
    const writeAudience = vi.fn(async () => {})
    await render({readAudience: vi.fn().mockResolvedValue([person("111")]), writeAudience})
    const select = container.querySelector('[data-testid="allowed-mode"]') as HTMLSelectElement
    await act(async () => {
        select.value = "everyone"
        select.dispatchEvent(new Event("change", {bubbles: true}))
    })
    expect(writeAudience).toHaveBeenCalledWith("connection", [])
    expect(container.textContent).toContain("Any Telegram account can message the bot.")
})
it("returns to Everyone when the last person is removed", async () => {
    const writeAudience = vi.fn(async () => {})
    await render({readAudience: vi.fn().mockResolvedValue([person("111")]), writeAudience})
    const remove = container.querySelector(
        '[data-testid="channels-allowed-user"] button',
    ) as HTMLButtonElement
    await act(async () => remove.click())
    expect(writeAudience).toHaveBeenCalledWith("connection", [])
    expect(
        (container.querySelector('[data-testid="allowed-mode"]') as HTMLSelectElement).value,
    ).toBe("everyone")
    expect(container.textContent).toContain("Any Telegram account can message the bot.")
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
    await render(
        {readAudience: vi.fn().mockResolvedValue([]), writeAudience, queryPeople},
        {platform: "slack", kind: "custom"},
    )
    expect(container.textContent).toContain("Any Slack member can message the bot.")
    const select = container.querySelector('[data-testid="allowed-mode"]') as HTMLSelectElement
    await act(async () => {
        select.value = "specific"
        select.dispatchEvent(new Event("change", {bubbles: true}))
    })
    await type('[data-testid="channels-allowed-input"]', "ben")
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 300))
    })
    expect(queryPeople).toHaveBeenCalledWith("connection", "ben", undefined)
    // the match is in the workspace section, so the empty "Wrote to" section is not shown
    expect(container.textContent).not.toContain("Wrote to")
    expect(container.textContent).not.toContain("No match.")
    const result = container.querySelector(
        '[data-testid="channels-people-result"]',
    ) as HTMLButtonElement
    await act(async () => result.click())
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
    await render({listSpaces, readBehavior}, {platform: "slack", kind: "custom"})
    const rows = [...container.querySelectorAll('[data-testid="channels-space"]')].map(
        (row) => row.textContent,
    )
    expect(rows).toEqual(["#supportMentions only", "#randomOff"])
    // channels are listed, so the invite hint and the "Saved automatically" footer stay hidden
    expect(container.textContent).not.toContain("to a channel to add it here.")
    expect(container.textContent).not.toContain("Saved automatically")
})
it("shows the invite hint only while the bot is in no channel", async () => {
    await render({listSpaces: vi.fn().mockResolvedValue([])}, {platform: "slack", kind: "custom"})
    expect(container.textContent).toContain("to a channel to add it here.")
})
it("adds several channels from the picker at once", async () => {
    const addSpace = vi.fn(async () => {})
    const discoverSpaces = vi
        .fn()
        .mockResolvedValue([candidate("#support"), candidate("#ops"), candidate("#random")])
    await render({addSpace, discoverSpaces}, {platform: "slack", kind: "custom"})
    await act(async () =>
        (
            container.querySelector('[data-testid="channels-add-space"]') as HTMLButtonElement
        ).click(),
    )
    await type('[data-testid="channels-space-search"]', "p")
    const boxes = [...container.querySelectorAll('[data-testid="channels-space-candidate"] input')]
    // "p" matches #support and #ops, not #random
    expect(boxes).toHaveLength(2)
    for (const box of boxes) await act(async () => (box as HTMLInputElement).click())
    const add = container.querySelector('[data-testid="channels-space-add"]') as HTMLButtonElement
    expect(add.textContent).toBe("Add 2 channels")
    await act(async () => add.click())
    expect(addSpace).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-testid="channels-space-picker"]')).toBeNull()
})

it("keeps a channel that failed to add checked for a retry", async () => {
    const addSpace = vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error("Slack refused #ops."))
    // discovery returns fresh objects every time, as the real client does
    const discoverSpaces = vi.fn(async () => [candidate("#support"), candidate("#ops")])
    await render({addSpace, discoverSpaces}, {platform: "slack", kind: "custom"})
    await act(async () =>
        (
            container.querySelector('[data-testid="channels-add-space"]') as HTMLButtonElement
        ).click(),
    )
    for (const box of container.querySelectorAll('[data-testid="channels-space-candidate"] input'))
        await act(async () => (box as HTMLInputElement).click())
    await act(async () =>
        (
            container.querySelector('[data-testid="channels-space-add"]') as HTMLButtonElement
        ).click(),
    )
    expect(container.textContent).toContain("Slack refused #ops.")
    const checked = [
        ...container.querySelectorAll('[data-testid="channels-space-candidate"]'),
    ].filter((row) => (row.querySelector("input") as HTMLInputElement).checked)
    expect(checked.map((row) => row.textContent)).toEqual(["#opsIn channel"])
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
    await render({listSpaces, discoverSpaces}, {platform: "slack", kind: "custom"})
    expect(discoverSpaces).toHaveBeenCalledWith("connection", {memberOnly: true})
    const names = [...container.querySelectorAll('[data-testid="channels-space"]')].map(
        (row) => row.textContent,
    )
    expect(names.some((name) => name?.includes("#support"))).toBe(true)
})

it("does not offer a just-added channel while the picker list refreshes", async () => {
    const addSpace = vi.fn(async () => {})
    const discoverSpaces = vi
        .fn()
        .mockResolvedValueOnce([candidate("#support"), candidate("#ops")])
        .mockImplementationOnce(() => new Promise(() => {}))
    await render({addSpace, discoverSpaces}, {platform: "slack", kind: "custom"})
    const open = () =>
        act(async () =>
            (
                container.querySelector('[data-testid="channels-add-space"]') as HTMLButtonElement
            ).click(),
        )
    await open()
    const support = container.querySelector(
        '[data-testid="channels-space-candidate"] input',
    ) as HTMLInputElement
    await act(async () => support.click())
    await act(async () =>
        (
            container.querySelector('[data-testid="channels-space-add"]') as HTMLButtonElement
        ).click(),
    )
    await open()
    const rows = [...container.querySelectorAll('[data-testid="channels-space-candidate"]')].map(
        (row) => row.textContent,
    )
    expect(rows).toEqual(["#opsIn channel"])
})

it("shows the last channel list at once when the picker opens again", async () => {
    let finish: (value: ReturnType<typeof candidate>[]) => void = () => {}
    const discoverSpaces = vi
        .fn()
        .mockResolvedValueOnce([candidate("#support")])
        .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    await render({discoverSpaces}, {platform: "slack", kind: "custom"})
    const open = () =>
        act(async () =>
            (
                container.querySelector('[data-testid="channels-add-space"]') as HTMLButtonElement
            ).click(),
        )
    const rows = () =>
        [...container.querySelectorAll('[data-testid="channels-space-candidate"]')].map(
            (row) => row.textContent,
        )
    await open()
    const cancel = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Cancel",
    ) as HTMLButtonElement
    await act(async () => cancel.click())
    await open()
    expect(rows()).toEqual(["#supportIn channel"])
    await act(async () => finish([candidate("#support"), candidate("#ops")]))
    expect(rows()).toEqual(["#supportIn channel", "#opsIn channel"])
})

it("keeps a channel added from the kept list marked when an older listing arrives late", async () => {
    const addSpace = vi.fn(async () => {})
    let finish: (value: ReturnType<typeof candidate>[]) => void = () => {}
    const discoverSpaces = vi
        .fn()
        .mockResolvedValueOnce([candidate("#support"), candidate("#ops")])
        .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
        .mockImplementation(() => new Promise(() => {}))
    await render({addSpace, discoverSpaces}, {platform: "slack", kind: "custom"})
    const open = () =>
        act(async () =>
            (
                container.querySelector('[data-testid="channels-add-space"]') as HTMLButtonElement
            ).click(),
        )
    const rows = () =>
        [...container.querySelectorAll('[data-testid="channels-space-candidate"]')].map(
            (row) => row.textContent,
        )
    await open()
    const cancel = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Cancel",
    ) as HTMLButtonElement
    await act(async () => cancel.click())
    // Reopen: the kept list shows while the second listing is still pending.
    await open()
    const support = container.querySelector(
        '[data-testid="channels-space-candidate"] input',
    ) as HTMLInputElement
    await act(async () => support.click())
    await act(async () =>
        (
            container.querySelector('[data-testid="channels-space-add"]') as HTMLButtonElement
        ).click(),
    )
    // The listing read before the add arrives after it, still showing #support as new.
    await act(async () => finish([candidate("#support"), candidate("#ops")]))
    await open()
    expect(rows()).toEqual(["#opsIn channel"])
})

it("drops a checked channel that the refreshed picker list no longer has", async () => {
    let finish: (value: ReturnType<typeof candidate>[]) => void = () => {}
    const discoverSpaces = vi
        .fn()
        .mockResolvedValueOnce([candidate("#support"), candidate("#ops")])
        .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    await render({discoverSpaces}, {platform: "slack", kind: "custom"})
    const open = () =>
        act(async () =>
            (
                container.querySelector('[data-testid="channels-add-space"]') as HTMLButtonElement
            ).click(),
        )
    await open()
    const cancel = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Cancel",
    ) as HTMLButtonElement
    await act(async () => cancel.click())
    await open()
    const boxes = container.querySelectorAll('[data-testid="channels-space-candidate"] input')
    await act(async () => (boxes[1] as HTMLInputElement).click())
    await act(async () => finish([candidate("#support")]))
    const add = container.querySelector('[data-testid="channels-space-add"]') as HTMLButtonElement
    expect(add.disabled).toBe(true)
})

function person(id: string) {
    return {id, name: null, email: null}
}

function candidate(name: string) {
    return {
        kind: "topic" as const,
        externalLocator: {channel: name},
        displayName: name,
        isConfigured: false,
        membership: "member" as const,
    }
}

async function type(selector: string, value: string) {
    const input = container.querySelector(selector) as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    await act(async () => {
        setter.call(input, value)
        input.dispatchEvent(new Event("input", {bubbles: true}))
    })
}

it("keeps asking while the people list loads, after a failed ask too", async () => {
    vi.useFakeTimers()
    try {
        const loading = {state: "loading" as const, updatedAt: null}
        const queryPeople = vi
            .fn()
            .mockResolvedValueOnce({people: [], directory: loading})
            .mockRejectedValueOnce(new Error("Failed to fetch"))
            .mockResolvedValue({people: [], directory: loading})
        await render(
            {readAudience: vi.fn().mockResolvedValue([person("U1")]), queryPeople},
            {platform: "slack", kind: "custom"},
        )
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

it("keeps the channel row off while a switch saves, and back on after", async () => {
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
    await render({readBehavior, writeBehavior, listSpaces}, {platform: "slack", kind: "custom"})
    await act(async () =>
        (
            container.querySelector('[data-testid="channels-advanced-toggle"]') as HTMLButtonElement
        ).click(),
    )
    const rowSave = () =>
        container.querySelector(
            '[data-testid="channels-advanced-answers-save"]',
        ) as HTMLButtonElement
    expect(rowSave().disabled).toBe(false)
    await act(async () =>
        (
            container.querySelector('[data-testid="channels-behavior-dm"]') as HTMLButtonElement
        ).click(),
    )
    expect(rowSave().disabled).toBe(true)
    await act(async () => release())
    expect(rowSave().disabled).toBe(false)
})
