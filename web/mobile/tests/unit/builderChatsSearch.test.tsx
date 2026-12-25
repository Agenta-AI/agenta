// @vitest-environment jsdom
/**
 * The builder chats search is a server predicate: the term goes into the session list query
 * (which sends it as `session.search`, see the entities package's session list options test),
 * so it finds chats outside the loaded pages too.
 */
import type {ReactNode} from "react"

import {cleanup, fireEvent, render, renderHook, screen} from "@testing-library/react"
import {atom, createStore, Provider} from "jotai"
import {beforeEach, describe, expect, it, vi} from "vitest"

const listCalls: Record<string, unknown>[] = []
const fx = vi.hoisted(() => ({
    builderRevision: "builder-revision" as string | null,
    workflowId: "builder-workflow" as string | null,
    revisionFailed: false,
    listFailed: false,
}))

vi.mock("@agenta/entities/workflow", async (importOriginal) => {
    // One atom per selector, as the molecule keeps them: a new atom per call re-renders forever.
    const workflowId = atom(() => fx.workflowId)
    const revision = atom(() => ({isPending: false, isError: fx.revisionFailed}))
    return {
        ...(await importOriginal<object>()),
        builderAgentRevisionIdQueryAtom: atom(() => ({
            data: fx.builderRevision,
            isError: false,
            isPending: false,
        })),
        workflowMolecule: {
            selectors: {workflowId: () => workflowId},
            atoms: {query: () => revision},
        },
    }
})

vi.mock("@agenta/sessions/state", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useSessionList: (options: Record<string, unknown>) => {
        listCalls.push(options)
        // A disabled query stays pending, as TanStack reports it.
        return {data: undefined, isError: fx.listFailed, isPending: !options.enabled}
    },
    rowsFromPages: () => [],
}))
vi.mock("next/router", () => ({useRouter: () => ({push: () => undefined})}))

const {BuilderChatSearchWindow} =
    await import("../../src/features/builder-page/BuilderChatSearchWindow")
const {useBuilderChats} = await import("../../src/features/builder-page/useBuilderChats")

const wrapper = ({children}: {children: ReactNode}) => (
    <Provider store={createStore()}>{children}</Provider>
)

vi.stubGlobal(
    "ResizeObserver",
    class {
        observe() {}
        unobserve() {}
        disconnect() {}
    },
)
Element.prototype.scrollIntoView = () => undefined

beforeEach(() => {
    cleanup()
    Object.assign(fx, {
        builderRevision: "builder-revision",
        workflowId: "builder-workflow",
        revisionFailed: false,
        listFailed: false,
    })
})

describe("the builder chats query", () => {
    it("passes the search term to the server query of the builder's sessions", () => {
        renderHook(() => useBuilderChats("refund"), {wrapper})
        expect(listCalls.at(-1)).toMatchObject({agentId: "builder-workflow", search: "refund"})
    })

    it("asks for every chat with no term", () => {
        renderHook(() => useBuilderChats(), {wrapper})
        expect(listCalls.at(-1)).toMatchObject({agentId: "builder-workflow", search: ""})
    })

    it("is empty, not loading, in a project with no Builder", () => {
        Object.assign(fx, {builderRevision: null, workflowId: null})
        const {result} = renderHook(() => useBuilderChats(), {wrapper})
        expect(result.current).toMatchObject({rows: [], pending: false, failed: false})
    })

    it("fails when the Builder's revision does not load", () => {
        Object.assign(fx, {workflowId: null, revisionFailed: true})
        const {result} = renderHook(() => useBuilderChats(), {wrapper})
        expect(result.current).toMatchObject({pending: false, failed: true})
    })
})

describe("the search window", () => {
    const search = () => {
        render(<BuilderChatSearchWindow workspaceId="w" projectId="p" onOpenChange={() => {}} />, {
            wrapper,
        })
        fireEvent.change(screen.getByPlaceholderText("Search chats"), {target: {value: "refund"}})
    }

    it("says that no chat matches only when the search answered", async () => {
        search()
        expect(await screen.findByText("No chats match “refund”")).toBeTruthy()
    })

    it('offers Retry, not "no match", when the search failed', async () => {
        fx.listFailed = true
        search()
        expect(await screen.findByRole("button", {name: "Retry"})).toBeTruthy()
        expect(screen.queryByText("No chats match “refund”")).toBeNull()
    })
})
