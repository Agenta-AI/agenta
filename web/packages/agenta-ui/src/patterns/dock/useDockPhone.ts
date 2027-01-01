import {createContext, useContext, useLayoutEffect, useState} from "react"

import {useIsPhone} from "../../shell/phone/useIsPhone"

/** Below this width a dock draws its compact layout (`breakpoint-sm`). */
export const DOCK_COMPACT_BELOW = 640

const DockCompactContext = createContext<boolean | null>(null)

/** Gives the docks inside the layout their stack measured; `null` leaves it to the window. */
export const DockCompactProvider = DockCompactContext.Provider

/** True on a phone, and where the dock's stack is under 640px wide (the builder pane). */
export const useDockPhone = (): boolean => {
    const narrow = useContext(DockCompactContext)
    const phone = useIsPhone()
    return phone || narrow === true
}

/** True on a phone window: no tooltips, ··· opens a bottom sheet (a narrow pane keeps both). */
export const useDockPhoneWindow = useIsPhone

/** Measures the element given to the ref: under 640px wide, or `null` while it has no width. */
export const useDockCompactWidth = (): [boolean | null, (element: HTMLElement | null) => void] => {
    const [element, setElement] = useState<HTMLElement | null>(null)
    const [compact, setCompact] = useState<boolean | null>(null)
    useLayoutEffect(() => {
        if (!element) return
        const read = (width: number) => setCompact(width > 0 ? width < DOCK_COMPACT_BELOW : null)
        read(element.getBoundingClientRect().width)
        if (typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(([entry]) => read(entry.contentRect.width))
        observer.observe(element)
        return () => observer.disconnect()
    }, [element])
    return [compact, setElement]
}
