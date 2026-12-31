import {atom} from "jotai"
import {atomWithStorage} from "jotai/utils"

/** The parts of the main sidebar the user can hide; pages hide through `pageLayoutAtom`. */
export type SidebarSectionKey = "sessions" | "credits"

const SECTION_KEYS: readonly SidebarSectionKey[] = ["sessions", "credits"]

/** A stored value, kept to known keys: a hand-edited or stale entry must not crash the rail. */
export const readHiddenSections = (stored: unknown): SidebarSectionKey[] =>
    Array.isArray(stored) ? SECTION_KEYS.filter((key) => stored.includes(key)) : []

const storedHiddenSectionsAtom = atomWithStorage<unknown>(
    "agenta:sidebar:sections:v1",
    [],
    undefined,
    {getOnInit: true},
)

/** The sections the user turned off in Edit sidebar. Empty shows everything. */
export const hiddenSidebarSectionsAtom = atom(
    (get) => readHiddenSections(get(storedHiddenSectionsAtom)),
    (_get, set, next: SidebarSectionKey[]) => set(storedHiddenSectionsAtom, next),
)

/** Shows or hides one section. */
export const setSidebarSectionShown = (
    hidden: readonly SidebarSectionKey[],
    key: SidebarSectionKey,
    shown: boolean,
): SidebarSectionKey[] =>
    shown ? hidden.filter((hiddenKey) => hiddenKey !== key) : [...new Set([...hidden, key])]

/** Whether the Edit sidebar dialog is open. */
export const editSidebarOpenAtom = atom(false)
