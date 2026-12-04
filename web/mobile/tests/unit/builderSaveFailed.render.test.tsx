// @vitest-environment jsdom
/**
 * The builder page says when a save of the builder's own configuration failed (an approval
 * card's "Always auto-approve", for example), and its button retries the save. Nothing shows
 * while the save is fine.
 */
import {act} from "react"

import {
    agentAutoCommitErrorAtomFamily,
    agentAutoCommitStatusAtomFamily,
} from "@agenta/playground/agent-auto-commit"
import {getDefaultStore} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const save = vi.hoisted(() => ({retry: vi.fn()}))
vi.mock("@agenta/playground/agent-auto-commit", async () => {
    const {atom} = await import("jotai")
    const {atomFamily} = await import("jotai-family")
    return {
        agentAutoCommitStatusAtomFamily: atomFamily((_id: string) =>
            atom<"idle" | "saving" | "error">("idle"),
        ),
        agentAutoCommitErrorAtomFamily: atomFamily((_id: string) => atom<string | null>(null)),
        flushAgentAutoCommitAtom: atom(null, (_get, _set, arg: {revisionId: string}) =>
            save.retry(arg),
        ),
    }
})

import {BuilderSaveFailed} from "@/features/builder-page/BuilderSaveFailed"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
    save.retry.mockReset()
})

describe("BuilderSaveFailed", () => {
    it("shows nothing while the builder's save is fine", () => {
        act(() => root.render(<BuilderSaveFailed revisionId="builder-1" />))
        expect(container.textContent).toBe("")
    })

    it("says the save failed, and retries it on click", () => {
        const store = getDefaultStore()
        store.set(agentAutoCommitStatusAtomFamily("builder-2"), "error")
        store.set(agentAutoCommitErrorAtomFamily("builder-2"), "Forbidden")
        act(() => root.render(<BuilderSaveFailed revisionId="builder-2" />))

        expect(container.textContent).toContain("Not saved")
        const button = container.querySelector<HTMLButtonElement>(
            'button[aria-label="Retry saving changes"]',
        )
        expect(button).not.toBeNull()
        act(() => button!.click())
        expect(save.retry).toHaveBeenCalledWith({revisionId: "builder-2"})
    })
})
