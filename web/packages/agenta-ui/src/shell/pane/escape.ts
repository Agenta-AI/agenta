import type {KeyboardEvent} from "react"

const LAYER = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]'

/** Escapes that wait for the content's own listeners; nothing further out may act on them. */
const waiting = new WeakSet<globalThis.KeyboardEvent>()

/**
 * An Escape that reached `currentTarget` with nothing inside having taken it. An open menu, popover
 * or dialog closes itself first; a dialog that holds the whole pane does not count.
 */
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
