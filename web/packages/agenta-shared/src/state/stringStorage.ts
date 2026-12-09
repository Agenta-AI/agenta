/** The page's localStorage, or null where there is none (the server, storage turned off). */
const storage = (): Storage | null => (typeof window === "undefined" ? null : (window.localStorage ?? null))

export const stringStorage = {
    getItem: (key: string, initialValue: string | null) =>
        storage()?.getItem(key) ?? initialValue,
    setItem: (key: string, newValue: string | null) => {
        if (newValue === null) storage()?.removeItem(key)
        else storage()?.setItem(key, newValue)
    },
    removeItem: (key: string) => {
        storage()?.removeItem(key)
    },
}
