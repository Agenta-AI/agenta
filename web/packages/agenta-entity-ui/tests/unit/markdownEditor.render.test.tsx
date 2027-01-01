import {act} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, expect, it} from "vitest"

import {MarkdownEditor} from "../../src/DrillInView/SchemaControls/MarkdownEditor"

import {waitFor} from "./domHelpers"

// jsdom has no scrolling and no layout.
Element.prototype.scrollTo ??= () => undefined
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver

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
    host.remove()
})

/** The scroll box around the text, once the editor has loaded. */
const open = async (disabled: boolean) => {
    await act(async () =>
        root.render(
            <MarkdownEditor
                aria-label="Instructions"
                value="Read the ticket."
                onChange={() => undefined}
                view="rendered"
                disabled={disabled}
            />,
        ),
    )
    await waitFor(() => expect(host.textContent).toContain("Read the ticket."))
    return host.querySelector<HTMLElement>(".md-prose")!
}

it("read only, the scroll box is a tab stop with the name of the text", async () => {
    const box = await open(true)
    expect(box.tabIndex).toBe(0)
    expect(box.getAttribute("role")).toBe("region")
    expect(box.getAttribute("aria-label")).toBe("Instructions")
})

it("editable, only the named text field takes the focus, not the box around it", async () => {
    const box = await open(false)
    expect(box.hasAttribute("tabindex")).toBe(false)
    expect(box.hasAttribute("role")).toBe(false)
    const field = box.querySelector('[contenteditable="true"]')
    expect(field?.getAttribute("aria-label")).toBe("Instructions")
})

it.each(["", "Read the ticket."])(
    "autoFocus puts the focus in the text field: %j",
    async (value) => {
        await act(async () =>
            root.render(
                <MarkdownEditor
                    aria-label="notes.md"
                    value={value}
                    onChange={() => undefined}
                    view="rendered"
                    autoFocus
                />,
            ),
        )
        await waitFor(() =>
            expect(document.activeElement?.getAttribute("aria-label")).toBe("notes.md"),
        )
    },
)
