/** The page's localStorage, or null where there is none (the server, storage turned off or blocked). */
const storage = (): Storage | null => {
    try {
        return typeof window === "undefined" ? null : (window.localStorage ?? null)
    } catch {
        return null
    }
}

export const stringStorage = {
    getItem: (key: string, initialValue: string | null) => {
        try {
            return storage()?.getItem(key) ?? initialValue
        } catch {
            return initialValue
        }
    },
    setItem: (key: string, newValue: string | null) => {
        try {
            if (newValue === null) storage()?.removeItem(key)
            else storage()?.setItem(key, newValue)
        } catch {
            // Full or blocked storage: the value lives for this page only.
        }
    },
    removeItem: (key: string) => {
        try {
            storage()?.removeItem(key)
        } catch {
            // Blocked storage has nothing to remove.
        }
    },
}
