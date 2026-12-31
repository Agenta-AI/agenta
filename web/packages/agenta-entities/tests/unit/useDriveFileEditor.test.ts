// @vitest-environment jsdom
/** A file's edits reach the server, and none is lost when the file closes or a save fails. */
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

import {
    useDriveFileDraft,
    useDriveFileEditor,
    useReadUnsavedText,
} from "../../src/drive/useDriveFileEditor"

import {hostHook, until} from "./hookHost"

const mount = {id: "m1"}

const useFile = ({path}: {path: string}) => ({
    editor: useDriveFileEditor(mount, path),
    draft: useDriveFileDraft(mount, path),
    unsaved: useReadUnsavedText(mount, path),
})

const post = vi.spyOn(axios, "post")

const readText = (file: Blob) =>
    new Promise<unknown>((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result)
        reader.readAsText(file)
    })

/** Each write that reached the server: where, and which text. */
const writes = () =>
    Promise.all(
        post.mock.calls.map(async ([, body, config]) => ({
            path: config?.params.path,
            text: await readText((body as FormData).get("file") as File),
        })),
    )

let unmount: () => void = () => undefined

const openFile = async (path: string) => {
    const store = createStore()
    store.set(queryClientAtom, new QueryClient({defaultOptions: {queries: {retry: false}}}))
    store.set(projectIdAtom, "p1")
    const host = hostHook(store, useFile, {path})
    unmount = host.unmount
    await until(() => expect(host.hosted.current.editor.load).toBe("ready"))
    return host
}

beforeEach(() => {
    post.mockReset().mockResolvedValue({})
    fern.getMountFiles
        .mockReset()
        .mockImplementation(async ({read}: {read?: string}) =>
            read ? {path: read, content: `text of ${read}\n`} : {files: []},
        )
})

afterEach(() => {
    unmount()
    unmount = () => undefined
})

describe("useDriveFileEditor", () => {
    it("reads the unsaved text until it is saved", async () => {
        const {hosted} = await openFile("docs/a.md")
        expect(hosted.current.unsaved()).toBeNull()
        act(() => hosted.current.draft.onChange("edited"))
        expect(hosted.current.unsaved()).toBe("edited\n")

        await act(async () => expect(await hosted.current.editor.flush()).toBe(true))
        expect(await writes()).toEqual([{path: "docs/a.md", text: "edited\n"}])
        expect(hosted.current.unsaved()).toBeNull()
    })

    it("writes a pending edit to its own file when another file opens", async () => {
        const {hosted, rerender} = await openFile("docs/b.md")
        act(() => hosted.current.draft.onChange("edited b"))
        rerender({path: "docs/c.md"})
        await until(() => expect(hosted.current.draft.value).toBe("text of docs/c.md\n"))
        expect(await writes()).toEqual([{path: "docs/b.md", text: "edited b\n"}])
    })

    it("closes a file with no edit without a write", async () => {
        const host = await openFile("docs/d.md")
        host.unmount()
        unmount = () => undefined
        expect(post).not.toHaveBeenCalled()
    })

    it("keeps the text when a save fails, and the next save writes it", async () => {
        const {hosted} = await openFile("docs/e.md")
        act(() => hosted.current.draft.onChange("edited"))
        post.mockRejectedValueOnce(new Error("offline"))
        await act(async () => expect(await hosted.current.editor.flush()).toBe(false))
        expect(hosted.current.editor.save).toBe("failed")
        expect(hosted.current.draft.value).toBe("edited")
        expect(hosted.current.unsaved()).toBe("edited\n")

        await act(async () => expect(await hosted.current.editor.flush()).toBe(true))
        expect((await writes()).at(-1)).toEqual({path: "docs/e.md", text: "edited\n"})
        expect(hosted.current.editor.save).toBe("idle")
        expect(hosted.current.unsaved()).toBeNull()
    })
})
