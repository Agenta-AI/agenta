import {useLayoutEffect, useRef, type RefObject} from "react"

/** Gives the focus to the view around a block that leaves with it (its Retry worked), never to `body`. */
export const usePassesFocusOut = <T extends HTMLElement>(): RefObject<T | null> => {
    const ref = useRef<T>(null)
    useLayoutEffect(() => {
        const block = ref.current
        const view = block?.closest<HTMLElement>('[data-view-top],[data-pane-view],[role="dialog"]')
        return () => {
            if (block?.contains(document.activeElement)) view?.focus({preventScroll: true})
        }
    }, [])
    return ref
}
