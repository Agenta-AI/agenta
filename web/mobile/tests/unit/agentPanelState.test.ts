import {describe, expect, it} from "vitest"

import {
    DEFAULT_PANEL_STATE,
    nextPanelContent,
    nextPanelTab,
    panelStateKey,
    parsePanelState,
} from "@/features/agent-layout/agentPanelState"

describe("agent panel state", () => {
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
        ).toEqual({
            content: "builder",
            width: 2400,
            configTab: "access",
            openTabs: ["configuration"],
        })
    })

    it("closes on the open content's icon and swaps on another", () => {
        expect(nextPanelContent(null, "files")).toBe("files")
        expect(nextPanelContent("configuration", "builder")).toBe("builder")
        expect(nextPanelContent("builder", "builder")).toBeNull()
    })

    it("a closed tab gives its place to the next one, else to the one before", () => {
        expect(nextPanelTab(["configuration", "files", "builder"], "files")).toBe("builder")
        expect(nextPanelTab(["configuration", "files"], "files")).toBe("configuration")
        expect(nextPanelTab(["files"], "files")).toBeNull()
    })
})
