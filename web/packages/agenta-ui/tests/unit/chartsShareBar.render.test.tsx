// @vitest-environment jsdom
import {cleanup, render} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import {ShareBar} from "../../src/patterns/presentational/charts"

afterEach(cleanup)

const segment = (container: HTMLElement, key: string) =>
    container.querySelector<HTMLElement>(`[data-segment="${key}"]`)

describe("ShareBar", () => {
    it("Share bar leaves out empty segments and caps a share at the full width", () => {
        const {container} = render(
            <ShareBar
                label="Tone"
                segments={[
                    {key: "a", share: 1.5, color: "var(--data-1)"},
                    {key: "b", share: 0, color: "var(--data-2)"},
                ]}
            />,
        )

        expect(segment(container, "a")?.style.width).toBe("100%")
        expect(segment(container, "b")).toBeNull()
    })
})
