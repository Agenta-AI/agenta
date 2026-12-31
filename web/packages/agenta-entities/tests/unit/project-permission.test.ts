import {beforeEach, describe, expect, it, vi} from "vitest"

// The permission probe must pin the request's auth scope to the project it asks about.
// Without `project_id` in the query, the auth middleware resolves the DEFAULT project and
// the backend's scope check denies every permission on a non-default project.
const checkPermissions = vi.fn()

vi.mock("@agenta/sdk/resources", () => ({
    getAccessClient: () => ({checkPermissions}),
}))

import {checkProjectPermission} from "../../src/access"

describe("checkProjectPermission", () => {
    beforeEach(() => {
        checkPermissions.mockReset()
    })

    it("scopes the auth context to the project it checks", async () => {
        checkPermissions.mockResolvedValueOnce({})

        const allowed = await checkProjectPermission("proj-123", "edit_secret")

        expect(allowed).toBe(true)
        expect(checkPermissions).toHaveBeenCalledWith(
            {
                action: "edit_secret",
                scope_type: "project",
                scope_id: "proj-123",
                resource_type: "service",
            },
            {queryParams: {project_id: "proj-123"}},
        )
    })

    it("returns false when the backend denies", async () => {
        checkPermissions.mockRejectedValueOnce({statusCode: 403})

        await expect(checkProjectPermission("proj-123", "edit_secret")).resolves.toBe(false)
    })

    it("throws when the answer could not be read, so it is not cached as a refusal", async () => {
        checkPermissions.mockRejectedValueOnce(new Error("network"))

        await expect(checkProjectPermission("proj-123", "edit_secret")).rejects.toThrow("network")
    })
})
