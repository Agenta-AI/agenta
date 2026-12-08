/**
 * The Drives section of the agent configuration and "Attach a volume": the home row, a read-only
 * row, a drive that is not available, the 8-drive limit, and the draft `drives` after an attach,
 * an access change and a remove, also for a configuration without a `drives` list.
 */
import {act, createElement} from "react"

import {
    ViewFormActions,
    ViewStackHost,
    useViewStack,
    type ViewChromeProps,
    type ViewDef,
    type ViewTarget,
} from "@agenta/ui/view-stack"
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
        ) => void,
    },
    fx: {
        projectMounts: [] as Record<string, unknown>[],
        linked: [] as {slug: string; access: string; mount: Record<string, unknown>}[],
        visibility: "project" as "project" | "private",
        homeMount: null as Record<string, unknown> | null,
        isError: false,
        /** Whether the agents' names are still loading. */
        agentPending: false,
        /** The container's config scope; null for an agent with no scope. */
        scope: null as {isOwnedDrive: (slug: string) => boolean} | null,
    },
}))

vi.mock(
    "../../src/DrillInView/SchemaControls/agentTemplate/agentConfigScope",
    async (original) => ({
        ...(await original<object>()),
        useAgentConfigScope: () => fx.scope,
    }),
)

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
    const projectMounts = atom(() => ({data: fx.projectMounts, isPending: false}))
    return {
        ...actual,
        agentDrivesStateForParameters: () => drivesState,
        projectMountsQueryAtom: projectMounts,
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
    DrivesSectionBody,
    drivesSection,
    type AgentDriveRows,
} from "../../src/DrillInView/SchemaControls/agentTemplate/sections/DrivesSection"
import {driveAttachView} from "../../src/DrillInView/SchemaControls/agentTemplate/views/driveAttachView"

import {byText, click, findByText, keyDown, waitFor} from "./domHelpers"

beforeAll(async () => {
    await import("../../src/DrillInView/SchemaControls/agentTemplate/views/DriveAttachViewBody")
}, 60_000)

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

const Chrome = ({crumbs, children, ...actions}: ViewChromeProps) => (
    <div>
        <nav>
            {crumbs.map((crumb, i) => (
                <span key={i}>{`here:${crumb.title}`}</span>
            ))}
        </nav>
        {children}
        <ViewFormActions {...actions} startRef={actions.footerStartRef} />
    </div>
)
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
        <ViewStackHost chrome={Chrome} rootTitle="Agent">
            <Opener view={driveAttachView} params={params} target={AGENT} />
        </ViewStackHost>,
    )
    await click(byText("open"))
    await findByText(`here:${title}`)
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
    fx.scope = null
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
})

describe("Drives section rows", () => {
    const renderBody = async (drives: AgentDriveRows) => {
        const openAttach = vi.fn()
        const removeDrive = vi.fn()
        await mount(
            <DrivesSectionBody drives={drives} openAttach={openAttach} removeDrive={removeDrive} />,
        )
        return {openAttach, removeDrive}
    }

    it("shows the home row with its path and the house, with no remove and no open", async () => {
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
        expect(host.textContent).toContain("agent-files/")
        expect(host.querySelector('[aria-label="Home"]')).toBeTruthy()
        expect(host.querySelector('[aria-label="Remove Docs Q&A"]')).toBeNull()
        expect(host.querySelector('[role="button"]')).toBeNull()
        expect(openAttach).not.toHaveBeenCalled()
    })

    it("shows a drive the agent's code owns with no remove, no open and no missing mark", async () => {
        const openAttach = vi.fn()
        await mount(
            <DrivesSectionBody
                drives={rows([
                    {
                        slug: "__ag__builder__learning",
                        access: "read-write",
                        home: false,
                        mount: null,
                        missing: true,
                    },
                ])}
                openAttach={openAttach}
                removeDrive={vi.fn()}
                isOwnedDrive={(slug) => slug.startsWith("__ag__")}
            />,
        )
        expect(host.textContent).toContain("drives/__ag__builder__learning/")
        expect(host.textContent).not.toContain("Not available")
        expect(host.querySelector('[aria-label^="Remove"]')).toBeNull()
        expect(host.querySelector('[role="button"]')).toBeNull()
        expect(openAttach).not.toHaveBeenCalled()
    })

    it("shows a read-only row with its path, the lock, and a remove that asks first", async () => {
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
        expect(host.textContent).toContain("drives/price-lists/")
        expect(host.querySelector('[aria-label="Read only"]')).toBeTruthy()
        await click(host.querySelector('[role="button"]'))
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

    it("shows one skeleton row per listed drive while they load", async () => {
        const listed = ["a", "b", "c"].map((slug) => ({
            slug,
            access: "read" as const,
            home: false,
            mount: null,
            name: slug,
            missing: false,
        }))
        await renderBody({rows: listed, loading: true, legacyHomeSlug: null})
        expect(host.querySelectorAll('[role="status"] > [aria-hidden]')).toHaveLength(3)
        expect(host.textContent).not.toContain("drives/a/")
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
        const section = drivesSection({
            sectionIndicator: () => undefined,
            revisionId: "rev-1",
            drives: rows(eight),
            openAttach: vi.fn(),
            removeDrive: vi.fn(),
        })
        if (!section) throw new Error("no section")
        expect(section.summary).toBe("8 attached")
        expect(section.phoneAction).toBeUndefined()
        await mount(<>{section.extra}</>)
        expect(
            host.querySelector<HTMLButtonElement>('[aria-label="Attach a volume"]')?.disabled,
        ).toBe(true)
    })
})

describe("Attach a volume", () => {
    it("offers Create new volume first, then the drives the agent does not list yet", async () => {
        await openAttach({})
        expect(await options()).toEqual(["Create new volume", "Research notes"])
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
        expect(await options()).toEqual(["Create new volume", "Research notes", "Docs Reviewer"])
    })

    it("leaves out a drive whose slug the agent's code reserves", async () => {
        fx.projectMounts = [home, priceLists, research, mountOf("__ag__agent__x__default", "Old")]
        fx.scope = {isOwnedDrive: (slug) => slug.startsWith("__ag__")}
        await openAttach({})
        expect(await options()).toEqual(["Create new volume", "Research notes"])
    })

    it("also lists private drives for a private agent", async () => {
        fx.visibility = "private"
        await openAttach({})
        expect(await options()).toEqual([
            "Create new volume",
            "Research notes",
            "Launch notesPrivate",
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
        await click(byText("Read and write"))
        await click(button("Save"))
        await waitFor(() =>
            expect(writer.agent.drives).toEqual([
                {slug: "docs-qa-files", access: "read-write"},
                {slug: "price-lists", access: "read-write"},
            ]),
        )

        await openAttach({slug: "price-lists"}, "Price lists")
        await click(await findByText("Remove from agent"))
        await click(button("Remove"))
        await waitFor(() =>
            expect(writer.agent.drives).toEqual([{slug: "docs-qa-files", access: "read-write"}]),
        )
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
            expect(button("Attach")?.disabled).toBe(true)
            expect(writer.update).not.toHaveBeenCalled()
        })
    })
})
