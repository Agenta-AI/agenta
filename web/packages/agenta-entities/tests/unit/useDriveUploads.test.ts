// @vitest-environment jsdom
/** Files dropped on the drive: where they land, a second drop, and the listing refresh. */
import {act} from "react"

import {axios} from "@agenta/shared/api"
import {projectIdAtom} from "@agenta/shared/state"
import {QueryClient} from "@tanstack/react-query"
import {createStore} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const fern = vi.hoisted(() => ({getMountFiles: vi.fn()}))

vi.mock("@agenta/sdk/resources", () => ({
    getMountsClient: () => fern,
    getLowPriorityMountsClient: () => fern,
    getSessionsClient: () => ({}),
    getLowPrioritySessionsClient: () => ({}),
}))

import {type DroppedFile} from "../../src/drive/dropEntries"
import {useDriveUploads} from "../../src/drive/useDriveUploads"
import {type SessionDriveData} from "../../src/drive/useSessionDrive"
import {mountFolderListingQueryFamily} from "../../src/session/state/mounts"

import {hostHook, until} from "./hookHost"

const drive = {
    mount: {id: "m1"},
    resolveMount: (path: string) =>
        path.startsWith("drives/prices")
            ? {mount: {id: "m-prices"}, path: "", readOnly: true}
            : {mount: {id: "m1"}, path},
} as unknown as SessionDriveData

const dropped = (name: string): DroppedFile => ({
    file: new File(["text"], name, {lastModified: 1}),
    relativePath: name,
})

const post = vi.spyOn(axios, "post")
/** The mount and path of each upload request. */
const requests = () =>
    post.mock.calls.map(([url, , config]) => ({
        mount: /\/mounts\/([^/]+)\//.exec(url)?.[1],
        path: config?.params.path,
    }))

let cleanup: () => void = () => undefined

const openDrive = async () => {
    const store = createStore()
    store.set(queryClientAtom, new QueryClient({defaultOptions: {queries: {retry: false}}}))
    store.set(projectIdAtom, "p1")
    // The open folder, whose listing an upload refreshes.
    const unsub = store.sub(
        mountFolderListingQueryFamily({mountId: "m1", path: "docs"}),
        () => undefined,
    )
    await vi.waitFor(() => expect(fern.getMountFiles).toHaveBeenCalledTimes(1))
    const uploaded: string[][] = []
    const refused: string[] = []
    const useUploads = () =>
        useDriveUploads({
            drive,
            enabled: true,
            openFolder: () => undefined,
            onUploaded: (paths) => uploaded.push(paths),
            onRefused: (folder) => refused.push(folder),
        })
    const {hosted, unmount} = hostHook(store, useUploads, undefined)
    cleanup = () => {
        unmount()
        unsub()
    }
    const drop = (files: DroppedFile[], folder: string) =>
        act(async () => hosted.current.uploadInto(files, folder))
    const stateOf = (path: string) => hosted.current.uploadByPath.get(path)?.state.kind
    return {hosted, drop, stateOf, uploaded, refused}
}

beforeEach(() => {
    post.mockReset().mockResolvedValue({})
    fern.getMountFiles.mockReset().mockResolvedValue({files: []})
})

afterEach(() => {
    cleanup()
    cleanup = () => undefined
})

describe("useDriveUploads", () => {
    it("refuses a drop onto a read drive and sends nothing", async () => {
        const {drop, refused, hosted} = await openDrive()
        await drop([dropped("a.md")], "drives/prices")
        expect(refused).toEqual(["drives/prices"])
        expect(post).not.toHaveBeenCalled()
        expect(hosted.current.uploadFiles).toEqual([])
    })

    it("a failed file dropped again on its folder retries, as one entry", async () => {
        const {drop, stateOf, hosted, uploaded} = await openDrive()
        post.mockRejectedValueOnce(new Error("offline"))
        await drop([dropped("a.md")], "docs")
        expect(stateOf("docs/a.md")).toBe("failed")
        expect(uploaded).toEqual([])

        let land: (answer: unknown) => void = () => undefined
        post.mockReturnValueOnce(new Promise((resolve) => (land = resolve)))
        await drop([dropped("a.md")], "docs")
        expect(stateOf("docs/a.md")).toBe("uploading")
        expect(hosted.current.uploadFiles).toHaveLength(1)
        // While it uploads, one more drop of the same file is the same upload.
        await drop([dropped("a.md")], "docs")
        expect(requests()).toEqual([
            {mount: "m1", path: "docs/a.md"},
            {mount: "m1", path: "docs/a.md"},
        ])

        await act(async () => land({}))
        expect(uploaded).toEqual([["docs/a.md"]])
        await until(() => expect(hosted.current.uploadFiles).toEqual([]))
    })

    it("a batch refreshes the listing once, after its last file", async () => {
        const {drop, hosted, uploaded} = await openDrive()
        const land: ((answer: unknown) => void)[] = []
        post.mockImplementation(() => new Promise((resolve) => land.push(resolve)))
        // More files than run at once, so the last one starts only when another ends.
        const names = ["1.md", "2.md", "3.md", "4.md", "5.md"]
        await drop(names.map(dropped), "docs")
        expect(land).toHaveLength(4)
        for (const next of [0, 1, 2, 3]) await act(async () => land[next]({}))
        expect(fern.getMountFiles).toHaveBeenCalledTimes(1)
        expect(uploaded).toEqual([])

        await act(async () => land[4]({}))
        await until(() => expect(hosted.current.uploadFiles).toEqual([]))
        expect(fern.getMountFiles).toHaveBeenCalledTimes(2)
        expect(uploaded).toEqual([names.map((name) => `docs/${name}`)])
    })
})
