/** Finishing a pending connection: what it offers, and that it stays while its action runs. */
import {act, createElement} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, describe, expect, it, vi} from "vitest"

import {FinishConnectionDialog} from "../../src/gatewayTool/components/FinishConnectionDialog"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let root: Root | null = null

afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ""
})

const dialog = (
    apiKey: boolean,
    onAuthorize: () => Promise<void> = async () => undefined,
    onClose = vi.fn(),
) => {
    root = createRoot(document.body.appendChild(document.createElement("div")))
    act(() =>
        root!.render(
            createElement(FinishConnectionDialog, {
                name: "Tavily",
                apiKey,
                onAuthorize,
                onDelete: vi.fn(),
                onClose,
            }),
        ),
    )
    const buttons = Array.from(document.querySelectorAll("button")).map((b) => b.textContent)
    return {buttons, text: document.body.textContent ?? ""}
}

describe("FinishConnectionDialog", () => {
    it("offers Authorize for an OAuth sign-in that was never completed", () => {
        expect(dialog(false).buttons.some((label) => label?.includes("Authorize"))).toBe(true)
    })

    it("has no Authorize and no sign-in copy for an API-key connection", () => {
        const {buttons, text} = dialog(true)
        expect(buttons.some((label) => label?.includes("Authorize"))).toBe(false)
        expect(text).not.toContain("sign-in")
        expect(text).toContain("API key")
    })

    describe("while Authorize runs", () => {
        const press = (label: string) =>
            act(async () =>
                Array.from(document.querySelectorAll("button"))
                    .find((button) => button.textContent?.includes(label))!
                    .click(),
            )
        const escape = () =>
            act(async () => {
                document.activeElement!.dispatchEvent(
                    new KeyboardEvent("keydown", {key: "Escape", bubbles: true, cancelable: true}),
                )
            })
        const running = async () => {
            const work = Promise.withResolvers<void>()
            const onClose = vi.fn()
            dialog(false, () => work.promise, onClose)
            await press("Authorize")
            return {work, onClose}
        }

        it("Delete does nothing, and it closes once the window is open", async () => {
            const {work, onClose} = await running()
            await press("Delete")
            expect(onClose).not.toHaveBeenCalled()
            await act(async () => work.resolve())
            expect(onClose).toHaveBeenCalledOnce()
        })

        it.each([
            ["Cancel", () => press("Cancel")],
            ["Escape", escape],
        ])("%s leaves, and the open window does not close it twice", async (_, leave) => {
            const {work, onClose} = await running()
            await leave()
            expect(onClose).toHaveBeenCalledOnce()
            await act(async () => work.resolve())
            expect(onClose).toHaveBeenCalledOnce()
        })

        it("an action that rejects gives the dialog back", async () => {
            const {work, onClose} = await running()
            await act(async () => work.reject(new Error("no answer")))
            expect(onClose).not.toHaveBeenCalled()
            await escape()
            expect(onClose).toHaveBeenCalledOnce()
        })
    })
})
