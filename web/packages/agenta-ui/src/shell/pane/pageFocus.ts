import {createContext, useContext, useLayoutEffect, useRef, type RefObject} from "react"

/** Asks the frame for the focus that a closing pane gives back; the result withdraws it. */
export type ClaimPageFocus = (take: () => void) => () => void

/** Given by `PaneFrame` to its page. */
export const PageFocusContext = createContext<ClaimPageFocus | null>(null)

/**
 * For page content that focuses itself on mount and can mount while the pane still covers the page:
 * it cannot take the focus then, so it takes it in the opener's place when the pane closes.
 */
export function useClaimsPageFocus(
    ref: RefObject<HTMLElement | null>,
    active: boolean,
    take: () => void,
) {
    const claim = useContext(PageFocusContext)
    const takeRef = useRef(take)
    takeRef.current = take
    useLayoutEffect(() => {
        if (!active || !claim || !ref.current?.closest("[inert]")) return
        return claim(() => takeRef.current())
    }, [active, claim, ref])
}
