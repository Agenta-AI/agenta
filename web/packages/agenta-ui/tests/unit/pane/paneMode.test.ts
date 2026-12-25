import {describe, expect, it} from "vitest"

import {
    clampPaneWidth,
    PANE_MAX_WIDTH,
    PANE_MIN_WIDTH,
    paneLayoutOf,
    paneMaxWidth,
    paneMode,
} from "../../../src/shell/pane/paneMode"

const ON = {phoneLayout: true, wideLayout: true, fullScreen: true}

describe("paneMode", () => {
    it.each([
        [true, false, ON, "phone"],
        [true, true, ON, "phone"],
        [false, false, ON, "docked"],
        [false, true, ON, "page"],
        [true, false, {...ON, phoneLayout: false}, "docked"],
        [false, true, {...ON, wideLayout: false}, "docked"],
        [false, true, {...ON, fullScreen: false}, "docked"],
        [true, true, {...ON, phoneLayout: false}, "page"],
    ] as const)("compact window %s, full %s, %o: %s", (compact, full, features, kind) => {
        expect(paneMode({compact, full, features})).toBe(kind)
    })
})

describe("pane width", () => {
    it("a pane under 360px is narrow", () => {
        expect(paneLayoutOf("docked", 359)).toEqual({kind: "docked", size: "narrow"})
        expect(paneLayoutOf("docked", 360)).toEqual({kind: "docked", size: "regular"})
    })

    it("a docked pane leaves the page its column, and keeps 320px in a narrow window", () => {
        expect(paneMaxWidth("docked", 1200, 560)).toBe(640)
        // No room for both: the pane keeps its least width.
        expect(paneMaxWidth("docked", 700, 560)).toBe(PANE_MIN_WIDTH)
        // Not measured yet.
        expect(paneMaxWidth("docked", 0, 560)).toBe(PANE_MAX_WIDTH)
    })

    it("clamps and rounds what is stored", () => {
        expect(clampPaneWidth(12)).toBe(PANE_MIN_WIDTH)
        expect(clampPaneWidth(500.4)).toBe(500)
        expect(clampPaneWidth(9999)).toBe(PANE_MAX_WIDTH)
    })
})
