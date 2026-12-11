/**
 * Drive reads (the summary and the drawer listings) must recover from a one-off failure. The API
 * helpers answer null for a failed request; when the query returned that null as data, the query
 * client cached it as a success and never retried. The Files pane kept its "Some files couldn't be
 * loaded" warning, and the drawer its unloaded folder, until a turn ended or someone pressed Try
 * again. These queries now throw, so the client's retry heals a blip and only a failure that
 * outlasts the retries reads as an error.
 */
import {projectIdAtom} from "@agenta/shared/state"
import {QueryClient} from "@tanstack/react-query"
import {createStore, type Atom} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {beforeEach, describe, expect, it, vi} from "vitest"

const fern = vi.hoisted(() => ({
    getMountFiles: vi.fn(),
    querySessionMounts: vi.fn(),
    queryMounts: vi.fn(),
}))

vi.mock("@agenta/sdk/resources", () => ({
    getMountsClient: () => fern,
    getLowPriorityMountsClient: () => fern,
    getSessionsClient: () => fern,
    getLowPrioritySessionsClient: () => fern,
}))

import {driveMountsQueryFamily} from "../../src/drive/drives"
import {
    latestMountFilesQueryFamily,
    mountDirQueryFamily,
    mountFilesQueryFamily,
    mountRootQueryFamily,
    sessionMountsQueryFamily,
} from "../../src/session/state/mounts"

const PROJECT_ID = "proj-1"
const MOUNT = {id: "mount-1", slug: "price-lists"}
// Fern's error for a refused request (a 401 the session refresh did not replay, a 5xx, a reset).
const refused = Object.assign(new Error("Status code: 401"), {statusCode: 401})

interface QueryView {
    data?: unknown
    isError: boolean
    isPending: boolean
}

function makeStore() {
    // The browser default (3 retries; TanStack turns retries off outside a browser), no backoff.
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: 3, retryDelay: 0}}})
    const store = createStore()
    store.set(queryClientAtom, queryClient)
    store.set(projectIdAtom, PROJECT_ID)
    return store
}

async function settle(store: ReturnType<typeof makeStore>, atom: Atom<QueryView>) {
    const unsub = store.sub(atom, () => {})
    try {
        const startedAt = Date.now()
        while (store.get(atom).isPending && Date.now() - startedAt < 2000) {
            await new Promise((resolve) => setTimeout(resolve, 5))
        }
        return store.get(atom)
    } finally {
        unsub()
    }
}

const cases: {
    name: string
    mock: () => ReturnType<typeof vi.fn>
    ok: unknown
    atom: () => Atom<QueryView>
    data: unknown
}[] = [
    {
        name: "a drive's file count",
        mock: () => fern.getMountFiles,
        ok: {count: 0, total: 3, total_capped: false, files: []},
        atom: () => latestMountFilesQueryFamily({mountId: MOUNT.id, limit: 0}),
        data: {files: [], total: 3, totalCapped: false},
    },
    {
        name: "a drive's top-level listing",
        mock: () => fern.getMountFiles,
        ok: {count: 1, files: [{path: "notes.md"}]},
        atom: () => mountRootQueryFamily(MOUNT.id),
        data: [{path: "notes.md"}],
    },
    {
        name: "the drawer's folder listing",
        mock: () => fern.getMountFiles,
        ok: {count: 1, files: [{path: "reports/q3.md"}]},
        atom: () => mountDirQueryFamily({mountId: MOUNT.id, path: "reports"}),
        data: [{path: "reports/q3.md"}],
    },
    {
        name: "the drawer's full tree (search)",
        mock: () => fern.getMountFiles,
        ok: {count: 1, files: [{path: "reports/q3.md"}]},
        atom: () => mountFilesQueryFamily({mountId: MOUNT.id}),
        data: [{path: "reports/q3.md"}],
    },
    {
        name: "the session's mounts",
        mock: () => fern.querySessionMounts,
        ok: {count: 1, mounts: [MOUNT]},
        atom: () => sessionMountsQueryFamily("session-1"),
        data: [MOUNT],
    },
    {
        name: "the drive lookup by slug",
        mock: () => fern.queryMounts,
        ok: {count: 1, mounts: [MOUNT]},
        atom: () => driveMountsQueryFamily(MOUNT.slug),
        data: [MOUNT],
    },
]

describe("drive summary reads after a failed request", () => {
    beforeEach(() => {
        vi.spyOn(console, "error").mockImplementation(() => undefined)
        for (const fn of Object.values(fern)) fn.mockReset()
        latestMountFilesQueryFamily.setShouldRemove(() => true)
        latestMountFilesQueryFamily.setShouldRemove(null)
        mountRootQueryFamily.setShouldRemove(() => true)
        mountRootQueryFamily.setShouldRemove(null)
        mountDirQueryFamily.setShouldRemove(() => true)
        mountDirQueryFamily.setShouldRemove(null)
        mountFilesQueryFamily.setShouldRemove(() => true)
        mountFilesQueryFamily.setShouldRemove(null)
        sessionMountsQueryFamily.setShouldRemove(() => true)
        sessionMountsQueryFamily.setShouldRemove(null)
        driveMountsQueryFamily.setShouldRemove(() => true)
        driveMountsQueryFamily.setShouldRemove(null)
    })

    for (const c of cases) {
        it(`retries ${c.name} and shows no error once the retry answers`, async () => {
            c.mock().mockRejectedValueOnce(refused).mockResolvedValue(c.ok)
            const query = await settle(makeStore(), c.atom())
            expect(c.mock()).toHaveBeenCalledTimes(2)
            expect(query.isError).toBe(false)
            expect(query.data).toEqual(c.data)
        })

        it(`reports ${c.name} as an error only when every retry fails`, async () => {
            c.mock().mockRejectedValue(refused)
            const query = await settle(makeStore(), c.atom())
            // The first try and the 3 retries.
            expect(c.mock()).toHaveBeenCalledTimes(4)
            expect(query.isError).toBe(true)
        })
    }

    it("answers null without a request when the read has no scope, as before", async () => {
        const store = makeStore()
        const unsub = store.sub(latestMountFilesQueryFamily({mountId: "", limit: 0}), () => {})
        try {
            // The summary's Try again refetches its disabled (empty id) reads too.
            const result = await (
                store.get(latestMountFilesQueryFamily({mountId: "", limit: 0})) as unknown as {
                    refetch: () => Promise<{data: unknown; isError: boolean}>
                }
            ).refetch()
            expect(result.isError).toBe(false)
            expect(result.data).toBeNull()
            expect(fern.getMountFiles).not.toHaveBeenCalled()
        } finally {
            unsub()
        }
    })
})
