// @vitest-environment jsdom
import {act} from "react"

import type {UseApiKeysOptions} from "@agenta/settings"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const fixture = vi.hoisted(() => ({
    canEdit: true,
    options: null as null | UseApiKeysOptions,
    create: vi.fn(),
    remove: vi.fn(),
    retry: vi.fn(),
    failed: false,
    keys: [] as {key: string; id: string; prefix: string}[],
}))

vi.mock("../../src/features/context/useProjectPermission", () => ({
    useProjectPermission: (_projectId: string, action: string) =>
        action === "edit_api_keys" && fixture.canEdit,
}))

vi.mock("../../src/features/context/useCurrentProject", () => ({
    useCurrentProject: () => ({
        project_id: "proj-1",
        project_name: "Support bot",
        user_role: "developer",
    }),
}))

vi.mock("@agenta/entities/profile", () => ({
    useProfile: () => ({user: {id: "user-1", email: "ada@example.com"}}),
}))

vi.mock("../../src/features/settings/PersonalKeysNotice", () => ({
    PersonalKeysNotice: () => null,
}))

vi.mock("@agenta/settings", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useApiKeys: (options: UseApiKeysOptions) => {
        fixture.options = options
        return {
            keys: fixture.keys,
            listing: false,
            failed: fixture.failed,
            retry: fixture.retry,
            creating: false,
            deleting: false,
            list: vi.fn(),
            create: fixture.create,
            remove: fixture.remove,
        }
    },
}))

import {ApiKeysTab} from "@/features/settings/ApiKeysTab"

const buttons = () =>
    Array.from(document.querySelectorAll("button")).map((button) => button.textContent?.trim())
const button = (label: string) =>
    Array.from(document.querySelectorAll("button")).find(
        (candidate) => candidate.textContent?.trim() === label,
    )

describe("ApiKeysTab", () => {
    let root: Root
    let host: HTMLDivElement

    beforeEach(() => {
        fixture.canEdit = true
        fixture.failed = false
        fixture.keys = []
        fixture.options = null
        fixture.create.mockReset()
        fixture.remove.mockReset()
        host = document.createElement("div")
        document.body.appendChild(host)
        root = createRoot(host)
    })

    afterEach(() => {
        act(() => root.unmount())
        host.remove()
    })

    const mount = () =>
        act(() => {
            root.render(<ApiKeysTab workspaceId="ws-1" projectId="proj-1" />)
        })

    it("offers Create key when the backend grants edit_api_keys", () => {
        mount()

        expect(buttons()).toContain("Create key")
        expect(fixture.options?.canEdit).toBe(true)

        act(() => button("Create key")!.click())
        expect(fixture.create).toHaveBeenCalledTimes(1)
    })

    it("keeps the write affordances off for a member without edit_api_keys", () => {
        fixture.canEdit = false
        mount()

        expect(buttons()).not.toContain("Create key")
        expect(fixture.options?.canEdit).toBe(false)
    })

    it("reveals a created key once and offers a copy", () => {
        mount()

        act(() => fixture.options!.onCreated("ag-secret-123"))

        expect(document.body.textContent).toContain("ag-secret-123")
        expect(document.body.textContent).toContain(
            "This key acts as you, with your role in Support bot (Developer).",
        )
        expect(buttons()).toContain("Copy key")

        act(() => button("Done")!.click())
        expect(document.body.textContent).not.toContain("ag-secret-123")
    })

    it("revokes a key only after the confirm, which names it in monospace", async () => {
        const row = {key: "pK4vR8sD", id: "pK4vR8sD", prefix: "pK4vR8sD"}
        fixture.keys = [row]
        mount()

        await act(async () => {
            document
                .querySelector('[aria-label="Key actions"]')
                ?.dispatchEvent(
                    new MouseEvent("pointerdown", {bubbles: true, cancelable: true, button: 0}),
                )
        })
        const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
            (entry) => entry.textContent?.includes("Revoke key"),
        )
        await act(async () => item!.click())

        expect(document.body.textContent).toContain("Revoke API key")
        expect(document.body.textContent).toContain(
            "Revoke pK4vR8sD? Requests signed with this key stop working immediately.",
        )
        expect(document.querySelector('[role="alertdialog"] code')?.textContent).toBe("pK4vR8sD")
        expect(fixture.remove).not.toHaveBeenCalled()

        await act(async () => {
            button("Revoke")!.click()
        })
        expect(fixture.remove).toHaveBeenCalledWith(row)
        expect(document.body.textContent).not.toContain("Revoke API key")
    })

    it("surfaces a refused create in plain words, not the transport's text", () => {
        mount()

        act(() => fixture.options!.onError?.("create", new Error("Forbidden")))

        expect(document.querySelector("[role=alert]")?.textContent).toBe("Could not create the key")
    })

    it("shows an error with Try again when the list fails, not an empty list", () => {
        fixture.failed = true
        mount()

        expect(document.body.textContent).toContain("Could not load the API keys")
        expect(document.body.textContent).not.toContain("No personal keys yet")
        act(() => button("Try again")!.click())
        expect(fixture.retry).toHaveBeenCalledTimes(1)
    })
})
