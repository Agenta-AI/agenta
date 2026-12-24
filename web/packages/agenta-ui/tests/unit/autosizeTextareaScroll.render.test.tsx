// @vitest-environment jsdom
/** Measuring an AutosizeTextarea must never shrink the live box (D-02, 2026-12-24).
 * A box set to `height: auto` for one layout makes its scroll parent shorter, and the browser
 * clamps the parent's scrollTop: in the all-questions dock the body jumped from 438 to 312 on
 * each re-render. jsdom has no layout, so these tests watch the heights written to the box. */
import {useState} from "react"

import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, beforeAll, describe, expect, it, vi} from "vitest"

import {AutosizeTextarea} from "../../src/composed/controls/input-affix"

afterEach(cleanup)

/** Every box that was measured, with its text and whether the session recording leaves it out. */
const measured: {el: Element; text: string; kept: boolean}[] = []
let failMeasure = false

// A stand-in for layout: 20px per line of text.
beforeAll(() => {
    Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", {
        configurable: true,
        get(this: HTMLTextAreaElement) {
            const kept = Boolean(this.closest(".ph-no-capture"))
            measured.push({el: this, text: this.value, kept})
            if (failMeasure) throw new Error("no layout")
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

    it("leaves no copy of the text on the page after it measured", () => {
        render(<Notes />)
        measured.length = 0
        fireEvent.change(screen.getByLabelText("notes"), {target: {value: "typed"}})
        expect(document.querySelectorAll("textarea")).toHaveLength(1)
        // The copy itself is out of the recording, and it is empty after the measure.
        const [copy] = measured
        expect(copy).toMatchObject({text: "typed", kept: true})
        expect((copy.el as HTMLTextAreaElement).value).toBe("")
    })

    it("empties and removes the copy also when the measure fails", () => {
        render(<Notes />)
        const box = screen.getByLabelText("notes")
        const silent = vi.spyOn(console, "error").mockImplementation(() => undefined)
        measured.length = 0
        failMeasure = true
        try {
            expect(() => fireEvent.change(box, {target: {value: "typed"}})).toThrow("no layout")
        } finally {
            failMeasure = false
            silent.mockRestore()
        }
        const copy = measured[0].el as HTMLTextAreaElement
        expect(copy.isConnected).toBe(false)
        expect(copy.value).toBe("")
    })

    it("never copies the text of a field that the session recording leaves out", () => {
        render(
            <div className="ph-no-capture">
                <Notes />
            </div>,
        )
        const box = screen.getByLabelText("notes")
        measured.length = 0
        fireEvent.change(box, {target: {value: "a\nsecret\nvalue"}})
        expect(measured.length).toBeGreaterThan(0)
        expect(measured.every((entry) => entry.el === box)).toBe(true)
        expect(box.style.height).toBe("60px")
    })

    it("never collapses the live box to measure it while the user types", () => {
        render(<Notes />)
        const box = screen.getByLabelText("notes")
        const written = recordHeights(box)
        fireEvent.change(box, {target: {value: "line 1\nline 2\nline 3"}})
        expect(written).toEqual(["60px"])
    })
})
