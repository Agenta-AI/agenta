import {describe, expect, it} from "vitest"

import {
    applyManualOrder,
    applyManualOrderByActivity,
    capManualOrder,
    mergeManualOrder,
} from "../../src/reorder/applyOrder"

const id = (row: {id: string}) => row.id
const rows = (...ids: string[]) => ids.map((value) => ({id: value}))
const ids = (list: {id: string}[]) => list.map((row) => row.id)

describe("applyManualOrder", () => {
    it("sorts arranged rows by their saved rank", () => {
        expect(ids(applyManualOrder(rows("a", "b", "c"), id, ["c", "a", "b"], "trail"))).toEqual([
            "c",
            "a",
            "b",
        ])
    })

    it("leads with rows the arrangement has not seen", () => {
        // A session you just started is the one you are about to use.
        expect(ids(applyManualOrder(rows("new", "a", "b"), id, ["b", "a"], "lead"))).toEqual([
            "new",
            "b",
            "a",
        ])
    })

    it("trails rows the arrangement has not seen", () => {
        // Arranging is how you promote an agent, so one you never placed must not displace it.
        expect(ids(applyManualOrder(rows("new", "a", "b"), id, ["b", "a"], "trail"))).toEqual([
            "b",
            "a",
            "new",
        ])
    })

    it("keeps the natural order when nothing is arranged", () => {
        expect(ids(applyManualOrder(rows("a", "b"), id, [], "lead"))).toEqual(["a", "b"])
    })

    it("keeps the natural order when the arrangement names none of these rows", () => {
        expect(ids(applyManualOrder(rows("a", "b"), id, ["x", "y"], "trail"))).toEqual(["a", "b"])
    })
})

describe("mergeManualOrder", () => {
    it("keeps a hidden id's slot while the visible ids rearrange around it", () => {
        // `b` is filtered out or past the row cap; it must not be dropped or moved.
        expect(mergeManualOrder(["a", "b", "c"], ["c", "a"])).toEqual(["c", "b", "a"])
    })

    it("leaves a longer arrangement intact when a filtered view writes a shorter one", () => {
        // Rows are filtered, windowed and capped before render, so a drop routinely sees a subset
        // of what has been arranged. A visible-only write would discard the rest.
        const saved = ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9", "a10", "a11", "a12"]
        const merged = mergeManualOrder(saved, ["a5", "a1", "a2", "a3", "a4"])
        expect(merged).toHaveLength(12)
        expect(merged.slice(0, 5)).toEqual(["a5", "a1", "a2", "a3", "a4"])
        expect(merged.slice(5)).toEqual(saved.slice(5))
    })

    it("appends visible ids the arrangement has never seen", () => {
        expect(mergeManualOrder(["a", "b"], ["b", "a", "c"])).toEqual(["b", "a", "c"])
    })

    it("takes the visible order when nothing is saved", () => {
        expect(mergeManualOrder([], ["b", "a"])).toEqual(["b", "a"])
    })

    it("leaves the saved order alone when nothing is visible", () => {
        expect(mergeManualOrder(["a", "b"], [])).toEqual(["a", "b"])
    })
})

describe("capManualOrder", () => {
    const order = ["a", "b", "c", "d", "e"]

    it("returns the order untouched when it fits", () => {
        expect(capManualOrder(order, ["a"], 5)).toEqual(order)
    })

    // The bug this exists for: a blind slice drops whatever sits past the cap, which after paging
    // is a row on screen — and an unknown row then leads its bucket, reordering the list.
    it("evicts off-screen ids before any visible one", () => {
        // b and c are off screen and nearest the tail, so they go; a keeps its slot.
        expect(capManualOrder(order, ["d", "e"], 3)).toEqual(["a", "d", "e"])
    })

    it("never drops a visible id", () => {
        const capped = capManualOrder(order, ["c", "e"], 3)
        expect(capped).toContain("c")
        expect(capped).toContain("e")
    })

    it("falls back to trimming the tail when everything is visible", () => {
        expect(capManualOrder(order, order, 3)).toEqual(["a", "b", "c"])
    })
})

describe("applyManualOrderByActivity", () => {
    interface Row {
        id: string
        at: string | null
    }
    const idOf = (row: Row) => row.id
    const atOf = (row: Row) => row.at
    const arranged = ["b", "a"]

    it("sorts the arranged rows by the saved order", () => {
        const rows: Row[] = [
            {id: "a", at: "2026-09-02T00:00:00Z"},
            {id: "b", at: "2026-09-01T00:00:00Z"},
        ]
        expect(applyManualOrderByActivity(rows, idOf, atOf, arranged).map(idOf)).toEqual(["b", "a"])
    })

    it("leads an unseen row that is newer than everything arranged", () => {
        const rows: Row[] = [
            {id: "a", at: "2026-09-02T00:00:00Z"},
            {id: "b", at: "2026-09-01T00:00:00Z"},
            {id: "new", at: "2026-09-03T00:00:00Z"},
        ]
        expect(applyManualOrderByActivity(rows, idOf, atOf, arranged).map(idOf)).toEqual([
            "new",
            "b",
            "a",
        ])
    })

    // A later page is OLDER than the head. Leading it would hoist stale rows over the arrangement.
    it("trails the older rows a later page brings in", () => {
        const rows: Row[] = [
            {id: "a", at: "2026-09-02T00:00:00Z"},
            {id: "b", at: "2026-09-01T00:00:00Z"},
            {id: "old1", at: "2026-08-20T00:00:00Z"},
            {id: "old2", at: "2026-08-19T00:00:00Z"},
        ]
        expect(applyManualOrderByActivity(rows, idOf, atOf, arranged).map(idOf)).toEqual([
            "b",
            "a",
            "old1",
            "old2",
        ])
    })

    it("trails a row that cannot prove it is newer", () => {
        const rows: Row[] = [
            {id: "a", at: "2026-09-02T00:00:00Z"},
            {id: "b", at: "2026-09-01T00:00:00Z"},
            {id: "undated", at: null},
        ]
        expect(applyManualOrderByActivity(rows, idOf, atOf, arranged).map(idOf)).toEqual([
            "b",
            "a",
            "undated",
        ])
    })

    it("leaves the rows alone when nothing is arranged", () => {
        const rows: Row[] = [
            {id: "x", at: "2026-09-02T00:00:00Z"},
            {id: "y", at: "2026-09-01T00:00:00Z"},
        ]
        expect(applyManualOrderByActivity(rows, idOf, atOf, []).map(idOf)).toEqual(["x", "y"])
    })
})
