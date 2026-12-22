import {describe, expect, it} from "vitest"

import {arrangeSessionTree, sessionTreeTalks, type SessionTreeRow} from "../../src/tree"

interface Item {
    id: string
    parent?: string
    group?: string
    running?: boolean
}

const opts = {
    id: (item: Item) => item.id,
    parentId: (item: Item) => item.parent,
}

const ids = (rows: SessionTreeRow<Item>[]) => rows.map((row) => row.id)
const guides = (row: SessionTreeRow<Item>) => row.columns.map((column) => column.guide)
const rowOf = (rows: SessionTreeRow<Item>[], id: string) => rows.find((row) => row.id === id)!

describe("arrangeSessionTree", () => {
    it("puts a tree where its newest member was, children in list order", () => {
        // `c1` has the newest activity, so its whole tree leads.
        const rows = arrangeSessionTree<Item>(
            [{id: "c1", parent: "p"}, {id: "r"}, {id: "c2", parent: "p"}, {id: "p"}],
            opts,
        )
        expect(ids(rows)).toEqual(["p", "c1", "c2", "r"])
        expect(rows.map((row) => row.depth)).toEqual([0, 1, 1, 0])
        expect(guides(rowOf(rows, "c1"))).toEqual(["tee"])
        expect(guides(rowOf(rows, "c2"))).toEqual(["elbow"])
    })

    it("carries a parent's line past a deeper subtree", () => {
        const rows = arrangeSessionTree<Item>(
            [{id: "p"}, {id: "a", parent: "p"}, {id: "a1", parent: "a"}, {id: "b", parent: "p"}],
            opts,
        )
        expect(ids(rows)).toEqual(["p", "a", "a1", "b"])
        expect(guides(rowOf(rows, "a1"))).toEqual(["pipe", "elbow"])
        // The last child's own column below its last level is empty.
        const deep = arrangeSessionTree<Item>(
            [{id: "p"}, {id: "a", parent: "p"}, {id: "a1", parent: "a"}],
            opts,
        )
        expect(guides(rowOf(deep, "a1"))).toEqual(["none", "elbow"])
    })

    it("keeps a hand-placed parent where it was dragged, not at its newest child", () => {
        const items: Item[] = [{id: "c", parent: "p"}, {id: "q"}, {id: "p"}]
        expect(ids(arrangeSessionTree(items, opts))).toEqual(["p", "c", "q"])
        expect(ids(arrangeSessionTree(items, {...opts, placed: new Set(["p", "q"])}))).toEqual([
            "q",
            "p",
            "c",
        ])
    })

    it("makes a child whose parent is not in the list a flush detached root", () => {
        const rows = arrangeSessionTree<Item>([{id: "x"}, {id: "o", parent: "gone"}], opts)
        const orphan = rowOf(rows, "o")
        expect(orphan.detached).toBe(true)
        // Flush, no guide: an indent would read as a child of the row above.
        expect(orphan.depth).toBe(0)
        expect(orphan.columns).toEqual([])
    })

    it("survives a cycle without looping and keeps the rows", () => {
        const rows = arrangeSessionTree<Item>(
            [
                {id: "a", parent: "b"},
                {id: "b", parent: "a"},
                {id: "c", parent: "b"},
            ],
            opts,
        )
        expect(new Set(ids(rows))).toEqual(new Set(["a", "b", "c"]))
        // `c` is not in the cycle, so it still hangs under `b`.
        expect(rowOf(rows, "c").depth).toBeGreaterThan(rowOf(rows, "b").depth)
    })

    it("keeps a session that names itself as its parent detached, with no title", () => {
        const rows = arrangeSessionTree<Item>([{id: "a", parent: "a"}], {
            ...opts,
            title: (item) => `T-${item.id}`,
        })
        expect(rows[0]).toMatchObject({depth: 0, detached: true, startedBy: null})
    })

    it("hides a collapsed row's children but still counts them", () => {
        const rows = arrangeSessionTree<Item>(
            [{id: "p"}, {id: "a", parent: "p"}, {id: "a1", parent: "a"}, {id: "b", parent: "p"}],
            {...opts, collapsed: new Set(["p"])},
        )
        expect(ids(rows)).toEqual(["p"])
        expect(rows[0]).toMatchObject({collapsed: true, childCount: 2, descendantCount: 3})
        expect(rows[0].drop).toBeNull()
    })

    it("keeps the open session in view under a collapsed row, without its siblings", () => {
        const items: Item[] = [
            {id: "p"},
            {id: "a", parent: "p"},
            {id: "a1", parent: "a"},
            {id: "a2", parent: "a"},
            {id: "b", parent: "p"},
        ]
        const rows = arrangeSessionTree<Item>(items, {
            ...opts,
            collapsed: new Set(["p"]),
            focusId: "a1",
        })
        // `a` is not collapsed, but it sits under `p`, so its other child stays hidden too.
        expect(ids(rows)).toEqual(["p", "a", "a1"])
        // The row stays collapsed: its toggle still says so and counts every child.
        expect(rows[0]).toMatchObject({collapsed: true, descendantCount: 4})
        expect(rows[0].drop).not.toBeNull()
        expect(guides(rowOf(rows, "a"))).toEqual(["elbow"])
        // Focus on a row that is not under the collapsed one changes nothing.
        expect(
            ids(
                arrangeSessionTree<Item>(items, {...opts, collapsed: new Set(["p"]), focusId: "q"}),
            ),
        ).toEqual(["p"])
    })

    it("never crosses headings: a parent under another heading leaves a detached root", () => {
        const rows = arrangeSessionTree<Item>(
            [
                {id: "p", group: "pinned"},
                {id: "x", group: "recent"},
                {id: "c", parent: "p", group: "recent"},
            ],
            {...opts, groupOf: (item) => item.group ?? ""},
        )
        expect(ids(rows)).toEqual(["p", "x", "c"])
        expect(rowOf(rows, "c").detached).toBe(true)
        expect(rowOf(rows, "p").childCount).toBe(0)
    })

    it("draws the focused row's line to its root as lineage, and nothing else", () => {
        const rows = arrangeSessionTree<Item>(
            [{id: "p"}, {id: "a", parent: "p"}, {id: "a1", parent: "a"}, {id: "b", parent: "p"}],
            {...opts, focusId: "a1"},
        )
        expect(rowOf(rows, "p").drop?.tone).toBe("lineage")
        expect(rowOf(rows, "a").columns[0].bend?.tone).toBe("lineage")
        expect(rowOf(rows, "a1").columns[1].bend?.tone).toBe("lineage")
        expect(rowOf(rows, "b").columns[0].bend?.tone).toBe("base")
        // The sibling's line between `a1` and `b` belongs to `b`, not to the lineage.
        expect(rowOf(rows, "a1").columns[0].bottom?.tone).toBe("base")
    })

    it("lights a talking line from the parent down, one piece per step", () => {
        const rows = arrangeSessionTree<Item>(
            [{id: "p"}, {id: "a", parent: "p"}, {id: "b", parent: "p"}],
            {...opts, talks: [{parentId: "p", childId: "b", direction: "down"}]},
        )
        const steps = [
            rowOf(rows, "p").drop,
            rowOf(rows, "a").columns[0].top,
            rowOf(rows, "a").columns[0].bottom,
            rowOf(rows, "b").columns[0].top,
            rowOf(rows, "b").columns[0].bend,
        ].map((piece) => piece?.pulses[0])
        expect(steps.map((pulse) => pulse?.index)).toEqual([0, 1, 2, 3, 4])
        expect(new Set(steps.map((pulse) => pulse?.count))).toEqual(new Set([5]))
        expect(new Set(steps.map((pulse) => pulse?.edge))).toEqual(new Set(["b:down"]))
        // `a` is not talking: its own bend stays dark.
        expect(rowOf(rows, "a").columns[0].bend?.pulses).toEqual([])
    })

    it("stops the indent at maxDepth and names the parent of a deeper row", () => {
        const chain: Item[] = ["l0", "l1", "l2", "l3", "l4"].map((id, index, all) => ({
            id,
            parent: index ? all[index - 1] : undefined,
        }))
        const rows = arrangeSessionTree(chain, {...opts, maxDepth: 2, title: (item) => item.id})
        expect(rows.map((row) => row.depth)).toEqual([0, 1, 2, 2, 2])
        expect(rowOf(rows, "l3").startedBy).toBe("l2")
        // No bend into a row at the same depth as its parent, and no drop down to it.
        expect(rowOf(rows, "l3").columns.some((column) => column.bend)).toBe(false)
        expect(rowOf(rows, "l2").drop).toBeNull()
        expect(rowOf(rows, "l2").startedBy).toBeNull()
    })

    it("names a parent under another heading, and says nothing for a missing one", () => {
        const rows = arrangeSessionTree<Item>(
            [
                {id: "p", group: "a"},
                {id: "c", parent: "p", group: "b"},
                {id: "o", parent: "gone", group: "b"},
            ],
            {...opts, groupOf: (item) => item.group ?? "", title: (item) => `T-${item.id}`},
        )
        expect(rowOf(rows, "c")).toMatchObject({detached: true, startedBy: "T-p"})
        expect(rowOf(rows, "o")).toMatchObject({detached: true, startedBy: null})
    })

    it("marks the collapsed row above a hidden talking child", () => {
        const rows = arrangeSessionTree<Item>(
            [{id: "p"}, {id: "a", parent: "p"}, {id: "a1", parent: "a"}],
            {
                ...opts,
                collapsed: new Set(["p"]),
                talks: [{parentId: "a", childId: "a1", direction: "down"}],
            },
        )
        expect(ids(rows)).toEqual(["p"])
        expect(rows[0].talkHidden).toBe(true)
    })

    it("puts a hidden talk on the collapsed row, not on a shown row of the open branch", () => {
        const rows = arrangeSessionTree<Item>(
            [{id: "p"}, {id: "a", parent: "p"}, {id: "a1", parent: "a"}, {id: "a2", parent: "a"}],
            {
                ...opts,
                collapsed: new Set(["p"]),
                focusId: "a1",
                talks: [{parentId: "a", childId: "a2", direction: "down"}],
            },
        )
        expect(ids(rows)).toEqual(["p", "a", "a1"])
        expect(rowOf(rows, "p").talkHidden).toBe(true)
        expect(rowOf(rows, "a").talkHidden).toBe(false)
    })

    it("runs a report up the line in reverse", () => {
        const rows = arrangeSessionTree<Item>([{id: "p"}, {id: "c", parent: "p"}], {
            ...opts,
            talks: [{parentId: "p", childId: "c", direction: "up"}],
        })
        expect(rowOf(rows, "c").columns[0].bend?.pulses[0].index).toBe(0)
        expect(rowOf(rows, "p").drop?.pulses[0].index).toBe(2)
    })
})

describe("sessionTreeTalks", () => {
    const items: Item[] = [
        {id: "p"},
        {id: "run", parent: "p", running: true},
        {id: "done", parent: "p"},
        {id: "orphan", parent: "gone", running: true},
    ]
    const talks = sessionTreeTalks(items, {
        ...opts,
        running: (item) => Boolean(item.running),
        reported: new Set(["done"]),
    })

    it("talks down to a running child and up from one that just stopped", () => {
        expect(talks).toEqual([
            {parentId: "p", childId: "run", direction: "down"},
            {parentId: "p", childId: "done", direction: "up"},
        ])
    })

    it("ignores a child whose parent is not in the list", () => {
        expect(talks.some((talk) => talk.childId === "orphan")).toBe(false)
    })
})
