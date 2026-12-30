import {atomWithStorage, createJSONStorage} from "jotai/utils"

const SIDEBAR_COLLAPSED_STORAGE_KEY = "agenta:sidebar:collapsed"
const SIDEBAR_WIDTH_STORAGE_KEY = "agenta:sidebar:width"
const LEGACY_SIDEBAR_COLLAPSED_STORAGE_KEY = "sidebarCollapsed"

export const SIDEBAR_COLLAPSED_WIDTH = 48
// `sidebar-w` in @agenta/ui/design/theme; the rail has no edge line.
export const SIDEBAR_DEFAULT_WIDTH = 240
export const SIDEBAR_MIN_WIDTH = 200
export const SIDEBAR_MAX_WIDTH = 340

export const clampSidebarWidth = (width: number) =>
    Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)))

const jsonBooleanStorage = createJSONStorage<boolean>(() => localStorage)
const sidebarCollapsedStorage = {
    getItem: (key: string, initialValue: boolean) => {
        if (typeof window === "undefined") return initialValue
        if (window.localStorage.getItem(key) !== null) {
            return jsonBooleanStorage.getItem(key, initialValue)
        }
        if (window.localStorage.getItem(LEGACY_SIDEBAR_COLLAPSED_STORAGE_KEY) === null) {
            return initialValue
        }

        const legacyValue = jsonBooleanStorage.getItem(
            LEGACY_SIDEBAR_COLLAPSED_STORAGE_KEY,
            initialValue,
        )
        jsonBooleanStorage.setItem(key, legacyValue)
        jsonBooleanStorage.removeItem(LEGACY_SIDEBAR_COLLAPSED_STORAGE_KEY)
        return legacyValue
    },
    setItem: (key: string, value: boolean) => jsonBooleanStorage.setItem(key, value),
    removeItem: (key: string) => jsonBooleanStorage.removeItem(key),
    subscribe: jsonBooleanStorage.subscribe,
}

export const sidebarCollapsedAtom = atomWithStorage<boolean>(
    SIDEBAR_COLLAPSED_STORAGE_KEY,
    false,
    sidebarCollapsedStorage,
)
const jsonNumberStorage = createJSONStorage<number>(() => localStorage)
// Clamped on read too, so a width persisted under an older range can never leak through.
const sidebarWidthStorage = {
    ...jsonNumberStorage,
    getItem: (key: string, initialValue: number) => {
        const stored = jsonNumberStorage.getItem(key, initialValue)
        return typeof stored === "number" && Number.isFinite(stored)
            ? clampSidebarWidth(stored)
            : initialValue
    },
    setItem: (key: string, value: number) =>
        jsonNumberStorage.setItem(key, clampSidebarWidth(value)),
}

export const sidebarWidthAtom = atomWithStorage<number>(
    SIDEBAR_WIDTH_STORAGE_KEY,
    SIDEBAR_DEFAULT_WIDTH,
    sidebarWidthStorage,
)
