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

/**
 * What had the focus, then the triggers of the menus or sheets it sits in: an item that opens a
 * dialog leaves with its menu, and the focus goes back to the menu's own button.
 */
const openersOf = (active: Element | null): HTMLElement[] => {
    const openers: HTMLElement[] = []
    let next = active
    while (next instanceof HTMLElement && next !== document.body && !openers.includes(next)) {
        openers.push(next)
        const overlay = next.closest("[role=menu], [role=dialog]")
        next = overlay?.id ? document.querySelector(`[aria-controls="${overlay.id}"]`) : null
    }
    return openers
}

/**
 * Gives the focus back to what had it when the dialog opened. Radix returns it to the dialog's own
 * trigger only, so a dialog opened from code would drop it on the page.
 */
export function useOpenerFocus({onOpenAutoFocus, onCloseAutoFocus, onFocusLost}: FocusHandlers) {
    const opener = useRef<HTMLElement[]>([])
    const capture = useCallback(() => {
        const openers = openersOf(document.activeElement)
        // Between a menu that closes and its button nothing has the focus: keep what was found.
        if (openers.length) opener.current = openers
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
                const back = opener.current.find((node) => node.isConnected)
                opener.current = []
                if (event.defaultPrevented) return
                if (!back) {
                    const active = document.activeElement
                    if (!active || active === document.body) onFocusLost?.()
                    return
                }
                event.preventDefault()
                back.focus({preventScroll: true})
            },
            [onCloseAutoFocus, onFocusLost],
        ),
    }
    return {handlers, probe: <OpenerProbe capture={capture} />}
}
