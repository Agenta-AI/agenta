/**
 * useDriveListing: from the drive, the filters and the open place to what the explorer shows. It
 * picks the directories to keep loaded, loads them lazily, applies the filters, folds in the
 * uploads and builds the tree. Pure derivation: it owns no intent of the person.
 */
import {useCallback, useMemo, useState} from "react"

import {
    buildDriveTree,
    type DriveLevelState,
    driveHasMixedOrigins,
    type DriveTreeNode,
    fileOrigin,
    isHiddenPath,
    looksLikeFilePath,
    type SessionDriveData,
} from "@agenta/entities/drive"
import {type MountFile} from "@agenta/entities/session"

import {useLazyDriveTree} from "./useLazyDriveTree"

const indexTree = (tree: DriveTreeNode[]): Map<string, DriveTreeNode> => {
    const byPath = new Map<string, DriveTreeNode>()
    const walk = (nodes: DriveTreeNode[]) => {
        for (const node of nodes) {
            byPath.set(node.path, node)
            walk(node.children)
        }
    }
    walk(tree)
    return byPath
}

export function useDriveListing({
    drive,
    uploadFiles,
    path,
    folderHint,
    expanded,
    searching,
    showTemporary,
    showHidden,
    showGitignored,
}: {
    drive: SessionDriveData
    /** In-flight uploads as synthetic files, nested in their folder by the tree builder. */
    uploadFiles: MountFile[]
    /** The open folder or file. */
    path: string
    /** A path known to be a folder; beats the name guess (`v1.2/` is a folder). */
    folderHint?: string | null
    /** Folders opened in place (full page). */
    expanded: ReadonlySet<string>
    /** A search needs the whole tree. */
    searching: boolean
    showTemporary: boolean
    showHidden: boolean
    showGitignored: boolean
}) {
    // The kind of the open path, once its own level told; the name guess covers the time before.
    const [known, setKnown] = useState<{path: string; isFolder: boolean} | null>(null)
    const isFolder =
        path === "" ||
        (known?.path === path ? known.isFolder : path === folderHint || !looksLikeFilePath(path))
    const activePaths = useMemo(
        () => [...new Set(["", ...expanded, ...(isFolder ? [path] : [])])],
        [expanded, path, isFolder],
    )
    const lazy = useLazyDriveTree(drive, activePaths, searching, showGitignored)
    const {files, loadedDirs, failedDirs} = lazy

    // A home drive shown at the root (no session folder) holds no session file at all.
    const mixed = useMemo(
        () => !drive.homeAtRoot && driveHasMixedOrigins(files, drive.otherDrives),
        [files, drive.otherDrives, drive.homeAtRoot],
    )
    /** Lives only in this conversation's folder. */
    const isTemporary = useCallback(
        (at: string) => mixed && fileOrigin(at, drive.otherDrives) === "session",
        [mixed, drive.otherDrives],
    )
    const tree = useMemo(() => {
        const shown = files.filter(
            (file) =>
                (showTemporary || !isTemporary(file.path)) &&
                (showHidden || !isHiddenPath(file.path)),
        )
        // Listed files first: an upload that landed gives way to the real entry of its path.
        return buildDriveTree([...shown, ...uploadFiles])
    }, [files, uploadFiles, isTemporary, showTemporary, showHidden])
    const nodeByPath = useMemo(() => indexTree(tree), [tree])

    const node = nodeByPath.get(path)
    if (path && node && (known?.path !== path || known.isFolder !== node.isFolder))
        setKnown({path, isFolder: node.isFolder})

    const levelOf = useCallback(
        (folder: string): DriveLevelState =>
            loadedDirs.has(folder) ? "loaded" : failedDirs.has(folder) ? "failed" : "loading",
        [loadedDirs, failedDirs],
    )
    // `.gitignore` in the open folder or above it: only then can a listing leave a file out.
    const inGitScope = useMemo(
        () =>
            files.some((file) => {
                if (!/(^|\/)\.gitignore$/.test(file.path)) return false
                const dir = file.path.slice(0, -".gitignore".length)
                return `${path}/`.startsWith(dir)
            }),
        [files, path],
    )
    return {lazy, tree, nodeByPath, isFolder, isTemporary, levelOf, inGitScope}
}

export type DriveListing = ReturnType<typeof useDriveListing>
