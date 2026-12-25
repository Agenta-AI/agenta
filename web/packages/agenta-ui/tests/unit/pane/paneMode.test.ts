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
        ["compact", false, ON, "phone"],
        ["compact", true, ON, "phone"],
        ["medium", false, ON, "floating"],
        ["medium", true, ON, "page"],
        ["wide", false, ON, "docked"],
        ["wide", true, ON, "page"],
        ["compact", false, {...ON, phoneLayout: false}, "floating"],
        ["wide", true, {...ON, wideLayout: false}, "docked"],
        ["wide", true, {...ON, fullScreen: false}, "docked"],
        ["compact", true, {...ON, phoneLayout: false}, "page"],
    ] as const)("%s window, full %s, %o: %s", (windowWidth, full, features, kind) => {
        expect(paneMode({windowWidth, full, features})).toBe(kind)
    })
})

describe("pane width", () => {
    it("a pane under 360px is narrow, beside and over the page", () => {
        expect(paneLayoutOf("docked", 359)).toEqual({kind: "docked", size: "narrow"})
        expect(paneLayoutOf("floating", 360)).toEqual({kind: "floating", size: "regular"})
    })

    it("a docked pane leaves the page its column; a floating one leaves its scrim a strip", () => {
        expect(paneMaxWidth("docked", 1200, 560)).toBe(640)
        expect(paneMaxWidth("floating", 900, 560)).toBe(852)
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
