import {atomWithStorage} from "jotai/utils"

/** The user's sidebar pages: the visible ones in order, and the ones in "More". */
export interface PageLayout {
    visible: string[]
    hidden: string[]
}

/** Null until the user arranges something; Reset writes null back. */
export const pageLayoutAtom = atomWithStorage<PageLayout | null>(
    "agenta:sidebar:pages:v1",
    null,
    undefined,
    {getOnInit: true},
)

/** Puts `key` back after the nearest page that comes before it in the default order. */
const insertInDefaultPlace = (keys: readonly string[], visible: string[], key: string) => {
    const index = keys.indexOf(key)
    const before = keys
        .slice(0, index)
        .reverse()
        .find((earlier) => visible.includes(earlier))
    visible.splice(before ? visible.indexOf(before) + 1 : 0, 0, key)
}

/** Applies a saved layout to today's pages; a page it has never seen lands where the default puts it. */
export const arrangePages = (
    keys: readonly string[],
    defaultHidden: ReadonlySet<string>,
    saved: PageLayout | null,
): PageLayout => {
    // A hand-edited or stale value must not crash the rail: treat it as nothing saved.
    if (!saved || !Array.isArray(saved.visible) || !Array.isArray(saved.hidden)) {
        return {
            visible: keys.filter((key) => !defaultHidden.has(key)),
            hidden: keys.filter((key) => defaultHidden.has(key)),
        }
    }
    const visible = saved.visible.filter((key) => keys.includes(key))
    const hidden = saved.hidden.filter((key) => keys.includes(key) && !visible.includes(key))
    keys.forEach((key) => {
        if (visible.includes(key) || hidden.includes(key)) return
        if (defaultHidden.has(key)) {
            hidden.push(key)
            return
        }
        insertInDefaultPlace(keys, visible, key)
    })
    // Never an empty sidebar (a page saved as the only one can vanish with Developer Mode).
    if (!visible.length && hidden.length) {
        const first = keys.find((key) => !defaultHidden.has(key)) ?? hidden[0]
        hidden.splice(hidden.indexOf(first), 1)
        visible.push(first)
    }
    return {visible, hidden}
}

/** Shows one page in its default place, or moves it to More; never hides the last page. */
export const setPageShown = (
    keys: readonly string[],
    defaultHidden: ReadonlySet<string>,
    saved: PageLayout | null,
    key: string,
    shown: boolean,
): PageLayout => {
    const layout = arrangePages(keys, defaultHidden, saved)
    const isShown = layout.visible.includes(key)
    const lastPage = !shown && isShown && layout.visible.length === 1
    if (shown !== isShown && keys.includes(key) && !lastPage) {
        layout.visible = layout.visible.filter((visibleKey) => visibleKey !== key)
        layout.hidden = layout.hidden.filter((hiddenKey) => hiddenKey !== key)
        if (shown) insertInDefaultPlace(keys, layout.visible, key)
        else layout.hidden.push(key)
    }
    const absent = (list: unknown) =>
        Array.isArray(list) ? list.filter((savedKey) => !keys.includes(savedKey)) : []
    return {
        visible: [...layout.visible, ...absent(saved?.visible)],
        hidden: [...layout.hidden, ...absent(saved?.hidden)],
    }
}
