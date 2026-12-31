import {describe, expect, it} from "vitest"

import {
    clampPanelWidth,
    DEFAULT_PANEL_STATE,
    nextPanelContent,
    panelStateKey,
    parsePanelState,
} from "@/features/agent-layout/agentPanelState"

describe("agent panel state", () => {
    it("clamps the width to 320..2400", () => {
        expect(clampPanelWidth(100)).toBe(320)
        expect(clampPanelWidth(500.4)).toBe(500)
        expect(clampPanelWidth(900)).toBe(900)
        expect(clampPanelWidth(3000)).toBe(2400)
    })

    it("keys the state by user and project, so a second user starts fresh", () => {
        expect(panelStateKey("u1", "p1")).toBe("agenta:agent-panel:u1:p1")
        expect(panelStateKey("u2", "p1")).not.toBe(panelStateKey("u1", "p1"))
    })

    it("reads nothing or garbage as closed at the default width", () => {
        expect(parsePanelState(null)).toEqual(DEFAULT_PANEL_STATE)
        expect(parsePanelState("{not json")).toEqual(DEFAULT_PANEL_STATE)
        expect(
            parsePanelState(JSON.stringify({content: "drives", width: "x", configTab: 3})),
        ).toEqual(DEFAULT_PANEL_STATE)
        expect(
            parsePanelState(JSON.stringify({content: "builder", width: 9999, configTab: "access"})),
        ).toEqual({content: "builder", width: 2400, configTab: "access"})
    })

    it("closes on the open content's icon and swaps on another", () => {
        expect(nextPanelContent(null, "files")).toBe("files")
        expect(nextPanelContent("configuration", "builder")).toBe("builder")
        expect(nextPanelContent("builder", "builder")).toBeNull()
    })
})
