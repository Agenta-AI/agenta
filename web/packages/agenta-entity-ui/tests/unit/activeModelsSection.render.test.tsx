/**
 * The key form's "Active models": a typed id that is not in the list becomes an "Add" row, and the
 * line under the list follows the fetch with the stored key.
 */
import {act, createElement} from "react"

import type {ModelOption} from "@agenta/entities/secret"
import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import ActiveModelsSection, {
    type ActiveModelsSectionProps,
} from "../../src/secretProvider/ActiveModelsSection"

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

const options = (count: number): ModelOption[] =>
    Array.from({length: count}, (_, index) => ({
        id: `model-${index}`,
        checked: index < 3,
        isDefault: index < 3,
        unavailable: false,
    }))

const render = async (props: Partial<ActiveModelsSectionProps> = {}) => {
    const onAddManual = vi.fn()
    await act(async () => {
        root.render(
            createElement(ActiveModelsSection, {
                options: options(5),
                onToggle: vi.fn(),
                onSelectAll: vi.fn(),
                onAddManual,
                manualPlaceholder: "Add a model ID",
                status: {kind: "none"},
                onRefresh: vi.fn(),
                ...props,
            }),
        )
    })
    return {onAddManual}
}

const text = () => host.textContent ?? ""

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
})

describe("Active models", () => {
    it("offers a typed id that is not in the list as an Add row, and Enter adds it", async () => {
        const {onAddManual} = await render()
        const search = host.querySelector<HTMLInputElement>("input")
        if (!search) throw new Error("no search field")
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
                search,
                "gpt-6-preview",
            )
            search.dispatchEvent(new Event("input", {bubbles: true}))
        })
        expect(text()).toContain("Add gpt-6-preview")

        await act(async () => {
            search.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true}))
        })
        expect(onAddManual).toHaveBeenCalledWith("gpt-6-preview")
    })

    it("follows the fetch with the stored key in the line under the list", async () => {
        await render({status: {kind: "updating"}})
        expect(text()).toContain("Updating the list…")

        await render({status: {kind: "unreachable", note: "Agenta could not reach OpenAI."}})
        expect(text()).toContain("Agenta could not reach OpenAI.")
        expect(text()).toContain("Update")

        await render({status: {kind: "fetched", at: new Date().toISOString()}})
        expect(text()).toContain("List updated just now")
    })

    it("mounts a long list 60 rows at a time, as it scrolls", async () => {
        let reachEnd = () => undefined as void
        vi.stubGlobal(
            "IntersectionObserver",
            class {
                constructor(seen: (entries: {isIntersecting: boolean}[]) => void) {
                    reachEnd = () => seen([{isIntersecting: true}])
                }
                observe() {}
                disconnect() {}
            },
        )
        await render({options: options(200)})
        const rows = () => host.querySelectorAll('[role="checkbox"]').length
        const first = rows()
        expect(first).toBeLessThan(70)
        await act(async () => reachEnd())
        expect(rows()).toBe(first + 60)
    })
})
