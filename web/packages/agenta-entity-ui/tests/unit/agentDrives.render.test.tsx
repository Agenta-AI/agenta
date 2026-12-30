/**
 * The Drives section of the agent configuration and "Attach a volume": the home row, a read-only
 * row, a drive that is not available, the 8-drive limit, and the draft `drives` after an attach,
 * an access change and a remove, also for a configuration without a `drives` list.
 */
import {act, createElement} from "react"

import {ListGroup} from "@agenta/ui/composed"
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
        projectMounts: [] as Record<string, unknown>[],
        linked: [] as {slug: string; access: string; mount: Record<string, unknown>}[],
        visibility: "project" as "project" | "private",
        homeMount: null as Record<string, unknown> | null,
        isError: false,
        /** Whether the agents' names are still loading. */
        agentPending: false,
        refetchMounts: vi.fn(),
        created: null as Record<string, unknown> | null,
    },
}))

vi.mock(
    "../../src/DrillInView/SchemaControls/agentTemplate/useAgentConfigWriter",
    async (original) => ({
        ...(await original<object>()),
        useAgentConfigWriter: () => writer,
    }),
)
vi.mock("@agenta/entities/drive", async (original) => {
    const {atom} = await import("jotai")
    const actual = await original<typeof import("@agenta/entities/drive")>()
    // One atom each, as the real families return: a new atom per render would render forever.
    const drivesState = atom(() => ({
        homeMount: fx.homeMount,
        homeSlug: null,
        entries: [],
        otherDrives: [],
        linked: fx.linked,
        isPending: false,
        isFetching: false,
        isError: fx.isError,
        refetch: () => {},
    }))
    const projectMounts = atom(() => ({
        data: fx.projectMounts,
        isPending: false,
        isFetching: false,
        errorUpdateCount: fx.projectMounts ? 0 : 1,
        refetch: fx.refetchMounts,
    }))
    return {
        ...actual,
        agentDrivesStateForParameters: () => drivesState,
        projectMountsQueryAtom: projectMounts,
        createMount: async () => fx.created,
    }
})
vi.mock("@agenta/entities/sharing", async (original) => {
    const {atom} = await import("jotai")
    const sharing = atom(() => ({data: {sharing: {policy: {visibility: fx.visibility}}}}))
    return {
        ...(await original<object>()),
        agentSharingQueryAtomFamily: () => sharing,
    }
})
vi.mock("@agenta/entities/workflow", async (original) => {
    const {atom} = await import("jotai")
    const actual = await original<typeof import("@agenta/entities/workflow")>()
    const workflowId = atom("wf-1")
    const agentName = atom(() => (fx.agentPending ? null : "Docs Reviewer"))
    const agentQuery = atom(() => ({isPending: fx.agentPending}))
    return {
        ...actual,
        workflowArtifactQueryAtomFamily: () => agentQuery,
        workflowMolecule: {
            ...actual.workflowMolecule,
            selectors: {
                ...actual.workflowMolecule.selectors,
                workflowId: () => workflowId,
                artifactName: () => agentName,
            },
        },
    }
})
vi.mock("@agenta/editor/drill-in", async (original) => ({
    ...(await original<object>()),
    useDrillInUI: () => ({permissions: {canEditSecrets: true, canEditMounts: true}}),
}))

import {
    drivesSection,
    type AgentDriveRows,
} from "../../src/DrillInView/SchemaControls/agentTemplate/sections/DrivesSection"
import {driveAttachView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/driveAttachView"

import {
    byText,
    change,
    click,
    findByText,
    findCurrentCrumb,
    isOff,
    keyDown,
    waitFor,
} from "./domHelpers"

beforeAll(async () => {
    await import("../../src/DrillInView/SchemaControls/agentTemplate/views/DriveAttachViewBody")
}, 60_000)

class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}
globalThis.ResizeObserver ??= StubResizeObserver as unknown as typeof ResizeObserver

const AGENT: ViewTarget = {kind: "agent_draft", revisionId: "rev-1"}

const mountOf = (slug: string, name: string, visibility: "project" | "private" = "project") => ({
    id: `m-${slug}`,
    slug,
    name,
    access: {visibility, owner_user_id: null},
})
const home = mountOf("docs-qa-files", "Docs Q&A", "private")
const priceLists = mountOf("price-lists", "Price lists")
const research = mountOf("research-notes", "Research notes")
const launch = mountOf("launch-notes", "Launch notes", "private")
// Another agent's own drive: it goes by its agent's name, not its stored "default".
const reviewerFiles = {...mountOf("reviewer-files", "default"), agent_id: "ag-1"}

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
/** `title` is the view's crumb: the drive's name when a listed drive opens it. */
const openAttach = async (params: {slug?: string}, title = "Attach a volume") => {
    await mount(
        <PaneShell layout={{kind: "page"}}>
            <ViewStackHost rootTitle="Agent">
                <Opener view={driveAttachView} params={params} target={AGENT} />
            </ViewStackHost>
        </PaneShell>,
    )
    await click(byText("open"))
    await findCurrentCrumb(title)
}
const button = (label: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === label)
const driveSelect = () => document.querySelector("#agent-drive-attach-drive")!
const options = async () => {
    await keyDown(driveSelect(), "ArrowDown")
    return [...document.querySelectorAll('[role="option"]')].map((node) => node.textContent)
}

beforeEach(() => {
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})
    Element.prototype.scrollIntoView = vi.fn()
    Element.prototype.hasPointerCapture = () => false
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    writer.agent = {
        drives: [
            {slug: "docs-qa-files", access: "read-write"},
            {slug: "price-lists", access: "read"},
        ],
        home_drive: "docs-qa-files",
    }
    writer.readOnly = false
    writer.update = vi.fn((next) => {
        writer.agent = next(writer.agent)
        return true
    })
    fx.linked = [
        {slug: "docs-qa-files", access: "read-write", mount: home},
        {slug: "price-lists", access: "read", mount: priceLists},
    ]
    fx.projectMounts = [home, priceLists, research, launch]
    fx.visibility = "project"
    fx.homeMount = null
    fx.isError = false
    fx.agentPending = false
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ""
})

const rows = (list: AgentDriveRows["rows"]): AgentDriveRows => ({
    rows: list,
    loading: false,
    legacyHomeSlug: null,
    failure: null,
})

describe("Drives section rows", () => {
    const renderBody = async (drives: AgentDriveRows) => {
        const openAttach = vi.fn()
        const removeDrive = vi.fn()
        const section = drivesSection({
            revisionId: "rev-1",
            drives,
            openAttach,
            removeDrive,
            onPhone: false,
        })
        if (!section) throw new Error("no section")
        await mount(
            <ListGroup aria-label="Volumes" foldKey={section.foldKey}>
                {section.content}
            </ListGroup>,
        )
        return {openAttach, removeDrive}
    }

    it("a failed read is an error with Retry, not the empty line", async () => {
        const onRetry = vi.fn()
        await renderBody({...rows([]), failure: {retrying: false, onRetry}})
        expect(document.body.textContent).toContain("Could not load volumes")
        expect(document.body.textContent).not.toContain("Keep the agent's files")
        await click(byText("Retry"))
        expect(onRetry).toHaveBeenCalledTimes(1)
    })

    it("shows the home row with no remove and no open", async () => {
        const {openAttach} = await renderBody(
            rows([
                {
                    slug: "docs-qa-files",
                    access: "read-write",
                    home: true,
                    mount: home,
                    name: "Docs Q&A",
                    missing: false,
                },
            ]),
        )
        expect(host.textContent).toContain("Docs Q&A")
        expect(host.querySelector('[aria-label="Remove Docs Q&A"]')).toBeNull()
        expect(host.querySelector("button")).toBeNull()
        expect(openAttach).not.toHaveBeenCalled()
    })

    it("opens a listed volume, and its bin asks first", async () => {
        const {openAttach, removeDrive} = await renderBody(
            rows([
                {
                    slug: "price-lists",
                    access: "read",
                    home: false,
                    mount: priceLists,
                    name: "Price lists",
                    missing: false,
                },
            ]),
        )
        await click(host.querySelector("[data-group-row] button"))
        expect(openAttach).toHaveBeenCalledWith("price-lists")
        await click(host.querySelector('[aria-label="Remove Price lists"]'))
        await findByText("The volume stays in the project.")
        await click(button("Remove"))
        expect(removeDrive).toHaveBeenCalledWith("price-lists")
    })

    it("shows a drive that is not available by its slug, with a remove", async () => {
        const {removeDrive} = await renderBody(
            rows([
                {
                    slug: "old-notes",
                    access: "read",
                    home: false,
                    mount: null,
                    name: "old-notes",
                    missing: true,
                },
            ]),
        )
        expect(host.textContent).toContain("old-notes")
        expect(host.textContent).toContain("Not available")
        await click(host.querySelector('[aria-label="Remove old-notes"]'))
        await click(button("Remove"))
        expect(removeDrive).toHaveBeenCalledWith("old-notes")
    })

    it("disables Attach a drive at 8 drives", async () => {
        const eight = Array.from({length: 8}, (_, i) => ({
            slug: `d${i}`,
            access: "read" as const,
            home: false,
            mount: null,
            name: `d${i}`,
            missing: false,
        }))
        const add = (onPhone: boolean) => {
            const section = drivesSection({
                revisionId: "rev-1",
                drives: rows(eight),
                openAttach: vi.fn(),
                removeDrive: vi.fn(),
                onPhone,
            })
            if (!section) throw new Error("no section")
            return section.add
        }
        expect(add(false)?.disabledReason).toBe("An agent can have up to 8 volumes.")
        // A phone hides its button.
        expect(add(true)).toBeUndefined()
    })
})

describe("Attach a volume", () => {
    it("a failed read is an error with Retry, not an empty list", async () => {
        Object.assign(fx, {projectMounts: undefined})
        await openAttach({})
        await findByText("Could not load volumes")
        expect(document.querySelector("#agent-drive-attach-drive")).toBeNull()
        await click(document.querySelector('[role="alert"] button'))
        expect(fx.refetchMounts).toHaveBeenCalled()
    })

    it("offers the volumes the agent does not list yet, then Create new volume", async () => {
        await openAttach({})
        expect(await options()).toEqual(["Research notes", "Create new volume"])
    })

    it("shows a skeleton in place of the drive list until agents' names load", async () => {
        fx.projectMounts = [home, priceLists, research, reviewerFiles]
        fx.agentPending = true
        await openAttach({})
        expect(document.querySelector("#agent-drive-attach-drive")).toBeNull()
        expect(document.querySelector('[role="status"][aria-busy]')).toBeTruthy()
    })

    it("lists an agent's drive by its agent's name once it loads", async () => {
        fx.projectMounts = [home, priceLists, research, reviewerFiles]
        await openAttach({})
        expect(await options()).toEqual(["Research notes", "Docs Reviewer", "Create new volume"])
    })

    it("also lists private drives for a private agent", async () => {
        fx.visibility = "private"
        await openAttach({})
        expect(await options()).toEqual([
            "Research notes",
            "Launch notesOnly me",
            "Create new volume",
        ])
    })

    it("writes the picked drive and access into the draft drives", async () => {
        await openAttach({})
        await keyDown(driveSelect(), "ArrowDown")
        await click(
            [...document.querySelectorAll('[role="option"]')].find((node) =>
                node.textContent?.startsWith("Research notes"),
            ),
        )
        await click(byText("Read and write"))
        await click(button("Attach"))
        await waitFor(() =>
            expect(writer.agent.drives).toEqual([
                {slug: "docs-qa-files", access: "read-write"},
                {slug: "price-lists", access: "read"},
                {slug: "research-notes", access: "read-write"},
            ]),
        )
        expect(writer.agent.home_drive).toBe("docs-qa-files")
    })

    it("changes the access of a listed drive, and removes it", async () => {
        await openAttach({slug: "price-lists"}, "Price lists")
        expect((driveSelect() as HTMLButtonElement).disabled).toBe(true)
        // Off until the access changes.
        expect(isOff(button("Save"))).toBe(true)
        await click(byText("Read and write"))
        await click(button("Save"))
        await waitFor(() =>
            expect(writer.agent.drives).toEqual([
                {slug: "docs-qa-files", access: "read-write"},
                {slug: "price-lists", access: "read-write"},
            ]),
        )

        await openAttach({slug: "price-lists"}, "Price lists")
        const menu = await findByText("", 'button[aria-label="More actions"]')
        await act(async () => {
            menu.dispatchEvent(new MouseEvent("pointerdown", {bubbles: true, button: 0}))
        })
        await click(await findByText("Remove from agent"))
        await click(button("Remove"))
        await waitFor(() =>
            expect(writer.agent.drives).toEqual([{slug: "docs-qa-files", access: "read-write"}]),
        )
    })

    it("shows a new volume's name before the project's list has it", async () => {
        fx.created = {id: "m-new", slug: "contracts", name: "Contracts"}
        await openAttach({})
        await keyDown(driveSelect(), "ArrowDown")
        await click(
            [...document.querySelectorAll('[role="option"]')].find(
                (node) => node.textContent === "Create new volume",
            ),
        )
        await change(await findByText("", '[role="dialog"] input'), "Contracts")
        await click(
            [...document.querySelectorAll('[role="dialog"] button')].find(
                (node) => node.textContent === "Create volume",
            ),
        )
        await waitFor(() => expect(driveSelect()?.textContent).toBe("Contracts"))
        await click(button("Attach"))
        await waitFor(() =>
            expect(writer.agent.drives).toContainEqual({slug: "contracts", access: "read"}),
        )
    })

    it("the new volume form takes the focus from the closing list, and gives it back to the field", async () => {
        await openAttach({})
        await act(async () => (driveSelect() as HTMLElement).focus())
        await keyDown(driveSelect(), "ArrowDown")
        await click(
            [...document.querySelectorAll('[role="option"]')].find(
                (node) => node.textContent === "Create new volume",
            ),
        )
        const name = await findByText("", '[role="dialog"] input')
        // The closed list gives its focus back a moment later.
        await act(async () => new Promise((resolve) => setTimeout(resolve, 50)))
        expect(document.activeElement).toBe(name)
        await click(
            [...document.querySelectorAll('[role="dialog"] button')].find(
                (node) => node.textContent === "Cancel",
            ),
        )
        await waitFor(() => expect(document.activeElement).toBe(driveSelect()))
    })

    describe("for a configuration without a drives list", () => {
        const pickResearch = async () => {
            await openAttach({})
            await keyDown(driveSelect(), "ArrowDown")
            await click(
                [...document.querySelectorAll('[role="option"]')].find((node) =>
                    node.textContent?.startsWith("Research notes"),
                ),
            )
        }
        beforeEach(() => {
            writer.agent = {}
            fx.linked = []
        })

        it("keeps the home drive first and names it home_drive", async () => {
            fx.homeMount = home
            await pickResearch()
            await click(button("Attach"))
            await waitFor(() =>
                expect(writer.agent.drives).toEqual([
                    {slug: "docs-qa-files", access: "read-write"},
                    {slug: "research-notes", access: "read"},
                ]),
            )
            expect(writer.agent.home_drive).toBe("docs-qa-files")
        })

        it("blocks Attach while the home drive lookup failed", async () => {
            fx.isError = true
            await pickResearch()
            expect(isOff(button("Attach"))).toBe(true)
            expect(writer.update).not.toHaveBeenCalled()
        })
    })
})
