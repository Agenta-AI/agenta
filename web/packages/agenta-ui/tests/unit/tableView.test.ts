import {describe, expect, it} from "vitest"

import {
    DEFAULT_TABLE_VIEW,
    parseTableView,
    setTableColumnsHidden,
    tableHiddenKeys,
} from "../../src/data/infinite-virtual-table/view/tableView"

describe("parseTableView", () => {
    it("takes the default for anything that is not a saved view", () => {
        for (const raw of [null, "compact", 3, []])
            expect(parseTableView(raw)).toBe(DEFAULT_TABLE_VIEW)
    })

    it("keeps known values and drops the rest field by field", () => {
        expect(
            parseTableView({
                density: "comfortable",
                rowHeight: "tall",
                hide: ["cost", 4],
                show: "usage",
                order: ["inputs"],
                widths: {inputs: 240, outputs: -1, status: "wide"},
                extra: true,
            }),
        ).toEqual({
            density: "comfortable",
            rowHeight: "tall",
            hide: ["cost"],
            show: [],
            order: ["inputs"],
            widths: {inputs: 240},
        })
        expect(parseTableView({density: "dense", rowHeight: 2})).toMatchObject({
            density: "compact",
            rowHeight: "short",
        })
    })
})

describe("hidden columns", () => {
    const defaults = new Set(["usage"])

    it("are the defaults with the user's changes", () => {
        expect([...tableHiddenKeys(defaults, {hide: ["cost"], show: ["usage"]})]).toEqual(["cost"])
    })

    it("keep a change to a default and drop a change back to it", () => {
        const shown = setTableColumnsHidden(DEFAULT_TABLE_VIEW, defaults, ["usage"], false)
        expect(shown).toMatchObject({hide: [], show: ["usage"]})
        const back = setTableColumnsHidden(shown, defaults, ["usage"], true)
        expect(back).toMatchObject({hide: [], show: []})
        const hidden = setTableColumnsHidden(back, defaults, ["cost"], true)
        expect(hidden).toMatchObject({hide: ["cost"], show: []})
    })
})
