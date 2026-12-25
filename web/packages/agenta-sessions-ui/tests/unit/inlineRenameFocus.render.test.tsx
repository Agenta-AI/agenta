/**
 * @vitest-environment jsdom
 *
 * A rename that ends by key gives the focus back to its control, also when the field had taken
 * that control's place. A click elsewhere keeps its own focus.
 */
import {act, useRef} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, expect, it, vi} from "vitest"

import InlineRenameInput from "../../src/InlineRenameInput"
import {useInlineRename} from "../../src/useInlineRename"

let host: HTMLDivElement
let root: Root

const Title = () => {
    const control = useRef<HTMLButtonElement>(null)
    const rename = useInlineRename({
        current: "Old name",
        onCommit: async () => true,
        returnFocusRef: control,
    })
    return (
        <>
            {rename.renaming ? (
                <InlineRenameInput rename={rename} ariaLabel="Name" />
            ) : (
                <button ref={control} onClick={rename.start}>
                    Old name
                </button>
            )}
            <a href="#other">other</a>
        </>
    )
}

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    host = document.body.appendChild(document.createElement("div"))
    root = createRoot(host)
    act(() => root.render(<Title />))
    act(() => host.querySelector("button")!.click())
})
afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
})

it.each(["Escape", "Enter"])("%s returns the focus to the control", (key) => {
    const input = host.querySelector("input")!
    expect(document.activeElement).toBe(input)
    act(() => void input.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true})))
    expect(document.activeElement).toBe(host.querySelector("button"))
})

it("a click elsewhere keeps the focus there", () => {
    act(() => host.querySelector("a")!.focus())
    expect(host.querySelector("input")).toBeNull()
    expect(document.activeElement).toBe(host.querySelector("a"))
})
