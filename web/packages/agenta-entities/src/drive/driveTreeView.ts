import {type DriveTreeNode} from "./driveTree"

/** One line of a folder's list: an entry, or the placeholder of a level that still loads. */
export type DriveListRow =
    | {kind: "entry"; node: DriveTreeNode; depth: number; open: boolean}
    | {kind: "loading"; folder: string; depth: number}
    | {kind: "failed"; folder: string; depth: number}

/** What is known of a folder's level. "loaded" with no children is an empty folder. */
export type DriveLevelState = "loading" | "failed" | "loaded"

/** The visible lines: a folder in `expanded` shows its level in place, sorted as its parent is. */
export const listDriveRows = (
    nodes: readonly DriveTreeNode[],
    {
        expanded,
        levelOf,
        sort,
    }: {
        expanded: ReadonlySet<string>
        levelOf: (folder: string) => DriveLevelState
        sort: (nodes: readonly DriveTreeNode[]) => DriveTreeNode[]
    },
): DriveListRow[] => {
    const rows: DriveListRow[] = []
    const walk = (level: readonly DriveTreeNode[], depth: number) => {
        for (const node of sort(level)) {
            const open = node.isFolder && expanded.has(node.path)
            rows.push({kind: "entry", node, depth, open})
            if (!open) continue
            if (node.children.length) walk(node.children, depth + 1)
            else {
                const state = levelOf(node.path)
                if (state !== "loaded")
                    rows.push({kind: state, folder: node.path, depth: depth + 1})
            }
        }
    }
    walk(nodes, 0)
    return rows
}

/** Best-effort "is this a FILE?" from the NAME alone: a real extension, but not a bare dot-name
 * (`.claude` is a folder, `.gitignore`-style names are indistinguishable and lose here). Only for the
 * window BEFORE the listing lands — a path's real kind is the backend's `is_folder`, and every caller
 * corrects itself the moment the level resolves. */
export const looksLikeFilePath = (path: string): boolean => {
    const leaf = path.split("/").pop() ?? ""
    return /\.[a-z0-9]{1,8}$/i.test(leaf) && !leaf.startsWith(".")
}

/** The folder that holds a path ("" for a top-level one). */
export const parentOf = (path: string): string => {
    const i = path.lastIndexOf("/")
    return i < 0 ? "" : path.slice(0, i)
}

/** The leaf name of a path. */
export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1)

/** `folder/name`, or just `name` at the root. */
export const joinPath = (folder: string, name: string): string =>
    folder ? `${folder}/${name}` : name
