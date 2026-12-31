/**
 * Sizes the reader sets (a panel width, a note's height), kept per browser.
 * Storage can be blocked or full: a read then gives null and a write does nothing.
 */
export const readStoredSize = (key: string): number | null => {
    try {
        const stored = Number(window.localStorage.getItem(key))
        return Number.isFinite(stored) && stored > 0 ? stored : null
    } catch {
        return null
    }
}

export const writeStoredSize = (key: string, size: number) => {
    try {
        window.localStorage.setItem(key, String(Math.round(size)))
    } catch {
        // The size is a convenience; the view works without it.
    }
}
