import type {FileTreeFile} from "./file-tree"

interface FolderNode {
    path: string
    files: FileTreeFile[]
    folders: Map<string, FolderNode>
}

export type FileTreeRow =
    | {kind: "folder"; path: string; depth: number; open: boolean}
    | {kind: "file"; path: string; depth: number; file: FileTreeFile}

const newFolder = (path: string): FolderNode => ({path, files: [], folders: new Map()})
const byPath = (a: {path: string}, b: {path: string}) => a.path.localeCompare(b.path)

/** Folders from file paths; "a/b/c.md" makes "a" and "a/b". */
export const buildFileTree = (files: readonly FileTreeFile[]): FolderNode => {
    const root = newFolder("")
    for (const file of files) {
        const parts = file.path.split("/").slice(0, -1)
        let folder = root
        for (const part of parts) {
            const path = folder.path ? `${folder.path}/${part}` : part
            let child = folder.folders.get(part)
            if (!child) {
                child = newFolder(path)
                folder.folders.set(part, child)
            }
            folder = child
        }
        folder.files.push(file)
    }
    return root
}

/** The rows on screen: pinned files, then files, then folders. `reveal` opens the folders above it. */
export const visibleTreeRows = (
    root: FolderNode,
    folded: ReadonlySet<string>,
    reveal: string | null,
): FileTreeRow[] => {
    const rows: FileTreeRow[] = []
    const walk = (folder: FolderNode, depth: number) => {
        const pinned = folder.files.filter((file) => file.pinned)
        const rest = folder.files.filter((file) => !file.pinned).sort(byPath)
        for (const file of [...pinned, ...rest])
            rows.push({kind: "file", path: file.path, depth, file})
        for (const child of [...folder.folders.values()].sort(byPath)) {
            const open = !folded.has(child.path) || Boolean(reveal?.startsWith(`${child.path}/`))
            rows.push({kind: "folder", path: child.path, depth, open})
            if (open) walk(child, depth + 1)
        }
    }
    walk(root, 0)
    return rows
}
