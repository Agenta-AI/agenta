// @vitest-environment jsdom
import {cleanup, fireEvent, render} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import {HeightCollapse} from "../../src/primitives/height-collapse"

afterEach(cleanup)

const box = (container: HTMLElement) => container.firstElementChild as HTMLElement
const body = (open: boolean) => (
    <HeightCollapse open={open}>
        <button type="button">Row</button>
    </HeightCollapse>
)

describe("HeightCollapse clips only while it is shut or moving", () => {
    it("a body that mounts open does not clip, so a focus ring inside shows whole", () => {
        const {container} = render(body(true))
        expect(box(container).className).not.toContain("overflow-hidden")
    })

    it("a shut body clips", () => {
        const {container} = render(body(false))
        expect(box(container).className).toContain("overflow-hidden")
    })

    it("clips while it opens, and stops once the height has arrived", () => {
        const {container, rerender} = render(body(false))
        rerender(body(true))
        expect(box(container).className).toContain("overflow-hidden")
        // jsdom has no TransitionEvent: the property name is set on a plain event.
        const end = new Event("transitionend", {bubbles: true})
        Object.defineProperty(end, "propertyName", {value: "height"})
        fireEvent(box(container), end)
        expect(box(container).className).not.toContain("overflow-hidden")
    })
})
