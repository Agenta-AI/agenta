// @vitest-environment jsdom
// A role without `edit_spans` (a Viewer) cannot save chat feedback, so it gets no thumbs.
import {act} from "react"

import {buildTurnViewModels, createExecutedToolIdentityCache} from "@agenta/chat/model"
import {queryClient as hostQueryClient} from "@agenta/shared/api"
import {activeUserIdAtom, projectIdAtom, sessionAtom} from "@agenta/shared/state"
import {QueryClientProvider} from "@tanstack/react-query"
import type {UIMessage} from "ai"
import {createStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {flushSync} from "react-dom"
import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {TurnRow} from "@/features/chat/TurnRow"

const access = vi.hoisted(() => ({checkPermissions: vi.fn()}))

vi.mock("next/router", () => import("../support/nextRouter").then((m) => m.nextRouterModule))
// Only the network call is faked. The real `canEditSpansAtom` runs on top of it.
vi.mock("@agenta/sdk/resources", async (original) => ({
    ...(await original<object>()),
    getAccessClient: () => ({checkPermissions: access.checkPermissions}),
}))
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let root: ReturnType<typeof createRoot> | undefined
let host: HTMLDivElement | undefined
const client = hostQueryClient
const defaults = hostQueryClient.getDefaultOptions()

beforeEach(() => {
    access.checkPermissions.mockReset()
    client.setDefaultOptions({...defaults, queries: {...defaults.queries, retry: false}})
})

afterEach(() => {
    if (root) flushSync(() => root!.unmount())
    root = undefined
    host?.remove()
    host = undefined
    // Clear the shared cache so one test's permission answer never carries into the next.
    client.clear()
    client.setDefaultOptions(defaults)
})

const renderSettledTurn = () => {
    const message = {
        id: "assistant-1",
        role: "assistant",
        parts: [{type: "text", text: "Done"}],
        metadata: {traceId: "trace-1", turnId: "turn-1"},
    } as UIMessage
    const [turn] = buildTurnViewModels([message], {
        busy: false,
        executedFor: createExecutedToolIdentityCache(),
    })
    const store = createStore()
    store.set(queryClientAtom, client)
    store.set(activeUserIdAtom, "qa-user")
    store.set(projectIdAtom, "project-1")
    store.set(sessionAtom, true)
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    flushSync(() => {
        root!.render(
            <QueryClientProvider client={client}>
                <Provider store={store}>
                    <TurnRow turn={turn} sessionId="session-1" />
                </Provider>
            </QueryClientProvider>,
        )
    })
    return host
}

const settle = () =>
    act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
    })

describe("the feedback thumbs on a chat answer", () => {
    it("are hidden for a reader who cannot save them", async () => {
        access.checkPermissions.mockRejectedValue({statusCode: 403})
        const shown = renderSettledTurn()
        await settle()

        // The refusal came back for the permission the save needs, so the hidden state is real.
        expect(access.checkPermissions).toHaveBeenCalledWith(
            expect.objectContaining({action: "edit_spans", scope_id: "project-1"}),
            expect.anything(),
        )
        expect(shown.querySelector('[aria-label="Good answer"]')).toBeNull()
        expect(shown.querySelector('[aria-label="Bad answer"]')).toBeNull()
    })

    it("show for a reader who may save them", async () => {
        access.checkPermissions.mockResolvedValue({})
        const shown = renderSettledTurn()
        await settle()

        expect(access.checkPermissions).toHaveBeenCalledWith(
            expect.objectContaining({action: "edit_spans"}),
            expect.anything(),
        )
        expect(shown.querySelector('[aria-label="Good answer"]')).not.toBeNull()
        expect(shown.querySelector('[aria-label="Bad answer"]')).not.toBeNull()
    })
})
