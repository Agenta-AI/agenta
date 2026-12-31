/** The names a new entry may not take come from the server's listing, not from what the pane shows. */
import {beforeEach, describe, expect, it, vi} from "vitest"

const fern = vi.hoisted(() => ({getMountFiles: vi.fn()}))

vi.mock("@agenta/sdk/resources", () => ({
    getMountsClient: () => fern,
    getLowPriorityMountsClient: () => fern,
    getSessionsClient: () => ({}),
    getLowPrioritySessionsClient: () => ({}),
}))

import {mountFolderNames} from "../../src/drive/driveWrites"

const docs = {mount: {id: "m1"}, path: "docs", projectId: "p1"}

beforeEach(() => {
    fern.getMountFiles.mockReset()
})

describe("mountFolderNames", () => {
    it("gives every name in the folder, hidden ones too, without the folder itself", async () => {
        fern.getMountFiles.mockResolvedValue({
            files: [
                {path: "docs/", is_folder: true},
                {path: "docs/.env"},
                {path: "docs/a.md"},
                {path: "docs/images/", is_folder: true},
            ],
        })
        expect(await mountFolderNames(docs)).toEqual([".env", "a.md", "images"])
        // The pane's own listing leaves git-ignored files out; this one must not ask for that.
        expect(fern.getMountFiles.mock.calls[0][0]).toEqual({
            mount_id: "m1",
            path: "docs",
            depth: 1,
        })
    })

    it("throws when the folder has no listing, so no name counts as free", async () => {
        fern.getMountFiles.mockRejectedValue(Object.assign(new Error("gone"), {statusCode: 404}))
        await expect(mountFolderNames(docs)).rejects.toThrow("The folder did not load")
    })
})
