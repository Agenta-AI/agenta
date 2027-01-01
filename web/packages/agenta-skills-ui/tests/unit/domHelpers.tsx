import {act} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach} from "vitest"

// jsdom has neither; Radix and Sonner call them.
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
}
Element.prototype.setPointerCapture ??= () => undefined

let root: Root
let host: HTMLDivElement

beforeEach(() => {
    Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})
afterEach(async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ""
})

export const render = (node: React.ReactNode) => act(async () => root.render(node))

export const button = (name: string) =>
    [...document.querySelectorAll<HTMLElement>("button,[role=menuitem]")].find(
        (each) => (each.getAttribute("aria-label") ?? each.textContent)?.trim() === name,
    )

/** Waits for `find` to answer, for a view that loads its code or its data. */
export const until = async <T,>(find: () => T | undefined | null): Promise<T> => {
    for (let i = 0; i < 500; i++) {
        const found = find()
        if (found) return found
        await act(async () => new Promise((resolve) => setTimeout(resolve, 10)))
    }
    throw new Error(`not found: ${find} in ${document.body.textContent}`)
}

/** Waits for the control with this name to have the focus. A fixed wait is too short on a busy machine. */
export const untilFocused = (name: string) =>
    until(() => document.activeElement?.getAttribute("aria-label") === name)

export const press = async (name: string) => {
    const target = await until(() => button(name))
    await act(async () => {
        // A Radix menu opens on pointerdown, which click() does not send.
        target.dispatchEvent(new MouseEvent("pointerdown", {bubbles: true, button: 0}))
        target.click()
    })
}

export const type = async (selector: string, value: string) => {
    const field = await until(() =>
        document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector),
    )
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set
    await act(async () => {
        setter?.call(field, value)
        field.dispatchEvent(new Event("input", {bubbles: true}))
    })
}
