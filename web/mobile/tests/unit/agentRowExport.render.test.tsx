// @vitest-environment jsdom
import type {ReactNode} from "react"

import {act, renderHook} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {describe, expect, it, vi} from "vitest"

vi.mock("@agenta/entity-ui/agent", () => ({useRestoreWorkflow: () => vi.fn()}))
vi.mock("@/features/chat/useStartBlankSession", () => ({startBlankSession: vi.fn()}))
vi.mock("@/features/context/useProjectPermission", () => ({useProjectPermission: () => true}))

import {agentExportRequestAtom} from "@/features/agents/agentExportState"
import type {AgentListRow} from "@/features/agents/agentListView"
import {agentMenuProps, useAgentRowActions} from "@/features/agents/useAgentRowActions"

const row = (over: Partial<AgentListRow> = {}) =>
    ({id: "agent-1", name: "SEO assistant", archived: false, ...over}) as AgentListRow

describe("the roster's Export agent", () => {
    it("opens the Export agent modal for the row's agent", () => {
        const store = createStore()
        const wrapper = ({children}: {children: ReactNode}) => (
            <Provider store={store}>{children}</Provider>
        )
        const {result} = renderHook(() => useAgentRowActions("/w/w1/p/p1", "p1"), {wrapper})

        const props = agentMenuProps(row(), result.current)
        act(() => props.onExport?.())

        expect(store.get(agentExportRequestAtom)).toEqual({
            agentId: "agent-1",
            name: "SEO assistant",
            base: "/w/w1/p/p1",
        })
    })

    it("offers no export for an archived agent", () => {
        const actions = {
            canEdit: true,
            openPlayground: vi.fn(),
            exportAgent: vi.fn(),
            restore: vi.fn(async () => undefined),
        }
        expect(agentMenuProps(row({archived: true}), actions).onExport).toBeUndefined()
    })
})
