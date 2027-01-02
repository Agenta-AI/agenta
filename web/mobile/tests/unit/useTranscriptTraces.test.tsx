// @vitest-environment jsdom
/** The chat reads and opens a trace only for a reader who may see it, on an API that serves it. */
import type {ReactNode} from "react"

import {projectPermissionQueryKey} from "@agenta/entities/access"
import {traceDataSummaryAtomFamily} from "@agenta/entities/loadable"
import {projectIdAtom, sessionAtom} from "@agenta/shared/state"
import {QueryClient} from "@tanstack/react-query"
import {cleanup, renderHook} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {useTranscriptTraces} from "@/features/chat/useTranscriptTraces"

const request = vi.fn<typeof fetch>()

beforeEach(() => {
    // No answer ever comes: a test seeds the answers it needs.
    request.mockReset().mockReturnValue(new Promise(() => {}))
    vi.stubGlobal("fetch", request)
})
afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

const TRACE_OPERATIONS = ["fetch_trace", "query_spans"]

/**
 * `operations`: the API's list, null for an API without the list, undefined while it loads.
 * `canViewSpans`: the answer of the permission check, undefined while it loads.
 */
const setup = (operations: string[] | null | undefined, canViewSpans?: boolean) => {
    const client = new QueryClient()
    if (canViewSpans !== undefined) {
        client.setQueryData(projectPermissionQueryKey("project-1", "view_spans"), canViewSpans)
    }
    if (operations !== undefined) client.setQueryData(["instance-operations"], operations)
    const store = createStore()
    store.set(queryClientAtom, client)
    store.set(projectIdAtom, "project-1")
    store.set(sessionAtom, true)
    const wrapper = ({children}: {children: ReactNode}) => (
        <Provider store={store}>{children}</Provider>
    )
    return {store, traces: renderHook(() => useTranscriptTraces(), {wrapper}).result.current}
}

describe("useTranscriptTraces", () => {
    it.each([
        ["an API that lists them", TRACE_OPERATIONS],
        ["an older API without the list", null],
    ])("reads and opens traces on %s", (_name, operations) => {
        const {traces} = setup(operations, true)
        expect(traces?.open).toBeTypeOf("function")
        expect(traces?.read).toBe(traceDataSummaryAtomFamily)
    })

    it("gives the chat no traces on an API without them", () => {
        expect(setup(["query_sessions"], true).traces).toBeUndefined()
    })

    it("is pending and opens nothing until the API answers", () => {
        const {store, traces} = setup(undefined, true)
        expect(traces?.open).toBeUndefined()
        expect(store.get(traces!.read("trace-1")).isPending).toBe(true)
    })

    it.each([
        {permission: "allowed", canViewSpans: true, opens: true, pending: true, reads: true},
        {permission: "denied", canViewSpans: false, opens: false, pending: false, reads: false},
        {
            permission: "not known yet",
            canViewSpans: undefined,
            opens: false,
            pending: true,
            reads: false,
        },
    ])(
        "with the permission $permission, opens: $opens, reads spans: $reads",
        async ({permission, canViewSpans, opens, pending, reads}) => {
            const {store, traces} = setup(TRACE_OPERATIONS, canViewSpans)
            const traceId = `trace ${permission}`
            store.sub(traces!.read(traceId), () => {})
            store.sub(traces!.toolTimes(traceId), () => {})
            // Long enough for a wrong read to leave: the summary waits for an idle moment.
            await new Promise((resolve) => setTimeout(resolve, 300))

            expect(Boolean(traces?.open)).toBe(opens)
            expect(store.get(traces!.read(traceId)).isPending).toBe(pending)
            const urls = request.mock.calls.map(([url]) => String(url))
            expect(urls.some((url) => /\/(spans|traces)\b/.test(url))).toBe(reads)
        },
    )
})
