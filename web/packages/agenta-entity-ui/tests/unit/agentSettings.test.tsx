import {act, useState} from "react"

import type {SchemaProperty} from "@agenta/entities/shared"
import {openAgentConfigSectionAtom} from "@agenta/shared/state"
import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const fixture = vi.hoisted(() => ({
    environments: ["local", "daytona"],
    committed: null as Record<string, unknown> | null,
    overlay: null as Record<string, unknown> | null,
    revision: null as string | null,
    opened: [] as string[],
    catalogFailure: null as {retrying: boolean; onRetry: () => void} | null,
}))

vi.mock("@agenta/shared/api", async (original) => ({
    ...(await original<object>()),
    getEnabledSandboxProviders: () => fixture.environments,
}))
vi.mock("@agenta/entities/secret", async (original) => {
    const {atom} = await import("jotai")
    return {
        ...(await original<object>()),
        customSecretsAtom: atom([]),
        standardSecretsAtom: atom([]),
        vaultSecretsQueryAtom: atom({data: []}),
    }
})
vi.mock("@agenta/entities/workflow", async (original) => {
    const {atom} = await import("jotai")
    const actual = await original<typeof import("@agenta/entities/workflow")>()
    const committed = atom(() => fixture.committed)
    const overlay = atom(() => fixture.overlay)
    const capabilities = atom(null)
    return {
        ...actual,
        workflowMolecule: {
            ...actual.workflowMolecule,
            selectors: {...actual.workflowMolecule.selectors, serverConfiguration: () => committed},
        },
        workflowBuildKitOverlayAtomFamily: () => overlay,
        harnessCapabilitiesAtomFamily: () => capabilities,
        harnessCatalogFailureAtom: atom(() => fixture.catalogFailure),
    }
})
vi.mock("../../src/DrillInView/components/MoleculeDrillInContext", async (original) => ({
    ...(await original<object>()),
    useOptionalDrillIn: () => (fixture.revision ? {entityId: fixture.revision} : null),
}))
// Advanced and the Model open views; the views have their own tests.
vi.mock("@agenta/ui/view-stack", async (original) => ({
    ...(await original<object>()),
    useViewOpener: () => ({
        open: async (view: {id: string}) => {
            fixture.opened.push(view.id)
            return true
        },
        dialog: null,
    }),
}))
import {AgentTemplateControl} from "../../src/DrillInView/SchemaControls/AgentTemplateControl"

const schema = (environments = ["local", "daytona"]): SchemaProperty => ({
    type: "object",
    properties: {
        llm: {type: "object"},
        harness: {
            type: "object",
            properties: {
                kind: {type: "string", enum: ["pi_core", "claude", "codex"]},
                permissions: {type: "object"},
            },
        },
        runner: {
            type: "object",
            properties: {
                permissions: {
                    type: "object",
                    properties: {
                        default: {type: "string", enum: ["allow", "allow_reads", "ask", "deny"]},
                    },
                },
            },
        },
        sandbox: {
            type: "object",
            properties: {kind: {type: "string", enum: environments}, permissions: {type: "object"}},
        },
    },
})
const saved = (kind = "pi_core") => ({
    llm: {model: "gpt-4o", provider: "openai"},
    harness: {
        kind,
        permissions: {allow: ["Read"], ask: ["Bash"], deny: ["Write"], default_mode: "plan"},
    },
    runner: {permissions: {default: "ask", rules: [{tool: "dangerous", policy: "deny"}]}},
    sandbox: {
        kind: "local",
        permissions: {network: "off", filesystem: "readonly", enforcement: "strict"},
    },
})

let root: Root
let host: HTMLDivElement
let store: ReturnType<typeof createStore>
let live: Record<string, unknown>
const writes = vi.fn()

async function mount(
    value: Record<string, unknown> = saved(),
    options: {disabled?: boolean; environments?: string[]; schema?: SchemaProperty} = {},
) {
    function Host() {
        const [config, setConfig] = useState<Record<string, unknown>>(value)
        live = config
        return (
            <AgentTemplateControl
                schema={options.schema ?? schema(options.environments)}
                value={config}
                disabled={options.disabled}
                onChange={(next) => {
                    writes(next)
                    setConfig(next)
                }}
            />
        )
    }
    await act(async () =>
        root.render(
            <Provider store={store}>
                <Host />
            </Provider>,
        ),
    )
}
async function click(element: Element | null | undefined) {
    expect(element).toBeTruthy()
    await act(async () => (element as HTMLElement).click())
}
async function choose(trigger: Element | null, text: string) {
    expect(trigger).toBeTruthy()
    await act(async () =>
        trigger!.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowDown", bubbles: true})),
    )
    await click(
        [...document.querySelectorAll('[role="option"]')].find((node) =>
            node.textContent?.startsWith(text),
        ),
    )
}
function expectRules(value = saved()) {
    expect((live.harness as Record<string, unknown>).permissions).toEqual(value.harness.permissions)
    expect((live.runner as typeof value.runner).permissions.rules).toEqual(
        value.runner.permissions.rules,
    )
    expect((live.sandbox as Record<string, unknown>).permissions).toEqual(value.sandbox.permissions)
}

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver

beforeEach(() => {
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})
    Element.prototype.scrollIntoView = vi.fn()
    Element.prototype.hasPointerCapture = () => false
    fixture.environments = ["local", "daytona"]
    fixture.committed = null
    fixture.overlay = null
    fixture.revision = null
    fixture.opened = []
    fixture.catalogFailure = null
    writes.mockClear()
    store = createStore()
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})
afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
})

describe("shared agent settings", () => {
    const section = (key: string) => host.querySelector(`[data-config-section="${key}"]`)

    it.each(["pi_core", "claude", "codex"])(
        "writes only the shared policy for %s, and keeps its own rules",
        async (kind) => {
            await mount(saved(kind))
            const policy = section("permissions")!.querySelector('[role="combobox"]')
            await choose(policy, "Allow all")
            expect((live.runner as ReturnType<typeof saved>["runner"]).permissions.default).toBe(
                "allow",
            )
            expectRules(saved(kind))
        },
    )

    it.each([{environments: []}, {environments: ["local"]}, {environments: ["local", "unknown"]}])(
        "hides Advanced with filtered environments $environments",
        async ({environments}) => {
            fixture.environments = environments
            await mount()
            expect(section("advanced")).toBeNull()
            expect(section("permissions")).not.toBeNull()
            expect(writes).not.toHaveBeenCalled()
        },
    )

    it("opens the Advanced view from its row, and on a remote request", async () => {
        fixture.revision = "saved-revision"
        await mount()
        await click(section("advanced")!.querySelector("button"))
        await act(async () => store.set(openAgentConfigSectionAtom, "advanced"))
        expect(fixture.opened).toEqual(["agent.advanced", "agent.advanced"])
        expect(writes).not.toHaveBeenCalled()
    })

    it("keeps one order: Secrets before Permissions, Advanced last", async () => {
        fixture.revision = "saved-revision"
        await mount()
        const keys = [...host.querySelectorAll<HTMLElement>("[data-config-section]")].map(
            (node) => node.dataset.configSection,
        )
        expect(keys.indexOf("secrets")).toBeGreaterThan(-1)
        expect(keys.indexOf("secrets")).toBeLessThan(keys.indexOf("permissions"))
        expect(keys.at(-1)).toBe("advanced")
    })

    it("keeps the MCP servers section with an error while the harness catalog is not there", async () => {
        const onRetry = vi.fn()
        const withMcp: SchemaProperty = {
            type: "object",
            properties: {
                harness: {
                    type: "object",
                    properties: {kind: {type: "string", "x-ag-harness-ref": "harnesses"}},
                },
                mcps: {type: "array"},
            },
        }
        fixture.revision = "saved-revision"
        fixture.catalogFailure = {retrying: false, onRetry}
        await mount(saved(), {schema: withMcp})
        expect(section("mcp")!.textContent).toContain("Could not load MCP servers")
        await click(
            [...section("mcp")!.querySelectorAll("button")].find(
                (button) => button.textContent === "Retry",
            ),
        )
        expect(onRetry).toHaveBeenCalledOnce()
        // The schema has no such field: no section, whatever the catalog says.
        await mount()
        expect(section("mcp")).toBeNull()
    })

    it("does not normalize an invalid sandbox on a disabled surface", async () => {
        await mount({...saved(), sandbox: {...saved().sandbox, kind: "removed"}}, {disabled: true})
        expect(writes).not.toHaveBeenCalled()
        expect((live.sandbox as {kind: string}).kind).toBe("removed")
    })

    it("normalizes only once and preserves the sandbox rules", async () => {
        await mount({...saved(), sandbox: {...saved().sandbox, kind: "removed"}})
        expect(writes).toHaveBeenCalledTimes(1)
        expect((live.sandbox as {kind: string}).kind).toBe("local")
        expectRules()
    })
})
