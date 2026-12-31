import {describe, expect, it} from "vitest"

import {phosphorCatalog} from "../../src/icons/agent-icon/catalog.generated"
import {
    AGENT_ICON_COLORS,
    AGENT_ICON_GLYPHS,
    agentIconForId,
} from "../../src/icons/agent-icon/colors"

const ids = Array.from({length: 200}, (_, i) => `01a2321${i.toString(16).padStart(3, "0")}-7aeb`)

describe("agentIconForId", () => {
    // Pinned: a changed hash or a reordered list would give every existing agent a new look.
    it.each([
        ["01a23234-0c21-7330-a61b-546f37637e39", {icon: "rocket", color: "#1668DC"}],
        ["01a23211-7aeb-7053-b01c-00e12cbce6c9", {icon: "envelope-open", color: "#389E0D"}],
        ["agent", {icon: "database", color: "#113955"}],
    ])("keeps %s on the same look", (id, look) => {
        expect(agentIconForId(id)).toEqual(look)
    })

    it("picks only offered glyphs and swatches", () => {
        const swatches = AGENT_ICON_COLORS.map(([solid]) => solid)
        for (const id of ids) {
            const look = agentIconForId(id)
            expect(AGENT_ICON_GLYPHS).toContain(look.icon)
            expect(swatches).toContain(look.color)
        }
    })

    it("spreads ids that differ only slightly across glyphs and swatches", () => {
        const looks = ids.map(agentIconForId)
        expect(new Set(looks.map((look) => look.color)).size).toBe(AGENT_ICON_COLORS.length)
        expect(new Set(looks.map((look) => look.icon)).size).toBeGreaterThan(
            AGENT_ICON_GLYPHS.length / 2,
        )
    })

    it("offers only glyphs the icon catalog can draw", () => {
        const names = new Set(phosphorCatalog.map((entry) => entry.name))
        expect(AGENT_ICON_GLYPHS.filter((name) => !names.has(name))).toEqual([])
    })
})
