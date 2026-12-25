/**
 * Subagents: "Add subagents" adds and removes with one click and says when agents could not load;
 * the subagent view saves only the description, removes by key with Undo, and shows the removed
 * state and the configuration load error.
 */
import {act, createElement, useMemo} from "react"

import {DrillInUIProvider, type WorkflowReferenceBridge} from "@agenta/editor/drill-in"
import {ListGroup} from "@agenta/ui/composed"
import {PaneShell} from "@agenta/ui/pane"
import {ViewStackHost, useViewStack, type ViewDef, type ViewTarget} from "@agenta/ui/view-stack"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {atom, createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest"

import {subagentsSection} from "../../src/DrillInView/SchemaControls/agentTemplate/sections/SubagentsSection"
import {
    findSubagentIndex,
    restoreSubagents,
    subagentItemRef,
    takeSubagents,
    uniqueSlugRef,
} from "../../src/DrillInView/SchemaControls/agentTemplate/subagentReference"
import {subagentAddView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/subagentAddView"
import {subagentView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/subagentView"

import {byText, change, click, findByText, findCurrentCrumb, waitFor} from "./domHelpers"

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
}

const {writer, listeners} = vi.hoisted(() => ({
    listeners: new Set<() => void>(),
    writer: {
        agent: {} as Record<string, unknown>,
        schema: null,
        revisionId: "rev-1",
        readOnly: false,
        update: null as unknown as (
            next: (agent: Record<string, unknown>) => Record<string, unknown>,
        ) => boolean,
        save: async (
            next: (agent: Record<string, unknown>) => Record<string, unknown>,
        ): Promise<boolean> => writer.update(next),
    },
}))

// A writer that renders again on each write, as the real draft atom does.
vi.mock(
    "../../src/DrillInView/SchemaControls/agentTemplate/useAgentConfigWriter",
    async (original) => {
        const {useSyncExternalStore} = await import("react")
        const subscribe = (listener: () => void) => {
            listeners.add(listener)
            return () => void listeners.delete(listener)
        }
        return {
            ...(await original<object>()),
            useAgentConfigWriter: () => {
                useSyncExternalStore(subscribe, () => writer.agent)
                return writer
            },
        }
    },
)

// Names come from the workflow artifacts: only "Email writer" (wf-email) resolves here; icons do not.
const empty = atom("")
const currentName = atom("Email writer")
const nameOf = (workflowId: string) => (workflowId === "wf-email" ? currentName : empty)
const noIcon = atom(null)
const loaded = atom({isPending: false})
vi.mock("@agenta/entities/workflow", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/workflow")>()),
    agentIconAtomFamily: () => noIcon,
    workflowArtifactQueryAtomFamily: () => loaded,
    workflowMolecule: {
        selectors: {artifactName: (id: string) => nameOf(id), workflowId: () => empty},
    },
}))

const AGENT: ViewTarget = {kind: "agent_draft", revisionId: "rev-1"}

const AGENTS = [
    {id: "wf-email", slug: "email-writer", name: "Email writer", description: "Writes emails"},
    {id: "wf-lead", slug: "lead-finder", name: "Lead finder", description: "Finds leads"},
    {id: "wf-week", slug: "weekly-report", name: "Weekly report", description: ""},
]

const retries = {catalog: 0, detail: 0, list: 0}
/** Every slug set the catalog was asked for: one set is one cached batch. */
const catalogKeys = new Set<string>()

const bridge = (
    options: {failedSlugs?: string[]; detailFailed?: boolean; listFailed?: boolean} = {},
) =>
    ({
        enabled: true,
        workflows: options.listFailed ? [] : AGENTS,
        workflowsLoading: false,
        workflowsFailure: options.listFailed
            ? {retrying: false, onRetry: () => void (retries.list += 1)}
            : null,
        activate: () => undefined,
        resolveInputSchema: async () => ({type: "object", properties: {q: {type: "string"}}}),
        // Stable per set of slugs, as the real query atoms are.
        useWorkflowReferenceCatalog: (slugs: string[]) => {
            const key = [...slugs].sort().join("\n")
            catalogKeys.add(key)
            return useMemo(
                () => ({
                    bySlug: Object.fromEntries(
                        slugs
                            .filter((slug) => !options.failedSlugs?.includes(slug))
                            .map((slug) => [
                                slug,
                                {
                                    type: "agent",
                                    workflowId: AGENTS.find((agent) => agent.slug === slug)?.id,
                                    integrations: [],
                                },
                            ]),
                    ),
                    failedSlugs: slugs.filter((slug) => options.failedSlugs?.includes(slug)),
                    loading: false,
                    retry: () => void (retries.catalog += 1),
                }),
                [key],
            )
        },
        useSubagentDetail: () => ({
            detail: options.detailFailed
                ? null
                : {model: "gpt-5.5-mini", integrations: [], skills: ["cold-email"]},
            loading: false,
            failed: Boolean(options.detailFailed),
            retry: () => void (retries.detail += 1),
        }),
    }) as unknown as WorkflowReferenceBridge

const Opener = <P,>({view, params}: {view: ViewDef<P>; params: P}) => {
    const stack = useViewStack()
    return <button onClick={() => void stack.open(view, params, AGENT)}>open</button>
}

const FIELD = "#agent-subagent-description"

/** Radix opens a menu on pointerdown. */
const removeInMenu = async () => {
    const trigger = await findByText("", 'button[aria-label="More actions"]')
    await act(async () => {
        trigger.dispatchEvent(new MouseEvent("pointerdown", {bubbles: true, button: 0}))
    })
    await click(await findByText("Remove from agent"))
}

let root: Root
let host: HTMLDivElement

const openIn = async <P,>(
    view: ViewDef<P>,
    params: P,
    workflowReference: WorkflowReferenceBridge | null = bridge(),
) => {
    await act(async () =>
        root.render(
            <QueryClientProvider client={new QueryClient()}>
                <Provider store={createStore()}>
                    <DrillInUIProvider
                        components={{workflowReference: workflowReference ?? undefined}}
                    >
                        <PaneShell layout={{kind: "page"}}>
                            <ViewStackHost rootTitle="Agent">
                                {createElement(Opener<P>, {view, params})}
                            </ViewStackHost>
                        </PaneShell>
                    </DrillInUIProvider>
                </Provider>
            </QueryClientProvider>,
        ),
    )
    await click(byText("open"))
}

const tools = () => (writer.agent.tools as Record<string, unknown>[]) ?? []
const reference = (slug: string, description = "") => ({
    type: "reference",
    ref_by: "variant",
    slug,
    description,
    input_schema: {type: "object", properties: {}},
})
const integration = {
    type: "gateway_connection",
    connection: {provider: "composio", integration: "gmail", slug: "gmail"},
}

// The view bodies load lazily; loading them once here keeps each test inside its time limit.
beforeAll(async () => {
    await import("../../src/DrillInView/SchemaControls/agentTemplate/views/SubagentAddViewBody")
    await import("../../src/DrillInView/SchemaControls/agentTemplate/views/SubagentViewBody")
}, 300_000)

beforeEach(() => {
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    writer.agent = {tools: [reference("email-writer", "Writes a first email")]}
    writer.readOnly = false
    writer.update = vi.fn((next) => {
        writer.agent = next(writer.agent)
        listeners.forEach((listener) => listener())
        return true
    })
    retries.catalog = 0
    retries.detail = 0
    retries.list = 0
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ""
})

describe("Add subagents view", () => {
    it("adds an agent with one click and removes it from the added row's bin", async () => {
        await openIn(subagentAddView, {})
        await findCurrentCrumb("Add subagents")
        await click(await findByText("Lead finder"))
        await waitFor(() =>
            expect(tools().map((tool) => tool.slug)).toEqual(["email-writer", "lead-finder"]),
        )
        // The added row says so; the schema came from the agent's latest revision.
        expect(tools()[1].input_schema).toEqual({type: "object", properties: {q: {type: "string"}}})
        expect(tools()[1].name).toBeUndefined()
        // The row moves under "On this agent", with a bin.
        await click(await findByText("", 'button[aria-label="Remove Lead finder"]'))
        await waitFor(() => expect(tools().map((tool) => tool.slug)).toEqual(["email-writer"]))
        // A picker: no Save (the header's back leaves).
        expect(byText("Save")).toBeUndefined()
    })

    it("adding with the keyboard keeps the focus in the view", async () => {
        await openIn(subagentAddView, {})
        await findCurrentCrumb("Add subagents")
        await findByText("Lead finder")
        for (;;) {
            const add = document.querySelector<HTMLElement>('button[aria-label^="Add "]')
            if (!add) break
            const label = add.getAttribute("aria-label")
            await act(async () => add.focus())
            await click(add)
            await waitFor(() =>
                expect(document.querySelector(`button[aria-label="${label}"]`)).toBeNull(),
            )
            await waitFor(() =>
                expect(document.activeElement?.closest("[data-group-row]")).toBeTruthy(),
            )
        }
    })

    it("a failed agent list is an error with Retry, not No agents yet", async () => {
        await openIn(subagentAddView, {}, bridge({listFailed: true}))
        await findByText("Could not load agents.")
        expect(byText("No agents yet")).toBeUndefined()
        await click(byText("Retry"))
        expect(retries.list).toBe(1)
    })

    it("says how many agents could not load, and Retry loads again", async () => {
        await openIn(subagentAddView, {}, bridge({failedSlugs: ["weekly-report"]}))
        await findByText("Could not load 1 agent.")
        expect(byText("Weekly report")).toBeUndefined()
        expect(byText("On this agent", "h3")).toBeTruthy()
        await click(byText("Retry"))
        expect(retries.catalog).toBe(1)
    })
})

describe("a failed add", () => {
    it("says so, frees the row, and Retry adds the agent", async () => {
        // The first write is lost (the configuration has not loaded).
        vi.mocked(writer.update).mockReturnValueOnce(false)
        await openIn(subagentAddView, {})
        await findCurrentCrumb("Add subagents")
        await click(await findByText("Lead finder"))
        await findByText("Could not add Lead finder.")
        expect(tools()).toHaveLength(1)
        await click(byText("Retry"))
        await waitFor(() => expect(tools()).toHaveLength(2))
        await waitFor(() => expect(byText("Could not add Lead finder.")).toBeUndefined())
    })
})

describe("Subagent view", () => {
    const item = {list: "tools", key: "email-writer"}

    it("has its title, description and remove in a host with no workflow bridge", async () => {
        await openIn(subagentView, {item}, null)
        await findCurrentCrumb("email-writer")
        await findByText("", FIELD)
        await removeInMenu()
        expect(tools()).toEqual([])
    })

    it("Save writes only the description and goes back; Cancel writes nothing", async () => {
        await openIn(subagentView, {item})
        const field = await findByText("", FIELD)
        await change(field, "Writes a short first email")
        await click(byText("Save"))
        expect(tools()).toEqual([reference("email-writer", "Writes a short first email")])
        await waitFor(() => expect(document.querySelector(FIELD)).toBeNull())

        await click(byText("open"))
        await change(await findByText("", FIELD), "changed")
        await click(byText("Cancel"))
        expect(writer.update).toHaveBeenCalledTimes(1)
    })

    it("removes by key after the list changed under the view, and Undo keeps the other edits", async () => {
        await openIn(subagentView, {item})
        await findByText("", FIELD)
        // A builder save puts other entries in front of the subagent.
        writer.agent = {tools: [integration, reference("lead-finder"), ...tools()]}
        await removeInMenu()
        const left = ["gateway_connection", "lead-finder"]
        const kinds = () => tools().map((tool) => tool.slug ?? tool.type)
        await waitFor(() => expect(kinds()).toEqual(left))
        await waitFor(() => expect(document.querySelector(FIELD)).toBeNull())
        // The view is gone; its Undo still works, on the configuration as it is now.
        await act(async () =>
            writer.update((agent) => ({...agent, tools: [...tools(), reference("weekly-report")]})),
        )
        await click(await findByText("Undo"))
        expect(kinds()).toEqual([...left, "email-writer", "weekly-report"])
    })

    it("keeps its entry when a write drops the legacy name that keyed it", async () => {
        const legacy = {...reference("lead-finder", "Finds leads"), name: "Leads"}
        writer.agent = {tools: [legacy]}
        await openIn(subagentView, {item: subagentItemRef(legacy, [legacy])!})
        await findByText("", FIELD)
        // A save of this entry elsewhere drops the copied name, so the engine key becomes the slug.
        await act(async () =>
            writer.update(() => ({tools: [reference("lead-finder", "Finds leads")]})),
        )
        expect(document.querySelector(FIELD)).not.toBeNull()
        expect(byText("This subagent is no longer in the agent.")).toBeUndefined()
    })

    it("shows the removed state when the subagent left the agent", async () => {
        writer.agent = {tools: [reference("lead-finder")]}
        await openIn(subagentView, {item})
        await findByText("This subagent is no longer in the agent.")
        expect(byText("Save")).toBeUndefined()
    })

    it("keeps the description editable when the configuration cannot load", async () => {
        await openIn(subagentView, {item}, bridge({detailFailed: true}))
        await findByText("Could not load this agent's configuration.")
        expect(document.querySelector(FIELD)?.hasAttribute("disabled")).toBe(false)
        await click(byText("Retry"))
        expect(retries.detail).toBe(1)
    })
})

describe("Subagents section", () => {
    it("a row shows the agent's current name, and its bin removes that entry", async () => {
        catalogKeys.clear()
        const tool = reference("email-writer")
        const other = reference("lead-finder")
        writer.agent = {tools: [tool, other]}
        const section = subagentsSection({
            hasTools: true,
            openAddSubagents: undefined,
            workflowReference: bridge(),
            subagentTools: [
                {item: tool, index: 0},
                {item: other, index: 1},
            ],
            openSubagent: () => undefined,
            toolStatusFor: () => undefined,
        })
        if (!section) throw new Error("no section")
        await act(async () =>
            root.render(
                <QueryClientProvider client={new QueryClient()}>
                    <Provider store={createStore()}>
                        <ListGroup aria-label="Subagents" foldKey={section.foldKey}>
                            {section.content}
                        </ListGroup>
                    </Provider>
                </QueryClientProvider>,
            ),
        )
        await click(await findByText("", 'button[aria-label="Remove Email writer"]'))
        expect(tools()).toEqual([other])
        // One cached batch for all rows, not a request per row.
        expect([...catalogKeys]).toEqual(["email-writer\nlead-finder"])
    })
})

describe("two legacy subagents with the same copied name", () => {
    const us = {...reference("support-us", "US"), name: "Support"}
    const eu = {...reference("support-eu", "EU"), name: "Support"}

    it("are addressed by slug, so the second one never touches the first", async () => {
        const tools = [us, eu]
        expect(subagentItemRef(eu, tools)).toEqual({list: "tools", key: "@slug:support-eu"})
        expect(findSubagentIndex(tools, subagentItemRef(eu, tools)!)).toBe(1)
        // The engine key alone is ambiguous here, so it addresses nothing.
        expect(findSubagentIndex(tools, {list: "tools", key: "Support"})).toBe(-1)
        // A slug address is never read as a name, even when another entry is named like it.
        const namedLikeSlug = {...reference("other"), name: "support-eu"}
        const withClash = [us, eu, namedLikeSlug]
        expect(findSubagentIndex(withClash, subagentItemRef(eu, withClash)!)).toBe(1)
        expect(findSubagentIndex(withClash, {list: "tools", key: "support-eu"})).toBe(2)
    })

    it("open, save and remove the second one only", async () => {
        writer.agent = {tools: [us, eu]}
        await openIn(subagentView, {item: subagentItemRef(eu, [us, eu])!})
        const field = await findByText("", FIELD)
        expect((field as HTMLTextAreaElement).value).toBe("EU")
        await change(field, "Europe")
        await click(byText("Save"))
        expect(tools().map((tool) => [tool.slug, tool.description])).toEqual([
            ["support-us", "US"],
            ["support-eu", "Europe"],
        ])
        await click(byText("open"))
        await findByText("", FIELD)
        await removeInMenu()
        expect(tools().map((tool) => tool.slug)).toEqual(["support-us"])
    })
})

describe("two legacy subagents with the same slug and different copied names", () => {
    const v1 = {...reference("support", "First"), name: "Support v1"}
    const v2 = {...reference("support", "Second"), name: "Support v2"}

    it("keep their name addresses, since the slug names neither one", () => {
        expect(uniqueSlugRef(v2, [v1, v2])).toBeNull()
        expect(uniqueSlugRef(v2, [v2])).toEqual({list: "tools", key: "@slug:support"})
    })

    it("open and save the second one only", async () => {
        writer.agent = {tools: [v1, v2]}
        await openIn(subagentView, {item: subagentItemRef(v2, [v1, v2])!})
        const field = await findByText("", FIELD)
        expect((field as HTMLTextAreaElement).value).toBe("Second")
        await change(field, "Changed")
        await click(byText("Save"))
        expect(tools().map((tool) => tool.description)).toEqual(["First", "Changed"])
        // The copied name stays, so both entries can still be opened after a save.
        expect(tools().map((tool) => tool.name)).toEqual(["Support v1", "Support v2"])
    })

    it("remove the second one only", async () => {
        writer.agent = {tools: [v1, v2]}
        await openIn(subagentView, {item: subagentItemRef(v2, [v1, v2])!})
        await findByText("", FIELD)
        await removeInMenu()
        expect(tools().map((tool) => tool.description)).toEqual(["First"])
    })
})

describe("subagent keys", () => {
    it("use the engine's key: the entry name, else the slug", () => {
        expect(subagentItemRef(reference("lead-finder"), [])).toEqual({
            list: "tools",
            key: "lead-finder",
        })
        expect(subagentItemRef({...reference("lead-finder"), name: "Leads"}, [])).toEqual({
            list: "tools",
            key: "Leads",
        })
        expect(subagentItemRef(integration, [])).toBeNull()
    })
})

describe("remove and undo", () => {
    const [a, b, c] = ["a", "b", "c"].map((slug) => reference(slug))

    it("puts the entry back in its place, or last when the list got shorter", () => {
        const {tools: left, removed} = takeSubagents([a, b, c], {kind: "entry", tool: b})
        expect(left).toEqual([a, c])
        expect(restoreSubagents(left, removed)).toEqual([a, b, c])
        expect(restoreSubagents([], removed)).toEqual([b])
    })

    it("takes one of two identical entries, and every entry of a slug", () => {
        expect(takeSubagents([a, a, b], {kind: "entry", tool: a}).tools).toEqual([a, b])
        const second = {...a, name: "Second"}
        const bySlug = takeSubagents([a, b, second], {kind: "slug", slug: "a"})
        expect(bySlug.tools).toEqual([b])
        expect(restoreSubagents(bySlug.tools, bySlug.removed)).toEqual([a, b, second])
    })

    it("makes no duplicate of an agent that the person added again", () => {
        const {tools: left, removed} = takeSubagents([a, b], {kind: "entry", tool: a})
        const again = [...left, reference("a", "added again")]
        expect(restoreSubagents(again, removed)).toEqual(again)
    })
})
