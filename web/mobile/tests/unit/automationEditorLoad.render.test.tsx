// @vitest-environment jsdom
/**
 * What an open automation shows before its settings: a failed read is an error with Retry, never
 * "deleted"; a failed agent lookup is not an endless skeleton.
 */
import {useAutomationEditor, type Automation} from "@agenta/automation-ui"
import {renderHook} from "@testing-library/react"
import {beforeEach, describe, expect, it, vi} from "vitest"

const lists = vi.hoisted(() => ({
    automations: [] as unknown[],
    isLoading: false,
    failed: false,
    retrying: false,
    error: null as unknown,
    refetch: vi.fn(),
    agentNames: new Map<string, string>(),
    agentsReady: true,
    resolveAgentId: (_id: string | null): string | null => null,
    bindingFailed: (_id: string): boolean => false,
}))
const none = vi.hoisted(() => ({automation: null, edit: vi.fn()}))
vi.mock("../../../packages/agenta-automation-ui/src/useAutomations", () => ({
    useAutomations: () => lists,
}))
vi.mock("../../../packages/agenta-automation-ui/src/useAutomation", () => ({
    useAutomation: () => none,
}))
vi.mock("../../../packages/agenta-automation-ui/src/useAutomationDraft", () => ({
    useAutomationDraft: (automation: unknown) => ({preview: automation}),
}))
vi.mock("../../../packages/agenta-automation-ui/src/list/useAutomationRowActions", () => ({
    useAutomationRowActions: () => ({setActive: vi.fn()}),
}))
vi.mock("@agenta/entities/gatewayTrigger", async (original) => ({
    ...(await original<typeof import("@agenta/entities/gatewayTrigger")>()),
    useTriggerConnectionsQuery: () => ({connections: []}),
    useTriggerEvent: () => ({event: null}),
}))

// Bound to a variant: the agent behind it takes a second read.
const row = {
    id: "sch-1",
    kind: "schedule",
    name: "Daily summary",
    agentId: "variant-1",
    raw: {data: {references: {application_variant: {id: "variant-1"}}}},
} as unknown as Automation

beforeEach(() => {
    Object.assign(lists, {
        automations: [row],
        isLoading: false,
        failed: false,
        retrying: false,
        error: null,
        resolveAgentId: () => null,
        bindingFailed: () => false,
    })
    lists.refetch.mockReset()
})
const load = () => renderHook(() => useAutomationEditor("sch-1")).result.current.load

describe("an open automation", () => {
    it("waits for its agent, and says when that read failed", () => {
        expect(load().kind).toBe("loading")
        lists.bindingFailed = () => true
        const failed = load()
        expect(failed.kind).toBe("error")
        if (failed.kind === "error") failed.onRetry()
        expect(lists.refetch).toHaveBeenCalledTimes(1)
    })

    it("is ready once the agent is known", () => {
        lists.resolveAgentId = () => "agent-1"
        expect(load()).toMatchObject({kind: "ready", value: {automation: {agentId: "agent-1"}}})
    })

    it("tells a failed list, a refused one and a deleted automation apart", () => {
        lists.automations = []
        lists.failed = true
        // The first retry puts the read back to pending.
        lists.isLoading = true
        lists.retrying = true
        expect(load()).toMatchObject({kind: "error", retrying: true})
        lists.isLoading = false
        lists.error = Object.assign(new Error("403"), {response: {status: 403}})
        expect(load().kind).toBe("no-access")
        lists.error = null
        lists.failed = false
        expect(load()).toEqual({kind: "ready", value: null})
    })
})
