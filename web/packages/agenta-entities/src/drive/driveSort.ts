/** Folder-content order: folders first, then files, each group by the sort. */
import {fileTypeLabel} from "./driveKinds"
import {type DriveTreeNode} from "./driveTree"

export const DRIVE_SORT_KEYS = ["name", "kind", "modified", "size"] as const
export type DriveSortKey = (typeof DRIVE_SORT_KEYS)[number]

/** "natural": A to Z, newest first, largest first. */
type DriveSortDirection = "natural" | "reversed"

export interface DriveSort {
    key: DriveSortKey
    direction: DriveSortDirection
}

export const DEFAULT_DRIVE_SORT: DriveSort = {key: "name", direction: "natural"}

/** Another key starts in its natural direction; the same key turns around. */
export const nextDriveSort = (sort: DriveSort, key: DriveSortKey): DriveSort => ({
    key,
    direction: sort.key === key && sort.direction === "natural" ? "reversed" : "natural",
})

/** The order of the "Name" sort; the dot of a hidden file does not count. */
export const compareEntryNames = (a: string, b: string): number =>
    a.replace(/^\./, "").localeCompare(b.replace(/^\./, ""))

const byName = (a: DriveTreeNode, b: DriveTreeNode) => compareEntryNames(a.name, b.name)

const itemCount = (node: DriveTreeNode) => node.itemCount ?? node.children.length

const byKey = (key: DriveSortKey, a: DriveTreeNode, b: DriveTreeNode): number => {
    switch (key) {
        case "name":
            return 0
        case "kind":
            return a.isFolder ? 0 : fileTypeLabel(a.path).localeCompare(fileTypeLabel(b.path))
        case "modified":
            return (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0)
        case "size":
            return a.isFolder ? itemCount(b) - itemCount(a) : (b.size ?? 0) - (a.size ?? 0)
    }
}

const NONE: ReadonlySet<string> = new Set()

/** `fresh`: what was just made or uploaded, held at the top until the folder changes. */
export const sortDriveEntries = (
    nodes: readonly DriveTreeNode[],
    {key, direction}: DriveSort,
    fresh: ReadonlySet<string> = NONE,
): DriveTreeNode[] => {
    const sign = direction === "natural" ? 1 : -1
    return [...nodes].sort((a, b) => {
        const aFresh = fresh.has(a.path)
        if (aFresh !== fresh.has(b.path)) return aFresh ? -1 : 1
        if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1
        return sign * (byKey(key, a, b) || byName(a, b))
    })
}
