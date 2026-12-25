import type {KeyboardEvent} from "react"

const LAYER = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]'

/** Escapes that wait for the content's own listeners; nothing further out may act on them. */
const waiting = new WeakSet<globalThis.KeyboardEvent>()

/** An Escape that nothing inside took; a dialog that holds the whole pane does not count. */
export const isFreeEscape = (event: KeyboardEvent<HTMLElement>): boolean => {
    const native = event.nativeEvent
    if (event.key !== "Escape" || event.defaultPrevented || native.isComposing) return false
    if (waiting.has(native)) return false
    const layer = event.target instanceof Element ? event.target.closest(LAYER) : null
    return !layer || layer.contains(event.currentTarget)
}

/** Runs `leave` unless a listener on the document takes this Escape first (it stops a run). */
export const leaveAfterContent = (event: KeyboardEvent<HTMLElement>, leave: () => void) => {
    const native = event.nativeEvent
    waiting.add(native)
    setTimeout(() => {
        if (!native.defaultPrevented) leave()
    })
}

/** Gives an Escape to the open view in `content`, as if the focus were in it. False: no view took it. */
export const escapeInView = (content: HTMLElement | null): boolean => {
    const views = content?.querySelectorAll<HTMLElement>("[data-view-top], [data-pane-view]") ?? []
    // The content of a tab that is not shown stays mounted. jsdom has no `checkVisibility`.
    const shown = [...views].findLast((view) => view.checkVisibility?.() ?? true)
    const escape = new window.KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
    })
    shown?.dispatchEvent(escape)
    return escape.defaultPrevented || waiting.has(escape)
}
