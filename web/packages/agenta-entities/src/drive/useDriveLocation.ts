/**
 * useDriveLocation: WHERE the explorer is. The open path (a folder or a file, persisted per drive so
 * a close and reopen restores it) with its back / forward history, and the selected row inside the
 * open folder, which is a different thing: a click selects, a double click opens.
 *
 * Handles `mountId` arriving late, NOT one drive being swapped for another: that invalidates every
 * mount-scoped hook at once and is handled by remounting (see `useDriveGeneration`).
 */
import {useCallback, useEffect, useRef, useState} from "react"

import {atom, useAtom} from "jotai"
import {atomFamily} from "jotai-family"

import {
    currentDriveHistoryPath,
    type DriveHistory,
    EMPTY_DRIVE_HISTORY,
    pushDriveHistory,
    replaceDriveHistory,
    stepDriveHistory,
} from "./driveHistory"
import {parentOf} from "./driveTreeView"

/** Last open path per drive (keyed by mount id). Module-level: it survives an unmount. */
const driveLocationAtomFamily = atomFamily((_mountId: string) => atom<string | null>(null))

/** The row to select after a move: the one on the way to where the person was. */
const childTowards = (folder: string, path: string): string | null => {
    const prefix = folder ? `${folder}/` : ""
    if (path === folder || !path.startsWith(prefix)) return null
    return prefix + path.slice(prefix.length).split("/")[0]
}

export function useDriveLocation({
    mountId,
    initialPath,
    initialPathSeq,
}: {
    mountId: string
    initialPath?: string | null
    /** Bump to re-open the same `initialPath` (a chat link clicked twice). */
    initialPathSeq?: number
}) {
    // "" is not a drive: read as empty and never written; the effect below adopts the real slot.
    const hasMount = Boolean(mountId)
    const [persistedRaw, persist] = useAtom(driveLocationAtomFamily(mountId))
    const persisted = hasMount ? persistedRaw : null

    const [history, setHistory] = useState<DriveHistory>(() =>
        pushDriveHistory(EMPTY_DRIVE_HISTORY, initialPath ?? persisted ?? ""),
    )
    const path = currentDriveHistoryPath(history) ?? ""
    const [selected, setSelected] = useState<string | null>(null)
    const pathRef = useRef(path)
    pathRef.current = path
    const historyRef = useRef(history)
    historyRef.current = history

    // Only a real pick (not the root default) is worth restoring later.
    const chosen = useRef(false)
    const move = useCallback(
        (next: DriveHistory) => {
            const to = currentDriveHistoryPath(next) ?? ""
            chosen.current = true
            setSelected(childTowards(to, pathRef.current))
            setHistory(next)
            if (hasMount) persist(to)
        },
        [hasMount, persist],
    )
    const open = useCallback(
        (next: string) => move(pushDriveHistory(historyRef.current, next)),
        [move],
    )
    /** A rename keeps its place in the history. */
    const replace = useCallback(
        (next: string) => move(replaceDriveHistory(historyRef.current, next)),
        [move],
    )
    const step = useCallback(
        (delta: -1 | 1): boolean => {
            const next = stepDriveHistory(historyRef.current, delta)
            if (next === historyRef.current) return false
            move(next)
            return true
        },
        [move],
    )
    /** False at the root: there is nothing above it. */
    const goUp = useCallback((): boolean => {
        if (!pathRef.current) return false
        open(parentOf(pathRef.current))
        return true
    }, [open])

    // Once the drive's id resolves: adopt its stored path, or flush a pick made before it. Once.
    const adopted = useRef(hasMount)
    useEffect(() => {
        if (!hasMount || adopted.current) return
        adopted.current = true
        if (chosen.current) persist(path)
        else if (persisted) setHistory((h) => pushDriveHistory(h, persisted))
    }, [hasMount, path, persisted, persist])

    // A CHANGED `initialPath` while open: the host routes a chat link here.
    useEffect(() => {
        if (initialPath != null) open(initialPath)
    }, [initialPath, initialPathSeq])

    return {path, open, replace, step, goUp, selected, setSelected}
}
