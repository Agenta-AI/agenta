import {useCallback, useRef} from "react"

interface FocusHandlers {
    onOpenAutoFocus?: (event: Event) => void
    onCloseAutoFocus?: (event: Event) => void
}

/**
 * Gives the focus back to what had it when the dialog opened. Radix returns it to the dialog's own
 * trigger only, so a dialog opened from code would drop it on the page.
 */
export function useOpenerFocus({onOpenAutoFocus, onCloseAutoFocus}: FocusHandlers) {
    const opener = useRef<Element | null>(null)
    return {
        onOpenAutoFocus: useCallback(
            (event: Event) => {
                opener.current = document.activeElement
                onOpenAutoFocus?.(event)
            },
            [onOpenAutoFocus],
        ),
        onCloseAutoFocus: useCallback(
            (event: Event) => {
                onCloseAutoFocus?.(event)
                const back = opener.current
                opener.current = null
                if (event.defaultPrevented) return
                if (!(back instanceof HTMLElement) || back === document.body || !back.isConnected)
                    return
                event.preventDefault()
                back.focus({preventScroll: true})
            },
            [onCloseAutoFocus],
        ),
    }
}
