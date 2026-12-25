/**
 * The project drive list and its writes: what each request sends, what the list parses (the
 * drive's `access` and `used_by`), and how one drive maps to its own page's paths.
 */
import {projectIdAtom} from "@agenta/shared/state"
import {QueryClient} from "@tanstack/react-query"
import {createStore} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {beforeEach, describe, expect, it, vi} from "vitest"

const fern = vi.hoisted(() => ({
    queryMounts: vi.fn(),
    createMount: vi.fn(),
    editMount: vi.fn(),
    archiveMount: vi.fn(),
}))

vi.mock("@agenta/sdk/resources", () => ({
    getMountsClient: () => fern,
    getLowPriorityMountsClient: () => fern,
    getSessionsClient: () => ({}),
    getLowPrioritySessionsClient: () => ({}),
}))

import {
    archiveMount,
    createMount,
    driveVisibility,
    editMount,
    projectMountsQueryAtom,
} from "../../src/drive/projectDrives"
import {mountDriveResolver} from "../../src/drive/useMountDrive"

const SCOPE = {queryParams: {project_id: "p1"}, maxRetries: 0}

const PRICE_LISTS = {
    id: "m1",
    slug: "price-lists",
    name: "Price lists",
    project_id: "p1",
    created_by_id: "u1",
    access: {visibility: "project"},
    used_by: [{id: "a1"}, {id: "a2"}],
}

beforeEach(() => {
    for (const fn of Object.values(fern)) fn.mockReset()
})

describe("projectMountsQueryAtom", () => {
    it("asks for every drive with no filter and keeps access and used_by", async () => {
        fern.queryMounts.mockResolvedValue({
            count: 2,
            mounts: [
                PRICE_LISTS,
                {
                    id: "m2",
                    slug: "docs-qa-files",
                    agent_id: "a3",
                    access: {visibility: "private", owner_user_id: "u2"},
                    used_by: [],
                },
            ],
        })
        const store = createStore()
        store.set(queryClientAtom, new QueryClient({defaultOptions: {queries: {retry: false}}}))
        store.set(projectIdAtom, "p1")
        const unsub = store.sub(projectMountsQueryAtom, () => undefined)
        await vi.waitFor(() => expect(store.get(projectMountsQueryAtom).isPending).toBe(false))
        const mounts = store.get(projectMountsQueryAtom).data ?? []
        unsub()

        expect(fern.queryMounts).toHaveBeenCalledWith(
            {},
            expect.objectContaining({queryParams: {project_id: "p1"}}),
        )
        expect(mounts.map((m) => m.slug)).toEqual(["price-lists", "docs-qa-files"])
        expect(mounts[0].used_by).toEqual([{id: "a1"}, {id: "a2"}])
        expect(mounts.map(driveVisibility)).toEqual(["project", "private"])
        expect(mounts[1].agent_id).toBe("a3")
    })
})

describe("drive writes", () => {
    it("creates with the slug, the name and the description", async () => {
        fern.createMount.mockResolvedValue({count: 1, mount: PRICE_LISTS})
        const mount = await createMount({
            projectId: "p1",
            slug: "price-lists",
            name: "Price lists",
            description: null,
        })
        expect(fern.createMount).toHaveBeenCalledWith(
            {mount: {slug: "price-lists", name: "Price lists", description: null}},
            SCOPE,
        )
        expect(mount.id).toBe("m1")
    })

    it("edits the name and the description, with the id in the body", async () => {
        fern.editMount.mockResolvedValue({count: 1, mount: {...PRICE_LISTS, name: "Prices"}})
        await editMount({projectId: "p1", mountId: "m1", name: "Prices", description: "2026"})
        expect(fern.editMount).toHaveBeenCalledWith(
            {mount_id: "m1", mount: {id: "m1", name: "Prices", description: "2026"}},
            SCOPE,
        )
    })

    it("archives by id", async () => {
        fern.archiveMount.mockResolvedValue({count: 1, mount: PRICE_LISTS})
        await archiveMount({projectId: "p1", mountId: "m1"})
        expect(fern.archiveMount).toHaveBeenCalledWith({mount_id: "m1"}, SCOPE)
    })

    it("throws a refused create, so the dialog can show it", async () => {
        fern.createMount.mockRejectedValue(Object.assign(new Error("taken"), {statusCode: 409}))
        await expect(
            createMount({
                projectId: "p1",
                slug: "price-lists",
                name: "Price lists",
                description: null,
            }),
        ).rejects.toMatchObject({statusCode: 409})
    })
})

describe("mountDriveResolver", () => {
    it("maps a path on a drive's page to the drive and the same path", () => {
        const resolve = mountDriveResolver({id: "m1", slug: "price-lists"})
        expect(resolve("2026/a.md")).toEqual({
            mount: {id: "m1", slug: "price-lists"},
            path: "2026/a.md",
        })
        expect(resolve("")?.path).toBe("")
    })
})
