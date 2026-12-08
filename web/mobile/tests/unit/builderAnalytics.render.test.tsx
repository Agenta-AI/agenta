// @vitest-environment jsdom
/**
 * The Builder's Analytics page (`/builder?view=analytics`): the agent Analytics page locked to the
 * Builder, in the Builder sidebar. The page locks its Agent filter once, on mount, so it must never
 * mount before the Builder's id is known.
 */
import type {ReactNode} from "react"

import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {atom, createStore, Provider, type PrimitiveAtom} from "jotai"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

interface QueryState {
    data: string | null
    isPending: boolean
    isError: boolean
    refetch: () => Promise<unknown>
}

const refetch = vi.fn(async () => undefined)
const builderQueryAtom = atom<QueryState>({
    data: null,
    isPending: true,
    isError: false,
    refetch,
}) as PrimitiveAtom<QueryState>
const revisionRefetch = vi.fn(async () => undefined)
interface RevisionQueryState {
    data: unknown
    isPending: boolean
    isError: boolean
    refetch: () => Promise<unknown>
}
const revisionQueryAtom = atom<RevisionQueryState>({
    data: null,
    isPending: true,
    isError: false,
    refetch: revisionRefetch,
}) as PrimitiveAtom<RevisionQueryState>
const builderWorkflowIdAtom = atom<string | null>(null) as PrimitiveAtom<string | null>
const agentsListAtom = atom({data: [{id: "a1", name: "Support bot", slug: "support"}]})
const builderNameAtom = atom<string | null>(null) as PrimitiveAtom<string | null>
const noNameAtom = atom<string | null>(null)

vi.mock("@agenta/entities/workflow", () => ({
    builderAgentRevisionIdQueryAtom: builderQueryAtom,
    builderAgentWorkflowIdAtom: builderWorkflowIdAtom,
    agentWorkflowsListQueryStateAtom: agentsListAtom,
    workflowMolecule: {atoms: {query: () => revisionQueryAtom}},
}))
vi.mock("@agenta/navigation", () => ({
    agentDisplayNameAtomFamily: (id: string) => (id ? builderNameAtom : noNameAtom),
}))

const tabMounts: {lockedAgentId?: string}[] = []
vi.mock("../../src/features/settings/AnalyticsTab", () => ({
    AnalyticsTab: (props: {lockedAgentId?: string}) => {
        tabMounts.push(props)
        return <div data-testid="analytics-tab" data-locked={props.lockedAgentId ?? ""} />
    },
}))
vi.mock("../../src/features/page-layout/PageLayout", () => ({
    PageLayout: ({
        title,
        description,
        actions,
        scope,
        children,
    }: {
        title: ReactNode
        description: ReactNode
        actions?: ReactNode
        scope?: {id: string}
        children: ReactNode
    }) => (
        <div data-testid="page" data-scope={scope?.id ?? ""}>
            <h1>{title}</h1>
            <p>{description}</p>
            {actions ? <div data-testid="actions">{actions}</div> : null}
            {children}
        </div>
    ),
}))
vi.mock("../../src/features/context/useBindProjectContext", () => ({
    useBindProjectContext: () => undefined,
}))
let sidebarKind: "builder" | "main" = "builder"
vi.mock("../../src/features/agent-sidebar/selectedSidebar", () => ({
    openMainSidebar: () => undefined,
    useSelectedSidebar: () => ({kind: sidebarKind}),
}))
vi.mock("../../src/features/builder-page/builderSidebarScope", () => ({
    createBuilderSidebarScope: () => ({id: "builder-sidebar"}),
}))

const {BuilderAnalyticsScreen} =
    await import("../../src/features/builder-page/BuilderAnalyticsScreen")
const {LockedAgentChip} = await import("../../src/features/agent-pages/LockedAgentChip")

let store: ReturnType<typeof createStore>
beforeEach(() => {
    store = createStore()
    tabMounts.length = 0
    sidebarKind = "builder"
    refetch.mockClear()
    revisionRefetch.mockClear()
})
afterEach(cleanup)

const renderScreen = () =>
    render(
        <Provider store={store}>
            <BuilderAnalyticsScreen workspaceId="w1" projectId="p1" />
        </Provider>,
    )

describe("the Builder's Analytics page", () => {
    it("shows the cards loading and mounts no Analytics page while the Builder loads", async () => {
        renderScreen()
        expect(screen.getByRole("heading").textContent).toBe("Analytics")
        expect(screen.getByText("Cost, runs and success rate of this agent.")).toBeTruthy()
        expect(screen.queryByTestId("analytics-tab")).toBeNull()
        expect(tabMounts).toHaveLength(0)
        // The revision is known, its detail is not: still loading, still no unlocked page.
        await act(async () => {
            store.set(builderQueryAtom, {data: "rev-1", isPending: false, isError: false, refetch})
        })
        expect(screen.queryByTestId("analytics-tab")).toBeNull()
        expect(screen.queryByRole("alert")).toBeNull()
        expect(tabMounts).toHaveLength(0)
    })

    it("mounts the Analytics page locked to the Builder once its id is known", () => {
        store.set(builderQueryAtom, {data: "rev-1", isPending: false, isError: false, refetch})
        store.set(builderWorkflowIdAtom, "builder-wf")
        renderScreen()
        expect(screen.getByTestId("analytics-tab").dataset.locked).toBe("builder-wf")
        expect(tabMounts.every((props) => props.lockedAgentId === "builder-wf")).toBe(true)
        // No Ask Builder button: this is the Builder.
        expect(screen.queryByTestId("actions")).toBeNull()
    })

    it("shows a load error with retry when the Builder could not be read", () => {
        store.set(builderQueryAtom, {data: null, isPending: false, isError: true, refetch})
        renderScreen()
        expect(screen.getByRole("alert").textContent).toContain("Could not load analytics")
        expect(screen.queryByTestId("analytics-tab")).toBeNull()
        fireEvent.click(screen.getByRole("button", {name: "Try again"}))
        expect(refetch).toHaveBeenCalledOnce()
        expect(revisionRefetch).not.toHaveBeenCalled()
    })

    it("retries both reads when the Builder's revision could not be read", () => {
        store.set(builderQueryAtom, {data: "rev-1", isPending: false, isError: false, refetch})
        store.set(revisionQueryAtom, {
            data: null,
            isPending: false,
            isError: true,
            refetch: revisionRefetch,
        })
        renderScreen()
        expect(screen.getByRole("alert").textContent).toContain("Could not load analytics")
        expect(tabMounts).toHaveLength(0)
        fireEvent.click(screen.getByRole("button", {name: "Try again"}))
        expect(refetch).toHaveBeenCalledOnce()
        expect(revisionRefetch).toHaveBeenCalledOnce()
    })

    it("shows the load error when the project has no Builder", () => {
        store.set(builderQueryAtom, {data: null, isPending: false, isError: false, refetch})
        renderScreen()
        expect(screen.getByRole("alert")).toBeTruthy()
        expect(tabMounts).toHaveLength(0)
    })

    it("keeps the Builder sidebar while it shows, and the main sidebar otherwise", () => {
        renderScreen()
        expect(screen.getByTestId("page").dataset.scope).toBe("builder-sidebar")
        cleanup()
        sidebarKind = "main"
        renderScreen()
        expect(screen.getByTestId("page").dataset.scope).toBe("")
    })
})

describe("the locked Agent chip", () => {
    const renderChip = (agentId: string) =>
        render(
            <Provider store={store}>
                <LockedAgentChip agentId={agentId} />
            </Provider>,
        )

    it("names the Builder, which the agent list leaves out", () => {
        store.set(builderWorkflowIdAtom, "builder-wf")
        renderChip("builder-wf")
        expect(screen.getByTestId("locked-agent-chip").textContent).toBe("AgentBuilder")
    })

    it("uses the Builder's artifact name when it has one", () => {
        store.set(builderWorkflowIdAtom, "builder-wf")
        store.set(builderNameAtom, "Project builder")
        renderChip("builder-wf")
        expect(screen.getByTestId("locked-agent-chip").textContent).toBe("AgentProject builder")
    })

    it("still names an agent from the agent list", () => {
        store.set(builderWorkflowIdAtom, "builder-wf")
        renderChip("a1")
        expect(screen.getByTestId("locked-agent-chip").textContent).toBe("AgentSupport bot")
    })
})
