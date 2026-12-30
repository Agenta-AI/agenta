/** The rules of the shared permission body: the preset it reads back, the search, and stale rules. */
import {act} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {
    ToolPermissionBody,
    type ToolPermissionBodyProps,
} from "../../src/DrillInView/SchemaControls/agentTemplate/ToolPermissionBody"

import {byText, change, click} from "./domHelpers"

const TOOLS = [
    {key: "list", name: "List issues", readOnly: true},
    {key: "wipe", name: "Wipe", description: "Delete everything", readOnly: false},
    {key: "gone", name: "Gone", stale: true},
]

let host: HTMLDivElement
let root: Root

const render = async (props: Partial<ToolPermissionBodyProps> = {}) =>
    act(async () =>
        root.render(
            <ToolPermissionBody
                catalog={{kind: "ready", tools: TOOLS, empty: {title: "No tools"}}}
                presets={{
                    options: [
                        {value: "allow_all", label: "Allow all", help: ""},
                        {value: "custom", label: "Custom", help: "", disabled: true},
                    ],
                    value: "custom",
                    overrideCount: 2,
                    onPick: vi.fn(),
                }}
                valueOf={() => "inherit"}
                onChangeTool={vi.fn()}
                {...props}
            />,
        ),
    )

const text = () => document.body.textContent ?? ""
const permissionOf = (tool: string) =>
    document.querySelector<HTMLButtonElement>(`[aria-label="Permission for ${tool}"]`)
const search = () => document.querySelector<HTMLInputElement>("input")!

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
})

describe("ToolPermissionBody", () => {
    describe("the line under the default permission", () => {
        const presets = (extra: Partial<ToolPermissionBodyProps["presets"]> = {}) => ({
            options: [
                {value: "allow_all" as const, label: "Allow all", help: "Every tool runs."},
                {value: "custom" as const, label: "Custom", help: "Each tool.", disabled: true},
            ],
            value: "allow_all" as const,
            overrideCount: 0,
            onPick: vi.fn(),
            ...extra,
        })
        /** What a screen reader reads after the select's name and value. */
        const line = () => {
            const id = document.querySelector('[role="combobox"]')?.getAttribute("aria-describedby")
            return id ? document.getElementById(id)?.textContent : undefined
        }

        it("says what the picked permission does, also for a reader", async () => {
            await render({presets: presets()})
            expect(line()).toBe("Every tool runs.")
            await render({presets: presets(), disabled: true})
            expect(line()).toBe("Every tool runs.")
        })

        it("gives its place to the note of the rules below", async () => {
            await render({presets: presets({note: "All other tools ask."})})
            expect(line()).toBe("All other tools ask.")
        })

        it("is not there for Custom, nor for Agenta's own tools", async () => {
            await render({presets: presets({value: "custom"})})
            expect(line()).toBeUndefined()
            await render({presets: presets(), ownTools: true})
            expect(line()).toBeUndefined()
        })
    })

    it("says how many tools differ on Custom", async () => {
        await render()
        expect(text()).toMatch(/Custom.*2/)
    })

    it("finds a tool by its description, and says so when nothing matches", async () => {
        await render()
        await change(search(), "everything")
        expect(permissionOf("Wipe")).toBeTruthy()
        expect(permissionOf("List issues")).toBeNull()

        await change(search(), "zzz")
        expect(permissionOf("Wipe")).toBeNull()
        await click(byText("Clear search"))
        expect(permissionOf("List issues")).toBeTruthy()
    })

    it("turns the search off for a reader of the agent's own tools, not while the kit is off", async () => {
        await render({ownTools: true, disabled: true})
        expect(search().disabled).toBe(true)

        await render({ownTools: true, toolsDisabled: true})
        expect(search().disabled).toBe(false)

        await render({disabled: true})
        expect(search().disabled).toBe(false)
    })

    it("keeps a saved rule whose tool the source no longer lists, with the source's own label", async () => {
        await render({staleLabel: "Not listed by the server"})
        expect(permissionOf("Gone")).toBeTruthy()
        expect(text()).toContain("Not listed by the server")
    })
})
