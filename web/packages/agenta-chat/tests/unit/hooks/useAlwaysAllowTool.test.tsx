/**
 * `useAlwaysAllowTool` — who gets the approval card's checkbox, and what a grant does next.
 *
 * Two rules of spec `agent-approval-rules` live here and nowhere else: a viewer without edit rights
 * on the agent gets no checkbox (their write could never be saved), and a grant is saved at once
 * rather than after the auto-save pause, so the next session and every trigger use it.
 */
import type {ReactNode} from "react"

import {act, renderHook} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {beforeEach, describe, expect, it, vi} from "vitest"

const state = vi.hoisted(() => ({
    canEdit: true,
    config: null as Record<string, unknown> | null,
    writes: [] as {revisionId: string; next: Record<string, unknown>}[],
    flushes: [] as {revisionId: string}[],
}))

vi.mock("@agenta/entities/access", async () => {
    const {atom} = await import("jotai")
    const permission = atom(() => state.canEdit)
    return {projectPermissionAtomFamily: () => permission}
})

vi.mock("@agenta/entities/workflow", async () => {
    const {atom} = await import("jotai")
    const configuration = atom(() => state.config)
    return {
        workflowMolecule: {
            selectors: {configuration: () => configuration},
            actions: {
                updateConfiguration: atom(
                    null,
                    (_get, _set, revisionId: string, next: Record<string, unknown>) => {
                        state.writes.push({revisionId, next})
                    },
                ),
            },
        },
    }
})

vi.mock("@agenta/playground/agent-auto-commit", async () => {
    const {atom} = await import("jotai")
    return {
        flushAgentAutoCommitAtom: atom(null, (_get, _set, args: {revisionId: string}) => {
            state.flushes.push(args)
            return Promise.resolve(true)
        }),
    }
})

vi.mock("../../../src/skin/registry", () => ({
    resolveToolDisplay: (name: string) => ({activity: {running: name}}),
}))

const {useAlwaysAllowTool} = await import("../../../src/hooks/useAlwaysAllowTool")

const agentConfig = () => ({
    agent: {
        harness: {permissions: {allow: []}},
        tools: [{type: "agenta_tools", tools: {start_session: "ask", commit_revision: "ask"}}],
    },
})

const mount = () => {
    const store = createStore()
    const wrapper = ({children}: {children: ReactNode}) => (
        <Provider store={store}>{children}</Provider>
    )
    return renderHook(() => useAlwaysAllowTool("rev-1"), {wrapper}).result
}

beforeEach(() => {
    state.canEdit = true
    state.config = agentConfig()
    state.writes = []
    state.flushes = []
})

describe("who gets the checkbox", () => {
    it("a viewer with edit rights: an Agenta tool is eligible, on every harness", () => {
        const result = mount()
        for (const toolName of [
            "start_session",
            "mcp__agenta-tools__start_session",
            "mcp.agenta-tools.start_session",
        ]) {
            expect(result.current.infoFor({toolName}), toolName).toEqual({
                eligible: true,
                alreadyAllowed: false,
            })
        }
    })

    it("a tool that always asked before: commit_revision is eligible", () => {
        expect(mount().current.infoFor({toolName: "commit_revision"}).eligible).toBe(true)
    })

    it("a client tool: never eligible", () => {
        expect(mount().current.infoFor({toolName: "request_input"}).eligible).toBe(false)
    })

    it("a viewer without edit rights: nothing is eligible, and a grant writes nothing", () => {
        state.canEdit = false
        const result = mount()
        expect(result.current.infoFor({toolName: "start_session"}).eligible).toBe(false)
        expect(result.current.infoFor({toolName: "bash"}).eligible).toBe(false)
        act(() => {
            expect(result.current.grantMany([{toolName: "start_session"}])).toEqual([])
        })
        expect(state.writes).toEqual([])
        expect(state.flushes).toEqual([])
    })
})

describe("a grant", () => {
    it("writes the agenta_tools entry and saves at once", () => {
        const result = mount()
        act(() => {
            expect(
                result.current.grantMany([{toolName: "mcp__agenta-tools__start_session"}]),
            ).toEqual(["mcp__agenta-tools__start_session"])
        })
        expect(state.writes).toHaveLength(1)
        const [{revisionId, next}] = state.writes
        expect(revisionId).toBe("rev-1")
        const agent = next.agent as {tools: {tools: Record<string, string>}[]}
        expect(agent.tools[0].tools).toEqual({start_session: "allow", commit_revision: "ask"})
        expect(state.flushes).toEqual([{revisionId: "rev-1"}])
    })

    it("revoke is the exact inverse, and saves at once too", () => {
        state.config = {
            agent: {tools: [{type: "agenta_tools", tools: {start_session: "allow"}}]},
        }
        const result = mount()
        act(() => {
            expect(result.current.revoke({toolName: "start_session"})).toBe(true)
        })
        const agent = state.writes[0].next.agent as {tools: {tools: Record<string, string>}[]}
        expect(agent.tools[0].tools).toEqual({start_session: "ask"})
        expect(state.flushes).toEqual([{revisionId: "rev-1"}])
    })
})
