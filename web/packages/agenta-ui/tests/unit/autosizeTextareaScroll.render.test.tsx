// @vitest-environment jsdom
/** Measuring an AutosizeTextarea must never shrink the live box (D-02, 2026-12-24).
 * A box set to `height: auto` for one layout makes its scroll parent shorter, and the browser
 * clamps the parent's scrollTop: in the all-questions dock the body jumped from 438 to 312 on
 * each re-render. jsdom has no layout, so these tests watch the heights written to the box. */
import {useState} from "react"

import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, beforeAll, describe, expect, it} from "vitest"

import {AutosizeTextarea} from "../../src/composed/controls/input-affix"

afterEach(cleanup)

// A stand-in for layout: 20px per line of text.
beforeAll(() => {
    Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", {
        configurable: true,
        get(this: HTMLTextAreaElement) {
            return this.value.split("\n").length * 20
        },
    })
})

/** Every height written to the element's inline style, in order. */
const recordHeights = (el: HTMLElement): string[] => {
    const written: string[] = []
    const style = el.style
    const proto = Object.getPrototypeOf(style)
    const descriptor = Object.getOwnPropertyDescriptor(proto, "height")!
    Object.defineProperty(style, "height", {
        configurable: true,
        get: () => descriptor.get!.call(style),
        set: (value: string) => {
            written.push(value)
            descriptor.set!.call(style, value)
        },
    })
    return written
}

const Notes = () => {
    const [value, setValue] = useState("line 1\nline 2")
    const [, setTick] = useState(0)
    return (
        <>
            <AutosizeTextarea
                aria-label="notes"
                value={value}
                // An inline object, as ElicitationControl passes it: a new identity each render.
                autoSize={{minRows: 1, maxRows: 8}}
                style={{borderWidth: 0, padding: 0, lineHeight: "20px"}}
                onChange={(event) => setValue(event.target.value)}
            />
            <button type="button" onClick={() => setTick((tick) => tick + 1)}>
                rerender
            </button>
        </>
    )
}

describe("AutosizeTextarea", () => {
    it("does not touch the box's height on a re-render that changes nothing", () => {
        render(<Notes />)
        const written = recordHeights(screen.getByLabelText("notes"))
        fireEvent.click(screen.getByText("rerender"))
        fireEvent.click(screen.getByText("rerender"))
        expect(written).toEqual([])
    })

    it("never collapses the live box to measure it while the user types", () => {
        render(<Notes />)
        const box = screen.getByLabelText("notes")
        const written = recordHeights(box)
        fireEvent.change(box, {target: {value: "line 1\nline 2\nline 3"}})
        expect(written).toEqual(["60px"])
    })
})
