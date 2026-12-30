// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import {PayBox} from "../../src/patterns/dock"

afterEach(cleanup)

describe("PayBox", () => {
    it("is one button that opens the whole text and the details", () => {
        render(
            <PayBox
                label="Message"
                text="Release 4.12 is out."
                details={[{label: "Channel", value: "#eng-releases"}]}
                opens
            />,
        )
        const box = screen.getByRole("button", {name: /Message/})
        expect(box.getAttribute("aria-expanded")).toBe("false")
        fireEvent.click(box)
        expect(box.getAttribute("aria-expanded")).toBe("true")
        expect(screen.getByText("#eng-releases")).toBeTruthy()
    })
})
