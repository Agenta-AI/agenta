import {useCallback, useRef, useState} from "react"

interface FocusHandlers {
    onOpenAutoFocus?: (event: Event) => void
    onCloseAutoFocus?: (event: Event) => void
    /** What had the focus is gone, and nothing else took it. */
    onFocusLost?: () => void
}

/** Renders first inside the dialog, before a field in it takes the focus for itself. */
const OpenerProbe = ({capture}: {capture: () => void}) => {
    useState(capture)
    return null
}

/** What had the focus, then the triggers of the menus it sits in: an item leaves with its menu. */
const openersOf = (active: Element | null): HTMLElement[] => {
    const openers: HTMLElement[] = []
    let next = active
    while (next instanceof HTMLElement && next !== document.body && !openers.includes(next)) {
        openers.push(next)
        const overlay = next.closest(":is([role=menu], [role=listbox], [role=dialog])[id]")
        next = overlay ? document.querySelector(`[aria-controls="${overlay.id}"]`) : null
    }
    return openers
}

/** The dialog that has the focus: a row of a closing list or sheet opened it. */
export const dialogWithFocus = (): Element | null =>
    document.activeElement?.closest("[role=dialog], [role=alertdialog]") ?? null

/** The openers of an overlay that closed after its row had opened this dialog. */
const inherited = new WeakMap<EventTarget, HTMLElement[]>()

/**
 * Gives the focus back to what had it when the dialog opened. Radix returns it to the dialog's own
 * trigger only, so a dialog opened from code would drop it on the page.
 */
export function useOpenerFocus({onOpenAutoFocus, onCloseAutoFocus, onFocusLost}: FocusHandlers) {
    const opener = useRef<HTMLElement[]>([])
    const capture = useCallback(() => {
        const openers = openersOf(document.activeElement)
        // Between a menu that closes and its button nothing has the focus: keep what was found.
        if (openers.length) opener.current = [...new Set([...openers, ...opener.current])]
    }, [])
    const handlers = {
        // Again here: a menu that opened the dialog has given the focus back by now.
        onOpenAutoFocus: useCallback(
            (event: Event) => {
                capture()
                onOpenAutoFocus?.(event)
            },
            [capture, onOpenAutoFocus],
        ),
        onCloseAutoFocus: useCallback(
            (event: Event) => {
                onCloseAutoFocus?.(event)
                const own = event.target ? (inherited.get(event.target) ?? []) : []
                const openers = [...opener.current, ...own]
                opener.current = []
                if (event.defaultPrevented) return
                const next = dialogWithFocus()
                if (next && !openers.some((node) => next.contains(node))) {
                    inherited.set(next, openers)
                    event.preventDefault()
                    return
                }
                const back = openers.find((node) => node.isConnected)
                if (!back) {
                    const active = document.activeElement
                    if (!active || active === document.body) onFocusLost?.()
                    return
                }
                event.preventDefault()
                back.focus({preventScroll: true})
                // Off by now, or on its way out.
                if (document.activeElement !== back) onFocusLost?.()
            },
            [onCloseAutoFocus, onFocusLost],
        ),
    }
    return {handlers, probe: <OpenerProbe capture={capture} />}
}
