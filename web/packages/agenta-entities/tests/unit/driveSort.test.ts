import {describe, expect, it} from "vitest"

import {
    DEFAULT_DRIVE_SORT,
    nextDriveSort,
    sortDriveEntries,
    type DriveSortKey,
} from "../../src/drive/driveSort"
import {type DriveTreeNode} from "../../src/drive/driveTree"

const file = (name: string, size = 0, modifiedAt?: number): DriveTreeNode => ({
    name,
    path: name,
    isFolder: false,
    size,
    modifiedAt,
    children: [],
})
const folder = (name: string): DriveTreeNode => ({name, path: name, isFolder: true, children: []})

const by = (key: DriveSortKey) => ({key, direction: "natural"}) as const

const names = (nodes: DriveTreeNode[]) => nodes.map((node) => node.name)

describe("sortDriveEntries", () => {
    const entries = [
        file("b.md", 10, 5),
        folder("zeta"),
        file("a.md", 30, 1),
        folder("alpha"),
        file("c.md", 20),
    ]

    it("folders come first, alpha within each group, by name", () => {
        expect(sortDriveEntries(entries, by("name")).map((n) => n.name)).toEqual([
            "alpha",
            "zeta",
            "a.md",
            "b.md",
            "c.md",
        ])
    })

    it("modified: newest files first, folders keep name order, undated files last", () => {
        expect(sortDriveEntries(entries, by("modified")).map((n) => n.name)).toEqual([
            "alpha",
            "zeta",
            "b.md",
            "a.md",
            "c.md",
        ])
    })

    it("size: largest files first, folders keep name order", () => {
        expect(sortDriveEntries(entries, by("size")).map((n) => n.name)).toEqual([
            "alpha",
            "zeta",
            "a.md",
            "c.md",
            "b.md",
        ])
    })

    it("kind: files group by their type, folders keep name order", () => {
        const mixed = [file("b.py"), file("a.md"), folder("zeta"), file("a.py"), folder("alpha")]
        expect(names(sortDriveEntries(mixed, by("kind")))).toEqual([
            "alpha",
            "zeta",
            "a.md",
            "a.py",
            "b.py",
        ])
    })

    it("size: the folder with the most items is the largest", () => {
        const folders = [
            {...folder("few"), itemCount: 2},
            {...folder("many"), itemCount: 9},
        ]
        expect(names(sortDriveEntries(folders, by("size")))).toEqual(["many", "few"])
    })

    it("reversed turns each group around, and folders still come first", () => {
        expect(names(sortDriveEntries(entries, {key: "name", direction: "reversed"}))).toEqual([
            "zeta",
            "alpha",
            "c.md",
            "b.md",
            "a.md",
        ])
    })

    it("a hidden file sorts by the name after its dot", () => {
        const hidden = [file("b.md"), file(".c.md"), file("a.md")]
        expect(names(sortDriveEntries(hidden, by("name")))).toEqual(["a.md", "b.md", ".c.md"])
    })

    it("what was just made stays at the top, over the folders", () => {
        const sorted = sortDriveEntries(entries, by("name"), new Set(["c.md"]))
        expect(names(sorted)).toEqual(["c.md", "alpha", "zeta", "a.md", "b.md"])
    })

    it("does not mutate the input", () => {
        const copy = [...entries]
        sortDriveEntries(entries, by("size"))
        expect(entries).toEqual(copy)
    })
})

describe("sortDriveEntries folders by modified", () => {
    it("orders folders newest first when they carry a time, name order for the rest", () => {
        const nodes = [
            {name: "old", path: "old", isFolder: true, children: [], modifiedAt: 1},
            {name: "untimed", path: "untimed", isFolder: true, children: []},
            {name: "new", path: "new", isFolder: true, children: [], modifiedAt: 5},
            {name: "a.md", path: "a.md", isFolder: false, children: [], modifiedAt: 3},
        ]
        expect(sortDriveEntries(nodes, by("modified")).map((n) => n.name)).toEqual([
            "new",
            "old",
            "untimed",
            "a.md",
        ])
    })
})

describe("nextDriveSort", () => {
    it("turns the same key around, and starts another key in its natural direction", () => {
        const reversed = nextDriveSort(DEFAULT_DRIVE_SORT, "name")
        expect(reversed).toEqual({key: "name", direction: "reversed"})
        expect(nextDriveSort(reversed, "name")).toEqual({key: "name", direction: "natural"})
        expect(nextDriveSort(reversed, "size")).toEqual({key: "size", direction: "natural"})
    })
})
