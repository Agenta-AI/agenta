import {projectIdAtom, sessionAtom} from "@agenta/shared/state"
import {QueryClient} from "@tanstack/react-query"
import {createStore} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {beforeEach, describe, expect, it, vi} from "vitest"

const {fetchRevisionsMock, fetchPermissionMock} = vi.hoisted(() => ({
    fetchRevisionsMock: vi.fn(),
    fetchPermissionMock: vi.fn(),
}))

vi.mock("../../src/access/api", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../src/access/api")>()
    return {...actual, checkProjectPermission: fetchPermissionMock}
})

vi.mock("../../src/workflow/api", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../src/workflow/api")>()
    return {...actual, fetchWorkflowRevisionsByIdsBatch: fetchRevisionsMock}
})

import {projectPermissionQueryKey} from "../../src/access/api"
import {AGENT_BUILD_KIT_WORKFLOW_SLUG} from "../../src/workflow/api"
import type {Workflow} from "../../src/workflow/core"
import {
    workflowAgentTemplateOverlayAtomFamily,
    workflowBuildKitOverlayReadyAtomFamily,
    workflowLocalServerDataAtomFamily,
} from "../../src/workflow/state/store"

const PROJECT_ID = "proj-1"
const AGENT = {flags: {is_agent: true}, data: {uri: "agenta:builtin:agent:v0"}}

const STALE_MS = 60_000

function makeStore({
    canEditWorkflows = true,
    answeredAgoMs = 0,
}: {canEditWorkflows?: boolean | null; answeredAgoMs?: number} = {}) {
    const queryClient = new QueryClient()
    const store = createStore()
    store.set(queryClientAtom, queryClient)
    store.set(projectIdAtom, PROJECT_ID)
    store.set(sessionAtom, true)
    if (canEditWorkflows !== null) {
        queryClient.setQueryData(
            projectPermissionQueryKey(PROJECT_ID, "edit_workflows"),
            canEditWorkflows,
            {updatedAt: Date.now() - answeredAgoMs},
        )
    }
    queryClient.setQueryData(["agentBuildKitOverlay", AGENT_BUILD_KIT_WORKFLOW_SLUG, PROJECT_ID], {
        tools: [{op: "read_file", type: "platform"}],
    })
    return {store, queryClient}
}

describe("workflowBuildKitOverlayReadyAtomFamily", () => {
    beforeEach(() => {
        fetchRevisionsMock.mockReset()
        workflowBuildKitOverlayReadyAtomFamily.setShouldRemove(() => true)
        workflowBuildKitOverlayReadyAtomFamily.setShouldRemove(null)
    })

    it("is not ready while the revision is loading and no local entity exists", () => {
        fetchRevisionsMock.mockReturnValue(new Promise(() => {}))
        const {store} = makeStore()

        expect(store.get(workflowBuildKitOverlayReadyAtomFamily("rev-cold"))).toBe(false)
    })

    it("is ready once the revision has loaded", () => {
        const {store, queryClient} = makeStore()
        queryClient.setQueryData(["workflows", "revision", "rev-loaded", PROJECT_ID], {
            id: "rev-loaded",
            ...AGENT,
        } as Workflow)

        expect(store.get(workflowBuildKitOverlayReadyAtomFamily("rev-loaded"))).toBe(true)
    })

    it("is ready for a local draft entity", () => {
        const {store} = makeStore()
        store.set(workflowLocalServerDataAtomFamily("local-agent-1"), {
            id: "local-agent-1",
            ...AGENT,
        } as Workflow)

        expect(store.get(workflowBuildKitOverlayReadyAtomFamily("local-agent-1"))).toBe(true)
    })

    it("waits while the edit check is in flight", () => {
        fetchPermissionMock.mockReturnValue(new Promise(() => {}))
        const {store} = makeStore({canEditWorkflows: null})
        store.set(workflowLocalServerDataAtomFamily("local-agent-pending"), {
            id: "local-agent-pending",
            ...AGENT,
        } as Workflow)
        expect(store.get(workflowBuildKitOverlayReadyAtomFamily("local-agent-pending"))).toBe(false)
    })

    it("is ready at once for a reader who may not edit workflows", () => {
        const {store} = makeStore({canEditWorkflows: false})
        store.set(workflowLocalServerDataAtomFamily("local-agent-viewer"), {
            id: "local-agent-viewer",
            ...AGENT,
        } as Workflow)
        expect(store.get(workflowBuildKitOverlayReadyAtomFamily("local-agent-viewer"))).toBe(true)
    })

    const seedLocalAgent = (store: ReturnType<typeof createStore>, id: string) =>
        store.set(workflowLocalServerDataAtomFamily(id), {id, ...AGENT} as Workflow)

    it("waits while a cached refusal is checked again, then carries the kit once allowed", async () => {
        let answer: (allowed: boolean) => void = () => {}
        fetchPermissionMock.mockReturnValue(new Promise((resolve) => (answer = resolve)))
        const {store} = makeStore({canEditWorkflows: false, answeredAgoMs: STALE_MS})
        seedLocalAgent(store, "local-agent-regained")
        const ready = workflowBuildKitOverlayReadyAtomFamily("local-agent-regained")
        store.sub(ready, () => {})
        expect(store.get(ready)).toBe(false)

        answer(true)
        await vi.waitFor(() => expect(store.get(ready)).toBe(true))
        expect(
            store.get(workflowAgentTemplateOverlayAtomFamily("local-agent-regained")),
        ).not.toBeNull()
    })

    it("does not wait while a cached allowance is checked again", () => {
        fetchPermissionMock.mockReturnValue(new Promise(() => {}))
        const {store} = makeStore({answeredAgoMs: STALE_MS})
        seedLocalAgent(store, "local-agent-editor")
        const ready = workflowBuildKitOverlayReadyAtomFamily("local-agent-editor")
        store.sub(ready, () => {})
        expect(store.get(ready)).toBe(true)
    })

    it("stops waiting when the check fails", async () => {
        let fail: (error: Error) => void = () => {}
        fetchPermissionMock.mockReturnValue(new Promise((_, reject) => (fail = reject)))
        const {store} = makeStore({canEditWorkflows: false, answeredAgoMs: STALE_MS})
        seedLocalAgent(store, "local-agent-failed-check")
        const ready = workflowBuildKitOverlayReadyAtomFamily("local-agent-failed-check")
        store.sub(ready, () => {})
        expect(store.get(ready)).toBe(false)

        fail(new Error("network"))
        // The check is asked once more before it counts as failed.
        await vi.waitFor(() => expect(store.get(ready)).toBe(true), {timeout: 5_000})
    })

    it("keeps waiting after one failed check and carries the kit when the next one allows", async () => {
        fetchPermissionMock
            .mockReset()
            .mockImplementationOnce(() => Promise.reject(new Error("network")))
            .mockResolvedValue(true)
        const {store} = makeStore({canEditWorkflows: null})
        seedLocalAgent(store, "local-agent-one-failure")
        const ready = workflowBuildKitOverlayReadyAtomFamily("local-agent-one-failure")
        store.sub(ready, () => {})
        await vi.waitFor(() => expect(store.get(ready)).toBe(true), {timeout: 5_000})
        expect(
            store.get(workflowAgentTemplateOverlayAtomFamily("local-agent-one-failure")),
        ).not.toBeNull()
    })
})
