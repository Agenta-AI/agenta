/** The one name field of the explorer: a new entry, or an entry (or the open file) being renamed. */
import {useCallback, useMemo, useState} from "react"

import {
    type DriveNameProblem,
    joinPath,
    nameOf,
    newDriveName,
    parentOf,
    validateDriveName,
} from "@agenta/entities/drive"
import {createT} from "@agenta/i18n"
import driveBrowserCatalog from "@agenta/i18n/catalogs/entityUi.driveBrowser"

import type {DriveWrites} from "../useDriveWrites"

import type {DriveNaming} from "./driveView"

type Edit =
    | {kind: "new"; item: "folder" | "file"; folder: string}
    | {kind: "rename"; path: string; isFolder: boolean}

const tNow = createT(driveBrowserCatalog)

const problemText = (problem: DriveNameProblem | null): string | null => {
    switch (problem) {
        case null:
            return null
        case "empty":
            return tNow("entityUi.driveBrowser.nameEmpty")
        case "slash":
            return tNow("entityUi.driveBrowser.nameSlash")
        case "reserved":
            return tNow("entityUi.driveBrowser.nameReserved")
        case "taken":
            return tNow("entityUi.driveBrowser.nameTaken")
    }
}

export function useDriveNaming({
    writes,
    enabled,
    siblingsOf,
    beforeRename,
    onCreated,
    onRenamed,
    onCancelled,
}: {
    writes: DriveWrites
    /** Off closes an open field (the window became a phone). */
    enabled: boolean
    siblingsOf: (folder: string) => string[]
    /** Writes the open file's unsaved text first. False: it did not save, so nothing moves. */
    beforeRename: (path: string) => Promise<boolean>
    onCreated: (item: "folder" | "file", path: string) => void
    onRenamed: (from: string, to: string) => void
    /** The entry whose rename was cancelled; null: a new one. */
    onCancelled: (renamed: string | null) => void
}) {
    const [edit, setEdit] = useState<Edit | null>(null)
    if (edit && !enabled) setEdit(null)

    const startNew = useCallback(
        (item: "folder" | "file", folder: string) => setEdit({kind: "new", item, folder}),
        [],
    )
    const startRename = useCallback(
        (path: string, isFolder: boolean) => {
            if (writes.canChange(path)) setEdit({kind: "rename", path, isFolder})
        },
        [writes],
    )
    const cancel = useCallback(() => {
        setEdit(null)
        onCancelled(edit?.kind === "rename" ? edit.path : null)
    }, [edit, onCancelled])

    const naming = useMemo<DriveNaming | null>(() => {
        if (!edit) return null
        if (edit.kind === "new") {
            const {item, folder} = edit
            const siblings = siblingsOf(folder)
            return {
                kind: "new",
                item,
                field: {
                    initial: newDriveName(item, siblings),
                    problemOf: (name) => problemText(validateDriveName(name, siblings)),
                    onCancel: cancel,
                    onCommit: async (name) => {
                        const path = joinPath(folder, name)
                        const landed = await writes.create(item, path)
                        if (landed) {
                            setEdit(null)
                            onCreated(item, path)
                        }
                        return landed
                    },
                },
            }
        }
        const {path, isFolder} = edit
        const current = nameOf(path)
        const siblings = siblingsOf(parentOf(path))
        return {
            kind: "rename",
            path,
            field: {
                initial: current,
                problemOf: (name) => problemText(validateDriveName(name, siblings, current)),
                onCancel: cancel,
                onCommit: async (name) => {
                    if (name === current) {
                        cancel()
                        return true
                    }
                    if (!(await beforeRename(path))) return false
                    const landed = await (isFolder
                        ? writes.renameEmptyFolder(path, name)
                        : writes.renameFile(path, name))
                    if (landed) {
                        setEdit(null)
                        onRenamed(path, joinPath(parentOf(path), name))
                    }
                    return landed
                },
            },
        }
    }, [edit, siblingsOf, writes, beforeRename, onCreated, onRenamed, cancel])

    return {naming, startNew, startRename}
}
