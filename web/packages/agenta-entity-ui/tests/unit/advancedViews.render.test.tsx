/**
 * The Advanced views.
 */
import {act, createElement} from "react"

import {PaneShell} from "@agenta/ui/pane"
import {ViewStackHost, useViewStack, type ViewDef, type ViewTarget} from "@agenta/ui/view-stack"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest"

const {writer, fx} = vi.hoisted(() => ({
    writer: {
        agent: {} as Record<string, unknown>,
        schema: null as unknown,
        revisionId: "rev-1",
        readOnly: false,
        update: null as unknown as (
            next: (agent: Record<string, unknown>) => Record<string, unknown>,
        ) => boolean,
        save: async (
            next: (agent: Record<string, unknown>) => Record<string, unknown>,
        ): Promise<boolean> => writer.update(next),
    },
    fx: {
        committed: null as Record<string, unknown> | null,
        environments: ["local", "daytona"],
        toolsAccess: {get_current_session: "read", create_schedule: "write"} as Record<
            string,
            string
        >,
    },
}))

vi.mock(
    "../../src/DrillInView/SchemaControls/agentTemplate/useAgentConfigWriter",
    async (original) => ({
        ...(await original<object>()),
        useAgentConfigWriter: () => writer,
    }),
)
vi.mock("@agenta/shared/api", async (original) => ({
    ...(await original<object>()),
    getEnabledSandboxProviders: () => fx.environments,
}))
vi.mock("@agenta/entities/workflow", async (original) => {
    const {atom} = await import("jotai")
    const actual = await original<typeof import("@agenta/entities/workflow")>()
    const committed = atom(() => fx.committed)
    const overlay = atom(null)
    return {
        ...actual,
        workflowMolecule: {
            ...actual.workflowMolecule,
            selectors: {
                ...actual.workflowMolecule.selectors,
                serverConfiguration: () => committed,
            },
        },
        agentaToolsAccessAtom: atom(() => ({isError: false, data: fx.toolsAccess})),
        workflowAgentTemplateOverlayAtomFamily: () => overlay,
    }
})
import {
    agentaToolsView,
    advancedView,
    sandboxView,
} from "../../src/DrillInView/SchemaControls/agentTemplate/views/advancedViews"

import {byText, click, findByText, findCurrentCrumb, keyDown} from "./domHelpers"

// The view bodies load on first open; load them once up front so no test pays for it.
beforeAll(async () => {
    await Promise.all([
        import("../../src/DrillInView/SchemaControls/agentTemplate/views/AdvancedViewBody"),
        import("../../src/DrillInView/SchemaControls/agentTemplate/views/SandboxViewBody"),
        import("../../src/DrillInView/SchemaControls/agentTemplate/views/AgentaToolsViewBody"),
    ])
}, 60_000)

const AGENT: ViewTarget = {kind: "agent_draft", revisionId: "rev-1"}

const Opener = <P,>({view, params, target}: {view: ViewDef<P>; params: P; target: ViewTarget}) => {
    const stack = useViewStack()
    return <button onClick={() => void stack.open(view, params, target)}>open</button>
}

let root: Root
let host: HTMLDivElement
const mount = async (element: ReturnType<typeof createElement>) => {
    await act(async () =>
        root.render(
            <QueryClientProvider client={new QueryClient()}>
                <Provider store={createStore()}>{element}</Provider>
            </QueryClientProvider>,
        ),
    )
}
const openIn = async <P,>(view: ViewDef<P>, params: P, target: ViewTarget) => {
    await mount(
        <PaneShell layout={{kind: "page"}}>
            <ViewStackHost rootTitle="Agent">
                <Opener view={view} params={params} target={target} />
            </ViewStackHost>
        </PaneShell>,
    )
    await click(byText("open"))
}
/** Opens a Radix select with the keyboard and picks the option whose text starts with `text`. */
const choose = async (trigger: Element | null, text: string) => {
    expect(trigger).toBeTruthy()
    await keyDown(trigger!, "ArrowDown")
    await click(
        [...document.querySelectorAll('[role="option"]')].find((node) =>
            node.textContent?.startsWith(text),
        ),
    )
}
/** The names of the choices, without their help lines. */
const options = async (trigger: Element) => {
    await keyDown(trigger, "ArrowDown")
    return [...document.querySelectorAll('[role="option"]')].map(
        (node) => document.getElementById(node.getAttribute("aria-labelledby")!)?.textContent,
    )
}
const ROW = '[data-slot="list-row"]'
const saveButton = (label: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === label)
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver

beforeEach(() => {
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})
    Element.prototype.scrollIntoView = vi.fn()
    Element.prototype.hasPointerCapture = () => false
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    writer.agent = {sandbox: {kind: "local", credentials: []}}
    writer.schema = null
    writer.readOnly = false
    writer.update = vi.fn((next) => {
        writer.agent = next(writer.agent)
        return true
    })
    Object.assign(fx, {
        committed: null,
        environments: ["local", "daytona"],
    })
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ""
})

describe("Advanced", () => {
    const sandboxSchema = (kinds: string[]) => ({
        type: "object",
        properties: {sandbox: {type: "object", properties: {kind: {type: "string", enum: kinds}}}},
    })

    it("lists the parts with their summaries", async () => {
        writer.schema = sandboxSchema(["local", "daytona"])
        await openIn(advancedView, {}, AGENT)
        await findCurrentCrumb("Advanced")
        // The schema label of the kind, as the picker names it.
        expect((await findByText("Sandbox")).closest(ROW)?.textContent).toContain("Local")
        expect((await findByText("Agenta tools")).closest(ROW)?.textContent).toContain("Off")
        expect(byText("Build kit")).toBeUndefined()
    })

    it("hides the sandbox with one sandbox", async () => {
        fx.environments = ["local"]
        writer.schema = sandboxSchema(["local", "daytona"])
        await openIn(advancedView, {}, AGENT)
        await findByText("Agenta tools")
        expect(byText("Sandbox")).toBeUndefined()
    })

    it("Sandbox: a pick changes the configuration at once and never offers in-process", async () => {
        fx.environments = ["local", "daytona", "inprocess"]
        writer.schema = sandboxSchema(["local", "daytona", "inprocess"])
        await openIn(sandboxView, {}, AGENT)
        await findCurrentCrumb("Sandbox")
        const trigger = document.querySelector('[role="combobox"]')!
        expect(await options(trigger)).toEqual(["Local", "Daytona"])
        await click([...document.querySelectorAll('[role="option"]')][1])
        expect((writer.agent.sandbox as {kind: string}).kind).toBe("daytona")
        expect(byText("Save")).toBeUndefined()
    })

    it("Sandbox: read only is the same select, off", async () => {
        writer.schema = sandboxSchema(["local", "daytona"])
        writer.agent = {sandbox: {kind: "daytona"}}
        writer.readOnly = true
        await openIn(sandboxView, {}, AGENT)
        await findCurrentCrumb("Sandbox")
        const trigger = document.querySelector<HTMLButtonElement>('[role="combobox"]')!
        expect(trigger.textContent).toContain("Daytona")
        expect(trigger.disabled).toBe(true)
    })

    it("Agenta tools: read only turns every select off, with no Save", async () => {
        writer.agent = {tools: []}
        writer.readOnly = true
        await openIn(agentaToolsView, {}, AGENT)
        await findCurrentCrumb("Agenta tools")
        const selects = [...document.querySelectorAll<HTMLButtonElement>('[role="combobox"]')]
        expect(selects.length).toBeGreaterThan(0)
        expect(selects.every((select) => select.disabled)).toBe(true)
        expect(saveButton("Save")).toBeUndefined()
    })

    it("Agenta tools: a preset resets every tool, and Save applies the form", async () => {
        writer.agent = {tools: []}
        await openIn(agentaToolsView, {}, AGENT)
        await findCurrentCrumb("Agenta tools")
        await choose(document.querySelector('[role="combobox"]'), "Allow all")
        expect(writer.update).not.toHaveBeenCalled()
        await click(saveButton("Save"))
        expect(writer.update).toHaveBeenCalledTimes(1)
        const entry = (writer.agent.tools as Record<string, unknown>[])[0]
        expect(JSON.stringify(entry)).toContain('"get_current_session":"allow"')
        expect(JSON.stringify(entry)).toContain('"create_schedule":"allow"')
    })
})
