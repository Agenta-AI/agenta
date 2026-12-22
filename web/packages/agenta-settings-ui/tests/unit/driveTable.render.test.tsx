// @vitest-environment jsdom
/**
 * Settings → Drives: the Visibility filter narrows on the drive's policy, an agent's own drive has
 * no Archive (archiving it breaks the agent), and a member without `edit_mounts` sees Open only.
 */
import {act, cleanup, fireEvent, render, screen, within} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {DriveTable} from "../../src/drives/DriveTable"

const atoms = vi.hoisted(() => ({
    drives: {toString: () => "projectMountsQueryAtom"},
}))

vi.mock("@agenta/entities/drive", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/drive")>()),
    projectMountsQueryAtom: atoms.drives,
}))

vi.mock("@agenta/entities/shared", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/shared")>()),
    useIsCurrentUser: (userId?: string) => userId === "me",
    UserAuthorLabel: ({userId}: {userId?: string | null}) => <span>{`user ${userId}`}</span>,
}))

vi.mock("@agenta/entities/workflow", () => ({
    workflowMolecule: {selectors: {artifactName: (id: string) => `name:${id}`}},
}))

vi.mock("@agenta/entity-ui/drive", () => ({
    // An agent's own drive goes by its agent's name.
    useDriveNames: (mounts: {id: string; name: string; agent_id?: string}[]) => ({
        names: Object.fromEntries(mounts.map((m) => [m.id, m.agent_id ?? m.name])),
        loading: state.namesLoading,
    }),
}))

vi.mock("@agenta/entity-ui/agent", () => ({
    AgentChip: ({workflowId}: {workflowId: string}) => (
        <span data-testid="agent">{workflowId}</span>
    ),
}))

const state: {
    query: {data: unknown[] | undefined; isPending: boolean; isError: boolean}
    namesLoading: boolean
} = {
    query: {data: [], isPending: false, isError: false},
    namesLoading: false,
}

vi.mock("jotai", async (importOriginal) => ({
    ...(await importOriginal<typeof import("jotai")>()),
    useAtomValue: (atom: unknown) => {
        if (atom === atoms.drives) return {...state.query, refetch: vi.fn()}
        if (typeof atom === "string" && atom.startsWith("name:")) return atom.slice(5)
        return undefined
    },
}))

if (!(globalThis as {PointerEvent?: unknown}).PointerEvent) {
    class StubPointerEvent extends MouseEvent {
        constructor(type: string, init: MouseEventInit = {}) {
            super(type, init)
        }
    }
    ;(globalThis as {PointerEvent?: unknown}).PointerEvent = StubPointerEvent
}
for (const method of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture"]) {
    if (!(method in Element.prototype)) {
        Object.defineProperty(Element.prototype, method, {value: () => false, writable: true})
    }
}

const PRICE_LISTS = {
    id: "m1",
    slug: "price-lists",
    name: "Price lists",
    created_by_id: "me",
    access: {visibility: "project", owner_user_id: null},
    used_by: [{id: "a1"}, {id: "a2"}],
}
const DOCS_QA = {
    id: "m2",
    slug: "docs-qa-files",
    name: "Docs Q&A",
    agent_id: "docs-agent",
    created_by_id: "other",
    access: {visibility: "private", owner_user_id: "me"},
    used_by: [],
}

const show = (props: Partial<Parameters<typeof DriveTable>[0]> = {}) => {
    state.query = {data: [PRICE_LISTS, DOCS_QA], isPending: false, isError: false}
    return render(
        <DriveTable
            onOpen={vi.fn()}
            onCreate={vi.fn()}
            onEdit={vi.fn()}
            onArchive={vi.fn()}
            {...props}
        />,
    )
}

const openRowMenu = (name: string) => {
    const row = screen.getByText(name).closest('[role="button"]') as HTMLElement
    const kebab = within(row).getByRole("button", {name: "Volume actions"})
    act(() => {
        fireEvent.pointerDown(kebab, {bubbles: true, button: 0, ctrlKey: false})
    })
}

const menuItems = () => screen.getAllByRole("menuitem").map((item) => item.textContent?.trim())

afterEach(() => {
    cleanup()
    state.namesLoading = false
})

describe("DriveTable", () => {
    it("shows each drive with its chip, users and creator, and no slug", () => {
        show()
        expect(screen.getByText("Price lists")).toBeTruthy()
        // Shared shows only in the Visibility filter; Private also marks the private drive.
        expect(screen.getAllByText("Shared")).toHaveLength(1)
        expect(screen.getAllByText("Private")).toHaveLength(2)
        // The first user by Mark and name, the rest as a count.
        expect(screen.getAllByTestId("agent").map((el) => el.textContent)).toEqual(["a1"])
        expect(screen.getByText("+1")).toBeTruthy()
        // An agent's own drive says so under its name.
        expect(screen.getByText("Agent files")).toBeTruthy()
        expect(screen.getByText("None")).toBeTruthy()
        expect(screen.getByText("You")).toBeTruthy()
        expect(screen.queryByText("price-lists")).toBeNull()
    })

    it("lists shared drives before agents' own drives, an agent's drive by the agent's name", () => {
        show()
        const text = document.body.textContent ?? ""
        expect(text.indexOf("Shared volumes")).toBeLessThan(text.indexOf("Price lists"))
        expect(text.indexOf("Price lists")).toBeLessThan(text.indexOf("Agent volumes"))
        expect(text.indexOf("Agent volumes")).toBeLessThan(text.indexOf("docs-agent"))
        expect(screen.queryByText("Docs Q&A")).toBeNull()
    })

    it("shows skeleton rows, not stored names, until agents' names load", () => {
        state.namesLoading = true
        show()
        expect(screen.queryByText("Price lists")).toBeNull()
        expect(screen.queryByText("docs-agent")).toBeNull()
        expect(screen.queryByText("Shared volumes")).toBeNull()
    })

    it("narrows to private drives", () => {
        show()
        fireEvent.click(screen.getByRole("radio", {name: /Private/}))
        expect(screen.queryByText("Price lists")).toBeNull()
        expect(screen.queryByText("Shared volumes")).toBeNull()
        expect(screen.getByText("docs-agent")).toBeTruthy()
    })

    it("offers Open, Edit and Archive on a drive", () => {
        show()
        openRowMenu("Price lists")
        expect(menuItems()).toEqual(["Open", "Edit", "Archive"])
    })

    it("hides Edit and Archive on an agent's own drive", () => {
        show()
        openRowMenu("docs-agent")
        expect(menuItems()).toEqual(["Open"])
    })

    it("finds an agent's drive by the agent's name", () => {
        show()
        fireEvent.change(screen.getByPlaceholderText("Search volumes"), {
            target: {value: "docs-ag"},
        })
        expect(screen.queryByText("Price lists")).toBeNull()
        expect(screen.getByText("docs-agent")).toBeTruthy()
    })

    it("shows a viewer Open only, and no Create drive", () => {
        show({onCreate: undefined, onEdit: undefined, onArchive: undefined})
        expect(screen.queryByRole("button", {name: /Create volume/})).toBeNull()
        openRowMenu("Price lists")
        expect(menuItems()).toEqual(["Open"])
    })
})
