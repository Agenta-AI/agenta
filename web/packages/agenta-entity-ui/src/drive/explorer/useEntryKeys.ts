import {type FocusEvent, type KeyboardEvent, type RefObject, useCallback, useState} from "react"

const ENTRY = "[data-drive-entry]"

/** The entry that has the focus in `root`, by its path. */
export const focusedEntry = (root: HTMLElement | null): HTMLElement | null => {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !root?.contains(active)) return null
    return active.closest<HTMLElement>(ENTRY)
}

export interface EntryKeys {
    /** The one entry in the Tab order. */
    current: string | null
    onFocus: (event: FocusEvent) => void
    /** True when the key moved the focus. */
    move: (event: KeyboardEvent) => boolean
}

/** One Tab stop for a virtual list or grid; the arrows, Home and End move the focus inside it. */
export function useEntryKeys({
    root,
    paths,
    columns,
    selected,
    scrollTo,
}: {
    root: RefObject<HTMLElement | null>
    paths: readonly string[]
    /** 1 for a list: Left and Right stay free. */
    columns: number
    selected: string | null
    scrollTo: (index: number) => void
}): EntryKeys {
    const [last, setLast] = useState<string | null>(null)
    const current =
        [last, selected].find((path) => path !== null && paths.includes(path)) ?? paths[0] ?? null

    const focusAt = useCallback(
        (index: number) => {
            const path = paths[index]
            if (path === undefined) return
            scrollTo(index)
            // A row far away mounts a few frames after the scroll.
            let tries = 5
            const focus = () => {
                const entry = root.current?.querySelector<HTMLElement>(
                    `[data-drive-entry="${CSS.escape(path)}"]`,
                )
                if (entry) entry.focus({preventScroll: true})
                else if (tries-- > 0) requestAnimationFrame(focus)
            }
            focus()
        },
        [root, paths, scrollTo],
    )
    const move = (event: KeyboardEvent): boolean => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false
        const at = paths.indexOf(focusedEntry(root.current)?.dataset.driveEntry ?? current ?? "")
        const to = (() => {
            switch (event.key) {
                case "ArrowDown":
                    return at + columns
                case "ArrowUp":
                    return at - columns
                case "ArrowRight":
                    return columns > 1 ? at + 1 : null
                case "ArrowLeft":
                    return columns > 1 ? at - 1 : null
                case "Home":
                    return 0
                case "End":
                    return paths.length - 1
                default:
                    return null
            }
        })()
        if (to === null) return false
        event.preventDefault()
        focusAt(Math.min(paths.length - 1, Math.max(0, to)))
        return true
    }
    const onFocus = (event: FocusEvent) => {
        if (!(event.target instanceof HTMLElement)) return
        const path = event.target.closest<HTMLElement>(ENTRY)?.dataset.driveEntry
        if (path !== undefined) setLast(path)
    }
    return {current, onFocus, move}
}
