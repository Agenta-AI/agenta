/** "Add MCP server": what each kind of server offers, and the search. */
import {act} from "react"

import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {McpAddServerList, type McpConnectionOption} from "../../src/mcpEndpoint/McpAddServerList"

import {byText, change, click} from "./domHelpers"

const OPTIONS: McpConnectionOption[] = [
    {slug: "linear", name: "Linear", host: "mcp.linear.app", status: "connected", added: true},
    {slug: "axiom", name: "Axiom", host: "logs.axiom.co", status: "connected", added: false},
    {slug: "octo", name: "Octolens", host: "octo.com", status: "login_expired", added: false},
]

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

const render = async (props: Partial<Parameters<typeof McpAddServerList>[0]> = {}) => {
    const calls = {
        onAdd: vi.fn(() => new Promise<void>(() => undefined)),
        onReconnect: vi.fn(),
        onConnectServer: vi.fn(),
        onRefresh: vi.fn(),
        onDelete: vi.fn(),
    }
    await act(async () =>
        root.render(
            <McpAddServerList
                options={OPTIONS}
                load="ready"
                retrying={false}
                {...calls}
                {...props}
            />,
        ),
    )
    return calls
}

const row = (name: string) =>
    [...document.querySelectorAll<HTMLElement>("[data-slot=list-row]")].find((node) =>
        node.textContent?.includes(name),
    )
const add = (name: string) => row(name)?.querySelector('button[aria-label="Add to this agent"]')
const search = () => document.querySelector<HTMLInputElement>("input")!

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ""
    vi.unstubAllGlobals()
})

describe("McpAddServerList", () => {
    it("adds only a connected server that is not on the agent, one at a time", async () => {
        const {onAdd} = await render()
        expect(add("Linear")).toBeNull()
        expect(add("Octolens")).toBeNull()

        await click(add("Axiom"))
        expect(onAdd).toHaveBeenCalledWith(OPTIONS[1])
        expect(search().disabled).toBe(true)
        expect(add("Axiom")).toBeNull()
    })

    it("names the problem of a server that is not connected, with its fix", async () => {
        const {onReconnect} = await render()
        expect(row("Octolens")?.textContent).toContain("expired")
        await click([...row("Octolens")!.querySelectorAll("button")].at(-1))
        expect(onReconnect).toHaveBeenCalledWith(OPTIONS[2])
    })

    it("finds a server by its host, and keeps Connect when nothing matches", async () => {
        const {onConnectServer} = await render()
        await change(search(), "logs.")
        expect(row("Axiom")).toBeTruthy()
        expect(row("Linear")).toBeUndefined()

        await change(search(), "zzz")
        await click(byText("Connect"))
        expect(onConnectServer).toHaveBeenCalledTimes(1)
        await click(byText("Clear search"))
        expect(row("Linear")).toBeTruthy()
    })

    it("still shows the agent's own servers when the project's cannot be read", async () => {
        await render({load: "failed", options: OPTIONS.slice(0, 1)})
        expect(row("Linear")).toBeTruthy()
        expect(document.body.textContent).toContain("Could not load servers.")
        expect(document.body.textContent).not.toContain("No MCP servers in this project yet")
    })
})
