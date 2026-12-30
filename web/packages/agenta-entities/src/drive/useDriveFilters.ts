/**
 * The explorer's search term, listing filters and persisted view preferences. The hidden toggle is
 * session state seeded from its preference: the menu writes both, a reveal writes the session copy
 * only. Git-ignored files have no toggle: only a reveal shows them.
 */
import {useCallback, useDeferredValue, useState} from "react"

import {useAtom, useAtomValue} from "jotai"
import {atomWithStorage} from "jotai/utils"

import {DEFAULT_DRIVE_SORT, type DriveSort, type DriveSortKey, nextDriveSort} from "./driveSort"

export type DriveViewMode = "list" | "grid"

// Read from storage on init: the session copies below seed from these on first render, and the
// pane is client-only.
const pref = <T>(key: string, initial: T) =>
    atomWithStorage<T>(`agenta:drive:${key}`, initial, undefined, {getOnInit: true})

const driveViewModeAtom = pref<DriveViewMode>("view-mode", "list")
const driveSortAtom = pref<DriveSort>("sort-order", DEFAULT_DRIVE_SORT)
const driveShowHiddenPrefAtom = pref("show-hidden", false)
// On by default; the toggle narrows to the persistent files.
const driveShowTemporaryAtom = pref("show-temporary", true)

/** The folder view the user last picked, for a skeleton drawn before the explorer loads. */
export const useDriveViewMode = (): DriveViewMode => useAtomValue(driveViewModeAtom)

export function useDriveFilters() {
    const [search, setSearch] = useState("")
    const [view, setView] = useAtom(driveViewModeAtom)
    const [sort, setSort] = useAtom(driveSortAtom)
    const [showTemporary, setShowTemporary] = useAtom(driveShowTemporaryAtom)
    const [showHiddenPref, setShowHiddenPref] = useAtom(driveShowHiddenPrefAtom)
    const [showHidden, setShowHidden] = useState(showHiddenPref)
    const [showGitignored, setShowGitignored] = useState(false)
    // Both copies take the next of the SHOWN value (a reveal can leave them differing).
    const toggleHidden = useCallback(() => {
        const next = !showHidden
        setShowHiddenPref(next)
        setShowHidden(next)
    }, [showHidden, setShowHiddenPref])
    const toggleTemporary = useCallback(
        () => setShowTemporary((shown) => !shown),
        [setShowTemporary],
    )
    const pickSort = useCallback(
        (key: DriveSortKey) => setSort((current) => nextDriveSort(current, key)),
        [setSort],
    )
    // The input updates now; the results trail a frame.
    const deferredSearch = useDeferredValue(search).trim()

    return {
        search,
        setSearch,
        deferredSearch,
        showTemporary,
        toggleTemporary,
        showHidden,
        setShowHidden,
        toggleHidden,
        showGitignored,
        setShowGitignored,
        view,
        setView,
        sort,
        pickSort,
    }
}
