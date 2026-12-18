// @vitest-environment jsdom
import {createRef} from "react"

import type {PaletteSection} from "@agenta/editor/palette"
import {RichChatInput, type RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {act, cleanup, fireEvent, render, within} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {stubWindow} from "./media"

afterEach(cleanup)

const pickMode = vi.fn()
const runNew = vi.fn()

const sections: PaletteSection[] = [
    {
        key: "commands",
        title: "Commands",
        items: [
            {
                key: "new",
                label: "new",
                description: "Start a new chat",
                kind: "action",
                onSelect: runNew,
            },
            {
                key: "permissions",
                label: "permissions",
                kind: "open",
                level: {
                    key: "permissions",
                    label: "Permissions",
                    pickVerb: "set",
                    sections: [
                        {
                            key: "modes",
                            title: "Modes",
                            items: [
                                {
                                    key: "ask",
                                    label: "Ask",
                                    kind: "action",
                                    onSelect: () => pickMode("ask"),
                                },
                                {
                                    key: "auto",
                                    label: "Auto",
                                    kind: "action",
                                    current: true,
                                    onSelect: () => pickMode("auto"),
                                },
                            ],
                        },
                    ],
                },
            },
        ],
    },
]

const draw = ({compact = false} = {}) => {
    stubWindow({compact})
    const ref = createRef<RichChatInputHandle>()
    const view = render(<RichChatInput ref={ref} onSubmit={vi.fn()} slashCommands={sections} />)
    const field = view.container.querySelector<HTMLElement>("[contenteditable]")
    if (!field) throw new Error("no field")
    return {ref, view, field}
}

const type = async (ref: React.RefObject<RichChatInputHandle | null>, text: string) =>
    act(async () => {
        ref.current?.focus()
        ref.current?.insertText(text)
    })

const press = async (field: HTMLElement, key: string) =>
    act(async () => {
        field.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true, cancelable: true}))
    })

const activeLabel = () =>
    document.querySelector('[role="option"][aria-selected="true"]')?.textContent ?? ""

describe("the / list", () => {
    it("opens on / with its rows and the key-hint footer", async () => {
        const {ref} = draw()
        await type(ref, "/")
        expect(document.querySelectorAll('[role="option"]')).toHaveLength(2)
        expect(document.body.textContent).toContain("esc")
    })

    it("unfolds with the menus' open motion", async () => {
        const {ref} = draw()
        await type(ref, "/")
        const motion = document.querySelector('.ag-overlay-motion[data-state="open"]')
        expect(motion?.querySelector('[role="listbox"]')).not.toBeNull()
    })

    it("folds back from where the open motion is, so a list closed early does not flash", async () => {
        const proto = HTMLElement.prototype as {getAnimations?: () => unknown[]}
        const original = proto.getAnimations
        proto.getAnimations = () => [{}]
        try {
            const {ref, field} = draw()
            await type(ref, "/")
            // The list is a third of the way into its unfold when Esc closes it.
            const read = window.getComputedStyle
            const spy = vi.spyOn(window, "getComputedStyle").mockImplementation((node) =>
                (node as Element).classList?.contains("ag-overlay-motion")
                    ? ({
                          opacity: "0.3",
                          transform: "matrix(1, 0, 0, 0.86, 0, 0)",
                      } as CSSStyleDeclaration)
                    : read(node),
            )
            await press(field, "Escape")
            const motion = document.querySelector<HTMLElement>(
                '.ag-overlay-motion[data-state="closed"]',
            )
            expect(motion?.style.opacity).toBe("0.3")
            expect(motion?.style.transform).toBe("matrix(1, 0, 0, 0.86, 0, 0)")
            spy.mockRestore()
        } finally {
            proto.getAnimations = original
        }
    })

    it("folds back with the menus' close motion, then leaves", async () => {
        // jsdom runs no animations; report one running fold so the list waits for its end.
        const proto = HTMLElement.prototype as {getAnimations?: () => unknown[]}
        const original = proto.getAnimations
        proto.getAnimations = () => [{}]
        try {
            const {ref, field} = draw()
            await type(ref, "/")
            await press(field, "Escape")
            const motion = document.querySelector('.ag-overlay-motion[data-state="closed"]')
            expect(motion?.querySelector('[role="listbox"]')).not.toBeNull()
            // The fold keeps its last frame, so the list does not flash back before it leaves.
            expect(motion?.className).toContain("[animation-fill-mode:forwards]")
            await act(async () => fireEvent.animationEnd(motion as Element))
            expect(document.querySelector('[role="listbox"]')).toBeNull()
        } finally {
            proto.getAnimations = original
        }
    })

    it("closes when focus leaves the field, stays open on a click inside it, and comes back on the next key", async () => {
        const {ref, field} = draw()
        await type(ref, "/")
        const list = document.querySelector('[role="listbox"]') as HTMLElement
        const down = new MouseEvent("mousedown", {bubbles: true, cancelable: true})
        list.dispatchEvent(down)
        expect(down.defaultPrevented).toBe(true)
        await act(async () => {
            field.dispatchEvent(new FocusEvent("blur", {relatedTarget: list}))
        })
        expect(document.querySelector('[role="listbox"]')).not.toBeNull()
        await act(async () => {
            field.dispatchEvent(new FocusEvent("blur", {relatedTarget: document.body}))
        })
        expect(document.querySelector('[role="listbox"]')).toBeNull()
        await type(ref, "m")
        expect(document.querySelector('[role="listbox"]')).not.toBeNull()
    })

    it("drops the key hints on a compact window", async () => {
        const {ref} = draw({compact: true})
        await type(ref, "/")
        expect(document.querySelectorAll('[role="option"]')).toHaveLength(2)
        expect(document.body.textContent).not.toContain("esc")
    })

    it("runs a command with Enter", async () => {
        const {ref, field} = draw()
        await type(ref, "/")
        await press(field, "Enter")
        expect(runNew).toHaveBeenCalledTimes(1)
    })

    it("opens a second level on its current row, and Esc steps back", async () => {
        const {ref, field} = draw()
        await type(ref, "/")
        await press(field, "ArrowDown")
        expect(activeLabel()).toContain("permissions")
        await press(field, "Enter")
        expect(activeLabel()).toContain("Auto")
        await press(field, "Escape")
        expect(document.querySelectorAll('[role="option"]')).toHaveLength(2)
        expect(pickMode).not.toHaveBeenCalled()
    })

    it("heads a second level with a 20px Back button and says esc back", async () => {
        const {ref, field} = draw()
        await type(ref, "/")
        await press(field, "ArrowDown")
        await press(field, "Enter")
        const page = within(document.body)
        const back = page.getByRole("button", {name: "back"})
        expect(back.className).toContain("size-5")
        expect(back.parentElement?.textContent).toBe("Permissions")
        expect(page.getByText("back")).toBeTruthy()
        await act(async () => fireEvent.click(back))
        expect(document.querySelectorAll('[role="option"]')).toHaveLength(2)
    })
})
