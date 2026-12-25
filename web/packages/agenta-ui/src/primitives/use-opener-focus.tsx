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
 * Gives the focus back to what had it when the dialog opened. Radix returns it to the dialog's own
 * trigger only, so a dialog opened from code would drop it on the page.
 */
export function useOpenerFocus({onOpenAutoFocus, onCloseAutoFocus, onFocusLost}: FocusHandlers) {
    const opener = useRef<Element | null>(null)
    const capture = useCallback(() => {
        opener.current = document.activeElement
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
                const back = opener.current
                opener.current = null
                if (event.defaultPrevented) return
                if (!(back instanceof HTMLElement) || back === document.body || !back.isConnected) {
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
